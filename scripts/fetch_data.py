#!/usr/bin/env python3
"""Daily data job for the trading dashboard.

Reads public market data and writes the files in data/ that the page loads:

  data/vix.csv        VIX daily close since 1990                (Cboe)
  data/spx.csv        S&P 500 daily close                       (the file in the repo, extended from Yahoo Finance)
  data/market.json    supporting series and exchange rates      (Cboe, OFR, ECB, Yahoo Finance, own calculation)
  data/universe.json  one row of price statistics per stock, ETF and index (Yahoo Finance)
  data/directory.json names and tickers of all US-listed shares, for finding a ticker (Nasdaq Trader lists)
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
import re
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
NASDAQ_LISTED = "https://raw.githubusercontent.com/datasets/nasdaq-listings/main/data/nasdaq-listed-symbols.csv"
OTHER_LISTED = "https://raw.githubusercontent.com/datasets/nyse-other-listings/main/data/other-listed.csv"
YAHOO_SEARCH = "https://query2.finance.yahoo.com/v1/finance/search"

FX_CODES = ["USD", "GBP", "CHF", "DKK", "SEK", "NOK"]  # the currencies asked for when only the ECB data API answers
CONFIG_COLUMNS = ["symbol", "name", "group", "sector", "country", "isin", "currency"]
SERIES_START = "1990-01-01"
YEAR = 252  # sessions in a year
PAUSE = 1.0  # seconds between Yahoo batches; longer waits are multiples of it
SUFFIX_CURRENCY = {
    "DE": "EUR", "PA": "EUR", "AS": "EUR", "MI": "EUR", "MC": "EUR", "BR": "EUR", "HE": "EUR",
    "VI": "EUR", "IR": "EUR", "LS": "EUR", "SW": "CHF", "L": "GBp", "CO": "DKK", "ST": "SEK", "OL": "NOK",
    # German regional exchanges, where foreign shares also trade in euro
    "F": "EUR", "SG": "EUR", "MU": "EUR", "DU": "EUR", "BE": "EUR", "HM": "EUR", "HA": "EUR",
    "TO": "CAD", "V": "CAD", "HK": "HKD", "T": "JPY", "AX": "AUD", "SI": "SGD", "KS": "KRW", "WA": "PLN", "PR": "CZK",
}
# the exchange a company's own country trades it on, by the first two letters of the ISIN
HOME_SUFFIX = {
    "DE": ".DE", "FR": ".PA", "NL": ".AS", "IT": ".MI", "ES": ".MC", "BE": ".BR", "AT": ".VI", "FI": ".HE",
    "PT": ".LS", "IE": ".IR", "CH": ".SW", "GB": ".L", "DK": ".CO", "SE": ".ST", "NO": ".OL",
}
EURO_SUFFIXES = [".DE", ".AS", ".PA", ".MI", ".MC", ".BR", ".VI", ".HE", ".LS", ".IR", ".F", ".SG", ".MU", ".DU", ".BE", ".HM", ".HA"]
# Yahoo's sector names, in the wording the S&P 500 list uses
SECTOR_WORDS = {
    "Technology": "Information Technology", "Financial Services": "Financials", "Consumer Cyclical": "Consumer Discretionary",
    "Consumer Defensive": "Consumer Staples", "Healthcare": "Health Care", "Basic Materials": "Materials",
}

REPORT: list[dict] = []  # one entry per source, written to data/meta.json
LOOKUPS: dict = {"not_found": {}, "waiting": []}  # what became of names that were asked for by ticker or ISIN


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
    keep = [c for c in frame.columns[1:] if re.fullmatch(r"[A-Z]{3}", c)]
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


def suffix_of(symbol: str) -> str:
    """The exchange ending of a Yahoo symbol: ".DE" for SAP.DE, nothing for a US listing."""
    return "." + symbol.rsplit(".", 1)[1] if "." in symbol else ""


def is_isin(token: str) -> bool:
    """Twelve characters with a valid check digit."""
    if not re.fullmatch(r"[A-Z]{2}[A-Z0-9]{9}[0-9]", token or ""):
        return False
    digits = "".join(str(int(ch, 36)) for ch in token)
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2 == 1:
            d = d * 2 - 9 if d > 4 else d * 2
        total += d
    return total % 10 == 0


def choose_listing(quotes: list[dict], isin: str = "") -> dict | None:
    """Which of the listings Yahoo returns for one security to take prices from.
    A fund: the Xetra listing, then another euro listing. A company from a European country: its home
    exchange, then a US listing (companies such as Nebius are Dutch on paper and trade on Nasdaq), then a
    euro listing. Anything else: the US listing, then a euro listing."""
    usable = [q for q in quotes if q.get("symbol") and not q["symbol"].startswith("^") and q.get("type", "") in ("EQUITY", "ETF", "MUTUALFUND", "")]
    if not usable:
        return None
    fund = any(q.get("type") in ("ETF", "MUTUALFUND") for q in usable)
    home = HOME_SUFFIX.get(isin[:2])
    if fund:
        order = EURO_SUFFIXES + [".SW", ".L", ""]
    elif home:
        order = [home, ""] + EURO_SUFFIXES
    else:
        order = [""] + EURO_SUFFIXES
    for suffix in order:
        for q in usable:
            if suffix_of(q["symbol"]) == suffix:
                return q
    return usable[0]


def describe_listing(symbol: str, quote: dict | None) -> dict:
    """Group, country and sector for a name that was added by ticker or ISIN."""
    suffix = suffix_of(symbol)
    kind = (quote or {}).get("type", "")
    countries = {v: k for k, v in HOME_SUFFIX.items()}
    if kind in ("ETF", "MUTUALFUND"):
        group, country = "ETF", "XETRA" if suffix == ".DE" else suffix.strip(".") or "US"
    elif suffix == "":
        group, country = "US", "US"
    else:
        group, country = "EU", countries.get(suffix, "DE" if suffix in EURO_SUFFIXES else suffix.strip("."))
    sector = (quote or {}).get("sector", "")
    return {"group": group, "country": country, "sector": SECTOR_WORDS.get(sector, sector)}


def fund_name(text: str) -> str:
    """Yahoo Finance puts the umbrella company in front of a fund: "iShares VII PLC - iShares NASDAQ 100 ETF EUR Hdg Acc".
    Where both halves begin with the same word, the second half is the fund's own name."""
    text = re.sub(r"\s+", " ", text or "").strip()
    head, dash, tail = text.partition(" - ")
    if dash and head.split() and tail.split() and head.split()[0].lower() == tail.split()[0].lower():
        return tail.strip()
    return text


