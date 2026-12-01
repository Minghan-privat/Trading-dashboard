/* Trading dashboard: the drawings for the VIX and S&P 500 parts, and the helpers every other file draws with.
   The words are in index.html; this file only fills what the data decides. */

const VX = window.VX;
const K = VX.K;
const parseDay = d3.utcParse('%Y-%m-%d');
/* a signed figure: a real minus sign, a plus where asked, and no sign on a rounded zero */
const signed = (digits, plus, unit) => (x) => {
  const body = d3.format(',.' + digits + 'f')(Math.abs(x));
  return (+body.replace(/,/g, '') === 0 ? '' : x < 0 ? '−' : plus ? '+' : '') + body + unit;
};
const pct = (digits, plus) => signed(digits, plus, '%');
const F = {
  n0: d3.format(',.0f'),
  n1: d3.format(',.1f'),
  n2: d3.format(',.2f'),
  s2: signed(2, true, ''),
  p0: pct(0),
  p1: pct(1),
  sp0: pct(0, true),
  sp1: pct(1, true),
  sp2: pct(2, true),
  x1: (x) => d3.format(',.1f')(x) + '×',
  date: (s) => d3.utcFormat('%b %-d, %Y')(parseDay(s)),
  day: (s) => d3.utcFormat('%b %-d')(parseDay(s)),
  year: (s) => d3.utcFormat('%Y')(parseDay(s)),
  text: (s) => String(s),
};
const show = (value, format) => (value == null || value === '' ? '—' : F[format || 'text'](value));
const horizonKey = () => (K.horizons[dash.params().horizon] ? dash.params().horizon : '12m');
const rangeKey = () => (K.ranges[dash.params().range] ? dash.params().range : '1y');
const make = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

/* 'ok' once every source has loaded; otherwise the reason, with the placeholder kept only while loading */
const settle = (el, ...ids) => {
  const states = ids.map((id) => dash.data(id).status);
  const loading = states.includes('loading');
  el.classList.toggle('dash-skeleton', loading);
  return states.every((s) => s === 'ok') ? 'ok' : loading ? 'loading' : states.includes('error') ? 'error' : 'waiting';
};
const rowFor = (el, rows) => {
  if (!Array.isArray(rows)) return null;
  if (el.dataset.where) {
    const tests = el.dataset.where.split('&').map((part) => part.split('=').map(decodeURIComponent));
    return rows.find((r) => tests.every(([column, value]) => String(r[column]) === value)) || null;
  }
  return rows[+(el.dataset.row || 0)] || null;
};

/* ---------- words and numbers ---------- */

/* any single value: the element names its source, field, row and format */
dash.draw('v', (el) => {
  const ok = settle(el, el.dataset.source) === 'ok';
  const row = ok ? rowFor(el, dash.data(el.dataset.source).data) : null;
  const value = row ? row[el.dataset.field] : null;
  el.textContent = show(value, el.dataset.fmt);
  if (el.dataset.tone === 'updown') {
    el.classList.toggle('vx-up', value > 0);
    el.classList.toggle('vx-down', value < 0);
  }
});

/* a fixed reference from VX.K, so the page's wording follows the arithmetic */
dash.draw('k', (el) => {
  const name = el.dataset.k || '';
  const value = name.startsWith('edge') ? K.edges[+name.slice(4)] : K[name];
  el.textContent = value == null ? '—' : F.n0(value);
});

dash.draw('hl', (el) => {
  el.textContent = K.horizonWords[horizonKey()];
});

dash.draw('age', (el) => {
  const now = dash.data('now');
  const d = now.status === 'ok' ? now.data[0] : null;
  el.textContent = d ? F.n0(Math.floor((Date.now() - Date.parse(d.date)) / 864e5)) : '—';
});

/* the zone as five pips and a word, so the level never rests on colour */
dash.draw('zone', (el) => {
  const ok = settle(el, 'now') === 'ok';
  const d = ok ? dash.data('now').data[0] : null;
  if (!d) {
    el.replaceChildren('—');
    return;
  }
  const level = K.zones.indexOf(d.zone) + 1;
  const pips = make('span', 'vx-pips');
  pips.setAttribute('role', 'img');
  pips.setAttribute('aria-label', 'Level ' + level + ' of ' + K.zones.length);
  K.zones.forEach((_, i) => pips.append(make('i', i < level ? 'on' : '')));
  const name = make('b', '', d.zone);
  name.dataset.source = 'now';
  name.dataset.field = 'zone';
  name.dataset.row = '0';
  el.replaceChildren(pips, name, make('span', '', d.zone_span));
});

