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
let view = 'trade';
let dockView = 'positions';
let historyView = 'trades';
let marketsCategory = 'All';
let palette = {};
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
let review = null;
let authed = false;
let ready = false;
let signoutUrl = null;
let account = freshAccount();
const observations = new Map();
// Real-time crypto price socket (Kraken WebSocket v2) state.
const socketTick = new Map();
let quotesAt = 0;
// How long the review popup shows an order being placed. The fill uses the
// price at the end of this wait.
const PROCESSING_MS = 3000;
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
function icon(name) {
  return '<svg class="icon"><use href="#i-' + name + '"/></svg>';
}
function setText(target,value) {
  if (target.textContent !== value) target.textContent = value;
}
// Every element with data-fig="name" shows the same account figure.
function figure(name,value,style='') {
  for (const target of all('[data-fig="' + name + '"]')) {
    setText(target,value);
    target.className = style;
  }
}
function signedDollars(cents) {
  return cents == null ? '—' : (cents > 0 ? '+' : '') + dollars(cents);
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
const orderHint = () => orderType === 'market' ? 'Orders fill at live market prices.' : 'Fills when the reference price reaches your condition.';

// Toasts: tone is up (done), info (waiting or ended) or down (failed).
const toastIcons = {up:'check',info:'clock',down:'alert'};
function dismissToast(toast) {
  clearTimeout(toast.timer);
  toast.remove();
  const stack = $('toasts');
  if (!stack.children.length && stack.matches(':popover-open')) stack.hidePopover();
}
function notify(tone,title,text='') {
  const stack = $('toasts');
  if (!stack.showPopover) return;
  // A repeat of the same news replaces the earlier toast.
  const key = tone + title + text;
  for (const entry of [...stack.children]) if (entry.key === key) dismissToast(entry);
  while (stack.children.length >= 3) dismissToast(stack.firstElementChild);
  const toast = document.createElement('div');
  toast.key = key;
  toast.className = 'toast';
  toast.dataset.tone = tone;
  toast.setAttribute('role',tone === 'down' ? 'alert' : 'status');
  toast.innerHTML = '<span class="toast-icon">' + icon(toastIcons[tone]) + '</span><div><p class="toast-title"></p><p class="toast-text"></p></div><button class="toast-close" type="button" aria-label="Dismiss">' + icon('x') + '</button>';
  toast.querySelector('.toast-title').textContent = title;
  toast.querySelector('.toast-text').textContent = text;
  const wait = () => {
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => dismissToast(toast),tone === 'down' ? 8000 : 5000);
  };
  toast.querySelector('button').addEventListener('click',() => dismissToast(toast));
  toast.addEventListener('pointerenter',() => clearTimeout(toast.timer));
  toast.addEventListener('pointerleave',wait);
  // Reopen the popover so it sits above a dialog opened since.
  if (stack.matches(':popover-open')) stack.hidePopover();
  stack.append(toast);
  stack.showPopover();
  wait();
}
function notifyOrder(order) {
  const item = instruments.find(entry => entry.id === order.id);
  const name = orderTypes[order.type] + ' ' + order.side;
  if (order.status === 'Filled') {
    notify('up',(order.side === 'buy' ? 'Bought ' : 'Sold ') + item.symbol,qty.format(order.units) + ' ' + item.id + ' at ' + numberPrice(item,order.fillPrice) + ' · ' + dollars(order.amount));
  } else if (order.status === 'Open') {
    notify('info',name + ' order placed',item.symbol + ' · waiting for ' + numberPrice(item,order.trigger));
  } else notify('info','Order ' + order.status.toLowerCase(),item.symbol + ' · ' + name + ' at ' + numberPrice(item,order.trigger));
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


function matches(item,group,query) {
  return (group === 'All' || group === item.category) &&
    [item.symbol,item.name,item.category].some(value => value.toLowerCase().includes(query));
}
function pickButton(item) {
  return '<button type="button" class="wl-pick" data-market="' + item.id + '"><b>' + item.symbol + '</b><small>' + item.name + '</small></button>';
}
function starButton(item) {
  return '<button type="button" class="star" data-star="' + item.id + '" aria-label="Favourite ' + item.symbol + '">' + icon('star') + '</button>';
}
// Rows are built once per list and then updated in place on every tick.
function fillRows(target,items,build,emptyMarkup) {
  const ids = items.map(item => item.id).join(',');
  if (target.dataset.ids !== ids) {
    target.dataset.ids = ids;
    target.innerHTML = items.length ? items.map(build).join('') : emptyMarkup;
  }
  if (!items.length) return;
  for (const [index,row] of [...target.children].entries()) {
    const item = items[index];
    const value = quote(item);
    row.classList.toggle('is-selected',item.id === marketId);
    setText(row.querySelector('.px'),quoteLabel(item,value));
    const change = row.querySelector('.chg');
    setText(change,value?.change == null ? '—' : signedPercent(value.change));
    change.className = 'chg ' + tone(value?.change);
    row.querySelector('.star').setAttribute('aria-pressed',String(starred.has(item.id)));
    const session = row.querySelector('.session');
    if (session) setText(session,sessionLabel(item,value));
  }
}
function sessionLabel(item,value) {
  return value ? {live:'Open',closed:'Market closed',stale:'Last quote',sample:'Sample data'}[value.feed] : unavailableLabel(item);
}

function renderWatch() {
  const query = $('search').value.trim().toLowerCase();
  const visible = instruments.filter(item => matches(item,category,query) && (!starredOnly || starred.has(item.id)));
  fillRows($('watch-rows'),visible,item => '<div class="wl-row">' + pickButton(item) +
    '<span class="px"></span><span class="chg"></span>' + starButton(item) + '</div>',emptyState('No matching instruments','Try another search or category.'));
  const live = visible.filter(item => canFill(quote(item))).length;
  setText($('watch-count'),visible.length + ' instruments · ' + live + (mode === 'sample' ? ' quoted' : ' live'));
  if (view === 'markets') renderMarkets();
}

function renderMarkets() {
  const query = $('markets-search').value.trim().toLowerCase();
  fillRows($('markets-rows'),instruments.filter(item => matches(item,marketsCategory,query)),item => '<tr><td>' + pickButton(item) +
    '</td><td class="r"><span class="px"></span></td><td class="r"><span class="chg"></span></td><td class="hide-sm muted">' + item.category +
    '</td><td class="hide-sm muted session"></td><td class="r">' + starButton(item) + '</td></tr>',
    '<tr><td colspan="6">' + emptyState('No matching instruments','Try another search or class.') + '</td></tr>');
}

function renderQuote() {
  renderReview();
  const item = selected();
  const value = quote(item);
  const liveCount = instruments.filter(entry => canFill(quote(entry))).length;
  const feedText = mode === 'sample' ? 'Sample data' : liveCount ? liveCount + ' live markets' :
    feedError ? 'Market data unavailable' : feedChecked ? 'No fresh quotes' : 'Connecting';
  for (const target of all('[data-feed]')) {
    target.dataset.tone = mode === 'live' && liveCount ? 'live' : 'wait';
    setText(target,feedText);
  }
  const price = quoteLabel(item,value);
  setText($('selected-price'),price);
  for (const target of all('[data-price]')) setText(target,price);
  const change = $('selected-change');
  setText(change,value?.change == null ? '—' : signedPercent(value.change));
  change.className = tone(value?.change);
  const status = $('selected-status');
  status.dataset.tone = value?.feed === 'live' ? 'live' : value?.feed === 'closed' ? 'closed' : 'wait';
  setText(status,value ? value.feed === 'live' ? 'Online' : sessionLabel(item,value) : feedChecked ? unavailableLabel(item) : 'Connecting');
  setText($('chart-time'),value?.time ? 'Quote ' + utc.format(value.time) + ' UTC' : '');
}

function renderMarket() {
  const item = selected();
  $('selected-symbol').textContent = item.symbol;
  $('selected-tag').textContent = item.category;
  $('selected-name').textContent = item.name;
  $('ticket-symbol').textContent = item.symbol;
  $('ticket-name').textContent = item.name;
  const star = $('star-symbol');
  const marked = starred.has(item.id);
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
  const after = Number.isFinite(amount) ? side === 'buy' ? spendable - amount : spendable + amount : null;
  $('order-after').textContent = after == null ? '—' : dollars(after);
  $('order-after').className = after < 0 ? 'down' : '';
  const button = $('trade-button');
  button.textContent = (conditional ? 'Place ' + side + ' ' + orderType : (side === 'buy' ? 'Buy ' : 'Sell ') + item.symbol) +
    (amount > 0 ? ' · ' + dollars(amount) : '');
  button.classList.toggle('buy',side === 'buy');
  button.classList.toggle('sell',side === 'sell');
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
    const value = quote(item);
    return {item, position, value, worth:value ? Math.round(position.units * value.price * 100) : null};
  });
  const valued = rows.every(row => row.value);
  const worth = valued ? rows.reduce((sum,row) => sum + row.worth, 0) : null;
  const invested = rows.reduce((sum,row) => sum + row.position.cost, 0);
  const equity = valued ? account.cash + worth : null;
  const difference = valued ? equity - startingCash - account.netFunding : null;
  const open = valued ? worth - invested : null;
  const share = valued && equity > 0 ? worth / equity * 100 : null;
  figure('equity',equity == null ? '—' : dollars(equity));
  figure('invested',dollars(invested));
  figure('cash',dollars(account.cash));
  figure('available',dollars(availableCash(account)));
  figure('reserved',dollars(account.cash - availableCash(account)));
  figure('pnl',signedDollars(difference),tone(difference));
  figure('open-pnl',signedDollars(open),tone(open));
  figure('invested-share',share == null ? '—' : share.toFixed(1) + '%');
  for (const bar of all('[data-gauge]')) bar.style.width = Math.min(100,share ?? 0) + '%';
  for (const target of all('[data-count="positions"]')) setText(target,String(entries.length));
  const content = rows.length ? table(['Instrument','>Quantity','>Avg. entry','>Price','>Market value','>Open P&L','>'],rows.map(({item,position,value,worth}) => {
    const profit = worth == null ? null : worth - position.cost;
    const close = canFill(value)
      ? '<button type="button" class="table-action" data-close="' + item.id + '" aria-label="Close ' + item.symbol + ' position">Close</button>'
      : '<span class="status-text">No quote</span>';
    return [symbolLink(item),qty.format(position.units),numberPrice(item,position.cost / 100 / position.units),quoteLabel(item,value),
      worth == null ? '—' : dollars(worth),'<span class="' + tone(profit) + '">' + signedDollars(profit) + '</span>',close];
  })) : emptyState('No open positions','Your positions appear here after your first trade.');
  updateMarkup($('portfolio-detail'),content);
  if (dockView === 'positions') updateMarkup($('dock-detail'),content);
  renderHistory();
}

