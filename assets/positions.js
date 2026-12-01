/* Your positions: what they are worth now, how they stand against your sell rules, and the forms that edit them. */

const VX = window.VX;
const { K } = VX;
const { F, make, cell, body } = VX.ui;
const store = VX.store;

VX.P = {
  weightFrom: 4, /* the size rule only counts once this many positions have a price; with fewer, every one is large */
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
    const fx = market && market.fx;
    const rows = positions.map((p) => {
      /* an entry saved before the price feed had loaded carries no ticker: match it by what was typed */
      const typed = p.name.trim();
      const u = p.sym ? feed.get(p.sym) : feed.get(typed.toUpperCase()) || feed.get(typed.toUpperCase().replace('.', '-')) || byName.get(typed.toLowerCase()) || null;
      const fromFeed = u ? VX.toEuro(u.last, u.cur, fx) : null;
      const now = p.manual != null ? p.manual : fromFeed;
      const shares = p.shares;
      const invested = shares * p.price; /* what the shares cost at the purchase price */
      const value = now == null ? null : shares * now;
      return {
        id: p.id,
        sym: p.sym || (u ? u.s : ''),
        name: !p.sym && u ? u.n : p.name,
        date: p.date,
        note: p.note,
        invested,
        price: p.price,
        manual: p.manual,
        shares,
        now,
        source: p.manual != null ? 'your own price' : fromFeed != null ? 'close of ' + F.day(u.date) : 'no price',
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
const checkCell = (r) => {
  const td = cell('', 'vx-t tb-check');
  if (r.status === 'No price') {
    td.append(make('span', 'vx-few', 'No price'), make('span', 'vx-span', r.sym ? 'not in the price feed yet' : 'add a current price to check it'));
    return td;
  }
  td.append(VX.stateTag(r.status, r.status === 'Review'));
  td.append(make('span', 'vx-span', r.hits.length ? r.hits.join('; ') : r.partly ? 'no rule hit; trend rules need a price feed' : 'no rule hit'));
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
        checkCell(r),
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

/* ---------- the list of names the price feed knows ---------- */

const namesList = document.getElementById('tb-names');
let listedFor = null;
const optionFor = new Map(); /* option text -> row */
dash.onData(() => {
  const universe = dash.data('universe');
  if (universe.status !== 'ok' || universe.data === listedFor) return;
  listedFor = universe.data;
  optionFor.clear();
  const options = [];
  for (const r of universe.data.rows || []) {
    if (r.g === 'IDX') continue;
    const label = r.s + ' · ' + r.n;
    optionFor.set(label.toLowerCase(), r);
    const option = document.createElement('option');
    option.value = label;
    options.push(option);
  }
  namesList.replaceChildren(...options);
});

/* which feed row a typed name means, if any */
const resolve = (typed) => {
  const raw = typed.trim();
  const rows = (listedFor && listedFor.rows ? listedFor.rows : []).filter((r) => r.g !== 'IDX');
  const lower = raw.toLowerCase();
  let row = optionFor.get(lower);
  if (!row) row = rows.find((r) => r.s.toLowerCase() === lower || r.s.toLowerCase() === lower.replace('.', '-'));
  if (!row) row = rows.find((r) => r.n.toLowerCase() === lower);
  if (!row && lower.length >= 3) {
    /* a ticker without its exchange ending, or a name that only one company carries */
    const close = rows.filter((r) => r.s.toLowerCase().split('.')[0] === lower || r.n.toLowerCase().includes(lower));
    if (close.length === 1) row = close[0];
  }
  return row ? { sym: row.s, name: row.n } : { sym: '', name: raw };
};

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

const reading = () => {
  const shares = typedShares();
  const price = VX.parseAmount(field('price').value);
  const typed = field('name').value.trim();
  const parts = [];
  if (typed) {
    const hit = resolve(typed);
    parts.push(hit.sym ? hit.name + ' (' + hit.sym + '), priced from the daily feed' : listedFor ? '“' + typed + '” is not in the price feed: add a price now to value it' : '“' + typed + '”');
  }
  if (shares && price > 0) parts.push(shareCount(shares) + (shares === 1 ? ' share' : ' shares') + ' at ' + F.eur2(price) + ' = ' + F.eur2(shares * price) + ' invested');
  else if (shares) parts.push(shareCount(shares) + (shares === 1 ? ' share' : ' shares'));
  role('reads').textContent = parts.length ? 'Reads as: ' + parts.join(' · ') : '';
};
form.addEventListener('input', reading);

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
  field('name').value = p.sym ? p.sym + ' · ' + p.name : p.name;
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
  if (!typed) return fail('name', 'Enter a ticker or a name.');
  if (!shares) return fail('shares', 'Enter how many shares you hold, as a number above zero. Fractions are kept to ' + VX.SHARE_DIGITS + ' decimal places.');
  if (!(price > 0)) return fail('price', 'Enter the price you paid per share in euro, as a number above zero.');
  if (manualText && !(manual > 0)) return fail('manual', 'The price now must be a number above zero, or left empty.');
  if (field('date').value && field('date').value > today) return fail('date', 'The purchase date lies in the future.');
  const hit = resolve(typed);
  const entry = { sym: hit.sym, name: hit.name, shares, price, date: field('date').value, manual, note: field('note').value };
  const editing = form.dataset.edit;
  const saved = editing ? store.update(editing, entry) : store.add(entry);
  if (!saved) return say('That could not be saved. Check the number of shares and the price.', true);
  stopEdit();
  say((editing ? 'Saved the changes to ' : 'Added ') + saved.name + '.' + (!saved.sym && !saved.manual ? ' It has no price feed, so it stays unvalued until you add a price now.' : ''));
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
