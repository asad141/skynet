import {
  availableCash, availableUnits, canFill, cancelOrder, freshAccount, fundingMethods,
  moveFunds, orderTypes, placeOrder, settleOrders, startingCash,
} from '/ledger.js';

const $ = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];
const money = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD'});
const qty = new Intl.NumberFormat('en-US', {maximumFractionDigits:8});
const utc = new Intl.DateTimeFormat('en-GB', {timeZone:'UTC', hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
const dateLabel = new Intl.DateTimeFormat('en-GB', {timeZone:'UTC', day:'numeric', month:'short'});
const signedPercent = (value) => value == null ? '—' : (value >= 0 ? '+' : '') + value.toFixed(2) + '%';
const tone = (value) => value == null || value === 0 ? '' : value > 0 ? 'up' : 'down';
const dollars = (cents) => money.format(cents / 100);
const numberPrice = (market, value) => value == null ? '—' : value.toLocaleString('en-US', {minimumFractionDigits:market.digits, maximumFractionDigits:market.digits});
const sourceStatus = {live:'Live quote',closed:'Market closed',stale:'Last quote',sample:'Sample quote'};

let scope = '';
let instruments = [];
let quotes = {};
let feedError = false;
let feedChecked = false;
let marketId = 'BTC';
let side = 'buy';
let category = 'All';
let starred = new Set();
let starredOnly = false;
let mode = 'live';
let interval = 15;
let portfolioView = 'positions';
let ordersView = 'open';
let orderType = 'market';
let fundingDirection = 'deposit';
let fundingReview = false;
let fundingDraft = null;
let fundingSubmitting = false;
let chartStyle = 'candles';
let chartData = [];
let chartWaiting = true;
let chartError = '';
let chartProvider = '';
let customHistoryEnabled = false;
let requestNumber = 0;
let chartPointer = null;
let useMax = false;
let submitting = false;
let authed = false;
let ready = false;
let authView = 'login';
let signoutUrl = null;
let account = freshAccount();
const observations = new Map();
// Real-time crypto price socket (Kraken WebSocket v2) state.
const socketTick = new Map();
let priceSocket = null;
let socketRetry = 0;
let socketTimer = null;
let liveDirty = false;
let liveFlushStarted = false;

function getStorage(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}
function saveStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}
function accountKey() {
  return 'skynet-paper.v1.' + scope + '.portfolio.' + mode;
}
function selected() {
  return instruments.find(item => item.id === marketId);
}
function quote(item) {
  if (!item) return null;
  if (mode === 'sample') {
    const tick = Math.floor(Date.now() / 5000);
    const id = [...item.id].reduce((sum,letter) => sum + letter.charCodeAt(0), 0);
    const range = item.category === 'FX' ? .0009 : .004;
    const wave = (Math.sin(tick / 6 + id) + Math.sin(tick / 13 + id)) * range / 2;
    const price = Number((item.sample * (1 + wave)).toFixed(item.digits));
    return {price, change:item.change + wave * 100, feed:'sample', source:'Sample data'};
  }
  const value = quotes[item.id];
  if (!value) return null;
  if (value.feed === 'live' && feedError) return {...value, feed:'stale'};
  return value;
}
function sampleOnly(item) {
  return !item.pair && !item.metal && !quotes[item.id];
}
function unavailableLabel(item) {
  return mode === 'live' && sampleOnly(item) ? 'Sample only' : 'Unavailable';
}
function quoteLabel(item, value) {
  return numberPrice(item, value?.price);
}
function cashAmount() {
  return Math.round(Number($('amount').value) * 100);
}
function badge(item) {
  return '<span class="badge ' + item.color + '" aria-hidden="true">' + item.icon + '</span>';
}
function stateButton(button, active) {
  button.classList.toggle('active', active);
  button.setAttribute('aria-pressed', String(active));
}
function message(value, style='') {
  const target = $('order-message');
  target.textContent = value;
  target.className = 'message ' + style;
}
async function request(path) {
  const response = await fetch(path, {cache:'no-store'});
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Request failed');
    error.signIn = result.signIn;
    throw error;
  }
  return result;
}

function renderStrip() {
  const strip = $('market-strip');
  if (!strip.childElementCount) {
    strip.innerHTML = ['BTC','ETH','EUR','XAU'].map(id => {
      const item = instruments.find(entry => entry.id === id);
      return '<button type="button" class="market-card" data-market="' + id + '">' + badge(item) +
        '<span><strong>' + item.symbol + '</strong><small>' + item.name.split(' / ')[0] + '</small></span><span class="market-price"><strong></strong><small></small></span></button>';
    }).join('');
  }
  for (const tile of strip.children) {
    const item = instruments.find(entry => entry.id === tile.dataset.market);
    const value = quote(item);
    stateButton(tile, item.id === marketId);
    tile.querySelector('.market-price strong').textContent = quoteLabel(item, value);
    const change = tile.querySelector('.market-price small');
    change.textContent = value?.change == null ? sourceStatus[value?.feed] ?? unavailableLabel(item) : signedPercent(value.change);
    change.className = tone(value?.change);
  }
}

function renderWatch() {
  const query = $('search').value.trim().toLowerCase();
  const visible = instruments.filter(item => (category === 'All' || category === item.category) &&
    (!starredOnly || starred.has(item.id)) && [item.symbol,item.name,item.category].some(value => value.toLowerCase().includes(query)));
  const rows = $('watch-rows');
  const ids = visible.map(item => item.id).join(',');
  if (rows.dataset.ids !== ids) {
    rows.dataset.ids = ids;
    rows.innerHTML = visible.length ? visible.map(item =>
      '<button type="button" class="watch-row" data-market="' + item.id + '">' + badge(item) +
      '<span class="watch-names"><strong>' + item.symbol + '</strong><small>' + item.name + '</small></span><span class="watch-price"><strong></strong><small></small></span></button>'
    ).join('') : '<p class="empty-table">No matching instruments.</p>';
  }
  for (const [index,row] of [...rows.querySelectorAll('button')].entries()) {
    const item = visible[index];
    const value = quote(item);
    stateButton(row, item.id === marketId);
    row.classList.toggle('only-sample',mode === 'live' && sampleOnly(item));
    row.querySelector('.watch-price strong').textContent = quoteLabel(item, value);
    const change = row.querySelector('.watch-price small');
    change.textContent = value?.change == null ? sourceStatus[value?.feed] ?? unavailableLabel(item) : signedPercent(value.change);
    change.className = tone(value?.change);
  }
}

