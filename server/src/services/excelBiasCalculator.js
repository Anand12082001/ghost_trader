/**
 * Exact implementation of the user's "fut gan" Excel sheet formulas across the 50 Nifty stocks:
 * - 0.50% Threshold = PrevClose * 0.005
 * - Sell Move ("difference") = PrevClose - Low
 * - Buy Move ("difer") = High - PrevClose
 * - Sell Setup (Open > PrevClose):
 *    - If Low > PrevClose => Unfilled Gap Up (gapUpCount)
 *    - If Low <= PrevClose => Sell Entry:
 *        - If (PrevClose - Low) >= 0.50% => SELL TARGET
 *        - Else => SELL STOPLOSS
 * - Buy Setup (Open < PrevClose):
 *    - If High <= PrevClose => Unfilled Gap Down (gapDownCount)
 *    - If High > PrevClose => Buy Entry:
 *        - If (High - PrevClose) >= 0.50% => BUY TARGET
 *        - Else => BUY STOPLOSS
 */

export function evaluateStockExcelRow(stock) {
  const symbol = String(stock.symbol || stock.trading_symbol || '')
    .replace(/^NSE:/, '')
    .replace(/^NSE_/, '')
    .trim()
    .toUpperCase();

  const ltp = Number(stock.ltp ?? 0);
  const open = Number(stock.open ?? 0);
  const high = Number(stock.high ?? 0);
  const low = Number(stock.low ?? 0);
  const prevClose = Number(stock.prevClose ?? 0);

  const halfPctThreshold = Number((prevClose * 0.005).toFixed(4));
  const sellMove = Number((prevClose - low).toFixed(2));
  const buyMove = Number((high - prevClose).toFixed(2));
  const netChange = Number((ltp - prevClose).toFixed(2));
  const pctChange = prevClose > 0 ? Number(((netChange / prevClose) * 100).toFixed(2)) : 0;

  const openGtPc = open > prevClose;
  const pcLtLow = prevClose < low;
  const sellTgtHit = sellMove >= halfPctThreshold;

  const openLtPc = open < prevClose;
  const highGtPc = high > prevClose;
  const buyTgtHit = buyMove >= halfPctThreshold;

  const isGapUp = openGtPc && pcLtLow;
  const isSellEntry = openGtPc && !pcLtLow;
  const isSellTarget = isSellEntry && sellTgtHit;
  const isSellStoploss = isSellEntry && !sellTgtHit;

  const isGapDown = openLtPc && !highGtPc;
  const isBuyEntry = openLtPc && highGtPc;
  const isBuyTarget = isBuyEntry && buyTgtHit;
  const isBuyStoploss = isBuyEntry && !buyTgtHit;

  let signal = 'NEUTRAL';
  if (isSellTarget) signal = 'SELL TARGET';
  else if (isSellStoploss) signal = 'SELL STOPLOSS';
  else if (isBuyTarget) signal = 'BUY TARGET';
  else if (isBuyStoploss) signal = 'BUY STOPLOSS';
  else if (isGapUp) signal = 'GAP UP';
  else if (isGapDown) signal = 'GAP DOWN';

  const volume = Number(stock.volume ?? 0);
  const relativeVolume =
    stock.relativeVolume != null && Number.isFinite(Number(stock.relativeVolume))
      ? Number(Number(stock.relativeVolume).toFixed(2))
      : null;

  return {
    symbol,
    ltp: Number(ltp.toFixed(2)),
    open: Number(open.toFixed(2)),
    high: Number(high.toFixed(2)),
    low: Number(low.toFixed(2)),
    prevClose: Number(prevClose.toFixed(2)),
    ...(volume > 0 ? { volume } : {}),
    ...(relativeVolume != null ? { relativeVolume } : {}),
    netChange,
    pctChange,
    halfPctThreshold: Number(halfPctThreshold.toFixed(2)),
    sellMove,
    buyMove,
    openGtPc,
    pcLtLow,
    sellTgtHit,
    openLtPc,
    highGtPc,
    buyTgtHit,
    isGapUp,
    isGapDown,
    isSellEntry,
    isSellTarget,
    isSellStoploss,
    isBuyEntry,
    isBuyTarget,
    isBuyStoploss,
    signal,
  };
}

export function calculateExcelNiftyBias(liveStocks = []) {
  const rows = liveStocks
    .filter((s) => Number(s.prevClose) > 0 && Number(s.open) > 0)
    .map(evaluateStockExcelRow);

  const totalStocks = rows.length || 50;

  const sellTarget = rows.filter((r) => r.isSellTarget).length;
  const sellStoploss = rows.filter((r) => r.isSellStoploss).length;
  const sellCount = sellTarget + sellStoploss;

  const buyTarget = rows.filter((r) => r.isBuyTarget).length;
  const buyStoploss = rows.filter((r) => r.isBuyStoploss).length;
  const buyCount = buyTarget + buyStoploss;

  const gapUpCount = rows.filter((r) => r.isGapUp).length;
  const gapDownCount = rows.filter((r) => r.isGapDown).length;

  const sellPct = Number(((sellCount / totalStocks) * 100).toFixed(2));
  const buyPct = Number(((buyCount / totalStocks) * 100).toFixed(2));
  const diff = Number((buyPct - sellPct).toFixed(2));
  const dominant = Math.abs(diff) < 0.01 ? 'BALANCED' : buyPct > sellPct ? 'BUY' : 'SELL';

  return {
    niftyBias: {
      sellPct,
      buyPct,
      dominant,
      leadPct: Number(Math.abs(diff).toFixed(2)),
    },
    breakdown: {
      totalStocks: rows.length,
      sellCount,
      sellTarget,
      sellStoploss,
      buyCount,
      buyTarget,
      buyStoploss,
      gapUpCount,
      gapDownCount,
    },
    stocks: rows,
  };
}

