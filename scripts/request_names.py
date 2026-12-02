#!/usr/bin/env python3
"""Adds names to the daily price update on request.

A request is a line such as "Price feed: NBIS, IE00BYVQ9F29": tickers as Yahoo Finance writes them
and ISINs, separated by commas. It reaches this script in one of two ways:

  * as the title of an issue the repository's owner opened (the dashboard writes that issue), or
  * as the "add" field when the workflow is started by hand.

Each new name becomes a row in config/universe.csv that holds only the ticker or the ISIN;
scripts/fetch_data.py looks up the rest and fetches the prices.

  python scripts/request_names.py --issues FILE --owner LOGIN   works through the open requests
  python scripts/request_names.py --report DIR                  writes the answer to each request into DIR

FILE is the output of "gh issue list --json number,title,author". The REQUEST_TEXT environment variable
holds what was typed when the workflow was started by hand; EVENT_NUMBER and EVENT_TITLE hold the issue
that started the run.

A request is treated as data only: nothing in it is ever run, and only tokens that look exactly like a
ticker or carry a valid ISIN check digit are accepted. Issues from anyone but the owner are ignored.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config" / "universe.csv"
UNIVERSE = ROOT / "data" / "universe.json"
META = ROOT / "data" / "meta.json"
NOTE = Path(os.environ.get("RUNNER_TEMP") or tempfile.gettempdir()) / "price-feed-requests.json"
COLUMNS = ["symbol", "name", "group", "sector", "country", "isin", "currency"]
PREFIX = "price feed:"
LIMIT = 20  # names per request, and requests per run
TICKER = re.compile(r"\^?[A-Z0-9]{1,10}([.\-][A-Z0-9]{1,4}){0,2}")
ISIN_SHAPE = re.compile(r"[A-Z]{2}[A-Z0-9]{9}[0-9]")


def is_isin(token: str) -> bool:
    """Twelve characters with a valid check digit."""
    if not ISIN_SHAPE.fullmatch(token or ""):
        return False
    digits = "".join(str(int(ch, 36)) for ch in token)
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2 == 1:
            d = d * 2 - 9 if d > 4 else d * 2
        total += d
    return total % 10 == 0


def is_request(title: str) -> bool:
    return (title or "").strip().lower().startswith(PREFIX)


def parse_request(text: str) -> tuple[list[dict], list[str]]:
    """The tickers and ISINs in a request, and the entries that were neither.
    Entries are separated by commas, semicolons or line breaks. An entry of several words is refused
    whole: "Ford Motor" must not turn into the tickers FORD and MOTOR."""
    text = (text or "").strip()
    if is_request(text):
        text = text[len(PREFIX):]
    wanted, refused, seen = [], [], set()
    for raw in re.split(r"[,;\r\n]+", text):
        raw = raw.strip()
        token = raw.upper()
        if not token or token in seen:
            continue
        seen.add(token)
        if is_isin(token):
            wanted.append({"kind": "isin", "id": token})
        elif ISIN_SHAPE.fullmatch(token):
            refused.append(raw[:30])  # shaped like an ISIN, but the check digit is wrong: a typing slip
        elif TICKER.fullmatch(token):
            wanted.append({"kind": "symbol", "id": token})
        else:
            refused.append(raw[:30])
    return wanted[:LIMIT], refused[:LIMIT]


def collect(issues: list | None, owner: str, manual: str = "", event: dict | None = None) -> list[dict]:
    """The requests to work through, oldest first: open issues by the owner titled "Price feed: ...",
    the issue that started this run, and the text typed when the workflow was started by hand."""
    found: dict[int, str] = {}
    for item in issues if isinstance(issues, list) else []:
        if not isinstance(item, dict):
            continue
        number, title = item.get("number"), item.get("title")
        author = (item.get("author") or {}).get("login") if isinstance(item.get("author"), dict) else None
        if isinstance(number, int) and not isinstance(number, bool) and number > 0 and isinstance(title, str) and is_request(title) \
                and owner and isinstance(author, str) and author.lower() == owner.lower():
            found[number] = title
    # the workflow only starts for an issue when the owner opened it, so the one that started this run counts as well
    if event and str(event.get("number") or "").isdigit() and is_request(event.get("title") or ""):
        found.setdefault(int(event["number"]), event["title"])
    requests = [{"number": number, "text": found[number]} for number in sorted(found)][:LIMIT]
    if (manual or "").strip():
        requests.append({"number": None, "text": manual})
    return requests


def read_rows() -> list[dict]:
    with CONFIG.open(newline="", encoding="utf-8") as handle:
        lines = list(csv.reader(handle))
    # a file from before the ISIN and currency columns existed has a shorter first line: read it by position
    header = [h.strip() for h in lines[0]] if lines else []
    columns = header + COLUMNS[len(header):] if header == COLUMNS[:len(header)] else header
    rows = [{column: (dict(zip(columns, line)).get(column) or "").strip() for column in COLUMNS} for line in lines[1:]]
    return [row for row in rows if any(row.values())]


def write_rows(rows: list[dict]) -> None:
    with CONFIG.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(COLUMNS)
        for row in rows:
            writer.writerow([row.get(column, "") for column in COLUMNS])


def read_json(path: Path) -> dict:
    try:
        obj = json.loads(path.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else {}
    except Exception:  # noqa: BLE001 - before the first data run there is nothing to read
        return {}


def add_names(requests: list[dict]) -> list[dict]:
    """Appends what is new to config/universe.csv and notes what was asked, for the answers later."""
    rows = read_rows()
    symbols = {row["symbol"].upper() for row in rows if row["symbol"]}
    isins = {row["isin"].upper() for row in rows if row["isin"]}
    priced_rows = [r for r in read_json(UNIVERSE).get("rows", []) if isinstance(r, dict)]
    symbols |= {str(r.get("s", "")).upper() for r in priced_rows}
    isins |= {str(r.get("isin", "")).upper() for r in priced_rows if r.get("isin")}
    results, changed = [], False
    for request in requests:
        wanted, refused = parse_request(request["text"])
        added, known = [], []
        for item in wanted:
            there = item["id"] in (isins if item["kind"] == "isin" else symbols)
            if there:
                known.append(item["id"])
                continue
            rows.append({**{column: "" for column in COLUMNS}, item["kind"]: item["id"]})
            (isins if item["kind"] == "isin" else symbols).add(item["id"])
            added.append(item["id"])
            changed = True
        results.append({"number": request["number"], "asked": [item["id"] for item in wanted], "added": added, "known": known, "refused": refused})
    if changed:
        write_rows(rows)
    NOTE.write_text(json.dumps({"requests": results}), encoding="utf-8")
    return results


def answer(result: dict, rows: list[dict], universe: dict, lookups: dict) -> str:
    """What became of one request, as a short text."""
    not_found = lookups.get("not_found") if isinstance(lookups.get("not_found"), dict) else {}
    waiting = lookups.get("waiting") if isinstance(lookups.get("waiting"), list) else []
    by_isin = {str(r.get("isin")).upper(): r for r in universe.values() if r.get("isin")}
    lines, arrived = [], False
    for name in result["asked"]:
        row = next((r for r in rows if name in (r["symbol"].upper(), r["isin"].upper())), None)
        priced = universe.get(name) or by_isin.get(name) or (universe.get(row["symbol"]) if row and row["symbol"] else None)
        if priced and not priced.get("old"):
            arrived = True
            lines.append(f"- **{name}**: {priced.get('n', '')} ({priced['s']}), last close {priced.get('last')} {priced.get('cur', '')} on {priced.get('date')}. It is in the daily update now.")
        elif priced:
            lines.append(f"- **{name}**: {priced.get('n', '')} ({priced['s']}) is listed, but its last close is from {priced.get('date')}: Yahoo Finance has no recent price for it.")
        elif name in waiting or (row and not row["symbol"]):
            lines.append(f"- **{name}**: Yahoo Finance could not be asked this time. The name stays on the list and is tried again with the next update.")
        elif row and row["symbol"]:
            lines.append(f"- **{name}**: found as {row['symbol']}, but Yahoo Finance returned no prices for it this time. It is tried again with every update.")
        else:
            near = [str(s) for s in (not_found.get(name) or []) if isinstance(s, str)][:5]
            hint = " Listings with a similar ticker: " + ", ".join(f"`{s}`" for s in near) + "." if near else ""
            lines.append(f"- **{name}**: not found on Yahoo Finance, so it was left out.{hint} Check the spelling, or ask with the ISIN.")
    for token in result.get("refused", []):
        shown = token.replace("`", "'")
        lines.append(f"- `{shown}` is neither a ticker nor a valid ISIN and was left out.")
    if not lines:
        lines.append("No ticker or ISIN was found in the request. Write them after `Price feed:`, separated by commas, for example `Price feed: NBIS, IE00BYVQ9F29`.")
    return "\n".join(lines) + ("\n\nReload the dashboard in a few minutes to see the prices." if arrived else "")


def report(folder: Path | None = None) -> str:
    """Answers every request of this run. With a folder, each issue's answer is also written to <number>.md there."""
    note = read_json(NOTE).get("requests")
    if not isinstance(note, list):
        return "No request was on file."
    rows = read_rows()
    universe = {r["s"]: r for r in read_json(UNIVERSE).get("rows", []) if isinstance(r, dict) and r.get("s")}
    lookups = read_json(META).get("lookups")
    lookups = lookups if isinstance(lookups, dict) else {}
    parts = []
    for result in note:
        text = answer(result, rows, universe, lookups)
        number = result.get("number")
        if isinstance(number, int) and folder is not None:
            folder.mkdir(parents=True, exist_ok=True)
            (folder / f"{number}.md").write_text(text + "\n", encoding="utf-8")
        parts.append((f"Request #{number}" if isinstance(number, int) else "Names typed when the update was started by hand") + "\n\n" + text)
    return "\n\n".join(parts) if parts else "No request was open."


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--issues", help='a file with the output of "gh issue list --json number,title,author"')
    parser.add_argument("--owner", default="", help="the login of the repository's owner; issues from anyone else are ignored")
    parser.add_argument("--report", metavar="DIR", help="write the answer to each request into this folder and print them")
    args = parser.parse_args()
    if args.report:
        print(report(Path(args.report)))
        return 0
    issues = None
    if args.issues:
        try:
            issues = json.loads(Path(args.issues).read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001 - without the list, only the issue that started the run is worked on
            print(f"the list of open requests could not be read: {exc}")
    event = {"number": os.environ.get("EVENT_NUMBER", ""), "title": os.environ.get("EVENT_TITLE", "")}
    results = add_names(collect(issues, args.owner, os.environ.get("REQUEST_TEXT", ""), event))
    if not results:
        print("no request is open")
    for result in results:
        where = f"#{result['number']}" if result["number"] else "typed by hand"
        print(f"{where}: asked for {result['asked']}; added {result['added']}; already there {result['known']}; refused {result['refused']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