def company_name(text: str) -> tuple[str, str]:
    """"Agilent Technologies, Inc. Common Stock" -> ("Agilent Technologies, Inc.", ""); the share class, if the
    security has one, comes back as the second part."""
    text = re.sub(r"\s+", " ", text or "").strip()
    share_class = re.search(r"\bClass ([A-Z])\b", text)
    cut = re.split(
        r"\s+-\s+|\s+(?:Class [A-Z]\b|Common S|Ordinary S|American Deposit|Deposit[ao]ry|ADS\b|ADR\b|Shares of|Capital Stock|"
        r"Subordinate Voting|Limited Voting|Units? Representing|Common Units|Registered Shares|New Common|Series [A-Z] Common|Trading under)",
        text, maxsplit=1, flags=re.I)[0].strip(" ,")
    cut = re.sub(r"\s+(Registered|Sponsored|Unsponsored|New York Registry|NY Registry)$", "", cut, flags=re.I)
    half = len(cut) // 2
    if len(cut) > 20 and cut[:half].strip().lower() == cut[half:].strip().lower():  # the source repeats some names
        cut = cut[:half].strip()
    return cut or text, share_class.group(1) if share_class else ""


NOT_A_SHARE = re.compile(r"\b(warrants?|rights?|units?|preferred|preference|notes?|etns?|debentures?|bonds?|subordinated|contingent value|income shares)\b|%| due [A-Z][a-z]+ \d", re.I)


