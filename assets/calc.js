/* VIX trading dashboard: every figure on the page is worked out here from two files, `vix` and `spx`.
   Conventions: the calendar is S&P 500 trading days; a signal is read at a close and acted on at the
   next close; changes are index changes without dividends, costs or taxes. */

const VX = (window.VX = {
  /* Fixed references. The arithmetic and the wording both read these, so they cannot drift apart. */
  K: {
    edges: [15, 20, 30, 40], /* VIX zone edges */
    zones: ['Calm', 'Normal', 'Elevated', 'Fear', 'Panic'],
    enter: 30, /* a fear episode starts at the first close at or above this */
    exit: 20, /* and ends at the first close under this */
    levels: [30, 35, 40], /* trigger ladder */
    avgDays: 200, /* trend: S&P 500 against the average of this many closes */
    week: 5, /* sessions for the short VIX change */
    year: 252, /* sessions in a year */
    horizons: { '3m': 63, '6m': 126, '12m': 252 },
    horizonWords: { '3m': '3 months', '6m': '6 months', '12m': '12 months' },
    ranges: { '6m': 126, '1y': 252, '5y': 1260, '10y': 2520, all: Infinity },
    near: 1, /* % band around the average in which the trend label is fragile */
    few: 100, /* regime cells resting on fewer days than this are greyed */
    cash: 3, /* % a year earned on cash in the second return column */
    calmSell: 15, /* the sell-when-calm rule leaves under this */
    stale: 2, /* the closes are flagged as old once this many weekdays have passed without a new one */
    log: 8, /* regime changes listed */
  },
});
VX.zoneOf = (v) => VX.K.zones[VX.K.edges.filter((e) => v >= e).length];
VX.span = (i) => {
  const e = VX.K.edges;
  return i === 0 ? 'under ' + e[0] : i === e.length ? e[i - 1] + ' or more' : e[i - 1] + ' to ' + e[i];
};
VX.round = (x, digits) => (x == null || !isFinite(x) ? null : Math.round(x * 10 ** digits) / 10 ** digits);
VX.stats = (changes) => {
  /* changes: % changes; returns the share that ended higher, the average, the median and the low end */
  if (!changes.length) return { n: 0, higher: null, avg: null, median: null, bad: null, worst: null };
  const sorted = Float64Array.from(changes).sort();
  return {
    n: sorted.length,
    higher: VX.round((100 * changes.filter((c) => c > 0).length) / changes.length, 0),
    avg: VX.round(d3.mean(sorted), 1),
    median: VX.round(d3.quantileSorted(sorted, 0.5), 1),
    bad: VX.round(d3.quantileSorted(sorted, 0.1), 1),
    worst: VX.round(sorted[0], 1),
  };
};

dash.calc('days', {
  title: 'VIX and S&P 500, day by day',
  description:
    'One row per S&P 500 trading day since the first VIX close: both closes, the 200-day average, the fall from the record close, the VIX zone and whether a fear episode is running.',
  inputs: ['vix', 'spx'],
  fn: (vixRows, spxRows) => {
    const K = VX.K;
    const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    const vix = [...vixRows].sort(byDate);
    const spx = [...spxRows].sort(byDate);
    if (!vix.length || !spx.length) return [];
    const vixOn = new Map(vix.map((r) => [r.date, +r.close]));
    const firstVix = vix[0].date;
    const out = [];
    let sum = 0;
    let record = 0;
    let lastVix = null;
    let episode = false;
    for (let i = 0; i < spx.length; i++) {
      const date = spx[i].date;
      const close = +spx[i].close;
      sum += close;
      if (i >= K.avgDays) sum -= +spx[i - K.avgDays].close;
      record = Math.max(record, close);
      if (date < firstVix || i < K.avgDays - 1) continue;
      const v = vixOn.has(date) ? vixOn.get(date) : lastVix; /* a missing VIX close is carried forward */
      if (v == null) continue;
      lastVix = v;
      if (!episode && v >= K.enter) episode = true;
      else if (episode && v < K.exit) episode = false;
      out.push({
        date,
        vix: v,
        spx: close,
        avg200: VX.round(sum / K.avgDays, 4),
        record,
        drawdown: VX.round(100 * (close / record - 1), 3),
        zone: VX.zoneOf(v),
        episode: episode ? 1 : 0,
      });
    }
    return out;
  },
});

