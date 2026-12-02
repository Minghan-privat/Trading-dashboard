/* Your positions: what they are worth now, how they stand against your sell rules, and the forms that edit them. */

const VX = window.VX;
const { K } = VX;
const { F, make, cell, body } = VX.ui;
const store = VX.store;

VX.P = {
  weightFrom: 4, /* the size rule only counts once this many positions have a price; with fewer, every one is large */
  options: 6, /* how many matching names are offered under the name field */
  askNames: 20, /* how many names one request to the daily update may carry */
  askedFor: 30, /* minutes for which this browser remembers that a request was opened */
};

const round = VX.round;
/* a number of shares: up to five decimal places, without trailing zeros */
const shareCount = d3.format(',.' + VX.SHARE_DIGITS + '~f');

dash.draw('pk', (el) => {
  el.textContent = VX.P[el.dataset.pk] == null ? '—' : F.n0(VX.P[el.dataset.pk]);
});

dash.calc('holdings', {
  inputs: ['positions', 'sellrules'],
  optional: ['universe', 'market'],
  fn: (positions, rules, universe, market) => {
    const listed = ((universe && universe.rows) || []).filter((r) => r.g !== 'IDX');
    const feed = new Map(listed.map((r) => [r.s, r]));
    const byName = new Map(listed.map((r) => [r.n.toLowerCase(), r]));
    const byIsin = new Map(listed.filter((r) => r.isin).map((r) => [r.isin, r]));
    const fx = market && market.fx;
    const rows = positions.map((p) => {
      /* by ticker, then by ISIN; an entry without either is matched by what was typed, as long as that is
         exactly a ticker or a name of the feed */
      const typed = p.name.trim();
      const u =
        (p.sym && feed.get(p.sym)) ||
        (p.isin && byIsin.get(p.isin)) ||
        (!p.sym && !p.isin && (feed.get(typed.toUpperCase()) || feed.get(typed.toUpperCase().replace('.', '-')) || byName.get(typed.toLowerCase()))) ||
        null;
      const fromFeed = u ? VX.toEuro(u.last, u.cur, fx) : null;
      const now = p.manual != null ? p.manual : fromFeed;
      const shares = p.shares;
      const invested = shares * p.price; /* what the shares cost at the purchase price */
      const value = now == null ? null : shares * now;
      return {
        id: p.id,
        sym: p.sym || (u ? u.s : ''),
        isin: p.isin || '',
        name: !p.sym && u ? u.n : p.name,
        /* a ticker or an ISIN the daily update does not fetch yet: what to ask for */
        ask: !u && (p.isin || p.sym) ? p.isin || p.sym : '',
        typed: !p.sym && !p.isin ? typed : '',
        date: p.date,
        note: p.note,
        invested,
        price: p.price,
        manual: p.manual,
        shares,
        now,
        source: p.manual != null ? 'your own price' : fromFeed != null ? 'close of ' + F.day(u.date) : 'no price',
        feed_too: p.manual != null && fromFeed != null /* valued by hand although the feed has a price */,
        priced_on: p.manual != null || !u ? null : u.date,
        tracked: !!u,
        value,
        pl: value == null ? null : value - invested,
        pl_pct: now == null ? null : round(100 * (now / p.price - 1), 1),
        gap200: u && u.avg200 ? round(100 * (u.last / u.avg200 - 1), 1) : null,
        from_high: u && u.hi52 ? round(100 * (u.last / u.hi52 - 1), 1) : null,
      };
    });
    const total = d3.sum(rows, (r) => r.value || 0);
    const countSize = rows.filter((r) => r.value != null).length >= VX.P.weightFrom;
    for (const r of rows) {
      r.weight = r.value == null || !total ? null : round((100 * r.value) / total, 1);
      const hits = [];
      if (rules.loss_on && r.pl_pct != null && r.pl_pct <= -rules.loss) hits.push('down ' + F.p0(-r.pl_pct) + ' from the purchase price');
      if (rules.trend_on && r.gap200 != null && r.gap200 < 0) hits.push('below its ' + K.avgDays + '-day average');
      if (rules.high_on && r.from_high != null && r.from_high <= -rules.high) hits.push(F.p0(-r.from_high) + ' under its 52-week high');
      if (rules.gain_on && r.pl_pct != null && r.pl_pct >= rules.gain) hits.push('up ' + F.p0(r.pl_pct) + ' from the purchase price');
      if (rules.weight_on && countSize && r.weight != null && r.weight > rules.weight) hits.push(F.p0(r.weight) + ' of all positions');
      r.hits = hits;
      r.status = r.now == null ? 'No price' : hits.length ? 'Review' : 'Keep';
      /* trend rules need a price history; say so when a row is valued by hand */
      r.partly = r.now != null && !r.tracked && (rules.trend_on || rules.high_on) ? 1 : 0;
    }
    return rows.sort((a, b) => (b.value == null ? -1 : b.value) - (a.value == null ? -1 : a.value));
  },
});

