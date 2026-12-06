const test = require('node:test');
const assert = require('node:assert/strict');
const MedData = require('../public/js/data.js');
const Engine = require('../public/js/engine.js');

const data = MedData.generate({ today: '2026-12-06', seed: 20260 });
const base = Engine.analyze(data, {});
const find = (a, fid, mid) => a.positions.find((p) => p.key === `${fid}|${mid}`);

test('data generation is deterministic', () => {
  const again = MedData.generate({ today: '2026-12-06', seed: 20260 });
  assert.deepEqual(again.batches, data.batches);
  assert.deepEqual(again.history['F1|amox'], data.history['F1|amox']);
});

test('FEFO projection: stockout day and expiry waste', () => {
  const daily = new Array(30).fill(10);
  const p = Engine.project([{ id: 'a', qty: 100, expiryDay: 5 }, { id: 'b', qty: 50, expiryDay: 999 }], daily, 30);
  // Batch a: 5 days x 10 used, 50 expire. Batch b covers days 5-9, stockout on day 10.
  assert.equal(p.expired.a, 50);
  assert.equal(p.stockoutDay, 10);
  assert.equal(p.stock[4], 100);
  assert.equal(p.stock[5], 40);
});

test('forecast tracks a flat series and a weekly pattern', () => {
  const flat = Engine.forecast(new Array(120).fill(20), 0, 14);
  for (const v of flat.daily) assert.ok(Math.abs(v - 20) < 0.5);
  const weekly = [];
  for (let i = 0; i < 119; i++) weekly.push(i % 7 === 0 ? 5 : 20);
  const w = Engine.forecast(weekly, 0, 14);
  assert.ok(Math.min(...w.daily) < 8 && Math.max(...w.daily) > 17);
});

test('scripted scenario: Hilltop amoxicillin is critical and gets a transfer', () => {
  const p = find(base, 'F3', 'amox');
  assert.equal(p.risk, 'critical');
  assert.ok(p.stockoutDay <= 7);
  const tr = base.transfers.find((t) => t.toId === 'F3' && t.medicineId === 'amox');
  assert.ok(tr, 'a transfer is proposed');
  assert.ok(tr.stockoutAfter === null || tr.stockoutAfter > tr.stockoutBefore);
});

test('transfer proposals respect stock, expiry and cold-chain constraints', () => {
  assert.ok(base.transfers.length > 0);
  const batchById = Object.fromEntries(data.batches.map((b) => [b.id, b]));
  const facById = Object.fromEntries(data.facilities.map((f) => [f.id, f]));
  const medById = Object.fromEntries(data.medicines.map((m) => [m.id, m]));
  const drawn = {};
  for (const t of base.transfers) {
    assert.notEqual(t.fromId, t.toId);
    assert.equal(t.qty, t.lines.reduce((s, l) => s + l.qty, 0));
    for (const l of t.lines) {
      const b = batchById[l.batchId];
      assert.equal(b.facilityId, t.fromId);
      assert.equal(b.medicineId, t.medicineId);
      drawn[l.batchId] = (drawn[l.batchId] || 0) + l.qty;
      assert.ok(drawn[l.batchId] <= b.qty, 'never ships more than the batch holds');
      assert.ok(b.expiryDay - t.transitDays >= 14, 'enough shelf life on arrival');
    }
    if (medById[t.medicineId].coldChain) {
      assert.ok(facById[t.fromId].coldChain && facById[t.toId].coldChain);
      assert.ok(t.distanceKm <= 120);
    }
    const donor = find(base, t.fromId, t.medicineId);
    assert.notEqual(donor.risk, 'critical', 'never takes stock from a facility in crisis');
  }
});

test('approving a transfer moves stock and improves the recipient', () => {
  const tr = base.transfers.find((t) => t.toId === 'F3' && t.medicineId === 'amox');
  const after = Engine.analyze(data, { approved: [tr] });
  const before = find(base, 'F3', 'amox');
  const now = find(after, 'F3', 'amox');
  assert.ok(now.stockoutDay === null || now.stockoutDay > before.stockoutDay);
  const donorBefore = find(base, tr.fromId, 'amox');
  const donorNow = find(after, tr.fromId, 'amox');
  assert.equal(Math.round(donorBefore.onHand - donorNow.onHand), tr.qty);
  assert.ok(!after.transfers.some((t) => t.id === tr.id), 'approved proposal is not proposed again under the same id');
});

