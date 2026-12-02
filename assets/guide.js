/* What to make of each graph: the record of the S&P 500 after every reading of an indicator, the sentence
   that states today's reading against that record, and the comparison charts that have no states. */

const VX = window.VX;
const { K, G } = VX;
const { F, make, settle, parseDay, textWidth, frame, message, xAxis, tipRow, hover, cell, body, higherCell, rangeKey, horizonKey } = VX.ui;

/* Every reading an indicator can take, in the order shown. The same thresholds draw the reference lines. */
const READINGS = {
  vix: K.zones.map((zone, i) => [zone, zone + ', ' + VX.span(i)]),
  trend: [
    ['above', 'At or above the ' + K.avgDays + '-day average'],
    ['below', 'Below the ' + K.avgDays + '-day average'],
  ],
  gauges3: [
    ['0', 'None of the three under stress'],
    ['1', 'One of the three under stress'],
    ['2', 'Two of the three under stress'],
    ['3', 'All three under stress'],
  ],
  drawdown: [
    ['near', 'Less than ' + G.dip + '% under the record'],
    ['dip', G.dip + '% to ' + G.correction + '% under the record'],
    ['correction', G.correction + '% to ' + G.bear + '% under the record (correction)'],
    ['bear', G.bear + '% or more under the record (bear market)'],
  ],
  term: [
    ['normal', 'Ratio under ' + G.termFlat],
    ['flat', 'Ratio from ' + G.termFlat + ' to ' + G.term],
    ['inverted', 'Ratio at ' + G.term + ' or above'],
  ],
  stress: [
    ['below', 'Index at zero or below'],
    ['above', 'Index above zero, up to ' + G.stressHigh],
    ['high', 'Index above ' + G.stressHigh],
  ],
  y10: [
    ['fell', 'Yield down more than ' + G.yieldMove + ' point over a year'],
    ['steady', 'Yield within ' + G.yieldMove + ' point of a year earlier'],
    ['rose', 'Yield up more than ' + G.yieldMove + ' point over a year'],
  ],
  curve: [
    ['steep', '10-year yield ' + G.curveFlat + ' point or more above the 3-month yield'],
    ['flat', '10-year yield less than ' + G.curveFlat + ' point above the 3-month yield'],
    ['inverted', '10-year yield below the 3-month yield (inverted)'],
  ],
};
const stateOf = {
  drawdown: (v) => (v > -G.dip ? 'near' : v > -G.correction ? 'dip' : v > -G.bear ? 'correction' : 'bear'),
  term: (v) => (v >= G.term ? 'inverted' : v >= G.termFlat ? 'flat' : 'normal'),
  stress: (v) => (v > G.stressHigh ? 'high' : v > G.stress ? 'above' : 'below'),
  y10: (v) => (v > G.yieldMove ? 'rose' : v < -G.yieldMove ? 'fell' : 'steady'),
  curve: (v) => (v < 0 ? 'inverted' : v < G.curveFlat ? 'flat' : 'steep'),
};

/* One row per indicator and reading: how many days, in how many separate stretches, and what the
   S&P 500 did over the chosen look-ahead, entering at the next close. The "all" row covers the same days. */