dash.calc('portfolio', {
  inputs: ['holdings'],
  fn: (rows) => {
    const valued = rows.filter((r) => r.value != null);
    const invested = d3.sum(valued, (r) => r.invested);
    const value = d3.sum(valued, (r) => r.value);
    return [
      {
        count: rows.length,
        valued: valued.length,
        unpriced: rows.length - valued.length,
        invested: valued.length ? invested : null,
        value: valued.length ? value : null,
        pl: valued.length ? value - invested : null,
        pl_pct: valued.length && invested ? round(100 * (value / invested - 1), 1) : null,
        review: rows.filter((r) => r.status === 'Review').length,
        keep: rows.filter((r) => r.status === 'Keep').length,
      },
    ];
  },
});

/* ---------- drawings ---------- */

const nameCell = (r, withNote) => {
  const td = cell('', 'vx-l');
  td.append(make('b', '', r.name));
  const bits = [r.sym, r.date ? 'bought ' + F.date(r.date) : '', withNote ? r.note : ''].filter(Boolean);
  if (bits.length) td.append(make('span', 'vx-span', bits.join(' · ')));
  return td;
};
const tone = (td, value) => {
  if (value != null) td.classList.add(value > 0 ? 'vx-up' : value < 0 ? 'vx-down' : 'tb-flat');
  return td;
};
/* an entry typed as free text that the list of names can place: a button that ties it to that name */
const linkButton = (r) => {
  if (!r.typed || r.tracked) return null;
  const hit = lookUp(r.typed).hit;
  if (!hit || (!hit.sym && !hit.isin)) return null;
  /* an entry valued by hand is only offered a name the feed can price right away */
  if (r.manual != null && !hit.listed) return null;
  const button = make('button', 'tb-link', 'Use ' + (hit.sym || hit.isin) + (hit.name && hit.name !== hit.sym && hit.name !== hit.isin ? ' · ' + hit.name : ''));
  button.type = 'button';
  button.dataset.fk = 'link-' + r.id;
  button.title = 'Ties this entry to ' + (hit.sym || hit.isin) + ', so that the daily update can price it';
  button.addEventListener('click', () => {
    const p = store.positions().find((x) => x.id === r.id);
    if (p) store.update(r.id, { ...p, sym: hit.sym, isin: hit.isin || '', name: hit.name });
  });
  return button;
};
const checkCell = (r, withLink) => {
  const td = cell('', 'vx-t tb-check');
  const link = withLink ? linkButton(r) : null;
  if (r.status === 'No price') {
    td.append(make('span', 'vx-few', 'No price'), make('span', 'vx-span', r.ask ? 'not in the daily price update yet' : link ? 'not tied to a ticker yet' : 'add a current price to check it'));
    if (link) td.append(link);
    return td;
  }
  td.append(VX.stateTag(r.status, r.status === 'Review'));
  td.append(make('span', 'vx-span', r.hits.length ? r.hits.join('; ') : r.partly ? 'no rule hit; trend rules need a price feed' : 'no rule hit'));
  if (link) td.append(link);
  return td;
};

dash.onData(() => {
  const count = store.positions().length;
  VX.when({ nopos: count === 0, haspos: count > 0 });
});

dash.draw('minetable', (tbody) => {
  body(tbody, ['holdings'], 4, () =>
    dash.data('holdings').data.map((r) => {
      const tr = make('tr');
      tr.dataset.key = r.id;
      tr.append(nameCell(r), cell(r.value == null ? '—' : F.eur0(r.value)), tone(cell(r.pl_pct == null ? '—' : F.sp1(r.pl_pct)), r.pl_pct), checkCell(r));
      return tr;
    }),
  );
});

