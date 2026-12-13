const IST_DATE_KEY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function toIstDateKey(tsSeconds) {
  return IST_DATE_KEY_FMT.format(new Date(Number(tsSeconds) * 1000));
}

export function calcSmaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += Number(values[i]);
    if (i >= period) sum -= Number(values[i - period]);
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function calcEmaSeries(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += Number(values[i]);
  }
  let ema = sum / period;
  out[period - 1] = ema;
  for (let i = period; i < values.length; i++) {
    ema = Number(values[i]) * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

export function calcRsi(closes, period = 14) {
  if (closes.length <= period) return null;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function calcAtrSeries(candles, period = 14) {
  const out = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;

  const tr = new Array(candles.length).fill(0);
  tr[0] = Number(candles[0][2]) - Number(candles[0][3]);
  for (let i = 1; i < candles.length; i++) {
    const h = Number(candles[i][2]);
    const l = Number(candles[i][3]);
    const pc = Number(candles[i - 1][4]);
    tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }

  let atr = 0;
  for (let i = 1; i <= period; i++) atr += tr[i];
  atr /= period;
  out[period] = atr;

  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

export function calcSupertrendSeries(candles, period = 10, multiplier = 3) {
  const safePeriod = Math.max(1, Math.floor(Number(period) || 10));
  const safeMultiplier = Math.max(0.1, Number(multiplier) || 3);
  if (!Array.isArray(candles) || candles.length <= safePeriod) return null;

  const atr = calcAtrSeries(candles, safePeriod);
  const upperBand = new Array(candles.length).fill(0);
  const lowerBand = new Array(candles.length).fill(0);
  const trend = new Array(candles.length).fill(1);
  const supertrend = new Array(candles.length).fill(null);

  for (let i = safePeriod; i < candles.length; i++) {
    const h = Number(candles[i][2]);
    const l = Number(candles[i][3]);
    const c = Number(candles[i][4]);
    const hl2 = (h + l) / 2;
    const basicUpper = hl2 + safeMultiplier * atr[i];
    const basicLower = hl2 - safeMultiplier * atr[i];

    if (i === safePeriod) {
      upperBand[i] = basicUpper;
      lowerBand[i] = basicLower;
      trend[i] = c >= basicUpper ? 1 : -1;
      supertrend[i] = trend[i] === 1 ? lowerBand[i] : upperBand[i];
      continue;
    }

    const prevClose = Number(candles[i - 1][4]);
    upperBand[i] =
      basicUpper < upperBand[i - 1] || prevClose > upperBand[i - 1]
        ? basicUpper
        : upperBand[i - 1];
    lowerBand[i] =
      basicLower > lowerBand[i - 1] || prevClose < lowerBand[i - 1]
        ? basicLower
        : lowerBand[i - 1];

    if (trend[i - 1] === 1) {
      trend[i] = c < lowerBand[i] ? -1 : 1;
    } else {
      trend[i] = c > upperBand[i] ? 1 : -1;
    }
    supertrend[i] = trend[i] === 1 ? lowerBand[i] : upperBand[i];
  }

  const last = candles.length - 1;
  const activeTrend = trend[last];
  let flipIndex = last;
  while (flipIndex > safePeriod && trend[flipIndex - 1] === activeTrend) {
    flipIndex -= 1;
  }

  const series = candles.map((c, idx) => ({
    time: Number(c[0]),
    open: Number(c[1]),
    high: Number(c[2]),
    low: Number(c[3]),
    close: Number(c[4]),
    supertrend: supertrend[idx],
    trend: idx >= safePeriod ? trend[idx] : null,
    upperBand: idx >= safePeriod ? upperBand[idx] : null,
    lowerBand: idx >= safePeriod ? lowerBand[idx] : null,
  }));

  return {
    value: supertrend[last],
    trend: activeTrend,
    flipIndex,
    flipTimeSec: Number(candles[flipIndex]?.[0] || 0),
    barsInTrend: last - flipIndex + 1,
    series,
  };
}

export function calcSupertrend(candles, period = 10, multiplier = 3) {
  const res = calcSupertrendSeries(candles, period, multiplier);
  if (!res) return null;
  return {
    value: res.value,
    trend: res.trend,
  };
}

export function calcMacd(closes, fast = 12, slow = 26, signalPeriod = 9) {
  if (closes.length < slow + signalPeriod) return null;
  const emaFast = calcEmaSeries(closes, fast);
  const emaSlow = calcEmaSeries(closes, slow);

  const macdLine = [];
  for (let i = 0; i < closes.length; i++) {
    if (emaFast[i] !== null && emaSlow[i] !== null) {
      macdLine.push(emaFast[i] - emaSlow[i]);
    }
  }

  const sigSeries = calcEmaSeries(macdLine, signalPeriod);
  const lastIdx = macdLine.length - 1;
  const macdVal = macdLine[lastIdx];
  const sigVal = sigSeries[lastIdx];
  if (macdVal == null || sigVal == null) return null;

  return {
    macd: macdVal,
    signal: sigVal,
    histogram: macdVal - sigVal,
  };
}

export function calcBollingerBands(closes, period = 20, mult = 2) {
  if (closes.length < period) return null;
  const slice = closes.slice(-period).map(Number);
  const mean = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / period;
  const sd = Math.sqrt(variance);
  return {
    middle: mean,
    upper: mean + mult * sd,
    lower: mean - mult * sd,
  };
}

export function calcKeltnerChannel(candles, emaPeriod = 20, atrPeriod = 10, mult = 2) {
  if (candles.length < Math.max(emaPeriod, atrPeriod + 1)) return null;
  const closes = candles.map((c) => Number(c[4]));
  const ema = calcEmaSeries(closes, emaPeriod);
  const atr = calcAtrSeries(candles, atrPeriod);
  const last = candles.length - 1;
  if (ema[last] == null || atr[last] == null) return null;
  return {
    middle: ema[last],
    upper: ema[last] + mult * atr[last],
    lower: ema[last] - mult * atr[last],
  };
}

export function calcIntradayVwap(candles) {
  if (!candles.length) return null;
  const latestDay = toIstDateKey(candles[candles.length - 1][0]);
  const sessionBars = candles.filter((c) => toIstDateKey(c[0]) === latestDay);
  const bars = sessionBars.length ? sessionBars : candles.slice(-25);

  const totalVol = bars.reduce((acc, c) => acc + Number(c[5] ?? 0), 0);
  if (totalVol > 0) {
    let pvSum = 0;
    for (const c of bars) {
      const typical = (Number(c[2]) + Number(c[3]) + Number(c[4])) / 3;
      pvSum += typical * Number(c[5] ?? 0);
    }
    return { value: pvSum / totalVol, volumeWeighted: true };
  }

  // Index feeds (like ^NSEI) report volume = 0; compute session typical-price average
  let typicalSum = 0;
  for (const c of bars) {
    typicalSum += (Number(c[2]) + Number(c[3]) + Number(c[4])) / 3;
  }
  return { value: typicalSum / bars.length, volumeWeighted: false };
}

export function calcCprFromCandles(dailyCandles = [], intradayCandles = []) {
  // Prefer completed daily bar prior to latest intraday date
  const latestDate =
    intradayCandles.length > 0
      ? toIstDateKey(intradayCandles[intradayCandles.length - 1][0])
      : dailyCandles.length > 0
        ? toIstDateKey(dailyCandles[dailyCandles.length - 1][0])
        : null;

  let prevH = null;
  let prevL = null;
  let prevC = null;

  if (dailyCandles.length >= 2) {
    const completed = dailyCandles.filter((c) => toIstDateKey(c[0]) < latestDate);
    const prevBar = completed.length ? completed[completed.length - 1] : dailyCandles[dailyCandles.length - 2];
    prevH = Number(prevBar[2]);
    prevL = Number(prevBar[3]);
    prevC = Number(prevBar[4]);
  } else if (intradayCandles.length > 0) {
    const byDay = new Map();
    for (const c of intradayCandles) {
      const key = toIstDateKey(c[0]);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(c);
    }
    const keys = Array.from(byDay.keys()).sort();
    if (keys.length >= 2) {
      const prevBars = byDay.get(keys[keys.length - 2]);
      prevH = Math.max(...prevBars.map((b) => Number(b[2])));
      prevL = Math.min(...prevBars.map((b) => Number(b[3])));
      prevC = Number(prevBars[prevBars.length - 1][4]);
    }
  }

  if (prevH == null || prevL == null || prevC == null) return null;
  const pivot = (prevH + prevL + prevC) / 3;
  const bc = (prevH + prevL) / 2;
  const tc = pivot - bc + pivot;
  return {
    pivot,
    bc,
    tc,
    top: Math.max(tc, bc),
    bottom: Math.min(tc, bc),
  };
}

/**
 * Computes Gann Box harmonic levels (0.0, 0.25, 0.382, 0.50, 0.618, 0.75, 1.0)
 * anchored on the active intraday swing box (rolling 26 intraday bars ≈ 1 trading day
 * around current LTP), falling back to the completed daily candle if intraday bars are absent.
 */
export function calcGannBox(dailyCandles = [], intradayCandles = []) {
  let boxHigh = null;
  let boxLow = null;

  if (intradayCandles.length >= 6) {
    const windowBars = intradayCandles.slice(-26);
    boxHigh = Math.max(...windowBars.map((b) => Number(b[2])));
    boxLow = Math.min(...windowBars.map((b) => Number(b[3])));
  } else if (dailyCandles.length >= 2) {
    const latestDate = toIstDateKey(dailyCandles[dailyCandles.length - 1][0]);
    const completed = dailyCandles.filter((c) => toIstDateKey(c[0]) < latestDate);
    const refBar = completed.length ? completed[completed.length - 1] : dailyCandles[dailyCandles.length - 2];
    boxHigh = Number(refBar[2]);
    boxLow = Number(refBar[3]);
  } else if (intradayCandles.length >= 2) {
    const windowBars = intradayCandles.slice(0, -1);
    boxHigh = Math.max(...windowBars.map((b) => Number(b[2])));
    boxLow = Math.min(...windowBars.map((b) => Number(b[3])));
  }

  if (!Number.isFinite(boxHigh) || !Number.isFinite(boxLow) || boxHigh <= boxLow) {
    return null;
  }

  const range = boxHigh - boxLow;
  return {
    low: boxLow,
    high: boxHigh,
    level25: boxLow + range * 0.25,
    level382: boxLow + range * 0.382,
    level50: boxLow + range * 0.5,
    level618: boxLow + range * 0.618,
    level75: boxLow + range * 0.75,
  };
}

function makeIndicator(id, name, valueLabel, ruleSummary, signal) {
  return {
    id,
    name,
    valueLabel,
    ruleSummary,
    signal,
    weightPct: 5,
    buyPct: signal === 'BUY' ? 5 : 0,
    sellPct: signal === 'SELL' ? 5 : 0,
  };
}

/**
 * Evaluates India VIX (Inverse Fear Gauge: Falling/Low VIX = BUY, Rising/High VIX = SELL).
 */
export function evaluateVixIndicator(vix = null) {
  const vixVal = Number(vix?.value ?? 0);
  const vixChgPct = Number(vix?.changePct ?? 0);
  const vixSignal =
    !vix || !Number.isFinite(vixVal) || vixVal <= 0
      ? 'NEUTRAL'
      : vixChgPct <= -0.75 || (vixVal < 14 && vixChgPct <= 0)
        ? 'BUY'
        : vixChgPct >= 0.75 || (vixVal >= 18 && vixChgPct >= 0)
          ? 'SELL'
          : 'NEUTRAL';

  return makeIndicator(
    'vix',
    'India VIX',
    vixVal > 0 ? `${vixVal.toFixed(2)} (${vixChgPct > 0 ? '+' : ''}${vixChgPct.toFixed(2)}%)` : '—',
    vixVal > 0
      ? vixSignal === 'BUY'
        ? 'VIX Cooling (Bullish)'
        : vixSignal === 'SELL'
          ? 'VIX Rising (Bearish)'
          : 'VIX Stable (Neutral)'
      : 'VIX unavailable',
    vixSignal
  );
}

/**
 * Evaluates all 10 requested NIFTY indicators (5% weightage each = 50% max total).
 */
export {
  calcAdxSeries,
  calcVwapSeries,
  evaluateNoTradeFilters,
} from './nifty10IndicatorEngine.js';
import { evaluateNifty10DashboardIndicators } from './nifty10IndicatorEngine.js';

export function evaluateNifty10Indicators(params = {}) {
  return evaluateNifty10DashboardIndicators(params);
}

// Superseded by nifty10IndicatorEngine.js
function _legacyEvaluateNifty10Indicators({
  intradayCandles = [],
  dailyCandles = [],
  livePrice = null,
  vix = null,
  timeframeLabel = '15m',
}) {
  if (!intradayCandles.length) {
    return {
      timeframe: timeframeLabel,
      candleCount: 0,
      livePrice: livePrice ?? 0,
      buyCount: 0,
      sellCount: 0,
      neutralCount: 10,
      buyPct: 0,
      sellPct: 0,
      maxWeight: 50,
      items: [],
    };
  }

  const closes = intradayCandles.map((c) => Number(c[4]));
  const price = Number(livePrice ?? closes[closes.length - 1]);
  const lastIdx = intradayCandles.length - 1;

  // 1. RSI 14
  const rsi = calcRsi(closes, 14);
  const rsiSignal = rsi == null ? 'NEUTRAL' : rsi > 52 ? 'BUY' : rsi < 48 ? 'SELL' : 'NEUTRAL';

  // 2. EMA (30 / 100) Crossover
  const ema30Series = calcEmaSeries(closes, 30);
  const ema100Series = calcEmaSeries(closes, 100);
  const ema30 = ema30Series[lastIdx];
  const ema100 = ema100Series[lastIdx];
  const emaCrossoverSignal =
    ema30 == null || ema100 == null
      ? 'NEUTRAL'
      : ema30 > ema100
        ? 'BUY'
        : ema30 < ema100
          ? 'SELL'
          : 'NEUTRAL';

  // 3. VWAP
  const vwapRes = calcIntradayVwap(intradayCandles);
  const vwap = vwapRes?.value ?? null;
  const vwapSignal =
    vwap == null ? 'NEUTRAL' : price > vwap ? 'BUY' : price < vwap ? 'SELL' : 'NEUTRAL';

  // 4. Supertrend (10, 3)
  const st = calcSupertrend(intradayCandles, 10, 3);
  const stSignal = st == null ? 'NEUTRAL' : st.trend === 1 ? 'BUY' : 'SELL';

  // 5. MACD (12, 26, 9)
  const macd = calcMacd(closes, 12, 26, 9);
  const macdSignal =
    macd == null ? 'NEUTRAL' : macd.macd > macd.signal ? 'BUY' : macd.macd < macd.signal ? 'SELL' : 'NEUTRAL';

  // 6. India VIX (Inverse Fear Gauge)
  const vixIndicator = evaluateVixIndicator(vix);

  // 7. Bollinger Band (20, 2)
  const bb = calcBollingerBands(closes, 20, 2);
  const bbSignal =
    bb == null ? 'NEUTRAL' : price > bb.middle ? 'BUY' : price < bb.middle ? 'SELL' : 'NEUTRAL';

  // 8. Keltner Channel (20, 10, 2)
  const kc = calcKeltnerChannel(intradayCandles, 20, 10, 2);
  const kcSignal =
    kc == null ? 'NEUTRAL' : price > kc.middle ? 'BUY' : price < kc.middle ? 'SELL' : 'NEUTRAL';

  // 9. CPR (Central Pivot Range)
  const cpr = calcCprFromCandles(dailyCandles, intradayCandles);
  const cprSignal =
    cpr == null
      ? 'NEUTRAL'
      : price > cpr.top
        ? 'BUY'
        : price < cpr.bottom
          ? 'SELL'
          : 'NEUTRAL';

  // 10. Gann Box (0.382 / 0.50 / 0.618 Harmonic Levels)
  const gannBox = calcGannBox(dailyCandles, intradayCandles);
  const gannBoxSignal =
    gannBox == null
      ? 'NEUTRAL'
      : price > gannBox.level618
        ? 'BUY'
        : price < gannBox.level382
          ? 'SELL'
          : 'NEUTRAL';

  const items = [
    makeIndicator(
      'rsi14',
      'RSI (14)',
      rsi != null ? rsi.toFixed(1) : '—',
      rsiSignal === 'BUY' ? 'RSI > 52 (Bullish)' : rsiSignal === 'SELL' ? 'RSI < 48 (Bearish)' : '48–52 Neutral',
      rsiSignal
    ),
    makeIndicator(
      'emaCrossover',
      'EMA (30/100) Crossover',
      ema30 != null && ema100 != null ? `${ema30.toFixed(1)} / ${ema100.toFixed(1)}` : '—',
      emaCrossoverSignal === 'BUY'
        ? 'EMA 30 > EMA 100'
        : emaCrossoverSignal === 'SELL'
          ? 'EMA 30 < EMA 100'
          : ema30 == null || ema100 == null
            ? 'Insufficient bars'
            : 'EMA 30 = EMA 100',
      emaCrossoverSignal
    ),
    makeIndicator(
      'vwap',
      'VWAP',
      vwap != null ? vwap.toFixed(1) : '—',
      vwap != null
        ? `${price >= vwap ? 'Price > VWAP' : 'Price < VWAP'}${vwapRes?.volumeWeighted ? '' : ' (Session Avg)'}`
        : '—',
      vwapSignal
    ),
    makeIndicator(
      'supertrend',
      'Supertrend (10,3)',
      st?.value != null ? st.value.toFixed(1) : '—',
      st ? (st.trend === 1 ? 'Price > Supertrend' : 'Price < Supertrend') : '—',
      stSignal
    ),
    makeIndicator(
      'macd',
      'MACD (12,26,9)',
      macd ? `${macd.macd.toFixed(1)} / ${macd.signal.toFixed(1)}` : '—',
      macd ? (macd.macd >= macd.signal ? 'MACD > Signal' : 'MACD < Signal') : '—',
      macdSignal
    ),
    vixIndicator,
    makeIndicator(
      'bollinger',
      'Bollinger Band (20,2)',
      bb ? `${bb.lower.toFixed(0)} · ${bb.middle.toFixed(0)} · ${bb.upper.toFixed(0)}` : '—',
      bb ? (price >= bb.middle ? 'Price > BB Mid' : 'Price < BB Mid') : '—',
      bbSignal
    ),
    makeIndicator(
      'keltner',
      'Keltner Channel (20,2)',
      kc ? `${kc.lower.toFixed(0)} · ${kc.middle.toFixed(0)} · ${kc.upper.toFixed(0)}` : '—',
      kc ? (price >= kc.middle ? 'Price > KC Mid' : 'Price < KC Mid') : '—',
      kcSignal
    ),
    makeIndicator(
      'cpr',
      'CPR (Prev-Day Range)',
      cpr ? `${cpr.bottom.toFixed(0)} – ${cpr.top.toFixed(0)}` : '—',
      cpr
        ? price > cpr.top
          ? 'Price > Top CPR'
          : price < cpr.bottom
            ? 'Price < Bottom CPR'
            : 'Inside CPR Zone'
        : '—',
      cprSignal
    ),
    makeIndicator(
      'gannBox',
      'Gann Box',
      gannBox
        ? `${gannBox.level382.toFixed(0)} · ${gannBox.level50.toFixed(0)} · ${gannBox.level618.toFixed(0)}`
        : '—',
      gannBox
        ? price > gannBox.high
          ? 'Price > Gann Box 1.0'
          : price > gannBox.level618
            ? 'Price > Gann 0.618'
            : price < gannBox.low
              ? 'Price < Gann Box 0.0'
              : price < gannBox.level382
                ? 'Price < Gann 0.382'
                : 'Inside 0.382–0.618 Box'
        : '—',
      gannBoxSignal
    ),
  ];

  const buyCount = items.filter((i) => i.signal === 'BUY').length;
  const sellCount = items.filter((i) => i.signal === 'SELL').length;
  const neutralCount = items.filter((i) => i.signal === 'NEUTRAL').length;

  return {
    timeframe: timeframeLabel,
    candleCount: intradayCandles.length,
    livePrice: Number(price.toFixed(2)),
    buyCount,
    sellCount,
    neutralCount,
    buyPct: buyCount * 5,
    sellPct: sellCount * 5,
    maxWeight: 50,
    items,
  };
}

