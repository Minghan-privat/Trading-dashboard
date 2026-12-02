/* The page frame: tabs, the freshness line and the table of data sources. */

const VX = window.VX;
const { F, make, cell, body } = VX.ui;

/* euro amounts: a symbol in front, a real minus sign, a plus where asked */
const euro = (digits, plus) => (x) => {
  const figure = d3.format(',.' + digits + 'f')(Math.abs(x));
  const zero = +figure.replace(/,/g, '') === 0;
  return (zero ? '' : x < 0 ? '−' : plus ? '+' : '') + '€' + figure;
};
Object.assign(F, {
  eur0: euro(0),
  eur2: euro(2),
  seur0: euro(0, true),
  seur2: euro(2, true),
  n3: d3.format(',.3f'),
  n4: d3.format(',.4f'),
  s1: VX.ui.signed(1, true, ''),
  stamp: (iso) => d3.timeFormat('%b %-d, %H:%M')(new Date(iso)),
});

/* ---------- tabs ---------- */

const tabs = [...document.querySelectorAll('[role="tab"][data-tab]')];
const panels = [...document.querySelectorAll('[data-panel]')];
const names = tabs.map((t) => t.dataset.tab);
const current = () => (names.includes(dash.params().tab) ? dash.params().tab : names[0]);
const go = (name, focus) => {
  if (!names.includes(name)) return;
  dash.setParams({ tab: name, limit: 25 });
  dash.setLink(name);
  if (focus) tabs[names.indexOf(name)].focus();
};
VX.go = go;

for (const tab of tabs) {
  tab.addEventListener('click', () => go(tab.dataset.tab));
  tab.addEventListener('keydown', (event) => {
    const at = names.indexOf(tab.dataset.tab);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: names.length - 1 }[event.key];
    if (to == null) return;
    event.preventDefault();
    go(names[(to + names.length) % names.length], true);
  });
}
/* links inside the page that open a tab */
document.addEventListener('click', (event) => {
  const link = event.target.closest('[data-go]');
  if (!link) return;
  event.preventDefault();
  go(link.dataset.go);
  window.scrollTo({ top: 0 });
});
window.addEventListener('hashchange', () => {
  const name = location.hash.replace('#', '');
  if (names.includes(name) && name !== current()) dash.setParams({ tab: name, limit: 25 });
});

dash.onData(() => {
  const tab = current();
  for (const t of tabs) {
    const on = t.dataset.tab === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
  }
  for (const p of panels) p.hidden = p.dataset.panel !== tab;
  for (const root of document.querySelectorAll('.vx')) root.style.setProperty('--vx-c2', dash.colors[2] || dash.colors[0]);
});

/* ---------- how fresh the data is ---------- */

dash.draw('fresh', (el) => {
  const now = dash.data('now');
  const meta = dash.data('meta');
  const parts = [];
  if (now.status === 'ok' && now.data[0]) parts.push('Closes of ' + F.date(now.data[0].date));
  if (meta.status === 'ok' && meta.data && meta.data.updated) {
    const failed = (meta.data.sources || []).filter((s) => !s.ok).length;
    parts.push('daily update ran ' + F.stamp(meta.data.updated) + (failed ? ', ' + failed + (failed === 1 ? ' source' : ' sources') + ' did not answer' : ''));
  } else if (meta.status === 'missing') {
    parts.push('the daily update has not run yet');
  }
  el.textContent = parts.join(' · ');
});

dash.draw('sources', (tbody) => {
  const meta = dash.data('meta');
  if (meta.status !== 'ok' || !meta.data || !Array.isArray(meta.data.sources)) {
    const row = make('tr');
    const only = cell(meta.status === 'loading' ? '—' : 'The daily update has not run yet. Until it does, the page shows the VIX and S&P 500 closes that came with it.', 'vx-l vx-few');
    only.colSpan = 4;
    row.append(only);
    tbody.replaceChildren(row);
    return;
  }
  tbody.replaceChildren(
    ...meta.data.sources.map((s) => {
      const tr = make('tr');
      tr.dataset.key = s.id;
      const state = cell('', 'vx-t');
      state.append(VX.stateTag(s.ok ? 'Updated ' + F.stamp(meta.data.updated) : 'No answer, earlier data kept', !s.ok));
      tr.append(cell(s.label, 'vx-l'), state, cell(s.last ? F.date(s.last) : '—'), cell(s.note || '', 'vx-t tb-detail'));
      return tr;
    }),
  );
});

/* a state word with a marker in front, so it never rests on colour alone */
VX.stateTag = (words, alert) => {
  const tag = make('span', 'tb-state' + (alert ? ' tb-state-on' : ''));
  tag.append(make('i'), words);
  return tag;
};

/* a small line of the past year, for table cells */
VX.spark = (values, label) => {
  const W = 92;
  const H = 24;
  const holder = make('span', 'tb-spark');
  if (!Array.isArray(values) || values.length < 2) {
    holder.textContent = '—';
    return holder;
  }
  const x = d3.scaleLinear([0, values.length - 1], [1, W - 4]);
  const y = d3.scaleLinear(d3.extent(values), [H - 3, 3]);
  const svg = d3.select(holder).append('svg').attr('width', W).attr('height', H).attr('viewBox', [0, 0, W, H]).attr('role', 'img').attr('aria-label', label || '');
  svg.append('path').attr('class', 'tb-spark-line').attr('d', d3.line((v, i) => x(i), (v) => y(v))(values));
  svg.append('circle').attr('class', 'tb-spark-dot').attr('r', 2.2).attr('cx', x(values.length - 1)).attr('cy', y(values[values.length - 1]));
  return holder;
};

/* a price in its own currency */
VX.money = (value, currency) => {
  if (value == null) return '—';
  const figure = d3.format(value >= 1000 ? ',.0f' : ',.2f')(value);
  if (currency === 'pts') return figure;
  if (currency === 'GBp') return figure + 'p';
  const sign = { USD: '$', EUR: '€', CHF: 'CHF ', DKK: 'DKK ', SEK: 'SEK ', NOK: 'NOK ' }[currency];
  return (sign || (currency ? currency + ' ' : '')) + figure; /* any other currency carries its code */
};

/* a price turned into euro with the ECB reference rates; null when the rate is not known */
VX.toEuro = (value, currency, fx) => {
  if (value == null) return null;
  if (currency === 'EUR') return value;
  const rates = fx && fx.rates;
  if (!rates) return null;
  if (currency === 'GBp') return rates.GBP ? value / 100 / rates.GBP : null;
  return rates[currency] ? value / rates[currency] : null;
};

/* show or hide the blocks marked data-when */
VX.when = (flags) => {
  for (const node of document.querySelectorAll('[data-when]')) {
    if (node.dataset.when in flags) node.hidden = !flags[node.dataset.when];
  }
};