/* ---------- controls and the sentences that data switches ---------- */

for (const button of document.querySelectorAll('.vx [data-range]')) {
  button.addEventListener('click', () => dash.setParams({ range: button.dataset.range }));
}
for (const button of document.querySelectorAll('.vx [data-horizon]')) {
  button.addEventListener('click', () => dash.setParams({ horizon: button.dataset.horizon }));
}

dash.onData(() => {
  for (const root of document.querySelectorAll('.vx')) {
    root.style.setProperty('--vx-c0', dash.colors[0]);
    root.style.setProperty('--vx-c1', dash.colors[1] || dash.colors[0]);
  }
  for (const b of document.querySelectorAll('.vx [data-range]')) b.setAttribute('aria-pressed', String(b.dataset.range === rangeKey()));
  for (const b of document.querySelectorAll('.vx [data-horizon]')) b.setAttribute('aria-pressed', String(b.dataset.horizon === horizonKey()));
  const now = dash.data('now');
  const d = now.status === 'ok' ? now.data[0] : null;
  /* weekdays that have passed since the latest close without a newer one arriving */
  let missed = 0;
  if (d) {
    const today = new Date().setUTCHours(0, 0, 0, 0);
    for (let day = Date.parse(d.date) + 864e5; day < today; day += 864e5) {
      const weekday = new Date(day).getUTCDay();
      if (weekday !== 0 && weekday !== 6) missed++;
    }
  }
  const set = (selector, visible) => {
    for (const node of document.querySelectorAll(selector)) node.hidden = !visible;
  };
  set('.vx-stale', missed >= K.stale);
  set('.vx-ep-on', !!d && d.episode === 1);
  set('.vx-ep-off', !!d && d.episode !== 1 && d.last_start != null);
  set('.vx-ep-entry', !!d && d.ep_entry != null);
  set('.vx-near', !!d && d.near === 1);
});

/* ---------- charts ---------- */

const textWidth = (svg, text, className) => {
  const probe = svg.append('text').attr('class', className).text(text);
  const node = probe.node();
  const width = node.getComputedTextLength ? node.getComputedTextLength() : 0;
  probe.remove();
  return width || text.length * 6.8;
};

/* the rows in view, with parsed dates beside them */
const inView = () => {
  const all = dash.data('days').data || [];
  const span = K.ranges[rangeKey()];
  const rows = all.length > span ? all.slice(-span) : all;
  return { rows, t: rows.map((r) => parseDay(r.date)) };
};

/* both charts share one frame, so their dates line up */
const frame = (el, height, zoneNames) => {
  el.replaceChildren();
  const W = el.clientWidth;
  const svg = d3.select(el).append('svg').attr('width', W).attr('height', height).attr('viewBox', [0, 0, W, height]).attr('role', 'img');
  const left = Math.ceil(textWidth(svg, '8,888', 'vx-ticktext')) + 10;
  const right = zoneNames || W >= 560 ? Math.ceil(textWidth(svg, 'Elevated', 'vx-zone-lab')) + 12 : 14;
  return { svg, W, H: height, left, right, top: 16, bottom: 26, plotW: W - left - right, plotH: height - 16 - 26 };
};

const message = (el, text) => {
  el.replaceChildren(make('p', 'vx-msg', text));
};

const xAxis = (g, fr, x) => {
  g.attr('class', 'vx-axis')
    .attr('transform', `translate(0,${fr.H - fr.bottom})`)
    .call(
      d3
        .axisBottom(x)
        .ticks(Math.max(3, Math.floor(fr.plotW / 80)))
        .tickFormat((d) => d3.utcFormat(d.getUTCDate() !== 1 ? '%b %-d' : d.getUTCMonth() ? '%b' : '%Y')(d))
        .tickSize(4)
        .tickSizeOuter(0),
    );
};

const episodeBands = (g, fr, rows, t, x) => {
  let start = null;
  rows.forEach((r, i) => {
    if (r.episode === 1 && start === null) start = i;
    const closes = r.episode !== 1 && start !== null;
    if (closes || (start !== null && i === rows.length - 1)) {
      const x0 = x(t[start]);
      const x1 = x(t[i]);
      g.append('rect').attr('class', 'vx-band').attr('x', x0).attr('y', fr.top).attr('width', Math.max(2, x1 - x0)).attr('height', fr.plotH);
      start = null;
    }
  });
};