def build_directory(nasdaq_text: str, other_text: str) -> list[list[str]]:
    """Ticker and company name for every ordinary share and depositary share listed in the US, from the two
    Nasdaq Trader symbol files. ETFs, test issues, warrants, units, rights, preferred shares and notes are left out."""
    found: dict[str, tuple[str, str]] = {}

    def add(symbol: str, security: str, etf: str, test: str) -> None:
        symbol = (symbol or "").strip().upper()
        security = security or ""
        if not symbol or etf == "Y" or test == "Y" or not re.fullmatch(r"[A-Z]{1,5}(\.[A-Z])?", symbol):
            return
        if NOT_A_SHARE.search(security) and not re.search(r"subordinate voting", security, re.I):
            return
        name, share_class = company_name(security)
        if name:
            found.setdefault(symbol.replace(".", "-"), (name, share_class))  # Yahoo writes BRK.B as BRK-B

    for m in csv.DictReader(io.StringIO(nasdaq_text)):
        add(m.get("Symbol"), m.get("Security Name") or m.get("Company Name"), m.get("ETF"), m.get("Test Issue"))
    for m in csv.DictReader(io.StringIO(other_text)):
        add(m.get("ACT Symbol"), m.get("Security Name") or m.get("Company Name"), m.get("ETF"), m.get("Test Issue"))
    # the share class only matters where one company has several tickers
    shared: dict[str, int] = {}
    for name, _ in found.values():
        shared[name] = shared.get(name, 0) + 1
    return [[symbol, name + (f" (Class {share_class})" if share_class and shared[name] > 1 else "")] for symbol, (name, share_class) in sorted(found.items())]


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
    newest = rates["USD"].dropna().index[-1]
    for code in rates.columns:
        known = rates[code].dropna()
        # a currency the ECB stopped quoting (the rouble, for one) keeps old rows in the file: leave it out
        if len(known) and (newest - known.index[-1]).days <= 10:
            latest[code] = round(float(known.iloc[-1]), 5)
    market["fx"] = {"date": day(newest), "base": "EUR", "rates": latest}
    report("fx", label, True, market["fx"]["date"], f"{len(latest)} currencies")


def read_config_rows() -> list[dict]:
    """config/universe.csv: every name beyond the S&P 500. A row needs a symbol or an ISIN; the rest can be empty
    and is filled in by resolve_config_rows()."""
    rows = []
    with (CONFIG / "universe.csv").open(newline="", encoding="utf-8") as handle:
        lines = list(csv.reader(handle))
    # a file written before the ISIN and currency columns existed has a shorter first line: read it by position
    header = [h.strip() for h in lines[0]] if lines else []
    columns = header + CONFIG_COLUMNS[len(header):] if header == CONFIG_COLUMNS[:len(header)] else header
    for line in lines[1:]:
        m = dict(zip(columns, line))
        row = {column: (m.get(column) or "").strip() for column in CONFIG_COLUMNS}
        if (row["symbol"] or row["isin"]) and not row["symbol"].startswith("#"):
            rows.append(row)
    return rows


