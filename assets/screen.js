/* Ideas: eight price-history rules, the names that pass the chosen one today, the watchlist and hidden names. */

const VX = window.VX;
const { K } = VX;
const { F, make, cell, body } = VX.ui;
const store = VX.store;

/* Every threshold the rules use. The descriptions on the page are written from these same numbers. */
const S = (VX.S = {
  dipFrom: 5, /* dips: at least this far under the 52-week high, in % */
  dipTo: 20, /* and at most this far */
  near: 3, /* strength: within this many % of the 52-week high */
  deep: 30, /* deep discounts: at least this far under the high */
  calm: 40, /* steady: among the calmest this-many % of stocks */
  maxFall: 20, /* steady: never further than this under a high within the year */
  calmest: 20, /* low volatility: among the calmest this-many % of stocks */
  leaders: 15, /* momentum: among the top this-many % of stocks */
  fresh: 30, /* recoveries: back above the 200-day average for at most this many sessions */
  stillUnder: 15, /* recoveries: still at least this far under the high */
  strong: 10, /* pullback: up at least this much over 6 months */
  band: 3, /* pullback: within this many % of the 50-day average */
  page: 25, /* rows shown at a time */
});

/* a figure in brackets that only exists once the price feed has loaded */
const aside = (value, words) => (value == null ? '' : ' (' + words(value) + ')');

const RULES = [
  {
    id: 'steady',
    name: 'Steady compounders',
    risk: 'Medium risk',
    suggested: true,
    what: (c) => 'Above its ' + K.avgDays + '-day average, higher than 12 months ago, among the calmest ' + S.calm + '% of stocks' + aside(c.calm, (v) => 'swings of ' + F.p0(v) + ' a year or less') + ', and never more than ' + S.maxFall + '% under a high within the past year.',
    why: 'Names that have been rising without much drama, which suits someone who checks in rarely. The price of calm is usually a slower climb, and a steady past is no promise.',
    order: '12-month change per unit of swing, highest first',
    test: (r, c) => r.gap200 >= 0 && r.m12 > 0 && r.vol <= c.calm && r.mdd >= -S.maxFall,
    rank: (r) => r.m12 / r.vol,
  },
  {
    id: 'dips',
    name: 'Dips in uptrends',
    risk: 'Medium risk',
    what: () => 'Above its ' + K.avgDays + '-day average and between ' + S.dipFrom + '% and ' + S.dipTo + '% under its 52-week high.',
    why: 'Buys a pullback while the longer trend still points up. The dip can also be the first leg of something larger, which is why the trend condition is there.',
    order: 'distance under the high, largest first',
    test: (r) => r.gap200 >= 0 && r.from_high <= -S.dipFrom && r.from_high >= -S.dipTo,
    rank: (r) => -r.from_high,
  },
  {
    id: 'strength',
    name: 'Strength',
    risk: 'Medium to higher risk',
    what: () => 'Within ' + S.near + '% of its 52-week high and above its ' + K.avgDays + '-day average.',
    why: 'Names the market is already rewarding. They often keep going, but you pay a full price and a reversal starts from the top.',
    order: '6-month change, highest first',
    test: (r) => r.from_high >= -S.near && r.gap200 >= 0,
    rank: (r) => r.m6,
  },
  {
    id: 'deep',
    name: 'Deep discounts',
    risk: 'Higher risk',
    what: () => S.deep + '% or more under its 52-week high.',
    why: 'Bargain hunting. A price this far down usually has a reason, and some of these names keep falling; position size and patience matter most here.',
    order: 'distance under the high, largest first',
    test: (r) => r.from_high <= -S.deep,
    rank: (r) => -r.from_high,
  },
  {
    id: 'pullback',
    name: 'Pullback to the 50-day average',
    risk: 'Medium risk',
    what: () => 'Its 50-day average is above its ' + K.avgDays + '-day average, it is up ' + S.strong + '% or more over 6 months, and the last close sits within ' + S.band + '% of the 50-day average.',
    why: 'A strong trend that has paused at its shorter average, a spot where many buyers have stepped in before. If the price drops clearly under that average, the reason for the entry is gone.',
    order: '6-month change, highest first',
    test: (r) => r.avg50 > r.avg200 && r.m6 >= S.strong && Math.abs(r.gap50) <= S.band,
    rank: (r) => r.m6,
  },
  {
    id: 'lowvol',
    name: 'Low swings in an uptrend',
    risk: 'Lower risk',
    what: (c) => 'Among the calmest ' + S.calmest + '% of stocks' + aside(c.calmest, (v) => 'swings of ' + F.p0(v) + ' a year or less') + ' and above its ' + K.avgDays + '-day average.',
    why: 'The quietest names that are still rising. They tend to fall less in a sell-off and lag when the market runs.',
    order: 'swings a year, smallest first',
    test: (r, c) => r.vol <= c.calmest && r.gap200 >= 0,
    rank: (r) => -r.vol,
  },
  {
    id: 'recover',
    name: 'Fresh recoveries',
    risk: 'Higher risk',
    what: () => 'Back above its ' + K.avgDays + '-day average for ' + S.fresh + ' sessions or fewer, higher than 3 months ago, and still ' + S.stillUnder + '% or more under its 52-week high.',
    why: 'A beaten-down name whose trend has just turned. Early turns fail often, so the average it has just crossed is the natural line to watch.',
    order: '3-month change, highest first',
    test: (r) => r.side === 'above' && r.run != null && r.run <= S.fresh && r.m3 > 0 && r.from_high <= -S.stillUnder,
    rank: (r) => r.m3,
  },
  {
    id: 'momentum',
    name: 'Momentum leaders',
    risk: 'Higher risk',
    what: (c) => 'Among the top ' + S.leaders + '% of stocks by price change over the 12 months up to one month ago' + aside(c.leaders, (v) => F.sp0(v) + ' or more') + ', and above its ' + K.avgDays + '-day average.',
    why: 'The strongest runners. The effect is well documented, and so are its sharp reversals: these names fall hardest when the mood turns.',
    order: 'that 12-month change, highest first',
    test: (r, c) => r.m12x1 != null && r.m12x1 >= c.leaders && r.gap200 >= 0,
    rank: (r) => r.m12x1,
  },
];
VX.SCREENS = RULES;
const ruleNow = () => RULES.find((r) => r.id === dash.params().rule) || RULES[0];
const GROUPS = { all: 'names', US: 'US stocks', EU: 'European stocks', ETF: 'ETFs' };
const groupNow = () => (GROUPS[dash.params().group] ? dash.params().group : 'all');

