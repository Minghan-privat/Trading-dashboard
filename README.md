# Trading dashboard

A personal dashboard for a mid- to long-term investor who buys US and European stocks and ETFs in euro.
It is a static page (no server, no account) published with GitHub Pages and refreshed once a day by a
GitHub Actions job.

**Open it:** https://minghan-privat.github.io/Trading-dashboard/

## What is on it

| Tab | What it shows |
| --- | --- |
| Overview | The VIX and S&P 500 at the last close, what followed days like this since 1990, six market gauges, your positions checked against your own sell rules, and index trends. |
| Market | VIX and S&P 500 charts, plus: distance from the record close, VIX against the 3-month VIX, share of S&P 500 stocks above their 200-day average, the OFR financial stress index, the US 10-year yield, the yield curve, US dollars per euro, the S&P 500 in euro against dollars, US against Europe, Nasdaq-100 against the S&P 500, and a sector table. Under every graph: today's reading, what the S&P 500 did after readings like it, and how investors commonly use it. |
| My positions | A form for your purchases (name, ticker or ISIN; number of shares to five decimal places; price per share in euro), what they are worth now, gain or loss, and which of your sell rules each one hits. A name the price feed does not hold yet can be asked for from here. Positions can be saved to a file and loaded in another browser. |
| Ideas | A screen over about 740 stocks and ETFs with eight selectable rules, a watchlist, and a list of names to hide. |
| VIX history | The evidence behind the VIX readings: what followed each regime, every fear episode since 1990, and simple timing rules against buy and hold. |

Nothing on the page is investment advice. Sell rules and screens are mechanical checks on prices.

## Where your own entries live

Positions, sell rules, the watchlist and hidden names are stored in your browser (`localStorage`) on
the device you use. They are never written to this repository and nobody else who opens the page can
see them. Use **My positions → Save positions to a file** to keep a copy, and **Load positions from a
file** to bring them into another browser or onto another device.

## How the data gets here

`.github/workflows/update-data.yml` runs `scripts/fetch_data.py` at 05:30 UTC from Tuesday to Saturday
(after each US close), on demand from the Actions tab, whenever the script or the lists in `config/`
change, and when a name is asked for (next section). It writes the files in `data/` and commits them.

`main` is the branch to edit. GitHub Pages serves the `gh-pages` branch, which the two workflows keep
identical to `main` (`publish.yml` after every push, `update-data.yml` after every data update), so
there is never a reason to change `gh-pages` by hand.

| File | Content | Source |
| --- | --- | --- |
| `data/vix.csv` | VIX daily close since 1990 | Cboe |
| `data/spx.csv` | S&P 500 daily close since 1989 | history from FRED (Federal Reserve Bank of St. Louis); new closes from Yahoo Finance |
| `data/market.json` | 3-month VIX, financial stress index, 10-year and 3-month Treasury yields, Nasdaq-100 and STOXX Europe 600 histories, euro exchange rates, market breadth | Cboe, Office of Financial Research, Yahoo Finance, European Central Bank, own calculation |
| `data/universe.json` | One row of price statistics per stock, ETF and index: the price feed | Yahoo Finance |
| `data/directory.json` | Ticker and name of every share listed in the US, so that the position form finds a ticker from a company name | Nasdaq Trader symbol lists by way of datasets/nasdaq-listings and datasets/nyse-other-listings |
| `data/meta.json` | When the job ran and what every source returned | the job itself |

Each source is fetched on its own. If one does not answer, the previous content is kept and the page
says so under "Where the data comes from".

## Adding a stock or ETF to the price feed

The feed starts with the S&P 500 members, about 200 large European companies and a list of ETFs that
trade on Xetra. Anything else is added on request, in one of three ways:

1. **From the page.** Enter the position under *My positions* by name, ticker or ISIN. If the feed does
   not hold it, a note above your positions offers **Ask for it on GitHub**. The button opens an issue
   in this repository that is already filled in, titled like `Price feed: NBIS, IE00BYVQ9F29`. Press the
   green button. The update starts, adds the names, fetches their prices, answers on the issue and closes
   it, usually within five minutes. Then reload the page.
2. **From the Actions tab.** Run *Update market data* by hand and type the tickers or ISINs, separated
   by commas, into its field.
3. **By editing `config/universe.csv`.** Add a row with only a ticker in the first column, or only an
   ISIN in the sixth. The next run fills in the rest and writes it back to the file.

A ticker is written the way Yahoo Finance writes it (`NBIS`, `NQSE.DE`, `NOVO-B.CO`). An ISIN is the
safer choice for European shares and for ETFs, where many funds carry almost the same name. For an ISIN
the update takes the listing Yahoo Finance returns: a fund's Xetra listing, a company's home exchange or,
failing that, its US listing. The answer on the issue names the listing that was taken. What Yahoo
Finance does not know is left out again and the answer says so.

Only issues opened by the owner of the repository are read, and only when their title starts with
`Price feed:`. The title is handled as plain text: entries that are not shaped like a ticker or do not
carry a valid ISIN check digit are refused. A request names tickers in public, like everything else in
this repository. How many shares you hold is never part of it.

## Changing what else is covered

- `config/universe.csv` lists every name beyond the S&P 500: European stocks, ETFs, indices and what
  was added on request. Its columns are `symbol, name, group, sector, country, isin, currency`; the last
  one is only filled where a listing trades in another currency than its exchange ending suggests.
  Delete a row to stop fetching a name.
- The S&P 500 members come from the
  [datasets/s-and-p-500-companies](https://github.com/datasets/s-and-p-500-companies) project;
  `config/sp500.csv` is a copy used when that list cannot be reached.
- The thresholds of the gauges, sell rules and screens sit at the top of `assets/market.js`,
  `assets/store.js` and `assets/screen.js`. The wording on the page reads the same numbers.
- The record under each graph ("what followed each reading") is worked out in `assets/guide.js`
  from the files in `data/` every time the page loads, so it moves with the data. The "How to use it"
  sentences are in `index.html`.

## Running it yourself

```sh
pip install -r scripts/requirements.txt
python scripts/fetch_data.py          # refresh data/
python -m http.server 8000            # then open http://localhost:8000
```

`scripts/request_names.py` is the small helper that turns a request into rows of `config/universe.csv`
and writes the answer; the workflow calls it before and after `fetch_data.py`.

## Data and licences

The market data belongs to its providers (Cboe, S&P Dow Jones Indices via FRED, the Office of Financial
Research, the European Central Bank, Yahoo Finance) and is kept here for personal, non-commercial use. The
company list in `config/sp500.csv` and the names derived from it are from Wikipedia by way of
datasets/s-and-p-500-companies, licensed CC BY-SA 4.0. The directory of US-listed shares comes from the
Nasdaq Trader symbol lists by way of datasets/nasdaq-listings and datasets/nyse-other-listings, both
under the Open Data Commons Public Domain Dedication and License. `assets/d3.min.js` is D3 7.9.0,
© Mike Bostock, ISC licence.
