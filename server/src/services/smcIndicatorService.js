/**
 * Smart Money Concepts (SMC) Indicator Engine
 *
 * Analyzes OHLCV candle series to detect:
 *  - Market Structure Breaks: BOS (Break of Structure) & CHoCH (Change of Character)
 *  - Institutional Order Blocks (Bullish Demand OB & Bearish Supply OB)
 *  - Fair Value Gaps (3-candle Bullish / Bearish FVG imbalances + mitigation state)
 *  - Liquidity Pools & Sweeps (BSL / SSL Stop-Hunt Grabs)
 *  - Premium / Discount Dealing-Range Zones (Equilibrium 50%)
 */

function round2(val) {
  return Number.isFinite(Number(val)) ? Number(Number(val).toFixed(2)) : 0;
}

function normalizeCandles(raw = []) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const ts = Number(row[0]);
    const o = Number(row[1]);
    const h = Number(row[2]);
    const l = Number(row[3]);
    const c = Number(row[4]);
    const v = Number(row[5] ?? 0);
    if (
      !Number.isFinite(ts) ||
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c) ||
      h <= 0 ||
      l <= 0
    ) {
      continue;
    }
    out.push([ts, o, h, l, c, Number.isFinite(v) ? v : 0]);
  }
  return out;
}

/**
 * Resamples fine-grained candles (e.g., 1m intraday ticks) into larger N-minute bars
 * so structural SMC detection avoids 1-minute micro-noise.
 */
export function aggregateCandlesToInterval(candles = [], intervalMinutes = 5) {
  const clean = normalizeCandles(candles);
  if (clean.length < 2) return clean;
  const bucketSec = Math.max(60, Number(intervalMinutes || 5) * 60);
  const byBucket = new Map();

  for (const c of clean) {
    const tsSec = c[0] > 1e12 ? Math.floor(c[0] / 1000) : Math.floor(c[0]);
    const key = Math.floor(tsSec / bucketSec) * bucketSec;
    const prev = byBucket.get(key);
    if (!prev) {
      byBucket.set(key, [key, c[1], c[2], c[3], c[4], c[5]]);
    } else {
      prev[2] = Math.max(prev[2], c[2]);
      prev[3] = Math.min(prev[3], c[3]);
      prev[4] = c[4];
      prev[5] += c[5];
    }
  }
  return Array.from(byBucket.values()).sort((a, b) => a[0] - b[0]);
}

function calcQuickAtr(candles = [], period = 14) {
  if (candles.length < 2) return 0;
  const start = Math.max(1, candles.length - period);
  let sumTr = 0;
  let count = 0;
  for (let i = start; i < candles.length; i += 1) {
    const h = candles[i][2];
    const l = candles[i][3];
    const pc = candles[i - 1][4];
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    sumTr += tr;
    count += 1;
  }
  return count > 0 ? sumTr / count : 0;
}

function detectSwings(candles = [], lookback = 2) {
  const highs = [];
  const lows = [];
  if (candles.length < lookback * 2 + 3) return { highs, lows };

  for (let i = lookback; i < candles.length - lookback; i += 1) {
    const hi = candles[i][2];
    const lo = candles[i][3];
    let isHigh = true;
    let isLow = true;
    for (let j = i - lookback; j <= i + lookback; j += 1) {
      if (j === i) continue;
      if (candles[j][2] > hi || (j > i && candles[j][2] === hi)) isHigh = false;
      if (candles[j][3] < lo || (j > i && candles[j][3] === lo)) isLow = false;
    }
    if (isHigh) highs.push({ index: i, ts: candles[i][0], price: round2(hi) });
    if (isLow) lows.push({ index: i, ts: candles[i][0], price: round2(lo) });
  }
  return { highs, lows };
}

