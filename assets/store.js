/* What this browser keeps for you: positions, sell rules, the watchlist and hidden names.
   Everything lives in localStorage on this device. Nothing here is ever sent anywhere. */

const VX = window.VX;
const KEY = 'trading-dashboard/v1';

/* Starting values for the sell rules. Percentages are whole numbers; a rule only counts while it is switched on. */
VX.RULES = { loss_on: true, loss: 15, trend_on: true, high_on: true, high: 25, gain_on: false, gain: 50, weight_on: true, weight: 25 };

const text = (value, limit) => String(value == null ? '' : value).trim().slice(0, limit);
const positive = (value) => {
  const x = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(x) && x > 0 ? x : null;
};
const isDay = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* shares are kept to five decimal places, the precision brokers use for fractions of a share */
VX.SHARE_DIGITS = 5;
VX.roundShares = (x) => Math.round(x * 10 ** VX.SHARE_DIGITS) / 10 ** VX.SHARE_DIGITS;

/* An ISIN, the twelve-character number every security carries: two letters, nine letters or digits and a
   check digit. The check digit catches a mistyped character before the number is asked for anywhere. */
VX.isIsin = (value) => {
  const s = String(value == null ? '' : value);
  if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(s)) return false;
  const digits = [...s].map((ch) => parseInt(ch, 36)).join('');
  let total = 0;
  [...digits].reverse().forEach((ch, i) => {
    let d = +ch;
    if (i % 2 === 1) d = d > 4 ? d * 2 - 9 : d * 2;
    total += d;
  });
  return total % 10 === 0;
};

/* one position, checked field by field; null when it cannot be used */
const cleanPosition = (p) => {
  if (!p || typeof p !== 'object') return null;
  const price = positive(p.price);
  const name = text(p.name, 80);
  const sym = text(p.sym, 20);
  const isin = text(p.isin, 12).toUpperCase();
  /* entries made before shares were typed in directly carry the euro amount instead: turn it into shares */
  const typed = positive(p.shares);
  const fromAmount = !typed && price && positive(p.invested) ? positive(p.invested) / price : null;
  const shares = typed || fromAmount ? VX.roundShares(typed || fromAmount) : null;
  const known = VX.isIsin(isin) ? isin : '';
  if (!shares || !price || (!name && !sym && !known)) return null;
  const row = { id: text(p.id, 24) || newId(), sym, name: name || sym || known, shares, price, date: isDay(p.date) ? p.date : '', manual: positive(p.manual), note: text(p.note, 120) };
  if (known) row.isin = known; /* only entries made by ISIN carry one */
  return row;
};
const cleanList = (list) => [...new Set((Array.isArray(list) ? list : []).map((s) => text(s, 20)).filter(Boolean))];
const cleanRules = (r) => {
  const out = { ...VX.RULES };
  if (!r || typeof r !== 'object') return out;
  for (const key of Object.keys(VX.RULES)) {
    if (key.endsWith('_on')) {
      if (typeof r[key] === 'boolean') out[key] = r[key];
    } else {
      const x = positive(r[key]);
      if (x && x <= 1000) out[key] = x;
    }
  }
  return out;
};
const cleanState = (raw) => ({
  v: 2,
  positions: (Array.isArray(raw && raw.positions) ? raw.positions : []).map(cleanPosition).filter(Boolean),
  watch: cleanList(raw && raw.watch),
  hidden: cleanList(raw && raw.hidden),
  rules: cleanRules(raw && raw.rules),
  changed: raw && typeof raw.changed === 'string' ? raw.changed : null,
  filed: raw && typeof raw.filed === 'string' ? raw.filed : null /* when this browser's content last matched a file */,
});

let working = true; /* false when the browser refuses to store anything, for example in some private windows */
const read = () => {
  try {
    return cleanState(JSON.parse(localStorage.getItem(KEY) || '{}'));
  } catch (error) {
    return cleanState({});
  }
};
let state = read();
const persist = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    working = true;
  } catch (error) {
    working = false;
  }
  dash.changed();
};
const save = () => {
  state.changed = new Date().toISOString();
  persist();
};
/* nothing a file would need to carry: no positions, no lists, and the sell rules as they started */
const isEmpty = () => !state.positions.length && !state.watch.length && !state.hidden.length && JSON.stringify(state.rules) === JSON.stringify(VX.RULES);
try {
  localStorage.setItem(KEY + '/probe', '1');
  localStorage.removeItem(KEY + '/probe');
} catch (error) {
  working = false;
}