dash.draw('postable', (tbody) => {
  body(tbody, ['holdings', 'portfolio'], 11, () => {
    const rows = dash.data('holdings').data;
    const sum = dash.data('portfolio').data[0];
    const out = rows.map((r) => {
      const tr = make('tr');
      tr.dataset.key = r.id;
      const now = cell(r.now == null ? '—' : F.eur2(r.now));
      if (r.now != null) now.append(make('span', 'vx-span', r.source));
      if (r.feed_too) now.append(make('span', 'vx-span', 'the daily update has one too: Edit and clear “Price now”'));
      const since = tone(cell(r.pl_pct == null ? '—' : F.sp1(r.pl_pct)), r.pl_pct);
      if (r.pl != null) since.append(make('span', 'vx-span', F.seur2(r.pl)));
      const held = cell(shareCount(r.shares));
      held.append(make('span', 'vx-span', 'bought at ' + F.eur2(r.price)));
      const act = cell('', 'vx-t tb-rowact tb-stack');
      const edit = make('button', 'tb-link', 'Edit');
      edit.type = 'button';
      edit.dataset.fk = 'edit-' + r.id;
      edit.addEventListener('click', () => startEdit(r.id));
      const remove = make('button', 'tb-link', 'Remove');
      remove.type = 'button';
      remove.dataset.fk = 'remove-' + r.id;
      remove.addEventListener('click', () => {
        if (confirm('Remove ' + r.name + ' from your positions?')) {
          if (form.dataset.edit === r.id) stopEdit();
          store.remove(r.id);
        }
      });
      act.append(edit, remove);
      tr.append(
        nameCell(r, true),
        held,
        cell(F.eur2(r.invested)),
        now,
        cell(r.value == null ? '—' : F.eur2(r.value)),
        since,
        cell(r.gap200 == null ? '—' : F.sp1(r.gap200)),
        cell(r.from_high == null ? '—' : F.sp1(r.from_high)),
        cell(r.weight == null ? '—' : F.p0(r.weight)),
        checkCell(r, true),
        act,
      );
      return tr;
    });
    if (rows.length > 1 && sum.value != null) {
      const tr = make('tr', 'vx-total');
      const label = cell('', 'vx-l');
      label.append(make('b', '', 'All positions'));
      if (sum.unpriced) label.append(make('span', 'vx-span', sum.unpriced + ' without a price left out'));
      const since = tone(cell(F.sp1(sum.pl_pct)), sum.pl_pct);
      since.append(make('span', 'vx-span', F.seur2(sum.pl)));
      const check = cell(sum.review + ' to review, ' + sum.keep + ' to keep', 'vx-t');
      tr.append(label, cell(''), cell(F.eur2(sum.invested)), cell(''), cell(F.eur2(sum.value)), since, cell(''), cell(''), cell(''), check, cell(''));
      out.push(tr);
    }
    return out;
  });
});

/* horizontal bars, one per name: share of the total, or gain and loss around a zero line */
dash.draw('posbars', (el) => {
  const holdings = dash.data('holdings');
  if (holdings.status !== 'ok') return el.replaceChildren();
  const kind = el.dataset.kind;
  /* several purchases of the same name count as one bar */
  const groups = d3.rollups(
    holdings.data.filter((r) => r.value != null),
    (rows) => ({ value: d3.sum(rows, (r) => r.value), invested: d3.sum(rows, (r) => r.invested) }),
    (r) => r.sym || r.name,
    (r) => r.name,
  ).flatMap(([, byName]) => byName.map(([name, g]) => ({ name, ...g })));
  const total = d3.sum(groups, (g) => g.value);
  if (!groups.length || !total) return el.replaceChildren(make('p', 'vx-msg', 'Bars appear once a position has a price.'));
  for (const g of groups) {
    g.weight = (100 * g.value) / total;
    g.pl = 100 * (g.value / g.invested - 1);
  }
  const list = make('div', 'tb-barlist' + (kind === 'pl' ? ' tb-bar-split' : ''));
  list.setAttribute('role', 'list');
  if (kind === 'weight') {
    const top = d3.max(groups, (g) => g.weight);
    for (const g of groups.sort((a, b) => b.weight - a.weight)) {
      const row = make('div', 'tb-barrow');
      row.setAttribute('role', 'listitem');
      row.title = g.name + ': ' + F.eur0(g.value) + ', ' + F.p1(g.weight) + ' of the total';
      const track = make('span', 'tb-track');
      const bar = make('i', 'tb-bar');
      bar.style.width = (100 * g.weight) / top + '%';
      track.append(bar);
      row.append(make('span', 'tb-barname', g.name), track, make('span', 'tb-barvalue', F.p0(g.weight)));
      list.append(row);
    }
  } else {
    const reach = Math.max(1, d3.max(groups, (g) => Math.abs(g.pl)));
    for (const g of groups.sort((a, b) => b.pl - a.pl)) {
      const row = make('div', 'tb-barrow');
      row.setAttribute('role', 'listitem');
      row.title = g.name + ': ' + F.sp1(g.pl) + ', ' + F.seur0(g.value - g.invested);
      const track = make('span', 'tb-track tb-track-zero');
      const bar = make('i', 'tb-bar ' + (g.pl < 0 ? 'tb-bar-down' : 'tb-bar-up'));
      const half = (50 * Math.abs(g.pl)) / reach;
      bar.style.width = half + '%';
      bar.style.left = (g.pl < 0 ? 50 - half : 50) + '%';
      track.append(bar);
      row.append(make('span', 'tb-barname', g.name), track, make('span', 'tb-barvalue', F.sp1(g.pl)));
      list.append(row);
    }
  }
  el.replaceChildren(list);
});