function detectStructureAndSwings(candles = [], livePrice = null) {
  if (candles.length < 8) {
    return {
      trend: 'INSUFFICIENT',
      structureEvent: 'INSUFFICIENT DATA',
      lastSwingHigh: null,
      lastSwingLow: null,
      highs: [],
      lows: [],
    };
  }

  const lookback = candles.length >= 20 ? 2 : 1;
  const { highs, lows } = detectSwings(candles, lookback);
  const lastSh = highs[highs.length - 1] || null;
  const prevSh = highs[highs.length - 2] || null;
  const lastSl = lows[lows.length - 1] || null;
  const prevSl = lows[lows.length - 2] || null;

  const hh = lastSh && prevSh ? lastSh.price > prevSh.price : null;
  const hl = lastSl && prevSl ? lastSl.price > prevSl.price : null;

  let trend = 'RANGE';
  if (hh === true && hl === true) trend = 'BULLISH';
  else if (hh === false && hl === false) trend = 'BEARISH';
  else if (lastSh && lastSl) {
    const latestClose = candles[candles.length - 1][4];
    if (latestClose > lastSh.price) trend = 'BULLISH';
    else if (latestClose < lastSl.price) trend = 'BEARISH';
  }

  const price = Number(livePrice || candles[candles.length - 1][4]);
  let structureEvent = 'IN RANGE';

  // Detect CHoCH vs BOS from structure sequence and latest break / pullback into OB or FVG
  const priorSh = prevSh;
  const priorSl = prevSl;
  const wasBearish = hh === false || hl === false;
  const wasBullish = hh === true || hl === true;

  if (lastSh && price > lastSh.price) {
    structureEvent = wasBearish ? 'BULLISH CHoCH' : 'BULLISH BOS';
  } else if (lastSl && price < lastSl.price) {
    structureEvent = wasBullish ? 'BEARISH CHoCH' : 'BEARISH BOS';
  } else if (priorSh && lastSh && lastSh.price > priorSh.price && (!lastSl || price >= lastSl.price)) {
    structureEvent = hl === false ? 'BULLISH CHoCH' : 'BULLISH BOS';
  } else if (priorSl && lastSl && lastSl.price < priorSl.price && (!lastSh || price <= lastSh.price)) {
    structureEvent = hh === true ? 'BEARISH CHoCH' : 'BEARISH BOS';
  } else if (trend === 'BULLISH' && lastSh) {
    structureEvent = 'BULLISH STRUCTURE';
  } else if (trend === 'BEARISH' && lastSl) {
    structureEvent = 'BEARISH STRUCTURE';
  }

  return {
    trend,
    structureEvent,
    lastSwingHigh: lastSh?.price ?? round2(Math.max(...candles.slice(-15).map((c) => c[2]))),
    lastSwingLow: lastSl?.price ?? round2(Math.min(...candles.slice(-15).map((c) => c[3]))),
    highs,
    lows,
  };
}

