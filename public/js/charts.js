/*
 * Small dependency-free SVG line chart: one y-axis, hairline grid, 2px lines,
 * optional area wash, a labelled marker, a vertical "today" rule, and a
 * crosshair tooltip. Series are [{ name, color, points: [{x, y}], dashed, area }].
 */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';

  function niceMax(v) {
    if (v <= 0) return 1;
    const pow = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * pow >= v) return m * pow;
    return 10 * pow;
  }

  function fmtTick(v, compact) {
    if (compact) return v >= 1000 ? `${+(v / 1000).toFixed(1)}K` : `${v}`;
    return Math.round(v).toLocaleString();
  }

  function el(name, attrs, parent) {
    const node = document.createElementNS(NS, name);
    for (const k in attrs) node.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(node);
    return node;
  }

  function lineChart(container, cfg) {
    container.innerHTML = '';
    const W = Math.max(320, container.clientWidth);
    const H = cfg.height || 210;
    const m = { l: 46, r: 16, t: 16, b: 24 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    const xs = cfg.series.flatMap((s) => s.points.map((p) => p.x));
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);
    const dataMax = Math.max(...cfg.series.flatMap((s) => s.points.map((p) => p.y)), ...(cfg.refs || []).map((r) => r.y), 1);
    const yMax = niceMax(dataMax * 1.05);
    const compact = yMax >= 10000;
    const sx = (x) => m.l + ((x - xMin) / (xMax - xMin || 1)) * iw;
    const sy = (y) => m.t + ih - (y / yMax) * ih;

    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': cfg.label || 'Chart' }, container);

    for (let i = 0; i <= 4; i++) {
      const v = (yMax / 4) * i;
      el('line', { x1: m.l, x2: W - m.r, y1: sy(v), y2: sy(v), stroke: i === 0 ? 'var(--axis)' : 'var(--grid)', 'stroke-width': 1 }, svg);
      el('text', { x: m.l - 8, y: sy(v) + 4, 'text-anchor': 'end' }, svg).textContent = fmtTick(v, compact);
    }
    const step = Math.max(7, Math.ceil((xMax - xMin) / Math.max(3, Math.floor(iw / 90)) / 7) * 7);
    for (let x = Math.ceil(xMin / step) * step; x <= xMax; x += step) {
      el('text', { x: sx(x), y: H - 6, 'text-anchor': 'middle' }, svg).textContent = cfg.xFormat(x);
    }

    if (cfg.today !== undefined && cfg.today > xMin && cfg.today < xMax) {
      el('line', { x1: sx(cfg.today), x2: sx(cfg.today), y1: m.t, y2: m.t + ih, stroke: 'var(--axis)', 'stroke-width': 1 }, svg);
      el('text', { x: sx(cfg.today) + 5, y: m.t + 9 }, svg).textContent = 'Today';
    }
    for (const r of cfg.refs || []) {
      el('line', { x1: m.l, x2: W - m.r, y1: sy(r.y), y2: sy(r.y), stroke: 'var(--ink-2)', 'stroke-width': 1, 'stroke-opacity': 0.55 }, svg);
      el('text', { x: W - m.r, y: sy(r.y) - 5, 'text-anchor': 'end' }, svg).textContent = r.label;
    }

    for (const s of cfg.series) {
      if (!s.points.length) continue;
      const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('');
      if (s.area) el('path', { d: `${d}L${sx(s.points[s.points.length - 1].x)},${sy(0)}L${sx(s.points[0].x)},${sy(0)}Z`, fill: s.color, 'fill-opacity': 0.1 }, svg);
      const attrs = { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
      if (s.dashed) attrs['stroke-dasharray'] = '5 5';
      el('path', attrs, svg);
    }

    for (const mk of cfg.markers || []) {
      if (mk.x < xMin || mk.x > xMax) continue;
      el('circle', { cx: sx(mk.x), cy: sy(mk.y), r: 5, fill: mk.color, stroke: 'var(--surface)', 'stroke-width': 2 }, svg);
      const right = sx(mk.x) < W - 150;
      el('text', { x: sx(mk.x) + (right ? 9 : -9), y: sy(mk.y) - 9, 'text-anchor': right ? 'start' : 'end', class: 'mark' }, svg).textContent = mk.label;
    }

    // Hover layer: crosshair snaps to the nearest day, tooltip lists every series.
    const cross = el('line', { y1: m.t, y2: m.t + ih, stroke: 'var(--ink-2)', 'stroke-width': 1, visibility: 'hidden' }, svg);
    const dots = cfg.series.map((s) => el('circle', { r: 4, fill: s.color, stroke: 'var(--surface)', 'stroke-width': 2, visibility: 'hidden' }, svg));
    const tip = document.createElement('div');
    tip.className = 'tip';
    container.appendChild(tip);
    const maps = cfg.series.map((s) => new Map(s.points.map((p) => [p.x, p.y])));
    const hit = el('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent' }, svg);

    function show(clientX) {
      const box = svg.getBoundingClientRect();
      const px = ((clientX - box.left) / box.width) * W;
      const x = Math.round(Math.min(xMax, Math.max(xMin, xMin + ((px - m.l) / iw) * (xMax - xMin))));
      cross.setAttribute('x1', sx(x));
      cross.setAttribute('x2', sx(x));
      cross.setAttribute('visibility', 'visible');
      let rows = '';
      cfg.series.forEach((s, i) => {
        const y = maps[i].get(x);
        if (y === undefined) return dots[i].setAttribute('visibility', 'hidden');
        dots[i].setAttribute('cx', sx(x));
        dots[i].setAttribute('cy', sy(y));
        dots[i].setAttribute('visibility', 'visible');
        rows += `<div><span class="sw" style="background:${s.color}"></span>${s.name}: <b>${Math.round(y).toLocaleString()}</b> ${cfg.unit || ''}</div>`;
      });
      tip.innerHTML = `<div class="muted">${cfg.xFormat(x, true)}</div>${rows}`;
      tip.style.display = 'block';
      const left = (sx(x) / W) * box.width;
      tip.style.left = `${left > box.width - 190 ? left - tip.offsetWidth - 10 : left + 12}px`;
      tip.style.top = `${m.t}px`;
    }
    function hide() {
      cross.setAttribute('visibility', 'hidden');
      dots.forEach((d) => d.setAttribute('visibility', 'hidden'));
      tip.style.display = 'none';
    }
    hit.addEventListener('mousemove', (e) => show(e.clientX));
    hit.addEventListener('mouseleave', hide);
    hit.addEventListener('touchstart', (e) => show(e.touches[0].clientX), { passive: true });
    hit.addEventListener('touchmove', (e) => show(e.touches[0].clientX), { passive: true });
  }

  root.MedCharts = { lineChart };
})(typeof self !== 'undefined' ? self : this);
