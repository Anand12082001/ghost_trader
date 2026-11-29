import { calcEmaSeries, calcRsi, calcSupertrend } from './technicalIndicators.js';

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function parseCandleStats(c) {
  if (!Array.isArray(c) || c.length < 5) return null;
  const open = Number(c[1]);
  const high = Number(c[2]);
  const low = Number(c[3]);
  const close = Number(c[4]);
  const range = Math.max(high - low, 0.0001);
  const body = Math.abs(close - open);
  const upperWick = high - Math.max(open, close);
  const lowerWick = Math.min(open, close) - low;
  return {
    ts: Number(c[0]),
    open,
    high,
    low,
    close,
    range,
    body,
    bodyRatio: body / range,
    upperWick,
    lowerWick,
    isBull: close > open,
    isBear: close < open,
  };
}

/**
 * Detects classic 1-candle, 2-candle, and 3-candle Japanese candlestick patterns
 * across the latest completed/live bars of any timeframe chart.
 */
export function detectCandlestickPatterns(candles = []) {
  if (!Array.isArray(candles) || candles.length < 3) {
    return [];
  }

  const parsed = candles.slice(-12).map(parseCandleStats).filter(Boolean);
  if (parsed.length < 3) return [];

  const n = parsed.length;
  const c1 = parsed[n - 3];
  const c2 = parsed[n - 2]; // previous bar
  const c3 = parsed[n - 1]; // latest bar
  const patterns = [];

  const add = (name, bias, strength, note) => {
    if (!patterns.some((p) => p.name === name)) {
      patterns.push({ name, bias, strength, note });
    }
  };

  // Determine short-term prior slope across recent 5 bars for reversal context
  const lookStart = parsed[Math.max(0, n - 6)].close;
  const priorDown = c2.close < lookStart * 0.997;
  const priorUp = c2.close > lookStart * 1.003;

  // --- Single-candle patterns (latest bar c3, also inspect c2 if c3 just closed inside/following) ---
  if (c3.bodyRatio >= 0.76) {
    if (c3.isBull) add('Bullish Marubozu', 'BULLISH', 2, 'Strong buyer-dominated full-body candle');
    if (c3.isBear) add('Bearish Marubozu', 'BEARISH', 2, 'Strong seller-dominated full-body candle');
  }

  if (c3.bodyRatio <= 0.14) {
    if (c3.lowerWick >= c3.range * 0.55 && c3.upperWick <= c3.range * 0.2) {
      add('Dragonfly Doji', 'BULLISH', 2, 'Long lower shadow rejection from intraday lows');
    } else if (c3.upperWick >= c3.range * 0.55 && c3.lowerWick <= c3.range * 0.2) {
      add('Gravestone Doji', 'BEARISH', 2, 'Long upper wick supply rejection at highs');
    } else {
      add('Doji Indecision', 'NEUTRAL', 1, 'Tight open-close equilibrium ahead of directional break');
    }
  } else {
    if (c3.lowerWick >= c3.body * 2 && c3.upperWick <= c3.body * 0.45) {
      if (priorDown) add('Hammer', 'BULLISH', 2, 'Bullish bottom reversal wick after downswing');
      else if (priorUp) add('Hanging Man', 'BEARISH', 1, 'Upper-range lower-wick warning after rally');
    }
    if (c3.upperWick >= c3.body * 2 && c3.lowerWick <= c3.body * 0.45) {
      if (priorUp) add('Shooting Star', 'BEARISH', 2, 'Bearish rejection wick at swing high');
      else if (priorDown) add('Inverted Hammer', 'BULLISH', 1, 'Potential bottom reversal probe after decline');
    }
  }

  // --- Two-candle patterns (c2 -> c3) ---
  if (
    c2.isBear &&
    c3.isBull &&
    c3.close >= c2.open &&
    c3.open <= c2.close &&
    c3.body > c2.body * 1.05
  ) {
    add('Bullish Engulfing', 'BULLISH', 3, 'Buyers completely engulfed prior bearish candle body');
  } else if (
    c2.isBull &&
    c3.isBear &&
    c3.open >= c2.close &&
    c3.close <= c2.open &&
    c3.body > c2.body * 1.05
  ) {
    add('Bearish Engulfing', 'BEARISH', 3, 'Sellers completely engulfed prior bullish candle body');
  }

  if (c3.high <= c2.high && c3.low >= c2.low) {
    if (c2.isBear && c3.isBull && c3.close < c2.open && c3.open > c2.close) {
      add('Bullish Harami / Inside Bar', 'BULLISH', 2, 'Bullish contraction inside prior red bar');
    } else if (c2.isBull && c3.isBear && c3.open < c2.close && c3.close > c2.open) {
      add('Bearish Harami / Inside Bar', 'BEARISH', 2, 'Bearish contraction inside prior green bar');
    } else {
      add('Inside Bar Coil', 'NEUTRAL', 2, `Breakout setup above ₹${round2(c2.high)} or below ₹${round2(c2.low)}`);
    }
  }

  const lowDiffPct = Math.abs(c3.low - c2.low) / Math.max(c2.low, 1);
  const highDiffPct = Math.abs(c3.high - c2.high) / Math.max(c2.high, 1);
  if (c2.isBear && c3.isBull && lowDiffPct <= 0.0012 && priorDown) {
    add('Tweezer Bottom', 'BULLISH', 2, `Double rejection floor near ₹${round2(Math.min(c2.low, c3.low))}`);
  }
  if (c2.isBull && c3.isBear && highDiffPct <= 0.0012 && priorUp) {
    add('Tweezer Top', 'BEARISH', 2, `Double supply ceiling near ₹${round2(Math.max(c2.high, c3.high))}`);
  }

  const c2Mid = (c2.open + c2.close) / 2;
  if (
    c2.isBear &&
    c3.isBull &&
    c3.open <= c2.low * 1.002 &&
    c3.close > c2Mid &&
    c3.close < c2.open
  ) {
    add('Piercing Line', 'BULLISH', 2, 'Bullish close reclaimed more than half of prior red candle');
  }
  if (
    c2.isBull &&
    c3.isBear &&
    c3.open >= c2.high * 0.998 &&
    c3.close < c2Mid &&
    c3.close > c2.open
  ) {
    add('Dark Cloud Cover', 'BEARISH', 2, 'Bearish rejection sliced below midpoint of prior green candle');
  }

  // --- Three-candle patterns (c1 -> c2 -> c3) ---
  if (
    c1.isBear &&
    c1.bodyRatio >= 0.4 &&
    c2.bodyRatio <= 0.32 &&
    c3.isBull &&
    c3.close >= (c1.open + c1.close) / 2
  ) {
    add('Morning Star', 'BULLISH', 3, 'Classic 3-candle bullish bottom reversal');
  }
  if (
    c1.isBull &&
    c1.bodyRatio >= 0.4 &&
    c2.bodyRatio <= 0.32 &&
    c3.isBear &&
    c3.close <= (c1.open + c1.close) / 2
  ) {
    add('Evening Star', 'BEARISH', 3, 'Classic 3-candle bearish top reversal');
  }
  if (
    c1.isBull &&
    c2.isBull &&
    c3.isBull &&
    c2.close > c1.close &&
    c3.close > c2.close &&
    c1.bodyRatio >= 0.45 &&
    c2.bodyRatio >= 0.45 &&
    c3.bodyRatio >= 0.45
  ) {
    add('Three White Soldiers', 'BULLISH', 3, 'Three consecutive expanding bullish momentum candles');
  }
  if (
    c1.isBear &&
    c2.isBear &&
    c3.isBear &&
    c2.close < c1.close &&
    c3.close < c2.close &&
    c1.bodyRatio >= 0.45 &&
    c2.bodyRatio >= 0.45 &&
    c3.bodyRatio >= 0.45
  ) {
    add('Three Black Crows', 'BEARISH', 3, 'Three consecutive expanding bearish breakdown candles');
  }

  return patterns.sort((a, b) => b.strength - a.strength);
}

