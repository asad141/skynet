const cache = new Map();

async function fetchJson(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(6000), headers:{Accept:'application/json'}});
  if (!response.ok) throw new Error('Market provider unavailable');
  return response.json();
}

function cached(key, seconds, load) {
  const now = Date.now();
  const saved = cache.get(key);
  if (saved && saved.expires > now) return saved.value;
  const value = Promise.resolve().then(load).catch(error => {
    if (cache.get(key)?.value === value) cache.delete(key);
    throw error;
  });
  cache.set(key, {value, expires: now + seconds * 1000});
  return value;
}

async function kraken(path, query) {
  const data = await fetchJson('https://api.kraken.com/0/public/' + path + '?' + new URLSearchParams(query));
  if (data.error?.length || !data.result) throw new Error('Kraken data unavailable');
  return data.result;
}

function quoteFromKraken(item, ticker, lastTradeTime) {
  const bid = Number(ticker.b?.[0]);
  const ask = Number(ticker.a?.[0]);
  const last = Number(ticker.c?.[0]);
  const price = item.category === 'FX' && bid > 0 && ask >= bid ? (bid + ask) / 2 : last;
  if (!Number.isFinite(price) || price <= 0) return null;
  const open = Number(ticker.o);
  const now = Date.now();
  const closed = item.category === 'FX' && fxClosed(now);
  if (item.category === 'FX' && !lastTradeTime) return null;
  const stale = item.category === 'FX' && now - lastTradeTime > 30 * 60 * 1000;
  return {price, change:open > 0 ? (price / open - 1) * 100 : null, time:lastTradeTime || now, feed:closed ? 'closed' : stale ? 'stale' : 'live', source:'Kraken'};
}

function fxClosed(time) {
  const parts = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', weekday:'short', hour:'numeric', hourCycle:'h23'}).formatToParts(time);
  const day = parts.find(part => part.type === 'weekday').value;
  const hour = Number(parts.find(part => part.type === 'hour').value);
  return day === 'Sat' || (day === 'Fri' && hour >= 17) || (day === 'Sun' && hour < 17);
}

async function publicQuotes() {
  const listed = instruments.filter(item => item.pair);
  const groups = [listed.filter(item => item.category === 'FX')];
  const crypto = listed.filter(item => item.category === 'Crypto');
  for (let index = 0; index < crypto.length; index += 7) groups.push(crypto.slice(index,index + 7));
  const krakenQuotes = cached('kraken-tickers', 12, async () => {
    const responses = await Promise.all(groups.map(async group => {
      const batch = await kraken('Ticker', {pair:group.map(item => item.pair).join(',')}).catch(() => null);
      if (batch) return Object.fromEntries(group.map(item => [item.id, batch[item.key] ?? batch[item.pair] ?? batch['X' + item.id + 'ZUSD'] ?? batch['Z' + item.id + 'ZUSD']]));
      return Object.fromEntries(await Promise.all(group.map(async item => {
        const result = await cached('ticker-' + item.id, 25, () => kraken('Ticker', {pair:item.pair})).catch(() => null);
        return [item.id, result && Object.values(result)[0]];
      })));
    }));
    const tickers = Object.assign({},...responses);
    return Promise.all(listed.map(async item => {
      const ticker = tickers[item.id];
      if (!ticker) return [item.id, null];
      const lastTradeTime = item.category === 'FX' ? await cached('recent-' + item.id, 60, async () => {
        const data = await kraken('Trades', {pair:item.pair, count:1});
        const latest = Object.entries(data).find(([key]) => key !== 'last')?.[1]?.at(-1);
        return Number(latest?.[2]) * 1000 || null;
      }).catch(() => null) : null;
      return [item.id, quoteFromKraken(item, ticker, lastTradeTime)];
    }));
  }).catch(() => []);
  const metalQuotes = instruments.filter(item => item.metal).map(async item => {
    const itemQuote = await cached('metal-' + item.id, 30, async () => {
      const gold = await fetchJson('https://api.gold-api.com/price/' + item.id);
      const price = Number(gold.price);
      const time = Date.parse(gold.updatedAt);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(time)) return null;
      const change = gold.changePercent == null ? null : Number(gold.changePercent);
      return {price, time, change:Number.isFinite(change) ? change : null, feed:fxClosed(Date.now()) ? 'closed' : Date.now() - time > 180000 ? 'stale' : 'live', source:'Gold API'};
    }).catch(() => null);
    return [item.id, itemQuote];
  });
  return Object.fromEntries([...(await krakenQuotes), ...(await Promise.all(metalQuotes))]);
}

async function publicHistory(item, interval) {
  return cached('history-' + item.id + '-' + interval, 50, async () => {
    const result = await kraken('OHLC', {pair:item.pair, interval});
    const rows = Object.entries(result).find(([key]) => key !== 'last')?.[1] ?? [];
    return rows.slice(-80).map(row => row.slice(0, 5).map(Number)).filter(row => row.every(Number.isFinite));
  });
}