dash.calc('followed', {
  inputs: ['days', 'extras'],
  fn: (days, extras) => {
    const n = days.length;
    const ahead = K.horizons[horizonKey()];
    const change = new Array(n).fill(null);
    for (let t = 0; t + 1 + ahead < n; t++) change[t] = 100 * (days[t + 1 + ahead].spx / days[t + 1].spx - 1);
    const rows = [];
    const add = (ind, state, nowKey) => {
      const first = state.findIndex((s) => s != null);
      if (first < 0) return;
      const groups = new Map(READINGS[ind].map(([key]) => [key, { days: 0, spells: 0, changes: [] }]));
      const all = { days: 0, changes: [] };
      let before = null;
      for (let t = first; t < n; t++) {
        const s = state[t];
        if (s != null) {
          const g = groups.get(s);
          g.days++;
          if (s !== before) g.spells++;
          all.days++;
          if (change[t] != null) {
            g.changes.push(change[t]);
            all.changes.push(change[t]);
          }
        }
        before = s;
      }
      const current = nowKey === undefined ? state[n - 1] : nowKey;
      const push = (key, label, g, order) => {
        const st = VX.stats(g.changes);
        rows.push({ id: ind + '|' + key, ind, key, label, order, days: g.days, spells: g.spells == null ? null : g.spells, measured: st.n, higher: st.higher, avg: st.avg, bad: st.bad, now: key === current ? 1 : 0, since: days[first].date });
      };
      READINGS[ind].forEach(([key, label], i) => push(key, label, groups.get(key), i));
      push('all', 'All days since ' + F.year(days[first].date), { ...all, spells: null }, READINGS[ind].length);
    };

    add('vix', days.map((d) => d.zone));
    add('trend', days.map((d) => (d.spx >= d.avg200 ? 'above' : 'below')));
    add('drawdown', days.map((d) => stateOf.drawdown(d.drawdown)));
    add('gauges3', days.map((d) => String((d.vix >= G.vix ? 1 : 0) + (d.spx < d.avg200 ? 1 : 0) + (d.drawdown <= -G.correction ? 1 : 0))));

    /* a series on the S&P 500 calendar, by date */
    const onDays = (series) => {
      const at = new Map(series.t.map((d, i) => [d, series.v[i]]));
      return days.map((d) => (at.has(d.date) ? at.get(d.date) : null));
    };
    const fromValues = (ind, values, nowValue) => add(ind, values.map((v) => (v == null ? null : stateOf[ind](v))), nowValue === undefined ? undefined : nowValue == null ? null : stateOf[ind](nowValue));
    if (extras.term.t.length) fromValues('term', onDays(extras.term));
    if (extras.curve.t.length) fromValues('curve', onDays(extras.curve));
    if (extras.y10.t.length) {
      const y = extras.carried.y10;
      fromValues('y10', y.map((v, t) => (v == null || t < K.year || y[t - K.year] == null ? null : v - y[t - K.year])));
    }
    if (extras.stress.t.length) {
      /* a value is published two sessions late, so each day is filed under what was known on it;
         today's reading is the latest published value */
      const s = extras.carried.stress;
      fromValues('stress', s.map((v, t) => (t < G.stressLag ? null : s[t - G.stressLag])), extras.stress.v[extras.stress.v.length - 1]);
    }
    return rows;
  },
});

/* How often a calendar year brought a fall of 10% or 20% from a high set within it */
dash.calc('falls', {
  inputs: ['spx', 'days'],
  fn: (spxRows, days) => {
    const rows = [...spxRows].sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!rows.length) return [];
    const lastYear = +rows[rows.length - 1].date.slice(0, 4);
    const years = [];
    let high = null;
    let year = null;
    let entry = null;
    for (const r of rows) {
      const y = +r.date.slice(0, 4);
      const close = +r.close;
      if (y !== year) {
        /* a new year starts from the last close of the one before */
        if (entry) years.push(entry);
        entry = high == null ? null : { year: y, start: high.last, top: high.last, fall: 0, end: close };
        year = y;
      }
      if (entry) {
        entry.top = Math.max(entry.top, close);
        entry.fall = Math.min(entry.fall, 100 * (close / entry.top - 1));
        entry.end = close;
      }
      high = { last: close };
    }
    const full = years.filter((e) => days.length && e.year >= +F.year(days[0].date) && e.year < lastYear);
    if (!full.length) return [];
    const deep = full.filter((e) => e.fall <= -G.correction);
    return [
      {
        first: full[0].year,
        last: full[full.length - 1].year,
        years: full.length,
        fell10: deep.length,
        fell20: full.filter((e) => e.fall <= -G.bear).length,
        fell10_up: deep.filter((e) => e.end > e.start).length,
        median: VX.round(d3.median(full, (e) => e.fall), 1),
      },
    ];
  },
});

/* the latest value of each supporting series and the range it has moved in, for the sentences that quote them */
dash.calc('latest', {
  inputs: ['extras'],
  fn: (extras) =>
    ['term', 'breadth', 'stress', 'eurusd', 'y10', 'y3m', 'curve'].map((id) => {
      const s = extras[id];
      if (!s || !s.t.length) return { id, value: null, date: null, first: null, low: null, high: null };
      return { id, value: s.v[s.v.length - 1], date: s.t[s.t.length - 1], first: s.t[0], low: d3.min(s.v), high: d3.max(s.v) };
    }),
});

/* ---------- today's reading against the record ---------- */

const waitingWords = 'This record fills in with the daily update.';

