/* The supporting market charts, the gauges read from them, and the table of index trends. */

const VX = window.VX;
const { K } = VX;
const { F, make, settle, parseDay, textWidth, frame, message, xAxis, tipRow, hover, cell, body, rangeKey } = VX.ui;

/* Where each gauge flips. The wording on the page reads these same numbers. */
const G = (VX.G = {
  dip: 5, /* % under the record close from which a fall is counted as a dip */
  correction: 10, /* % under the record close that is commonly called a correction */
  bear: 20, /* and a bear market */
  vix: K.edges[1], /* VIX at or above the top of the Normal zone */
  termFlat: 0.9, /* VIX divided by 3-month VIX: from here up the two are close together */
  term: 1, /* and from here up the near-term VIX is the higher one */
  breadth: 50, /* % of S&P 500 members above their own 200-day average */
  stress: 0, /* OFR Financial Stress Index: zero is the average */
  stressHigh: 2, /* and above this the record of the index changes clearly */
  stressLag: 2, /* sessions after which a value of the stress index is published */
  yieldMove: 1, /* change of the 10-year yield over a year, in points, that counts as a large move */
  curveFlat: 1, /* 10-year yield less than this many points above the 3-month yield: a flat curve */
});

dash.draw('g', (el) => {
  el.textContent = G[el.dataset.g] == null ? '—' : F.n0(G[el.dataset.g]);
});

const yearAgo = (series) => {
  /* the value about a year before the last one, by date */
  if (!series.t.length) return null;
  const last = parseDay(series.t[series.t.length - 1]);
  const target = d3.utcFormat('%Y-%m-%d')(d3.utcYear.offset(last, -1));
  const at = d3.bisectRight(series.t, target) - 1;
  return at >= 0 ? series.v[at] : null;
};

/* every extra series as two aligned lists: dates and values */
dash.calc('extras', {
  inputs: ['days'],
  optional: ['market'],
  fn: (days, market) => {
    const from = (id) => {
      const s = market && market.series && market.series[id];
      return s && Array.isArray(s.dates) && s.dates.length ? { t: s.dates, v: s.values } : { t: [], v: [] };
    };
    const vix3m = from('vix3m');
    const longer = new Map(vix3m.t.map((d, i) => [d, vix3m.v[i]]));
    const term = { t: [], v: [] };
    for (const d of days) {
      const other = longer.get(d.date);
      if (other) {
        term.t.push(d.date);
        term.v.push(VX.round(d.vix / other, 3));
      }
    }
    const dates = days.map((d) => d.date);
    /* a series from another calendar, as known on each S&P 500 day: its latest value on or before that day */
    const carry = (s) => {
      const out = new Array(dates.length).fill(null);
      let at = -1;
      for (let i = 0; i < dates.length; i++) {
        while (at + 1 < s.t.length && s.t[at + 1] <= dates[i]) at++;
        if (at >= 0) out[i] = s.v[at];
      }
      return out;
    };
    const known = (values, make) => {
      const out = { t: [], v: [] };
      values.forEach((value, i) => {
        const x = value == null ? null : make(value, i);
        if (x != null && isFinite(x)) {
          out.t.push(dates[i]);
          out.v.push(x);
        }
      });
      return out;
    };
    const y10 = from('y10');
    const y3m = from('y3m');
    const eurusd = from('eurusd');
    const long = carry(y10);
    const short = carry(y3m);
    const rate = carry(eurusd);
    return {
      drawdown: { t: dates, v: days.map((d) => d.drawdown) },
      term,
      breadth: from('breadth'),
      stress: from('stress'),
      eurusd,
      y10,
      y3m,
      /* 10-year yield less 3-month yield, in points */
      curve: known(long, (value, i) => (short[i] == null ? null : VX.round(value - short[i], 3))),
      spx: { t: dates, v: days.map((d) => d.spx) },
      /* the index as a euro investor holds it: its level divided by the dollars one euro buys */
      spxeur: known(rate, (value, i) => days[i].spx / value),
      stoxx: from('stoxx'),
      ndx: from('ndx'),
      carried: { y10: long, stress: carry(from('stress')) },
    };
  },
});