/* the feed rows a screen can use, each with the distances the rules read, and the cut-offs taken from the stocks */
dash.calc('screenbase', {
  inputs: ['universe'],
  fn: (universe) => {
    const rows = (universe.rows || [])
      .filter((r) => r.g !== 'IDX' && !r.old && r.last != null && r.avg200 && r.avg50 && r.hi52 && r.vol != null && r.m12 != null && r.m6 != null && r.m3 != null && r.mdd != null)
      .map((r) => ({
        ...r,
        gap200: VX.round(100 * (r.last / r.avg200 - 1), 1),
        gap50: VX.round(100 * (r.last / r.avg50 - 1), 1),
        from_high: VX.round(100 * (r.last / r.hi52 - 1), 1),
      }));
    const stocks = rows.filter((r) => r.g !== 'ETF');
    const cut = (values, p) => (values.length ? d3.quantile(values.sort(d3.ascending), p) : null);
    return {
      asof: universe.asof,
      listed: (universe.rows || []).filter((r) => r.g !== 'IDX').length,
      rows,
      cuts: {
        calm: cut(stocks.map((r) => r.vol), S.calm / 100),
        calmest: cut(stocks.map((r) => r.vol), S.calmest / 100),
        leaders: cut(stocks.filter((r) => r.m12x1 != null).map((r) => r.m12x1), 1 - S.leaders / 100),
      },
    };
  },
});