/* label one point, flipping to the left of it near the right edge */
const pointLabel = (svg, fr, px, py, text) => {
  const flip = px > fr.left + fr.plotW * 0.6;
  svg
    .append('text')
    .attr('class', 'vx-lab')
    .attr('x', px + (flip ? -8 : 8))
    .attr('y', Math.max(fr.top - 4, py - 7))
    .attr('text-anchor', flip ? 'end' : 'start')
    .text(text);
};

const tipRow = (keyClass, label, value) => {
  const row = make('div', 'vx-tip-row');
  const name = make('span');
  if (keyClass) name.append(make('i', 'vx-key ' + keyClass));
  name.append(label);
  row.append(name, make('b', '', value));
  return row;
};

/* crosshair and readout: pointer, touch and arrow keys all land on the nearest session */
const hover = (el, fr, t, x, marks, readout) => {
  const { svg } = fr;
  const cross = svg.append('line').attr('class', 'vx-cross').attr('y1', fr.top).attr('y2', fr.H - fr.bottom).style('display', 'none');
  const dots = marks.map((m) => svg.append('circle').attr('class', 'vx-dot ' + m.dot).attr('r', 4).style('display', 'none'));
  const tip = el.appendChild(make('div', 'vx-tip'));
  tip.hidden = true;
  let at = null;
  const hide = () => {
    at = null;
    tip.hidden = true;
    cross.style('display', 'none');
    dots.forEach((dot) => dot.style('display', 'none'));
  };
  const showAt = (i) => {
    at = Math.max(0, Math.min(t.length - 1, i));
    const px = x(t[at]);
    cross.attr('x1', px).attr('x2', px).style('display', null);
    marks.forEach((m, k) => {
      const py = m.y(at);
      dots[k].style('display', py == null ? 'none' : null).attr('cx', px).attr('cy', py);
    });
    tip.replaceChildren(...readout(at));
    tip.hidden = false;
    const width = tip.offsetWidth;
    const leftSide = px + 14 + width > fr.W;
    tip.style.left = Math.max(0, leftSide ? px - 14 - width : px + 14) + 'px';
    /* keep the readout off the point it describes: top of the plot, or the bottom when the point is up there */
    const highest = d3.min(marks, (m) => m.y(at));
    const crowded = highest != null && highest < fr.top + tip.offsetHeight + 12;
    tip.style.top = (crowded ? fr.H - fr.bottom - tip.offsetHeight - 6 : fr.top) + 'px';
  };
  const nearest = d3.bisector((d) => d).center;
  svg
    .append('rect')
    .attr('x', fr.left)
    .attr('y', fr.top)
    .attr('width', fr.plotW)
    .attr('height', fr.plotH)
    .attr('fill', 'transparent')
    .on('pointermove pointerdown', (event) => showAt(nearest(t, x.invert(d3.pointer(event)[0]))))
    .on('pointerleave', (event) => {
      if (event.pointerType !== 'touch') hide();
    });
  el.onkeydown = (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -21, PageDown: 21 }[event.key];
    if (step) showAt((at == null ? t.length - 1 : at) + step);
    else if (event.key === 'Home') showAt(0);
    else if (event.key === 'End') showAt(t.length - 1);
    else if (event.key === 'Escape') hide();
    else return;
    event.preventDefault();
  };
  el.onblur = hide;
};

const rangeWords = (rows) => F.date(rows[0].date) + ' to ' + F.date(rows[rows.length - 1].date);
const longView = () => K.ranges[rangeKey()] > K.year;