function renderQuote() {
  const item = selected();
  const value = quote(item);
  const liveCount = instruments.filter(entry => canFill(quote(entry))).length;
  const status = $('feed-state');
  status.dataset.tone = mode === 'sample' ? 'sample' : liveCount ? 'live' : 'wait';
  status.textContent = mode === 'sample' ? 'Sample data active' : liveCount ? liveCount + ' markets with live quotes' :
    feedError ? 'Market data unavailable' : feedChecked ? 'No fresh quotes' : 'Connecting to markets';
  $('selected-price').textContent = quoteLabel(item,value);
  const change = $('selected-change');
  change.textContent = value?.change == null ? sourceStatus[value?.feed] ?? (mode === 'live' && sampleOnly(item) ? 'Sample data available' : '') : signedPercent(value.change) +
    (value.feed === 'closed' || value.feed === 'stale' ? ' · ' + sourceStatus[value.feed] : '');
  change.className = tone(value?.change);
  $('chart-time').textContent = value?.time ? 'Quote ' + utc.format(value.time) + ' UTC' : '';
}

function renderMarket() {
  const item = selected();
  $('chart-icon').innerHTML = badge(item);
  $('selected-symbol').textContent = item.symbol;
  $('selected-name').textContent = item.name + ' · ' + item.category;
  const market = $('order-market');
  market.innerHTML = badge(item) + '<span>' + item.symbol + '</span><small>' + (mode === 'live' && sampleOnly(item) ? 'Sample only' : item.category) + '</small>';
  const star = $('star-symbol');
  const marked = starred.has(item.id);
  star.textContent = marked ? '★' : '☆';
  stateButton(star, marked);
  star.title = marked ? 'Remove from favourites' : 'Add to favourites';
  star.setAttribute('aria-label',star.title);
  for (const button of all('[data-interval]')) {
    button.disabled = mode === 'live' && !item.pair && !customHistoryEnabled;
    stateButton(button, !button.disabled && Number(button.dataset.interval) === interval);
  }
}

function priceInput() {
  return Number($('trigger').value);
}

function renderOrder() {
  const item = selected();
  const value = quote(item);
  const conditional = orderType !== 'market';
  const basis = conditional ? priceInput() : value?.price;
  const units = availableUnits(account,marketId);
  const spendable = availableCash(account);
  if (useMax && (side === 'buy' || basis > 0)) {
    $('amount').value = side === 'buy' ? (spendable / 100).toFixed(2) : (Math.round(units * basis * 100) / 100).toFixed(2);
  }
  const amount = cashAmount();
  const quantity = basis > 0 && Number.isFinite(amount) ? side === 'sell' && useMax ? units : amount / 100 / basis : null;
  $('conditional-fields').hidden = !conditional;
  $('trigger-label').textContent = orderType === 'limit' ? 'Limit price' : 'Stop price';
  $('trigger').required = conditional;
  $('order-price').textContent = quoteLabel(item,value);
  $('order-qty').textContent = quantity === null ? '—' : qty.format(quantity) + ' ' + item.id;
  $('order-available-label').textContent = side === 'buy' ? 'Available cash' : 'Available to sell';
  $('order-cash').textContent = side === 'buy' ? dollars(spendable) : qty.format(units) + ' ' + item.id;
  $('trade-button').textContent = conditional ? 'Place ' + orderType + ' ' + side : 'Place ' + side + ' order';
  const priced = conditional ? basis > 0 && (mode === 'sample' || !sampleOnly(item)) : canFill(value);
  const amountNum = Number($('amount').value);
  let reason = '';
  if (conditional && !(basis > 0)) {
    reason = 'Enter a ' + (orderType === 'limit' ? 'limit' : 'stop') + ' price above zero.';
  } else if (!priced) {
    reason = mode === 'live' && sampleOnly(item)
      ? item.symbol + ' is not available to trade right now.'
      : 'Waiting for a live price for ' + item.symbol + '…';
  } else if (side === 'buy') {
    if (!Number.isFinite(amountNum) || amount < 1) reason = 'Enter an amount of at least $0.01.';
    else if (!Number.isSafeInteger(amount)) reason = 'Enter a smaller amount.';
    else if (amount > spendable) reason = 'Amount is more than your available cash (' + dollars(spendable) + ').';
  } else {
    if (units <= 0) reason = 'You have no ' + item.symbol + ' position to sell.';
    else if (useMax) { if (Math.round(units * basis * 100) < 1) reason = 'Your position value is below $0.01.'; }
    else if (!Number.isFinite(amountNum) || amount < 1) reason = 'Enter an amount of at least $0.01.';
    else if (!Number.isSafeInteger(amount)) reason = 'Enter a smaller amount.';
    else if (quantity > units + 1e-10) reason = 'Amount is more than your position (' + qty.format(units) + ' ' + item.id + ').';
  }
  $('trade-button').disabled = submitting || Boolean(reason);
  $('order-reason').textContent = submitting ? '' : reason;
  $('amount-label').textContent = side === 'buy' ? 'Amount to buy' : 'Estimated value to sell';
}