dash.calc('screen', {
  inputs: ['screenbase', 'hidden', 'positions', 'watch'],
  fn: (base, hidden, positions, watch) => {
    const rule = ruleNow();
    const group = groupNow();
    const out = new Set(hidden);
    const held = new Set(positions.map((p) => p.sym).filter(Boolean));
    const watched = new Set(watch);
    const pool = base.rows.filter((r) => (group === 'all' || r.g === group) && !out.has(r.s));
    const hits = pool
      .filter((r) => rule.test(r, base.cuts))
      .sort((a, b) => rule.rank(b) - rule.rank(a))
      .map((r) => ({ ...r, held: held.has(r.s), watched: watched.has(r.s) }));
    return { rule: rule.id, group, pool: pool.length, hits, asof: base.asof };
  },
});

dash.calc('watchlist', {
  inputs: ['watch'],
  optional: ['screenbase', 'universe'],
  fn: (watch, base, universe) => {
    const scored = new Map(((base && base.rows) || []).map((r) => [r.s, r]));
    const known = new Map(((universe && universe.rows) || []).map((r) => [r.s, r]));
    return watch.map((s) => {
      const r = scored.get(s);
      const plain = known.get(s);
      if (!r) return { s, n: plain ? plain.n : s, cur: plain ? plain.cur : '', last: plain ? plain.last : null, m12: plain ? plain.m12 : null, gap200: null, from_high: null, passes: [], thin: 1 };
      return { ...r, passes: RULES.filter((rule) => rule.test(r, base.cuts)).map((rule) => rule.name), thin: 0 };
    });
  },
});

/* ---------- controls ---------- */

const rulePick = document.getElementById('rule-pick');
rulePick.replaceChildren(
  ...RULES.map((r) => {
    const option = document.createElement('option');
    option.value = r.id;
    option.textContent = r.name + ' · ' + r.risk.toLowerCase() + (r.suggested ? ' (suggested start)' : '');
    return option;
  }),
);
for (const select of document.querySelectorAll('select[data-param]')) {
  select.addEventListener('change', () => dash.setParams({ [select.dataset.param]: select.value, limit: S.page }));
}
const more = document.querySelector('[data-role="more"]');
more.addEventListener('click', () => dash.setParams({ limit: (dash.params().limit || S.page) + S.page }));

dash.onData(() => {
  rulePick.value = ruleNow().id;
  document.getElementById('group-pick').value = groupNow();
  const count = store.watch().length;
  VX.when({ nowatch: count === 0, haswatch: count > 0 });
});

/* ---------- drawings ---------- */

dash.draw('ruleinfo', (el) => {
  const rule = ruleNow();
  const base = dash.data('screenbase');
  const cuts = base.status === 'ok' ? base.data.cuts : { calm: null, calmest: null, leaders: null };
  const head = make('p', 'tb-rulehead');
  head.append(make('b', '', rule.name), make('span', 'vx-tag', rule.risk));
  if (rule.suggested) head.append(make('span', 'vx-tag tb-tag-quiet', 'Suggested start for a medium-risk, long-term style'));
  el.replaceChildren(head, make('p', 'tb-rulewhat', 'Passes when: ' + rule.what(cuts)), make('p', 'vx-note', rule.why));
});

dash.draw('screencount', (el) => {
  const screen = dash.data('screen');
  if (screen.status !== 'ok') {
    el.textContent = '';
    return;
  }
  const { hits, pool, asof, group } = screen.data;
  const shown = Math.min(hits.length, dash.params().limit || S.page);
  el.textContent =
    hits.length + ' of ' + F.n0(pool) + ' ' + GROUPS[group] + ' pass at the closes of ' + F.date(asof) + '. ' + (hits.length ? 'Ordered by ' + ruleNow().order + (shown < hits.length ? '; the first ' + shown + ' are shown.' : '.') : '');
});