def write_config_rows(rows: list[dict]) -> None:
    with (CONFIG / "universe.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(CONFIG_COLUMNS)
        for row in rows:
            writer.writerow([row.get(column, "") for column in CONFIG_COLUMNS])


def yahoo_search(query: str) -> list[dict] | None:
    """The listings Yahoo Finance knows for a ticker, a name or an ISIN, most relevant first.
    An empty list means Yahoo knows none; None means the question could not be asked."""
    quotes = None
    try:
        import yfinance as yf

        try:
            quotes = yf.Search(query, max_results=15, news_count=0).quotes
        except TypeError:  # an older yfinance without those options
            quotes = yf.Search(query).quotes
    except Exception as exc:  # noqa: BLE001
        log(f"  Yahoo search for {query} through yfinance failed: {exc}")
    if quotes is None:
        try:
            answer = requests.get(YAHOO_SEARCH, params={"q": query, "quotesCount": 15, "newsCount": 0}, headers=HEADERS, timeout=20)
            answer.raise_for_status()
            quotes = answer.json().get("quotes", [])
        except Exception as exc:  # noqa: BLE001
            log(f"  Yahoo search for {query} failed: {exc}")
            return None
    return [
        {"symbol": str(q.get("symbol") or ""), "name": str(q.get("longname") or q.get("shortname") or ""), "type": str(q.get("quoteType") or "").upper(),
         "exchange": str(q.get("exchange") or ""), "sector": str(q.get("sectorDisp") or q.get("sector") or "")}
        for q in (quotes or []) if q.get("symbol")
    ]


def yahoo_currency(symbol: str) -> str:
    """The currency Yahoo quotes a symbol in, or nothing when it cannot be told."""
    try:
        import yfinance as yf

        return str(yf.Ticker(symbol).fast_info["currency"] or "")
    except Exception:  # noqa: BLE001
        return ""


def is_sparse(row: dict) -> bool:
    """A row that was added with only a ticker or only an ISIN and still waits for its details."""
    return not (row["symbol"] and row["name"] and row["group"])


def resolve_config_rows(rows: list[dict], search=None, currency=None) -> tuple[list[dict], dict]:
    """Fills in rows that were added with only a ticker or only an ISIN. Returns the rows to keep and what happened:
      not_found    what Yahoo does not know, with listings whose ticker comes close: these rows are dropped
      unconfirmed  tickers the search did not return: they stay only if prices come back for them
      waiting      what could not be looked up because the search did not answer: tried again next time"""
    search = search or yahoo_search
    currency = currency or yahoo_currency
    by_symbol = {row["symbol"]: row for row in rows if row["symbol"] and not is_sparse(row)}
    outcome = {"not_found": {}, "unconfirmed": [], "waiting": []}
    keep = []
    for row in rows:
        if not is_sparse(row):
            keep.append(row)
            continue
        if row["symbol"] in by_symbol:
            continue  # the ticker is on the list already
        asked = row["symbol"] or row["isin"]
        quotes = search(asked)
        if quotes is None:
            outcome["waiting"].append(asked)
            keep.append(row)
            continue
        if row["symbol"]:
            quote = next((q for q in quotes if q["symbol"].upper() == row["symbol"].upper()), None)
            by_symbol[row["symbol"]] = row
            if quote is None and not row["name"]:
                # perhaps a ticker typed without its exchange ending: say which listings come close
                near = [q["symbol"] for q in quotes if q["symbol"].upper().split(".")[0] == row["symbol"].upper().split(".")[0]]
                outcome["unconfirmed"].append(row["symbol"])
                outcome["not_found"][row["symbol"]] = near[:5]  # struck from this list again if prices come back
                keep.append(row)
                continue
        else:
            quote = choose_listing(quotes, row["isin"])
            if quote is None:
                outcome["not_found"][row["isin"]] = []
                continue
            listed = by_symbol.get(quote["symbol"])
            if listed is not None:
                # the same security is on the list already under its ticker: note the ISIN there
                listed["isin"] = listed["isin"] or row["isin"]
                continue
            row["symbol"] = quote["symbol"]
            by_symbol[row["symbol"]] = row
        described = describe_listing(row["symbol"], quote)
        row["name"] = row["name"] or fund_name((quote or {}).get("name", ""))
        row["group"] = row["group"] or (described["group"] if (quote or row["name"]) else "")
        row["sector"] = row["sector"] or described["sector"]
        row["country"] = row["country"] or described["country"]
        if quote and not row["currency"]:
            quoted = currency(row["symbol"])
            if quoted and quoted != currency_of(row["symbol"]):
                row["currency"] = quoted  # only written down where the exchange ending would give the wrong one
        keep.append(row)
    return keep, outcome


def settle_unconfirmed(rows: list[dict], outcome: dict, priced: set[str]) -> list[dict]:
    """Once the prices are in: a ticker the search did not know stays if Yahoo has prices for it, and goes otherwise."""
    keep = []
    for row in rows:
        if row["symbol"] in outcome["unconfirmed"]:
            if row["symbol"] not in priced:
                continue
            outcome["not_found"].pop(row["symbol"], None)
            described = describe_listing(row["symbol"], None)
            row["name"] = row["name"] or row["symbol"]
            row["group"] = row["group"] or described["group"]
            row["country"] = row["country"] or described["country"]
        keep.append(row)
    return keep


def read_universe_lists(config_rows: list[dict]) -> list[dict]:
    """The S&P 500 members plus the names in config/universe.csv."""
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
            rows.append({"s": symbol, "n": m.get("Security", symbol).strip(), "g": "US", "sec": m.get("GICS Sector", "").strip(), "x": "US", "sp": 1, "isin": "", "cur": ""})
    seen = {r["s"]: r for r in rows}
    for m in config_rows:
        symbol = m["symbol"]
        if not symbol:
            continue  # an ISIN that could not be matched to a listing yet
        if symbol in seen:
            seen[symbol]["isin"] = seen[symbol]["isin"] or m["isin"]
            continue
        row = {"s": symbol, "n": m["name"] or symbol, "g": m["group"] or ("US" if suffix_of(symbol) == "" else "EU"), "sec": m["sector"], "x": m["country"], "sp": 0, "isin": m["isin"], "cur": m["currency"]}
        seen[symbol] = row
        rows.append(row)
    return rows


def update_universe(market: dict) -> None:
    label = "Stocks, ETFs and indices (Yahoo Finance)"
    path = DATA / "universe.json"
    previous = read_json(path)
    before = {r["s"]: r for r in previous.get("rows", [])}
    outcome = {"not_found": {}, "unconfirmed": [], "waiting": []}
    try:
        config_rows = read_config_rows()
        as_read = json.dumps(config_rows)
        if any(is_sparse(row) for row in config_rows):
            # names added with only a ticker or an ISIN: look them up once and write the result back
            config_rows, outcome = resolve_config_rows(config_rows)
        wanted = read_universe_lists(config_rows)
        closes = yahoo_closes([r["s"] for r in wanted])
        if len(closes) < 0.5 * len(wanted):
            raise RuntimeError(f"only {len(closes)} of {len(wanted)} symbols answered")
        config_rows = settle_unconfirmed(config_rows, outcome, set(closes))
        wanted = [r for r in wanted if r["s"] not in outcome["not_found"]]
        if json.dumps(config_rows) != as_read:
            write_config_rows(config_rows)
    except Exception as exc:  # noqa: BLE001
        report("universe", label, False, previous.get("asof"), f"{exc}; kept what was there")
        return
    LOOKUPS.update(not_found=outcome["not_found"], waiting=outcome["waiting"])
    newest = max(s.index[-1] for s in closes.values())
    rows, missing = [], []
    for item in wanted:
        stats = price_stats(closes[item["s"]]) if item["s"] in closes else None
        if stats is None:
            missing.append(item["s"])
            if item["s"] in before:  # keep the last known figures; their date shows how old they are
                rows.append({**before[item["s"]], "old": 1})
            continue
        row = {**stats, "s": item["s"], "n": item["n"], "g": item["g"], "sec": item["sec"], "x": item["x"], "cur": item["cur"] or currency_of(item["s"])}
        if item["sp"]:
            row["sp"] = 1  # a member of the S&P 500: counted in the breadth chart and the sector table
        if item["isin"]:
            row["isin"] = item["isin"]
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
    if outcome["not_found"]:
        note += "; not found on Yahoo Finance and left out: " + ", ".join(list(outcome["not_found"])[:25])
    if outcome["waiting"]:
        note += "; could not be looked up this time: " + ", ".join(outcome["waiting"][:25])
    report("universe", label, True, day(newest), note)


def update_directory() -> None:
    """Names and tickers of all US-listed shares, so that the page can find a ticker from a company name."""
    label = "Directory of US-listed shares (Nasdaq Trader lists)"
    path = DATA / "directory.json"
    previous = read_json(path)
    try:
        rows = build_directory(fetch(NASDAQ_LISTED).decode("utf-8-sig"), fetch(OTHER_LISTED).decode("utf-8-sig"))
        if len(rows) < 3000:
            raise ValueError(f"only {len(rows)} names")
        if rows != previous.get("rows"):
            write_json(path, {"asof": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d"), "rows": rows})
        report("directory", label, True, None, f"{len(rows):,} names")
    except Exception as exc:  # noqa: BLE001
        report("directory", label, False, previous.get("asof"), f"{exc}; kept what was there")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--skip", default="", help="comma-separated sources to leave out: vix, spx, vix3m, stress, yahoo, fx, universe, directory")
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
    step("directory", update_directory)

    write_json(DATA / "market.json", market)
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    meta = {"updated": stamp, "sources": REPORT}
    if LOOKUPS["not_found"] or LOOKUPS["waiting"]:
        meta["lookups"] = LOOKUPS  # what became of names that were asked for; scripts/request_names.py reads it for its answers
    write_json(DATA / "meta.json", meta)
    failed = [r["id"] for r in REPORT if not r["ok"]]
    log(f"done at {stamp}; " + (f"failed: {', '.join(failed)}" if failed else "every source answered"))
    # the job only counts as failed when nothing at all could be read
    return 1 if REPORT and len(failed) == len(REPORT) else 0


if __name__ == "__main__":
    sys.exit(main())
