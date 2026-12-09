const IST_PARTS_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function formatNum(n, decimals = 2) {
  if (!Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function formatSigned(n, decimals = 2) {
  if (!Number.isFinite(Number(n))) return '0';
  const v = Number(n);
  return `${v > 0 ? '+' : ''}${v.toFixed(decimals)}`;
}

function formatCompactVolume(v) {
  const num = Number(v);
  if (!Number.isFinite(num) || num <= 0) return '0';
  if (num >= 1e7) return `${(num / 1e7).toFixed(2)}Cr`;
  if (num >= 1e5) return `${(num / 1e5).toFixed(2)}L`;
  if (num >= 1e3) return `${(num / 1e3).toFixed(1)}K`;
  return String(Math.round(num));
}

export function getIstClockParts(epochOrIso = Date.now()) {
  let ms;
  if (typeof epochOrIso === 'string') {
    ms = Date.parse(epochOrIso);
  } else {
    const raw = Number(epochOrIso);
    ms = raw > 1e12 ? raw : raw * 1000;
  }
  const dateObj = Number.isFinite(ms) ? new Date(ms) : new Date();
  const parts = {};
  for (const part of IST_PARTS_FMT.formatToParts(dateObj)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  const hour = Number(parts.hour === '24' ? 0 : parts.hour || 0);
  const minute = Number(parts.minute || 0);
  const dateKey = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    dateKey,
    hour,
    minute,
    totalMins: hour * 60 + minute,
    timeLabel: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} IST`,
  };
}

export function normalizeOhlcCandles(rawCandles = []) {
  if (!Array.isArray(rawCandles)) return [];
  const byTs = new Map();
  for (const row of rawCandles) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const rawTs = Number(row[0]);
    const ts = rawTs > 1e12 ? Math.floor(rawTs / 1000) : Math.floor(rawTs);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Math.max(0, Number(row[5] ?? 0) || 0);
    if (
      !Number.isFinite(ts) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }
    byTs.set(ts, { ts, open, high, low, close, volume });
  }
  return Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
}

function calcEmaValues(values = [], period = 20) {
  if (!Array.isArray(values) || values.length < period) return [];
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += Number(values[i] || 0);
  let ema = seed / period;
  const out = new Array(values.length).fill(null);
  out[period - 1] = ema;
  for (let i = period; i < values.length; i += 1) {
    ema = (Number(values[i] || 0) - ema) * k + ema;
    out[i] = ema;
  }
  return out;
}

function calcWilderRsi(closes = [], period = 14) {
  if (!Array.isArray(closes) || closes.length < period + 1) return null;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  for (let i = period + 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function calcWilderAtrSeries(candles = [], period = 14) {
  if (!Array.isArray(candles) || candles.length < period + 1) return [];
  const trs = [];
  for (let i = 1; i < candles.length; i += 1) {
    const curr = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close)
    );
    trs.push(tr);
  }
  if (trs.length < period) return [];
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += trs[i];
  let atr = sum / period;
  const series = [atr];
  for (let i = period; i < trs.length; i += 1) {
    atr = (atr * (period - 1) + trs[i]) / period;
    series.push(atr);
  }
  return series;
}

/**
 * Wilder ADX (14) with +DI and -DI. Requires at least 2*period + 1 candles.
 */
export function calcAdxSeries(rawCandles = [], period = 14) {
  const candles =
    rawCandles.length && Array.isArray(rawCandles[0]) ? normalizeOhlcCandles(rawCandles) : rawCandles;
  if (!Array.isArray(candles) || candles.length < period * 2 + 1) return null;

  const trList = [];
  const plusDmList = [];
  const minusDmList = [];

  for (let i = 1; i < candles.length; i += 1) {
    const curr = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close)
    );
    const upMove = curr.high - prev.high;
    const downMove = prev.low - curr.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    trList.push(tr);
    plusDmList.push(plusDm);
    minusDmList.push(minusDm);
  }

  let trSmooth = 0;
  let plusSmooth = 0;
  let minusSmooth = 0;
  for (let i = 0; i < period; i += 1) {
    trSmooth += trList[i];
    plusSmooth += plusDmList[i];
    minusSmooth += minusDmList[i];
  }

  const dxList = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;

  const pushDx = () => {
    lastPlusDi = trSmooth > 0 ? (100 * plusSmooth) / trSmooth : 0;
    lastMinusDi = trSmooth > 0 ? (100 * minusSmooth) / trSmooth : 0;
    const diSum = lastPlusDi + lastMinusDi;
    const dx = diSum > 0 ? (100 * Math.abs(lastPlusDi - lastMinusDi)) / diSum : 0;
    dxList.push(dx);
  };
  pushDx();

  for (let i = period; i < trList.length; i += 1) {
    trSmooth = trSmooth - trSmooth / period + trList[i];
    plusSmooth = plusSmooth - plusSmooth / period + plusDmList[i];
    minusSmooth = minusSmooth - minusSmooth / period + minusDmList[i];
    pushDx();
  }

  if (dxList.length < period) return null;
  let adxSum = 0;
  for (let i = 0; i < period; i += 1) adxSum += dxList[i];
  let adx = adxSum / period;
  const adxSeries = [adx];
  for (let i = period; i < dxList.length; i += 1) {
    adx = (adx * (period - 1) + dxList[i]) / period;
    adxSeries.push(adx);
  }

  return {
    adx: round2(adx),
    plusDi: round2(lastPlusDi),
    minusDi: round2(lastMinusDi),
    series: adxSeries,
  };
}

/**
 * Computes bar-by-bar intraday session VWAP and slope across the latest session.
 * Uses Spot candle volume when available, or timestamp-matched Futures volume when index spot reports 0.
 */
export function calcVwapSeries(intradayCandles = [], volumeCandles = []) {
  if (!Array.isArray(intradayCandles) || !intradayCandles.length) return null;
  const latestIst = getIstClockParts(intradayCandles[intradayCandles.length - 1].ts);
  const sessionCandles = intradayCandles.filter(
    (c) => getIstClockParts(c.ts).dateKey === latestIst.dateKey
  );
  if (!sessionCandles.length) return null;

  const spotHasVol = sessionCandles.some((c) => c.volume > 0);
  const volMap = new Map();
  if (!spotHasVol && Array.isArray(volumeCandles)) {
    for (const vc of volumeCandles) {
      if (vc.volume > 0) volMap.set(vc.ts, vc.volume);
    }
  }
  const hasRealVolume = spotHasVol || volMap.size > 0;
  if (!hasRealVolume) {
    return {
      available: false,
      value: null,
      slope: 'UNKNOWN',
      slopeDelta: 0,
      series: [],
      sessionDateKey: latestIst.dateKey,
      volumeSource: 'none',
    };
  }

  let cumPv = 0;
  let cumVol = 0;
  const series = [];
  for (const bar of sessionCandles) {
    const vol = spotHasVol ? bar.volume : volMap.get(bar.ts) || 0;
    if (vol <= 0) {
      if (series.length) series.push(series[series.length - 1]);
      continue;
    }
    const tp = (bar.high + bar.low + bar.close) / 3;
    cumPv += tp * vol;
    cumVol += vol;
    if (cumVol > 0) series.push(cumPv / cumVol);
  }

  if (!series.length) {
    return {
      available: false,
      value: null,
      slope: 'UNKNOWN',
      slopeDelta: 0,
      series: [],
      sessionDateKey: latestIst.dateKey,
      volumeSource: 'none',
    };
  }

  const latest = series[series.length - 1];
  const prevIdx = Math.max(0, series.length - 1 - Math.min(3, series.length - 1));
  const prev = series[prevIdx];
  const slopeDelta = latest - prev;
  const slope =
    series.length < 2
      ? 'FLAT'
      : slopeDelta > 0.05
      ? 'RISING'
      : slopeDelta < -0.05
      ? 'FALLING'
      : 'FLAT';

  return {
    available: true,
    value: round2(latest),
    prevValue: round2(prev),
    slope,
    slopeDelta: round2(slopeDelta),
    series,
    sessionDateKey: latestIst.dateKey,
    volumeSource: spotHasVol ? 'spot' : 'futures',
  };
}

function pickPrevCompletedDailyCandle(dailyCandles = [], latestSessionDateKey = '') {
  if (!Array.isArray(dailyCandles) || !dailyCandles.length) return null;
  if (latestSessionDateKey) {
    const strictlyPrior = dailyCandles.filter(
      (d) => getIstClockParts(d.ts).dateKey < latestSessionDateKey
    );
    if (strictlyPrior.length) return strictlyPrior[strictlyPrior.length - 1];
  }
  return dailyCandles.length >= 2 ? dailyCandles[dailyCandles.length - 2] : dailyCandles[0];
}

function resampleToHourlyCandles(candles = []) {
  if (!Array.isArray(candles) || !candles.length) return [];
  const buckets = new Map();
  for (const bar of candles) {
    const ist = getIstClockParts(bar.ts);
    const key = `${ist.dateKey}:${String(ist.hour).padStart(2, '0')}`;
    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, { ...bar });
    } else {
      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.close = bar.close;
      existing.volume += bar.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.ts - b.ts);
}

function makeWeightedIndicator({ id, name, weightPct, valueLabel, ruleSummary, signal, isDirectional = true, meta = {} }) {
  const buyPct = isDirectional && signal === 'BUY' ? weightPct : 0;
  const sellPct = isDirectional && signal === 'SELL' ? weightPct : 0;
  const scoreContribution = isDirectional
    ? signal === 'BUY'
      ? weightPct
      : signal === 'SELL'
      ? -weightPct
      : 0
    : 0;
  return {
    id,
    name,
    weightPct,
    valueLabel,
    ruleSummary,
    signal,
    buyPct,
    sellPct,
    scoreContribution,
    isDirectional,
    meta,
  };
}

export function evaluateNoTradeFilters({
  price = null,
  adx = null,
  vwap = null,
  cpr = null,
  nowIso = new Date().toISOString(),
} = {}) {
  const clock = getIstClockParts(nowIso);
  const reasons = [];

  const adxLow = Number.isFinite(Number(adx)) && Number(adx) < 20;
  if (adxLow) {
    reasons.push(`ADX ${Number(adx).toFixed(1)} < 20 (choppy market)`);
  }

  const insideCpr =
    Number.isFinite(Number(price)) &&
    price > 0 &&
    cpr &&
    Number.isFinite(cpr.bc) &&
    Number.isFinite(cpr.tc) &&
    price >= cpr.bc &&
    price <= cpr.tc;
  if (insideCpr) {
    reasons.push(`Price inside CPR (${formatNum(cpr.bc)} – ${formatNum(cpr.tc)})`);
  }

  const vwapDistPct =
    Number.isFinite(Number(price)) && price > 0 && Number.isFinite(Number(vwap)) && vwap > 0
      ? (Math.abs(price - vwap) / vwap) * 100
      : null;
  const nearVwapChop = vwapDistPct != null && vwapDistPct <= 0.1;
  if (nearVwapChop) {
    reasons.push(`Price within 0.1% of VWAP (${vwapDistPct.toFixed(3)}% chop zone)`);
  }

  const inOpeningChaos = clock.totalMins >= 9 * 60 + 15 && clock.totalMins < 9 * 60 + 30;
  const inMiddayChop = clock.totalMins >= 11 * 60 + 30 && clock.totalMins < 13 * 60 + 30;
  if (inOpeningChaos) {
    reasons.push('Session 09:15–09:30 IST (opening range volatility)');
  } else if (inMiddayChop) {
    reasons.push('Session 11:30–13:30 IST (midday chop window)');
  }

  const after1500 = clock.totalMins >= 15 * 60;
  if (after1500) {
    reasons.push('After 15:00 IST (no fresh entries)');
  }

  return {
    active: reasons.length > 0,
    reasons,
    istTimeLabel: clock.timeLabel,
    istDateKey: clock.dateKey,
    checks: {
      adxBelow20: adxLow,
      insideCpr: Boolean(insideCpr),
      nearVwapChop,
      inOpeningChaos,
      inMiddayChop,
      after1500,
    },
  };
}

/**
 * Evaluates the rebuilt 10 Live NIFTY 50 Technical Indicators on 5m candles (+ 1H EMAs + prior day OHLC + VIX).
 */
export function evaluateNifty10DashboardIndicators({
  intradayCandles = [],
  volumeCandles = [],
  hourlyCandles = [],
  dailyCandles = [],
  livePrice = null,
  vix = null,
  timeframeLabel = '5m',
  nowIso = new Date().toISOString(),
} = {}) {
  const bars5m = normalizeOhlcCandles(intradayCandles);
  const volBarsNorm = normalizeOhlcCandles(volumeCandles);
  const dailyNorm = normalizeOhlcCandles(dailyCandles);
  const hourlyNorm = normalizeOhlcCandles(hourlyCandles);

  const effectiveHourly =
    hourlyNorm.length >= 50
      ? hourlyNorm
      : String(timeframeLabel).toUpperCase() === '1H' && bars5m.length >= 50
      ? bars5m
      : resampleToHourlyCandles(bars5m);

  const last5m = bars5m.length ? bars5m[bars5m.length - 1] : null;
  const price =
    Number.isFinite(Number(livePrice)) && Number(livePrice) > 0
      ? Number(livePrice)
      : last5m?.close || 0;

  const latestSessionKey = last5m ? getIstClockParts(last5m.ts).dateKey : '';
  const nowIst = getIstClockParts(nowIso);
  const session5m = latestSessionKey
    ? bars5m.filter((c) => getIstClockParts(c.ts).dateKey === latestSessionKey)
    : [];

  // 1. VWAP (session) — weight 7.5%
  const vwapRes = calcVwapSeries(bars5m, volBarsNorm);
  let vwapItem;
  if (!vwapRes?.available || price <= 0) {
    vwapItem = makeWeightedIndicator({
      id: 'vwap',
      name: 'VWAP (Session)',
      weightPct: 7.5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'Real session VWAP volume/candles unavailable',
      signal: 'NEUTRAL',
      meta: { available: false },
    });
  } else {
    const diffPts = price - vwapRes.value;
    const distPct = vwapRes.value > 0 ? (Math.abs(diffPts) / vwapRes.value) * 100 : null;
    let signal = 'NEUTRAL';
    let ruleSummary = `Price ${formatSigned(diffPts)} pts vs VWAP (slope ${vwapRes.slope.toLowerCase()})`;
    if (price > vwapRes.value && vwapRes.slope === 'RISING') {
      signal = 'BUY';
      ruleSummary = `Price above VWAP (+${diffPts.toFixed(1)} pts) & VWAP slope rising`;
    } else if (price < vwapRes.value && vwapRes.slope === 'FALLING') {
      signal = 'SELL';
      ruleSummary = `Price below VWAP (${diffPts.toFixed(1)} pts) & VWAP slope falling`;
    }
    vwapItem = makeWeightedIndicator({
      id: 'vwap',
      name: 'VWAP (Session)',
      weightPct: 7.5,
      valueLabel: `${formatNum(vwapRes.value)} (${vwapRes.slope === 'RISING' ? '↗' : vwapRes.slope === 'FALLING' ? '↘' : '→'} ${formatSigned(diffPts, 1)} pts)`,
      ruleSummary,
      signal,
      meta: {
        available: true,
        vwap: vwapRes.value,
        slope: vwapRes.slope,
        distPct: distPct != null ? round2(distPct * 10) / 10 : null,
        volumeSource: vwapRes.volumeSource,
      },
    });
  }

  // 2. Opening Range (9:15-9:30 IST) — weight 7.5%
  const orBars = session5m.filter((b) => {
    const mins = getIstClockParts(b.ts).totalMins;
    return mins >= 9 * 60 + 15 && mins < 9 * 60 + 30;
  });
  const isTodayBefore930 = latestSessionKey === nowIst.dateKey && nowIst.totalMins < 9 * 60 + 30;
  const sessionHasPost930Bar = session5m.some((b) => getIstClockParts(b.ts).totalMins >= 9 * 60 + 30);

  let orItem;
  if (isTodayBefore930 || (!sessionHasPost930Bar && orBars.length > 0 && orBars.length < 3)) {
    orItem = makeWeightedIndicator({
      id: 'openingRange',
      name: 'Opening Range (9:15–9:30)',
      weightPct: 7.5,
      valueLabel: orBars.length
        ? `Forming (${formatNum(Math.min(...orBars.map((b) => b.low)))} – ${formatNum(Math.max(...orBars.map((b) => b.high)))})`
        : 'Before 09:30 IST',
      ruleSummary: 'NEUTRAL before 09:30 IST — waiting for 15-min range lock',
      signal: 'NEUTRAL',
      meta: { available: false, before930: true },
    });
  } else if (!orBars.length || price <= 0) {
    orItem = makeWeightedIndicator({
      id: 'openingRange',
      name: 'Opening Range (9:15–9:30)',
      weightPct: 7.5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'First 15-min (09:15–09:30 IST) candles unavailable',
      signal: 'NEUTRAL',
      meta: { available: false },
    });
  } else {
    const orHigh = Math.max(...orBars.map((b) => b.high));
    const orLow = Math.min(...orBars.map((b) => b.low));
    let signal = 'NEUTRAL';
    let ruleSummary = `Price ${formatNum(price)} inside OR (${formatNum(orLow)}–${formatNum(orHigh)})`;
    if (price > orHigh) {
      signal = 'BUY';
      ruleSummary = `Breakout +${(price - orHigh).toFixed(1)} pts above OR High (${formatNum(orHigh)})`;
    } else if (price < orLow) {
      signal = 'SELL';
      ruleSummary = `Breakdown -${(orLow - price).toFixed(1)} pts below OR Low (${formatNum(orLow)})`;
    }
    orItem = makeWeightedIndicator({
      id: 'openingRange',
      name: 'Opening Range (9:15–9:30)',
      weightPct: 7.5,
      valueLabel: `${formatNum(orLow)} – ${formatNum(orHigh)}`,
      ruleSummary,
      signal,
      meta: { available: true, orHigh: round2(orHigh), orLow: round2(orLow) },
    });
  }

  // 3. ADX (14) with +DI / -DI — weight 5%
  const adxRes = calcAdxSeries(bars5m, 14);
  let adxItem;
  if (!adxRes) {
    adxItem = makeWeightedIndicator({
      id: 'adx14',
      name: 'ADX (14) & +DI / -DI',
      weightPct: 5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'Need at least 29 5m candles for ADX(14)',
      signal: 'NEUTRAL',
      meta: { available: false },
    });
  } else {
    let signal = 'NEUTRAL';
    let ruleSummary = `ADX ${adxRes.adx.toFixed(1)} < 20 (choppy non-trending market)`;
    if (adxRes.adx > 20 && adxRes.plusDi > adxRes.minusDi) {
      signal = 'BUY';
      ruleSummary = `Strong trend (ADX ${adxRes.adx.toFixed(1)} > 20) & +DI > -DI`;
    } else if (adxRes.adx > 20 && adxRes.minusDi > adxRes.plusDi) {
      signal = 'SELL';
      ruleSummary = `Strong trend (ADX ${adxRes.adx.toFixed(1)} > 20) & -DI > +DI`;
    } else if (adxRes.adx >= 20) {
      ruleSummary = `ADX ${adxRes.adx.toFixed(1)} with balanced +DI/-DI`;
    }
    adxItem = makeWeightedIndicator({
      id: 'adx14',
      name: 'ADX (14) & +DI / -DI',
      weightPct: 5,
      valueLabel: `ADX ${adxRes.adx.toFixed(1)} (+DI ${adxRes.plusDi.toFixed(1)} / -DI ${adxRes.minusDi.toFixed(1)})`,
      ruleSummary,
      signal,
      meta: { available: true, ...adxRes },
    });
  }

  // 4. RSI (14) — weight 5%
  const closes5m = bars5m.map((b) => b.close);
  const rsi = calcWilderRsi(closes5m, 14);
  let rsiItem;
  if (rsi == null) {
    rsiItem = makeWeightedIndicator({
      id: 'rsi14',
      name: 'RSI (14, 5m)',
      weightPct: 5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'Need at least 15 5m candles for RSI(14)',
      signal: 'NEUTRAL',
      meta: { available: false },
    });
  } else {
    const rsiRounded = round2(rsi);
    let signal = 'NEUTRAL';
    let valueLabel = `RSI ${rsiRounded.toFixed(1)}`;
    let ruleSummary = `Neutral band (45–55) at ${rsiRounded.toFixed(1)}`;
    if (rsi >= 75) {
      signal = 'NEUTRAL';
      valueLabel = `RSI ${rsiRounded.toFixed(1)} (OB)`;
      ruleSummary = `Overbought >= 75 — flagged NEUTRAL (avoid chasing)`;
    } else if (rsi <= 25) {
      signal = 'NEUTRAL';
      valueLabel = `RSI ${rsiRounded.toFixed(1)} (OS)`;
      ruleSummary = `Oversold <= 25 — flagged NEUTRAL (bounce risk)`;
    } else if (rsi > 55) {
      signal = 'BUY';
      ruleSummary = `Bullish momentum ${rsiRounded.toFixed(1)} (in 55–75 zone)`;
    } else if (rsi < 45) {
      signal = 'SELL';
      ruleSummary = `Bearish momentum ${rsiRounded.toFixed(1)} (in 25–45 zone)`;
    }
    rsiItem = makeWeightedIndicator({
      id: 'rsi14',
      name: 'RSI (14, 5m)',
      weightPct: 5,
      valueLabel,
      ruleSummary,
      signal,
      meta: {
        available: true,
        rsi: rsiRounded,
        overbought: rsi >= 75,
        oversold: rsi <= 25,
      },
    });
  }

  // 5. Volume vs 20-bar average (5m) — weight 5%
  const spotWithVol = bars5m.filter((b) => b.volume > 0);
  const futWithVol = volBarsNorm.filter((b) => b.volume > 0);
  const volBarsActive = spotWithVol.length >= 21 ? spotWithVol : futWithVol;
  const volSourceLabel = spotWithVol.length >= 21 ? 'Spot' : 'FUT';

  let volItem;
  if (volBarsActive.length < 21) {
    volItem = makeWeightedIndicator({
      id: 'volumeRatio',
      name: 'Volume vs 20-Bar Avg (5m)',
      weightPct: 5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'Live 5m volume unavailable — shown without fake numbers',
      signal: 'NEUTRAL',
      meta: { available: false },
    });
  } else {
    const lastVolBar = volBarsActive[volBarsActive.length - 1];
    const prior20 = volBarsActive.slice(-21, -1);
    const avg20 = prior20.reduce((sum, b) => sum + b.volume, 0) / prior20.length;
    const ratio = avg20 > 0 ? lastVolBar.volume / avg20 : 0;
    const bullishBar = lastVolBar.close > lastVolBar.open;
    const bearishBar = lastVolBar.close < lastVolBar.open;
    let signal = 'NEUTRAL';
    let ruleSummary = `${ratio.toFixed(2)}x avg — ${
      ratio < 1 ? 'below 20-bar average' : ratio <= 1.2 ? 'below >1.2x breakout threshold' : 'flat doji candle'
    }`;
    if (ratio > 1.2 && bullishBar) {
      signal = 'BUY';
      ruleSummary = `Bullish 5m bar with ${ratio.toFixed(2)}x volume (>1.2x avg)`;
    } else if (ratio > 1.2 && bearishBar) {
      signal = 'SELL';
      ruleSummary = `Bearish 5m bar with ${ratio.toFixed(2)}x volume (>1.2x avg)`;
    }
    volItem = makeWeightedIndicator({
      id: 'volumeRatio',
      name: 'Volume vs 20-Bar Avg (5m)',
      weightPct: 5,
      valueLabel: `${ratio.toFixed(2)}x (${formatCompactVolume(lastVolBar.volume)} / ${formatCompactVolume(avg20)} ${volSourceLabel})`,
      ruleSummary,
      signal,
      meta: {
        available: true,
        ratio: round2(ratio),
        lastVolume: lastVolBar.volume,
        avg20Volume: Math.round(avg20),
        volumeSource: volSourceLabel,
      },
    });
  }

  // Completed previous trading day candle for Indicators 6 & 7
  const prevDaily = pickPrevCompletedDailyCandle(dailyNorm, latestSessionKey);

  // 6. CPR (previous day pivot, TC, BC) — weight 5%
  let cprMeta = null;
  let cprItem;
  if (!prevDaily || price <= 0) {
    cprItem = makeWeightedIndicator({
      id: 'cpr',
      name: 'CPR (Pivot / TC / BC)',
      weightPct: 5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'Previous trading day daily OHLC unavailable',
      signal: 'NEUTRAL',
      meta: { available: false },
    });
  } else {
    const pivot = (prevDaily.high + prevDaily.low + prevDaily.close) / 3;
    const bcRaw = (prevDaily.high + prevDaily.low) / 2;
    const tcRaw = 2 * pivot - bcRaw;
    const tc = Math.max(bcRaw, tcRaw);
    const bc = Math.min(bcRaw, tcRaw);
    const widthPts = tc - bc;
    const widthPct = pivot > 0 ? (widthPts / pivot) * 100 : 0;
    const widthRegime = widthPct < 0.25 ? 'Narrow' : 'Wide';
    const regimeHint = widthRegime === 'Narrow' ? 'trend day likely' : 'range day likely';
    cprMeta = {
      available: true,
      pivot: round2(pivot),
      tc: round2(tc),
      bc: round2(bc),
      widthPts: round2(widthPts),
      widthPct: round2(widthPct),
      widthRegime,
    };

    let signal = 'NEUTRAL';
    let ruleSummary = `Inside CPR (${formatNum(bc)}–${formatNum(tc)}) · ${widthRegime} (${regimeHint})`;
    if (price > tc) {
      signal = 'BUY';
      ruleSummary = `Above TC (${formatNum(tc)}) · ${widthRegime} CPR (${regimeHint})`;
    } else if (price < bc) {
      signal = 'SELL';
      ruleSummary = `Below BC (${formatNum(bc)}) · ${widthRegime} CPR (${regimeHint})`;
    }
    cprItem = makeWeightedIndicator({
      id: 'cpr',
      name: 'CPR (Pivot / TC / BC)',
      weightPct: 5,
      valueLabel: `TC ${formatNum(tc)} · P ${formatNum(pivot)} · BC ${formatNum(bc)} (${widthRegime} ${widthPct.toFixed(2)}%)`,
      ruleSummary,
      signal,
      meta: cprMeta,
    });
  }

  // 7. Previous Day High / Low (PDH / PDL) — weight 5%
  let pdhItem;
  if (!prevDaily || price <= 0) {
    pdhItem = makeWeightedIndicator({
      id: 'pdhPdl',
      name: 'Prev Day High / Low (PDH/PDL)',
      weightPct: 5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'Previous trading day high/low unavailable',
      signal: 'NEUTRAL',
      meta: { available: false },
    });
  } else {
    const pdh = prevDaily.high;
    const pdl = prevDaily.low;
    const distPdh = Math.abs(price - pdh);
    const distPdl = Math.abs(price - pdl);
    const nearestLabel = distPdh <= distPdl ? 'PDH' : 'PDL';
    const nearestPts = Math.min(distPdh, distPdl);
    let signal = 'NEUTRAL';
    let ruleSummary = `Between PDH & PDL · ${nearestPts.toFixed(1)} pts from ${nearestLabel}`;
    if (price > pdh) {
      signal = 'BUY';
      ruleSummary = `Above PDH (${formatNum(pdh)}) by +${(price - pdh).toFixed(1)} pts · nearest: PDH`;
    } else if (price < pdl) {
      signal = 'SELL';
      ruleSummary = `Below PDL (${formatNum(pdl)}) by -${(pdl - price).toFixed(1)} pts · nearest: PDL`;
    }
    pdhItem = makeWeightedIndicator({
      id: 'pdhPdl',
      name: 'Prev Day High / Low (PDH/PDL)',
      weightPct: 5,
      valueLabel: `PDH ${formatNum(pdh)} · PDL ${formatNum(pdl)} (${nearestPts.toFixed(1)} pts to ${nearestLabel})`,
      ruleSummary,
      signal,
      meta: { available: true, pdh: round2(pdh), pdl: round2(pdl), nearestLabel, nearestPts: round2(nearestPts) },
    });
  }

  // 8. Higher-timeframe trend: 1H EMA 20 vs EMA 50 plus price — weight 5%
  let htfItem;
  if (effectiveHourly.length < 50 || price <= 0) {
    htfItem = makeWeightedIndicator({
      id: 'htfEmaTrend',
      name: '1H Trend (EMA 20 / 50)',
      weightPct: 5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'Need at least 50 1H candles for EMA 20 & EMA 50',
      signal: 'NEUTRAL',
      meta: { available: false },
    });
  } else {
    const hCloses = effectiveHourly.map((b) => b.close);
    const ema20Arr = calcEmaValues(hCloses, 20);
    const ema50Arr = calcEmaValues(hCloses, 50);
    const ema20 = ema20Arr[ema20Arr.length - 1];
    const ema50 = ema50Arr[ema50Arr.length - 1];
    let signal = 'NEUTRAL';
    let ruleSummary = `Mixed 1H alignment vs EMA 20 (${formatNum(ema20)}) & EMA 50 (${formatNum(ema50)})`;
    if (price > ema20 && ema20 > ema50) {
      signal = 'BUY';
      ruleSummary = `1H Uptrend: Price > EMA 20 > EMA 50`;
    } else if (price < ema20 && ema20 < ema50) {
      signal = 'SELL';
      ruleSummary = `1H Downtrend: Price < EMA 20 < EMA 50`;
    }
    htfItem = makeWeightedIndicator({
      id: 'htfEmaTrend',
      name: '1H Trend (EMA 20 / 50)',
      weightPct: 5,
      valueLabel: `E20 ${formatNum(ema20)} · E50 ${formatNum(ema50)}`,
      ruleSummary,
      signal,
      meta: { available: true, ema20: round2(ema20), ema50: round2(ema50) },
    });
  }

  // 9. ATR (14, 5m) — weight 2.5% (Non-directional)
  const atrSeries = calcWilderAtrSeries(bars5m, 14);
  let atrItem;
  if (atrSeries.length < 20) {
    atrItem = makeWeightedIndicator({
      id: 'atr14',
      name: 'ATR (14, 5m) Volatility',
      weightPct: 2.5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'Need at least 34 5m candles for ATR(14) 20-period baseline',
      signal: 'NEUTRAL',
      isDirectional: false,
      meta: { available: false },
    });
  } else {
    const atrNow = atrSeries[atrSeries.length - 1];
    const last20 = atrSeries.slice(-20);
    const atrAvg20 = last20.reduce((s, v) => s + v, 0) / last20.length;
    const atrRatioPct = atrAvg20 > 0 ? (atrNow / atrAvg20) * 100 : 100;
    const stopPts = round2(atrNow);
    const targetMinPts = round2(atrNow * 1.5);
    const targetMaxPts = round2(atrNow * 2.0);
    let badge = 'NEUTRAL';
    let ruleSummary = `Normal vol (${atrRatioPct.toFixed(0)}% of 20-bar ATR avg) · Non-directional`;
    if (atrRatioPct < 70) {
      badge = 'LOW VOL';
      ruleSummary = `Quiet vol (${atrRatioPct.toFixed(0)}% < 70% of 20-bar avg) · Expect tight swings`;
    } else if (atrRatioPct > 150) {
      badge = 'HIGH VOL';
      ruleSummary = `Expanded vol (${atrRatioPct.toFixed(0)}% > 150% of 20-bar avg) · Widen stops`;
    }
    atrItem = makeWeightedIndicator({
      id: 'atr14',
      name: 'ATR (14, 5m) Volatility',
      weightPct: 2.5,
      valueLabel: `${atrNow.toFixed(1)} pts · SL ${stopPts.toFixed(1)} · Tgt ${targetMinPts.toFixed(1)}–${targetMaxPts.toFixed(1)}`,
      ruleSummary,
      signal: badge,
      isDirectional: false,
      meta: {
        available: true,
        atrNow: round2(atrNow),
        atrAvg20: round2(atrAvg20),
        atrRatioPct: round2(atrRatioPct),
        stopPts,
        targetMinPts,
        targetMaxPts,
      },
    });
  }

  // 10. India VIX — weight 2.5%
  let vixItem;
  const vixVal = Number(vix?.value);
  if (!Number.isFinite(vixVal) || vixVal <= 0) {
    vixItem = makeWeightedIndicator({
      id: 'vix',
      name: 'India VIX',
      weightPct: 2.5,
      valueLabel: 'Data unavailable',
      ruleSummary: 'Live India VIX feed unavailable',
      signal: 'NEUTRAL',
      meta: { available: false },
    });
  } else {
    const chg = Number.isFinite(Number(vix.change))
      ? Number(vix.change)
      : Number.isFinite(Number(vix.prevClose))
      ? vixVal - Number(vix.prevClose)
      : Number(vix.changePct || 0);
    const chgPct = Number.isFinite(Number(vix.changePct)) ? Number(vix.changePct) : 0;
    const falling = chg < 0 || chgPct < 0;
    const rising = chg > 0 || chgPct > 0;
    let signal = 'NEUTRAL';
    let ruleSummary = `VIX ${vixVal.toFixed(2)} (${falling ? 'falling' : rising ? 'rising' : 'flat'}) — neutral volatility bias`;
    if (falling && vixVal < 15) {
      signal = 'BUY';
      ruleSummary = `VIX falling & ${vixVal.toFixed(2)} < 15 — supportive bullish risk regime`;
    } else if (rising && vixVal > 18) {
      signal = 'SELL';
      ruleSummary = `VIX rising & ${vixVal.toFixed(2)} > 18 — elevated fear / bearish bias`;
    }
    vixItem = makeWeightedIndicator({
      id: 'vix',
      name: 'India VIX',
      weightPct: 2.5,
      valueLabel: `VIX ${vixVal.toFixed(2)} (${formatSigned(chg)} / ${formatSigned(chgPct)}%)`,
      ruleSummary,
      signal,
      meta: { available: true, value: round2(vixVal), change: round2(chg), changePct: round2(chgPct) },
    });
  }

  const items = [
    vwapItem,
    orItem,
    adxItem,
    rsiItem,
    volItem,
    cprItem,
    pdhItem,
    htfItem,
    atrItem,
    vixItem,
  ];

  const buyCount = items.filter((i) => i.signal === 'BUY').length;
  const sellCount = items.filter((i) => i.signal === 'SELL').length;
  const neutralCount = items.length - buyCount - sellCount;

  const buyPct = round2(items.reduce((s, i) => s + Number(i.buyPct || 0), 0));
  const sellPct = round2(items.reduce((s, i) => s + Number(i.sellPct || 0), 0));
  const score = round2(buyPct - sellPct);
  const maxScore = 50;
  const scorePct = round2((score / maxScore) * 100);

  const dashboardVerdict =
    score >= 20 ? 'LONG BIAS' : score <= -20 ? 'SHORT BIAS' : 'NO TRADE / WAIT';

  const noTradeFilters = evaluateNoTradeFilters({
    price,
    adx: adxRes?.adx ?? null,
    vwap: vwapRes?.available ? vwapRes.value : null,
    cpr: cprMeta,
    nowIso,
  });

  const verdict = noTradeFilters.active ? 'WAIT' : dashboardVerdict;

  return {
    schemaVersion: 2,
    timeframe: timeframeLabel || '5m',
    livePrice: price > 0 ? round2(price) : null,
    candleCount: bars5m.length,
    hourlyCandleCount: effectiveHourly.length,
    updatedAtIst: `${nowIst.dateKey} ${nowIst.timeLabel}`,
    buyCount,
    sellCount,
    neutralCount,
    buyPct,
    sellPct,
    maxWeight: maxScore,
    score,
    maxScore,
    scorePct,
    dashboardVerdict,
    verdict,
    noTradeFilters,
    items,
  };
}