function renderPortfolio() {
  const entries = Object.entries(account.positions).filter(([,position]) => position.units > 0);
  const rows = entries.map(([id, position]) => {
    const item = instruments.find(entry => entry.id === id);
    return {item, position, value:quote(item)};
  });
  const valued = rows.every(row => row.value);
  const equity = valued ? account.cash + rows.reduce((sum,row) => sum + Math.round(row.position.units * row.value.price * 100), 0) : null;
  const invested = rows.reduce((sum,row) => sum + row.position.cost, 0);
  $('equity').textContent = equity == null ? '—' : dollars(equity);
  $('invested').textContent = dollars(invested);
  $('cash').textContent = dollars(account.cash);
  const pnl = $('pnl');
  const difference = equity == null ? null : equity - startingCash - account.netFunding;
  pnl.textContent = difference == null ? '—' : (difference > 0 ? '+' : '') + dollars(difference);
  pnl.className = tone(difference);
  $('hero-equity').textContent = $('equity').textContent;
  $('hero-pnl').textContent = pnl.textContent + ' P&L';
  $('hero-pnl').className = 'metric-tag ' + tone(difference);
  $('hero-cash').textContent = dollars(availableCash(account));
  $('hero-reserved').textContent = dollars(account.cash - availableCash(account));
  $('position-count').textContent = String(entries.length);
  $('portfolio-mode').textContent = mode === 'sample' ? 'Sample data' : 'Market data';
  const target = $('portfolio-detail');
  if (portfolioView === 'positions') {
    target.innerHTML = rows.length ? table(['Instrument','Quantity','Avg. entry','Market value','Open P&L',''],rows.map(({item,position,value}) => {
      const marketValue = value ? Math.round(position.units * value.price * 100) : null;
      const profit = marketValue == null ? null : marketValue - position.cost;
      const close = canFill(value)
        ? '<button type="button" class="table-action close-position" data-close="' + item.id + '" aria-label="Close ' + item.symbol + ' position">Close</button>'
        : '<span class="status-text">No quote</span>';
      return '<tr><td>' + item.symbol + '</td><td>' + qty.format(position.units) + '</td><td>' +
        numberPrice(item,position.cost / 100 / position.units) + '</td><td>' + (marketValue == null ? '—' : dollars(marketValue)) +
        '</td><td class="' + tone(profit) + '">' + (profit == null ? '—' : dollars(profit)) + '</td><td>' + close + '</td></tr>';
    }).join('')) : '<p class="empty-table">Your open positions will appear here after your first trade.</p>';
  } else {
    target.innerHTML = account.trades.length ? table(['Instrument','Side','Quantity','Fill price','Value','Realized P&L','Time (UTC)'],account.trades.map(trade => {
      const item = instruments.find(entry => entry.id === trade.id);
      const realized = trade.side === 'sell' && trade.realized != null ? trade.realized : null;
      const realizedCell = realized == null ? '—' : (realized > 0 ? '+' : '') + dollars(realized);
      const closedTag = trade.closed ? ' <span class="pos-closed">Closed</span>' : '';
      return '<tr><td>' + item.symbol + '</td><td class="' + (trade.side === 'buy' ? 'up' : 'down') + '">' + trade.side.toUpperCase() + closedTag +
        '</td><td>' + qty.format(trade.units) + '</td><td>' + numberPrice(item,trade.price) + '</td><td>' + dollars(trade.value) +
        '</td><td class="' + tone(realized) + '">' + realizedCell + '</td><td>' + dateLabel.format(trade.time) + ' ' + utc.format(trade.time) + '</td></tr>';
    }).join('')) : '<p class="empty-table">Completed trades and closed positions will appear here.</p>';
  }
}

function table(headers, rows) {
  return '<div class="portfolio-table-wrap"><table><thead><tr>' + headers.map(label => '<th scope="col">' + label + '</th>').join('') + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
}

function renderPrices() {
  renderStrip(); renderWatch(); renderQuote(); renderOrder(); renderPortfolio(); renderOrders(); renderFunds();
}

function renderOrders() {
  $('order-mode').textContent = mode === 'sample' ? 'Sample data' : 'Market data';
  const open = account.orders.filter(order => order.status === 'Open');
  const rows = ordersView === 'open' ? open : account.orders;
  $('open-count').textContent = String(open.length);
  const target = $('orders-detail');
  const content = rows.length ? table(['Instrument','Side','Type','Trigger','Order value','Status',''],rows.slice(0,300).map(order => {
    const item = instruments.find(entry => entry.id === order.id);
    const value = order.status === 'Filled' ? order.amount : order.side === 'buy' ? order.budget : Math.round(order.units * order.trigger * 100);
    const details = order.type === 'market' ? 'Market' : orderTypes[order.type] + ' · ' + order.tif;
    const action = order.status === 'Open' ? '<button type="button" class="table-action" data-cancel="' + order.reference + '" aria-label="Cancel ' + item.symbol + ' ' + order.type + ' order">Cancel</button>' : '';
    return '<tr><td>' + item.symbol + '</td><td class="' + (order.side === 'buy' ? 'up' : 'down') + '">' + order.side.toUpperCase() +
      '</td><td>' + details + '</td><td>' + numberPrice(item,order.trigger) + '</td><td>' + dollars(value) +
      '</td><td><span class="status-text ' + order.status.toLowerCase() + '">' + order.status + '</span></td><td>' + action + '</td></tr>';
  }).join('')) : '<p class="empty-table">' + (ordersView === 'open' ? 'No pending orders. Place a limit or stop order to wait for a target price.' : 'Your orders will appear here.') + '</p>';
  updateMarkup(target,content);
}

function renderFunds() {
  $('funding-mode').textContent = mode === 'sample' ? 'Sample data' : 'Market data';
  $('funds-available').textContent = dollars(availableCash(account));
  $('funds-in').textContent = dollars(account.funding.reduce((sum,item) => sum + (item.direction === 'deposit' ? item.amount : 0),0));
  $('funds-out').textContent = dollars(account.funding.reduce((sum,item) => sum + (item.direction === 'withdrawal' ? item.amount : 0),0));
  const rows = account.funding;
  updateMarkup($('funds-detail'),rows.length ? table(['Reference','Type','Method','Amount','Status','Time (UTC)'],rows.slice(0,300).map(item =>
    '<tr><td>' + item.reference + '</td><td>' + (item.direction === 'deposit' ? 'Deposit' : 'Withdrawal') + '</td><td>' +
    item.method + '</td><td>' + dollars(item.amount) + '</td><td><span class="status-text completed">' + item.status +
    '</span></td><td>' + dateLabel.format(item.time) + ' ' + utc.format(item.time) + '</td></tr>'
  ).join('')) : '<p class="empty-table">Your simulated deposits and withdrawals will appear here.</p>');
}
function updateMarkup(target,content) {
  if (target.savedHtml === content) return;
  target.savedHtml = content;
  target.innerHTML = content;
}