dash.draw('saved', (el) => {
  const info = store.info();
  const count = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  if (!info.working) {
    el.className = 'tb-saved tb-warnbox';
    el.textContent = 'This browser is not keeping data, which happens in some private windows. Your entries last only until this tab is closed, so save your positions to a file before you leave.';
    return;
  }
  el.className = 'tb-saved';
  el.textContent =
    'Saved in this browser: ' + count(info.positions, 'position', 'positions') + ', ' + count(info.watch, 'watched name', 'watched names') + ', ' + count(info.hidden, 'hidden name', 'hidden names') + '.' + (info.changed ? ' Last change ' + F.stamp(info.changed) + '.' : '');
});

/* ---------- finding a name ----------
   Two lists are searched: the price feed (every name the daily update fetches) and, behind it, a directory
   of all shares listed in the US, which gives the ticker for a company name. A name from the directory, an
   ISIN or a ticker with an exchange ending that the feed does not hold yet can be asked for: see "feedask". */

/* the words of a name, in lower case and without accents: "Nestlé S.A." gives nestle, s, a */
const wordsOf = (s) =>
  String(s)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
/* a ticker as Yahoo Finance writes it; the stricter form carries an exchange ending, as in NQSE.DE or NOVO-B.CO */
const TICKER = /^\^?[A-Z0-9]{1,10}([.-][A-Z0-9]{1,4}){0,2}$/;
const TICKER_ABROAD = /^[A-Z0-9]{1,10}(-[A-Z])?\.[A-Z]{1,2}$/;
const SPLIT = ' · ';
/* short forms that data providers use in fund names: a typed word also fits these */
const SHORT = { hedged: ['hdg', 'hgd'], hdg: ['hedged'], accumulating: ['acc'], distributing: ['dist', 'dis'], dist: ['dis'], dis: ['dist'] };
const wordFits = (typed, word) => word.startsWith(typed) || (SHORT[typed] || []).includes(word);

let wantDirectory = false; /* the directory is a larger file: it is only fetched once the positions tab is opened */
let names = { universe: null, directory: null, entries: [], byLabel: new Map(), bySym: new Map(), byIsin: new Map(), byName: new Map() };
const namesNow = () => {
  const universe = dash.data('universe');
  const directory = wantDirectory ? dash.data('directory') : null;
  const u = universe.status === 'ok' ? universe.data : null;
  const d = directory && directory.status === 'ok' ? directory.data : null;
  if (names.universe === u && names.directory === d) return names;
  const next = { universe: u, directory: d, entries: [], byLabel: new Map(), bySym: new Map(), byIsin: new Map(), byName: new Map() };
  const add = (sym, name, isin, listed) => {
    if (!sym || !name || next.bySym.has(sym)) return;
    const entry = { sym, name, isin: isin || '', listed, label: sym + SPLIT + name, words: wordsOf(name), base: sym.toLowerCase().split('.')[0] };
    next.entries.push(entry);
    next.bySym.set(sym, entry);
    next.byLabel.set(entry.label.toLowerCase(), entry);
    if (entry.isin) next.byIsin.set(entry.isin, entry);
    if (!next.byName.has(name.toLowerCase())) next.byName.set(name.toLowerCase(), entry);
  };
  for (const r of (u && u.rows) || []) if (r.g !== 'IDX') add(r.s, r.n, r.isin, true);
  for (const row of (d && d.rows) || []) if (Array.isArray(row)) add(String(row[0] || ''), String(row[1] || ''), '', false);
  names = next;
  return names;
};

/* What a typed text means. `hit` is the one name it stands for, if that can be told; `options` are the
   names that fit it when several do, the nearest first, and `more` counts those that were left out.
   `loose` marks a hit that rests only on the directory holding one company with the typed words: good
   enough to read "nebius" as Nebius Group, not good enough to rename something the user values by hand.

   How near a name is, nearest first: a ticker of the feed; a feed ticker without its exchange ending
   ("sap" for SAP.DE); a name of the feed, letter for letter; a ticker of the directory; a name of the
   directory; then names of the feed and of the directory that contain every typed word. The feed comes
   first because it is what this page can price today, and for someone who buys in Europe "SAP" means the
   share in Frankfurt before it means the receipt in New York. */