/**
 * Extracts swing peaks & troughs and detects classic geometric Chart Patterns:
 * Double Top/Bottom, Head & Shoulders / Inverse H&S, Ascending/Descending/Symmetrical Triangle,
 * Rising/Falling Wedge, and Flag/Range Breakout Channel.
 */
export function detectChartPatterns(candles = []) {
  if (!Array.isArray(candles) || candles.length < 18) {
    return [];
  }

  const window = candles.slice(-70);
  const lookback = 2;
  const highs = [];
  const lows = [];

  for (let i = lookback; i < window.length - lookback; i++) {
    const hi = Number(window[i][2]);
    const lo = Number(window[i][3]);
    let isPeak = true;
    let isTrough = true;
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (Number(window[j][2]) > hi || (j > i && Number(window[j][2]) === hi)) isPeak = false;
      if (Number(window[j][3]) < lo || (j > i && Number(window[j][3]) === lo)) isTrough = false;
    }
    if (isPeak) highs.push({ idx: i, price: round2(hi) });
    if (isTrough) lows.push({ idx: i, price: round2(lo) });
  }

  const latestClose = Number(window[window.length - 1][4]);
  const patterns = [];
  const add = (name, bias, status, keyLevel, description) => {
    if (!patterns.some((p) => p.name === name)) {
      patterns.push({ name, bias, status, keyLevel: round2(keyLevel), description });
    }
  };

  // 1. Double Top (M) / Double Bottom (W)
  if (highs.length >= 2) {
    const p1 = highs[highs.length - 2];
    const p2 = highs[highs.length - 1];
    const valleyCandidates = lows.filter((l) => l.idx > p1.idx && l.idx < p2.idx);
    const neckline = valleyCandidates.length
      ? Math.min(...valleyCandidates.map((v) => v.price))
      : Math.min(...window.slice(p1.idx, p2.idx + 1).map((b) => Number(b[3])));
    const peakDiffPct = Math.abs(p2.price - p1.price) / Math.max(p1.price, 1);
    const depthPct = (Math.max(p1.price, p2.price) - neckline) / Math.max(p1.price, 1);

    if (peakDiffPct <= 0.015 && depthPct >= 0.012) {
      const broken = latestClose < neckline;
      add(
        'Double Top (M-Pattern)',
        'BEARISH',
        broken ? 'CONFIRMED BREAKDOWN' : 'FORMING BELOW RESISTANCE',
        neckline,
        `Twin peaks near ₹${round2(p1.price)} / ₹${round2(p2.price)}; neckline at ₹${round2(neckline)}`
      );
    }
  }

  if (lows.length >= 2) {
    const t1 = lows[lows.length - 2];
    const t2 = lows[lows.length - 1];
    const peakCandidates = highs.filter((h) => h.idx > t1.idx && h.idx < t2.idx);
    const neckline = peakCandidates.length
      ? Math.max(...peakCandidates.map((p) => p.price))
      : Math.max(...window.slice(t1.idx, t2.idx + 1).map((b) => Number(b[2])));
    const troughDiffPct = Math.abs(t2.price - t1.price) / Math.max(t1.price, 1);
    const heightPct = (neckline - Math.min(t1.price, t2.price)) / Math.max(t1.price, 1);

    if (troughDiffPct <= 0.015 && heightPct >= 0.012) {
      const broken = latestClose > neckline;
      add(
        'Double Bottom (W-Pattern)',
        'BULLISH',
        broken ? 'CONFIRMED BREAKOUT' : 'FORMING ABOVE SUPPORT',
        neckline,
        `Twin troughs near ₹${round2(t1.price)} / ₹${round2(t2.price)}; neckline at ₹${round2(neckline)}`
      );
    }
  }

  // 2. Head & Shoulders / Inverse Head & Shoulders
  if (highs.length >= 3) {
    const ls = highs[highs.length - 3];
    const head = highs[highs.length - 2];
    const rs = highs[highs.length - 1];
    const shoulderSym = Math.abs(ls.price - rs.price) / Math.max(head.price, 1);
    if (head.price > ls.price * 1.005 && head.price > rs.price * 1.005 && shoulderSym <= 0.025) {
      const neckLows = lows.filter((l) => l.idx > ls.idx && l.idx < rs.idx);
      const neckline = neckLows.length ? Math.min(...neckLows.map((l) => l.price)) : latestClose;
      add(
        'Head & Shoulders',
        'BEARISH',
        latestClose < neckline ? 'CONFIRMED BREAKDOWN' : 'NECKLINE WATCH',
        neckline,
        `Head ₹${head.price}, Shoulders ₹${ls.price} / ₹${rs.price}, Neckline ₹${round2(neckline)}`
      );
    }
  }

  if (lows.length >= 3) {
    const ls = lows[lows.length - 3];
    const head = lows[lows.length - 2];
    const rs = lows[lows.length - 1];
    const shoulderSym = Math.abs(ls.price - rs.price) / Math.max(head.price, 1);
    if (head.price < ls.price * 0.995 && head.price < rs.price * 0.995 && shoulderSym <= 0.025) {
      const neckHighs = highs.filter((h) => h.idx > ls.idx && h.idx < rs.idx);
      const neckline = neckHighs.length ? Math.max(...neckHighs.map((h) => h.price)) : latestClose;
      add(
        'Inverse Head & Shoulders',
        'BULLISH',
        latestClose > neckline ? 'CONFIRMED BREAKOUT' : 'NECKLINE WATCH',
        neckline,
        `Head ₹${head.price}, Shoulders ₹${ls.price} / ₹${rs.price}, Neckline ₹${round2(neckline)}`
      );
    }
  }

  // 3. Triangles, Wedges & Parallel Trend Channels from last 2 peaks & troughs
  if (highs.length >= 2 && lows.length >= 2) {
    const hA = highs[highs.length - 2];
    const hB = highs[highs.length - 1];
    const lA = lows[lows.length - 2];
    const lB = lows[lows.length - 1];

    const hSlopePct = (hB.price - hA.price) / Math.max(hA.price, 1);
    const lSlopePct = (lB.price - lA.price) / Math.max(lA.price, 1);
    const flatTol = 0.0045;

    if (Math.abs(hSlopePct) <= flatTol && lSlopePct > flatTol) {
      add(
        'Ascending Triangle',
        'BULLISH',
        latestClose > hB.price ? 'CONFIRMED BREAKOUT' : 'FORMING',
        hB.price,
        `Flat resistance ~₹${hB.price} with rising higher lows (₹${lA.price} → ₹${lB.price})`
      );
    } else if (Math.abs(lSlopePct) <= flatTol && hSlopePct < -flatTol) {
      add(
        'Descending Triangle',
        'BEARISH',
        latestClose < lB.price ? 'CONFIRMED BREAKDOWN' : 'FORMING',
        lB.price,
        `Flat support ~₹${lB.price} with lower highs (₹${hA.price} → ₹${hB.price})`
      );
    } else if (hSlopePct < -flatTol && lSlopePct > flatTol) {
      add(
        'Symmetrical Triangle (Volatility Coil)',
        latestClose >= hB.price ? 'BULLISH' : latestClose <= lB.price ? 'BEARISH' : 'NEUTRAL',
        latestClose > hB.price ? 'UPSIDE BREAKOUT' : latestClose < lB.price ? 'DOWNSIDE BREAKDOWN' : 'COILING',
        latestClose > hB.price ? hB.price : lB.price,
        `Converging highs ₹${hA.price}→₹${hB.price} and lows ₹${lA.price}→₹${lB.price}`
      );
    } else if (hSlopePct > flatTol && lSlopePct > flatTol && lSlopePct > hSlopePct * 1.1) {
      add(
        'Rising Wedge',
        'BEARISH',
        latestClose < lB.price ? 'CONFIRMED BREAKDOWN' : 'BEARISH WEDGE WATCH',
        lB.price,
        `Upward converging slopes squeezing support at ₹${lB.price}`
      );
    } else if (hSlopePct < -flatTol && lSlopePct < -flatTol && Math.abs(hSlopePct) > Math.abs(lSlopePct) * 1.1) {
      add(
        'Falling Wedge',
        'BULLISH',
        latestClose > hB.price ? 'CONFIRMED BREAKOUT' : 'BULLISH WEDGE WATCH',
        hB.price,
        `Downward converging slopes testing resistance breakout above ₹${hB.price}`
      );
    } else if (hSlopePct > flatTol && lSlopePct > flatTol) {
      add(
        'Rising Price Channel',
        'BULLISH',
        latestClose >= lB.price ? 'TRENDING HIGHER' : 'CHANNEL SUPPORT BREAK',
        lB.price,
        `Higher highs (₹${hB.price}) and higher lows (₹${lB.price})`
      );
    } else if (hSlopePct < -flatTol && lSlopePct < -flatTol) {
      add(
        'Falling Price Channel',
        'BEARISH',
        latestClose <= hB.price ? 'TRENDING LOWER' : 'CHANNEL RESISTANCE TEST',
        hB.price,
        `Lower highs (₹${hB.price}) and lower lows (₹${lB.price})`
      );
    }
  }

  // 4. Recent Flag / Darvas Tight Box Breakout check (last 8 bars vs prior impulse)
  if (patterns.length === 0 && window.length >= 20) {
    const box = window.slice(-10, -1);
    const boxHigh = Math.max(...box.map((b) => Number(b[2])));
    const boxLow = Math.min(...box.map((b) => Number(b[3])));
    const widthPct = (boxHigh - boxLow) / Math.max(boxLow, 1);
    if (widthPct <= 0.025) {
      if (latestClose > boxHigh) {
        add(
          'Consolidation Box Breakout',
          'BULLISH',
          'CONFIRMED BREAKOUT',
          boxHigh,
          `Broke above ₹${round2(boxHigh)} after tight ${(widthPct * 100).toFixed(2)}% consolidation`
        );
      } else if (latestClose < boxLow) {
        add(
          'Consolidation Box Breakdown',
          'BEARISH',
          'CONFIRMED BREAKDOWN',
          boxLow,
          `Slipped below ₹${round2(boxLow)} after tight ${(widthPct * 100).toFixed(2)}% range`
        );
      } else {
        add(
          'Range Consolidation Box',
          'NEUTRAL',
          'RANGE COIL',
          boxHigh,
          `Tight range ₹${round2(boxLow)}–₹${round2(boxHigh)} awaiting breakout`
        );
      }
    }
  }

  return patterns.slice(0, 3);
}

