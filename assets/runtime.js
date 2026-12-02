/* Stand-alone runtime. The page's scripts are written against a small `dash` interface:
   data sources, calculations worked out from them, and drawings that fill marked elements.
   Here the sources are the files in /data, which the daily GitHub job refreshes, plus what
   this browser has saved locally (positions, watchlist, settings). */
(() => {
  const SOURCES = {
    vix: { url: 'data/vix.csv', kind: 'csv' },
    spx: { url: 'data/spx.csv', kind: 'csv' },
    market: { url: 'data/market.json', kind: 'json' },
    universe: { url: 'data/universe.json', kind: 'json' },
    meta: { url: 'data/meta.json', kind: 'json' },
    /* names and tickers of all US-listed shares; only fetched once something asks for it */
    directory: { url: 'data/directory.json', kind: 'json' },
  };
  const DEFAULTS = { range: '1y', horizon: '12m', tab: 'overview', rule: 'steady', group: 'all', limit: 25 };
  const TABS = ['overview', 'market', 'positions', 'ideas', 'evidence'];
  const VIEW_ONLY = ['tab', 'range', 'limit'];

  const state = {}; /* source id -> {status, data, message} */
  const local = {}; /* local dataset id -> getter */
  const calcs = {};
  const draws = [];
  const watchers = [];
  let cache = new Map();
  let params = { ...DEFAULTS };
  let queued = false;
  let started = false;

  const fromHash = location.hash.replace('#', '');
  if (TABS.includes(fromHash)) params.tab = fromHash;

  const parseCsv = (text) => {
    const lines = text.trim().split(/\r?\n/);
    const columns = lines[0].split(',');
    const rows = lines.slice(1).map((line) => {
      const cells = line.split(',');
      const row = {};
      columns.forEach((name, i) => (row[name] = cells[i] === undefined || cells[i] === '' ? null : cells[i]));
      return row;
    });
    rows.columns = columns;
    return rows;
  };

  const safe = (fn, what) => {
    try {
      fn();
    } catch (error) {
      console.error('dashboard:', what, error);
    }
  };

  const run = () => {
    queued = false;
    /* a redraw replaces table rows, so remember which control had the focus and hand it back */
    const active = document.activeElement;
    const focusKey = active && active.dataset ? active.dataset.fk : null;
    for (const fn of watchers) safe(fn, 'onData');
    for (const [name, fn] of draws) {
      for (const el of document.querySelectorAll('[data-draw="' + name + '"]')) {
        if (!el.closest('[hidden]')) safe(() => fn(el), name);
      }
    }
    if (focusKey && !document.contains(active)) {
      const again = document.querySelector('[data-fk="' + CSS.escape(focusKey) + '"]');
      if (again) again.focus({ preventScroll: true });
    }
  };
  const schedule = () => {
    if (queued || !started) return;
    queued = true;
    requestAnimationFrame(run);
  };

  const load = (id) => {
    const source = SOURCES[id];
    const empty = source.kind === 'csv' ? [] : null;
    state[id] = { status: 'loading', data: empty };
    fetch(source.url, { cache: 'no-cache' })
      .then((response) => {
        if (response.status === 404) throw Object.assign(new Error('not there yet'), { missing: true });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return source.kind === 'csv' ? response.text().then(parseCsv) : response.json();
      })
      .then((data) => {
        state[id] = { status: 'ok', data };
      })
      .catch((error) => {
        state[id] = { status: error.missing ? 'missing' : 'error', data: empty, message: error.message };
      })
      .finally(() => {
        cache = new Map();
        schedule();
      });
  };

  const data = (id) => {
    if (SOURCES[id]) {
      if (!state[id]) load(id);
      return state[id];
    }
    if (local[id]) return { status: 'ok', data: local[id]() };
    const calc = calcs[id];
    if (!calc) return { status: 'missing', data: null };
    if (cache.has(id)) return cache.get(id);
    const inputs = calc.inputs.map(data);
    const blocked = inputs.find((d) => d.status !== 'ok');
    if (blocked) return { status: blocked.status, data: null, message: blocked.message };
    /* optional inputs arrive as null until they have loaded, and never block the calculation */
    const extras = (calc.optional || []).map(data);
    if (extras.some((d) => d.status === 'loading')) return { status: 'loading', data: null };
    let result;
    try {
      result = { status: 'ok', data: calc.fn(...inputs.map((d) => d.data), ...extras.map((d) => (d.status === 'ok' ? d.data : null))) };
    } catch (error) {
      console.error('dashboard: calculation', id, error);
      result = { status: 'error', data: null, message: error.message };
    }
    cache.set(id, result);
    return result;
  };

  window.dash = {
    data,
    calc: (id, definition) => {
      calcs[id] = definition;
    },
    loader: () => {},
    draw: (name, fn) => {
      draws.push([name, fn]);
    },
    onData: (fn) => {
      watchers.push(fn);
    },
    colors: ['var(--series-1)', 'var(--series-2)', 'var(--series-3)'],
    params: () => ({ ...params }),
    setParams: (changes) => {
      const moved = Object.keys(changes).filter((key) => params[key] !== changes[key]);
      if (!moved.length) return;
      params = { ...params, ...changes };
      /* which tab or chart range is showing changes no calculation, so those keep the cache */
      if (moved.some((key) => !VIEW_ONLY.includes(key))) cache = new Map();
      schedule();
    },
    resetParams: () => {
      params = { ...DEFAULTS };
      cache = new Map();
      schedule();
    },
    setLink: (name) => {
      history.replaceState(null, '', '#' + name);
    },
    refresh: (id) => {
      if (SOURCES[id]) load(id);
    },
    /* additions for the stand-alone page */
    local: (id, getter) => {
      local[id] = getter;
    },
    changed: () => {
      cache = new Map();
      schedule();
    },
    tabs: TABS,
  };

  const start = () => {
    started = true;
    schedule();
    const root = document.getElementById('dash-root');
    if (root && 'ResizeObserver' in window) {
      let width = root.clientWidth;
      new ResizeObserver(() => {
        if (root.clientWidth !== width) {
          width = root.clientWidth;
          schedule();
        }
      }).observe(root);
    }
  };
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start);
})();