dash.calc('now', {
  title: 'Latest close',
  description:
    'The latest session: VIX level, change, zone and rank; the S&P 500 against its record and its 200-day average; the running or most recent fear episode.',
  inputs: ['days'],
  fn: (days) => {
    const K = VX.K;
    const n = days.length;
    if (!n) return [];
    const d = days[n - 1];
    const prev = days[Math.max(0, n - 2)];
    const weekAgo = days[Math.max(0, n - 1 - K.week)];
    const lowerShare = (rows) => VX.round((100 * rows.filter((r) => r.vix < d.vix).length) / rows.length, 0);
    const lastYear = days.slice(-K.year);
    let recordAt = n - 1;
    while (recordAt > 0 && days[recordAt].spx !== d.record) recordAt--;
    /* fear episodes as [start, end) index pairs; end is null while one is running */
    const episodes = [];
    for (let i = 0; i < n; i++) {
      const on = days[i].episode === 1;
      const was = i > 0 && days[i - 1].episode === 1;
      if (on && !was) episodes.push([i, null]);
      if (!on && was) episodes[episodes.length - 1][1] = i;
    }
    const describe = (ep) => {
      if (!ep) return {};
      const [a, b] = ep;
      const stop = b == null ? n : b;
      let peak = a;
      for (let i = a; i < stop; i++) if (days[i].vix > days[peak].vix) peak = i;
      return {
        start: days[a].date,
        startVix: days[a].vix,
        peak: days[peak].vix,
        peakDate: days[peak].date,
        end: b == null ? null : days[b].date,
        sessions: (b == null ? n - 1 : b) - a,
        entryDate: a + 1 < n ? days[a + 1].date : null,
        entry: a + 1 < n ? days[a + 1].spx : null,
        since: a + 1 < n ? VX.round(100 * (d.spx / days[a + 1].spx - 1), 1) : null,
      };
    };
    const running = d.episode === 1 ? describe(episodes[episodes.length - 1]) : {};
    const finished = describe([...episodes].reverse().find((e) => e[1] != null));
    const gap = 100 * (d.spx / d.avg200 - 1);
    return [
      {
        date: d.date,
        first_date: days[0].date,
        vix: d.vix,
        vix_day: VX.round(d.vix - prev.vix, 2),
        vix_week: VX.round(d.vix - weekAgo.vix, 2),
        zone: d.zone,
        zone_span: VX.span(K.zones.indexOf(d.zone)),
        rank_all: lowerShare(days),
        rank_year: lowerShare(lastYear),
        vix_median: VX.round(d3.median(days, (r) => r.vix), 2),
        vix_year_high: d3.max(lastYear, (r) => r.vix),
        vix_year_low: d3.min(lastYear, (r) => r.vix),
        spx: d.spx,
        spx_day: VX.round(100 * (d.spx / prev.spx - 1), 2),
        record: d.record,
        record_date: days[recordAt].date,
        drawdown: VX.round(d.drawdown, 1),
        avg200: VX.round(d.avg200, 2),
        gap200: VX.round(gap, 1),
        side: d.spx >= d.avg200 ? 'above' : 'below',
        trend: d.spx >= d.avg200 ? 'at or above' : 'below',
        near: Math.abs(gap) < K.near ? 1 : 0,
        episode: d.episode,
        ep_start: running.start ?? null,
        ep_start_vix: running.startVix ?? null,
        ep_peak: running.peak ?? null,
        ep_peak_date: running.peakDate ?? null,
        ep_sessions: running.sessions ?? null,
        ep_entry_date: running.entryDate ?? null,
        ep_entry: running.entry ?? null,
        ep_since: running.since ?? null,
        last_start: finished.start ?? null,
        last_end: finished.end ?? null,
        last_peak: finished.peak ?? null,
        last_sessions: finished.sessions ?? null,
      },
    ];
  },
});