dash.draw('vixchart', (el) => {
  const state = settle(el, 'days');
  if (state !== 'ok') {
    if (state === 'error') message(el, 'The VIX history didn’t load, so this chart can’t be drawn.');
    else el.replaceChildren();
    return;
  }
  if (!el.clientWidth) return;
  const { rows, t } = inView();
  if (rows.length < 2) return message(el, 'No VIX closes to show yet.');
  const fr = frame(el, el.clientWidth < 520 ? 240 : 290, true);
  const { svg } = fr;
  const low = Math.min(10, Math.floor(d3.min(rows, (r) => r.vix) - 1));
  const high = Math.max(K.edges[K.edges.length - 1] + 3, d3.max(rows, (r) => r.vix) * 1.08);
  const x = d3.scaleUtc([t[0], t[t.length - 1]], [fr.left, fr.W - fr.right]);
  const y = d3.scaleLinear([low, high], [fr.H - fr.bottom, fr.top]);

  episodeBands(svg.append('g'), fr, rows, t, x);

  /* the zone edges are the y axis: a line and a tick at each, plus round numbers above the last edge */
  const extra = d3.range(60, high, 20);
  for (const level of [...K.edges, ...extra]) {
    svg.append('line').attr('class', K.edges.includes(level) ? 'vx-ref' : 'vx-grid').attr('x1', fr.left).attr('x2', fr.W - fr.right).attr('y1', y(level)).attr('y2', y(level));
    svg.append('text').attr('class', 'vx-ticktext').attr('x', fr.left - 6).attr('y', y(level)).attr('dy', '0.32em').attr('text-anchor', 'end').text(level);
  }
  /* zone names sit in the right margin, centred in their band where the band is tall enough */
  K.zones.forEach((zone, i) => {
    const y0 = y(i === 0 ? low : K.edges[i - 1]);
    const y1 = y(i === K.zones.length - 1 ? high : K.edges[i]);
    if (y0 - y1 >= 13) svg.append('text').attr('class', 'vx-zone-lab').attr('x', fr.W - fr.right + 8).attr('y', (y0 + y1) / 2).attr('dy', '0.32em').text(zone);
  });
  xAxis(svg.append('g'), fr, x);

  svg.append('path').attr('class', 'vx-line vx-line-a').attr('d', d3.line((r, i) => x(t[i]), (r) => y(r.vix))(rows));
  const last = rows.length - 1;
  const top = d3.maxIndex(rows, (r) => r.vix);
  if (top !== last) {
    svg.append('circle').attr('class', 'vx-dot vx-dot-a').attr('r', 3.5).attr('cx', x(t[top])).attr('cy', y(rows[top].vix));
    pointLabel(svg, fr, x(t[top]), y(rows[top].vix), F.n2(rows[top].vix) + ' · ' + (longView() ? F.date : F.day)(rows[top].date));
  }
  svg.append('circle').attr('class', 'vx-dot vx-dot-a').attr('r', 4).attr('cx', x(t[last])).attr('cy', y(rows[last].vix));
  svg.attr(
    'aria-label',
    'VIX daily close, ' + rangeWords(rows) + '. Latest ' + F.n2(rows[last].vix) + ', highest ' + F.n2(rows[top].vix) + ' on ' + F.date(rows[top].date) + '.',
  );

  hover(el, fr, t, x, [{ dot: 'vx-dot-a', y: (i) => y(rows[i].vix) }], (i) => [
    make('div', 'vx-tip-date', F.date(rows[i].date)),
    tipRow('vx-key-a', 'VIX close', F.n2(rows[i].vix)),
    tipRow('', 'Zone', rows[i].zone),
    tipRow('', 'S&P 500', F.n2(rows[i].spx)),
  ]);
});

