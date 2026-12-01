#!/usr/bin/env python3
"""Daily data job for the trading dashboard.

Reads public market data and writes the files in data/ that the page loads:

  data/vix.csv        VIX daily close since 1990                (Cboe)
  data/spx.csv        S&P 500 daily close                       (the file in the repo, extended from Yahoo Finance)
  data/market.json    supporting series and exchange rates      (Cboe, OFR, ECB, Yahoo Finance, own calculation)
  data/universe.json  one row of price statistics per stock, ETF and index (Yahoo Finance)
  data/meta.json      when the job ran and what each source returned

Every source is fetched on its own. When one fails, what the repo already holds for it is
kept and the failure is recorded in data/meta.json, so one broken source never empties the page.

Run it by hand with:  pip install -r scripts/requirements.txt && python scripts/fetch_data.py
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import math
import sys
import time
import traceback
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
import requests

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
CONFIG = ROOT / "config"

HEADERS = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) trading-dashboard data job", "Accept": "*/*"}
CBOE = "https://cdn.cboe.com/api/global/us_indices/daily_prices/{}_History.csv"
VIX_MIRROR = "https://raw.githubusercontent.com/datasets/finance-vix/main/data/vix-daily.csv"
FRED = "https://fred.stlouisfed.org/graph/fredgraph.csv?id={}&cosd={}"  # often times out from GitHub's runners: a fallback only
OFR_FSI = "https://www.financialresearch.gov/financial-stress-index/data/fsi.csv"
ECB_ZIP = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip"
ECB_API = "https://data-api.ecb.europa.eu/service/data/EXR/D.{}.EUR.SP00.A?format=csvdata&startPeriod={}"
SP500_LIST = "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv"

FX_CODES = ["USD", "GBP", "CHF", "DKK", "SEK", "NOK"]
SERIES_START = "1990-01-01"
YEAR = 252  # sessions in a year
PAUSE = 1.0  # seconds between Yahoo batches; longer waits are multiples of it
SUFFIX_CURRENCY = {
    "DE": "EUR", "PA": "EUR", "AS": "EUR", "MI": "EUR", "MC": "EUR", "BR": "EUR", "HE": "EUR",
    "VI": "EUR", "IR": "EUR", "LS": "EUR", "SW": "CHF", "L": "GBp", "CO": "DKK", "ST": "SEK", "OL": "NOK",
}

REPORT: list[dict] = []  # one entry per source, written to data/meta.json


def log(*parts) -> None:
    print(*parts, flush=True)


def report(source: str, label: str, ok: bool, last: str | None = None, note: str = "") -> None:
    REPORT.append({"id": source, "label": label, "ok": bool(ok), "last": last, "note": note})
    log(("ok   " if ok else "FAIL ") + f"{source}: last {last or '-'} {note}")


# ---------- fetching ----------


def fetch(url: str, tries: int = 3, timeout: int = 30) -> bytes:
    error: Exception | None = None
    for attempt in range(tries):
        try:
            response = requests.get(url, headers=HEADERS, timeout=timeout)
            response.raise_for_status()
            if not response.content:
                raise ValueError("empty response")
            return response.content
        except Exception as exc:  # noqa: BLE001 - any failure is retried, then reported
            error = exc
            log(f"  attempt {attempt + 1} failed for {url}: {exc}")
            if attempt + 1 < tries:
                time.sleep(PAUSE * 3 * (attempt + 1))
    raise RuntimeError(f"could not fetch {url}: {error}")


def last_complete_day() -> pd.Timestamp:
    """The latest calendar day whose sessions in Europe and the US are over. Yahoo returns the running
    session as if it were a close, so anything after this day is left out. From 22:00 UTC today counts."""
    now = dt.datetime.now(dt.timezone.utc)
    today = pd.Timestamp(now.date())
    return today if now.hour >= 22 else today - pd.Timedelta(days=1)


# ---------- parsing (pure functions, covered by the tests) ----------


def parse_dates(values: pd.Series) -> pd.DatetimeIndex:
    """ISO dates or US month/day/year, whichever the file uses."""
    text = values.astype(str).str.strip()
    fmt = "%m/%d/%Y" if text.str.contains("/").all() else "%Y-%m-%d"
    return pd.DatetimeIndex(pd.to_datetime(text, format=fmt, errors="coerce"))


def parse_close(text: str | bytes) -> pd.Series:
    """A date column first, then either a CLOSE column or a single value column. Returns closes by date."""
    if isinstance(text, bytes):
        text = text.decode("utf-8-sig", errors="replace")
    frame = pd.read_csv(io.StringIO(text), dtype=str)
    frame.columns = [str(c).strip() for c in frame.columns]
    if frame.shape[1] < 2:
        raise ValueError("expected at least two columns")
    by_name = {c.lower(): c for c in frame.columns}
    value_column = by_name.get("close", frame.columns[1])
    series = pd.Series(pd.to_numeric(frame[value_column], errors="coerce").to_numpy(), index=parse_dates(frame[frame.columns[0]]))
    series = series[series.index.notna()].dropna().astype(float)
    series = series[~series.index.duplicated(keep="last")].sort_index()
    if series.empty:
        raise ValueError("no numeric rows")
    return series


def parse_ecb_wide(text: str | bytes) -> pd.DataFrame:
    """eurofxref-hist.csv: Date, then one column per currency, units of that currency per euro."""
    if isinstance(text, bytes):
        text = text.decode("utf-8-sig", errors="replace")
    frame = pd.read_csv(io.StringIO(text), dtype=str)
    frame.columns = [str(c).strip() for c in frame.columns]
    index = parse_dates(frame[frame.columns[0]])
    keep = [c for c in FX_CODES if c in frame.columns]
    if "USD" not in keep:
        raise ValueError("no USD column")
    out = frame[keep].apply(pd.to_numeric, errors="coerce")
    out.index = index
    return out[out.index.notna()].sort_index()


def parse_ecb_api(text: str | bytes) -> pd.DataFrame:
    """ECB data API, csvdata format: one row per currency and day."""
    if isinstance(text, bytes):
        text = text.decode("utf-8-sig", errors="replace")
    frame = pd.read_csv(io.StringIO(text), dtype=str)
    frame["OBS_VALUE"] = pd.to_numeric(frame["OBS_VALUE"], errors="coerce")
    wide = frame.pivot_table(index="TIME_PERIOD", columns="CURRENCY", values="OBS_VALUE", aggfunc="last")
    wide.index = pd.DatetimeIndex(pd.to_datetime(wide.index, format="%Y-%m-%d", errors="coerce"))
    return wide[wide.index.notna()].sort_index()


def day(stamp) -> str:
    return pd.Timestamp(stamp).strftime("%Y-%m-%d")


def clean(x, digits: int):
    """A JSON-safe rounded number, or None."""
    if x is None:
        return None
    x = float(x)
    return round(x, digits) if math.isfinite(x) else None


def to_pairs(series: pd.Series, digits: int) -> dict:
    series = series.dropna()
    return {"dates": [day(d) for d in series.index], "values": [round(float(v), digits) for v in series.to_numpy()]}


def from_pairs(obj: dict | None) -> pd.Series:
    if not obj or not obj.get("dates"):
        return pd.Series(dtype=float)
    return pd.Series(obj["values"], index=pd.DatetimeIndex(pd.to_datetime(obj["dates"], format="%Y-%m-%d")), dtype=float)


def prefer_new(old: pd.Series, new: pd.Series) -> pd.Series:
    """Both histories joined; where they overlap the new value wins."""
    if old.empty:
        return new.sort_index()
    return new.combine_first(old).sort_index()


def currency_of(symbol: str) -> str:
    if symbol.startswith("^"):
        return "pts"
    return SUFFIX_CURRENCY.get(symbol.rsplit(".", 1)[-1], "USD") if "." in symbol else "USD"


def price_stats(close: pd.Series) -> dict | None:
    """Everything the page needs about one price history. None when the history is too short to say anything."""
    c = close.dropna().astype(float)
    c = c[c > 0]
    n = len(c)
    if n < 60:
        return None
    v = c.to_numpy()
    last = v[-1]

    def change(sessions: int):
        return clean(100 * (last / v[-1 - sessions] - 1), 1) if n > sessions else None

    def average(sessions: int):
        return float(v[-sessions:].mean()) if n >= sessions else None

    year = v[-YEAR:]
    avg50, avg200 = average(50), average(200)
    daily = np.diff(np.log(year))
    peak = np.maximum.accumulate(year)
    # consecutive sessions the close has spent on its current side of the 200-day average
    run = None
    if n >= 200:
        rolling = c.rolling(200).mean().to_numpy()
        above = v >= rolling
        valid = ~np.isnan(rolling)
        run = 0
        for i in range(n - 1, -1, -1):
            if not valid[i] or above[i] != above[-1]:
                break
            run += 1
    weekly = year[::-1][::5][::-1]  # every fifth session, ending on the latest close
    digits = 2 if last >= 1 else 4
    return {
        "date": day(c.index[-1]),
        "last": clean(last, digits),
        "d1": change(1),
        "m1": change(21),
        "m3": change(63),
        "m6": change(126),
        "m12": change(YEAR),
        # twelve months up to one month ago: the usual momentum measure, which leaves out the latest month
        "m12x1": clean(100 * (v[-22] / v[-1 - YEAR] - 1), 1) if n > YEAR else None,
        "avg50": clean(avg50, digits) if avg50 else None,
        "avg200": clean(avg200, digits) if avg200 else None,
        "hi52": clean(year.max(), digits),
        "lo52": clean(year.min(), digits),
        "vol": clean(100 * daily.std(ddof=1) * math.sqrt(YEAR), 1) if len(daily) > 20 else None,
        "mdd": clean(100 * (year / peak - 1).min(), 1),
        "side": None if run is None else ("above" if v[-1] >= rolling[-1] else "below"),
        "run": run,
        "hist": int(min(n, YEAR)),  # sessions behind the one-year figures; fewer than 252 for a young listing
        "spark": [round(float(x), 1) for x in 100 * weekly / weekly[0]],
    }


def breadth_series(closes: dict[str, pd.Series], minimum: int = 200) -> pd.Series:
    """Share of the given stocks closing at or above their own 200-day average, per day."""
    if not closes:
        return pd.Series(dtype=float)
    frame = pd.DataFrame(closes).sort_index()
    average = frame.rolling(200, min_periods=200).mean()
    valid = average.notna() & frame.notna()
    counted = valid.sum(axis=1)
    share = 100 * ((frame >= average) & valid).sum(axis=1) / counted.where(counted > 0)
    return share[counted >= minimum].dropna()


# ---------- files ----------


def read_close_file(path: Path) -> pd.Series:
    if not path.exists():
        return pd.Series(dtype=float)
    return parse_close(path.read_text(encoding="utf-8"))


def write_close_file(path: Path, series: pd.Series, digits: int = 2) -> None:
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(["date", "close"])
        for stamp, value in series.items():
            writer.writerow([day(stamp), f"{value:.{digits}f}"])


def read_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - a missing or broken file simply starts empty
        return {}


def write_json(path: Path, obj: dict) -> None:
    path.write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")


# ---------- Yahoo Finance ----------


def yahoo_closes(symbols: list[str], period: str = "2y", chunk: int = 60) -> dict[str, pd.Series]:
    """Daily closes (split-adjusted, not dividend-adjusted) for many symbols. Missing ones are simply absent."""
    import yfinance as yf  # imported here so the rest of the job runs without it

    cutoff = last_complete_day()

    def pull(batch: list[str]) -> dict[str, pd.Series]:
        frame = yf.download(batch, period=period, interval="1d", auto_adjust=False, actions=False,
                            group_by="ticker", threads=True, progress=False, timeout=30)
        out: dict[str, pd.Series] = {}
        if frame is None or frame.empty:
            return out
        for symbol in batch:
            series = None
            if isinstance(frame.columns, pd.MultiIndex):
                level0 = frame.columns.get_level_values(0)
                level1 = frame.columns.get_level_values(1)
                if symbol in level0 and "Close" in frame[symbol].columns:
                    series = frame[symbol]["Close"]
                elif "Close" in level0 and symbol in level1:
                    series = frame["Close"][symbol]
            elif "Close" in frame.columns and len(batch) == 1:
                series = frame["Close"]
            if series is None:
                continue
            if isinstance(series, pd.DataFrame):
                series = series.iloc[:, 0]
            series = pd.to_numeric(series, errors="coerce").dropna()
            if series.empty:
                continue
            index = pd.DatetimeIndex(series.index)
            if index.tz is not None:
                index = index.tz_localize(None)
            series.index = index.normalize()
            series = series[~series.index.duplicated(keep="last")].sort_index()
            series = series[series.index <= cutoff]
            if len(series):
                out[symbol] = series
        return out

    got: dict[str, pd.Series] = {}

    def ask(batch: list[str], what: str) -> None:
        try:
            got.update(pull(batch))
        except Exception as exc:  # noqa: BLE001
            log(f"  Yahoo {what}: {exc}")

    for start in range(0, len(symbols), chunk):
        batch = symbols[start:start + chunk]
        for attempt in range(3):
            ask([s for s in batch if s not in got], f"batch {start // chunk + 1}, attempt {attempt + 1}")
            # a batch that mostly answered is done: a few missing names get one more try at the end
            if sum(s in got for s in batch) >= 0.8 * len(batch):
                break
            time.sleep(PAUSE * 8 * (attempt + 1))
        log(f"  Yahoo: {len(got)} of {min(start + chunk, len(symbols))} so far")
        time.sleep(PAUSE)
    left = [s for s in symbols if s not in got]
    if left and len(got) >= 0.5 * len(symbols):
        time.sleep(PAUSE * 5)
        for start in range(0, len(left), chunk):
            ask(left[start:start + chunk], "second pass")
        log(f"  Yahoo: {len(got)} of {len(symbols)} after a second pass for {len(left)} names")
    return got


# ---------- the sources ----------


def update_vix() -> pd.Series:
    path = DATA / "vix.csv"
    old = read_close_file(path)
    new, origin = None, ""
    for origin, getter in (
        ("Cboe", lambda: parse_close(fetch(CBOE.format("VIX")))),
        ("the datasets/finance-vix mirror", lambda: parse_close(fetch(VIX_MIRROR))),
        ("Yahoo Finance", lambda: yahoo_closes(["^VIX"], period="1mo")["^VIX"]),
    ):
        try:
            new = getter()
            new = new[(new > 5) & (new < 150)]
            if new.empty or (not old.empty and new.index[-1] < old.index[-1]):
                raise ValueError("older than the file in the repo")
            break
        except Exception as exc:  # noqa: BLE001
            log(f"  VIX from {origin} failed: {exc}")
            new = None
    if new is None:
        report("vix", "VIX close (Cboe)", False, day(old.index[-1]) if len(old) else None, "no source answered; kept the existing file")
        return old
    merged = prefer_new(old, new)
    write_close_file(path, merged)
    report("vix", "VIX close (Cboe)", True, day(merged.index[-1]), f"{len(merged):,} closes, from {origin}")
    return merged


def update_spx(vix: pd.Series) -> pd.Series:
    path = DATA / "spx.csv"
    old = read_close_file(path)
    if old.empty:
        report("spx", "S&P 500 close", False, None, "data/spx.csv is missing")
        return old
    since = day(old.index[-1] - pd.Timedelta(days=40))
    merged = old.copy()
    used, answered = [], 0
    for origin, getter in (
        ("Yahoo Finance", lambda: yahoo_closes(["^GSPC"], period="3mo")["^GSPC"]),
        ("FRED", lambda: parse_close(fetch(FRED.format("SP500", since), tries=1, timeout=20))),
    ):
        if answered and len(vix) and merged.index[-1] >= vix.index[-1]:
            break  # already level with the VIX file: no need to ask a second source
        try:
            series = getter().round(2)
        except Exception as exc:  # noqa: BLE001
            log(f"  S&P 500 from {origin} failed: {exc}")
            continue
        # the days both have must agree, or this is not the same index
        both = series.index.intersection(old.index[-30:])
        if len(both) and (series[both] / old[both] - 1).abs().max() > 0.002:
            log(f"  S&P 500 from {origin} disagrees with the file on shared days; not used")
            continue
        answered += 1
        extra = series[series.index > merged.index[-1]]
        if len(vix):  # the page reads both closes for a day, so never run ahead of the VIX file
            extra = extra[extra.index <= vix.index[-1]]
        previous = merged.iloc[-1]
        for stamp, value in extra.items():
            if not 0.85 < value / previous < 1.15:
                log(f"  S&P 500 {day(stamp)} = {value} from {origin} is not plausible after {previous}; stopped there")
                extra = extra[extra.index < stamp]
                break
            previous = value
        if len(extra):
            merged = pd.concat([merged, extra])
            used.append(origin)
    if not answered:
        report("spx", "S&P 500 close", False, day(old.index[-1]), "no source answered; kept the existing file")
        return old
    if len(merged) > len(old):
        write_close_file(path, merged)
    added = len(merged) - len(old)
    note = f"{added} new {'close' if added == 1 else 'closes'} from {' and '.join(used)}" if added else "already up to date"
    report("spx", "S&P 500 close", True, day(merged.index[-1]), note)
    return merged


def cboe_series(market: dict, key: str, code: str, label: str) -> None:
    old = from_pairs(market["series"].get(key))
    try:
        new = parse_close(fetch(CBOE.format(code)))
        new = new[(new > 5) & (new < 150)]
        merged = prefer_new(old, new)
        market["series"][key] = to_pairs(merged, 2)
        report(key, label, True, day(merged.index[-1]), f"{len(merged):,} closes")
    except Exception as exc:  # noqa: BLE001
        report(key, label, False, day(old.index[-1]) if len(old) else None, f"{exc}; kept what was there")


def update_stress(market: dict) -> None:
    """OFR Financial Stress Index: daily, zero is the average. The first value column of the file is the index."""
    key, label = "stress", "Financial stress index (Office of Financial Research)"
    stored = market["series"].get(key) or {}
    old = from_pairs(stored) if stored.get("source") == "ofr" else pd.Series(dtype=float)
    try:
        new = parse_close(fetch(OFR_FSI))
        new = new[(new > -20) & (new < 60)]
        if len(new) < 250:
            raise ValueError(f"only {len(new)} usable rows")
        merged = prefer_new(old, new)
        market["series"][key] = {**to_pairs(merged, 3), "source": "ofr"}
        report(key, label, True, day(merged.index[-1]), f"{len(merged):,} values")
    except Exception as exc:  # noqa: BLE001
        report(key, label, False, day(old.index[-1]) if len(old) else None, f"{exc}; kept what was there")


# Long daily histories that Yahoo Finance carries: key, symbol, label, decimals, lowest and highest plausible value, kind
YAHOO_SERIES = [
    ("y10", "^TNX", "US 10-year Treasury yield (Cboe TNX, Yahoo Finance)", 3, 0.0, 20.0, "yield"),
    ("y3m", "^IRX", "US 3-month Treasury bill yield (Cboe IRX, Yahoo Finance)", 3, -1.0, 20.0, "bill"),
    ("stoxx", "^STOXX", "STOXX Europe 600 (Yahoo Finance)", 2, 20.0, 1e5, "index"),
    ("ndx", "^NDX", "Nasdaq-100 (Yahoo Finance)", 2, 50.0, 1e6, "index"),
]


def bill_yield(discount: pd.Series) -> pd.Series:
    """A 13-week Treasury bill is quoted as a discount rate on a 360-day year. This turns it into the
    yield an investor earns over a 365-day year, which is what a 10-year yield is compared with."""
    d = discount / 100
    return 100 * 365 * d / (360 - 91 * d)


def update_yahoo_series(market: dict) -> None:
    try:
        closes = yahoo_closes([row[1] for row in YAHOO_SERIES], period="max")
    except Exception as exc:  # noqa: BLE001
        log(f"  Yahoo Finance long histories failed: {exc}")
        closes = {}
    for key, symbol, label, digits, low, high, kind in YAHOO_SERIES:
        old = from_pairs(market["series"].get(key))
        try:
            if symbol not in closes:
                raise ValueError("Yahoo Finance returned nothing")
            new = closes[symbol]
            if kind != "index" and new.iloc[-250:].median() > 20:  # quoted as ten times the rate
                new = new / 10
            if kind == "bill":
                new = bill_yield(new)
            new = new[(new > low) & (new < high) & (new.index >= SERIES_START)]
            if len(new) < 250:
                raise ValueError(f"only {len(new)} usable rows")
            merged = prefer_new(old, new)
            market["series"][key] = to_pairs(merged, digits)
            report(key, label, True, day(merged.index[-1]), f"{len(merged):,} values since {merged.index[0].year}")
        except Exception as exc:  # noqa: BLE001
            report(key, label, False, day(old.index[-1]) if len(old) else None, f"{exc}; kept what was there")


def update_fx(market: dict) -> None:
    label = "Euro exchange rates (ECB)"
    old = from_pairs(market["series"].get("eurusd"))
    rates = None
    try:
        with zipfile.ZipFile(io.BytesIO(fetch(ECB_ZIP))) as archive:
            name = next(n for n in archive.namelist() if n.lower().endswith(".csv"))
            rates = parse_ecb_wide(archive.read(name))
    except Exception as exc:  # noqa: BLE001
        log(f"  ECB history file failed: {exc}")
        try:
            rates = parse_ecb_api(fetch(ECB_API.format("+".join(FX_CODES), "1999-01-01")))
        except Exception as exc2:  # noqa: BLE001
            log(f"  ECB data API failed: {exc2}")
    if rates is None or rates.empty or "USD" not in rates:
        report("fx", label, False, day(old.index[-1]) if len(old) else None, "no ECB source answered; kept what was there")
        return
    usd = prefer_new(old, rates["USD"].dropna())
    market["series"]["eurusd"] = to_pairs(usd, 4)
    latest = {}
    for code in FX_CODES:
        if code in rates and rates[code].notna().any():
            latest[code] = round(float(rates[code].dropna().iloc[-1]), 5)
    market["fx"] = {"date": day(rates["USD"].dropna().index[-1]), "base": "EUR", "rates": latest}
    report("fx", label, True, market["fx"]["date"], f"{len(latest)} currencies")


def read_universe_lists() -> list[dict]:
    """The S&P 500 members plus the hand-kept list in config/universe.csv."""
    try:
        text = fetch(SP500_LIST).decode("utf-8-sig")
        members = list(csv.DictReader(io.StringIO(text)))
        if len(members) < 400 or "Symbol" not in members[0]:
            raise ValueError(f"unexpected list ({len(members)} rows)")
    except Exception as exc:  # noqa: BLE001
        log(f"  S&P 500 member list failed ({exc}); using config/sp500.csv")
        members = list(csv.DictReader((CONFIG / "sp500.csv").open(newline="", encoding="utf-8")))
    rows = []
    for m in members:
        symbol = m["Symbol"].strip().upper().replace(".", "-")  # Yahoo writes BRK.B as BRK-B
        if symbol:
            rows.append({"s": symbol, "n": m.get("Security", symbol).strip(), "g": "US", "sec": m.get("GICS Sector", "").strip(), "x": "US", "sp": 1})
    seen = {r["s"] for r in rows}
    for m in csv.DictReader((CONFIG / "universe.csv").open(newline="", encoding="utf-8")):
        symbol = (m.get("symbol") or "").strip()
        if symbol and not symbol.startswith("#") and symbol not in seen:
            seen.add(symbol)
            rows.append({"s": symbol, "n": m["name"].strip(), "g": m["group"].strip(), "sec": m["sector"].strip(), "x": m["country"].strip(), "sp": 0})
    return rows


def update_universe(market: dict) -> None:
    label = "Stocks, ETFs and indices (Yahoo Finance)"
    path = DATA / "universe.json"
    previous = read_json(path)
    before = {r["s"]: r for r in previous.get("rows", [])}
    try:
        wanted = read_universe_lists()
        closes = yahoo_closes([r["s"] for r in wanted])
        if len(closes) < 0.5 * len(wanted):
            raise RuntimeError(f"only {len(closes)} of {len(wanted)} symbols answered")
    except Exception as exc:  # noqa: BLE001
        report("universe", label, False, previous.get("asof"), f"{exc}; kept what was there")
        return
    newest = max(s.index[-1] for s in closes.values())
    rows, missing = [], []
    for item in wanted:
        stats = price_stats(closes[item["s"]]) if item["s"] in closes else None
        if stats is None:
            missing.append(item["s"])
            if item["s"] in before:  # keep the last known figures; their date shows how old they are
                rows.append({**before[item["s"]], "old": 1})
            continue
        row = {**stats, "s": item["s"], "n": item["n"], "g": item["g"], "sec": item["sec"], "x": item["x"], "cur": currency_of(item["s"])}
        if (newest - pd.Timestamp(stats["date"])).days > 7:
            row["old"] = 1  # no recent close: halted, renamed or delisted
        rows.append(row)
    write_json(path, {"asof": day(newest), "rows": rows})

    members = {r["s"] for r in wanted if r["sp"]}
    share = breadth_series({s: c for s, c in closes.items() if s in members})
    if len(share):
        merged = prefer_new(from_pairs(market["series"].get("breadth")), share)
        market["series"]["breadth"] = to_pairs(merged, 1)
    note = f"{len(rows) - len([r for r in rows if r.get('old')])} of {len(wanted)} names current"
    if missing:
        note += "; no data for " + ", ".join(missing[:25]) + (" …" if len(missing) > 25 else "")
    report("universe", label, True, day(newest), note)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--skip", default="", help="comma-separated sources to leave out: vix, spx, vix3m, stress, yahoo, fx, universe")
    args = parser.parse_args()
    skip = {s.strip() for s in args.skip.split(",") if s.strip()}
    DATA.mkdir(exist_ok=True)

    market = read_json(DATA / "market.json")
    market.setdefault("series", {})
    market.setdefault("fx", None)

    def step(name: str, action) -> None:
        if name in skip:
            return
        log(f"== {name}")
        try:
            action()
        except Exception as exc:  # noqa: BLE001 - one source must never stop the others
            traceback.print_exc()
            report(name, name, False, None, f"unexpected error: {exc}")

    vix = read_close_file(DATA / "vix.csv")

    def do_vix():
        nonlocal vix
        vix = update_vix()

    step("vix", do_vix)
    step("spx", lambda: update_spx(vix))
    step("vix3m", lambda: cboe_series(market, "vix3m", "VIX3M", "3-month VIX close (Cboe)"))

    step("stress", lambda: update_stress(market))
    step("yahoo", lambda: update_yahoo_series(market))
    step("fx", lambda: update_fx(market))
    step("universe", lambda: update_universe(market))

    write_json(DATA / "market.json", market)
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    write_json(DATA / "meta.json", {"updated": stamp, "sources": REPORT})
    failed = [r["id"] for r in REPORT if not r["ok"]]
    log(f"done at {stamp}; " + (f"failed: {', '.join(failed)}" if failed else "every source answered"))
    # the job only counts as failed when nothing at all could be read
    return 1 if REPORT and len(failed) == len(REPORT) else 0


if __name__ == "__main__":
    sys.exit(main())