function detectFairValueGaps(candles = [], livePrice = 0) {
  const bullFvgs = [];
  const bearFvgs = [];
  if (candles.length < 3) {
    return { bullish: null, bearish: null, unmitigatedBullCount: 0, unmitigatedBearCount: 0 };
  }

  for (let i = 2; i < candles.length; i += 1) {
    const c0 = candles[i - 2];
    const c2 = candles[i];

    // Bullish 3-candle FVG: c2.low > c0.high
    if (c2[3] > c0[2]) {
      const bottom = round2(c0[2]);
      const top = round2(c2[3]);
      const gapPct = c0[2] > 0 ? ((top - bottom) / c0[2]) * 100 : 0;
      if (gapPct >= 0.03) {
        let mitigated = false;
        for (let k = i + 1; k < candles.length; k += 1) {
          if (candles[k][4] < bottom) {
            mitigated = true;
            break;
          }
        }
        if (!mitigated) {
          bullFvgs.push({
            bottom,
            top,
            mid: round2((bottom + top) / 2),
            ts: c2[0],
            inZone: livePrice >= bottom * 0.9985 && livePrice <= top * 1.0015,
          });
        }
      }
    }

    // Bearish 3-candle FVG: c2.high < c0.low
    if (c2[2] < c0[3]) {
      const bottom = round2(c2[2]);
      const top = round2(c0[3]);
      const gapPct = c0[3] > 0 ? ((top - bottom) / c0[3]) * 100 : 0;
      if (gapPct >= 0.03) {
        let mitigated = false;
        for (let k = i + 1; k < candles.length; k += 1) {
          if (candles[k][4] > top) {
            mitigated = true;
            break;
          }
        }
        if (!mitigated) {
          bearFvgs.push({
            bottom,
            top,
            mid: round2((bottom + top) / 2),
            ts: c2[0],
            inZone: livePrice >= bottom * 0.9985 && livePrice <= top * 1.0015,
          });
        }
      }
    }
  }

  const pickClosest = (list) => {
    if (!list.length) return null;
    return [...list].sort(
      (a, b) => Math.abs(a.mid - livePrice) - Math.abs(b.mid - livePrice) || b.ts - a.ts
    )[0];
  };

  return {
    bullish: pickClosest(bullFvgs),
    bearish: pickClosest(bearFvgs),
    unmitigatedBullCount: bullFvgs.length,
    unmitigatedBearCount: bearFvgs.length,
  };
}

function detectOrderBlocks(candles = [], atr = 0, livePrice = 0) {
  if (candles.length < 6) {
    return { bullish: null, bearish: null, activeLabel: 'None' };
  }

  const bullObs = [];
  const bearObs = [];
  const dispMin = Math.max(atr * 0.75, livePrice * 0.0015);

  for (let i = 0; i < candles.length - 2; i += 1) {
    const obBar = candles[i];
    const next1 = candles[i + 1];
    const next2 = candles[i + 2];

    const obBearishBody = obBar[4] < obBar[1];
    const obBullishBody = obBar[4] > obBar[1];

    // Bullish OB: Bearish candle followed by strong bullish impulse
    if (obBearishBody) {
      const upMove = Math.max(next1[4], next2[4]) - obBar[3];
      const strongGreen = next1[4] > next1[1] && next1[4] > obBar[2];
      if (strongGreen && upMove >= dispMin) {
        const low = round2(obBar[3]);
        const high = round2(Math.max(obBar[1], obBar[2]));
        let invalidated = false;
        for (let k = i + 2; k < candles.length; k += 1) {
          if (candles[k][4] < low) {
            invalidated = true;
            break;
          }
        }
        if (!invalidated) {
          const mid = (low + high) / 2;
          const distPct = livePrice > 0 ? round2((Math.abs(livePrice - mid) / livePrice) * 100) : 0;
          bullObs.push({
            low,
            high,
            mid: round2(mid),
            distancePct: distPct,
            inZone: livePrice >= low * 0.9975 && livePrice <= high * 1.0025,
          });
        }
      }
    }

    // Bearish OB: Bullish candle followed by strong bearish impulse
    if (obBullishBody) {
      const downMove = obBar[2] - Math.min(next1[4], next2[4]);
      const strongRed = next1[4] < next1[1] && next1[4] < obBar[3];
      if (strongRed && downMove >= dispMin) {
        const low = round2(Math.min(obBar[1], obBar[3]));
        const high = round2(obBar[2]);
        let invalidated = false;
        for (let k = i + 2; k < candles.length; k += 1) {
          if (candles[k][4] > high) {
            invalidated = true;
            break;
          }
        }
        if (!invalidated) {
          const mid = (low + high) / 2;
          const distPct = livePrice > 0 ? round2((Math.abs(livePrice - mid) / livePrice) * 100) : 0;
          bearObs.push({
            low,
            high,
            mid: round2(mid),
            distancePct: distPct,
            inZone: livePrice >= low * 0.9975 && livePrice <= high * 1.0025,
          });
        }
      }
    }
  }

  const bestBull = bullObs.length
    ? [...bullObs].sort((a, b) => a.distancePct - b.distancePct)[0]
    : null;
  const bestBear = bearObs.length
    ? [...bearObs].sort((a, b) => a.distancePct - b.distancePct)[0]
    : null;

  let activeLabel = 'None active near LTP';
  if (bestBull?.inZone) {
    activeLabel = `In Bullish OB ${bestBull.low}–${bestBull.high}`;
  } else if (bestBear?.inZone) {
    activeLabel = `In Bearish OB ${bestBear.low}–${bestBear.high}`;
  } else if (bestBull && (!bestBear || bestBull.distancePct <= bestBear.distancePct)) {
    activeLabel = `Bull OB ${bestBull.low}–${bestBull.high}`;
  } else if (bestBear) {
    activeLabel = `Bear OB ${bestBear.low}–${bestBear.high}`;
  }

  return {
    bullish: bestBull,
    bearish: bestBear,
    activeLabel,
  };
}

