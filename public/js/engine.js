/*
 * Supply intelligence engine. Pure functions over the simulated dataset:
 *
 *   forecast   -> day-of-week seasonal, exponentially smoothed level + damped trend
 *   project    -> FEFO depletion of batch stock against the forecast
 *   analyze    -> stockout risk, expiry risk, transfer proposals, purchase plan,
 *                 and a plain-language explanation for each finding
 *
 * Runs unchanged in the browser and in Node (tests, server).
 */
(function (root, factory) {
  const data = typeof module === 'object' && module.exports ? require('./data.js') : root.MedData;
  const api = factory(data);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MedEngine = api;
})(typeof self !== 'undefined' ? self : this, function (MedData) {
  'use strict';

  const HORIZON = 120; // days projected forward
  const Z_SERVICE = 1.65; // ~95% cycle service level
  const COVER_BUFFER_DAYS = 14; // cover wanted beyond the lead time
  const DONOR_KEEP_DAYS = 45; // minimum cover a donor keeps
  const MIN_SHELF_ON_ARRIVAL = 14; // days of shelf life a transferred batch must still have
  const COLD_CHAIN_MAX_KM = 120; // passive cold box endurance
  const KM_PER_TRANSIT_DAY = 120;
  const REVIEW_DAYS = 30; // procurement order-up-to period beyond lead time
  const RISK_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };

  const sum = (arr) => arr.reduce((s, v) => s + v, 0);
  const mean = (arr) => (arr.length ? sum(arr) / arr.length : 0);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function normalCdf(z) {
    // Abramowitz-Stegun 7.1.26 approximation of the standard normal CDF.
    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    const erf = 1 - poly * Math.exp(-(z * z) / 2);
    return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
  }

  /** Forecast `horizon` days of demand from a daily history ending yesterday. */
  function forecast(hist, todayDow, horizon) {
    const n = hist.length;
    const dowOf = (offset) => (((todayDow + offset) % 7) + 7) % 7;

    const window = Math.min(n, 56);
    const dowSum = new Array(7).fill(0);
    const dowCount = new Array(7).fill(0);
    for (let i = n - window; i < n; i++) {
      const d = dowOf(i - n);
      dowSum[d] += hist[i];
      dowCount[d]++;
    }
    const overall = mean(hist.slice(n - window));
    const factor = dowSum.map((s, d) => (overall > 0 && dowCount[d] ? clamp(s / dowCount[d] / overall, 0.3, 2) : 1));

    const des = hist.map((v, i) => v / factor[dowOf(i - n)]);
    let level = mean(des.slice(0, Math.min(14, n)));
    for (let i = 0; i < n; i++) level = 0.15 * des[i] + 0.85 * level;

    // Least-squares slope over the last six weeks, clipped so one noisy
    // stretch cannot produce a runaway trend.
    const tw = Math.min(n, 42);
    const xs = [];
    const ys = des.slice(n - tw);
    for (let i = 0; i < tw; i++) xs.push(i);
    const mx = mean(xs);
    const my = mean(ys);
    let num = 0;
    let den = 0;
    for (let i = 0; i < tw; i++) {
      num += (xs[i] - mx) * (ys[i] - my);
      den += (xs[i] - mx) ** 2;
    }
    const rawSlope = den ? num / den : 0;
    const slope = clamp(rawSlope, -0.012 * level, 0.012 * level);

    const rw = Math.min(n, 28);
    let sq = 0;
    for (let i = n - rw; i < n; i++) {
      const fit = my + rawSlope * (i - (n - tw) - mx);
      sq += (des[i] - fit) ** 2;
    }
    const sigma = Math.max(Math.sqrt(sq / Math.max(1, rw - 1)), Math.sqrt(Math.max(level, 0)) * 0.5, 0.1);

    const phi = 0.93;
    const daily = [];
    let damp = 0;
    for (let h = 0; h < horizon; h++) {
      damp += Math.pow(phi, h + 1);
      daily.push(Math.max(0, (level + slope * damp) * factor[dowOf(h)]));
    }

    const last14 = mean(hist.slice(-14));
    const prior28 = mean(hist.slice(-42, -14));
    const trendPct = prior28 > 0 ? ((last14 - prior28) / prior28) * 100 : 0;

    return { daily, level, slope, sigma, factor, trendPct };
  }

  /** Weighted absolute percentage error of a 14-day holdout forecast. */
  function backtest(hist, todayDow) {
    const hold = 14;
    if (hist.length < hold + 28) return null;
    const train = hist.slice(0, -hold);
    const actual = hist.slice(-hold);
    const fc = forecast(train, (((todayDow - hold) % 7) + 7) % 7, hold);
    const total = sum(actual);
    if (total <= 0) return null;
    return sum(actual.map((a, i) => Math.abs(a - fc.daily[i]))) / total;
  }

  /**
   * Deplete lots first-expiry-first-out against a daily demand forecast.
   * A lot is { id, qty, expiryDay, availableDay }. A lot expiring on day d
   * cannot be dispensed on day d or later.
   */
  function project(lots, daily, horizon) {
    const ls = lots.map((l) => ({ id: l.id, left: l.qty, expiryDay: l.expiryDay, availableDay: l.availableDay || 0 })).sort((a, b) => a.expiryDay - b.expiryDay);
    const stock = [];
    const unmetCum = [];
    const expired = {};
    let stockoutDay = null;
    let unmet = 0;
    for (let d = 0; d < horizon; d++) {
      let need = daily[d];
      let onHand = 0;
      for (const l of ls) {
        if (l.left <= 0 || l.availableDay > d) continue;
        if (l.expiryDay <= d) {
          expired[l.id] = (expired[l.id] || 0) + l.left;
          l.left = 0;
          continue;
        }
        const take = Math.min(l.left, need);
        l.left -= take;
        need -= take;
        onHand += l.left;
      }
      if (need > 1e-6) {
        unmet += need;
        if (stockoutDay === null) stockoutDay = d;
      }
      stock.push(onHand);
      unmetCum.push(unmet);
    }
    return { stock, unmetCum, expired, stockoutDay };
  }

  function dateOf(todayISO, offset) {
    const [y, m, d] = todayISO.split('-').map(Number);
    return new Date(y, m - 1, d + offset);
  }

  function fmtDay(todayISO, offset) {
    return dateOf(todayISO, offset).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  function roundUpPack(qty, pack) {
    return Math.ceil(qty / pack) * pack;
  }

  /**
   * Build the per facility-medicine positions from committed state: on-hand
   * batches, open purchase orders, and transfers already approved (in transit).
   */
  function buildPositions(data, scenario, approved) {
    const surge = 1 + (scenario.surgePct || 0) / 100;
    const delay = scenario.delayDays || 0;
    const facById = Object.fromEntries(data.facilities.map((f) => [f.id, f]));
    const medById = Object.fromEntries(data.medicines.map((m) => [m.id, m]));

    const outByBatch = {};
    const inbound = {};
    for (const tr of approved) {
      for (const line of tr.lines) {
        outByBatch[line.batchId] = (outByBatch[line.batchId] || 0) + line.qty;
        (inbound[`${tr.toId}|${tr.medicineId}`] ||= []).push({ id: `IN-${tr.id}-${line.batchId}`, lot: line.lot, qty: line.qty, expiryDay: line.expiryDay, availableDay: tr.transitDays, kind: 'transfer', ref: tr.id });
      }
    }

    const lotsByKey = {};
    for (const b of data.batches) {
      const qty = b.qty - (outByBatch[b.id] || 0);
      if (qty <= 0) continue;
      (lotsByKey[`${b.facilityId}|${b.medicineId}`] ||= []).push({ id: b.id, lot: b.lot, qty, expiryDay: b.expiryDay, availableDay: 0, kind: 'stock' });
    }
    for (const po of data.purchaseOrders) {
      (lotsByKey[`${po.facilityId}|${po.medicineId}`] ||= []).push({ id: po.id, lot: po.id, qty: po.qty, expiryDay: 9999, availableDay: po.etaDay + delay, kind: 'po', ref: po.id });
    }
    for (const key of Object.keys(inbound)) (lotsByKey[key] ||= []).push(...inbound[key]);

    const positions = [];
    for (const key of Object.keys(data.history)) {
      const [fid, mid] = key.split('|');
      const facility = facById[fid];
      const medicine = medById[mid];
      const hist = data.history[key];
      const fc = forecast(hist, data.todayDow, HORIZON);
      const daily = fc.daily.map((v) => v * surge);
      const sigma = fc.sigma * surge;
      const lots = lotsByKey[key] || [];
      const stockLots = lots.filter((l) => l.kind === 'stock');
      const incoming = lots.filter((l) => l.kind !== 'stock');
      const proj = project(lots, daily, HORIZON);
      const leadTime = medicine.leadTimeDays + delay;
      const avgDaily = mean(daily.slice(0, 30));
      const onHand = sum(stockLots.map((l) => l.qty));
      const atRiskExpiry = sum(stockLots.map((l) => proj.expired[l.id] || 0));
      const safetyStock = Z_SERVICE * sigma * Math.sqrt(leadTime);
      const demandLead = sum(daily.slice(0, leadTime));
      const rop = demandLead + safetyStock;

      // Probability of running out before supply recovers: checked just
      // before each inbound arrival and at the end of the lead time, taking
      // the worst case. Usable stock excludes units that expire first.
      const usableBy = (t) => sum(stockLots.map((l) => (l.expiryDay > t ? l.qty : Math.min(l.qty, sum(daily.slice(0, Math.max(0, l.expiryDay))))))) + sum(incoming.filter((l) => l.availableDay < t).map((l) => l.qty));
      const checkpoints = incoming.map((l) => l.availableDay).filter((t) => t > 0 && t < leadTime).concat(leadTime);
      const pStockout = Math.max(...checkpoints.map((t) => 1 - normalCdf((usableBy(t) - sum(daily.slice(0, t))) / (sigma * Math.sqrt(t)))));

      const so = proj.stockoutDay;
      let risk = 'low';
      if (so !== null && so <= 7) risk = 'critical';
      else if ((so !== null && so <= leadTime) || pStockout > 0.5) risk = 'high';
      else if ((so !== null && so <= leadTime + COVER_BUFFER_DAYS) || pStockout > 0.2) risk = 'medium';

      const window = Math.min(HORIZON, leadTime + COVER_BUFFER_DAYS);
      const target = sum(daily.slice(0, window)) + safetyStock;
      const have = onHand - atRiskExpiry + sum(incoming.filter((l) => l.availableDay <= window).map((l) => l.qty));
      const atRiskOfGap = so !== null && so <= window;
      const need = atRiskOfGap ? Math.max(0, target - have, proj.unmetCum[window - 1] * 1.1) : 0;

      const keepDays = Math.max(DONOR_KEEP_DAYS, leadTime + 21);
      const keepNeed = sum(daily.slice(0, keepDays)) + safetyStock;
      const surplus = risk === 'low' ? Math.max(0, onHand - keepNeed, atRiskExpiry) : atRiskExpiry;

      positions.push({
        key, facility, medicine, hist, daily, lots, stockLots, incoming, proj, leadTime, avgDaily, onHand, atRiskExpiry, safetyStock, rop, pStockout, risk, need, surplus, keepDays,
        sigma, trendPct: fc.trendPct, wape: backtest(hist, data.todayDow),
        daysOfCover: avgDaily > 0 ? onHand / avgDaily : Infinity,
        stockoutDay: so,
      });
    }
    return positions;
  }

  /** Units each lot can give away: expiring-unused units first, then true excess. */
  function giveableLots(pos) {
    let extra = Math.max(0, pos.surplus - pos.atRiskExpiry);
    return pos.stockLots
      .slice()
      .sort((a, b) => a.expiryDay - b.expiryDay)
      .map((l) => {
        const atRisk = Math.floor(pos.proj.expired[l.id] || 0);
        const more = Math.min(l.qty - atRisk, extra);
        extra -= more;
        return { lot: l, atRisk, giveable: atRisk + more };
      })
      .filter((g) => g.giveable >= 1);
  }

  function transferCost(distanceKm, cold) {
    return Math.round((15 + 0.6 * distanceKm) * (cold ? 1.5 : 1));
  }

  /** Match predicted shortages with surplus elsewhere, respecting expiry and transport constraints. */
  function proposeTransfers(data, positions, scenario, approved, rejected) {
    const byMed = {};
    for (const p of positions) (byMed[p.medicine.id] ||= []).push(p);
    const donors = {};
    for (const p of positions) if (p.surplus >= 1) donors[p.key] = giveableLots(p);

    const needs = positions
      .filter((p) => p.need >= 1)
      .sort((a, b) => (a.medicine.criticality === b.medicine.criticality ? 0 : a.medicine.criticality === 'vital' ? -1 : 1) || a.stockoutDay - b.stockoutDay);

    const proposals = [];
    for (const rcv of needs) {
      let remaining = rcv.need;
      for (let round = 0; round < 2 && remaining >= 1; round++) {
        let best = null;
        for (const don of byMed[rcv.medicine.id]) {
          if (don.key === rcv.key || !donors[don.key] || !donors[don.key].length) continue;
          const baseId = `TR-${rcv.medicine.id}-${don.facility.id}-${rcv.facility.id}`;
          if (rejected.has(baseId) || proposals.some((x) => x.baseId === baseId)) continue;
          const distance = MedData.distanceKm(don.facility, rcv.facility);
          const cold = !!rcv.medicine.coldChain;
          if (cold && (!don.facility.coldChain || !rcv.facility.coldChain || distance > COLD_CHAIN_MAX_KM)) continue;
          const transitDays = 1 + Math.ceil(distance / KM_PER_TRANSIT_DAY);
          const stockAtArrival = transitDays > 0 ? rcv.proj.stock[transitDays - 1] : rcv.onHand;

          const lines = [];
          let offered = 0;
          let rescued = 0;
          for (const g of donors[don.key]) {
            if (offered >= remaining) break;
            if (g.lot.expiryDay - transitDays < MIN_SHELF_ON_ARRIVAL) continue;
            // The recipient must be able to dispense it before it expires.
            const consumable = sum(rcv.daily.slice(transitDays, Math.min(HORIZON, g.lot.expiryDay))) - stockAtArrival - offered;
            const qty = Math.floor(Math.min(g.giveable, remaining - offered, consumable));
            if (qty < 1) continue;
            lines.push({ batchId: g.lot.id, lot: g.lot.lot, qty, expiryDay: g.lot.expiryDay, atRisk: Math.min(qty, g.atRisk) });
            offered += qty;
            rescued += Math.min(qty, g.atRisk);
          }
          if (!lines.length) continue;

          const timely = transitDays <= rcv.stockoutDay;
          const score = 0.4 * Math.min(1, offered / rcv.need) + 0.25 * (rescued / offered) + 0.2 * (1 - Math.min(1, distance / 250)) + 0.15 * (timely ? 1 : 0.4);
          if (!best || score > best.score) best = { don, lines, offered, rescued, distance, transitDays, cold, timely, score, baseId };
        }
        if (!best) break;

        // Ship whole packs where possible.
        const pack = rcv.medicine.packSize;
        let qty = best.offered >= pack ? Math.floor(best.offered / pack) * pack : best.offered;
        const minUseful = Math.max(1, rcv.avgDaily * 3);
        const value = qty * rcv.medicine.unitCost;
        const cost = transferCost(best.distance, best.cold);
        const worthIt = value >= cost || rcv.medicine.criticality === 'vital';
        if (qty < minUseful || !worthIt) {
          donors[best.don.key] = []; // not a viable source for this need
          continue;
        }
        let toTrim = best.offered - qty;
        const lines = best.lines
          .slice()
          .reverse()
          .map((l) => {
            const cut = Math.min(l.qty, toTrim);
            toTrim -= cut;
            return { ...l, qty: l.qty - cut, atRisk: Math.min(l.atRisk, l.qty - cut) };
          })
          .filter((l) => l.qty > 0)
          .reverse();
        const rescued = sum(lines.map((l) => l.atRisk));

        const seq = approved.filter((t) => t.baseId === best.baseId).length;
        const id = seq ? `${best.baseId}-${seq + 1}` : best.baseId;
        const after = project(rcv.lots.concat(lines.map((l) => ({ id: `X-${l.batchId}`, qty: l.qty, expiryDay: l.expiryDay, availableDay: best.transitDays }))), rcv.daily, HORIZON);
        const donorAfter = project(best.don.lots.map((l) => {
          const line = lines.find((x) => x.batchId === l.id);
          return line ? { ...l, qty: l.qty - line.qty } : l;
        }), best.don.daily, HORIZON);
        const donorSafe = donorAfter.stockoutDay === null || donorAfter.stockoutDay >= best.don.keepDays || donorAfter.stockoutDay >= (best.don.stockoutDay ?? Infinity);
        if (!donorSafe) {
          donors[best.don.key] = [];
          continue;
        }

        for (const line of lines) {
          const g = donors[best.don.key].find((x) => x.lot.id === line.batchId);
          g.giveable -= line.qty;
          g.atRisk = Math.max(0, g.atRisk - line.atRisk);
        }
        donors[best.don.key] = donors[best.don.key].filter((g) => g.giveable >= 1);

        const med = rcv.medicine;
        const unmetBefore = rcv.proj.unmetCum[Math.min(HORIZON, rcv.leadTime + COVER_BUFFER_DAYS) - 1];
        const unmetAfter = after.unmetCum[Math.min(HORIZON, rcv.leadTime + COVER_BUFFER_DAYS) - 1];
        const earliestExpiry = Math.min(...lines.map((l) => l.expiryDay));
        const checks = [
          { ok: true, label: 'Donor keeps safe cover', detail: `${best.don.facility.short} retains ${donorAfter.stockoutDay === null ? `more than ${HORIZON}` : donorAfter.stockoutDay} days of cover (minimum ${best.don.keepDays}).` },
          { ok: best.timely, label: best.timely ? 'Arrives before stockout' : 'Arrives after stockout begins', detail: `${best.transitDays}-day transit over ${best.distance} km; stock at ${rcv.facility.short} runs out in ${rcv.stockoutDay} day${rcv.stockoutDay === 1 ? '' : 's'}.` },
          { ok: true, label: 'Usable before expiry', detail: `Earliest batch expires ${fmtDay(data.today, earliestExpiry)} (${earliestExpiry - best.transitDays} days after arrival); forecast demand consumes it in time.` },
          best.cold
            ? { ok: true, label: 'Cold chain maintained', detail: `Both sites have cold storage and ${best.distance} km is within the ${COLD_CHAIN_MAX_KM} km cold-box limit.` }
            : { ok: true, label: 'Ambient transport', detail: 'No cold-chain handling required.' },
          { ok: value >= cost, label: value >= cost ? 'Transport cost justified' : 'Transport exceeds stock value', detail: `Stock value $${value.toFixed(0)} vs transport about $${cost}${value >= cost ? '.' : ' — proposed because the medicine is vital.'}` },
        ];

        proposals.push({
          id, baseId: best.baseId, medicineId: med.id, medicineName: med.name, unit: med.unit,
          fromId: best.don.facility.id, fromName: best.don.facility.name, fromShort: best.don.facility.short,
          toId: rcv.facility.id, toName: rcv.facility.name, toShort: rcv.facility.short,
          qty, lines, distanceKm: best.distance, transitDays: best.transitDays, coldChain: best.cold,
          value: +value.toFixed(2), transportCost: cost, rescuedUnits: rescued, rescuedValue: +(rescued * med.unitCost).toFixed(2),
          stockoutBefore: rcv.stockoutDay, stockoutAfter: after.stockoutDay,
          unmetAvoided: Math.max(0, Math.round(unmetBefore - unmetAfter)),
          coversNeedPct: Math.round(Math.min(1, qty / rcv.need) * 100),
          priority: rcv.risk, criticality: med.criticality, checks,
          afterStock: after.stock,
          rationale: `${rcv.facility.short} is forecast to run out of ${med.name} in ${rcv.stockoutDay} day${rcv.stockoutDay === 1 ? '' : 's'}, before a ${rcv.leadTime}-day procurement could land. ${best.don.facility.short} holds ${Math.round(best.don.onHand).toLocaleString()} ${med.unit} (${Math.round(best.don.daysOfCover)} days of cover)${best.don.atRiskExpiry >= 1 ? `, of which ${Math.round(best.don.atRiskExpiry).toLocaleString()} are forecast to expire unused` : ''}. Moving ${qty.toLocaleString()} ${med.unit} ${after.stockoutDay === null ? `removes the stockout from the ${HORIZON}-day outlook` : `pushes the stockout back to day ${after.stockoutDay}`}.`,
        });
        remaining -= qty;
      }
    }
    return proposals;
  }

  /** Batch-level expiry risk and the recommended action for each batch. */
  function expiryPlan(data, positions, proposals, approved) {
    const rows = [];
    const pendingByBatch = {};
    for (const tr of proposals) for (const l of tr.lines) (pendingByBatch[l.batchId] ||= []).push({ tr, qty: l.qty });
    const hasApprovedOut = new Set(approved.flatMap((t) => t.lines.map((l) => l.batchId)));

    for (const p of positions) {
      for (const lot of p.stockLots) {
        const atRisk = Math.round(p.proj.expired[lot.id] || 0);
        if (lot.expiryDay > HORIZON || (atRisk < 1 && lot.expiryDay > 60)) continue;
        const pending = pendingByBatch[lot.id] || [];
        const moving = sum(pending.map((x) => x.qty));
        const residual = Math.max(0, atRisk - moving);
        let action;
        let detail;
        if (atRisk < 1) {
          action = 'Dispense first';
          detail = `Forecast demand uses this batch before it expires. Issue it ahead of later-dated stock (FEFO).`;
        } else if (moving > 0) {
          action = 'Redistribute';
          detail = `Move ${moving.toLocaleString()} ${p.medicine.unit} to ${pending.map((x) => x.tr.toShort).join(' and ')} (${pending.map((x) => x.tr.id).join(', ')}).` + (residual ? ` ${residual.toLocaleString()} still have no taker — dispense first and pause re-ordering.` : '');
        } else if (lot.expiryDay <= 21) {
          action = 'Return or dispose';
          detail = `Too close to expiry to move (${MIN_SHELF_ON_ARRIVAL} days of shelf life are required on arrival). Quarantine on ${fmtDay(data.today, lot.expiryDay)}, request supplier credit, and exclude from available stock.`;
        } else {
          action = 'Dispense first, pause ordering';
          detail = `No facility in the network can use the excess before it expires. Prioritise this batch (FEFO) and hold new orders for ${p.medicine.name} at ${p.facility.short}.`;
        }
        rows.push({
          batchId: lot.id, lot: lot.lot, key: p.key, facilityId: p.facility.id, facilityShort: p.facility.short, medicineId: p.medicine.id, medicineName: p.medicine.name, unit: p.medicine.unit,
          qty: Math.round(lot.qty), expiryDay: lot.expiryDay, atRisk, residual, valueAtRisk: +(atRisk * p.medicine.unitCost).toFixed(2), residualValue: +(residual * p.medicine.unitCost).toFixed(2),
          action, detail, partlyShipped: hasApprovedOut.has(lot.id),
        });
      }
    }
    return rows.sort((a, b) => b.valueAtRisk - a.valueAtRisk || a.expiryDay - b.expiryDay);
  }

  /** Reorder-point purchase plan on committed stock (approved transfers included, pending ones not). */
  function procurementPlan(data, positions, proposals) {
    const rows = [];
    for (const p of positions) {
      const usable = p.onHand - p.atRiskExpiry;
      const onOrder = sum(p.incoming.map((l) => l.qty));
      const position = usable + onOrder;
      const L = p.leadTime;
      // First day the inventory position falls to the reorder point.
      let orderByDay = null;
      let consumed = 0;
      for (let d = 0; d <= 21; d++) {
        const ropAtD = sum(p.daily.slice(d, d + L)) + p.safetyStock;
        if (position - consumed <= ropAtD) {
          orderByDay = d;
          break;
        }
        consumed += p.daily[d];
      }
      if (orderByDay === null) continue;
      const orderUpTo = sum(p.daily.slice(orderByDay, Math.min(HORIZON, orderByDay + L + REVIEW_DAYS))) + p.safetyStock;
      const raw = orderUpTo - (position - consumed);
      if (raw < 1) continue;
      const qty = roundUpPack(raw, p.medicine.packSize);
      const pendingIn = sum(proposals.filter((t) => t.toId === p.facility.id && t.medicineId === p.medicine.id).map((t) => t.qty));
      const arrivalDay = orderByDay + L;
      const gap = p.stockoutDay !== null && p.stockoutDay < arrivalDay;
      const urgency = orderByDay === 0 ? (gap ? 'Order now — expedite' : 'Order now') : orderByDay <= 7 ? 'This week' : 'Planned';
      const reasons = [
        `Inventory position ${Math.round(position).toLocaleString()} ${p.medicine.unit} (usable on hand ${Math.round(usable).toLocaleString()}, on order ${Math.round(onOrder).toLocaleString()}) ${orderByDay === 0 ? 'is at or below' : `reaches`} the reorder point of ${Math.round(p.rop).toLocaleString()}${orderByDay === 0 ? '' : ` on ${fmtDay(data.today, orderByDay)}`}.`,
        `Forecast demand ${p.avgDaily.toFixed(1)}/day${Math.abs(p.trendPct) >= 12 ? ` (${p.trendPct > 0 ? 'up' : 'down'} ${Math.abs(p.trendPct).toFixed(0)}% recently)` : ''}; lead time ${L} days; safety stock ${Math.round(p.safetyStock).toLocaleString()}.`,
      ];
      if (p.atRiskExpiry >= 1) reasons.push(`${Math.round(p.atRiskExpiry).toLocaleString()} ${p.medicine.unit} on hand will expire unused and are excluded.`);
      if (gap) reasons.push(`Stock runs out on ${fmtDay(data.today, p.stockoutDay)}, before this order can arrive on ${fmtDay(data.today, arrivalDay)}${pendingIn ? ' — the pending transfer bridges the gap' : ' — request expedited delivery'}.`);
      if (pendingIn) reasons.push(`A pending transfer of ${pendingIn.toLocaleString()} ${p.medicine.unit} is not yet counted; approving it reduces this order.`);
      rows.push({
        key: p.key, facilityId: p.facility.id, facilityShort: p.facility.short, medicineId: p.medicine.id, medicineName: p.medicine.name, unit: p.medicine.unit,
        qty, packs: qty / p.medicine.packSize, packSize: p.medicine.packSize, cost: +(qty * p.medicine.unitCost).toFixed(2),
        orderByDay, arrivalDay, leadTime: L, urgency, gap, pendingIn, risk: p.risk, reasons,
      });
    }
    const rank = { 'Order now — expedite': 0, 'Order now': 1, 'This week': 2, Planned: 3 };
    return rows.sort((a, b) => rank[a.urgency] - rank[b.urgency] || RISK_ORDER[a.risk] - RISK_ORDER[b.risk] || b.cost - a.cost);
  }

  /** Why the shortage may occur, who is affected, and what reduces the risk. */
  function explain(data, p, proposals, procurement) {
    const med = p.medicine;
    const drivers = [];
    const so = p.stockoutDay;
    drivers.push(`${Math.round(p.onHand).toLocaleString()} ${med.unit} on hand against forecast demand of ${p.avgDaily.toFixed(1)} per day — about ${isFinite(p.daysOfCover) ? Math.round(p.daysOfCover) : '∞'} days of cover.`);
    if (p.trendPct >= 12) drivers.push(`Consumption is rising: the last 14 days ran ${p.trendPct.toFixed(0)}% above the previous four weeks${med.seasonal ? ', consistent with a seasonal surge' : ''}.`);
    else if (p.trendPct <= -12) drivers.push(`Consumption is falling: the last 14 days ran ${Math.abs(p.trendPct).toFixed(0)}% below the previous four weeks.`);
    if (so !== null && so <= p.leadTime) drivers.push(`Replenishment takes ${p.leadTime} days, longer than the ${so} day${so === 1 ? '' : 's'} of stock left — a normal order placed today arrives too late.`);
    const firstIn = p.incoming.slice().sort((a, b) => a.availableDay - b.availableDay)[0];
    if (!p.incoming.length && p.risk !== 'low') drivers.push('No purchase order or transfer is inbound.');
    else if (firstIn && so !== null && firstIn.availableDay > so) drivers.push(`The next inbound delivery (${firstIn.lot}, ${Math.round(firstIn.qty).toLocaleString()} ${med.unit}) lands on ${fmtDay(data.today, firstIn.availableDay)}, after stock runs out.`);
    else if (firstIn) drivers.push(`Inbound: ${firstIn.lot} with ${Math.round(firstIn.qty).toLocaleString()} ${med.unit} due ${fmtDay(data.today, firstIn.availableDay)}.`);
    if (p.atRiskExpiry >= 1) drivers.push(`${Math.round(p.atRiskExpiry).toLocaleString()} ${med.unit} will expire before they can be used, so usable stock is lower than the count on the shelf.`);

    const actions = [];
    const inbound = proposals.filter((t) => t.toId === p.facility.id && t.medicineId === med.id);
    const outbound = proposals.filter((t) => t.fromId === p.facility.id && t.medicineId === med.id);
    for (const t of inbound) actions.push(`Approve transfer ${t.id}: ${t.qty.toLocaleString()} ${med.unit} from ${t.fromShort}, arriving in ${t.transitDays} day${t.transitDays === 1 ? '' : 's'}${t.stockoutAfter === null ? ' — clears the stockout' : ` — delays the stockout to day ${t.stockoutAfter}`}.`);
    for (const t of outbound) actions.push(`Release ${t.qty.toLocaleString()} ${med.unit} to ${t.toShort} (${t.id})${t.rescuedUnits ? `, saving ${t.rescuedUnits.toLocaleString()} from expiry` : ''}.`);
    const order = procurement.find((o) => o.key === p.key);
    if (order) actions.push(`${order.urgency}: order ${order.qty.toLocaleString()} ${med.unit} (${order.packs} packs, $${order.cost.toFixed(0)}) by ${fmtDay(data.today, order.orderByDay)} for delivery around ${fmtDay(data.today, order.arrivalDay)}.`);
    if (p.risk !== 'low' && !inbound.length) actions.push(`No facility in the network has transferable surplus of ${med.name}${med.coldChain ? ' within cold-chain range' : ''}; procurement is the only lever.`);
    if (!actions.length) actions.push('No action needed — stock, demand and inbound supply are in balance.');

    let headline;
    if (so === null) headline = `${p.facility.short} has enough ${med.name} for the ${HORIZON}-day outlook.`;
    else headline = `${p.facility.short} is forecast to run out of ${med.name} on ${fmtDay(data.today, so)} (${so === 0 ? 'today' : `in ${so} day${so === 1 ? '' : 's'}`}).`;
    return { headline, drivers, actions, pStockoutPct: Math.round(p.pStockout * 100) };
  }

  /**
   * Full analysis. `state.approved` holds transfer proposals already approved
   * (treated as in transit); `state.rejected` holds proposal base ids that
   * must not be proposed again.
   */
  function analyze(data, state) {
    const st = state || {};
    const scenario = { surgePct: st.surgePct || 0, delayDays: st.delayDays || 0 };
    const approved = st.approved || [];
    const rejected = new Set(st.rejected || []);

    const positions = buildPositions(data, scenario, approved);
    const transfers = proposeTransfers(data, positions, scenario, approved, rejected);
    const expiry = expiryPlan(data, positions, transfers, approved);
    const procurement = procurementPlan(data, positions, transfers);
    for (const p of positions) p.explanation = explain(data, p, transfers, procurement);

    positions.sort((a, b) => RISK_ORDER[a.risk] - RISK_ORDER[b.risk] || (a.stockoutDay ?? 999) - (b.stockoutDay ?? 999) || (a.medicine.criticality === 'vital' ? -1 : 1));

    const wapes = positions.map((p) => p.wape).filter((w) => w !== null).sort((a, b) => a - b);
    const count = (r) => positions.filter((p) => p.risk === r).length;
    const kpis = {
      positions: positions.length,
      critical: count('critical'), high: count('high'), medium: count('medium'), low: count('low'),
      stockoutsIn14: positions.filter((p) => p.stockoutDay !== null && p.stockoutDay <= 14).length,
      expiryUnits: sum(expiry.map((e) => e.atRisk)),
      expiryValue: +sum(expiry.map((e) => e.valueAtRisk)).toFixed(2),
      expiryBatches: expiry.filter((e) => e.atRisk >= 1).length,
      transfers: transfers.length,
      transferValue: +sum(transfers.map((t) => t.value)).toFixed(2),
      rescuedValue: +sum(transfers.map((t) => t.rescuedValue)).toFixed(2),
      stockoutsResolvable: transfers.filter((t) => t.stockoutAfter === null || t.stockoutAfter > t.stockoutBefore + 7).length,
      approvedTransfers: approved.length,
      procurementLines: procurement.length,
      procurementCost: +sum(procurement.map((o) => o.cost)).toFixed(2),
      orderNow: procurement.filter((o) => o.orderByDay === 0).length,
      medianWape: wapes.length ? wapes[Math.floor(wapes.length / 2)] : null,
    };

    return { today: data.today, horizon: HORIZON, scenario, positions, transfers, approved, expiry, procurement, kpis };
  }

  /** Compact, model-readable summary of an analysis (also used for the built-in brief). */
  function snapshot(data, a) {
    const day = (d) => (d === null || d === undefined ? null : fmtDay(data.today, d));
    return {
      asOf: data.today, horizonDays: a.horizon, scenario: a.scenario, note: 'All data is simulated.',
      kpis: a.kpis,
      facilities: data.facilities.map((f) => ({ id: f.id, name: f.name, type: f.type, coldChain: f.coldChain })),
      shortages: a.positions.filter((p) => p.risk !== 'low').map((p) => ({
        facility: p.facility.short, medicine: p.medicine.name, criticality: p.medicine.criticality, risk: p.risk,
        onHand: Math.round(p.onHand), forecastPerDay: +p.avgDaily.toFixed(1), trendPct: Math.round(p.trendPct), stockoutIn: p.stockoutDay, stockoutDate: day(p.stockoutDay),
        leadTimeDays: p.leadTime, pStockoutInLeadTimePct: p.explanation.pStockoutPct, why: p.explanation.drivers, actions: p.explanation.actions,
      })),
      transferProposals: a.transfers.map((t) => ({ id: t.id, medicine: t.medicineName, from: t.fromShort, to: t.toShort, qty: t.qty, unit: t.unit, km: t.distanceKm, transitDays: t.transitDays, coldChain: t.coldChain, stockoutBeforeDay: t.stockoutBefore, stockoutAfterDay: t.stockoutAfter, unitsSavedFromExpiry: t.rescuedUnits, stockValue: t.value, transportCost: t.transportCost, failedChecks: t.checks.filter((c) => !c.ok).map((c) => c.label) })),
      approvedTransfers: a.approved.map((t) => ({ id: t.id, medicine: t.medicineName, from: t.fromShort, to: t.toShort, qty: t.qty })),
      expiryRisks: a.expiry.filter((e) => e.atRisk >= 1).slice(0, 25).map((e) => ({ lot: e.lot, facility: e.facilityShort, medicine: e.medicineName, qty: e.qty, expires: day(e.expiryDay), expiresInDays: e.expiryDay, unitsExpiringUnused: e.atRisk, valueAtRisk: e.valueAtRisk, action: e.action })),
      purchaseRecommendations: a.procurement.map((o) => ({ facility: o.facilityShort, medicine: o.medicineName, qty: o.qty, unit: o.unit, cost: o.cost, urgency: o.urgency, orderBy: day(o.orderByDay), expectedArrival: day(o.arrivalDay), arrivesAfterStockout: o.gap })),
    };
  }

  return { analyze, snapshot, forecast, backtest, project, fmtDay, dateOf, HORIZON, RISK_ORDER };
});