/**
 * Evaluates a single timeframe (Weekly, Daily, Hourly, or Lower 15m/5m) across
 * trend structure, RSI, EMA 20/50, Supertrend, Candlestick Patterns, and Chart Patterns.
 */
export function analyzeTimeframeSnapshot({ label, intervalKey, candles = [], spotPrice = null }) {
  if (!Array.isArray(candles) || candles.length < 5) {
    return {
      label,
      intervalKey,
      available: false,
      bias: 'INSUFFICIENT DATA',
      score: 0,
      close: spotPrice || null,
      rsi14: null,
      ema20: null,
      supertrendTrend: null,
      candlePatterns: [],
      chartPatterns: [],
    };
  }

  const closes = candles.map((c) => Number(c[4]));
  const lastIdx = closes.length - 1;
  const price = Number(spotPrice ?? closes[lastIdx]);
  const ema20Arr = calcEmaSeries(closes, Math.min(20, Math.max(5, closes.length - 1)));
  const ema50Arr = closes.length >= 25 ? calcEmaSeries(closes, Math.min(50, closes.length - 1)) : [];
  const rsi14 = candles.length >= 16 ? calcRsi(closes, 14) : null;
  const st = candles.length >= 12 ? calcSupertrend(candles, 10, 3) : null;
  const ema20 = ema20Arr[lastIdx] ?? null;
  const ema50 = ema50Arr[lastIdx] ?? null;

  const candlePatterns = detectCandlestickPatterns(candles);
  const chartPatterns = detectChartPatterns(candles);

  let score = 0;
  if (ema20 != null) score += price >= ema20 ? 1 : -1;
  if (ema50 != null) score += price >= ema50 ? 1 : -1;
  if (st?.trend != null) score += st.trend === 1 ? 1.5 : -1.5;
  if (rsi14 != null) {
    if (rsi14 >= 55) score += 1;
    else if (rsi14 <= 45) score -= 1;
  }

  for (const cp of candlePatterns.slice(0, 2)) {
    if (cp.bias === 'BULLISH') score += cp.strength >= 3 ? 1.2 : 0.6;
    else if (cp.bias === 'BEARISH') score -= cp.strength >= 3 ? 1.2 : 0.6;
  }
  for (const gp of chartPatterns.slice(0, 2)) {
    if (gp.bias === 'BULLISH') score += 1.2;
    else if (gp.bias === 'BEARISH') score -= 1.2;
  }

  const bias = score >= 1.5 ? 'BULLISH' : score <= -1.5 ? 'BEARISH' : 'NEUTRAL';

  return {
    label,
    intervalKey,
    available: true,
    barCount: candles.length,
    close: round2(closes[lastIdx]),
    bias,
    score: round2(score),
    rsi14: rsi14 != null ? round2(rsi14) : null,
    ema20: ema20 != null ? round2(ema20) : null,
    ema50: ema50 != null ? round2(ema50) : null,
    supertrend: st?.value != null ? round2(st.value) : null,
    supertrendTrend: st?.trend ?? null,
    candlePatterns,
    chartPatterns,
  };
}