/* the sentence under a graph: today's reading, and what followed readings like it */
const sentence = (el, r) => {
  const lead = make('b', '', 'Today: ' + r.label + '.');
  const ahead = K.horizonWords[horizonKey()];
  if (r.higher == null) return el.replaceChildren(lead, ' No day like this is old enough yet to show what followed over ' + ahead + '.');
  const thin = r.measured < K.few ? ' Only ' + F.n0(r.measured) + ' such days, so read it loosely.' : '';
  el.replaceChildren(
    lead,
    ' After days like this since ' + F.year(r.since) + ', the S&P 500 stood higher ' + ahead + ' later ',
    make('b', '', F.p0(r.higher)),
    ' of the time, by ',
    make('b', '', F.sp1(r.avg)),
    ' on average; one time in ten the result was worse than ',
    make('b', '', F.sp1(r.bad)),
    '. All days in that period: ' + F.p0(r.base.higher) + ', ' + F.sp1(r.base.avg) + ', ' + F.sp1(r.base.bad) + '.' + thin,
  );
};

dash.draw('usenow', (el) => {
  const ind = el.dataset.ind;
  if (ind === 'regime') {
    /* the VIX graph is read together with the trend, so its sentence uses both */
    if (settle(el, 'today', 'now') !== 'ok') return el.replaceChildren();
    const d = dash.data('today').data[0];
    const now = dash.data('now').data[0];
    if (!d || !now) return el.replaceChildren();
    return sentence(el, {
      label: 'VIX ' + d.zone + ', S&P 500 ' + d.trend + ' its ' + K.avgDays + '-day average',
      since: now.first_date,
      higher: d.higher,
      avg: d.avg,
      bad: d.bad,
      measured: d.days,
      base: { higher: d.base_higher, avg: d.base_avg, bad: d.base_bad },
    });
  }
  const state = settle(el, 'followed');
  if (state !== 'ok') return el.replaceChildren(state === 'error' ? 'The record didn’t load.' : '');
  const rows = dash.data('followed').data.filter((r) => r.ind === ind);
  const now = rows.find((r) => r.now === 1);
  const all = rows.find((r) => r.key === 'all');
  if (!rows.length || !all) return el.replaceChildren(make('span', 'vx-few', waitingWords));
  if (!now) return el.replaceChildren(make('span', 'vx-few', 'Today’s reading is not known yet.'));
  const label = ind === 'vix' ? 'VIX ' + now.label : now.label.charAt(0).toLowerCase() + now.label.slice(1);
  sentence(el, { ...now, label, base: all });
});

dash.draw('usetable', (tbody) => {
  const ind = tbody.dataset.ind;
  body(tbody, ['followed'], 5, () => {
    const rows = dash.data('followed').data.filter((r) => r.ind === ind);
    const all = rows.find((r) => r.key === 'all');
    if (!rows.length) {
      const tr = make('tr');
      const only = cell(waitingWords, 'vx-l vx-few');
      only.colSpan = 5;
      tr.append(only);
      return [tr];
    }
    return rows.map((r) => {
      const tr = make('tr', r === all ? 'vx-total' : '');
      tr.dataset.key = r.id;
      const name = cell('', 'vx-l');
      name.append(make('b', '', r.label));
      if (r.now === 1) name.append(make('span', 'vx-tag', 'Today'));
      const count = cell(F.n0(r.days));
      if (r.spells != null) count.append(make('span', 'vx-span', F.n0(r.spells) + (r.spells === 1 ? ' stretch' : ' stretches')));
      const few = r.measured < K.few;
      const tone = (few ? 'vx-few ' : '') + (r.now === 1 ? 'vx-here' : '');
      tr.append(
        name,
        count,
        few || r.higher == null ? cell(r.higher == null ? '—' : F.p0(r.higher), tone) : higherCell(r.higher, all && all.higher, tone),
        cell(r.avg == null ? '—' : F.sp1(r.avg), tone),
        cell(r.bad == null ? '—' : F.sp1(r.bad), tone),
      );
      return tr;
    });
  });
});

/* ---------- two lines set to 100 at the start of the range ---------- */

const PAIRS = {
  fx: { a: 'spx', b: 'spxeur', an: 'S&P 500 in dollars', bn: 'S&P 500 in euro', ac: 'b', bc: 'c' },
  region: { a: 'spxeur', b: 'stoxx', an: 'S&P 500 in euro', bn: 'STOXX Europe 600', ac: 'c', bc: 'a' },
  tech: { a: 'spx', b: 'ndx', an: 'S&P 500', bn: 'Nasdaq-100', ac: 'b', bc: 'a' },
};
VX.PAIRS = PAIRS;
const lineClass = { a: 'vx-line-a', b: 'vx-line-b', c: 'tb-line-c' };
const dotClass = { a: 'vx-dot-a', b: 'vx-dot-b', c: 'tb-dot-c' };
const keyClass = { a: 'vx-key-a', b: 'vx-key-b', c: 'tb-key-c' };