/* One entry per small chart: how to format it, where its reference lines sit, and what its latest value says. */
const MINI = {
  drawdown: {
    name: 'From the record close',
    tone: 'b',
    fmt: F.sp1,
    tick: (v) => F.p0(v),
    refs: [{ v: -G.correction, label: 'correction' }, { v: -G.bear, label: 'bear market' }],
    domain: (lo) => [Math.min(lo * 1.08, -(G.correction + 2)), 0],
    says: (v) => (v > -G.correction ? 'less than ' + G.correction + '% under the record' : v > -G.bear ? 'in a correction' : 'in a bear market'),
    stressed: (v) => v <= -G.correction,
  },
  term: {
    name: 'VIX ÷ 3-month VIX',
    tone: 'a',
    fmt: F.n2,
    tick: (v) => F.n2(v),
    refs: [{ v: G.term, label: 'equal' }],
    domain: (lo, hi) => [Math.min(lo, 0.75) - 0.02, Math.max(hi, 1.05) + 0.02],
    says: (v) => (v < G.term ? 'under 1: more fear priced for later than for now' : 'at or above 1: the fear is about right now'),
    stressed: (v) => v >= G.term,
  },
  breadth: {
    name: 'Members above their average',
    tone: 'b',
    fmt: F.p0,
    tick: (v) => F.p0(v),
    refs: [{ v: G.breadth, label: 'half' }],
    domain: () => [0, 100],
    says: (v) => (v >= G.breadth ? 'most members are in an uptrend' : 'most members are in a downtrend'),
    stressed: (v) => v < G.breadth,
  },
  stress: {
    name: 'Stress index',
    tone: 'c',
    fmt: F.s2,
    tick: (v) => F.s1(v),
    refs: [{ v: G.stress, label: 'average' }],
    domain: (lo, hi) => [Math.min(lo, -1) - 0.2, Math.max(hi, 1) + 0.2],
    says: (v) => (v <= G.stress ? 'stress is below average' : 'stress is above average'),
    stressed: (v) => v > G.stress,
  },
  eurusd: {
    name: 'US dollars per euro',
    tone: 'c',
    fmt: F.n4,
    tick: (v) => F.n2(v),
    refs: [],
    domain: (lo, hi) => [lo - (hi - lo) * 0.08 - 0.005, hi + (hi - lo) * 0.08 + 0.005],
    says: (v, series) => {
      const before = yearAgo(series);
      if (!before) return '';
      const move = 100 * (v / before - 1);
      return 'the euro is ' + F.sp1(move) + ' against the dollar over 12 months';
    },
  },
  curve: {
    name: '10-year less 3-month yield',
    tone: 'c',
    fmt: (v) => F.s2(v) + ' points',
    tick: (v) => F.s1(v),
    refs: [{ v: 0, label: 'equal' }],
    domain: (lo, hi) => [Math.min(lo, -0.5) - 0.2, Math.max(hi, 1) + 0.2],
    says: (v) => (v < 0 ? 'inverted: 3-month bills pay more than 10-year bonds' : 'normal: 10-year bonds pay more than 3-month bills'),
    stressed: (v) => v < 0,
  },
  y10: {
    name: '10-year yield',
    tone: 'c',
    fmt: (v) => F.n2(v) + '%',
    tick: (v) => F.n1(v) + '%',
    refs: [],
    domain: (lo, hi) => [Math.max(0, lo - (hi - lo) * 0.08 - 0.05), hi + (hi - lo) * 0.08 + 0.05],
    says: (v, series) => {
      const before = yearAgo(series);
      return before == null ? '' : F.s2(v - before) + ' points over 12 months';
    },
  },
};
VX.MINI = MINI;

/* the part of a series that falls inside the chosen chart range */
const inRange = (series) => {
  const all = dash.data('days').data || [];
  const span = K.ranges[rangeKey()];
  const first = all.length > span ? all[all.length - span].date : all.length ? all[0].date : '';
  const start = d3.bisectLeft(series.t, first);
  return { dates: series.t.slice(start), values: series.v.slice(start) };
};

const waiting = 'This chart fills in with the first daily update.';

dash.draw('minilast', (el) => {
  const def = MINI[el.dataset.chart];
  const extras = dash.data('extras');
  const series = extras.status === 'ok' ? extras.data[el.dataset.chart] : null;
  if (!series || !series.t.length) {
    el.textContent = '';
    return;
  }
  const last = series.v[series.v.length - 1];
  const words = def.says(last, series);
  const value = make('b', '', def.fmt(last));
  el.replaceChildren(value, ' on ' + F.date(series.t[series.t.length - 1]) + (words ? ': ' + words : ''));
});