function detectLiquiditySweeps(candles = [], swings = { highs: [], lows: [] }, livePrice = 0) {
  if (candles.length < 6) {
    return {
      sweep: 'NONE',
      sweepLabel: 'No Recent Sweep',
      buySideLevel: null,
      sellSideLevel: null,
    };
  }

  const recentBars = candles.slice(-8);
  const buySideLevel =
    swings.highs.length > 0
      ? swings.highs[swings.highs.length - 1].price
      : round2(Math.max(...candles.slice(-20, -2).map((c) => c[2])));
  const sellSideLevel =
    swings.lows.length > 0
      ? swings.lows[swings.lows.length - 1].price
      : round2(Math.min(...candles.slice(-20, -2).map((c) => c[3])));

  let latestBslSweep = false;
  let latestSslSweep = false;

  // Check if recent price wicked beyond prior swing high/low and closed back inside (stop-hunt)
  for (let i = 0; i < recentBars.length; i += 1) {
    const bar = recentBars[i];
    const refHighs = swings.highs.filter((sh) => sh.ts < bar[0]);
    const refLows = swings.lows.filter((sl) => sl.ts < bar[0]);
    const prevHigh = refHighs.length ? refHighs[refHighs.length - 1].price : null;
    const prevLow = refLows.length ? refLows[refLows.length - 1].price : null;

    if (prevHigh && bar[2] > prevHigh && bar[4] <= prevHigh) {
      latestBslSweep = true;
    }
    if (prevLow && bar[3] < prevLow && bar[4] >= prevLow) {
      latestSslSweep = true;
    }
  }

  let sweep = 'NONE';
  let sweepLabel = `BSL ${buySideLevel ?? '—'} · SSL ${sellSideLevel ?? '—'}`;
  if (latestSslSweep && (!latestBslSweep || livePrice >= (sellSideLevel || 0))) {
    sweep = 'SSL_SWEPT_BULLISH';
    sweepLabel = `SSL Swept @ ${sellSideLevel} (Bullish Grab)`;
  } else if (latestBslSweep) {
    sweep = 'BSL_SWEPT_BEARISH';
    sweepLabel = `BSL Swept @ ${buySideLevel} (Bearish Grab)`;
  }

  return {
    sweep,
    sweepLabel,
    buySideLevel,
    sellSideLevel,
  };
}

function normalizeTradeDir(tradeDirection = '') {
  const d = String(tradeDirection || '').trim().toUpperCase();
  if (!d) return null;
  if (d.includes('BUY') || d === 'CE' || d === 'BULLISH') return 'BULLISH';
  if (d.includes('SELL') || d === 'PE' || d === 'BEARISH') return 'BEARISH';
  return null;
}

/**
 * Full Smart Money Concepts (SMC) analysis on intraday (+ optional daily HTF) candles.
 */
