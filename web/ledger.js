export const startingCash = 10000000;
export const orderTypes = {market:'Market',limit:'Limit',stop:'Stop'};
export const fundingMethods = {
  deposit:{card:'Card',bank:'Bank transfer'},
  withdrawal:{bank:'Bank account •••• 8241'},
};
const validCents = (value) => Number.isSafeInteger(value) && value > 0;
const validPrice = (value) => Number.isFinite(value) && value > 0;
const epsilon = 1e-10;

export function freshAccount() {
  return {cash:startingCash, netFunding:0, positions:{}, trades:[], orders:[], funding:[]};
}
export function availableCash(account) {
  return account.cash - account.orders.reduce((sum,order) => sum + (order.status === 'Open' && order.side === 'buy' ? order.budget : 0),0);
}
export function availableUnits(account,id) {
  const owned = account.positions[id]?.units ?? 0;
  const reserved = account.orders.reduce((sum,order) => sum + (order.status === 'Open' && order.side === 'sell' && order.id === id ? order.units : 0),0);
  return Math.max(0,owned - reserved);
}
export function canFill(quote) {
  return Boolean(quote && validPrice(quote.price) && ['live','sample'].includes(quote.feed));
}
// Market orders also fill at the last traded price when a market is delayed or
// closed. They stay blocked when the whole feed is unreachable (offline).
export function canTrade(quote) {
  return canFill(quote) || Boolean(quote && !quote.offline && validPrice(quote.price) && ['stale','closed'].includes(quote.feed));
}
export function moveFunds(account,{direction,amount,method},time=Date.now()) {
  const label = fundingMethods[direction]?.[method];
  if (!label) throw new Error('Select a funding method.');
  if (!validCents(amount) || amount < 100 || amount > 100000000) {
    throw new Error('Enter an amount from $1 to $1,000,000.');
  }
  const withdrawal = direction === 'withdrawal';
  if (withdrawal && amount > availableCash(account)) throw new Error('The withdrawal exceeds your available cash.');
  const movement = {
    reference:'SK-' + crypto.randomUUID().slice(0,8).toUpperCase(),
    time, direction, amount, method:label, status:'Completed',
  };
  const net = withdrawal ? -amount : amount;
  account.cash += net;
  account.netFunding += net;
  account.funding.unshift(movement);
  return movement;
}

// Realized gain per instrument. It is kept apart from the trade list, which is
// capped; accounts saved before it existed are rebuilt from their trades.
export function realizedGains(account) {
  if (account.realized) return account.realized;
  const gains = {};
  for (const trade of account.trades) if (trade.realized != null) gains[trade.id] = (gains[trade.id] ?? 0) + trade.realized;
  return gains;
}

function meetsPrice(order, price) {
  if (order.type === 'market') return true;
  const atOrBelow = order.type === 'limit' ? order.side === 'buy' : order.side === 'sell';
  return atOrBelow ? price <= order.trigger : price >= order.trigger;
}

function fillOrder(account,order,price,time) {
  const current = account.positions[order.id] ?? {units:0,cost:0};
  const isBuy = order.side === 'buy';
  const units = isBuy ? order.budget / 100 / price : order.units;
  const amount = isBuy ? order.budget : Math.round(units * price * 100);
  account.realized = realizedGains(account);
  let realized = null;
  let closed = false;
  if (isBuy) {
    account.cash -= amount;
    account.positions[order.id] = {units:current.units + units,cost:current.cost + amount};
  } else {
    const soldCost = current.units > 0 ? Math.round(current.cost * units / current.units) : 0;
    const remaining = current.units - units;
    // Close the position outright when the leftover is gone, or is dust worth
    // under a cent — so selling out never leaves a speck behind in open positions.
    if (remaining <= epsilon || Math.round(remaining * price * 100) < 1) { delete account.positions[order.id]; closed = true; }
    else account.positions[order.id] = {units:remaining,cost:current.cost - soldCost};
    account.cash += amount;
    realized = amount - soldCost;
    account.realized[order.id] = (account.realized[order.id] ?? 0) + realized;
  }
  Object.assign(order,{status:'Filled',fillPrice:price,fillTime:time,units,amount});
  account.trades.unshift({id:order.id,reference:order.reference,side:order.side,units,price,value:amount,time,realized,closed});
  account.trades = account.trades.slice(0,300);
}

export function placeOrder(account,request,quote,time=Date.now()) {
  const {id,side,type,trigger,tif,max,amount} = request;
  if (!Object.hasOwn(orderTypes,type) || !['buy','sell'].includes(side)) throw new Error('Choose a valid order type and side.');
  if (type !== 'market' && !validPrice(trigger)) throw new Error('Enter a valid trigger price.');
  if (type === 'market' && !canTrade(quote)) throw new Error('A current quote is required to place a market order.');
  const basis = type === 'market' ? quote.price : trigger;
  const isBuy = side === 'buy';
  const cash = availableCash(account);
  const owned = availableUnits(account,id);
  const budget = isBuy && max ? cash : amount;
  const units = !isBuy && max ? owned : budget / 100 / basis;
  if (isBuy && (!validCents(budget) || budget > cash)) throw new Error('The order exceeds your available cash or the amount is invalid.');
  if (!isBuy && ((!max && !validCents(budget)) || !Number.isFinite(units) || units <= 0 || units > owned + epsilon)) {
    throw new Error('The sell order exceeds your available position or the amount is invalid.');
  }
  if (!isBuy && Math.round(units * basis * 100) < 1) throw new Error('The order value must be at least $0.01.');
  const order = {
    reference:crypto.randomUUID(),id,side,type,created:time,status:'Open',
    budget:isBuy ? budget : 0,units:isBuy ? 0 : Math.min(units,owned),trigger:type === 'market' ? null : trigger,
    tif:type === 'market' ? 'IOC' : tif === 'day' ? 'DAY' : 'GTC',
    expires:type !== 'market' && tif === 'day' ? Math.floor(time / 86400000 + 1) * 86400000 : null,
  };
  account.orders.unshift(order);
  if ((type === 'market' ? canTrade(quote) : canFill(quote)) && meetsPrice(order,quote.price)) fillOrder(account,order,quote.price,time);
  return order;
}

export function cancelOrder(account,reference) {
  const order = account.orders.find(item => item.reference === reference && item.status === 'Open');
  if (!order) throw new Error('This order is no longer open.');
  order.status = 'Cancelled';
  return order;
}

export function settleOrders(account,resolveQuote,time=Date.now()) {
  let count = 0;
  for (const order of account.orders.toReversed()) {
    if (order.status !== 'Open') continue;
    if (order.expires && time >= order.expires) {
      order.status = 'Expired';
      count++;
      continue;
    }
    const quote = resolveQuote(order.id);
    if (canFill(quote) && meetsPrice(order,quote.price)) {
      fillOrder(account,order,quote.price,time);
      count++;
    }
  }
  return count;
}