dash.draw('spxchart', (el) => {
  const state = settle(el, 'days');
  if (state !== 'ok') {
    if (state === 'error') message(el, 'The S&P 500 history didn’t load, so this chart can’t be drawn.');
    else el.replaceChildren();
    return;
  }
  if (!el.clientWidth) return;
  const { rows, t } = inView();
  if (rows.length < 2) return message(el, 'No S&P 500 closes to show yet.');
  const fr = frame(el, el.clientWidth < 520 ? 240 : 290);
  const { svg } = fr;
  const values = rows.flatMap((r) => [r.spx, r.avg200]);
  const log = K.ranges[rangeKey()] > 5 * K.year; /* long views use a ratio scale, so equal moves look equal */
  const x = d3.scaleUtc([t[0], t[t.length - 1]], [fr.left, fr.W - fr.right]);
  const y = (log ? d3.scaleLog() : d3.scaleLinear()).domain([d3.min(values) * 0.97, d3.max(values) * 1.03]).range([fr.H - fr.bottom, fr.top]);
  const [lowEnd, highEnd] = y.domain();
  const ticks = log ? d3.range(0, 12).map((k) => 125 * 2 ** k).filter((v) => v >= lowEnd && v <= highEnd) : y.ticks(5);

  episodeBands(svg.append('g'), fr, rows, t, x);
  for (const level of ticks) {
    svg.append('line').attr('class', 'vx-grid').attr('x1', fr.left).attr('x2', fr.W - fr.right).attr('y1', y(level)).attr('y2', y(level));
    svg.append('text').attr('class', 'vx-ticktext').attr('x', fr.left - 6).attr('y', y(level)).attr('dy', '0.32em').attr('text-anchor', 'end').text(F.n0(level));
  }
  if (log) svg.append('text').attr('class', 'vx-zone-lab').attr('x', fr.W - fr.right - 6).attr('y', fr.H - fr.bottom - 8).attr('text-anchor', 'end').text('log scale');
  xAxis(svg.append('g'), fr, x);

  svg.append('path').attr('class', 'vx-line vx-line-ctx').attr('d', d3.line((r, i) => x(t[i]), (r) => y(r.avg200))(rows));
  svg.append('path').attr('class', 'vx-line vx-line-b').attr('d', d3.line((r, i) => x(t[i]), (r) => y(r.spx))(rows));
  const last = rows.length - 1;
  const top = d3.maxIndex(rows, (r) => r.spx);
  if (top !== last) {
    svg.append('circle').attr('class', 'vx-dot vx-dot-b').attr('r', 3.5).attr('cx', x(t[top])).attr('cy', y(rows[top].spx));
    pointLabel(svg, fr, x(t[top]), y(rows[top].spx), F.n2(rows[top].spx) + ' · ' + (longView() ? F.date : F.day)(rows[top].date));
  }
  svg.append('circle').attr('class', 'vx-dot vx-dot-b').attr('r', 4).attr('cx', x(t[last])).attr('cy', y(rows[last].spx));
  svg.attr(
    'aria-label',
    'S&P 500 daily close and its ' + K.avgDays + '-day average, ' + rangeWords(rows) + '. Latest close ' + F.n2(rows[last].spx) + ', average ' + F.n2(rows[last].avg200) + ', highest close ' + F.n2(rows[top].spx) + ' on ' + F.date(rows[top].date) + '.',
  );

  hover(el, fr, t, x, [{ dot: 'vx-dot-b', y: (i) => y(rows[i].spx) }], (i) => [
    make('div', 'vx-tip-date', F.date(rows[i].date)),
    tipRow('vx-key-b', 'S&P 500 close', F.n2(rows[i].spx)),
    tipRow('vx-key', K.avgDays + '-day average', F.n2(rows[i].avg200)),
    tipRow('', 'Against the average', F.sp1(100 * (rows[i].spx / rows[i].avg200 - 1))),
    tipRow('', 'Off its record', F.sp1(rows[i].drawdown)),
    tipRow('', 'VIX close', F.n2(rows[i].vix)),
  ]);
});

/* ---------- tables ---------- */

const cell = (text, className) => make('td', className, text);
/* a table body: the placeholder sits on the scroll box around it, and a failed load says so in place */
const body = (tbody, ids, columns, fill) => {
  const box = tbody.closest('.vx-scroll') || tbody;
  const state = settle(box, ...ids);
  if (state === 'ok') return tbody.replaceChildren(...fill());
  const row = make('tr');
  const only = cell(state === 'error' ? 'These figures didn’t load.' : '—', 'vx-l vx-few');
  only.colSpan = columns;
  row.append(only);
  tbody.replaceChildren(row);
};
/* share that ended higher: the figure, a bar, and a tick at the reference share */
const higherCell = (value, reference, className) => {
  const td = cell(show(value, 'p0'), className);
  if (value != null) {
    const meter = make('span', 'vx-meter');
    const fill = make('i');
    fill.style.width = Math.max(0, Math.min(100, value)) + '%';
    meter.append(fill);
    if (reference != null) {
      const tick = make('span', 'vx-meter-ref');
      tick.style.left = Math.max(0, Math.min(100, reference)) + '%';
      meter.append(tick);
    }
    td.append(meter);
  }
  return td;
};

dash.draw('regimes', (tbody) => {
  body(tbody, ['regimes', 'now'], 10, () => {
    const rows = dash.data('regimes').data;
    const now = dash.data('now').data[0];
    const all = rows.find((r) => r.zone === 'All days');
    return rows.map((r) => {
      const tr = make('tr', r === all ? 'vx-total' : '');
      tr.dataset.key = r.zone;
      const name = cell('', 'vx-l');
      name.append(make('b', '', r.zone));
      if (now && r.zone === now.zone) name.append(make('span', 'vx-tag', 'Today'));
      if (r.span) name.append(make('span', 'vx-span', r.span));
      tr.append(name);
      for (const side of ['any', 'above', 'below']) {
        const few = r[side + '_days'] < K.few;
        const here = now && r.zone === now.zone && side === now.side;
        const tone = (few ? ' vx-few' : '') + (here ? ' vx-here' : '');
        tr.append(
          few ? cell(show(r[side + '_higher'], 'p0'), 'vx-edge' + tone) : higherCell(r[side + '_higher'], all && all.any_higher, 'vx-edge' + tone),
          cell(show(r[side + '_avg'], 'sp1'), tone.trim()),
          cell(show(r[side + '_days'], 'n0'), tone.trim()),
        );
      }
      return tr;
    });
  });
});