test('rejecting a proposal stops it being proposed again', () => {
  const tr = base.transfers[0];
  const after = Engine.analyze(data, { rejected: [tr.baseId] });
  assert.ok(!after.transfers.some((t) => t.baseId === tr.baseId));
});

test('procurement orders are whole packs and cover at-risk positions', () => {
  for (const o of base.procurement) {
    assert.ok(o.qty > 0);
    assert.equal(o.qty % o.packSize, 0);
    assert.ok(o.arrivalDay === o.orderByDay + o.leadTime);
  }
  const oxy = base.procurement.find((o) => o.key === 'F6|oxy');
  assert.ok(oxy && oxy.orderByDay === 0, 'the no-donor shortage is ordered today');
});

test('a demand surge never reduces risk', () => {
  const surged = Engine.analyze(data, { surgePct: 50 });
  const bad = (a) => a.kpis.critical + a.kpis.high;
  assert.ok(bad(surged) >= bad(base));
});

test('stock too close to expiry is not redistributed', () => {
  const row = base.expiry.find((e) => e.facilityId === 'F2' && e.medicineId === 'para' && e.expiryDay <= 21);
  assert.ok(row && row.atRisk > 0);
  assert.equal(row.action, 'Return or dispose');
});

test('every position has finite numbers and an explanation', () => {
  for (const p of base.positions) {
    for (const v of [p.onHand, p.avgDaily, p.safetyStock, p.rop, p.pStockout, p.need, p.surplus]) assert.ok(Number.isFinite(v) && v >= 0, `${p.key} has a bad number`);
    assert.ok(p.pStockout <= 1);
    assert.ok(p.explanation.headline && p.explanation.drivers.length && p.explanation.actions.length);
    assert.ok(['critical', 'high', 'medium', 'low'].includes(p.risk));
  }
});

test('facilities without cold storage hold no cold-chain medicines', () => {
  const coldMeds = new Set(data.medicines.filter((m) => m.coldChain).map((m) => m.id));
  const noFridge = new Set(data.facilities.filter((f) => !f.coldChain).map((f) => f.id));
  assert.ok(!data.batches.some((b) => coldMeds.has(b.medicineId) && noFridge.has(b.facilityId)));
});

test('a supplier delay lengthens lead times and never reduces risk', () => {
  const delayed = Engine.analyze(data, { delayDays: 14 });
  assert.equal(find(delayed, 'F3', 'amox').leadTime, find(base, 'F3', 'amox').leadTime + 14);
  const atRisk = (a) => a.positions.filter((p) => p.risk !== 'low').length;
  assert.ok(atRisk(delayed) >= atRisk(base));
});

test('expiry rows are consistent with the batches they describe', () => {
  const batchById = Object.fromEntries(data.batches.map((b) => [b.id, b]));
  for (const e of base.expiry) {
    assert.ok(e.atRisk <= e.qty);
    assert.equal(batchById[e.batchId].expiryDay, e.expiryDay);
    assert.ok(e.action && e.detail);
  }
});

test('snapshot is compact, serialisable and mirrors the analysis', () => {
  const snap = Engine.snapshot(data, base);
  const json = JSON.stringify(snap);
  assert.ok(json.length < 100 * 1024);
  assert.equal(snap.transferProposals.length, base.transfers.length);
  assert.equal(snap.purchaseRecommendations.length, base.procurement.length);
  assert.equal(snap.shortages.length, base.positions.filter((p) => p.risk !== 'low').length);
});

test('backtest returns null for short histories and a ratio otherwise', () => {
  assert.equal(Engine.backtest(new Array(20).fill(5), 0), null);
  const w = Engine.backtest(new Array(120).fill(5), 0);
  assert.ok(w !== null && w < 0.05);
});

test('projection handles empty stock and late arrivals', () => {
  const none = Engine.project([], [5, 5, 5], 3);
  assert.equal(none.stockoutDay, 0);
  const late = Engine.project([{ id: 'po', qty: 100, expiryDay: 9999, availableDay: 2 }], [5, 5, 5, 5], 4);
  assert.equal(late.stockoutDay, 0);
  assert.equal(late.stock[2], 95);
});