VX.store = {
  positions: () => state.positions.map((p) => ({ ...p })),
  add: (p) => {
    const row = cleanPosition({ ...p, id: newId() });
    if (!row) return null;
    state.positions.push(row);
    save();
    return row;
  },
  update: (id, p) => {
    const at = state.positions.findIndex((x) => x.id === id);
    const row = cleanPosition({ ...p, id });
    if (at < 0 || !row) return null;
    state.positions[at] = row;
    save();
    return row;
  },
  remove: (id) => {
    state.positions = state.positions.filter((p) => p.id !== id);
    save();
  },
  watch: () => [...state.watch],
  toggleWatch: (sym) => {
    state.watch = state.watch.includes(sym) ? state.watch.filter((s) => s !== sym) : [...state.watch, sym];
    save();
  },
  hidden: () => [...state.hidden],
  hide: (sym) => {
    if (!state.hidden.includes(sym)) state.hidden.push(sym);
    save();
  },
  unhide: (sym) => {
    state.hidden = state.hidden.filter((s) => s !== sym);
    save();
  },
  rules: () => ({ ...state.rules }),
  setRules: (patch) => {
    state.rules = cleanRules({ ...state.rules, ...patch });
    save();
  },
  resetRules: () => {
    state.rules = { ...VX.RULES };
    save();
  },
  info: () => ({
    working,
    changed: state.changed,
    filed: state.filed,
    empty: isEmpty(),
    /* true when a file saved now would differ from the last one, or none was ever saved */
    unfiled: !isEmpty() && (!state.filed || (!!state.changed && state.changed > state.filed)),
    positions: state.positions.length,
    watch: state.watch.length,
    hidden: state.hidden.length,
  }),
  /* the file: positions, sell rules, watchlist and hidden names, readable in any text editor */
  exportText: () => JSON.stringify({ app: 'trading-dashboard', saved: new Date().toISOString(), v: state.v, positions: state.positions, rules: state.rules, watch: state.watch, hidden: state.hidden }, null, 2),
  /* call after the file has been handed to the browser: from now on this browser and the file hold the same */
  markFiled: () => {
    state.filed = new Date().toISOString();
    if (state.changed && state.changed > state.filed) state.filed = state.changed;
    persist();
  },
  /* Replaces what is stored with the content of a file saved from this dashboard. Throws a readable message
     when the file is not one. `agree` is asked first, with the number of positions in the file. */
  importText: (source, agree) => {
    let raw;
    try {
      raw = JSON.parse(source);
    } catch (error) {
      throw new Error('That is not a file saved from this dashboard: it could not be read.');
    }
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.positions)) throw new Error('That is not a file saved from this dashboard: it has no list of positions.');
    const next = cleanState(raw);
    const dropped = raw.positions.length - next.positions.length;
    if (agree && !agree(next.positions.length)) return null;
    state = next;
    state.changed = new Date().toISOString();
    state.filed = state.changed;
    persist();
    return { positions: next.positions.length, dropped };
  },
  wipe: () => {
    state = cleanState({});
    save();
  },
};

/* A number as people type it: 1500, 1,500.50, 1.500,50 and 182,40 all read the way they were meant.
   One mark followed by exactly three digits is ambiguous (1.500 or 98,305): for an amount of money it is
   read as a thousands mark, for a price per share or a percentage as a decimal mark. */
VX.parseAmount = (input, amount) => {
  let s = String(input == null ? '' : input).replace(/[\s€$%]/g, '');
  if (!s || /[^0-9.,]/.test(s)) return null;
  const comma = s.lastIndexOf(',');
  const dot = s.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    const decimal = comma > dot ? ',' : '.';
    s = s.split(decimal === ',' ? '.' : ',').join('');
    s = s.replace(decimal, '.');
  } else if (comma >= 0 || dot >= 0) {
    const parts = s.split(comma >= 0 ? ',' : '.');
    const grouped = parts.length > 2 || (!!amount && parts[1].length === 3 && parts[0] !== '' && parts[0] !== '0');
    s = grouped ? parts.join('') : parts.join('.');
  }
  const x = parseFloat(s);
  return Number.isFinite(x) ? x : null;
};
/* a stored number written back into a form field so that it reads the same way again */
VX.plainNumber = (x) => {
  const s = String(x);
  return /\.\d{3}$/.test(s) ? s + '0' : s;
};

dash.local('positions', () => VX.store.positions());
dash.local('watch', () => VX.store.watch());
dash.local('hidden', () => VX.store.hidden());
dash.local('sellrules', () => VX.store.rules());

/* another tab of the same browser changed something: pick it up */
window.addEventListener('storage', (event) => {
  if (event.key === KEY) {
    state = read();
    dash.changed();
  }
});