dash.calc('changes', {
  title: 'Latest regime changes',
  description:
    'The most recent sessions on which the VIX closed in a different zone from the session before, or the S&P 500 crossed its 200-day average.',
  inputs: ['days'],
  fn: (days) => {
    const side = (d) => (d.spx >= d.avg200 ? 'at or above' : 'below');
    const rows = [];
    for (let i = days.length - 1; i > 0 && rows.length < VX.K.log; i--) {
      const d = days[i];
      const before = days[i - 1];
      const row = { date: d.date, vix: d.vix, spx: d.spx };
      if (d.zone !== before.zone) rows.push({ id: d.date + ' zone', ...row, change: 'VIX zone', from: before.zone, to: d.zone });
      if (side(d) !== side(before)) rows.push({ id: d.date + ' trend', ...row, change: 'S&P 500 against its average', from: side(before), to: side(d) });
    }
    return rows.slice(0, VX.K.log);
  },
});

dash.calc('regimes', {
  title: 'What followed each regime',
  description:
    'For each VIX zone, split by whether the S&P 500 stood at or above its 200-day average: how often the index ended higher over the chosen look-ahead and by how much, entering at the next close.',
  inputs: ['days'],
  fn: (days) => {
    const K = VX.K;
    const chosen = dash.params().horizon;
    const ahead = K.horizons[chosen] || K.year;
    const n = days.length;
    const cells = new Map(); /* zone|side -> {days, changes} */
    const cell = (zone, side) => {
      const key = zone + '|' + side;
      if (!cells.has(key)) cells.set(key, { days: 0, changes: [] });
      return cells.get(key);
    };
    for (let t = 0; t < n; t++) {
      const d = days[t];
      const side = d.spx >= d.avg200 ? 'above' : 'below';
      const change = t + 1 + ahead < n ? 100 * (days[t + 1 + ahead].spx / days[t + 1].spx - 1) : null;
      for (const zone of [d.zone, 'All days']) {
        for (const s of [side, 'any']) {
          const c = cell(zone, s);
          c.days++;
          if (change != null) c.changes.push(change);
        }
      }
    }
    return [...K.zones, 'All days'].map((zone, i) => {
      const row = { zone, span: i < K.zones.length ? VX.span(i) : '', share: VX.round((100 * cell(zone, 'any').days) / n, 1) };
      for (const s of ['any', 'above', 'below']) {
        const c = cell(zone, s);
        const st = VX.stats(c.changes);
        row[s + '_days'] = c.days;
        row[s + '_higher'] = st.higher;
        row[s + '_avg'] = st.avg;
        row[s + '_median'] = st.median;
        row[s + '_bad'] = st.bad;
        row[s + '_worst'] = st.worst;
      }
      return row;
    });
  },
});

dash.calc('today', {
  title: 'Today’s regime',
  description:
    'The record of days in today’s VIX zone on today’s side of the 200-day average, beside the record of all days and of the other side of the average.',
  inputs: ['now', 'regimes'],
  fn: (now, regimes) => {
    const d = now[0];
    const row = d && regimes.find((r) => r.zone === d.zone);
    const all = regimes.find((r) => r.zone === 'All days');
    if (!row || !all) return [];
    const other = d.side === 'above' ? 'below' : 'above';
    return [
      {
        zone: d.zone,
        trend: d.trend,
        days: row[d.side + '_days'],
        share: VX.round((100 * row[d.side + '_days']) / all.any_days, 0),
        higher: row[d.side + '_higher'],
        avg: row[d.side + '_avg'],
        bad: row[d.side + '_bad'],
        base_higher: all.any_higher,
        base_avg: all.any_avg,
        base_bad: all.any_bad,
        other_higher: row[other + '_higher'],
        other_avg: row[other + '_avg'],
        other_days: row[other + '_days'],
      },
    ];
  },
});