const lookUp = (typed) => {
  const raw = String(typed || '').trim();
  const index = namesNow();
  const out = { hit: null, options: [], more: 0, loose: false };
  if (!raw) return out;
  const lower = raw.toLowerCase();
  const upper = raw.toUpperCase();
  /* said exactly: a line as this page writes it, or an ISIN */
  out.hit = index.byLabel.get(lower) || null;
  if (!out.hit && VX.isIsin(upper)) out.hit = index.byIsin.get(upper) || { sym: '', isin: upper, name: upper, listed: false };
  if (!out.hit && raw.includes(SPLIT)) {
    /* "TICKER · Name" for a ticker neither list holds (yet) */
    const [sym, ...rest] = raw.split(SPLIT);
    const ticker = sym.trim().toUpperCase();
    if (TICKER.test(ticker)) out.hit = index.bySym.get(ticker) || { sym: ticker, isin: '', name: rest.join(SPLIT).trim() || ticker, listed: false };
  }
  if (out.hit) return out;

  const dashed = upper.replace('.', '-'); /* BRK.B is written BRK-B */
  const typedWords = raw.length >= 2 ? wordsOf(raw) : [];
  const nearness = (e) => {
    const ticker = e.sym === upper || e.sym === dashed;
    if (e.listed && ticker) return 0;
    if (e.listed && e.base === lower) return 1;
    if (e.listed && e.name.toLowerCase() === lower) return 2;
    if (ticker) return 3;
    if (e.name.toLowerCase() === lower) return 4;
    if (typedWords.length && typedWords.every((t) => e.words.some((w) => wordFits(t, w)))) return e.listed ? 5 : 6;
    return null;
  };
  const found = [];
  for (const e of index.entries) {
    const near = nearness(e);
    if (near != null) found.push({ e, near, order: near + (e.words[0] && typedWords[0] && wordFits(typedWords[0], e.words[0]) ? 0 : 0.5) + e.words.length / 100 });
  }
  found.sort((a, b) => a.order - b.order);
  if (found.length) {
    const best = found[0].near;
    const same = found.filter((f) => f.near === best).length;
    /* an exact ticker or name decides when it is the only one of its kind; a name that merely contains the
       typed words decides only when no other name does, and not before three characters are typed */
    if (best <= 4 ? same === 1 : raw.length >= 3 && same === 1 && (best === 5 || found.length === 1)) out.hit = found[0].e;
    out.loose = !!out.hit && best === 6;
  }
  if (found.length > 1) {
    out.options = found.slice(0, VX.P.options).map((f) => f.e);
    out.more = found.length - out.options.length;
  }
  /* a ticker with an exchange ending that neither list holds, such as NQSE.DE */
  if (!out.hit && TICKER_ABROAD.test(upper)) out.hit = { sym: upper, isin: '', name: upper, listed: false };
  return out;
};

/* ---------- names the daily update does not fetch yet ----------
   The update runs in the GitHub repository this page is served from. A name is added there by a request:
   an issue titled "Price feed: NBIS, IE00BYVQ9F29", which the update reads, answers and closes. This page
   cannot send anything by itself, so it only prepares that request; the owner of the repository sends it. */

const REPO = (() => {
  const host = location.hostname.match(/^([a-z0-9-]+)\.github\.io$/i);
  const first = location.pathname.split('/').filter(Boolean)[0];
  const meta = document.querySelector('meta[name="repository"]');
  const name = host && first ? host[1] + '/' + first : meta ? meta.content : '';
  return /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(name) ? name : '';
})();
const ASK_BODY = 'Sent from the dashboard. Leave the title as it is and press the green button: the data update adds these names to the price feed and answers here within a few minutes.';
const askUrl = (ids) => 'https://github.com/' + REPO + '/issues/new?title=' + encodeURIComponent('Price feed: ' + ids.join(', ')) + '&body=' + encodeURIComponent(ASK_BODY);

/* remembered for this browser session only: which names a request was opened for, and when */
const ASKED = 'trading-dashboard/asked';
const readAsked = () => {
  try {
    const x = JSON.parse(sessionStorage.getItem(ASKED) || 'null');
    return x && Array.isArray(x.ids) && typeof x.at === 'string' ? x : null;
  } catch (error) {
    return null;
  }
};
let asked = readAsked();
const noteAsked = (ids) => {
  asked = { ids, at: new Date().toISOString() };
  try {
    sessionStorage.setItem(ASKED, JSON.stringify(asked));
  } catch (error) {
    /* a browser that keeps nothing still shows the note until the page is closed */
  }
  dash.changed();
};