dash.draw('mini', (el) => {
  const key = el.dataset.chart;
  const def = MINI[key];
  const state = settle(el, 'extras');
  if (state !== 'ok') {
    if (state === 'error') message(el, 'The price history didn’t load, so this chart can’t be drawn.');
    else el.replaceChildren();
    return;
  }
  const series = dash.data('extras').data[key];
  if (!series.t.length) return message(el, dash.data('market').status === 'error' ? 'This series didn’t load.' : waiting);
  if (!el.clientWidth) return;
  const { dates, values } = inRange(series);
  if (dates.length < 2) return message(el, 'Fewer than two readings in this range. Choose a longer one.');
  const t = dates.map(parseDay);
  const fr = frame(el, 210);
  const { svg } = fr;
  /* reference lines are named in the right margin where there is room for one, and inside the plot on a narrow screen */
  const outside = def.refs.length > 0 && fr.W >= 380;
  fr.right = outside ? Math.ceil(d3.max(def.refs, (ref) => textWidth(svg, ref.label, 'vx-zone-lab'))) + 14 : 14;
  fr.plotW = fr.W - fr.left - fr.right;
  const x = d3.scaleUtc([t[0], t[t.length - 1]], [fr.left, fr.W - fr.right]);
  const y = d3.scaleLinear(def.domain(d3.min(values), d3.max(values)), [fr.H - fr.bottom, fr.top]);
  const [low, high] = y.domain();

  for (const level of y.ticks(4)) {
    svg.append('line').attr('class', 'vx-grid').attr('x1', fr.left).attr('x2', fr.W - fr.right).attr('y1', y(level)).attr('y2', y(level));
    svg.append('text').attr('class', 'vx-ticktext').attr('x', fr.left - 6).attr('y', y(level)).attr('dy', '0.32em').attr('text-anchor', 'end').text(def.tick(level));
  }
  for (const ref of def.refs) {
    if (ref.v < low || ref.v > high) continue;
    svg.append('line').attr('class', 'vx-ref').attr('x1', fr.left).attr('x2', fr.W - fr.right).attr('y1', y(ref.v)).attr('y2', y(ref.v));
    if (outside) svg.append('text').attr('class', 'vx-zone-lab').attr('x', fr.W - fr.right + 8).attr('y', y(ref.v)).attr('dy', '0.32em').text(ref.label);
    else svg.append('text').attr('class', 'vx-zone-lab tb-reflab').attr('x', fr.left + 4).attr('y', y(ref.v) - 5).text(ref.label);
  }
  xAxis(svg.append('g'), fr, x);

  const lineClass = { a: 'vx-line-a', b: 'vx-line-b', c: 'tb-line-c' }[def.tone];
  const dotClass = { a: 'vx-dot-a', b: 'vx-dot-b', c: 'tb-dot-c' }[def.tone];
  const keyClass = { a: 'vx-key-a', b: 'vx-key-b', c: 'tb-key-c' }[def.tone];
  svg.append('path').attr('class', 'vx-line ' + lineClass).attr('d', d3.line((v, i) => x(t[i]), (v) => y(v))(values));
  const last = values.length - 1;
  svg.append('circle').attr('class', 'vx-dot ' + dotClass).attr('r', 4).attr('cx', x(t[last])).attr('cy', y(values[last]));
  svg.attr('aria-label', def.name + ', ' + F.date(dates[0]) + ' to ' + F.date(dates[last]) + '. Latest ' + def.fmt(values[last]) + ', lowest ' + def.fmt(d3.min(values)) + ', highest ' + def.fmt(d3.max(values)) + '.');

  hover(el, fr, t, x, [{ dot: dotClass, y: (i) => y(values[i]) }], (i) => [make('div', 'vx-tip-date', F.date(dates[i])), tipRow(keyClass, def.name, def.fmt(values[i]))]);
});

/* ---------- gauges ---------- */

dash.calc('gauges', {
  inputs: ['now', 'extras'],
  fn: (nowRows, extras) => {
    const now = nowRows[0];
    if (!now) return [];
    const latest = (key) => {
      const s = extras[key];
      return s && s.t.length ? { value: s.v[s.v.length - 1], date: s.t[s.t.length - 1] } : null;
    };
    const fromChart = (id, gauge, key, calm, stress) => {
      const at = latest(key);
      if (!at) return { id, gauge, reading: null, date: null, stressed: null, state: 'no data yet' };
      const on = MINI[key].stressed(at.value);
      return { id, gauge, reading: MINI[key].fmt(at.value), date: at.date, stressed: on ? 1 : 0, state: on ? stress : calm };
    };
    const vixOn = now.vix >= G.vix;
    const below = now.side === 'below';
    return [
      { id: 'vix', gauge: 'VIX level', reading: F.n2(now.vix) + ', ' + now.zone, date: now.date, stressed: vixOn ? 1 : 0, state: vixOn ? 'At or above ' + G.vix : 'Under ' + G.vix },
      { id: 'trend', gauge: 'S&P 500 trend', reading: F.sp1(now.gap200) + ' against its ' + K.avgDays + '-day average', date: now.date, stressed: below ? 1 : 0, state: below ? 'Below the average' : 'At or above the average' },
      fromChart('fall', 'Fall from the record', 'drawdown', 'Less than ' + G.correction + '%', G.correction + '% or more'),
      fromChart('term', 'VIX against 3-month VIX', 'term', 'Under 1', 'At or above 1'),
      fromChart('breadth', 'Stocks above their average', 'breadth', 'Half or more', 'Fewer than half'),
      fromChart('stress', 'Financial stress index', 'stress', 'Average or below', 'Above average'),
    ];
  },
});