async function changeAccount(update,{save=true}={}) {
  const key = accountKey();
  const commit = () => {
    const value = getStorage(key,freshAccount());
    const result = update(value);
    if ((save || result) && !saveStorage(key,value)) throw new Error('Allow browser storage to save your activity.');
    if (key === accountKey()) account = value;
    return result;
  };
  return navigator.locks ? navigator.locks.request(key,commit) : commit();
}

async function checkOrders() {
  if (submitting || !account.orders.some(order => order.status === 'Open')) return;
  try {
    const settled = await changeAccount(current => settleOrders(current,id => quote(instruments.find(item => item.id === id))),{save:false});
    if (settled) renderPrices();
  } catch (error) {
    message(error.message,'down');
  }
}

async function updateQuotes() {
  try {
    const latest = await request('/api/quotes');
    for (const item of instruments) {
      // Skip instruments the real-time socket is already feeding, so the slower
      // REST poll never overwrites a fresh tick with a stale cached value.
      if (socketTick.get(item.id) > Date.now() - 15000) continue;
      if (latest[item.id]) quotes[item.id] = latest[item.id];
      else if (quotes[item.id]) quotes[item.id] = {...quotes[item.id],feed:'stale'};
      const value = latest[item.id];
      if (item.pair || !value) continue;
      const points = observations.get(item.id) ?? [];
      const key = Math.floor(value.time / 1000);
      if (!points.length || points.at(-1)[0] < key) points.push([key,value.price,value.price,value.price,value.price]);
      observations.set(item.id,points.slice(-80));
    }
    feedError = !Object.values(latest).some(Boolean);
    if (mode !== 'live') return;
    const item = selected();
    if (!item.pair && !chartProvider) {
      chartData = observations.get(item.id) ?? [];
      chartWaiting = false;
      drawChart();
    }
  } catch {
    feedError = true;
  }
  feedChecked = true;
  if (mode === 'live') {
    renderMarket();
    renderPrices();
    drawChart();
    await checkOrders();
  }
}