dash.draw('feedask', (el) => {
  const holdings = dash.data('holdings');
  const ids = holdings.status === 'ok' ? [...new Set(holdings.data.map((r) => r.ask).filter((id) => id && (VX.isIsin(id) || TICKER.test(id))))].slice(0, VX.P.askNames) : [];
  const recent = !!asked && ids.every((id) => asked.ids.includes(id)) && Date.now() - new Date(asked.at).getTime() < VX.P.askedFor * 60000;
  /* drawn again only when it would read differently, so that the button keeps its place and its focus */
  const key = ids.join('|') + '#' + (recent ? asked.at : '');
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  if (!ids.length) return el.replaceChildren();
  const one = ids.length === 1;
  const head = make('p', 'tb-ask-head');
  head.append(make('b', '', (one ? 'One name is' : ids.length + ' names are') + ' not in the daily price update yet: '), ids.join(', ') + '.');
  const out = [head];
  if (REPO) {
    const link = make('a', 'tb-btn tb-primary', one ? 'Ask for it on GitHub' : 'Ask for them on GitHub');
    link.href = askUrl(ids);
    link.target = '_blank';
    link.rel = 'noopener';
    link.dataset.fk = 'ask';
    link.addEventListener('click', () => noteAsked(ids));
    const act = make('div', 'tb-actions');
    act.append(link);
    out.push(act);
    if (recent) {
      const again = make('button', 'tb-btn', 'Reload the page');
      again.type = 'button';
      again.dataset.fk = 'ask-reload';
      again.addEventListener('click', () => location.reload());
      const wait = make('p', 'tb-ask-wait', 'Request opened ' + F.stamp(asked.at) + '. Once you have sent it on GitHub, the prices take about five minutes to arrive. ');
      wait.append(again);
      out.push(wait);
    }
    out.push(
      make(
        'p',
        'vx-note',
        'The button opens a request that is already filled in, in the GitHub repository of this dashboard. Sign in there and press the green button: the update then fetches ' +
          (one ? 'this name' : 'these names') +
          ' every day and answers on GitHub within a few minutes. The request shows the tickers or ISINs in public, like everything in the repository. Your shares and prices are not part of it and stay in this browser.',
      ),
    );
  } else {
    out.push(make('p', 'vx-note', 'Names are added in the GitHub repository of this dashboard: as rows of config/universe.csv, with the ticker or the ISIN.'));
  }
  el.replaceChildren(...out);
});

/* ---------- the form ---------- */

const form = document.getElementById('pos-form');
const field = (name) => form.elements[name];
const role = (name, root) => (root || form).querySelector('[data-role="' + name + '"]');
const say = (words, bad) => {
  const msg = role('msg');
  msg.textContent = words;
  msg.classList.toggle('tb-bad', !!bad);
};

/* the number of shares as typed, kept to five decimal places; null when it is not a number above zero */
const typedShares = () => {
  const x = VX.parseAmount(field('shares').value);
  return x > 0 && VX.roundShares(x) > 0 ? VX.roundShares(x) : null;
};

/* twelve characters in the form of an ISIN whose check digit does not fit */
const mistyped = (typed) => /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(typed.trim().toUpperCase()) && !VX.isIsin(typed.trim().toUpperCase());

/* With a price of one's own filled in, a text that only loosely fits a directory name stays what was typed:
   "Bitcoin" valued by hand is not the one listed company whose name starts with that word. */
const keptAsTyped = (found) => found.loose && field('manual').value.trim() !== '';

/* how a name that was found reads in a sentence */
const called = (hit) => (hit.sym ? (hit.name && hit.name !== hit.sym ? hit.name + ' (' + hit.sym + ')' : 'ticker ' + hit.sym) : 'ISIN ' + hit.isin);

/* the names that fit what is typed, offered under the field; choosing one fills the field with it */
const suggest = role('suggest');
let offered = '';
const offer = (found) => {
  const key = found.options.map((e) => e.sym).join('|') + '#' + (found.hit ? found.hit.sym : '') + '#' + found.more;
  if (key === offered) return;
  offered = key;
  const rows = found.options.map((entry) => {
    const button = make('button', 'tb-pick');
    button.type = 'button';
    button.tabIndex = -1; /* reached with the arrow keys from the field, so that Tab still goes to the next field */
    button.dataset.fk = 'pick-' + entry.sym;
    if (found.hit && found.hit.sym === entry.sym) button.setAttribute('aria-pressed', 'true');
    button.append(make('b', '', entry.sym), make('span', 'tb-pick-name', entry.name), make('span', 'tb-pick-state', entry.listed ? 'in the daily update' : 'can be added'));
    button.addEventListener('click', () => {
      field('name').value = entry.label;
      reading();
      field('shares').focus();
    });
    return button;
  });
  if (found.more) rows.push(make('p', 'tb-pick-more', 'and ' + found.more + ' more: type more of the name'));
  suggest.hidden = !rows.length;
  suggest.replaceChildren(...rows);
};
/* arrow keys walk from the field through the names and back; Escape returns to the field */
form.addEventListener('keydown', (event) => {
  const picks = [...suggest.querySelectorAll('.tb-pick')];
  const at = picks.indexOf(document.activeElement);
  const inField = document.activeElement === field('name');
  if (!picks.length || (!inField && at < 0)) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const to = event.key === 'ArrowDown' ? at + 1 : at < 0 ? picks.length - 1 : at - 1;
    (picks[to] || field('name')).focus();
  } else if (event.key === 'Escape' && at >= 0) {
    field('name').focus();
  }
});