dash.draw('triggers', (tbody) => {
  body(tbody, ['triggers', 'now'], 8, () => {
    const rows = dash.data('triggers').data;
    const now = dash.data('now').data[0];
    const any = rows.find((r) => r.level == null);
    return rows.map((r) => {
      const tr = make('tr', r === any ? 'vx-total' : '');
      tr.dataset.key = r.trigger;
      const running = now && now.episode === 1 && r.level != null;
      tr.append(
        cell(r.trigger, 'vx-l'),
        cell(show(r.times, 'n0')),
        higherCell(r.higher, any && any.higher),
        cell(show(r.avg, 'sp1')),
        cell(show(r.typical_drop, 'sp1')),
        cell(show(r.deepest_drop, 'sp1')),
        cell(show(r.last, 'date')),
        cell(running ? (r.this_episode ? F.date(r.this_episode) : 'not reached') : '—'),
      );
      return tr;
    });
  });
});

dash.draw('changes', (tbody) => {
  body(tbody, ['changes'], 6, () =>
    dash.data('changes').data.map((r) => {
      const tr = make('tr');
      tr.dataset.key = r.id;
      tr.append(cell(F.date(r.date), 'vx-l'), cell(r.change, 'vx-t'), cell(r.from, 'vx-t'), cell(r.to, 'vx-t'), cell(show(r.vix, 'n2')), cell(show(r.spx, 'n2')));
      return tr;
    }),
  );
});

dash.draw('rules', (tbody) => {
  body(tbody, ['rules'], 7, () =>
    dash.data('rules').data.map((r) => {
      const tr = make('tr');
      tr.dataset.key = r.rule;
      const cut = r.rule.indexOf(': ');
      const name = cell('', 'vx-l vx-wide');
      name.append(make('b', '', cut < 0 ? r.rule : r.rule.slice(0, cut)));
      if (cut >= 0) name.append(make('span', 'vx-span', r.rule.slice(cut + 2)));
      tr.append(
        name,
        cell(show(r.invested, 'p0')),
        cell(show(r.worth, 'n1')),
        cell(show(r.yearly, 'sp1')),
        cell(show(r.yearly_cash, 'sp1')),
        cell(show(r.deepest, 'sp0')),
        cell(show(r.switches, 'n0')),
      );
      return tr;
    }),
  );
});

dash.draw('saver', (tbody) => {
  body(tbody, ['saver'], 5, () =>
    dash.data('saver').data.map((r) => {
      const tr = make('tr');
      tr.dataset.key = r.plan;
      tr.append(
        cell(r.plan, 'vx-l'),
        cell(show(r.worth, 'n2')),
        cell(show(r.vs_monthly, 'sp1')),
        cell(show(r.worth_cash, 'n2')),
        cell(show(r.vs_monthly_cash, 'sp1')),
      );
      return tr;
    }),
  );
});

dash.draw('episodes', (tbody) => {
  body(tbody, ['episodes'], 9, () =>
    dash.data('episodes').data.map((r) => {
      const tr = make('tr');
      tr.dataset.key = r.start;
      const started = cell(F.date(r.start), 'vx-l');
      if (r.end == null) started.append(make('span', 'vx-tag', 'running'));
      tr.append(
        started,
        cell(show(r.peak, 'n2')),
        cell(show(r.sessions, 'n0')),
        cell(r.side),
        cell(show(r.fall_so_far, 'sp1')),
        cell(show(r.drop, 'sp1')),
        cell(show(r.m6, 'sp1')),
        cell(show(r.m12, 'sp1')),
        cell(show(r.to_clear, 'sp1')),
      );
      return tr;
    }),
  );
});

/* the helpers the other files draw with */
VX.ui = { F, show, make, settle, rowFor, parseDay, signed, pct, horizonKey, rangeKey, inView, textWidth, frame, message, xAxis, pointLabel, tipRow, hover, cell, body, higherCell };
