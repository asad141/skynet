// Live market data via Yahoo Finance's keyless endpoints.
// Covers crypto, FX, and commodity futures/metals from one source.
// - Quotes: a single batched `spark` request for every instrument.
// - History: one `chart` request for the selected instrument.
// PEPE is intentionally unmapped (not listed on Yahoo); it falls back to Kraken.
// Reuses `instruments` (instruments.js) and `cached` (public-data.js) from the bundle scope.

const YAHOO = {
  // Crypto -> {ID}-USD
  BTC:'BTC-USD', ETH:'ETH-USD', SOL:'SOL-USD', XRP:'XRP-USD', ADA:'ADA-USD',
  DOGE:'DOGE-USD', AVAX:'AVAX-USD', LINK:'LINK-USD', DOT:'DOT-USD', LTC:'LTC-USD',
  BCH:'BCH-USD', UNI:'UNI-USD', ATOM:'ATOM-USD', NEAR:'NEAR-USD', APT:'APT-USD',
  ARB:'ARB-USD', OP:'OP-USD', AAVE:'AAVE-USD', RENDER:'RENDER-USD', FIL:'FIL-USD',
  ICP:'ICP-USD', ALGO:'ALGO-USD', XLM:'XLM-USD', ETC:'ETC-USD', FET:'FET-USD',
  GRT:'GRT-USD', INJ:'INJ-USD', QNT:'QNT-USD', SUI:'SUI-USD', HBAR:'HBAR-USD',
  TRX:'TRX-USD', SHIB:'SHIB-USD', USDC:'USDC-USD', USDT:'USDT-USD',
  // FX -> {ID}USD=X (all return quoted in USD; no inversion needed)
  EUR:'EURUSD=X', GBP:'GBPUSD=X', AUD:'AUDUSD=X', NZD:'NZDUSD=X', CAD:'CADUSD=X',
  CHF:'CHFUSD=X', JPY:'JPYUSD=X', SGD:'SGDUSD=X', MXN:'MXNUSD=X', ZAR:'ZARUSD=X',
  NOK:'NOKUSD=X', SEK:'SEKUSD=X',
  // Commodity futures / metals. Grains & softs report in US cents (USX),
  // which already matches Skynet's unit magnitudes, so no scaling is applied.
  XAU:'GC=F', XAG:'SI=F', XPT:'PL=F', XPD:'PA=F', HG:'HG=F',
  WTI:'CL=F', BRENT:'BZ=F', NATGAS:'NG=F', GASOLINE:'RB=F',
  CORN:'ZC=F', WHEAT:'ZW=F', SOY:'ZS=F', COFFEE:'KC=F', SUGAR:'SB=F',
  COTTON:'CT=F', COCOA:'CC=F', OATS:'ZO=F',
};
const FROM_YAHOO = Object.fromEntries(Object.entries(YAHOO).map(([id, symbol]) => [symbol, id]));

// Skynet interval (minutes) -> [Yahoo interval, Yahoo range]. 4H is built from 60m bars.
const YAHOO_INTERVAL = {5:['5m','5d'], 15:['15m','5d'], 60:['60m','1mo'], 240:['60m','3mo'], 1440:['1d','1y']};
const YAHOO_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

async function yahooFetch(url) {
  const response = await fetch(url, {headers:{'User-Agent':YAHOO_UA, Accept:'application/json'}, signal:AbortSignal.timeout(6000), redirect:'error'});
  if (!response.ok) throw new Error('Yahoo provider unavailable (' + response.status + ')');
  return response.json();
}

function aggregateCandles(rows, size) {
  const out = [];
  for (let index = 0; index < rows.length; index += size) {
    const group = rows.slice(index, index + size);
    if (!group.length) continue;
    out.push([group[0][0], group[0][1], Math.max(...group.map(row => row[2])), Math.min(...group.map(row => row[3])), group.at(-1)[4]]);
  }
  return out;
}

// Last good row per symbol, so one failed batch never blanks its instruments.
// Rows keep their own market time, so old ones are still marked stale.
const lastSparkRows = new Map();

async function yahooSpark(symbols) {
  // Yahoo rejects large symbol batches, so request in chunks and merge.
  const chunkSize = 20;
  const chunks = [];
  for (let index = 0; index < symbols.length; index += chunkSize) chunks.push(symbols.slice(index, index + chunkSize));
  const load = chunk => yahooFetch(
    'https://query1.finance.yahoo.com/v7/finance/spark?symbols=' + encodeURIComponent(chunk.join(',')) + '&range=1d&interval=15m'
  ).then(data => data.spark?.result ?? []);
  const responses = await Promise.all(chunks.map(chunk => load(chunk).catch(() => load(chunk)).catch(() => [])));
  for (const row of responses.flat()) {
    if (row.response?.[0]?.meta?.regularMarketPrice > 0) lastSparkRows.set(row.symbol,row);
  }
  return symbols.map(symbol => lastSparkRows.get(symbol)).filter(Boolean);
}

async function yahooQuotes(items) {
  const symbols = [...new Set(items.map(item => YAHOO[item.id]).filter(Boolean))];
  if (!symbols.length) return {};
  try {
    const rows = await cached('yahoo-spark', 4, () => yahooSpark(symbols));
    const out = {};
    for (const row of rows) {
      const id = FROM_YAHOO[row.symbol];
      const meta = row.response?.[0]?.meta;
      if (!id || !meta) continue;
      const price = Number(meta.regularMarketPrice);
      if (!(price > 0) || !['USD','USX'].includes(meta.currency)) continue;
      const previous = Number(meta.chartPreviousClose ?? meta.previousClose);
      const time = Number(meta.regularMarketTime) * 1000 || Date.now();
      out[id] = {
        price,
        change: previous > 0 ? (price / previous - 1) * 100 : null,
        time,
        feed: Date.now() - time > 180000 ? 'stale' : 'live',
        source: 'Yahoo Finance',
      };
    }
    return out;
  } catch { return {}; }
}

async function yahooHistory(item, interval) {
  const symbol = YAHOO[item.id];
  const mapping = YAHOO_INTERVAL[interval];
  if (!symbol || !mapping) return null;
  const [yahooInterval, range] = mapping;
  try {
    const data = await cached('yahoo-hist:' + symbol + ':' + interval, 50, () => yahooFetch(
      'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) + '?interval=' + yahooInterval + '&range=' + range));
    const result = data.chart?.result?.[0];
    const stamps = result?.timestamp;
    const bars = result?.indicators?.quote?.[0];
    if (!Array.isArray(stamps) || !bars) return null;
    let rows = stamps
      .map((time, index) => [time, bars.open[index], bars.high[index], bars.low[index], bars.close[index]])
      .filter(row => row[0] > 0 && row.slice(1).every(Number.isFinite));
    if (interval === 240) rows = aggregateCandles(rows, 4);
    rows = rows.slice(-80);
    return rows.length ? {candles:rows, source:'Yahoo Finance'} : null;
  } catch { return null; }
}