export function analyzeSmartMoneyConcepts({
  intradayCandles = [],
  dailyCandles = [],
  livePrice = null,
  tradeDirection = '',
} = {}) {
  let bars = normalizeCandles(intradayCandles);
  // If raw series is super fine (1m bars), resample to 5m for cleaner structural swings
  if (bars.length >= 60) {
    const dtAvg = (bars[bars.length - 1][0] - bars[0][0]) / Math.max(1, bars.length - 1);
    if (dtAvg > 0 && dtAvg <= 90) {
      const aggregated = aggregateCandlesToInterval(bars, 5);
      if (aggregated.length >= 8) bars = aggregated;
    }
  }

  const dailyBars = normalizeCandles(dailyCandles);
  const analysisBars = bars.length >= 8 ? bars : dailyBars;

  if (analysisBars.length < 8) {
    return {
      available: false,
      bias: 'NEUTRAL',
      signal: 'SMC UNAVAILABLE',
      confluenceWithTrade: 'NEUTRAL',
      score: 50,
      structureEvent: 'INSUFFICIENT DATA',
      intradayTrend: 'INSUFFICIENT',
      htfTrend: 'INSUFFICIENT',
      zone: 'EQUILIBRIUM',
      rangePositionPct: 50,
      equilibrium: round2(livePrice || 0),
      rangeLow: null,
      rangeHigh: null,
      orderBlock: { bullish: null, bearish: null, activeLabel: 'Insufficient bars' },
      fvg: {
        bullish: null,
        bearish: null,
        unmitigatedBullCount: 0,
        unmitigatedBearCount: 0,
        activeLabel: 'Insufficient bars',
      },
      liquidity: {
        sweep: 'NONE',
        sweepLabel: 'Insufficient bars',
        buySideLevel: null,
        sellSideLevel: null,
      },
      summary: 'SMC waiting for sufficient intraday/daily candle history.',
    };
  }

  const effectiveLtp = round2(
    Number(livePrice) > 0 ? Number(livePrice) : analysisBars[analysisBars.length - 1][4]
  );
  const atr = calcQuickAtr(analysisBars, 14);
  const ltfStruct = detectStructureAndSwings(analysisBars, effectiveLtp);
  const htfStruct = dailyBars.length >= 10 ? detectStructureAndSwings(dailyBars, effectiveLtp) : null;

  const rangeWindow = analysisBars.slice(-40);
  const rangeHigh = round2(Math.max(...rangeWindow.map((c) => c[2])));
  const rangeLow = round2(Math.min(...rangeWindow.map((c) => c[3])));
  const rangeSpan = Math.max(0.01, rangeHigh - rangeLow);
  const equilibrium = round2((rangeHigh + rangeLow) / 2);
  const rangePositionPct = round2(
    Math.max(0, Math.min(100, ((effectiveLtp - rangeLow) / rangeSpan) * 100))
  );
  const zone =
    rangePositionPct <= 45 ? 'DISCOUNT' : rangePositionPct >= 55 ? 'PREMIUM' : 'EQUILIBRIUM';

  const orderBlock = detectOrderBlocks(analysisBars.slice(-50), atr, effectiveLtp);
  const fvgRaw = detectFairValueGaps(analysisBars.slice(-50), effectiveLtp);
  const liquidity = detectLiquiditySweeps(
    analysisBars.slice(-40),
    { highs: ltfStruct.highs, lows: ltfStruct.lows },
    effectiveLtp
  );

  // Score SMC directional pressure (-100 to +100 mapped cleanly into bull/bear votes)
  let bullPts = 0;
  let bearPts = 0;
  if (ltfStruct.structureEvent.startsWith('BULLISH')) {
    bullPts += ltfStruct.structureEvent.includes('CHoCH') ? 26 : 22;
  } else if (ltfStruct.structureEvent.startsWith('BEARISH')) {
    bearPts += ltfStruct.structureEvent.includes('CHoCH') ? 26 : 22;
  }

  if (htfStruct?.trend === 'BULLISH') bullPts += 14;
  else if (htfStruct?.trend === 'BEARISH') bearPts += 14;

  if (liquidity.sweep === 'SSL_SWEPT_BULLISH') bullPts += 20;
  else if (liquidity.sweep === 'BSL_SWEPT_BEARISH') bearPts += 20;

  if (orderBlock.bullish?.inZone) bullPts += 18;
  else if (orderBlock.bullish) bullPts += 6;
  if (orderBlock.bearish?.inZone) bearPts += 18;
  else if (orderBlock.bearish) bearPts += 6;

  if (fvgRaw.bullish?.inZone) bullPts += 14;
  else if (fvgRaw.unmitigatedBullCount > fvgRaw.unmitigatedBearCount) bullPts += 6;
  if (fvgRaw.bearish?.inZone) bearPts += 14;
  else if (fvgRaw.unmitigatedBearCount > fvgRaw.unmitigatedBullCount) bearPts += 6;

  if (zone === 'DISCOUNT') bullPts += 12;
  else if (zone === 'PREMIUM') bearPts += 12;

  const bias =
    bullPts >= bearPts + 12 ? 'BULLISH' : bearPts >= bullPts + 12 ? 'BEARISH' : 'NEUTRAL';
  const signal =
    bias === 'BULLISH' ? 'BULLISH SMC' : bias === 'BEARISH' ? 'BEARISH SMC' : 'NEUTRAL SMC';
  const dominantPts = Math.max(bullPts, bearPts);
  const score = Math.min(98, Math.max(40, Math.round(45 + dominantPts * 0.55)));

  const expectedDir = normalizeTradeDir(tradeDirection);
  let confluenceWithTrade = 'NEUTRAL';
  if (expectedDir) {
    if (bias === expectedDir) confluenceWithTrade = 'ALIGNED';
    else if (bias !== 'NEUTRAL') confluenceWithTrade = 'CONFLICT';
  }

  let fvgActiveLabel = 'Balanced (No Nearby FVG)';
  if (fvgRaw.bullish?.inZone) {
    fvgActiveLabel = `In Bull FVG ${fvgRaw.bullish.bottom}–${fvgRaw.bullish.top}`;
  } else if (fvgRaw.bearish?.inZone) {
    fvgActiveLabel = `In Bear FVG ${fvgRaw.bearish.bottom}–${fvgRaw.bearish.top}`;
  } else if (fvgRaw.bullish && (!fvgRaw.bearish || bias === 'BULLISH')) {
    fvgActiveLabel = `Bull FVG ${fvgRaw.bullish.bottom}–${fvgRaw.bullish.top}`;
  } else if (fvgRaw.bearish) {
    fvgActiveLabel = `Bear FVG ${fvgRaw.bearish.bottom}–${fvgRaw.bearish.top}`;
  }

  const parts = [
    `${signal}${expectedDir ? ` (${confluenceWithTrade})` : ''}`,
    ltfStruct.structureEvent,
    `${zone} (${rangePositionPct}%)`,
    orderBlock.activeLabel !== 'None active near LTP' ? orderBlock.activeLabel : null,
    liquidity.sweep !== 'NONE' ? liquidity.sweepLabel : null,
    fvgActiveLabel !== 'Balanced (No Nearby FVG)' ? fvgActiveLabel : null,
  ].filter(Boolean);

  return {
    available: true,
    bias,
    signal,
    confluenceWithTrade,
    score,
    structureEvent: ltfStruct.structureEvent,
    intradayTrend: ltfStruct.trend,
    htfTrend: htfStruct?.trend || 'UNAVAILABLE',
    zone,
    rangePositionPct,
    equilibrium,
    rangeLow,
    rangeHigh,
    orderBlock,
    fvg: {
      ...fvgRaw,
      activeLabel: fvgActiveLabel,
    },
    liquidity,
    summary: parts.join(' · '),
  };
}

