const intervals = [5, 15, 60, 240, 1440];
const json = (data, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method !== 'GET') return json({error:'Method not allowed'}, 405);
    if (path === '/health') return json({status:'ok'});
    if (Object.hasOwn(ASSETS,path)) {
      const [type, body] = ASSETS[path];
      return new Response(body, {headers:{'Content-Type':type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'}});
    }
    // Market data (bootstrap, quotes, history) is public; a signed-in identity is optional and only scopes a user's saved paper portfolio.
    const user = await authenticateUser(request, env);
    const auth = authLinks(env);
    const sampleOnly = env.SKYNET_SAMPLE_ONLY === '1';
    const bridge = sampleOnly ? null : marketBridge(env);
    if (path === '/api/bootstrap') {
      let scope = null;
      if (user) {
        const account = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(user.id));
        scope = Array.from(new Uint8Array(account)).slice(0, 16).map(byte => byte.toString(16).padStart(2,'0')).join('');
      }
      return json({authenticated:Boolean(user),scope,instruments,name:user ? user.name : null,defaultMode:sampleOnly ? 'sample' : 'live',customHistory:!sampleOnly,signIn:auth.signIn,signOut:auth.signOut});
    }
    if (path === '/api/quotes') {
      if (sampleOnly) return json({});
      const [nativeQuotes,liveQuotes,extraQuotes] = await Promise.all([publicQuotes(), yahooQuotes(instruments), customQuotes(bridge)]);
      // A delayed Yahoo quote must not replace a live one from another source.
      const merged = {...nativeQuotes};
      for (const [id,value] of Object.entries(liveQuotes)) {
        if (value.feed === 'live' || merged[id]?.feed !== 'live') merged[id] = value;
      }
      return json({...merged,...extraQuotes});
    }
    if (path === '/api/history') {
      const item = instruments.find(entry => entry.id === url.searchParams.get('market'));
      const interval = Number(url.searchParams.get('interval'));
      if (!item || !intervals.includes(interval)) return json({error:'Unknown chart or interval'},400);
      if (sampleOnly) return json({error:'Market data is disabled for this preview'},404);
      const custom = await customHistory(bridge,item,interval);
      if (custom) return json(custom);
      const live = await yahooHistory(item,interval);
      if (live) return json(live);
      if (!item.pair) return json({error:'Chart unavailable'},404);
      try { return json({candles:await publicHistory(item, interval),source:'Kraken'}); }
      catch { return json({error:'Chart data is temporarily unavailable'},502); }
    }
    return json({error:'Page unavailable'}, 404);
  },
};