// --- Real-time crypto quotes via Kraken WebSocket v2 -----------------------
// Kraken pushes a ticker update on every trade, so crypto prices move
// tick-by-tick like a pro terminal instead of waiting for the REST poll.
// v2 symbols use the "BTC/USD" form, which already equals item.symbol here.
function cryptoSocketSymbols() {
  return instruments.filter(item => item.category === 'Crypto').map(item => item.symbol);
}
function socketIdFor(symbol) {
  const item = instruments.find(entry => entry.category === 'Crypto' && entry.symbol === symbol);
  return item ? item.id : null;
}
// Coalesce bursts of ticks into at most ~8 repaints/sec of the live widgets.
function startLiveFlush() {
  if (liveFlushStarted) return;
  liveFlushStarted = true;
  let last = 0;
  const loop = (now) => {
    if (liveDirty && !document.hidden && mode === 'live' && now - last >= 120) {
      last = now;
      liveDirty = false;
      renderStrip();
      renderWatch();
      renderQuote();
      renderOrder();
      drawChart();
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
function connectPriceSocket() {
  if (mode !== 'live' || typeof WebSocket === 'undefined' || priceSocket) return;
  const symbols = cryptoSocketSymbols();
  if (!symbols.length) return;
  let socket;
  try { socket = new WebSocket('wss://ws.kraken.com/v2'); }
  catch { return; }
  priceSocket = socket;
  socket.addEventListener('open', () => {
    socketRetry = 0;
    socket.send(JSON.stringify({method:'subscribe', params:{channel:'ticker', symbol:symbols}}));
  });
  socket.addEventListener('message', event => {
    let packet;
    try { packet = JSON.parse(event.data); } catch { return; }
    if (packet.channel !== 'ticker' || !Array.isArray(packet.data)) return;
    const now = Date.now();
    for (const row of packet.data) {
      const id = socketIdFor(row.symbol);
      if (!id) continue;
      const price = Number(row.last);
      if (!Number.isFinite(price) || price <= 0) continue;
      const changePct = Number(row.change_pct);
      quotes[id] = {price, change:Number.isFinite(changePct) ? changePct : quotes[id]?.change ?? null, feed:'live', time:now, source:'Kraken'};
      socketTick.set(id, now);
    }
    feedError = false;
    feedChecked = true;
    liveDirty = true;
  });
  const reconnect = () => {
    if (priceSocket === socket) priceSocket = null;
    clearTimeout(socketTimer);
    if (mode !== 'live') return;
    socketRetry = Math.min(socketRetry + 1, 6);
    socketTimer = setTimeout(connectPriceSocket, 800 * socketRetry);
  };
  socket.addEventListener('close', reconnect);
  socket.addEventListener('error', () => { try { socket.close(); } catch {} });
}

function sampleCandles(market, minutes) {
  const count = 66;
  const seed = [...market.id].reduce((sum,letter) => sum + letter.charCodeAt(0), 0) + minutes;
  let noise = seed;
  const random = () => {
    noise = (noise * 1664525 + 1013904223) >>> 0;
    return noise / 4294967296;
  };
  const scale = market.category === 'FX' ? .0011 : market.category === 'Commodities' ? .0035 : .006;
  const step = minutes * 60;
  const end = Math.floor(Date.now() / (1000 * step)) * step;
  let open = market.sample * (1 - market.change / 100);
  const result = Array.from({length:count},(_,index) => {
    const close = open * (1 + (random() - .47) * scale + market.change / (100 * count) + Math.sin(index / 4) * scale * .19);
    const candle = [end - (count - index - 1) * step,open,Math.max(open,close) * (1 + random() * scale / 2),Math.min(open,close) * (1 - random() * scale / 2),close];
    open = close;
    return candle;
  });
  const factor = quote(market).price / result.at(-1)[4];
  return result.map(([time,...prices]) => [time,...prices.map(price => price * factor)]);
}

async function loadChart({refresh=false}={}) {
  const item = selected();
  const sequence = ++requestNumber;
  if (!refresh) {
    chartData = [];
    chartPointer = null;
    $('chart-tip').hidden = true;
    chartWaiting = true;
    chartError = '';
    chartProvider = '';
    drawChart();
  }
  if (mode === 'sample') {
    chartData = sampleCandles(item,interval);
    chartWaiting = false;
    drawChart();
    return;
  }
  if (!item.pair && !customHistoryEnabled) {
    chartWaiting = false;
    chartData = observations.get(item.id) ?? [];
    drawChart();
    return;
  }
  try {
    const result = await request('/api/history?market=' + item.id + '&interval=' + interval);
    if (sequence !== requestNumber) return;
    chartError = '';
    chartProvider = result.source || 'Market data';
    chartData = result.candles;
  } catch {
    if (sequence !== requestNumber) return;
    if (!item.pair && !chartProvider) chartData = observations.get(item.id) ?? [];
    else if (!chartData.length) chartError = 'Chart data is temporarily unavailable.';
  }
  chartWaiting = false;
  drawChart();
}

// Keep the forming (last) candle's close in step with the live quote so the
// chart's last-price line and the big header price always show the same number.
function syncLiveClose() {
  if (mode !== 'live' || !chartData.length) return;
  const item = selected();
  const value = quote(item);
  if (!value || !canFill(value)) return;
  const bar = chartData[chartData.length - 1];
  if (!Array.isArray(bar) || bar.length < 5) return;
  bar[4] = value.price;
  bar[2] = Math.max(bar[2], value.price);
  bar[3] = Math.min(bar[3], value.price);
}

function drawChart() {
  const item = selected();
  if (!item) return;
  syncLiveClose();
  const canvas = $('chart');
  const surface = canvas.getBoundingClientRect();
  if (surface.width < 10 || surface.height < 10) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(surface.width * ratio);
  canvas.height = Math.round(surface.height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio,ratio);
  const width = surface.width;
  const height = surface.height;
  const left = 12;
  const right = width - (item.digits === 5 ? 75 : 82);
  const top = 16;
  const bottom = height - 29;
  const rowCount = 6;
  const bars = chartData.slice(-Math.min(72,Math.max(20,Math.floor((right - left)/5))));
  const wait = $('chart-empty');
  wait.hidden = bars.length > 1;
  if (!wait.hidden) wait.textContent = chartWaiting ? 'Loading chart…' : chartError ||
    (item.pair || chartProvider ? 'No price history available.' : !sampleOnly(item)
      ? 'Collecting live reference prices for this market…'
      : 'Price history is unavailable for this instrument.');
  $('chart-source').textContent = mode === 'sample' ? 'Illustrative candles' :
    chartProvider ? chartProvider + ' · ' + intervalLabel(interval) + ' candles' :
    item.pair ? 'Kraken chart' : !sampleOnly(item) ? (quote(item)?.source || 'Market feed') + ' · Session prices' : 'Sample market';
  ctx.font = '11px monospace';
  ctx.textBaseline = 'middle';

  const lows = bars.map(row => row[3]);
  const highs = bars.map(row => row[2]);
  const min = Math.min(...lows);
  const max = Math.max(...highs);
  const padding = (max - min || (max * .001)) * .13;
  const floor = min - padding;
  const ceiling = max + padding;
  const hasData = bars.length > 1 && Number.isFinite(floor) && ceiling > floor;
  const y = (price) => top + (ceiling - price) / (ceiling - floor) * (bottom - top);
  const stride = (right - left) / Math.max(1,bars.length);
  const x = (index) => left + (index + .5) * stride;
  for (let row = 0; row <= rowCount; row++) {
    const at = top + (bottom - top) * row / rowCount;
    stroke(ctx,left,at,right,at,'#242b40');
    if (hasData) {
      ctx.fillStyle = '#8e9ab4';
      ctx.fillText(numberPrice(item,ceiling - (ceiling - floor) * row / rowCount),right + 6,at);
    }
  }
  const labels = width < 560 ? 4 : 6;
  for (let column = 0; column < labels; column++) {
    const index = Math.floor((bars.length - 1) * column / (labels - 1));
    const at = hasData ? x(index) : left + (right - left) * column / (labels - 1);
    stroke(ctx,at,top,at,bottom,'#202638');
    if (hasData) {
      const formatter = interval >= 240 && (item.pair || chartProvider || mode === 'sample') ? dateLabel : utc;
      const label = formatter.format(bars[index][0] * 1000);
      ctx.fillStyle = '#8e9ab4';
      ctx.fillText(label,Math.min(right - 26,Math.max(left,at - 14)),bottom + 15);
    }
  }
  if (!hasData) return;
  if (chartStyle === 'line' || (!item.pair && !chartProvider && mode === 'live')) {
    const gradient = ctx.createLinearGradient(0,top,0,bottom);
    gradient.addColorStop(0,'#82aeff44');
    gradient.addColorStop(1,'#82aeff00');
    ctx.beginPath();
    bars.forEach((row,index) => index ? ctx.lineTo(x(index),y(row[4])) : ctx.moveTo(x(index),y(row[4])));
    ctx.strokeStyle = '#92b5ff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineTo(x(bars.length - 1),bottom);
    ctx.lineTo(x(0),bottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
  } else {
    bars.forEach(([,open,high,low,close],index) => {
      const color = close >= open ? '#4ddfba' : '#ec7790';
      const candleWidth = Math.min(10,Math.max(2,stride * .62));
      stroke(ctx,x(index),y(high),x(index),y(low),color);
      ctx.fillStyle = color;
      ctx.fillRect(x(index) - candleWidth / 2,Math.min(y(open),y(close)),candleWidth,Math.max(1,Math.abs(y(open) - y(close))));
    });
  }
  const last = bars.at(-1)[4];
  const lastY = y(last);
  ctx.setLineDash([4,4]);
  stroke(ctx,left,lastY,right,lastY,'#91b1fb');
  ctx.setLineDash([]);
  const label = numberPrice(item,last);
  ctx.fillStyle = '#9abaff';
  ctx.fillRect(right + 2,lastY - 9,ctx.measureText(label).width + 12,18);
  ctx.fillStyle = '#130e2b';
  ctx.fillText(label,right + 8,lastY+.5);
  const tooltip = $('chart-tip');
  if (chartPointer && chartPointer.x >= left && chartPointer.x < right && chartPointer.y >= top && chartPointer.y < bottom) {
    const index = Math.min(bars.length-1,Math.floor((chartPointer.x-left)/stride));
    const [time,open,high,low,close] = bars[index];
    const at = x(index);
    ctx.setLineDash([3,4]);
    stroke(ctx,at,top,at,bottom,'#8c80a8');
    ctx.setLineDash([]);
    tooltip.textContent = dateLabel.format(time * 1000) + ' ' + utc.format(time * 1000) + ' UTC · ' + numberPrice(item,close);
    tooltip.hidden = false;
    tooltip.style.left = Math.max(4,Math.min(at + 8,width - tooltip.offsetWidth - 5)) + 'px';
    tooltip.style.top = '5px';
    canvas.setAttribute('aria-label',item.symbol + ' open ' + numberPrice(item,open) + ', high ' + numberPrice(item,high) +
      ', low ' + numberPrice(item,low) + ', close ' + numberPrice(item,close));
  } else {
    tooltip.hidden = true;
    canvas.setAttribute('aria-label','Price chart for ' + item.symbol + ', last plotted price ' + label);
  }
}
function stroke(ctx,x1,y1,x2,y2,color) {
  ctx.beginPath();
  ctx.lineWidth = 1;
  ctx.strokeStyle = color;
  ctx.moveTo(x1,y1);
  ctx.lineTo(x2,y2);
  ctx.stroke();
}
function intervalLabel(value) {
  return value < 60 ? value + 'm' : value < 1440 ? value / 60 + 'h' : value / 1440 + 'd';
}

function chooseMarket(id) {
  if (id === marketId) return;
  marketId = id;
  useMax = false;
  $('trigger').value = '';
  message('Orders fill at live market prices.');
  renderMarket();
  renderPrices();
  loadChart();
}

async function placeTrade(event) {
  event.preventDefault();
  if (submitting) return;
  if (!$('trade-form').reportValidity()) return;
  const item = selected();
  if (mode === 'live' && sampleOnly(item)) return;
  const draft = {id:item.id,side,type:orderType,trigger:priceInput(),tif:$('time-in-force').value,max:useMax,amount:cashAmount()};
  submitting = true;
  renderOrder();
  const controls = [$('amount'),$('trigger'),$('time-in-force'),...all('[data-amount],[data-side],[data-order-type]')];
  controls.forEach(control => control.disabled = true);
  try {
    if (mode === 'live') await updateQuotes();
    const fill = quote(item);
    const order = await changeAccount(current => placeOrder(current,draft,fill));
    if (order.status === 'Filled') {
      message((order.side === 'buy' ? 'Bought ' : 'Sold ') + dollars(order.amount) + ' of ' + item.symbol + ' · Filled','up');
    } else {
      message(orderTypes[order.type] + ' ' + order.side + ' placed for ' + item.symbol + '.','up');
    }
    useMax = false;
  } catch (error) {
    message(error.message,'down');
  } finally {
    submitting = false;
    controls.forEach(control => control.disabled = false);
    renderPrices();
  }
}

// Exit an entire open position at market in one click, so it leaves open
// positions and moves to trade history (fully closed, no dust left behind).
async function closePosition(id) {
  if (submitting) return;
  const item = instruments.find(entry => entry.id === id);
  if (!item || availableUnits(account,id) <= 0) return;
  submitting = true;
  try {
    if (mode === 'live') await updateQuotes();
    const fill = quote(item);
    if (!canFill(fill)) throw new Error('A live price is needed to close ' + item.symbol + '.');
    const order = await changeAccount(current => placeOrder(current,{id,side:'sell',type:'market',max:true,amount:0,trigger:0,tif:'gtc'},fill));
    message('Closed your ' + item.symbol + ' position · ' + dollars(order.amount) + ' returned to cash','up');
  } catch (error) {
    message(error.message,'down');
  } finally {
    submitting = false;
    renderPrices();
  }
}

function fundMessage(text,tone='') {
  const feedback = $('fund-feedback');
  feedback.textContent = text;
  feedback.className = 'message ' + tone;
}

function openFunding(direction) {
  if (fundingSubmitting || !$('funding-dialog').showModal) return;
  fundingDirection = direction;
  const deposit = direction === 'deposit';
  $('funding-title').textContent = deposit ? 'Deposit funds' : 'Withdraw funds';
  $('funding-intro').textContent = deposit ? 'Add cash to your account.' : 'Transfer cash out of your account.';
  const methods = $('funding-method');
  methods.replaceChildren(...Object.entries(fundingMethods[direction]).map(([value,label]) => new Option(label,value)));
  $('funding-amount').value = '';
  $('funding-balance').textContent = 'Available cash · ' + dollars(availableCash(account));
  const maxButton = document.querySelector('[data-fund-size="max"]');
  maxButton.hidden = deposit;
  resetFundingReview();
  $('funding-dialog').showModal();
}

function resetFundingReview() {
  fundingReview = false;
  fundingDraft = null;
  $('funding-method').disabled = false;
  $('funding-amount').disabled = false;
  all('[data-fund-size]').forEach(button => button.disabled = false);
  $('fund-submit').textContent = 'Review ' + (fundingDirection === 'deposit' ? 'deposit' : 'withdrawal');
  $('fund-submit').disabled = false;
  $('fund-back').hidden = true;
  fundMessage('');
}

async function submitFunding(event) {
  event.preventDefault();
  if (fundingSubmitting) return;
  if (!fundingReview) {
    const draft = {direction:fundingDirection,amount:Math.round(Number($('funding-amount').value) * 100),method:$('funding-method').value};
    const label = fundingMethods[draft.direction][draft.method];
    if (draft.direction === 'withdrawal' && draft.amount > availableCash(account)) {
      fundMessage('The amount exceeds your available cash.','down');
      return;
    }
    fundingDraft = draft;
    fundingReview = true;
    $('funding-method').disabled = true;
    $('funding-amount').disabled = true;
    all('[data-fund-size]').forEach(button => button.disabled = true);
    $('fund-submit').textContent = 'Confirm ' + (draft.direction === 'deposit' ? 'deposit' : 'withdrawal');
    $('fund-back').hidden = false;
    fundMessage(dollars(draft.amount) + ' · ' + label);
    return;
  }
  fundingSubmitting = true;
  $('fund-submit').disabled = true;
  try {
    const movement = await changeAccount(current => moveFunds(current,fundingDraft));
    $('funding-balance').textContent = 'Available cash · ' + dollars(availableCash(account));
    $('fund-back').hidden = true;
    $('fund-submit').textContent = 'Completed';
    fundMessage((movement.direction === 'deposit' ? 'Deposit' : 'Withdrawal') + ' completed · ' + movement.reference,'up');
    renderPrices();
  } catch (error) {
    resetFundingReview();
    fundMessage(error.message,'down');
  } finally {
    fundingSubmitting = false;
  }
}

function applyAuthUi(name) {
  const nameEl = $('account-name');
  const avatar = $('avatar');
  nameEl.textContent = name || 'Account';
  avatar.hidden = false;
  avatar.textContent = (name?.[0] || 'S').toUpperCase();
  $('account-signout').hidden = false;
}

function showGate() {
  document.documentElement.classList.remove('booting');
  document.body.classList.add('gated');
  openAuth('login');
}

function hideGate() {
  document.documentElement.classList.remove('booting');
  document.body.classList.remove('gated');
}

const AUTH_VIEWS = {
  login:  {title:'Welcome back', intro:'Log in to open your Skynet trading terminal.', submit:'Log in', fields:['email','password']},
  signup: {title:'Create your account', intro:'Sign up with your email to start trading on Skynet.', submit:'Create account', fields:['email','password','confirm']},
};
const AUTH_FIELDS = ['email','password','confirm'];

function resetReveals() {
  for (const button of all('.reveal')) {
    $(button.dataset.reveal).type = 'password';
    button.textContent = 'Show';
    button.setAttribute('aria-label', 'Show password');
    button.classList.remove('on');
  }
}

function renderAuth() {
  const view = AUTH_VIEWS[authView];
  $('auth-title').textContent = view.title;
  $('auth-intro').textContent = view.intro;
  $('auth-submit').textContent = view.submit;
  $('auth-submit').disabled = false;
  for (const field of AUTH_FIELDS) {
    document.querySelector('.auth-field[data-field="' + field + '"]').hidden = !view.fields.includes(field);
  }
  const isLogin = authView === 'login';
  $('auth-switch-text').textContent = isLogin ? 'New to Skynet?' : 'Already have an account?';
  $('auth-switch').textContent = isLogin ? 'Create one' : 'Log in';
  $('auth-feedback').textContent = '';
  $('auth-feedback').className = 'message';
  resetReveals();
}

function focusAuth() {
  $('auth-' + AUTH_VIEWS[authView].fields[0]).focus();
}

function toView(view) {
  authView = view;
  renderAuth();
  focusAuth();
}

function openAuth(choice) {
  authView = AUTH_VIEWS[choice] ? choice : 'login';
  for (const field of AUTH_FIELDS) $('auth-' + field).value = '';
  renderAuth();
  focusAuth();
}

function authError(message) {
  $('auth-feedback').textContent = message;
  $('auth-feedback').className = 'message down';
}

async function postAuth(path, data) {
  const response = await fetch('/api/auth/' + path, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Something went wrong. Please try again.');
  return result;
}

async function submitAuth(event) {
  event.preventDefault();
  const email = $('auth-email').value.trim();
  const password = $('auth-password').value;
  const confirm = $('auth-confirm').value;
  $('auth-submit').disabled = true;
  try {
    if (authView === 'login') {
      await postAuth('login', {email, password});
    } else {
      if (password !== confirm) throw new Error('Passwords do not match.');
      await postAuth('signup', {email, password, confirm});
    }
    location.reload();
  } catch (error) {
    authError(error.message);
    $('auth-submit').disabled = false;
  }
}

function toggleReveal(button) {
  const input = $(button.dataset.reveal);
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  button.textContent = show ? 'Hide' : 'Show';
  button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  button.classList.toggle('on', show);
}

async function signOut() {
  if (signoutUrl) { window.top.location.href = signoutUrl; return; }
  try { await fetch('/api/auth/logout', {method:'POST'}); } catch {}
  location.reload();
}

function wire() {
  document.addEventListener('click',event => {
    const button = event.target.closest('button');
    if (!button || !ready) return;
    if (button.dataset.market && !submitting) chooseMarket(button.dataset.market);
    if (button.dataset.category) {
      category = button.dataset.category;
      all('[data-category]').forEach(entry => stateButton(entry,entry === button));
      renderWatch();
    }
    if (button.dataset.interval) {
      interval = Number(button.dataset.interval);
      renderMarket();
      loadChart();
    }
    if (button.dataset.orderType) {
      orderType = button.dataset.orderType;
      all('[data-order-type]').forEach(entry => stateButton(entry,entry === button));
      const value = quote(selected());
      if (orderType !== 'market' && !$('trigger').value && value) $('trigger').value = value.price.toFixed(selected().digits);
      message(orderType === 'market' ? 'Orders fill at live market prices.' : 'Fills when the reference price reaches your condition.');
      renderOrder();
    }
    if (button.dataset.orders) {
      ordersView = button.dataset.orders;
      all('[data-orders]').forEach(entry => stateButton(entry,entry === button));
      renderOrders();
    }
    if (button.dataset.cancel) {
      changeAccount(current => cancelOrder(current,button.dataset.cancel)).then(renderPrices).catch(error => message(error.message,'down'));
    }
    if (button.dataset.close) closePosition(button.dataset.close);
    if (button.dataset.fund) openFunding(button.dataset.fund);
    if (button.dataset.fundSize) {
      const raw = button.dataset.fundSize;
      $('funding-amount').value = raw === 'max' ? (Math.min(availableCash(account),100000000) / 100).toFixed(2) : raw;
    }
    if (button.dataset.side) {
      side = button.dataset.side;
      useMax = false;
      all('[data-side]').forEach(entry => stateButton(entry,entry === button));
      message(side === 'sell' ? 'Sell from your open position.' : 'Orders fill at live market prices.');
      renderOrder();
    }
    if (button.dataset.amount) {
      useMax = button.dataset.amount === 'max';
      if (!useMax) $('amount').value = button.dataset.amount;
      renderOrder();
    }
    if (button.dataset.portfolio) {
      portfolioView = button.dataset.portfolio;
      all('[data-portfolio]').forEach(entry => stateButton(entry,entry === button));
      renderPortfolio();
    }
    if (button.dataset.nav) {
      all('[data-nav]').forEach(entry => entry.classList.toggle('active',entry === button));
      if (button.dataset.nav === 'markets') window.scrollTo({top:0,behavior:'smooth'});
      else $(button.dataset.nav).scrollIntoView({behavior:'smooth'});
    }
  });
  $('auth-switch').addEventListener('click',() => toView(authView === 'login' ? 'signup' : 'login'));
  all('.reveal').forEach(button => button.addEventListener('click',() => toggleReveal(button)));
  $('auth-form').addEventListener('submit',submitAuth);
  $('account-signout').addEventListener('click',signOut);
  $('search').addEventListener('input',renderWatch);
  $('amount').addEventListener('input',() => {useMax = false; renderOrder();});
  $('trigger').addEventListener('input',renderOrder);
  $('trade-form').addEventListener('submit',placeTrade);
  $('funding-form').addEventListener('submit',submitFunding);
  $('fund-close').addEventListener('click',() => {if (!fundingSubmitting) $('funding-dialog').close();});
  $('fund-back').addEventListener('click',resetFundingReview);
  $('funding-dialog').addEventListener('cancel',event => {if (fundingSubmitting) event.preventDefault();});
  $('star-symbol').addEventListener('click',() => {
    if (starred.has(marketId)) starred.delete(marketId);
    else starred.add(marketId);
    saveStorage((scope ? 'skynet-paper.v1.' + scope : 'skynet-paper.v1.guest') + '.stars',[...starred]);
    renderMarket();
    renderWatch();
  });
  $('only-starred').addEventListener('click',event => {
    starredOnly = !starredOnly;
    stateButton(event.currentTarget,starredOnly);
    event.currentTarget.textContent = starredOnly ? '★' : '☆';
    renderWatch();
  });
  $('chart-type').addEventListener('click',event => {
    chartStyle = chartStyle === 'candles' ? 'line' : 'candles';
    const button = event.currentTarget;
    stateButton(button,chartStyle === 'line');
    button.title = chartStyle === 'line' ? 'Switch to candlesticks' : 'Switch to line chart';
    button.setAttribute('aria-label',button.title);
    drawChart();
  });
  const canvas = $('chart');
  canvas.addEventListener('pointermove',event => {
    const bounds = canvas.getBoundingClientRect();
    chartPointer = {x:event.clientX - bounds.left,y:event.clientY - bounds.top};
    drawChart();
  });
  canvas.addEventListener('pointerleave',() => {chartPointer = null; drawChart();});
  new ResizeObserver(drawChart).observe(canvas);
  window.addEventListener('storage',event => {
    if (event.key === accountKey()) {
      account = getStorage(accountKey(),freshAccount());
      renderPrices();
    }
  });
}

async function start() {
  try {
    const bootstrap = await request('/api/bootstrap');
    authed = Boolean(bootstrap.authenticated);
    scope = bootstrap.scope || '';
    signoutUrl = bootstrap.signOut || null;
    instruments = bootstrap.instruments;
    customHistoryEnabled = bootstrap.customHistory;
    mode = bootstrap.defaultMode ?? 'live';
    wire();
    ready = true;
    if (!authed) {
      showGate();
      return;
    }
    hideGate();
    $('instrument-count').textContent = String(instruments.length);
    applyAuthUi(bootstrap.name);
    const starsKey = scope ? 'skynet-paper.v1.' + scope + '.stars' : 'skynet-paper.v1.guest.stars';
    starred = new Set(getStorage(starsKey,['BTC','EUR','XAU']));
    account = getStorage(accountKey(),freshAccount());
    renderMarket();
    renderPrices();
    loadChart();
    if (mode === 'live') await updateQuotes();
    if (mode === 'live') { connectPriceSocket(); startLiveFlush(); }
    setInterval(() => {if (!document.hidden && mode === 'live') updateQuotes();},5000);
    setInterval(() => {
      if (document.hidden || mode !== 'sample') return;
      renderPrices();
      loadChart({refresh:true});
      checkOrders();
    },5000);
    setInterval(() => {if (!document.hidden && mode === 'live' && (selected().pair || customHistoryEnabled)) loadChart({refresh:true});},60000);
    // Keep order fills in step with real-time ticks (not just the 5s poll).
    setInterval(() => {if (!document.hidden && mode === 'live') checkOrders();},2000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && mode === 'live' && !priceSocket) connectPriceSocket();
    });
  } catch (error) {
    showGate();
    authError(error.message || 'Unable to load. Please try again.');
  }
}
start();