/* both series on the days they share within the chosen range, each as a level with 100 at the first of them */
const pairView = (key) => {
  const def = PAIRS[key];
  const extras = dash.data('extras');
  if (extras.status !== 'ok') return null;
  const a = extras.data[def.a];
  const b = extras.data[def.b];
  if (!a.t.length || !b.t.length) return { def, dates: [] };
  const all = dash.data('days').data || [];
  const span = K.ranges[rangeKey()];
  const first = all.length > span ? all[all.length - span].date : all[0].date;
  const other = new Map(b.t.map((d, i) => [d, b.v[i]]));
  const dates = [];
  const av = [];
  const bv = [];
  for (let i = d3.bisectLeft(a.t, first); i < a.t.length; i++) {
    const match = other.get(a.t[i]);
    if (match == null) continue;
    dates.push(a.t[i]);
    av.push(a.v[i]);
    bv.push(match);
  }
  if (dates.length < 2) return { def, dates };
  const level = (values) => values.map((v) => (100 * v) / values[0]);
  return { def, dates, a: level(av), b: level(bv) };
};
VX.pairView = pairView;

dash.draw('pairnow', (el) => {
  const view = pairView(el.dataset.pair);
  if (!view || view.dates.length < 2) return el.replaceChildren();
  const last = view.dates.length - 1;
  const a = view.a[last] - 100;
  const b = view.b[last] - 100;
  el.replaceChildren(
    make('b', '', 'Since ' + F.date(view.dates[0]) + ':'),
    ' ' + view.def.an + ' ',
    make('b', '', F.sp1(a)),
    ', ' + view.def.bn + ' ',
    make('b', '', F.sp1(b)),
    '. The gap is ' + F.n1(Math.abs(b - a)) + ' points in favour of ' + (b >= a ? view.def.bn : view.def.an) + '.',
  );
});

dash.draw('pair', (el) => {
  const state = settle(el, 'extras');
  if (state !== 'ok') {
    if (state === 'error') message(el, 'The price history didn’t load, so this chart can’t be drawn.');
    else el.replaceChildren();
    return;
  }
  const view = pairView(el.dataset.pair);
  if (!view.dates.length) return message(el, 'This chart fills in with the daily update.');
  if (view.dates.length < 2) return message(el, 'Fewer than two shared days in this range. Choose a longer one.');
  if (!el.clientWidth) return;
  const { def, dates } = view;
  const t = dates.map(parseDay);
  const fr = frame(el, 230);
  const { svg } = fr;
  fr.right = Math.ceil(textWidth(svg, '+888.8%', 'vx-lab')) + 14;
  fr.plotW = fr.W - fr.left - fr.right;
  const values = view.a.concat(view.b);
  const log = K.ranges[rangeKey()] > 5 * K.year; /* long views use a ratio scale, so equal moves look equal */
  const x = d3.scaleUtc([t[0], t[t.length - 1]], [fr.left, fr.W - fr.right]);
  const y = (log ? d3.scaleLog() : d3.scaleLinear()).domain([d3.min(values) * 0.97, d3.max(values) * 1.03]).range([fr.H - fr.bottom, fr.top]);
  const [low, high] = y.domain();
  const ticks = log ? [25, 50, 100, 200, 400, 800, 1600, 3200, 6400].filter((v) => v >= low && v <= high) : y.ticks(4);
  for (const level of ticks) {
    svg.append('line').attr('class', level === 100 ? 'vx-ref' : 'vx-grid').attr('x1', fr.left).attr('x2', fr.W - fr.right).attr('y1', y(level)).attr('y2', y(level));
    svg.append('text').attr('class', 'vx-ticktext').attr('x', fr.left - 6).attr('y', y(level)).attr('dy', '0.32em').attr('text-anchor', 'end').text(F.n0(level));
  }
  if (log) svg.append('text').attr('class', 'vx-zone-lab').attr('x', fr.W - fr.right - 6).attr('y', fr.H - fr.bottom - 8).attr('text-anchor', 'end').text('log scale');
  xAxis(svg.append('g'), fr, x);
  svg.append('path').attr('class', 'vx-line ' + lineClass[def.ac]).attr('d', d3.line((v, i) => x(t[i]), (v) => y(v))(view.a));
  svg.append('path').attr('class', 'vx-line ' + lineClass[def.bc]).attr('d', d3.line((v, i) => x(t[i]), (v) => y(v))(view.b));
  const last = dates.length - 1;
  /* the change of each line at its end, kept apart when the two end close together */
  const ends = [
    { v: view.a[last], dot: dotClass[def.ac] },
    { v: view.b[last], dot: dotClass[def.bc] },
  ].map((e) => ({ ...e, py: y(e.v), ly: y(e.v) }));
  const [upper, lower] = ends[0].py <= ends[1].py ? ends : [ends[1], ends[0]];
  if (lower.ly - upper.ly < 14) {
    const mid = (lower.ly + upper.ly) / 2;
    upper.ly = mid - 7;
    lower.ly = mid + 7;
  }
  for (const e of ends) {
    svg.append('circle').attr('class', 'vx-dot ' + e.dot).attr('r', 4).attr('cx', x(t[last])).attr('cy', e.py);
    svg.append('text').attr('class', 'vx-lab').attr('x', fr.W - fr.right + 8).attr('y', e.ly).attr('dy', '0.32em').text(F.sp1(e.v - 100));
  }
  svg.attr('aria-label', def.an + ' and ' + def.bn + ', both set to 100 on ' + F.date(dates[0]) + '. By ' + F.date(dates[last]) + ': ' + def.an + ' ' + F.sp1(view.a[last] - 100) + ', ' + def.bn + ' ' + F.sp1(view.b[last] - 100) + '.');
  hover(
    el,
    fr,
    t,
    x,
    [
      { dot: dotClass[def.ac], y: (i) => y(view.a[i]) },
      { dot: dotClass[def.bc], y: (i) => y(view.b[i]) },
    ],
    (i) => [make('div', 'vx-tip-date', F.date(dates[i])), tipRow(keyClass[def.ac], def.an, F.sp1(view.a[i] - 100)), tipRow(keyClass[def.bc], def.bn, F.sp1(view.b[i] - 100))],
  );
});