dash.calc('triggers', {
  title: 'What followed the first close above each level',
  description:
    'One entry per episode: the close after the VIX first closed at or above a level, an episode ending when the VIX is back under 20. Change over the chosen look-ahead, and the lowest close in the following year against the entry.',
  inputs: ['days'],
  fn: (days) => {
    const K = VX.K;
    const chosen = dash.params().horizon;
    const ahead = K.horizons[chosen] || K.year;
    const n = days.length;
    const change = (i) => (i + 1 + ahead < n ? 100 * (days[i + 1 + ahead].spx / days[i + 1].spx - 1) : null);
    /* lowAhead[j]: the lowest close from day j through the following year (a sliding minimum) */
    const lowAhead = new Float64Array(n);
    const queue = [];
    let head = 0;
    for (let j = n - 1; j >= 0; j--) {
      while (queue.length > head && days[queue[queue.length - 1]].spx >= days[j].spx) queue.pop();
      queue.push(j);
      while (queue[head] > j + K.year) head++;
      lowAhead[j] = days[queue[head]].spx;
    }
    const drop = (i) => (i + 1 < n ? 100 * (lowAhead[i + 1] / days[i + 1].spx - 1) : null);
    let runningSince = null; /* start date of the fear episode running at the latest close */
    if (n && days[n - 1].episode === 1) {
      let i = n - 1;
      while (i > 0 && days[i - 1].episode === 1) i--;
      runningSince = days[i].date;
    }
    const summarise = (label, level, starts) => {
      const st = VX.stats(starts.map(change).filter((c) => c != null));
      const drops = starts.map(drop).filter((x) => x != null);
      const last = starts.length ? days[starts[starts.length - 1]].date : null;
      return {
        trigger: label,
        level,
        times: starts.length,
        measured: st.n,
        higher: st.higher,
        avg: st.avg,
        median: st.median,
        typical_drop: VX.round(d3.median(drops), 1),
        deepest_drop: VX.round(d3.min(drops), 1),
        last: level == null ? null : last,
        this_episode: level != null && runningSince && last >= runningSince ? last : null,
      };
    };
    const rows = K.levels.map((level) => {
      const starts = [];
      let on = false;
      for (let i = 0; i < n; i++) {
        if (!on && days[i].vix >= level) {
          on = true;
          starts.push(i);
        } else if (on && days[i].vix < K.exit) on = false;
      }
      return summarise('VIX first closes at or above ' + level, level, starts);
    });
    rows.push(summarise('Any day', null, d3.range(n)));
    return rows;
  },
});

dash.calc('episodes', {
  title: 'Every fear episode',
  description:
    'Each run from a first VIX close at or above 30 until the VIX is back under 20: its peak, its length, and what the S&P 500 did from the close after the signal.',
  inputs: ['days'],
  fn: (days) => {
    const K = VX.K;
    const n = days.length;
    const last = n ? days[n - 1].spx : null;
    const rows = [];
    for (let a = 0; a < n; a++) {
      if (days[a].episode !== 1 || (a > 0 && days[a - 1].episode === 1)) continue;
      let b = a;
      while (b < n && days[b].episode === 1) b++; /* b: the all-clear day, or n while the episode runs */
      let peak = a;
      for (let i = a; i < b; i++) if (days[i].vix > days[peak].vix) peak = i;
      const e = a + 1; /* entry at the next close */
      const at = (i) => (i < n ? VX.round(100 * (days[i].spx / days[e].spx - 1), 1) : null);
      let low = e;
      for (let j = e; j <= Math.min(e + K.year, n - 1); j++) if (days[j].spx < days[low].spx) low = j;
      rows.push({
        start: days[a].date,
        vix_start: days[a].vix,
        peak: days[peak].vix,
        peak_date: days[peak].date,
        end: b < n ? days[b].date : null,
        sessions: (b < n ? b : n - 1) - a,
        side: days[a].spx >= days[a].avg200 ? 'above' : 'below',
        fall_so_far: VX.round(days[a].drawdown, 1),
        entry_date: e < n ? days[e].date : null,
        entry: e < n ? days[e].spx : null,
        drop: e < n ? at(low) : null,
        drop_date: e < n ? days[low].date : null,
        m6: e < n ? at(e + K.horizons['6m']) : null,
        m12: e < n ? at(e + K.horizons['12m']) : null,
        to_clear: e < n && b + 1 < n ? at(b + 1) : null,
        since: e < n ? VX.round(100 * (last / days[e].spx - 1), 1) : null,
      });
    }
    return rows.reverse(); /* newest first */
  },
});