const nameCell = (r) => {
  const td = cell('', 'vx-l');
  td.append(make('b', '', r.n));
  if (r.held) td.append(make('span', 'vx-tag', 'held'));
  td.append(make('span', 'vx-span', [r.s, r.sec, r.x && r.x !== 'XETRA' ? r.x : r.g === 'ETF' ? 'ETF on Xetra' : ''].filter(Boolean).join(' · ')));
  return td;
};
const button = (label, key, pressed, onClick) => {
  const b = make('button', 'tb-link', label);
  b.type = 'button';
  b.dataset.fk = key;
  if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
  b.addEventListener('click', onClick);
  return b;
};
const pctCell = (value, format) => cell(value == null ? '—' : F[format || 'sp1'](value));

dash.draw('screen', (tbody) => {
  const universe = dash.data('universe');
  if (universe.status === 'missing') {
    tbody.closest('.vx-scroll').classList.remove('dash-skeleton');
    const tr = make('tr');
    const only = cell('The screen fills in with the first daily update, which fetches prices for about 740 names.', 'vx-l vx-few');
    only.colSpan = 10;
    tr.append(only);
    tbody.replaceChildren(tr);
    more.hidden = true;
    return;
  }
  body(tbody, ['screen'], 10, () => {
    const { hits } = dash.data('screen').data;
    const limit = dash.params().limit || S.page;
    more.hidden = hits.length <= limit;
    if (!hits.length) {
      const tr = make('tr');
      const only = cell('No name passes this rule today. That is information too: the market is not offering this setup right now.', 'vx-l vx-few');
      only.colSpan = 10;
      tr.append(only);
      return [tr];
    }
    return hits.slice(0, limit).map((r) => {
      const tr = make('tr');
      tr.dataset.key = r.s;
      const line = cell('');
      line.append(VX.spark(r.spark, r.n + ' over the past year'));
      const act = cell('', 'vx-t tb-rowact');
      act.append(
        button(r.watched ? 'Watching' : 'Watch', 'watch-' + r.s, r.watched, () => store.toggleWatch(r.s)),
        button('Hide', 'hide-' + r.s, null, () => store.hide(r.s)),
      );
      tr.append(nameCell(r), cell(VX.money(r.last, r.cur)), pctCell(r.m12), pctCell(r.m6), pctCell(r.gap200), pctCell(r.from_high), pctCell(r.vol, 'p0'), pctCell(r.mdd), line, act);
      return tr;
    });
  });
});

dash.draw('watchlist', (tbody) => {
  body(tbody, ['watchlist'], 7, () =>
    dash.data('watchlist').data.map((r) => {
      const tr = make('tr');
      tr.dataset.key = r.s;
      const name = cell('', 'vx-l');
      name.append(make('b', '', r.n), make('span', 'vx-span', [r.s, r.sec].filter(Boolean).join(' · ')));
      const passes = cell('', 'vx-t tb-detail');
      if (r.thin) passes.append(make('span', 'vx-few', r.last == null ? 'No prices yet' : 'Too little price history to check'));
      else if (!r.passes.length) passes.append(make('span', 'vx-few', 'None of the eight rules'));
      else passes.textContent = r.passes.join(', ');
      const act = cell('', 'vx-t tb-rowact');
      act.append(button('Remove', 'unwatch-' + r.s, null, () => store.toggleWatch(r.s)));
      tr.append(name, cell(VX.money(r.last, r.cur)), pctCell(r.m12), pctCell(r.gap200), pctCell(r.from_high), passes, act);
      return tr;
    }),
  );
});

dash.draw('hiddencount', (el) => {
  el.textContent = String(store.hidden().length);
});

dash.draw('hiddenlist', (el) => {
  const hidden = store.hidden();
  if (!hidden.length) return el.replaceChildren(make('span', 'vx-few', 'No hidden names.'));
  const universe = dash.data('universe');
  const known = new Map(universe.status === 'ok' ? (universe.data.rows || []).map((r) => [r.s, r.n]) : []);
  el.replaceChildren(
    ...hidden.map((s) => {
      const chip = make('span', 'tb-chip');
      chip.append((known.get(s) || s) + ' (' + s + ')', button('Show again', 'unhide-' + s, null, () => store.unhide(s)));
      return chip;
    }),
  );
});