function tradesTable() {
  return account.trades.length ? table(['Instrument','Side','>Quantity','>Fill price','>Value','>Realized P&L','>Time (UTC)'],account.trades.map(trade => {
    const item = instruments.find(entry => entry.id === trade.id);
    const realized = trade.side === 'sell' && trade.realized != null ? trade.realized : null;
    return [symbolLink(item),sideTag(trade.side) + (trade.closed ? ' <span class="tag">Closed</span>' : ''),qty.format(trade.units),numberPrice(item,trade.price),
      dollars(trade.value),'<span class="' + tone(realized) + '">' + signedDollars(realized) + '</span>',stamp(trade.time)];
  })) : emptyState('No trades yet','Completed trades and closed positions appear here.');
}
function renderHistory() {
  updateMarkup($('history-detail'),historyView === 'trades' ? tradesTable() : ordersTable(account.orders,emptyState('No orders yet','Every order you place appears here.')));
  if (dockView === 'history') updateMarkup($('dock-detail'),tradesTable());
}
function stamp(time) {
  return dateLabel.format(time) + ' ' + utc.format(time);
}
function symbolLink(item) {
  return '<button type="button" class="symbol-link" data-market="' + item.id + '">' + item.symbol + '</button>';
}
function sideTag(value) {
  return '<span class="tag tag-' + (value === 'buy' ? 'up' : 'down') + '">' + value + '</span>';
}
function emptyState(title,text) {
  return '<div class="empty"><b>' + title + '</b><span>' + text + '</span></div>';
}