const reading = () => {
  const shares = typedShares();
  const price = VX.parseAmount(field('price').value);
  const typed = field('name').value.trim();
  const found = lookUp(typed);
  const parts = [];
  if (typed) {
    const hit = keptAsTyped(found) ? null : found.hit;
    if (keptAsTyped(found)) parts.push('“' + typed + '”, kept as typed and valued at your own price');
    else if (hit && hit.listed) parts.push(hit.name + ' (' + hit.sym + '), priced from the daily feed');
    else if (hit) parts.push(called(hit) + ', which the daily update does not fetch yet: add the position, then ask for it with the link above your list');
    else if (!names.universe) parts.push('“' + typed + '”');
    else if (mistyped(typed)) parts.push('“' + typed + '” has the form of an ISIN, but its check digit does not fit: one character is mistyped');
    else if (found.options.length) parts.push('“' + typed + '” fits several names: choose one under the field');
    else parts.push('“' + typed + '” is not a name this page knows. For a share or ETF listed in Europe, enter its ISIN; anything else can be kept with a price of your own');
  }
  if (shares && price > 0) parts.push(shareCount(shares) + (shares === 1 ? ' share' : ' shares') + ' at ' + F.eur2(price) + ' = ' + F.eur2(shares * price) + ' invested');
  else if (shares) parts.push(shareCount(shares) + (shares === 1 ? ' share' : ' shares'));
  role('reads').textContent = parts.length ? 'Reads as: ' + parts.join(' · ') : '';
  offer(found);
};
form.addEventListener('input', reading);
/* the lists of names arrive after the page: read the field again when they do */
dash.onData(() => {
  if (dash.params().tab === 'positions' && !wantDirectory) {
    wantDirectory = true;
    dash.data('directory');
  }
  if (field('name').value) reading();
});

function stopEdit() {
  delete form.dataset.edit;
  form.reset();
  role('submit').textContent = 'Add position';
  role('cancel').hidden = true;
  document.getElementById('pos-form-title').textContent = 'Add a position';
  reading();
}
function startEdit(id) {
  const p = store.positions().find((x) => x.id === id);
  if (!p) return;
  form.dataset.edit = id;
  field('name').value = p.sym ? (p.name && p.name !== p.sym ? p.sym + SPLIT + p.name : p.sym) : p.isin || p.name;
  field('shares').value = String(p.shares);
  field('price').value = VX.plainNumber(p.price);
  field('date').value = p.date || '';
  field('manual').value = p.manual == null ? '' : VX.plainNumber(p.manual);
  field('note').value = p.note || '';
  role('submit').textContent = 'Save changes';
  role('cancel').hidden = false;
  document.getElementById('pos-form-title').textContent = 'Change a position';
  say('');
  reading();
  document.getElementById('pos-add').scrollIntoView({ block: 'start', behavior: 'smooth' });
  field('shares').focus({ preventScroll: true });
}
role('cancel').addEventListener('click', () => {
  stopEdit();
  say('');
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const typed = field('name').value.trim();
  const shares = typedShares();
  const price = VX.parseAmount(field('price').value);
  const manualText = field('manual').value.trim();
  const manual = manualText ? VX.parseAmount(manualText) : null;
  const today = new Date().toISOString().slice(0, 10);
  const fail = (name, words) => {
    say(words, true);
    field(name).focus();
  };
  if (!typed) return fail('name', 'Enter a name, a ticker or an ISIN.');
  if (!shares) return fail('shares', 'Enter how many shares you hold, as a number above zero. Fractions are kept to ' + VX.SHARE_DIGITS + ' decimal places.');
  if (!(price > 0)) return fail('price', 'Enter the price you paid per share in euro, as a number above zero.');
  if (manualText && !(manual > 0)) return fail('manual', 'The price now must be a number above zero, or left empty.');
  if (field('date').value && field('date').value > today) return fail('date', 'The purchase date lies in the future.');
  const found = lookUp(typed);
  if (!found.hit && mistyped(typed)) return fail('name', '“' + typed + '” has the form of an ISIN, but its check digit does not fit. One character is mistyped: compare it with your broker’s.');
  /* several names fit and none was chosen: saving the bare text would leave a position nothing can price */
  if (!found.hit && found.options.length && manual == null) return fail('name', '“' + typed + '” fits several names. Choose one under the field, or enter a price now to keep it as typed.');
  const hit = (keptAsTyped(found) ? null : found.hit) || { sym: '', isin: '', name: typed, listed: false };
  const entry = { sym: hit.sym, isin: hit.isin || '', name: hit.name, shares, price, date: field('date').value, manual, note: field('note').value };
  const editing = form.dataset.edit;
  const saved = editing ? store.update(editing, entry) : store.add(entry);
  if (!saved) return say('That could not be saved. Check the number of shares and the price.', true);
  stopEdit();
  const waits = !hit.listed && (saved.sym || saved.isin);
  say(
    (editing ? 'Saved the changes to ' : 'Added ') +
      saved.name +
      '.' +
      (waits ? ' The daily update does not fetch its price yet: ask for it with the link above your positions.' : !saved.sym && !saved.manual ? ' It has no price feed, so it stays unvalued until you add a price now.' : ''),
  );
  field('name').focus();
});

