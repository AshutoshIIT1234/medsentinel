/*
 * Simulated supply-chain data: facilities, medicines, 120 days of daily
 * consumption, batch-level inventory with expiry dates, and open purchase
 * orders. Everything is generated from a seeded PRNG so a given seed always
 * produces the same network. Day offsets are relative to "today" (day 0).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MedData = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HISTORY_DAYS = 120;

  const FACILITIES = [
    { id: 'F1', name: 'Riverside District Hospital', short: 'Riverside', type: 'District hospital', x: 0, y: 0, scale: 2.2, coldChain: true },
    { id: 'F2', name: 'Northgate Community Health Centre', short: 'Northgate', type: 'Community health centre', x: 18, y: 42, scale: 1.2, coldChain: true },
    { id: 'F3', name: 'Hilltop Primary Health Centre', short: 'Hilltop', type: 'Primary health centre', x: -35, y: 60, scale: 0.7, coldChain: false },
    { id: 'F4', name: 'Lakeside Sub-District Hospital', short: 'Lakeside', type: 'Sub-district hospital', x: 64, y: -20, scale: 1.5, coldChain: true },
    { id: 'F5', name: 'Eastfield Rural Clinic', short: 'Eastfield', type: 'Rural clinic', x: 110, y: 35, scale: 0.45, coldChain: false },
    { id: 'F6', name: 'Southbank Maternity & Child Hospital', short: 'Southbank', type: 'Maternity hospital', x: -22, y: -48, scale: 1.3, coldChain: true },
  ];

  const MEDICINES = [
    { id: 'amox', name: 'Amoxicillin 500 mg', category: 'Antibiotic', unit: 'capsules', unitCost: 0.06, leadTimeDays: 14, packSize: 100, baseDaily: 90, criticality: 'vital' },
    { id: 'para', name: 'Paracetamol 500 mg', category: 'Analgesic', unit: 'tablets', unitCost: 0.02, leadTimeDays: 10, packSize: 100, baseDaily: 160, criticality: 'essential' },
    { id: 'ors', name: 'ORS sachets', category: 'Rehydration', unit: 'sachets', unitCost: 0.12, leadTimeDays: 10, packSize: 50, baseDaily: 40, criticality: 'vital', seasonal: true },
    { id: 'zinc', name: 'Zinc 20 mg', category: 'Rehydration', unit: 'tablets', unitCost: 0.03, leadTimeDays: 14, packSize: 100, baseDaily: 30, criticality: 'essential' },
    { id: 'al', name: 'Artemether-lumefantrine', category: 'Antimalarial', unit: 'courses', unitCost: 0.9, leadTimeDays: 21, packSize: 30, baseDaily: 14, criticality: 'vital', seasonal: true },
    { id: 'metf', name: 'Metformin 500 mg', category: 'Diabetes', unit: 'tablets', unitCost: 0.03, leadTimeDays: 14, packSize: 100, baseDaily: 110, criticality: 'essential' },
    { id: 'amlo', name: 'Amlodipine 5 mg', category: 'Hypertension', unit: 'tablets', unitCost: 0.02, leadTimeDays: 14, packSize: 100, baseDaily: 70, criticality: 'essential' },
    { id: 'salb', name: 'Salbutamol inhaler', category: 'Respiratory', unit: 'inhalers', unitCost: 1.8, leadTimeDays: 21, packSize: 10, baseDaily: 5, criticality: 'vital' },
    { id: 'ceft', name: 'Ceftriaxone 1 g injection', category: 'Antibiotic', unit: 'vials', unitCost: 0.7, leadTimeDays: 21, packSize: 10, baseDaily: 12, criticality: 'vital' },
    { id: 'ins', name: 'Insulin soluble 10 mL', category: 'Diabetes', unit: 'vials', unitCost: 4.5, leadTimeDays: 28, packSize: 10, baseDaily: 4, criticality: 'vital', coldChain: true },
    { id: 'oxy', name: 'Oxytocin 10 IU', category: 'Maternal health', unit: 'ampoules', unitCost: 0.4, leadTimeDays: 21, packSize: 10, baseDaily: 6, criticality: 'vital', coldChain: true },
    { id: 'ifa', name: 'Iron + folic acid', category: 'Maternal health', unit: 'tablets', unitCost: 0.01, leadTimeDays: 10, packSize: 100, baseDaily: 80, criticality: 'essential' },
  ];

  // Hand-placed situations so the demo always contains the textbook cases:
  // an imminent stockout next to a surplus that is about to expire, a
  // cold-chain shortage, a shortage with no donor, and stock too close to
  // expiry to move.
  const SCRIPTED = {
    'F3|amox': { cover: 4, po: false },
    'F1|amox': { cover: 150, po: false, batches: [[0.55, 38], [0.45, 300]] },
    'F2|ins': { cover: 6, po: false },
    'F4|ins': { cover: 140, po: false, batches: [[0.5, 45], [0.5, 260]] },
    'F5|ors': { cover: 3, po: false },
    'F4|ors': { cover: 120, po: false, batches: [[0.4, 60], [0.6, 400]] },
    'F6|oxy': { cover: 5, po: false },
    'F1|oxy': { cover: 26, po: false },
    'F2|oxy': { cover: 22, po: false },
    'F4|oxy': { cover: 24, po: false },
    'F2|para': { cover: 200, po: false, batches: [[0.6, 12], [0.4, 420]] },
  };

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function toISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function distanceKm(a, b) {
    // Straight-line distance with a 1.3 road-winding factor.
    return Math.round(Math.hypot(a.x - b.x, a.y - b.y) * 1.3);
  }

  function generate(options) {
    const opts = options || {};
    const todayISO = opts.today || toISO(new Date());
    const seed = opts.seed == null ? 20260 : opts.seed;
    const rand = mulberry32(seed);
    const normal = () => {
      const u = Math.max(rand(), 1e-9);
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
    };
    const between = (lo, hi) => lo + rand() * (hi - lo);

    const [yy, mm, dd] = todayISO.split('-').map(Number);
    const todayDow = new Date(yy, mm - 1, dd).getDay();
    const dowOf = (offset) => (((todayDow + offset) % 7) + 7) % 7;

    const history = {};
    const batches = [];
    const purchaseOrders = [];
    let lotCounter = 1000;
    let poCounter = 500;

    for (const f of FACILITIES) {
      const weekendFactor = f.scale > 1.25 ? 0.85 : 0.55; // hospitals stay busier at weekends
      for (const m of MEDICINES) {
        if (m.coldChain && !f.coldChain) continue; // no fridge, no cold-chain stock
        const key = `${f.id}|${m.id}`;
        const base = m.baseDaily * f.scale * between(0.65, 1.35);
        const trendRoll = rand();
        const trendPerDay = trendRoll < 0.2 ? between(0.001, 0.004) : trendRoll > 0.88 ? -between(0.001, 0.003) : 0;
        const surge = m.seasonal ? between(0.35, 0.8) : 0;

        const series = [];
        for (let i = 0; i < HISTORY_DAYS; i++) {
          const offset = i - HISTORY_DAYS;
          const dow = dowOf(offset);
          let mean = base * (1 + trendPerDay * i);
          if (dow === 0 || dow === 6) mean *= weekendFactor;
          if (surge && i >= HISTORY_DAYS - 35) mean *= 1 + surge * Math.min(1, (i - (HISTORY_DAYS - 35)) / 20);
          const value = mean + normal() * Math.sqrt(mean) * 1.3;
          series.push(Math.max(0, Math.round(value)));
        }
        history[key] = series;

        const recent = series.slice(-14).reduce((s, v) => s + v, 0) / 14;
        const script = SCRIPTED[key];
        let cover;
        const roll = rand();
        if (script) cover = script.cover;
        else if (roll < 0.12) cover = between(4, 11);
        else if (roll < 0.7) cover = between(26, 62);
        else cover = between(85, 190);
        const total = Math.max(1, Math.round(cover * Math.max(recent, 0.5)));

        let split;
        if (script && script.batches) split = script.batches;
        else if (cover > 80) split = rand() < 0.6 ? [[0.45, Math.round(between(20, 80))], [0.55, Math.round(between(200, 520))]] : [[0.5, Math.round(between(150, 300))], [0.5, Math.round(between(320, 540))]];
        else if (cover > 20) split = [[0.4, Math.round(between(70, 220))], [0.6, Math.round(between(240, 540))]];
        else split = [[1, Math.round(between(90, 400))]];

        let assigned = 0;
        split.forEach(([share, expiryDay], idx) => {
          const qty = idx === split.length - 1 ? total - assigned : Math.round(total * share);
          assigned += qty;
          if (qty <= 0) return;
          batches.push({ id: `B${lotCounter}`, lot: `LOT-${m.id.toUpperCase()}-${lotCounter++}`, facilityId: f.id, medicineId: m.id, qty, expiryDay });
        });

        const wantsPo = script ? script.po : cover < 62 && rand() < 0.4;
        if (wantsPo) {
          const qty = Math.ceil((recent * between(25, 40)) / m.packSize) * m.packSize;
          purchaseOrders.push({ id: `PO-${poCounter++}`, facilityId: f.id, medicineId: m.id, qty, etaDay: Math.round(between(3, m.leadTimeDays)) });
        }
      }
    }

    return { today: todayISO, todayDow, seed, historyDays: HISTORY_DAYS, facilities: FACILITIES, medicines: MEDICINES, history, batches, purchaseOrders };
  }

  return { generate, distanceKm, toISO, HISTORY_DAYS };
});