dash.draw('gaugecount', (el) => {
  const gauges = dash.data('gauges');
  if (gauges.status !== 'ok') {
    el.textContent = '—';
    return;
  }
  const known = gauges.data.filter((g) => g.stressed != null);
  el.textContent = known.filter((g) => g.stressed === 1).length + ' of ' + known.length + ' show stress';
});

dash.draw('gauges', (tbody) => {
  body(tbody, ['gauges'], 3, () =>
    dash.data('gauges').data.map((g) => {
      const tr = make('tr');
      tr.dataset.key = g.id;
      const state = cell('', 'vx-t');
      if (g.stressed == null) state.append(make('span', 'vx-few', 'With the first daily update'));
      else state.append(VX.stateTag(g.state, g.stressed === 1));
      tr.append(cell(g.gauge, 'vx-l'), cell(g.reading == null ? '—' : g.reading, 'vx-t'), state);
      return tr;
    }),
  );
});

/* ---------- index trends ---------- */

dash.calc('indices', {
  inputs: ['days'],
  optional: ['universe'],
  fn: (days, universe) => {
    const n = days.length;
    if (!n) return [];
    const year = days.slice(-K.year);
    const last = days[n - 1];
    const high = d3.max(year, (d) => d.spx);
    const weekly = [];
    for (let i = year.length - 1; i >= 0; i -= 5) weekly.unshift(year[i].spx);
    const rows = [
      {
        s: 'S&P 500',
        n: 'S&P 500',
        note: 'US large companies',
        cur: 'pts',
        date: last.date,
        last: last.spx,
        d1: n > 1 ? VX.round(100 * (last.spx / days[n - 2].spx - 1), 1) : null,
        m12: n > K.year ? VX.round(100 * (last.spx / days[n - 1 - K.year].spx - 1), 1) : null,
        gap200: VX.round(100 * (last.spx / last.avg200 - 1), 1),
        from_high: VX.round(100 * (last.spx / high - 1), 1),
        spark: weekly,
      },
    ];
    const notes = { '^NDX': 'US technology-heavy', '^RUT': 'US small companies', '^STOXX': 'Europe, 600 companies', '^GDAXI': 'Germany, 40 companies', 'EUNL.DE': 'Developed world, priced in euro (iShares ETF)' };
    for (const r of (universe && universe.rows) || []) {
      if (!(r.s in notes) || r.last == null) continue;
      rows.push({
        s: r.s,
        n: r.s === 'EUNL.DE' ? 'MSCI World in euro' : r.n,
        note: notes[r.s],
        cur: r.cur,
        date: r.date,
        last: r.last,
        d1: r.d1,
        m12: r.m12,
        gap200: r.avg200 ? VX.round(100 * (r.last / r.avg200 - 1), 1) : null,
        from_high: r.hi52 ? VX.round(100 * (r.last / r.hi52 - 1), 1) : null,
        spark: r.spark,
      });
    }
    const order = ['S&P 500', '^NDX', '^RUT', '^STOXX', '^GDAXI', 'EUNL.DE'];
    return rows.sort((a, b) => order.indexOf(a.s) - order.indexOf(b.s));
  },
});

dash.draw('indices', (tbody) => {
  body(tbody, ['indices'], 7, () => {
    const rows = dash.data('indices').data;
    const out = rows.map((r) => {
      const tr = make('tr');
      tr.dataset.key = r.s;
      const name = cell('', 'vx-l');
      name.append(make('b', '', r.n), make('span', 'vx-span', r.note));
      const one = cell(r.d1 == null ? '—' : F.sp1(r.d1));
      if (r.d1 != null) one.classList.add(r.d1 > 0 ? 'vx-up' : r.d1 < 0 ? 'vx-down' : 'tb-flat');
      const line = cell('');
      line.append(VX.spark(r.spark, r.n + ' over the past year'));
      tr.append(name, cell(VX.money(r.last, r.cur)), one, cell(r.m12 == null ? '—' : F.sp1(r.m12)), cell(r.gap200 == null ? '—' : F.sp1(r.gap200)), cell(r.from_high == null ? '—' : F.sp1(r.from_high)), line);
      return tr;
    });
    if (rows.length === 1) {
      const tr = make('tr');
      const only = cell('The other markets appear with the first daily update.', 'vx-l vx-few');
      only.colSpan = 7;
      tr.append(only);
      out.push(tr);
    }
    return out;
  });
});
