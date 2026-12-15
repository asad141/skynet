const instrumentIds = new Set(instruments.map(item => item.id));

function marketBridge(env) {
  if (!env.SKYNET_MARKET_DATA_URL) return null;
  let base;
  try { base = new URL(env.SKYNET_MARKET_DATA_URL); }
  catch { return null; }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return null;
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return {base, token:env.SKYNET_MARKET_DATA_TOKEN, history:env.SKYNET_MARKET_DATA_HISTORY === '1'};
}

async function requestCustomData(bridge,path,query) {
  const target = new URL(path,bridge.base);
  if (query) target.search = new URLSearchParams(query);
  const headers = new Headers({Accept:'application/json'});
  if (bridge.token) headers.set('Authorization','Bearer ' + bridge.token);
  const response = await fetch(target,{headers,redirect:'error',signal:AbortSignal.timeout(5000)});
  if (!response.ok) throw new Error('Custom market provider unavailable.');
  return response.json();
}

function providerLabel(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0,60) : 'Custom feed';
}

async function customQuotes(bridge) {
  if (!bridge) return {};
  try {
    const payload = await cached('skynet-bridge-quotes:' + bridge.base.href,12,() => requestCustomData(bridge,'quotes'));
    const entries = Object.entries(payload ?? {}).filter(([id,value]) => instrumentIds.has(id) && value &&
      Number.isFinite(value.price) && value.price > 0 && Number.isSafeInteger(value.time) &&
      value.time > 0 && value.time < Date.now() + 60000 && ['live','closed','stale'].includes(value.feed));
    return Object.fromEntries(entries.map(([id,value]) => [id,{
      price:value.price, change:Number.isFinite(value.change) ? value.change : null,
      time:value.time, feed:value.feed === 'live' && Date.now() - value.time > 180000 ? 'stale' : value.feed,
      source:providerLabel(value.source),
    }]));
  } catch { return {}; }
}

async function customHistory(bridge,item,interval) {
  if (!bridge?.history) return null;
  const key = 'skynet-bridge-history:' + bridge.base.href + ':' + item.id + ':' + interval;
  try {
    const payload = await cached(key,50,() => requestCustomData(bridge,'history',{market:item.id,interval}));
    if (!Array.isArray(payload?.candles)) return null;
    const byTime = new Map();
    for (const candle of payload.candles) {
      if (!Array.isArray(candle) || candle.length !== 5 || !candle.every(Number.isFinite)) continue;
      const [time,open,high,low,close] = candle;
      if (!Number.isSafeInteger(time) || time <= 0 || time > Date.now() / 1000 + 60) continue;
      if (low <= 0 || high < Math.max(open,close) || low > Math.min(open,close)) continue;
      byTime.set(time,candle);
    }
    const candles = [...byTime.values()].sort((a,b) => a[0] - b[0]).slice(-80);
    return candles.length ? {candles,source:providerLabel(payload.source)} : null;
  } catch { return null; }
}