// A header that starts with ">" right-aligns its column.
function table(headers, rows) {
  const align = headers.map(label => label.startsWith('>') ? ' class="r"' : '');
  return '<table><thead><tr>' + headers.map((label,index) => '<th scope="col"' + align[index] + '>' + label.replace(/^>/,'') + '</th>').join('') +
    '</tr></thead><tbody>' + rows.map(cells => '<tr>' + cells.map((cell,index) => '<td' + align[index] + '>' + cell + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
}

function renderPrices() {
  renderWatch(); renderQuote(); renderOrder(); renderPortfolio(); renderOrders(); renderFunds();
}

function ordersTable(orders,emptyMarkup) {
  return orders.length ? table(['Instrument','Side','Type','>Trigger','>Order value','Status','>'],orders.slice(0,300).map(order => {
    const item = instruments.find(entry => entry.id === order.id);
    const value = order.status === 'Filled' ? order.amount : order.side === 'buy' ? order.budget : Math.round(order.units * order.trigger * 100);
    const details = order.type === 'market' ? 'Market' : orderTypes[order.type] + ' · ' + order.tif;
    const action = order.status === 'Open' ? '<button type="button" class="table-action" data-cancel="' + order.reference + '" aria-label="Cancel ' + item.symbol + ' ' + order.type + ' order">Cancel</button>' : '';
    return [symbolLink(item),sideTag(order.side),details,numberPrice(item,order.trigger),dollars(value),
      '<span class="status-text ' + order.status.toLowerCase() + '">' + order.status + '</span>',action];
  })) : emptyMarkup;
}
function renderOrders() {
  const open = account.orders.filter(order => order.status === 'Open');
  for (const target of all('[data-count="orders"]')) setText(target,String(open.length));
  const content = ordersTable(open,emptyState('No working orders','Place a limit or stop order to wait for a target price.'));
  updateMarkup($('orders-detail'),content);
  if (dockView === 'orders') updateMarkup($('dock-detail'),content);
}

function renderFunds() {
  const total = (direction) => account.funding.reduce((sum,item) => sum + (item.direction === direction ? item.amount : 0),0);
  figure('deposits',dollars(total('deposit')));
  figure('withdrawals',dollars(total('withdrawal')));
  const rows = account.funding;
  const content = rows.length ? table(['Reference','Type','Method','>Amount','Status','>Time (UTC)'],rows.slice(0,300).map(item =>
    [item.reference,item.direction === 'deposit' ? 'Deposit' : 'Withdrawal',item.method,dollars(item.amount),
      '<span class="status-text completed">' + item.status + '</span>',stamp(item.time)]
  )) : emptyState('No transactions yet','Your simulated deposits and withdrawals appear here.');
  updateMarkup($('funds-detail'),content);
  if (dockView === 'funds') updateMarkup($('dock-detail'),content);
}
function updateMarkup(target,content) {
  // Never swap a table while one of its buttons is being pressed.
  if (target.savedHtml === content || target.matches(':active')) return;
  const focused = target.contains(document.activeElement) ? {...document.activeElement.dataset} : {};
  target.savedHtml = content;
  target.innerHTML = content;
  const [key] = Object.keys(focused);
  if (key) [...target.querySelectorAll('[data-' + key + ']')].find(entry => entry.dataset[key] === focused[key])?.focus({preventScroll:true});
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
    const changed = [];
    const settled = await changeAccount(current => {
      const open = current.orders.filter(order => order.status === 'Open');
      const result = settleOrders(current,id => quote(instruments.find(item => item.id === id)));
      changed.push(...open.filter(order => order.status !== 'Open'));
      return result;
    },{save:false});
    if (settled) {
      renderPrices();
      changed.forEach(notifyOrder);
    }
  } catch (error) {
    notify('down','Orders could not be updated',error.message);
  }
}

// A live price from the socket or a recent poll can fill an order at once;
// anything older is refreshed first.
function priceIsFresh(item) {
  if (mode !== 'live') return true;
  return canFill(quote(item)) && (socketTick.get(item.id) > Date.now() - 15000 || quotesAt > Date.now() - 10000);
}

async function updateQuotes() {
  try {
    const latest = await request('/api/quotes');
    quotesAt = Date.now();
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
  let lastPortfolio = 0;
  const loop = (now) => {
    if (liveDirty && !document.hidden && mode === 'live' && now - last >= 120) {
      last = now;
      liveDirty = false;
      renderWatch();
      renderQuote();
      renderOrder();
      drawChart();
      if (now - lastPortfolio >= 1000) {
        lastPortfolio = now;
        renderPortfolio();
      }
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
  ctx.font = '500 12px ' + palette.font;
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
    stroke(ctx,left,at,right,at,palette.grid);
    if (hasData) {
      ctx.fillStyle = palette.text;
      ctx.fillText(numberPrice(item,ceiling - (ceiling - floor) * row / rowCount),right + 6,at);
    }
  }
  const labels = width < 560 ? 4 : 6;
  for (let column = 0; column < labels; column++) {
    const index = Math.floor((bars.length - 1) * column / (labels - 1));
    const at = hasData ? x(index) : left + (right - left) * column / (labels - 1);
    stroke(ctx,at,top,at,bottom,palette.grid);
    if (hasData) {
      const formatter = interval >= 240 && (item.pair || chartProvider || mode === 'sample') ? dateLabel : utc;
      const label = formatter.format(bars[index][0] * 1000);
      ctx.fillStyle = palette.text;
      ctx.fillText(label,Math.min(right - 26,Math.max(left,at - 14)),bottom + 15);
    }
  }
  if (!hasData) return;
  if (chartStyle === 'line' || (!item.pair && !chartProvider && mode === 'live')) {
    const gradient = ctx.createLinearGradient(0,top,0,bottom);
    gradient.addColorStop(0,palette.line + '44');
    gradient.addColorStop(1,palette.line + '00');
    ctx.beginPath();
    bars.forEach((row,index) => index ? ctx.lineTo(x(index),y(row[4])) : ctx.moveTo(x(index),y(row[4])));
    ctx.strokeStyle = palette.line;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineTo(x(bars.length - 1),bottom);
    ctx.lineTo(x(0),bottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
  } else {
    bars.forEach(([,open,high,low,close],index) => {
      const color = close >= open ? palette.up : palette.down;
      const candleWidth = Math.min(10,Math.max(2,stride * .62));
      stroke(ctx,x(index),y(high),x(index),y(low),color);
      ctx.fillStyle = color;
      ctx.fillRect(x(index) - candleWidth / 2,Math.min(y(open),y(close)),candleWidth,Math.max(1,Math.abs(y(open) - y(close))));
    });
  }
  const last = bars.at(-1)[4];
  const lastY = y(last);
  ctx.setLineDash([4,4]);
  stroke(ctx,left,lastY,right,lastY,palette.text);
  ctx.setLineDash([]);
  const label = numberPrice(item,last);
  ctx.fillStyle = palette.line;
  ctx.fillRect(right + 2,lastY - 9,ctx.measureText(label).width + 12,18);
  ctx.fillStyle = palette.panel;
  ctx.fillText(label,right + 8,lastY+.5);
  const tooltip = $('chart-tip');
  if (chartPointer && chartPointer.x >= left && chartPointer.x < right && chartPointer.y >= top && chartPointer.y < bottom) {
    const index = Math.min(bars.length-1,Math.floor((chartPointer.x-left)/stride));
    const [time,open,high,low,close] = bars[index];
    const at = x(index);
    ctx.setLineDash([3,4]);
    stroke(ctx,at,top,at,bottom,palette.text);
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

// The canvas uses the same colours as the page, so read them from the theme.
function readPalette() {
  const style = getComputedStyle(document.documentElement);
  const read = (name) => style.getPropertyValue(name).trim();
  palette = {up:read('--up'),down:read('--down'),grid:read('--chart-grid'),text:read('--tx-3'),line:read('--accent-tx'),panel:read('--panel'),font:read('--f-num')};
}
function themePreference() {
  try { return localStorage.getItem('skynet-theme') || 'system'; }
  catch { return 'system'; }
}
function applyTheme(pref) {
  const device = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = ['dark','light'].includes(pref) ? pref : device;
  all('[data-theme-pref]').forEach(entry => stateButton(entry,entry.dataset.themePref === pref));
  readPalette();
  drawChart();
}

const VIEWS = ['trade','markets','portfolio','history','funds'];
function showView(next,{push=true}={}) {
  view = VIEWS.includes(next) ? next : 'trade';
  $('app').dataset.view = view;
  for (const name of VIEWS) $('view-' + name).hidden = name !== view;
  for (const button of all('.nav [data-nav]')) {
    if (button.dataset.nav === view) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  if (push && location.hash.slice(1) !== view) history.pushState(null,'','#' + view);
  openPanel(null);
  if (view === 'markets') renderMarkets();
  if (view === 'trade') drawChart();
}
// Narrow screens: the market list and the ticket slide over the chart.
function openPanel(name) {
  if (name) $('view-trade').dataset.open = name;
  else delete $('view-trade').dataset.open;
}
function toggleMenu(open) {
  $('profile-menu').hidden = !open;
  $('avatar').setAttribute('aria-expanded',String(open));
}
function applyPanels() {
  const hidden = getStorage('skynet-hidden-panels',[]);
  for (const button of all('[data-toggle-panel]')) {
    const off = hidden.includes(button.dataset.togglePanel);
    stateButton(button,!off);
    $('view-trade').classList.toggle('no-' + button.dataset.togglePanel,off);
  }
}
function togglePanel(name) {
  const hidden = getStorage('skynet-hidden-panels',[]);
  saveStorage('skynet-hidden-panels',hidden.includes(name) ? hidden.filter(entry => entry !== name) : [...hidden,name]);
  applyPanels();
}
function setSide(value) {
  side = value;
  useMax = false;
  all('[data-side]').forEach(entry => stateButton(entry,entry.dataset.side === side));
  message(side === 'sell' ? 'Sell from your open position.' : 'Orders fill at live market prices.');
  renderOrder();
}
function toggleStar(id) {
  if (starred.has(id)) starred.delete(id);
  else starred.add(id);
  saveStorage((scope ? 'skynet-paper.v1.' + scope : 'skynet-paper.v1.guest') + '.stars',[...starred]);
  renderMarket();
  renderWatch();
}
function renderClock() {
  for (const target of all('[data-clock]')) setText(target,utc.format(Date.now()) + ' UTC');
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

// Every order is reviewed in a popup before it is sent. The draft is fixed
// when the popup opens; only the price it shows keeps moving.
function openReview(draft,{closing=false}={}) {
  review = {draft,closing};
  const item = instruments.find(entry => entry.id === draft.id);
  $('review-title').textContent = closing ? 'Close position' : 'Review ' + draft.side + ' order';
  $('review-intro').textContent = item.symbol + ' · ' + orderTypes[draft.type] + ' order';
  $('review-error').textContent = '';
  $('review-confirm').className = 'btn ' + draft.side;
  renderReview();
  $('review-dialog').showModal();
  $('review-confirm').focus();
}
function closeReview() {
  if (submitting) return;
  review = null;
  $('review-dialog').close();
}
function renderReview() {
  if (!review) return;
  const {draft,closing} = review;
  const item = instruments.find(entry => entry.id === draft.id);
  const value = quote(item);
  const market = draft.type === 'market';
  const basis = market ? value?.price : draft.trigger;
  const whole = draft.max && draft.side === 'sell';
  const units = whole ? availableUnits(account,draft.id) : basis > 0 ? draft.amount / 100 / basis : null;
  const worth = whole ? basis > 0 ? Math.round(units * basis * 100) : null : draft.amount;
  const position = account.positions[draft.id];
  const profit = closing && worth != null && position ? worth - Math.round(position.cost * units / position.units) : null;
  const rows = [
    ['Instrument',item.symbol + ' · ' + item.name],
    ['Side',sideTag(draft.side)],
    ['Order type',orderTypes[draft.type]],
    !market && [draft.type === 'limit' ? 'Limit price' : 'Stop price',numberPrice(item,draft.trigger)],
    !market && ['Time in force',draft.tif === 'day' ? 'End of day (UTC)' : 'Good till cancelled'],
    [market ? 'Price' : 'Current price',quoteLabel(item,value)],
    [market ? 'Estimated quantity' : 'Quantity',units == null ? '—' : qty.format(units) + ' ' + item.id],
    [draft.side === 'buy' ? 'Total cost' : 'Estimated proceeds',worth == null ? '—' : dollars(worth)],
    closing && ['Estimated P&L','<span class="' + tone(profit) + '">' + signedDollars(profit) + '</span>'],
    draft.side === 'buy' && ['Available cash after',dollars(availableCash(account) - draft.amount)],
  ].filter(Boolean);
  updateMarkup($('review-rows'),rows.map(([label,text]) => '<div><dt>' + label + '</dt><dd>' + text + '</dd></div>').join(''));
  $('review-confirm').disabled = submitting || (market && !canFill(value));
  $('review-confirm').classList.toggle('busy',submitting);
  $('review-cancel').disabled = $('review-close').disabled = submitting;
  $('review-confirm').textContent = submitting ? (closing ? 'Closing position…' : 'Placing order…') : closing ? 'Close position' : 'Confirm ' + draft.side;
}
async function confirmReview() {
  if (!review || submitting) return;
  $('review-error').textContent = '';
  const {draft,closing} = review;
  const error = closing ? await closePosition(draft.id) : await sendTrade(draft);
  if (error) {
    $('review-error').textContent = 'Order not placed. ' + error;
    renderReview();
  } else closeReview();
}

function placeTrade(event) {
  event.preventDefault();
  if (submitting) return;
  if (!$('trade-form').reportValidity()) return;
  const item = selected();
  if (mode === 'live' && sampleOnly(item)) return;
  const draft = {id:item.id,side,type:orderType,trigger:priceInput(),tif:$('time-in-force').value,max:useMax,amount:cashAmount()};
  openReview(draft);
}

// Returns an error message, or null once the order is placed.
async function sendTrade(draft) {
  const item = instruments.find(entry => entry.id === draft.id);
  let failure = null;
  submitting = true;
  renderOrder();
  renderReview();
  const controls = [$('amount'),$('trigger'),$('time-in-force'),...all('[data-amount],[data-side],[data-order-type],[data-step]')];
  controls.forEach(control => control.disabled = true);
  try {
    await new Promise(resolve => setTimeout(resolve,PROCESSING_MS));
    if (!priceIsFresh(item)) await updateQuotes();
    const fill = quote(item);
    const order = await changeAccount(current => placeOrder(current,draft,fill));
    message(orderHint());
    notifyOrder(order);
    useMax = false;
    openPanel(null);
  } catch (error) {
    failure = error.message;
    message(failure,'down');
  } finally {
    submitting = false;
    controls.forEach(control => control.disabled = false);
    renderPrices();
  }
  return failure;
}

// Exit an entire open position at market in one step, so it leaves open
// positions and moves to trade history (fully closed, no dust left behind).
async function closePosition(id) {
  const item = instruments.find(entry => entry.id === id);
  let failure = null;
  submitting = true;
  renderReview();
  try {
    await new Promise(resolve => setTimeout(resolve,PROCESSING_MS));
    if (!priceIsFresh(item)) await updateQuotes();
    const fill = quote(item);
    if (!canFill(fill)) throw new Error('A live price is needed to close ' + item.symbol + '.');
    const order = await changeAccount(current => placeOrder(current,{id,side:'sell',type:'market',max:true,amount:0,trigger:0,tif:'gtc'},fill));
    notify('up',item.symbol + ' position closed',qty.format(order.units) + ' ' + item.id + ' at ' + numberPrice(item,order.fillPrice) + ' · ' + dollars(order.amount) + ' returned to cash');
  } catch (error) {
    failure = error.message;
    message(failure,'down');
  } finally {
    submitting = false;
    renderPrices();
  }
  return failure;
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
    $('funding-dialog').close();
    notify('up',(movement.direction === 'deposit' ? 'Deposit' : 'Withdrawal') + ' completed',dollars(movement.amount) + ' · ' + movement.method + ' · ' + movement.reference);
    renderPrices();
  } catch (error) {
    resetFundingReview();
    fundMessage(error.message,'down');
  } finally {
    fundingSubmitting = false;
  }
}

// MetaMask, through the provider it adds to the page. Read-only: Skynet asks
// for the address, network and balance, never for a signature or a payment.
const wallet = {provider:null,address:null,linked:null,chain:null,balance:null,busy:false,read:0};
const chains = {
  '0x1':['Ethereum','ETH'],'0x38':['BNB Chain','BNB'],'0x89':['Polygon','POL'],'0xa':['Optimism','ETH'],
  '0xa4b1':['Arbitrum One','ETH'],'0x2105':['Base','ETH'],'0xa86a':['Avalanche','AVAX'],'0xe708':['Linea','ETH'],
  '0xaa36a7':['Sepolia testnet','ETH'],
};
const walletKey = () => 'skynet-paper.v1.' + scope + '.wallet';
const shortAddress = address => address.slice(0,6) + '…' + address.slice(-4);
function coinAmount(wei) {
  const digits = BigInt(wei).toString().padStart(19,'0');
  const fraction = digits.slice(-18);
  const shown = fraction.slice(0,6).replace(/0+$/,'');
  if (!shown && BigInt(wei) > 0n && /^0+$/.test(digits.slice(0,-18))) return '<0.000001';
  return digits.slice(0,-18).replace(/\B(?=(\d{3})+$)/g,',') + (shown ? '.' + shown : '');
}
function useProvider(provider) {
  if (wallet.provider || !provider) return;
  wallet.provider = provider;
  walletMessage('');
  provider.on?.('accountsChanged',accounts => {
    if (!authed) {
      wallet.linked = accounts[0] || null;
      renderWallet();
      return;
    }
    if (!wallet.address) return;
    if (accounts[0]) {
      setWallet(accounts[0]);
      notify('info','Wallet account changed',shortAddress(accounts[0]));
    } else {
      setWallet(null);
      notify('info','Wallet disconnected','MetaMask is no longer sharing an account.');
    }
  });
  provider.on?.('chainChanged',() => {if (wallet.address) readWallet();});
  renderWallet();
  // eth_accounts never opens MetaMask. On the login card it shows a wallet that
  // is already linked; after signing in it reconnects quietly.
  if (!authed) {
    provider.request({method:'eth_accounts'}).then(accounts => {
      wallet.linked = accounts[0] || null;
      renderWallet();
    }).catch(() => {});
    return;
  }
  if (getStorage(walletKey(),false)) provider.request({method:'eth_accounts'}).then(accounts => {
    if (accounts[0] && !wallet.address) setWallet(accounts[0]);
  }).catch(() => {});
}
function findWallet() {
  // Several wallets can be installed: take the one that announces itself as MetaMask.
  window.addEventListener('eip6963:announceProvider',event => {
    if (/^io\.metamask(\.|$)/.test(event.detail?.info?.rdns)) useProvider(event.detail.provider);
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  // MetaMask's phone browser and older versions only set window.ethereum.
  setTimeout(() => {if (window.ethereum?.isMetaMask) useProvider(window.ethereum);},400);
  renderWallet();
}
function setWallet(address) {
  wallet.address = address;
  wallet.chain = wallet.balance = null;
  saveStorage(walletKey(),Boolean(address));
  renderWallet();
  if (address) readWallet();
}
async function readWallet() {
  const read = ++wallet.read;
  const address = wallet.address;
  let chain = null;
  let balance = null;
  try {
    chain = await wallet.provider.request({method:'eth_chainId'});
    balance = await wallet.provider.request({method:'eth_getBalance',params:[address,'latest']});
  } catch { /* The card says the balance is unavailable. */ }
  if (read !== wallet.read || address !== wallet.address) return;
  wallet.chain = chain;
  wallet.balance = balance ?? 'unavailable';
  renderWallet();
}
async function connectWallet() {
  if (wallet.busy) return;
  if (!wallet.provider || wallet.address) {
    showView('funds');
    $('wallet-card').scrollIntoView({block:'nearest'});
    if (!wallet.provider) notify('info','MetaMask not found','Install MetaMask in this browser, then reload the page.');
    return;
  }
  wallet.busy = true;
  renderWallet();
  try {
    const [address] = await wallet.provider.request({method:'eth_requestAccounts'});
    if (!address) throw new Error('MetaMask did not share an account.');
    setWallet(address);
    notify('up','MetaMask connected',shortAddress(address));
  } catch (error) {
    if (error.code === 4001) notify('info','Connection cancelled','You declined the request in MetaMask.');
    else if (error.code === -32002) notify('info','MetaMask is waiting','Open MetaMask to finish the request.');
    else notify('down','MetaMask not connected',error.message || 'Please try again.');
  } finally {
    wallet.busy = false;
    renderWallet();
  }
}
// Withdraw the permission in MetaMask, where the version supports it, so the
// next sign-in asks which account to use. Never waits long for an answer.
async function unlinkWallet() {
  if (!wallet.provider) return;
  const revoke = wallet.provider.request({method:'wallet_revokePermissions',params:[{eth_accounts:{}}]}).catch(() => {});
  await Promise.race([revoke,new Promise(resolve => setTimeout(resolve,1500))]);
}
// The wallet is the account, so disconnecting it also signs out.
async function disconnectWallet() {
  setWallet(null);
  await unlinkWallet();
  await signOut();
}
async function disconnectLinked() {
  $('auth-disconnect').disabled = true;
  await unlinkWallet();
  wallet.linked = null;
  $('auth-disconnect').disabled = false;
  renderWallet();
  walletMessage('Wallet disconnected.');
}
function renderWallet() {
  const {provider,address,chain,balance,busy} = wallet;
  const [network,coin] = chains[chain] || [chain ? 'Chain ' + Number(chain) : '…',''];
  $('wallet-button').dataset.on = String(Boolean(address));
  $('wallet-button').disabled = busy;
  $('wallet-label').textContent = busy ? 'Connecting…' : address ? shortAddress(address) : 'Connect wallet';
  $('wallet-button').setAttribute('aria-label',address ? 'Wallet ' + shortAddress(address) : 'Connect wallet');
  $('wallet-status').textContent = address ? 'Connected' : 'Not connected';
  $('wallet-facts').hidden = !address;
  $('wallet-address').textContent = address || '';
  $('wallet-network').textContent = balance === 'unavailable' && !chain ? 'Unavailable' : network;
  $('wallet-balance').textContent = balance === 'unavailable' ? 'Unavailable' : balance ? (coinAmount(balance) + ' ' + coin).trim() : '…';
  $('wallet-note').textContent = provider ? 'View only. Skynet stays a paper account and never moves funds from your wallet.' : 'MetaMask was not found in this browser.';
  $('wallet-connect').hidden = !provider || Boolean(address);
  $('wallet-connect').disabled = busy;
  $('wallet-connect').textContent = busy ? 'Waiting for MetaMask…' : 'Connect MetaMask';
  $('wallet-copy').hidden = $('wallet-disconnect').hidden = !address;
  $('auth-metamask').hidden = !provider;
  if (!provider) walletMessage('MetaMask was not found in this browser.');
  $('auth-metamask').disabled = busy;
  $('auth-linked').hidden = !wallet.linked || busy;
  $('auth-linked-address').textContent = wallet.linked ? shortAddress(wallet.linked) : '';
  if (!busy) $('auth-metamask-label').textContent = 'Continue with MetaMask';
  const phone = /Android|iPhone|iPad/i.test(navigator.userAgent);
  for (const link of [$('wallet-install'),$('auth-install')]) {
    link.hidden = Boolean(provider);
    link.textContent = phone ? 'Open in MetaMask' : 'Install MetaMask';
    link.href = phone ? 'https://metamask.app.link/dapp/' + location.host + '/' : 'https://metamask.io/download/';
  }
}

function applyAuthUi(name) {
  const nameEl = $('account-name');
  const avatar = $('avatar');
  nameEl.textContent = name || 'Account';
  if (/^0x/.test(name)) avatar.innerHTML = icon('wallet');
  else avatar.textContent = (name?.[0] || 'S').toUpperCase();
}

function showGate() {
  document.documentElement.classList.remove('booting');
  document.body.classList.add('gated');
  renderWallet();
}

function hideGate() {
  document.documentElement.classList.remove('booting');
  document.body.classList.remove('gated');
}

function walletMessage(text,tone='') {
  $('auth-wallet-feedback').textContent = text;
  $('auth-wallet-feedback').className = 'message ' + tone;
}

// Sign in with MetaMask: pick an account, sign the server's message, done.
async function walletSignIn() {
  if (wallet.busy) return;
  const {provider} = wallet;
  const step = label => {$('auth-metamask-label').textContent = label;};
  wallet.busy = true;
  renderWallet();
  walletMessage('Continue in the MetaMask window.');
  try {
    step('Connecting…');
    const [address] = await provider.request({method:'eth_requestAccounts'});
    if (!address) throw new Error('MetaMask did not share an account.');
    wallet.linked = address;
    const chain = Number(await provider.request({method:'eth_chainId'}));
    const {nonce,message:text} = await postAuth('wallet-challenge',{address,chain});
    step('Waiting for your signature…');
    const hex = '0x' + Array.from(new TextEncoder().encode(text),byte => byte.toString(16).padStart(2,'0')).join('');
    const signature = await provider.request({method:'personal_sign',params:[hex,address]});
    step('Signing in…');
    await postAuth('wallet',{nonce,signature});
    try { sessionStorage.setItem('skynet-wallet-login','1'); } catch {}
    location.reload();
  } catch (error) {
    wallet.busy = false;
    renderWallet();
    if (error.code === 4001) walletMessage('You declined the request in MetaMask.');
    else if (error.code === -32002) walletMessage('Open MetaMask to finish the earlier request.');
    else walletMessage(error.message || 'MetaMask could not sign you in. Please try again.','down');
  }
}

async function postAuth(path, data) {
  const response = await fetch('/api/auth/' + path, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Something went wrong. Please try again.');
  return result;
}

async function signOut() {
  if (signoutUrl) { window.top.location.href = signoutUrl; return; }
  try { await fetch('/api/auth/logout', {method:'POST'}); } catch {}
  location.reload();
}

function wire() {
  document.addEventListener('click',event => {
    if (!event.target.closest('.menu-anchor')) toggleMenu(false);
    const button = event.target.closest('button');
    if (!button || !ready) return;
    if (button.dataset.market && !submitting) {
      chooseMarket(button.dataset.market);
      showView('trade');
    }
    if (button.dataset.star) toggleStar(button.dataset.star);
    if (button.dataset.panel) openPanel(button.dataset.panel === 'close' ? null : button.dataset.panel);
    if (button.dataset.togglePanel) togglePanel(button.dataset.togglePanel);
    if (button.dataset.themePref) {
      try { localStorage.setItem('skynet-theme',button.dataset.themePref); } catch {}
      applyTheme(button.dataset.themePref);
    }
    if (button.dataset.ticket && !submitting) {
      setSide(button.dataset.ticket);
      openPanel('ticket');
    }
    if (button.dataset.step) {
      useMax = false;
      $('amount').value = Math.max(0,(Number($('amount').value) || 0) + Number(button.dataset.step)).toFixed(2).replace(/\.00$/,'');
      renderOrder();
    }
    if (button.dataset.marketsCategory) {
      marketsCategory = button.dataset.marketsCategory;
      all('[data-markets-category]').forEach(entry => stateButton(entry,entry === button));
      renderMarkets();
    }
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
      message(orderHint());
      renderOrder();
    }
    if (button.dataset.dock) {
      dockView = button.dataset.dock;
      all('[data-dock]').forEach(entry => stateButton(entry,entry === button));
      renderPortfolio(); renderOrders(); renderFunds();
    }
    if (button.dataset.history) {
      historyView = button.dataset.history;
      all('[data-history]').forEach(entry => stateButton(entry,entry === button));
      renderHistory();
    }
    if (button.dataset.cancel) {
      const reference = button.dataset.cancel;
      changeAccount(current => cancelOrder(current,reference)).then(() => {
        renderPrices();
        notifyOrder(account.orders.find(order => order.reference === reference));
      }).catch(error => notify('down','Order not cancelled',error.message));
    }
    if (button.dataset.close && !submitting) {
      const id = button.dataset.close;
      if (availableUnits(account,id) > 0) openReview({id,side:'sell',type:'market',max:true,amount:0},{closing:true});
      else notify('down','Position not closed','An open sell order is holding it. Cancel that order first.');
    }
    if (button.dataset.fund) openFunding(button.dataset.fund);
    if (button.dataset.fundSize) {
      const raw = button.dataset.fundSize;
      $('funding-amount').value = raw === 'max' ? (Math.min(availableCash(account),100000000) / 100).toFixed(2) : raw;
    }
    if (button.dataset.side) setSide(button.dataset.side);
    if (button.dataset.amount) {
      useMax = button.dataset.amount === 'max';
      if (!useMax) $('amount').value = button.dataset.amount;
      renderOrder();
    }
    if (button.dataset.nav) showView(button.dataset.nav);
  });
  $('avatar').addEventListener('click',() => toggleMenu($('profile-menu').hidden));
  document.addEventListener('keydown',event => {
    if (event.key !== 'Escape') return;
    toggleMenu(false);
    openPanel(null);
  });
  window.addEventListener('popstate',() => showView(location.hash.slice(1),{push:false}));
  matchMedia('(prefers-color-scheme: light)').addEventListener('change',() => applyTheme(themePreference()));
  $('markets-search').addEventListener('input',renderMarkets);
  $('auth-metamask').addEventListener('click',walletSignIn);
  $('auth-disconnect').addEventListener('click',disconnectLinked);
  $('account-signout').addEventListener('click',disconnectWallet);
  $('wallet-button').addEventListener('click',connectWallet);
  $('wallet-connect').addEventListener('click',connectWallet);
  $('wallet-disconnect').addEventListener('click',disconnectWallet);
  $('wallet-copy').addEventListener('click',() => {
    navigator.clipboard.writeText(wallet.address).then(() => notify('up','Address copied',shortAddress(wallet.address)),() => notify('down','Address not copied','Your browser blocked the clipboard.'));
  });
  $('search').addEventListener('input',renderWatch);
  $('amount').addEventListener('input',() => {useMax = false; renderOrder();});
  $('trigger').addEventListener('input',renderOrder);
  $('trade-form').addEventListener('submit',placeTrade);
  $('review-confirm').addEventListener('click',confirmReview);
  $('review-cancel').addEventListener('click',closeReview);
  $('review-close').addEventListener('click',closeReview);
  $('review-dialog').addEventListener('cancel',event => {
    event.preventDefault();
    closeReview();
  });
  $('funding-form').addEventListener('submit',submitFunding);
  $('fund-close').addEventListener('click',() => {if (!fundingSubmitting) $('funding-dialog').close();});
  $('fund-back').addEventListener('click',resetFundingReview);
  $('funding-dialog').addEventListener('cancel',event => {if (fundingSubmitting) event.preventDefault();});
  $('star-symbol').addEventListener('click',() => toggleStar(marketId));
  $('only-starred').addEventListener('click',event => {
    starredOnly = !starredOnly;
    stateButton(event.currentTarget,starredOnly);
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
    applyTheme(themePreference());
    ready = true;
    let walletLogin = false;
    try {
      walletLogin = authed && sessionStorage.getItem('skynet-wallet-login') === '1';
      sessionStorage.removeItem('skynet-wallet-login');
    } catch {}
    if (walletLogin) saveStorage(walletKey(),true);
    findWallet();
    if (!authed) {
      showGate();
      return;
    }
    hideGate();
    $('instrument-count').textContent = String(instruments.length);
    applyAuthUi(bootstrap.name);
    if (walletLogin) notify('up','Signed in with MetaMask',bootstrap.name);
    applyPanels();
    showView(location.hash.slice(1),{push:false});
    renderClock();
    setInterval(renderClock,5000);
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
    walletMessage(error.message || 'Unable to load. Please try again.','down');
  }
}
start();
