/* UI: renders the engine's analysis and handles approvals, filters and the analyst panel. */
(function () {
  'use strict';
  const E = MedEngine;
  const STORE = 'medsentinel-state-v1';
  const data = MedData.generate({});

  const fresh = () => ({ surgePct: 0, delayDays: 0, approved: [], rejected: [] });
  let state = fresh();
  try {
    const saved = JSON.parse(localStorage.getItem(STORE));
    if (saved && saved.today === data.today) state = Object.assign(fresh(), saved);
  } catch (_) { /* storage unavailable: run without persistence */ }

  const TABS = ['overview', 'stockouts', 'expiry', 'transfers', 'procurement', 'analyst'];
  const ui = { tab: TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'overview', sel: null, facility: '', risk: '', q: '', answer: null, asking: false };
  let A = null;
  let posByKey = new Map();

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const n = (v) => Math.round(v).toLocaleString();
  const money = (v) => `$${Math.round(v).toLocaleString()}`;
  const day = (d) => E.fmtDay(data.today, d);
  const plural = (c, w) => `${c} ${w}${c === 1 ? '' : 's'}`;
  const GLYPH = { critical: '▲', high: '◆', medium: '●', low: '✓' };
  const RISK_LABEL = { critical: 'Critical', high: 'High', medium: 'Watch', low: 'OK' };
  const badge = (risk) => `<span class="badge risk-${risk}"><span class="g" aria-hidden="true">${GLYPH[risk]}</span>${RISK_LABEL[risk]}</span>`;

  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(Object.assign({ today: data.today }, state))); } catch (_) { /* ignore */ }
  }

  function recompute() {
    A = E.analyze(data, state);
    posByKey = new Map(A.positions.map((p) => [p.key, p]));
    save();
    render();
  }

  /* ---------- Tabs ---------- */
  function renderTabs() {
    const k = A.kpis;
    const tabs = [
      ['overview', 'Overview', null],
      ['stockouts', 'Stockout forecast', k.critical + k.high],
      ['expiry', 'Expiry', k.expiryBatches],
      ['transfers', 'Redistribution', A.transfers.length],
      ['procurement', 'Procurement', k.procurementLines],
      ['analyst', 'AI analyst', null],
    ];
    $('#tabs').innerHTML = tabs.map(([id, label, count]) => `<button role="tab" id="tab-${id}" aria-controls="view" aria-selected="${ui.tab === id}" tabindex="${ui.tab === id ? 0 : -1}" data-action="tab" data-tab="${id}">${label}${count ? `<span class="count" aria-label="${count} items">${count}</span>` : ''}</button>`).join('');
  }

  /* ---------- Overview ---------- */
  function viewOverview() {
    const k = A.kpis;
    const urgent = A.positions.filter((p) => p.risk === 'critical' || p.risk === 'high');
    const kpis = `
      <div class="kpis">
        <div class="kpi"><div class="label">Stockouts predicted within 14 days</div><div class="value">${k.stockoutsIn14}</div><div class="note">of ${k.positions} facility–medicine positions</div></div>
        <div class="kpi"><div class="label">Solvable by redistribution</div><div class="value">${k.transfers}</div><div class="note">transfer proposals awaiting approval${k.approvedTransfers ? `, ${k.approvedTransfers} approved` : ''}</div></div>
        <div class="kpi"><div class="label">Stock expiring unused</div><div class="value">${money(k.expiryValue)}</div><div class="note">${n(k.expiryUnits)} units in ${k.expiryBatches} batch${k.expiryBatches === 1 ? '' : 'es'}; ${money(k.rescuedValue)} recoverable by transfer</div></div>
        <div class="kpi"><div class="label">Orders to place today</div><div class="value">${k.orderNow}</div><div class="note">${k.procurementLines} lines, ${money(k.procurementCost)} over the next 3 weeks</div></div>
        <div class="kpi"><div class="label">Forecast error (14-day backtest)</div><div class="value">${k.medianWape === null ? '–' : `${Math.round(k.medianWape * 100)}%`}</div><div class="note">median weighted absolute error across positions</div></div>
      </div>`;

    const alerts = urgent.slice(0, 6).map((p) => `
      <div class="alert">
        <div class="row">${badge(p.risk)}<span class="title">${esc(p.medicine.name)} · ${esc(p.facility.short)}</span>${p.medicine.criticality === 'vital' ? '<span class="chip">Vital medicine</span>' : ''}</div>
        <p>${esc(p.explanation.headline)} ${esc(p.explanation.drivers[p.explanation.drivers.length > 2 ? 2 : 0] || '')}</p>
        <p class="next"><strong>Next step:</strong> ${esc(p.explanation.actions[0])} <button class="link" data-action="select" data-key="${p.key}">Why?</button></p>
      </div>`).join('');

    const head = data.facilities.map((f) => `<th scope="col" class="col" title="${esc(f.name)}">${esc(f.short)}</th>`).join('');
    const rows = data.medicines.map((m) => {
      const cells = data.facilities.map((f) => {
        const p = posByKey.get(`${f.id}|${m.id}`);
        if (!p) return '<td class="cell na" title="Not stocked: no cold storage"><span aria-hidden="true">–</span><span class="sr-only">Not stocked</span></td>';
        const text = p.stockoutDay === null ? `${A.horizon}+` : `${p.stockoutDay}d`;
        return `<td class="cell"><button class="risk-${p.risk}" data-action="select" data-key="${p.key}" title="${esc(p.explanation.headline)}" aria-label="${esc(`${m.name} at ${f.short}: ${p.stockoutDay === null ? `no stockout in ${A.horizon} days` : `stockout in ${plural(p.stockoutDay, 'day')}`}, ${RISK_LABEL[p.risk]}`)}">${p.risk === 'low' ? '' : `<span class="g" aria-hidden="true">${GLYPH[p.risk]}</span>`}${text}</button></td>`;
      }).join('');
      return `<tr><th scope="row">${esc(m.name)}${m.coldChain ? ' <span class="chip">Cold chain</span>' : ''}</th>${cells}</tr>`;
    }).join('');

    return `${kpis}
      <div class="grid two wide-right">
        <div class="card">
          <div class="card-head"><div><h2>Priority alerts</h2><div class="sub">Shortages that will hit before normal replenishment can arrive</div></div>
          ${urgent.length > 6 ? `<button class="btn ghost" data-action="tab" data-tab="stockouts">All ${urgent.length}</button>` : ''}</div>
          <div class="alerts">${alerts || '<div class="empty">No critical or high-risk shortages in this scenario.</div>'}</div>
        </div>
        <div class="card">
          <div class="card-head"><div><h2>Days until stockout</h2><div class="sub">Each cell is one medicine at one facility. Select a cell for the forecast and explanation.</div></div></div>
          <div class="table-wrap"><table class="matrix"><thead><tr><th scope="col">Medicine</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>
          <div class="legend">${['critical', 'high', 'medium'].map((r) => `<span><span class="risk-${r}"><span class="g">${GLYPH[r]}</span></span> ${RISK_LABEL[r]}${r === 'critical' ? ' (≤ 7 days)' : r === 'high' ? ' (inside lead time)' : ' (inside lead time + 14 days)'}</span>`).join('')}<span>${A.horizon}+ = no stockout in the outlook</span></div>
        </div>
      </div>`;
  }

  /* ---------- Stockouts ---------- */
  function filtered() {
    const q = ui.q.trim().toLowerCase();
    return A.positions.filter((p) => (!ui.facility || p.facility.id === ui.facility) && (!ui.risk || (ui.risk === 'atrisk' ? p.risk !== 'low' : p.risk === ui.risk)) && (!q || `${p.medicine.name} ${p.facility.name} ${p.medicine.category}`.toLowerCase().includes(q)));
  }

  function viewStockouts() {
    const list = filtered();
    const sel = posByKey.get(ui.sel) || list[0];
    const rows = list.map((p) => `
      <tr class="clickable ${sel && sel.key === p.key ? 'selected' : ''}" data-action="select" data-key="${p.key}" tabindex="0" aria-selected="${!!(sel && sel.key === p.key)}" aria-label="${esc(`${p.medicine.name} at ${p.facility.short}, ${RISK_LABEL[p.risk]}. Show forecast and explanation`)}">
        <td>${esc(p.medicine.name)}<div class="muted">${esc(p.facility.short)}</div></td>
        <td class="num">${n(p.onHand)}</td>
        <td class="num">${p.avgDaily.toFixed(1)}<div class="muted">${Math.abs(p.trendPct) >= 12 ? `${p.trendPct > 0 ? '↑' : '↓'} ${Math.abs(p.trendPct).toFixed(0)}%` : 'steady'}</div></td>
        <td class="num">${p.stockoutDay === null ? `${A.horizon}+ days` : `${day(p.stockoutDay)}<div class="muted">in ${plural(p.stockoutDay, 'day')}</div>`}</td>
        <td class="num">${Math.round(p.pStockout * 100)}%</td>
        <td>${badge(p.risk)}</td>
      </tr>`).join('');

    return `
      <div class="filters">
        <select data-filter="facility" aria-label="Facility"><option value="">All facilities</option>${data.facilities.map((f) => `<option value="${f.id}" ${ui.facility === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select>
        <select data-filter="risk" aria-label="Risk level">${[['', 'All risk levels'], ['atrisk', 'At risk only'], ['critical', 'Critical'], ['high', 'High'], ['medium', 'Watch'], ['low', 'OK']].map(([v, l]) => `<option value="${v}" ${ui.risk === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input type="search" data-filter="q" placeholder="Search medicine or facility" value="${esc(ui.q)}" aria-label="Search">
      </div>
      <div class="grid two">
        <div class="card">
          <div class="card-head"><div><h2>Predicted stockouts</h2><div class="sub">${list.length} positions, most urgent first. Risk is the chance of running out before supply can recover.</div></div></div>
          <div class="table-wrap" style="max-height:640px;overflow:auto"><table><thead><tr><th scope="col">Medicine / facility</th><th scope="col" class="num">On hand</th><th scope="col" class="num">Forecast / day</th><th scope="col" class="num">Stockout</th><th scope="col" class="num">Risk</th><th scope="col">Level</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="6" class="empty">No positions match these filters.</td></tr>'}</tbody></table></div>
        </div>
        <div class="card" id="detail" aria-live="polite">${sel ? detail(sel) : '<div class="empty">Select a position.</div>'}</div>
      </div>`;
  }

  function detail(p) {
    const x = p.explanation;
    const pending = A.transfers.find((t) => t.toId === p.facility.id && t.medicineId === p.medicine.id);
    const tableRows = [];
    for (let d = 0; d < 30; d++) tableRows.push(`<tr><td>${day(d)}</td><td class="num">${p.daily[d].toFixed(1)}</td><td class="num">${n(p.proj.stock[d])}</td>${pending ? `<td class="num">${n(pending.afterStock[d])}</td>` : ''}</tr>`);
    return `
      <div class="card-head"><div><h2>${esc(p.medicine.name)} · ${esc(p.facility.name)}</h2><div class="sub">${esc(p.medicine.category)} · ${p.medicine.criticality} · lead time ${p.leadTime} days${p.medicine.coldChain ? ' · cold chain' : ''}</div></div>${badge(p.risk)}</div>
      <div class="explain">
        <div class="headline">${esc(x.headline)}</div>
        <div class="facts">
          <div class="fact"><div class="k">On hand</div><div class="v">${n(p.onHand)}</div></div>
          <div class="fact"><div class="k">Forecast / day</div><div class="v">${p.avgDaily.toFixed(1)}</div></div>
          <div class="fact"><div class="k">Days of cover</div><div class="v">${isFinite(p.daysOfCover) ? Math.round(p.daysOfCover) : '∞'}</div></div>
          <div class="fact"><div class="k">Stockout risk</div><div class="v">${x.pStockoutPct}%</div></div>
          <div class="fact"><div class="k">Forecast error</div><div class="v">${p.wape === null ? '–' : `${Math.round(p.wape * 100)}%`}</div></div>
        </div>
        <h3>Why</h3><ul>${x.drivers.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>
        <h3>Recommended action</h3><ul>${x.actions.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>
        ${pending ? `<p style="margin-top:8px"><button class="btn primary" data-action="approve" data-id="${pending.id}">Approve ${pending.id}</button> <button class="link" data-action="tab" data-tab="transfers">Review proposal</button></p>` : ''}
      </div>
      <div class="chart-title">Daily consumption (${esc(p.medicine.unit)})</div>
      <div class="legend"><span><span class="sw" style="background:var(--series-1)"></span>Actual, last 60 days</span><span><span class="sw" style="background:var(--series-2)"></span>Forecast, next 45 days</span></div>
      <div class="chart" id="chartDemand"></div>
      <div class="chart-title">Projected stock on hand (${esc(p.medicine.unit)})</div>
      ${pending ? `<div class="legend"><span><span class="sw" style="background:var(--series-1)"></span>Current plan</span><span><span class="sw" style="background:var(--series-2)"></span>With transfer ${pending.id}</span></div>` : ''}
      <div class="chart" id="chartStock"></div>
      <details class="data"><summary>Data table, next 30 days</summary><div class="table-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col" class="num">Forecast demand</th><th scope="col" class="num">Projected stock</th>${pending ? '<th scope="col" class="num">With transfer</th>' : ''}</tr></thead><tbody>${tableRows.join('')}</tbody></table></div></details>`;
  }

  function drawCharts() {
    if (ui.tab !== 'stockouts') return;
    const demandEl = $('#chartDemand');
    if (!demandEl) return;
    const p = A.positions.find((x) => x.key === ui.sel) || filtered()[0];
    if (!p) return;
    const xFormat = (x) => day(x);
    const hist = p.hist.slice(-60).map((y, i) => ({ x: i - 60, y }));
    MedCharts.lineChart(demandEl, {
      label: `Daily consumption of ${p.medicine.name} at ${p.facility.name}`,
      series: [{ name: 'Actual', color: 'var(--series-1)', points: hist }, { name: 'Forecast', color: 'var(--series-2)', points: p.daily.slice(0, 45).map((y, i) => ({ x: i, y })) }],
      today: 0, xFormat, unit: `${p.medicine.unit}/day`,
    });
    const span = Math.min(A.horizon, Math.max(45, (p.stockoutDay || 0) + 30, p.leadTime + 30));
    const pending = A.transfers.find((t) => t.toId === p.facility.id && t.medicineId === p.medicine.id);
    const series = [{ name: 'Current plan', color: 'var(--series-1)', area: !pending, points: p.proj.stock.slice(0, span).map((y, i) => ({ x: i, y })) }];
    if (pending) series.push({ name: 'With transfer', color: 'var(--series-2)', points: pending.afterStock.slice(0, span).map((y, i) => ({ x: i, y })) });
    MedCharts.lineChart($('#chartStock'), {
      label: `Projected stock of ${p.medicine.name} at ${p.facility.name}`,
      series, xFormat, unit: p.medicine.unit,
      refs: [{ y: p.safetyStock, label: `Safety stock ${n(p.safetyStock)}` }],
      markers: p.stockoutDay !== null && p.stockoutDay < span ? [{ x: p.stockoutDay, y: 0, color: 'var(--critical)', label: `Stockout ${day(p.stockoutDay)}` }] : [],
    });
  }

  /* ---------- Expiry ---------- */
  function viewExpiry() {
    const k = A.kpis;
    const rows = A.expiry.map((e) => `
      <tr>
        <td>${esc(e.medicineName)}<div class="muted">${esc(e.facilityShort)} · ${esc(e.lot)}</div></td>
        <td class="num">${n(e.qty)}</td>
        <td class="num">${day(e.expiryDay)}<div class="muted">in ${plural(e.expiryDay, 'day')}</div></td>
        <td class="num">${e.atRisk ? n(e.atRisk) : '0'}</td>
        <td class="num">${e.atRisk ? money(e.valueAtRisk) : '–'}</td>
        <td class="detail"><strong>${esc(e.action)}</strong><div class="muted">${esc(e.detail)}</div></td>
      </tr>`).join('');
    return `
      <div class="kpis">
        <div class="kpi"><div class="label">Value expiring unused</div><div class="value">${money(k.expiryValue)}</div><div class="note">at forecast consumption, next ${A.horizon} days</div></div>
        <div class="kpi"><div class="label">Recoverable by redistribution</div><div class="value">${money(k.rescuedValue)}</div><div class="note">if pending transfer proposals are approved</div></div>
        <div class="kpi"><div class="label">Batches needing action</div><div class="value">${k.expiryBatches}</div><div class="note">${n(k.expiryUnits)} units will outlast their shelf life</div></div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>Batches approaching expiry</h2><div class="sub">"Expiring unused" is what remains after first-expiry-first-out dispensing at forecast demand.</div></div></div>
        <div class="table-wrap"><table><thead><tr><th scope="col">Medicine / facility / batch</th><th scope="col" class="num">Quantity</th><th scope="col" class="num">Expires</th><th scope="col" class="num">Expiring unused</th><th scope="col" class="num">Value at risk</th><th scope="col">Recommended action</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="empty">No batches at risk.</td></tr>'}</tbody></table></div>
      </div>`;
  }

  /* ---------- Transfers ---------- */
  function transferCard(t, approved) {
    const lines = t.lines.map((l) => `<tr><td>${esc(l.lot)}</td><td class="num">${n(l.qty)}</td><td class="num">${day(l.expiryDay)}</td></tr>`).join('');
    const after = t.stockoutAfter === null ? `none in ${A.horizon}-day outlook` : `day ${t.stockoutAfter} (${day(t.stockoutAfter)})`;
    return `
      <article class="transfer">
        <div class="route"><span>${esc(t.fromName)}</span><span class="arrow">→</span><span>${esc(t.toName)}</span></div>
        <div class="meta">
          <span class="chip">${esc(t.id)}</span>${badge(t.priority)}
          <span class="chip">${n(t.qty)} ${esc(t.unit)} of ${esc(t.medicineName)}</span>
          <span class="chip">${t.distanceKm} km · ${plural(t.transitDays, 'day')} transit</span>
          ${t.coldChain ? '<span class="chip">Cold chain</span>' : ''}
        </div>
        <p class="why">${esc(t.rationale)}</p>
        <div class="cols">
          <div>
            <h3>Constraint checks</h3>
            <ul class="checks">${t.checks.map((c) => `<li><span class="${c.ok ? 'ok' : 'warn'}" aria-label="${c.ok ? 'Passed' : 'Warning'}">${c.ok ? '✓' : '!'}</span><span><strong>${esc(c.label)}</strong><br><span class="d">${esc(c.detail)}</span></span></li>`).join('')}</ul>
          </div>
          <div>
            <h3>Batches to ship</h3>
            <table><thead><tr><th scope="col">Batch</th><th scope="col" class="num">Quantity</th><th scope="col" class="num">Expires</th></tr></thead><tbody>${lines}</tbody></table>
            <h3 style="margin-top:12px">Impact</h3>
            <table><tbody>
              <tr><td>Stockout at ${esc(t.toShort)}</td><td class="num">day ${t.stockoutBefore} → ${after}</td></tr>
              <tr><td>Unmet demand avoided</td><td class="num">${n(t.unmetAvoided)} ${esc(t.unit)}</td></tr>
              <tr><td>Saved from expiry</td><td class="num">${n(t.rescuedUnits)} ${esc(t.unit)} (${money(t.rescuedValue)})</td></tr>
              <tr><td>Stock value / transport</td><td class="num">${money(t.value)} / ${money(t.transportCost)}</td></tr>
            </tbody></table>
          </div>
        </div>
        <div class="actions">${approved
          ? `<span class="badge risk-low"><span class="g">✓</span>Approved · in transit</span><button class="btn ghost" data-action="undo" data-id="${t.id}">Undo approval</button>`
          : `<button class="btn primary" data-action="approve" data-id="${t.id}">Approve transfer</button><button class="btn" data-action="reject" data-id="${t.id}">Reject</button><span class="muted">Approval moves the stock in the plan and recalculates every forecast.</span>`}</div>
      </article>`;
  }

  function viewTransfers() {
    const k = A.kpis;
    return `
      <div class="kpis">
        <div class="kpi"><div class="label">Proposals awaiting approval</div><div class="value">${A.transfers.length}</div><div class="note">${money(k.transferValue)} of stock to move</div></div>
        <div class="kpi"><div class="label">Saved from expiry</div><div class="value">${money(k.rescuedValue)}</div><div class="note">surplus that would otherwise be written off</div></div>
        <div class="kpi"><div class="label">Approved, in transit</div><div class="value">${A.approved.length}</div><div class="note">${state.rejected.length ? `${plural(state.rejected.length, 'proposal')} rejected` : 'none rejected'}</div></div>
      </div>
      <div class="card" style="background:none;border:0;box-shadow:none;padding:0">
        ${A.transfers.map((t) => transferCard(t, false)).join('') || '<div class="card empty">No further redistribution is possible: either no shortages are predicted, or no facility has transferable surplus.</div>'}
        ${A.approved.length ? `<h2 style="margin:22px 0 12px;font-size:15px">Approved transfers</h2>${A.approved.map((t) => transferCard(t, true)).join('')}` : ''}
      </div>`;
  }

  /* ---------- Procurement ---------- */
  function viewProcurement() {
    const k = A.kpis;
    const rows = A.procurement.map((o) => `
      <tr>
        <td>${esc(o.medicineName)}<div class="muted">${esc(o.facilityShort)}</div></td>
        <td class="num">${n(o.qty)}<div class="muted">${o.packs} × ${o.packSize}</div></td>
        <td class="num">${money(o.cost)}</td>
        <td><strong>${esc(o.urgency)}</strong><div class="muted">by ${day(o.orderByDay)}</div></td>
        <td class="num">${day(o.arrivalDay)}<div class="muted">${o.leadTime}-day lead time</div></td>
        <td class="detail"><ul style="margin:0;padding-left:16px">${o.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></td>
      </tr>`).join('');
    return `
      <div class="kpis">
        <div class="kpi"><div class="label">Orders to place today</div><div class="value">${k.orderNow}</div><div class="note">${A.procurement.filter((o) => o.gap && o.orderByDay === 0).length} of them cannot arrive before stock runs out</div></div>
        <div class="kpi"><div class="label">Recommended spend</div><div class="value">${money(k.procurementCost)}</div><div class="note">${k.procurementLines} order lines due within 3 weeks</div></div>
      </div>
      <div class="card">
        <div class="card-head"><div><h2>Purchase recommendations</h2><div class="sub">Reorder point = forecast demand over the lead time + safety stock. Quantities cover lead time plus 30 days, rounded to whole packs.</div></div><button class="btn" data-action="csv">Export CSV</button></div>
        <div class="table-wrap"><table><thead><tr><th scope="col">Medicine / facility</th><th scope="col" class="num">Order quantity</th><th scope="col" class="num">Cost</th><th scope="col">When</th><th scope="col" class="num">Expected arrival</th><th scope="col">Why</th></tr></thead><tbody>${rows || '<tr><td colspan="6" class="empty">Nothing to order in the next 3 weeks.</td></tr>'}</tbody></table></div>
      </div>`;
  }

  /* ---------- Analyst ---------- */
  function briefHtml() {
    const k = A.kpis;
    const urgent = A.positions.filter((p) => p.risk === 'critical' || p.risk === 'high');
    const steps = [];
    for (const t of A.transfers.filter((x) => x.priority === 'critical')) steps.push(`Approve <strong>${esc(t.id)}</strong>: ${n(t.qty)} ${esc(t.unit)} of ${esc(t.medicineName)} from ${esc(t.fromShort)} to ${esc(t.toShort)} — stockout moves from day ${t.stockoutBefore} to ${t.stockoutAfter === null ? 'beyond the outlook' : `day ${t.stockoutAfter}`}${t.rescuedUnits ? `, and ${n(t.rescuedUnits)} units are saved from expiry` : ''}.`);
    for (const o of A.procurement.filter((x) => x.gap && !x.pendingIn).slice(0, 4)) steps.push(`Expedite ${n(o.qty)} ${esc(o.unit)} of ${esc(o.medicineName)} for ${esc(o.facilityShort)} (${money(o.cost)}): no network surplus can bridge the gap before ${day(o.arrivalDay)}.`);
    for (const e of A.expiry.filter((x) => x.action === 'Return or dispose').slice(0, 2)) steps.push(`Quarantine ${esc(e.lot)} at ${esc(e.facilityShort)}: ${n(e.atRisk)} ${esc(e.unit)} of ${esc(e.medicineName)} (${money(e.valueAtRisk)}) expire on ${day(e.expiryDay)} and cannot be moved in time. Seek supplier credit.`);
    const affected = {};
    for (const p of urgent) (affected[p.facility.short] ||= []).push(p.medicine.name);
    return `
      <div class="brief">
        <p>${urgent.length ? `<strong>${plural(urgent.length, 'position')}</strong> will run out before normal replenishment can arrive; ${k.stockoutsIn14} of them within 14 days.` : 'No shortage is predicted inside replenishment lead times.'} ${A.transfers.length ? `Redistribution can relieve ${plural(A.transfers.length, 'shortage')} and save ${money(k.rescuedValue)} of stock from expiring.` : ''} ${k.orderNow ? `${plural(k.orderNow, 'purchase order')} should be placed today.` : ''}${A.scenario.surgePct || A.scenario.delayDays ? ` <span class="muted">Scenario: demand +${A.scenario.surgePct}%, supplier delay +${A.scenario.delayDays} days.</span>` : ''}</p>
        ${Object.keys(affected).length ? `<h3>Facilities affected</h3><ul>${Object.entries(affected).map(([f, meds]) => `<li><strong>${esc(f)}</strong>: ${esc(meds.join(', '))}</li>`).join('')}</ul>` : ''}
        ${steps.length ? `<h3>What to do first</h3><ol>${steps.map((s) => `<li>${s}</li>`).join('')}</ol>` : ''}
      </div>`;
  }

  function localAnswer(question) {
    const q = question.toLowerCase();
    const words = (s) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);
    const facs = data.facilities.filter((f) => words(f.name).some((w) => q.includes(w)));
    const meds = data.medicines.filter((m) => words(m.name).some((w) => q.includes(w)) || q.includes(m.id));
    let hits = A.positions.filter((p) => (!facs.length || facs.includes(p.facility)) && (!meds.length || meds.includes(p.medicine)));
    if (!facs.length && !meds.length) hits = hits.filter((p) => p.risk !== 'low');
    else if (hits.length > 4) hits = hits.filter((p) => p.risk !== 'low').concat(hits.filter((p) => p.risk === 'low')).slice(0, 4);
    if (/expir|wast/.test(q) && !meds.length) {
      const list = A.expiry.filter((e) => e.atRisk >= 1 && (!facs.length || facs.some((f) => f.id === e.facilityId))).slice(0, 6);
      return `<p>${list.length ? 'Batches that will expire unused at forecast consumption:' : 'No batches are forecast to expire unused.'}</p><ul>${list.map((e) => `<li><strong>${esc(e.medicineName)} at ${esc(e.facilityShort)}</strong> (${esc(e.lot)}): ${n(e.atRisk)} ${esc(e.unit)}, ${money(e.valueAtRisk)}, expires ${day(e.expiryDay)}. ${esc(e.action)} — ${esc(e.detail)}</li>`).join('')}</ul>`;
    }
    if (!hits.length) return '<p>Nothing in the current analysis matches that question. Try naming a facility or a medicine.</p>';
    return hits.slice(0, 5).map((p) => `<p><strong>${esc(p.explanation.headline)}</strong></p><ul>${p.explanation.drivers.concat(p.explanation.actions.map((a) => `Action: ${a}`)).map((d) => `<li>${esc(d)}</li>`).join('')}</ul>`).join('');
  }

  function mdToHtml(text) {
    // Minimal rendering for model output: bold, bullets, paragraphs.
    const lines = esc(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').split('\n');
    let html = '';
    let inList = false;
    for (const line of lines) {
      const bullet = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)/);
      if (bullet) {
        if (!inList) { html += '<ul>'; inList = true; }
        html += `<li>${bullet[1]}</li>`;
      } else {
        if (inList) { html += '</ul>'; inList = false; }
        if (line.trim()) html += `<p>${line.replace(/^#+\s*/, '')}</p>`;
      }
    }
    return html + (inList ? '</ul>' : '');
  }

  async function ask(question) {
    if (!question.trim() || ui.asking) return;
    ui.asking = true;
    ui.answer = { q: question, who: 'Thinking…', html: '' };
    render();
    try {
      if (location.protocol === 'file:') throw new Error('offline');
      const res = await fetch('/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question, snapshot: E.snapshot(data, A) }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || 'unavailable');
      ui.answer = { q: question, who: `Claude (${esc(body.model)}), grounded in the current analysis`, html: mdToHtml(body.answer) };
    } catch (err) {
      const why = err.message === 'offline' || err instanceof TypeError ? 'The language model is not connected (run the server with credentials to enable it).' : `The language model could not answer: ${esc(err.message)}.`;
      ui.answer = { q: question, who: `Built-in explainer. ${why}`, html: localAnswer(question) };
    }
    ui.asking = false;
    render();
  }

  function viewAnalyst() {
    const suggestions = ['Why is Hilltop running out of amoxicillin?', 'Which facilities are most at risk this week?', 'What stock is about to expire, and what should we do?', 'What should we order today and why?'];
    return `
      <div class="grid two">
        <div class="card"><div class="card-head"><div><h2>Situation brief</h2><div class="sub">Generated from the current forecasts, transfer proposals and purchase plan</div></div></div>${briefHtml()}</div>
        <div class="card">
          <div class="card-head"><div><h2>Ask the analyst</h2><div class="sub">Questions are answered from the live analysis on screen, not from general knowledge.</div></div></div>
          <form class="ask" data-form="ask"><input name="q" placeholder="e.g. Why is Northgate short of insulin?" aria-label="Question" autocomplete="off" value="${ui.asking ? esc(ui.answer.q) : ''}"><button class="btn primary" ${ui.asking ? 'disabled' : ''}>Ask</button></form>
          <div class="suggest">${suggestions.map((s) => `<button data-action="suggest" data-q="${esc(s)}">${esc(s)}</button>`).join('')}</div>
          ${ui.answer ? `<div class="answer" role="region" aria-label="Answer" aria-live="polite"><p><strong>${esc(ui.answer.q)}</strong></p><div class="who">${ui.answer.who}</div>${ui.answer.html}</div>` : ''}
        </div>
      </div>`;
  }

  /* ---------- Render + events ---------- */
  function focusSelector(node) {
    if (!node || node === document.body || !node.dataset) return null;
    if (node.id) return `#${CSS.escape(node.id)}`;
    const d = node.dataset;
    if (d.filter) return `[data-filter="${d.filter}"]`;
    if (!d.action) return null;
    return `${node.tagName.toLowerCase()}[data-action="${d.action}"]${d.key ? `[data-key="${CSS.escape(d.key)}"]` : ''}${d.id ? `[data-id="${CSS.escape(d.id)}"]` : ''}${d.tab ? `[data-tab="${d.tab}"]` : ''}`;
  }

  function announce(message) {
    $('#status').textContent = message;
  }

  function render() {
    if (location.hash.slice(1) !== ui.tab) history.replaceState(null, '', `#${ui.tab}`);
    $('#asof').textContent = `As of ${E.dateOf(data.today, 0).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`;
    $('#view').setAttribute('aria-labelledby', `tab-${ui.tab}`);
    $('#surge').setAttribute('aria-valuetext', `plus ${state.surgePct} percent`);
    $('#delay').setAttribute('aria-valuetext', `plus ${plural(state.delayDays, 'day')}`);
    $('#surge').value = state.surgePct;
    $('#surgeOut').textContent = `+${state.surgePct}%`;
    $('#delay').value = state.delayDays;
    $('#delayOut').textContent = `+${plural(state.delayDays, 'day')}`;
    const views = { overview: viewOverview, stockouts: viewStockouts, expiry: viewExpiry, transfers: viewTransfers, procurement: viewProcurement, analyst: viewAnalyst };
    const active = document.activeElement;
    const keepFocus = active && active.dataset ? active.dataset.filter : null;
    const focusSel = focusSelector(active);
    renderTabs();
    $('#view').innerHTML = views[ui.tab]();
    drawCharts();
    // Re-rendering replaces the DOM; put keyboard focus back where it was.
    if (focusSel && !keepFocus) {
      const again = document.querySelector(focusSel);
      if (again) again.focus({ preventScroll: true });
      else if (active && active !== document.body) $('#view').focus({ preventScroll: true });
    }
    if (keepFocus === 'q') {
      const input = $('[data-filter=q]');
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    }
  }

  function exportCsv() {
    const header = ['Facility', 'Medicine', 'Quantity', 'Unit', 'Packs', 'Cost USD', 'Urgency', 'Order by', 'Expected arrival', 'Reason'];
    const cell = (v) => `"${String(v).replace(/"/g, '""')}"`;
    const lines = [header.map(cell).join(',')].concat(A.procurement.map((o) => [o.facilityShort, o.medicineName, o.qty, o.unit, o.packs, o.cost, o.urgency, day(o.orderByDay), day(o.arrivalDay), o.reasons[0]].map(cell).join(',')));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
    a.download = `purchase-recommendations-${data.today}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-action]');
    if (!t) return;
    const { action, id } = t.dataset;
    if (action === 'tab') { ui.tab = t.dataset.tab; render(); window.scrollTo({ top: 0 }); }
    else if (action === 'select') { ui.sel = t.dataset.key; const wasTab = ui.tab; ui.tab = 'stockouts'; if (wasTab !== 'stockouts') { ui.facility = ''; ui.risk = ''; ui.q = ''; } render(); if (wasTab !== 'stockouts') window.scrollTo({ top: 0 }); else if (window.innerWidth < 960) $('#detail').scrollIntoView({ behavior: 'smooth' }); }
    else if (action === 'approve') { const tr = A.transfers.find((x) => x.id === id); if (tr) { state.approved.push(tr); recompute(); announce(`Transfer ${tr.id} approved. ${plural(A.transfers.length, 'proposal')} awaiting approval.`); } }
    else if (action === 'reject') { const tr = A.transfers.find((x) => x.id === id); if (tr) { state.rejected.push(tr.baseId); recompute(); announce(`Transfer ${tr.id} rejected. ${plural(A.transfers.length, 'proposal')} awaiting approval.`); } }
    else if (action === 'undo') { state.approved = state.approved.filter((x) => x.id !== id); recompute(); announce(`Approval of ${id} undone.`); }
    else if (action === 'reset') { state = fresh(); ui.answer = null; recompute(); announce('Demo reset.'); }
    else if (action === 'csv') exportCsv();
    else if (action === 'suggest') ask(t.dataset.q);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr.clickable')) { e.preventDefault(); e.target.click(); }
    if (e.target.matches('[role=tab]') && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const i = TABS.indexOf(ui.tab);
      ui.tab = e.key === 'Home' ? TABS[0] : e.key === 'End' ? TABS[TABS.length - 1] : TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
      render();
      $(`#tab-${ui.tab}`).focus();
    }
  });
  document.addEventListener('input', (e) => {
    const f = e.target.dataset.filter;
    if (f) { ui[f] = e.target.value; ui.sel = null; render(); }
    else if (e.target.id === 'surge') { $('#surgeOut').textContent = `+${e.target.value}%`; }
    else if (e.target.id === 'delay') { $('#delayOut').textContent = `+${plural(+e.target.value, 'day')}`; }
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'surge') { state.surgePct = +e.target.value; recompute(); announce(`Scenario updated: ${A.kpis.stockoutsIn14} stockouts predicted within 14 days.`); }
    else if (e.target.id === 'delay') { state.delayDays = +e.target.value; recompute(); announce(`Scenario updated: ${A.kpis.stockoutsIn14} stockouts predicted within 14 days.`); }
  });
  document.addEventListener('submit', (e) => {
    if (e.target.dataset.form !== 'ask') return;
    e.preventDefault();
    ask(new FormData(e.target).get('q'));
  });
  let resizeTimer;
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawCharts, 150); });

  recompute();
})();