dash.calc('rules', {
  title: 'Timing rules against buy and hold',
  description:
    'Each rule reads the close and trades at the next close, over the whole history. Index changes without dividends, costs or taxes; cash earns nothing, or 3% a year in the second return column.',
  inputs: ['days'],
  fn: (days) => {
    const K = VX.K;
    const n = days.length;
    if (n < 3) return [];
    const years = (Date.parse(days[n - 1].date) - Date.parse(days[0].date)) / 864e5 / 365.25;
    const test = (rule, signal) => {
      /* signal[t]: 1 to hold the index, 0 to hold cash, known at close t and in force from close t + 1 */
      const daily = (1 + K.cash / 100) ** (1 / K.year) - 1;
      let worth = 1;
      let worthCash = 1;
      let high = 1;
      let deepest = 0;
      let held = 0;
      let switches = 0;
      for (let t = 0; t < n; t++) {
        const pos = t < 2 ? signal[0] : signal[t - 2];
        const move = t ? days[t].spx / days[t - 1].spx - 1 : 0;
        worth *= 1 + pos * move;
        worthCash *= 1 + pos * move + (1 - pos) * daily;
        high = Math.max(high, worth);
        deepest = Math.min(deepest, worth / high - 1);
        held += pos;
        if (t && signal[t] !== signal[t - 1]) switches++;
      }
      return {
        rule,
        invested: VX.round((100 * held) / n, 0),
        worth: VX.round(worth, 1),
        yearly: VX.round(100 * (worth ** (1 / years) - 1), 1),
        yearly_cash: VX.round(100 * (worthCash ** (1 / years) - 1), 1),
        deepest: VX.round(100 * deepest, 0),
        switches,
      };
    };
    const inEpisode = days.map((d) => d.episode);
    let state = 1;
    const sellCalm = days.map((d) => {
      if (state === 1 && d.vix < K.calmSell) state = 0;
      else if (state === 0 && d.vix >= K.enter) state = 1;
      return state;
    });
    state = 1;
    const trend = days.map((d, t) => {
      const monthEnd = t + 1 < n && days[t + 1].date.slice(0, 7) !== d.date.slice(0, 7);
      if (monthEnd) state = d.spx >= d.avg200 ? 1 : 0;
      return state;
    });
    return [
      test('Buy and hold', days.map(() => 1)),
      test('Buy fear, sell calm: hold only from a VIX close at or above ' + K.enter + ' until it is back under ' + K.exit, inEpisode),
      test('Step aside in fear: sell at ' + K.enter + ' or above, buy back under ' + K.exit, inEpisode.map((x) => 1 - x)),
      test('Sell complacency: sell under ' + K.calmSell + ', buy back at ' + K.enter + ' or above', sellCalm),
      test('Follow the trend: at each month-end, hold only if the S&P 500 is at or above its ' + K.avgDays + '-day average', trend),
    ];
  },
});

dash.calc('saver', {
  title: 'Saving up for a spike against investing every month',
  description:
    'One unit paid in on the first session of every month. A waiting plan keeps the cash until the VIX closes at or above its level, invests all of it at the next close, and invests monthly until the VIX is back under 20.',
  inputs: ['days'],
  fn: (days) => {
    const K = VX.K;
    const n = days.length;
    if (!n) return [];
    const last = days[n - 1].spx;
    const plan = (level, rate) => {
      const daily = (1 + rate / 100) ** (1 / K.year) - 1;
      let units = 0;
      let cash = 0;
      let on = false;
      let pending = false;
      let paid = 0;
      for (let t = 0; t < n; t++) {
        cash *= 1 + daily;
        if (pending) {
          units += cash / days[t].spx;
          cash = 0;
          pending = false;
        }
        if (t === 0 || days[t].date.slice(0, 7) !== days[t - 1].date.slice(0, 7)) {
          paid++;
          if (level == null || on) units += 1 / days[t].spx;
          else cash += 1;
        }
        if (level != null) {
          if (!on && days[t].vix >= level) {
            on = true;
            pending = true;
          } else if (on && days[t].vix < K.exit) on = false;
        }
      }
      return (units * last + cash) / paid;
    };
    const monthly = plan(null, 0);
    const row = (name, level) => {
      const worth = plan(level, 0);
      const worthCash = plan(level, K.cash);
      return {
        plan: name,
        worth: VX.round(worth, 2),
        vs_monthly: level == null ? null : VX.round(100 * (worth / monthly - 1), 1),
        worth_cash: VX.round(worthCash, 2),
        vs_monthly_cash: level == null ? null : VX.round(100 * (worthCash / monthly - 1), 1),
      };
    };
    return [
      row('Invest every month', null),
      ...[K.enter, K.levels[K.levels.length - 1]].map((level) => row('Wait for a VIX close at or above ' + level, level)),
    ];
  },
});