/* ---------- sectors ---------- */

dash.calc('sectors', {
  inputs: ['universe'],
  fn: (universe) => {
    /* S&P 500 members only: US shares added to the price feed on request are not part of the index.
       A file written before the members were marked has no mark at all; there, every US share is one. */
    const marked = (universe.rows || []).some((r) => r.sp);
    const members = (universe.rows || []).filter((r) => (marked ? r.sp : r.g === 'US') && !r.old && r.side != null && r.sec);
    const row = (name, list) => ({
      sector: name,
      stocks: list.length,
      above: VX.round((100 * list.filter((r) => r.side === 'above').length) / list.length, 0),
      m12: VX.round(d3.median(list, (r) => r.m12), 1),
      m3: VX.round(d3.median(list, (r) => r.m3), 1),
    });
    if (!members.length) return [];
    const rows = d3.groups(members, (r) => r.sec).map(([name, list]) => row(name, list));
    rows.sort((a, b) => b.above - a.above || b.m12 - a.m12);
    return [...rows, { ...row('All members', members), total: 1 }];
  },
});

dash.draw('sectornow', (el) => {
  const sectors = dash.data('sectors');
  if (sectors.status !== 'ok' || sectors.data.length < 3) return el.replaceChildren();
  const rows = sectors.data.filter((r) => !r.total);
  const all = sectors.data.find((r) => r.total);
  const top = rows[0];
  const bottom = rows[rows.length - 1];
  el.replaceChildren(make('b', '', 'Today:'), ' broadest uptrend in ' + top.sector + ' (' + F.p0(top.above) + ' of its stocks above their average), narrowest in ' + bottom.sector + ' (' + F.p0(bottom.above) + '). All members: ' + F.p0(all.above) + '.');
});

dash.draw('sectors', (tbody) => {
  if (dash.data('universe').status === 'missing') {
    tbody.closest('.vx-scroll').classList.remove('dash-skeleton');
    const tr = make('tr');
    const only = cell('Sector figures fill in with the daily update.', 'vx-l vx-few');
    only.colSpan = 5;
    tr.append(only);
    return tbody.replaceChildren(tr);
  }
  body(tbody, ['sectors'], 5, () => {
    const rows = dash.data('sectors').data;
    const all = rows.find((r) => r.total);
    return rows.map((r) => {
      const tr = make('tr', r.total ? 'vx-total' : '');
      tr.dataset.key = r.sector;
      const name = cell('', 'vx-l');
      name.append(make('b', '', r.sector));
      tr.append(name, cell(F.n0(r.stocks)), higherCell(r.above, all && all.above), cell(r.m12 == null ? '—' : F.sp1(r.m12)), cell(r.m3 == null ? '—' : F.sp1(r.m3)));
      return tr;
    });
  });
});