/* ---------- sell rules ---------- */

const rulesForm = document.getElementById('rules-form');
const showRules = () => {
  const rules = store.rules();
  for (const input of rulesForm.querySelectorAll('input[name]')) {
    if (input.type === 'checkbox') input.checked = !!rules[input.name];
    else if (document.activeElement !== input) input.value = rules[input.name];
  }
};
rulesForm.addEventListener('change', (event) => {
  const input = event.target;
  if (!input.name) return;
  if (input.type === 'checkbox') return store.setRules({ [input.name]: input.checked });
  const value = VX.parseAmount(input.value);
  if (value > 0 && value <= 1000) store.setRules({ [input.name]: value });
  input.value = store.rules()[input.name];
});
rulesForm.addEventListener('submit', (event) => event.preventDefault());
role('rules-reset', rulesForm).addEventListener('click', () => store.resetRules());
dash.onData(showRules);

/* ---------- positions as a file: save here, load anywhere ---------- */

const listBox = document.getElementById('pos-list');
const storeBox = document.getElementById('pos-store');
const tell = (words, bad) => {
  const msg = role('file-msg', listBox);
  msg.textContent = words;
  msg.classList.toggle('tb-bad', !!bad);
};
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

role('export', listBox).addEventListener('click', () => {
  const name = 'trading-dashboard-positions-' + new Date().toISOString().slice(0, 10) + '.json';
  const blob = new Blob([store.exportText()], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  store.markFiled();
  tell('Saved as ' + name + ' in your downloads folder. To use it elsewhere, open this page there and choose “Load positions from a file”.');
});

const picker = role('import-file', listBox);
const loadFile = async (file) => {
  if (!file) return;
  try {
    const source = await file.text();
    const have = store.positions().length;
    const result = store.importText(source, (count) => !have || confirm('Replace the ' + plural(have, 'position', 'positions') + ' in this browser with the ' + count + ' in ' + file.name + '?'));
    if (!result) return tell('Nothing was changed.');
    stopEdit();
    tell('Loaded ' + plural(result.positions, 'position', 'positions') + ' from ' + file.name + ', with the sell rules, watchlist and hidden names saved in it.' + (result.dropped ? ' ' + plural(result.dropped, 'entry was', 'entries were') + ' incomplete and left out.' : ''));
  } catch (error) {
    tell(error.message, true);
  }
};
role('import', listBox).addEventListener('click', () => picker.click());
picker.addEventListener('change', () => {
  const file = picker.files && picker.files[0];
  picker.value = '';
  loadFile(file);
});
/* a file can also be dropped onto the list */
listBox.addEventListener('dragover', (event) => {
  if (event.dataTransfer && [...event.dataTransfer.types].includes('Files')) event.preventDefault();
});
listBox.addEventListener('drop', (event) => {
  const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
  if (!file) return;
  event.preventDefault();
  loadFile(file);
});

/* whether the file you last saved or loaded still holds what this browser holds */
dash.draw('filestate', (el) => {
  const info = store.info();
  role('export', listBox).disabled = info.empty; /* nothing to put in a file yet */
  el.classList.toggle('tb-filestate-open', !!info.unfiled);
  if (info.empty) el.textContent = '';
  else if (!info.filed) el.textContent = 'Not saved to a file yet.';
  else if (info.unfiled) el.textContent = 'Changed since your last file of ' + F.stamp(info.filed) + '.';
  else el.textContent = 'Same as your file of ' + F.stamp(info.filed) + '.';
});

role('wipe', storeBox).addEventListener('click', () => {
  if (!confirm('Delete all positions, sell rules, the watchlist and hidden names saved in this browser? This cannot be undone.')) return;
  store.wipe();
  stopEdit();
  tell('');
  const msg = role('store-msg', storeBox);
  msg.textContent = 'Everything saved in this browser was deleted. Files you saved earlier are untouched.';
});