/**
 * Combines Weekly, Daily, Hourly (1H), and Lower Intraday (15m/5m) analyses into a unified MTF picture.
 */
export function analyzeMultiTimeframeSuite({
  weeklyCandles = [],
  dailyCandles = [],
  hourlyCandles = [],
  lowerCandles = [],
  scalp5mCandles = [],
  lowerLabel = '15m Intraday',
  spotPrice = null,
}) {
  const weekly = analyzeTimeframeSnapshot({ label: 'Weekly (1W)', intervalKey: '1wk', candles: weeklyCandles, spotPrice });
  const daily = analyzeTimeframeSnapshot({ label: 'Daily (1D)', intervalKey: '1d', candles: dailyCandles, spotPrice });
  const hourly = analyzeTimeframeSnapshot({ label: 'Hourly (1H)', intervalKey: '60m', candles: hourlyCandles, spotPrice });
  const lower = analyzeTimeframeSnapshot({ label: lowerLabel, intervalKey: 'lower', candles: lowerCandles, spotPrice });
  const scalp5m = analyzeTimeframeSnapshot({ label: '5m Lower', intervalKey: '5m', candles: scalp5mCandles, spotPrice });

  const frames = [weekly, daily, hourly, lower];
  if (scalp5m.available) frames.push(scalp5m);
  const active = frames.filter((t) => t.available);
  const bullishCount = active.filter((t) => t.bias === 'BULLISH').length;
  const bearishCount = active.filter((t) => t.bias === 'BEARISH').length;
  const avgScore = active.length
    ? round2(active.reduce((s, t) => s + Number(t.score || 0), 0) / active.length)
    : 0;

  let alignmentLabel = 'MIXED / CHOPPY';
  let dominantMtfBias = 'NEUTRAL';
  if (bullishCount >= 3 || (bullishCount > bearishCount && avgScore >= 1.5)) {
    dominantMtfBias = 'BULLISH';
    alignmentLabel = `${bullishCount}/${active.length} TIMEFRAMES BULLISH ALIGNED`;
  } else if (bearishCount >= 3 || (bearishCount > bullishCount && avgScore <= -1.5)) {
    dominantMtfBias = 'BEARISH';
    alignmentLabel = `${bearishCount}/${active.length} TIMEFRAMES BEARISH ALIGNED`;
  }

  const allCandlePatterns = active.flatMap((tf) =>
    tf.candlePatterns.slice(0, 2).map((p) => ({ timeframe: tf.label, ...p }))
  );
  const allChartPatterns = active.flatMap((tf) =>
    tf.chartPatterns.slice(0, 2).map((p) => ({ timeframe: tf.label, ...p }))
  );

  return {
    alignmentLabel,
    dominantMtfBias,
    avgScore,
    bullishCount,
    bearishCount,
    totalFrames: active.length,
    timeframes: {
      weekly,
      daily,
      hourly,
      lower,
      ...(scalp5m.available ? { scalp5m } : {}),
    },
    allCandlePatterns,
    allChartPatterns,
  };
}
