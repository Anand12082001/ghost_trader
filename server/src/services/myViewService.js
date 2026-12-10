import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import {
  checkMajorMacroEventDay,
  detectCorporateEventRisk,
  getNiftyStockSector,
} from '../config/niftySectorMap.js';
import { evaluateStockExcelRow } from './excelBiasCalculator.js';
import { estimateOptionDelta } from './exclusiveNiftyService.js';
import { analyzeStockFundamentalsAndNews } from './fundamentalsNewsService.js';
import { fetchHistoricalCandles } from './growwClient.js';
import { getIstClock, isNseMarketOpen } from './historyService.js';
import {
  DEFAULT_GANN_FILE,
  DEFAULT_GANN_STATE_FILE,
  scanNifty500GannEntries,
} from './gannSq9Service.js';
import {
  analyzeSwingStructure,
  buildTradeEntryPlan,
  calculateAllPivots,
  computeInstrumentIndicators,
} from './marketChatbotService.js';
import {
  evaluatePortfolioRiskGuards,
  getIstDateKey,
  scoreToBucketLabel,
  selectWithHysteresis,
} from './myViewLedgerEngine.js';
import { DEFAULT_OI_FILE, getIndicesOiPredictions } from './optionChainService.js';
import {
  dedupeAndSortCandles,
  fetchGrowwFnoLiveQuote,
  fetchIndiaVix,
  fetchPublicMarketChart,
  searchGrowwNearFuture,
} from './publicMarketFeed.js';
import { getBuySellBias } from './sheetBiasService.js';
import { analyzeSmartMoneyConcepts } from './smcIndicatorService.js';
import { loadInstrumentMaster } from './symbolResolverService.js';
import {
  DEFAULT_TIPS_REPORT_FILE,
  readTrackerStore,
  recordAndFollowDailyTips,
} from './tipsTrackerService.js';

export const DEFAULT_MY_VIEW_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'my-view-recommendations.json'
);

const MY_VIEW_CACHE_TTL_MS = 10_000;
let lastMyViewCache = { key: '', timestamp: 0, payload: null };

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function normalizeMarketBias(rawDominant) {
  const val = String(rawDominant || '').trim().toUpperCase();
  if (val === 'SELL' || val === 'BEARISH') return 'BEARISH';
  if (val === 'BUY' || val === 'BULLISH') return 'BULLISH';
  return 'NEUTRAL';
}

function fmtInr(n) {
  if (!Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtSigned(n, decimals = 2) {
  const num = Number(n ?? 0);
  if (!Number.isFinite(num)) return '0';
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}${Math.abs(num).toFixed(decimals)}`;
}

function resolveSnapshotPath(sheetOptions, key, filename) {
  if (sheetOptions?.[key]) return sheetOptions[key];
  if (sheetOptions?.dataFile) {
    return sheetOptions.dataFile.replace(/[^\\/]+$/, filename);
  }
  return undefined;
}

function formatGrowwTimestamp(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes()
  ).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
}

async function fetchSymbolCharts({
  symbol,
  exchange = 'NSE',
  intervalMinutes = 15,
  accessToken = '',
  fetchImpl = fetch,
}) {
  let intradayCandles = [];
  let dailyCandles = [];

  if (accessToken) {
    try {
      const now = new Date();
      const from5d = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
      const from180d = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
      const [intraS, dailyS] = await Promise.allSettled([
        fetchHistoricalCandles(
          accessToken,
          {
            exchange,
            segment: 'CASH',
            tradingSymbol: symbol,
            startTime: formatGrowwTimestamp(from5d),
            endTime: formatGrowwTimestamp(now),
            intervalInMinutes: Number(intervalMinutes) || 15,
          },
          fetchImpl
        ),
        fetchHistoricalCandles(
          accessToken,
          {
            exchange,
            segment: 'CASH',
            tradingSymbol: symbol,
            startTime: formatGrowwTimestamp(from180d),
            endTime: formatGrowwTimestamp(now),
            intervalInMinutes: 1440,
          },
          fetchImpl
        ),
      ]);
      if (intraS.status === 'fulfilled' && Array.isArray(intraS.value?.payload?.candles)) {
        intradayCandles = dedupeAndSortCandles(intraS.value.payload.candles);
      }
      if (dailyS.status === 'fulfilled' && Array.isArray(dailyS.value?.payload?.candles)) {
        dailyCandles = dedupeAndSortCandles(dailyS.value.payload.candles);
      }
    } catch {
      // Fall back to public market feed
    }
  }

  const [intraPubS, dailyPubS] = await Promise.allSettled([
    intradayCandles.length > 0
      ? Promise.resolve(null)
      : fetchPublicMarketChart(
          { tradingSymbol: symbol, exchange, intervalInMinutes: Number(intervalMinutes) || 15 },
          fetchImpl
        ),
    dailyCandles.length > 0
      ? Promise.resolve(null)
      : fetchPublicMarketChart({ tradingSymbol: symbol, exchange, intervalInMinutes: 1440 }, fetchImpl),
  ]);

  if (intraPubS.status === 'fulfilled' && intraPubS.value?.candles?.length && intradayCandles.length === 0) {
    intradayCandles = intraPubS.value.candles;
  }
  if (dailyPubS.status === 'fulfilled' && dailyPubS.value?.candles?.length && dailyCandles.length === 0) {
    dailyCandles = dailyPubS.value.candles;
  }

  return {
    intradayCandles,
    dailyCandles,
    quote: intraPubS.status === 'fulfilled' ? intraPubS.value?.quote || null : null,
    staleFallback: Boolean(
      (intraPubS.status === 'fulfilled' && intraPubS.value?.staleFallback) ||
        (dailyPubS.status === 'fulfilled' && dailyPubS.value?.staleFallback)
    ),
  };
}

function calcAtrFromCandles(candles = [], period = 14) {
  if (!Array.isArray(candles) || candles.length < 2) return null;
  const slice = candles.slice(-(period + 1));
  const trs = [];
  for (let i = 1; i < slice.length; i++) {
    const h = Number(slice[i]?.[2] ?? 0);
    const l = Number(slice[i]?.[3] ?? 0);
    const pc = Number(slice[i - 1]?.[4] ?? 0);
    if (h > 0 && l > 0 && pc > 0) {
      trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }
  }
  return trs.length > 0 ? round2(trs.reduce((a, b) => a + b, 0) / trs.length) : null;
}

function computeDteDaysIst(expiryStr = '', now = new Date()) {
  const clean = String(expiryStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  const expMs = Date.parse(`${clean}T10:00:00Z`); // 15:30 IST close on expiry date
  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  if (!Number.isFinite(expMs) || !Number.isFinite(nowMs)) return null;
  return Number(Math.max(0, (expMs - nowMs) / 86_400_000).toFixed(2));
}

export const INDEX_EXPIRY_SCHEDULE = {
  NIFTY: {
    exchange: 'NSE',
    hasWeekly: true,
    expiryWeekday: 'Tuesday',
    scheduleNote: 'Weekly & Monthly (Tuesday)',
    targetDeltaBand: [0.28, 0.65],
    expiryRollDte: 0.35,
  },
  BANKNIFTY: {
    exchange: 'NSE',
    hasWeekly: false,
    expiryWeekday: 'Tuesday',
    scheduleNote: 'Monthly Only (Weekly Discontinued · Tuesday)',
    targetDeltaBand: [0.30, 0.68],
    expiryRollDte: 0.5,
  },
  SENSEX: {
    exchange: 'BSE',
    hasWeekly: true,
    expiryWeekday: 'Thursday',
    scheduleNote: 'Weekly & Monthly (Thursday)',
    targetDeltaBand: [0.28, 0.65],
    expiryRollDte: 0.35,
  },
};

/**
 * Ensures directional Entry / Stop Loss / Target levels are strictly aligned with `BUY` or `SELL`.
 */
function buildDirectionalPlan({
  direction,
  price,
  atr,
  supports = [],
  resistances = [],
  pivots = null,
}) {
  const safePrice = Math.max(1, Number(price) || 1);
  const safeAtr = Math.max(Number(atr) || safePrice * 0.006, safePrice * 0.003, 0.5);

  if (direction === 'SELL') {
    const resNear = resistances.find((r) => r.price > safePrice && r.price - safePrice <= safeAtr * 1.4);
    const entryLow = round2(safePrice - safeAtr * 0.12);
    const entryHigh = round2(resNear ? resNear.price : safePrice + safeAtr * 0.2);
    const mid = (entryLow + entryHigh) / 2;
    const rawSl = Math.max(
      mid + Math.max(safeAtr * 1.15, safePrice * 0.004),
      resNear ? resNear.price + safeAtr * 0.25 : mid + safeAtr * 1.15
    );
    const stopLoss = round2(rawSl);
    const risk = Math.max(0.5, stopLoss - mid);
    const sup1 = supports.find((s) => s.price < entryLow - risk * 0.6)?.price ?? pivots?.classic?.s1;
    const sup2 = supports.find((s) => s.price < (sup1 || entryLow) - risk * 0.5)?.price ?? pivots?.classic?.s2;
    const target1 = round2(Math.min(mid - risk * 1.5, sup1 && sup1 < mid ? sup1 : mid - risk * 1.6));
    const target2 = round2(Math.min(target1 - risk * 0.9, sup2 && sup2 < target1 ? sup2 : mid - risk * 2.5));
    return {
      entryLow,
      entryHigh,
      entryZone: `₹${fmtInr(entryLow)} – ₹${fmtInr(entryHigh)}`,
      stopLoss,
      target1,
      target2,
      riskReward: `1 : ${round2(Math.abs(mid - target1) / risk)}`,
      anchorLevel: resNear ? `${resNear.label} (₹${fmtInr(resNear.price)})` : `VWAP / Intraday Supply`,
    };
  }

  const supNear = supports.find((s) => s.price < safePrice && safePrice - s.price <= safeAtr * 1.4);
  const entryLow = round2(supNear ? supNear.price : safePrice - safeAtr * 0.2);
  const entryHigh = round2(safePrice + safeAtr * 0.12);
  const mid = (entryLow + entryHigh) / 2;
  const rawSl = Math.min(
    mid - Math.max(safeAtr * 1.15, safePrice * 0.004),
    supNear ? supNear.price - safeAtr * 0.25 : mid - safeAtr * 1.15
  );
  const stopLoss = round2(Math.max(0.05, rawSl));
  const risk = Math.max(0.5, mid - stopLoss);
  const res1 = resistances.find((r) => r.price > entryHigh + risk * 0.6)?.price ?? pivots?.classic?.r1;
  const res2 = resistances.find((r) => r.price > (res1 || entryHigh) + risk * 0.5)?.price ?? pivots?.classic?.r2;
  const target1 = round2(Math.max(mid + risk * 1.5, res1 && res1 > mid ? res1 : mid + risk * 1.6));
  const target2 = round2(Math.max(target1 + risk * 0.9, res2 && res2 > target1 ? res2 : mid + risk * 2.5));
  return {
    entryLow,
    entryHigh,
    entryZone: `₹${fmtInr(entryLow)} – ₹${fmtInr(entryHigh)}`,
    stopLoss,
    target1,
    target2,
    riskReward: `1 : ${round2(Math.abs(target1 - mid) / risk)}`,
    anchorLevel: supNear ? `${supNear.label} (₹${fmtInr(supNear.price)})` : `VWAP / Intraday Demand`,
  };
}

/**
 * Origin 1: Top 4 Equity Stock Tips based on Weighted NIFTY Bias + top live technical indicators.
 */
async function buildTopEquityTips({
  biasData,
  indiaVix = null,
  indicatorInterval = 15,
  accessToken = '',
  fetchImpl = fetch,
}) {
  const dominantBias = normalizeMarketBias(biasData?.niftyBias?.dominant);
  const buyPct = Number(biasData?.niftyBias?.buyPct ?? 0);
  const sellPct = Number(biasData?.niftyBias?.sellPct ?? 0);
  const leadPct = Number(biasData?.niftyBias?.leadPct ?? Math.abs(buyPct - sellPct));
  const strongDirectionalBias = leadPct >= 10;
  const niftyIndicatorsSummary = biasData?.weights?.indicators || null;
  const vixVal = Number(indiaVix?.value || 14.5);
  const vixScale = Math.max(0.85, Math.min(1.65, vixVal / 14.5));

  const evaluated = (biasData?.stocks || [])
    .filter((s) => Number(s.ltp) > 0 && Number(s.prevClose) > 0)
    .map(evaluateStockExcelRow);

  if (evaluated.length === 0) {
    return {
      origin: 'NIFTY_BIAS_INDICATORS',
      originLabel: 'Origin 1 · NIFTY Bias + Live Top Technical Indicators',
      title: 'Top 4 Equity Stock Tips',
      subtitle: 'Selected from NIFTY 50 breadth, Weighted NIFTY Bias & live 15m/Daily indicators',
      marketBiasUsed: dominantBias,
      biasRegime: strongDirectionalBias ? 'STRONG_DIRECTIONAL' : 'NARROW_RANGE_CHOP',
      items: [],
      staleCount: 0,
    };
  }

  const niftyBenchmarkRetPct = round2(
    evaluated.reduce((acc, r) => acc + Number(r.pctChange || 0), 0) / Math.max(1, evaluated.length)
  );

  // Shortlist top 12 bias-aligned equity candidates so deep indicator & corporate-event scans stay fast
  const scoredPool = evaluated.map((row) => {
    let preScore = 0;
    if (dominantBias === 'BEARISH') {
      if (row.isSellTarget) preScore += 60;
      else if (row.isSellStoploss) preScore += 28;
      else if (row.isGapDown) preScore += 22;
      else if (row.isBuyTarget) preScore -= strongDirectionalBias ? 15 : 0;
      preScore += row.pctChange < 0 ? Math.min(22, Math.abs(row.pctChange) * 6) : -Math.min(10, row.pctChange * 3);
    } else if (dominantBias === 'BULLISH') {
      if (row.isBuyTarget) preScore += 60;
      else if (row.isBuyStoploss) preScore += 28;
      else if (row.isGapUp) preScore += 22;
      else if (row.isSellTarget) preScore -= strongDirectionalBias ? 15 : 0;
      preScore += row.pctChange > 0 ? Math.min(22, row.pctChange * 6) : -Math.min(10, Math.abs(row.pctChange) * 3);
    } else {
      if (row.isBuyTarget || row.isSellTarget) preScore += 45;
      else if (row.isBuyStoploss || row.isSellStoploss) preScore += 20;
      preScore += Math.min(22, Math.abs(row.pctChange) * 5);
    }
    return { row, preScore };
  });

  scoredPool.sort((a, b) => b.preScore - a.preScore);
  const shortlisted = scoredPool.slice(0, Math.min(12, scoredPool.length)).map((x) => x.row);

  let staleCount = 0;
  const analyzedSettled = await Promise.allSettled(
    shortlisted.map(async (row) => {
      const [charts, fundNews] = await Promise.all([
        fetchSymbolCharts({
          symbol: row.symbol,
          exchange: 'NSE',
          intervalMinutes: indicatorInterval,
          accessToken,
          fetchImpl,
        }).catch(() => ({ intradayCandles: [], dailyCandles: [], quote: null, staleFallback: false })),
        fetchImpl === fetch
          ? analyzeStockFundamentalsAndNews({ symbol: row.symbol, fetchImpl }).catch(() => null)
          : Promise.resolve(null),
      ]);

      if (charts.staleFallback) staleCount += 1;

      const eventCheck = detectCorporateEventRisk(fundNews?.newsAndEvents?.headlines || []);
      const openGapPct = row.prevClose > 0 ? Math.abs(row.open - row.prevClose) / row.prevClose : 0;
      const nearCircuit = Math.abs(row.pctChange) >= 9.0;
      if (eventCheck.hasEventRisk || openGapPct >= 0.048 || nearCircuit) {
        return null;
      }

      const spotPrice = row.ltp;
      const indicators = computeInstrumentIndicators({
        intradayCandles: charts.intradayCandles,
        dailyCandles: charts.dailyCandles,
      });
      const pivots = calculateAllPivots(charts.dailyCandles, charts.intradayCandles);
      const dailyStructure = analyzeSwingStructure(charts.dailyCandles, spotPrice, 2);
      const intradayStructure = analyzeSwingStructure(charts.intradayCandles, spotPrice, 2);
      const safeAtr = Math.max(Number(indicators.atr14) || spotPrice * 0.006, spotPrice * 0.003, 0.5);

      const basePlan = buildTradeEntryPlan({
        symbol: row.symbol,
        spotPrice,
        pivots,
        dailyStructure,
        intradayStructure,
        indicators,
        quote: {
          ohlc: { open: row.open, high: row.high, low: row.low, close: row.prevClose },
        },
      });

      // Compute Relative Volume surge & Volatility-Scaled VWAP Extension Guard
      let intradayVolRatio = null;
      if (charts.intradayCandles.length >= 6) {
        const recentVols = charts.intradayCandles
          .slice(-11, -1)
          .map((c) => Number(c[5] ?? 0))
          .filter((v) => v > 0);
        const latestVol = Number(charts.intradayCandles.at(-1)?.[5] ?? 0);
        if (recentVols.length > 0 && latestVol > 0) {
          const avgVol = recentVols.reduce((a, b) => a + b, 0) / recentVols.length;
          if (avgVol > 0) intradayVolRatio = round2(latestVol / avgVol);
        }
      }
      const relativeVolume = row.relativeVolume ?? intradayVolRatio ?? null;
      const lowVolumeCaution = relativeVolume != null && relativeVolume < 0.85;
      const highVolumeSurge = relativeVolume != null && relativeVolume >= 1.5;

      const vwapDistAtr =
        indicators.vwap && indicators.atr14 > 0
          ? round2(Math.abs(spotPrice - indicators.vwap) / indicators.atr14)
          : null;
      const isOverExtended =
        Math.abs(row.pctChange) >= Math.max(2.2, round2(2.0 * vixScale)) ||
        (vwapDistAtr != null && vwapDistAtr > 1.5);

      // 5 Orthogonal Factors (prevents correlated indicators from counting 7x)
      // Factor 1: Trend (Supertrend + EMA30 normalized) [-1, +1]
      const stVote = indicators.supertrendTrend === 1 ? 1 : indicators.supertrendTrend === -1 ? -1 : 0;
      const emaNorm =
        indicators.ema30 != null
          ? Math.max(-1, Math.min(1, (spotPrice - indicators.ema30) / (2 * safeAtr)))
          : 0;
      const fTrend = round2(0.65 * stVote + 0.35 * emaNorm);

      // Factor 2: Momentum (RSI centered @ 50 with >78 / <22 exhaustion damping) [-1, +1]
      let fMomentum = 0;
      if (indicators.rsi14 != null) {
        if (indicators.rsi14 > 78 || indicators.rsi14 < 22) fMomentum = 0;
        else fMomentum = round2(Math.max(-1, Math.min(1, (indicators.rsi14 - 50) / 22)));
      }

      // Factor 3: Volume & Institutional VWAP Flow [-1, +1]
      const vwapSide = indicators.vwap != null ? (spotPrice >= indicators.vwap ? 1 : -1) : 0;
      const volWeight =
        relativeVolume != null
          ? Math.max(0.25, Math.min(1.0, (relativeVolume - 0.5) / 1.4))
          : 0.55;
      const fFlow = round2(vwapSide * volWeight);

      // Factor 4: Market Structure + SMC confluence [-1, +1]
      let structPts = 0;
      if (intradayStructure?.trend?.includes('UPTREND') || intradayStructure?.bos?.startsWith('BULLISH')) {
        structPts += 0.65;
      } else if (
        intradayStructure?.trend?.includes('DOWNTREND') ||
        intradayStructure?.bos?.startsWith('BEARISH')
      ) {
        structPts -= 0.65;
      }
      const smcPrelim = analyzeSmartMoneyConcepts({
        intradayCandles: charts.intradayCandles,
        dailyCandles: charts.dailyCandles,
        livePrice: spotPrice,
        tradeDirection: fTrend >= 0 ? 'BUY' : 'SELL',
      });
      if (smcPrelim?.available) {
        if (smcPrelim.bias === 'BULLISH') structPts += 0.35;
        else if (smcPrelim.bias === 'BEARISH') structPts -= 0.35;
      }
      const fStructure = round2(Math.max(-1, Math.min(1, structPts)));

      // Factor 5: Relative Strength vs NIFTY + Excel + NIFTY Bias Regime [-1, +1]
      const rsSpread = row.pctChange - niftyBenchmarkRetPct;
      let rsVote = Math.max(-0.6, Math.min(0.6, rsSpread / 1.5));
      if (row.isBuyTarget) rsVote += 0.35;
      else if (row.isSellTarget) rsVote -= 0.35;
      if (strongDirectionalBias) {
        rsVote += dominantBias === 'BULLISH' ? 0.2 : dominantBias === 'BEARISH' ? -0.2 : 0;
      }
      const fRelStrength = round2(Math.max(-1, Math.min(1, rsVote)));

      const signedFactorScore = round2(
        (fTrend * 0.25 + fMomentum * 0.15 + fFlow * 0.25 + fStructure * 0.20 + fRelStrength * 0.15) * 100
      );

      let direction = signedFactorScore >= 0 ? 'BUY' : 'SELL';
      if (strongDirectionalBias) {
        if (dominantBias === 'BEARISH' && signedFactorScore < 12 && (row.isSellTarget || fTrend <= 0)) {
          direction = 'SELL';
        } else if (dominantBias === 'BULLISH' && signedFactorScore > -12 && (row.isBuyTarget || fTrend >= 0)) {
          direction = 'BUY';
        }
      }

      const smc =
        direction === (fTrend >= 0 ? 'BUY' : 'SELL')
          ? smcPrelim
          : analyzeSmartMoneyConcepts({
              intradayCandles: charts.intradayCandles,
              dailyCandles: charts.dailyCandles,
              livePrice: spotPrice,
              tradeDirection: direction,
            });

      let rawScore = round2(Math.abs(signedFactorScore));
      if (highVolumeSurge) rawScore = round2(rawScore + 10);
      else if (lowVolumeCaution) rawScore = round2(Math.max(10, rawScore - 12));
      if (isOverExtended) rawScore = round2(Math.max(10, rawScore - 8));
      if (smc?.available && smc.confluenceWithTrade === 'ALIGNED') rawScore = round2(rawScore + 6);
      else if (smc?.available && smc.confluenceWithTrade === 'CONFLICT') rawScore = round2(Math.max(10, rawScore - 6));

      const matchedReasons = [];
      if (strongDirectionalBias) {
        matchedReasons.push(`aligned with ${dominantBias} NIFTY Bias (${leadPct}% lead)`);
      }
      if (direction === 'SELL' && row.isSellTarget) {
        matchedReasons.push(`Excel SELL TARGET (Low -${fmtInr(row.buyMove > 0 ? row.sellMove : row.sellMove)} > 0.5%)`);
      } else if (direction === 'BUY' && row.isBuyTarget) {
        matchedReasons.push(`Excel BUY TARGET (High +${fmtInr(row.buyMove)} > 0.5%)`);
      }
      if (indicators.vwap != null) {
        matchedReasons.push(
          `${direction === 'SELL' ? 'below' : 'holding above'} VWAP ₹${fmtInr(indicators.vwap)}`
        );
      }
      if (indicators.supertrend != null) {
        matchedReasons.push(
          `Supertrend ${indicators.supertrendTrend === 1 ? 'BUY' : 'SELL'} @ ₹${fmtInr(indicators.supertrend)}`
        );
      }
      if (highVolumeSurge) matchedReasons.push(`strong ${relativeVolume}x Relative Volume`);
      else if (relativeVolume != null && relativeVolume >= 1.2) matchedReasons.push(`${relativeVolume}x RelVol`);
      matchedReasons.push(`RS vs NIFTY ${fmtSigned(rsSpread)}%`);

      const entryTimingStatus = isOverExtended
        ? 'WAIT_VWAP_PULLBACK'
        : lowVolumeCaution
          ? 'LOW_VOLUME_CAUTION'
          : 'IMMEDIATE_ENTRY';

      const factorScore = round2(Math.min(100, rawScore));
      const scoreBucket = scoreToBucketLabel(factorScore);
      const conviction = Math.min(95, Math.max(45, Math.round(factorScore)));

      const plan = buildDirectionalPlan({
        direction,
        price: isOverExtended && indicators.vwap ? indicators.vwap : spotPrice,
        atr: safeAtr,
        supports: basePlan.supports,
        resistances: basePlan.resistances,
        pivots,
      });

      const doNotChaseBeyond =
        direction === 'SELL'
          ? round2(Math.max(0.5, plan.entryLow - 0.35 * safeAtr))
          : round2(plan.entryHigh + 0.35 * safeAtr);
      const entryTrigger = isOverExtended
        ? `PULLBACK_TO_VWAP_₹${fmtInr(indicators.vwap ?? spotPrice)}`
        : intradayStructure?.bos?.includes('BOS')
          ? `STRUCTURE_${intradayStructure.bos}_HOLD`
          : 'VWAP_REGIME_CONTINUATION';

      const dirAction = direction === 'SELL' ? 'SELL ON RISE / BREAKDOWN SHORT' : 'BUY ON DIP / MOMENTUM LONG';
      const indNotes = matchedReasons.slice(0, 4).join('; ');
      const biasSentence = niftyIndicatorsSummary
        ? `NIFTY Bias is ${dominantBias} (Sell ${sellPct}% vs Buy ${buyPct}%; Lead ${leadPct}% · ${
            strongDirectionalBias ? 'Strong Directional' : 'Range/Chop Caution'
          }; NIFTY 10-Indicator Vote: ${niftyIndicatorsSummary.sellCount} Sell / ${niftyIndicatorsSummary.buyCount} Buy).`
        : `NIFTY Bias is ${dominantBias} (Sell ${sellPct}% vs Buy ${buyPct}% · Lead ${leadPct}%).`;

      const guardNote = isOverExtended
        ? ` Caution: ${Math.abs(row.pctChange)}% move is extended (${vwapDistAtr ?? '—'}x ATR from VWAP) — wait for VWAP pullback near ₹${fmtInr(
            indicators.vwap ?? spotPrice
          )}; do not chase past ₹${fmtInr(doNotChaseBeyond)}.`
        : lowVolumeCaution
          ? ` Caution: thin ${relativeVolume}x relative volume.`
          : '';

      const smcNote = smc?.available ? ` SMC: ${smc.summary}.` : '';
      const reason =
        `${biasSentence} ${row.symbol} (${getNiftyStockSector(row.symbol)}) qualifies for ${direction} (5-Factor Score ${factorScore}) because ${
          indNotes || `${row.signal} setup at ₹${fmtInr(spotPrice)} (${fmtSigned(row.pctChange)}%)`
        }. Trigger: ${entryTrigger}; Entry ₹${fmtInr(plan.entryLow)}–₹${fmtInr(plan.entryHigh)}, SL ₹${fmtInr(
          plan.stopLoss
        )} targeting ₹${fmtInr(plan.target1)} & ₹${fmtInr(plan.target2)} (${plan.riskReward} R:R).${guardNote}${smcNote}`;

      return {
        symbol: row.symbol,
        sector: getNiftyStockSector(row.symbol),
        indexGroup: 'NIFTY 50',
        origin: 'NIFTY_BIAS_INDICATORS',
        originLabel: 'NIFTY Bias + 5-Factor Technicals + SMC',
        direction,
        action: dirAction,
        conviction,
        rawScore: factorScore,
        scoreSnapshot: {
          factorScore,
          scoreBucket,
          factors: {
            trend: fTrend,
            momentum: fMomentum,
            flow: fFlow,
            structure: fStructure,
            relStrength: fRelStrength,
          },
        },
        entryTrigger,
        doNotChaseBeyond,
        thesisInvalidationLevel: plan.stopLoss,
        riskPerUnitInr: round2(Math.abs(((plan.entryLow + plan.entryHigh) / 2) - plan.stopLoss)),
        relativeVolume,
        vwapDistAtr,
        entryTimingStatus,
        pullbackTarget: isOverExtended && indicators.vwap ? round2(indicators.vwap) : null,
        smc,
        ltp: row.ltp,
        open: row.open,
        high: row.high,
        low: row.low,
        prevClose: row.prevClose,
        pctChange: row.pctChange,
        excelSignal: row.signal,
        entryZone: plan.entryZone,
        entryLow: plan.entryLow,
        entryHigh: plan.entryHigh,
        stopLoss: plan.stopLoss,
        target1: plan.target1,
        target2: plan.target2,
        riskReward: plan.riskReward,
        marketStructure: {
          daily: dailyStructure.trend,
          intraday: intradayStructure.trend,
          bos: intradayStructure.bos,
        },
        indicators: {
          rsi14: indicators.rsi14,
          vwap: indicators.vwap,
          supertrend: indicators.supertrend,
          supertrendTrend: indicators.supertrendTrend,
          ema30: indicators.ema30,
          macd: indicators.macd,
          macdSignal: indicators.macdSignal,
          atr14: indicators.atr14,
          pivot: pivots?.classic?.pivot ?? null,
        },
        reason,
      };
    })
  );

  const rankedPool = analyzedSettled
    .filter((r) => r.status === 'fulfilled' && r.value)
    .map((r) => r.value)
    .sort((a, b) => b.rawScore - a.rawScore || Math.abs(b.pctChange) - Math.abs(a.pctChange));

  // Enforce Sector Diversification (max 2 stocks per sector) first, then backfill only if fewer than 4 distinct stocks remain
  const sectorCounts = {};
  const diversified = [];
  const deferred = [];
  for (const item of rankedPool) {
    const sec = item.sector || 'OTHER';
    if ((sectorCounts[sec] || 0) < 2) {
      sectorCounts[sec] = (sectorCounts[sec] || 0) + 1;
      diversified.push(item);
    } else {
      deferred.push(item);
    }
    if (diversified.length >= 4) break;
  }
  while (diversified.length < 4 && deferred.length > 0) {
    diversified.push(deferred.shift());
  }

  const items = diversified.slice(0, 4).map((item, idx) => ({
    rank: idx + 1,
    ...item,
  }));

  return {
    origin: 'NIFTY_BIAS_INDICATORS',
    originLabel: 'Origin 1 · NIFTY Bias + Orthogonal 5-Factor Technicals',
    title: 'Top 4 Equity Stock Tips',
    subtitle: `Top 4 NIFTY 50 stocks (Max 2/Sector) ranked by 5 Orthogonal Factors (Trend, Momentum, Flow, Structure, Relative Strength), VIX-scaled guards & ${indicatorInterval}m indicators`,
    marketBiasUsed: dominantBias,
    biasRegime: strongDirectionalBias ? 'STRONG_DIRECTIONAL' : 'NARROW_RANGE_CHOP',
    leadPct,
    staleCount,
    count: items.length,
    items,
  };
}

export function resolveOrigin2MaxPremium(symbol = '') {
  return String(symbol || '').trim().toUpperCase() === 'NIFTY' ? 150 : 400;
}

/**
 * Origin 2: Index Options suggestions driven by Market Bias + live OI & Levels + SMC
 * with strict option premium caps (< ₹150 for NIFTY; < ₹400 for BANKNIFTY & SENSEX).
 */
async function buildIndexOptionsSuggestions({
  biasData,
  oiData,
  indiaVix,
  chartsBySymbol = new Map(),
  indicatorInterval = 15,
  accessToken = '',
  fetchImpl = fetch,
}) {
  const dominantBias = normalizeMarketBias(biasData?.niftyBias?.dominant);
  const buyPct = Number(biasData?.niftyBias?.buyPct ?? 0);
  const sellPct = Number(biasData?.niftyBias?.sellPct ?? 0);
  const indices = oiData?.indices || [];

  // Ensure intraday + daily chart candles exist for all OI indices (reusing Futures charts where present)
  await Promise.allSettled(
    indices.map(async (idx) => {
      if (chartsBySymbol.has(idx.symbol)) return;
      const fetched = await fetchSymbolCharts({
        symbol: idx.symbol,
        exchange: idx.exchange || (idx.symbol === 'SENSEX' ? 'BSE' : 'NSE'),
        intervalMinutes: indicatorInterval,
        accessToken,
        fetchImpl,
      }).catch(() => ({ intradayCandles: [], dailyCandles: [] }));
      chartsBySymbol.set(idx.symbol, fetched);
    })
  );

  const items = [];
  for (const idx of indices) {
    const strikes =
      Array.isArray(idx.allStrikes) && idx.allStrikes.length > 0
        ? idx.allStrikes
        : Array.isArray(idx.nearStrikes)
          ? idx.nearStrikes
          : [];
    const spot = Number(idx.spotPrice || 0);
    if (!spot || strikes.length === 0) continue;

    // Combine Market Bias + OI Sentiment + PCR + Predicted Move
    let score = 0;
    if (dominantBias === 'BULLISH') score += 2;
    else if (dominantBias === 'BEARISH') score -= 2;

    if (idx.oiSentiment === 'BULLISH') score += 2.2;
    else if (idx.oiSentiment === 'BEARISH') score -= 2.2;

    if (Number(idx.pcr) >= 1.15) score += 1.2;
    else if (Number(idx.pcr) > 0 && Number(idx.pcr) <= 0.78) score -= 1.2;

    if (Number(idx.predictedPointsMove) > 0) score += 0.8;
    else if (Number(idx.predictedPointsMove) < 0) score -= 0.8;

    const optionType = score < 0 || (score === 0 && Number(idx.predictedPointsMove) <= 0) ? 'PE' : 'CE';
    const isCall = optionType === 'CE';

    // Strict Origin 2 price ceiling: < ₹150 for NIFTY, < ₹400 for BANKNIFTY & SENSEX
    const maxPremiumCap = resolveOrigin2MaxPremium(idx.symbol);
    const atmStrike = Number(idx.levels?.atmStrike || spot);
    const schedule = INDEX_EXPIRY_SCHEDULE[idx.symbol] || INDEX_EXPIRY_SCHEDULE.NIFTY;
    const dteDays = computeDteDaysIst(idx.expiry);
    const idxCharts = chartsBySymbol.get(idx.symbol) || { intradayCandles: [], dailyCandles: [] };
    const spotAtr14 =
      calcAtrFromCandles(idxCharts.intradayCandles, 14) || round2(spot * 0.004);
    const getLegLtp = (row) => Number(isCall ? row.ceLtp : row.peLtp);
    const getLegOi = (row) => Number((isCall ? row.ceOi : row.peOi) ?? 0);
    const getLegVol = (row) => Number((isCall ? row.ceVol : row.peVol) ?? 0);
    const chainHasVol = strikes.some((r) => Number(r.ceVol || 0) > 0 || Number(r.peVol || 0) > 0);
    const vixIv = Number(indiaVix?.value || 14.5);

    const eligibleUnderCap = strikes
      .filter((s) => {
        const p = getLegLtp(s);
        return Number.isFinite(p) && p > 0.2 && p < maxPremiumCap;
      })
      .map((s) => {
        const legLtp = getLegLtp(s);
        const legOi = getLegOi(s);
        const legVol = getLegVol(s);
        const bid = Number((isCall ? s.ceBid : s.peBid) ?? 0);
        const ask = Number((isCall ? s.ceAsk : s.peAsk) ?? 0);
        const spreadPct =
          bid > 0 && ask >= bid ? round2(((ask - bid) / ((ask + bid) / 2)) * 100) : null;
        const ivPct = Number((isCall ? s.ceIv : s.peIv) ?? vixIv) || vixIv;
        const rawDelta =
          (isCall ? s.ceDelta : s.peDelta) ??
          estimateOptionDelta({
            spot,
            strike: Number(s.strike),
            dteDays: dteDays != null ? Math.max(0.25, dteDays) : schedule.hasWeekly ? 2 : 12,
            ivPct,
            optionType,
          });
        const absDelta = Math.abs(Number(rawDelta));
        const inDeltaBand =
          absDelta >= schedule.targetDeltaBand[0] && absDelta <= schedule.targetDeltaBand[1];
        const liquidityPass = chainHasVol
          ? legLtp >= 5 && legOi >= 15_000 && legVol >= 250 && (spreadPct == null || spreadPct <= 2.0)
          : legLtp >= 5 && legOi > 0;
        return {
          row: s,
          legLtp,
          legOi,
          legVol,
          spreadPct,
          delta: round2(rawDelta),
          absDelta: round2(absDelta),
          inDeltaBand,
          liquidityPass,
        };
      })
      .sort((a, b) => {
        if (a.liquidityPass !== b.liquidityPass) return a.liquidityPass ? -1 : 1;
        if (a.inDeltaBand !== b.inDeltaBand) return a.inDeltaBand ? -1 : 1;

        const aNonPenny = a.legLtp >= 5;
        const bNonPenny = b.legLtp >= 5;
        if (aNonPenny !== bNonPenny) return aNonPenny ? -1 : 1;

        const distDiff = Math.abs(a.row.strike - atmStrike) - Math.abs(b.row.strike - atmStrike);
        if (distDiff !== 0) return distDiff;
        return b.legLtp - a.legLtp;
      });

    const selectedMeta = eligibleUnderCap[0] || null;
    const chosen = selectedMeta?.row || null;
    if (!chosen) continue;

    const ltp = round2(isCall ? chosen.ceLtp : chosen.peLtp);
    const strikeOi = Number(isCall ? chosen.ceOi : chosen.peOi);
    const strikeOiChange = Number(isCall ? chosen.ceOiChange : chosen.peOiChange);
    const oppStrikeOi = Number(isCall ? chosen.peOi : chosen.ceOi);

    // Underlying spot invalidation converted via option delta -> SL & Targets
    const safeLtp = Math.max(0.5, ltp);
    const effDelta = Math.max(0.25, Number(selectedMeta?.absDelta || 0.45));
    const callWall = Number(idx.levels?.resistance ?? 0);
    const putWall = Number(idx.levels?.support ?? 0);
    const spotRiskRaw = spotAtr14 * 1.1;
    const spotInvalidation = isCall
      ? round2(
          putWall > 0 && spot - putWall <= spotAtr14 * 2 && spot - putWall >= spotAtr14 * 0.6
            ? putWall
            : spot - spotRiskRaw
        )
      : round2(
          callWall > spot && callWall - spot <= spotAtr14 * 2 && callWall - spot >= spotAtr14 * 0.6
            ? callWall
            : spot + spotRiskRaw
        );
    const spotRiskPts = Math.max(spotAtr14 * 0.75, Math.abs(spot - spotInvalidation));
    const deltaTranslatedRisk = spotRiskPts * effDelta;
    const risk = round2(
      Math.max(safeLtp * 0.16, Math.min(safeLtp * 0.36, deltaTranslatedRisk))
    );
    const entryLow = round2(Math.max(0.5, safeLtp * 0.96));
    const entryHigh = round2(
      safeLtp >= maxPremiumCap - 0.05
        ? safeLtp
        : Math.min(maxPremiumCap - 0.05, safeLtp * 1.03)
    );
    const doNotChaseBeyond = round2(
      Math.min(maxPremiumCap, Math.max(entryHigh, safeLtp * 1.06))
    );
    const stopLoss = round2(Math.max(0.5, safeLtp - risk));
    const target1 = round2(safeLtp + risk * 1.5);
    const target2 = round2(safeLtp + risk * 2.4);

    const alignment =
      (optionType === 'PE' && idx.oiSentiment === 'BEARISH') ||
      (optionType === 'CE' && idx.oiSentiment === 'BULLISH')
        ? 'ALIGNED WITH OI & MARKET BIAS'
        : `BIAS-TILTED (${dominantBias} vs OI ${idx.oiSentiment})`;

    const triggerPrice = isCall
      ? idx.levels?.support || atmStrike
      : idx.levels?.resistance || atmStrike;

    const spotTrigger = isCall
      ? `Hold above OI Support ${fmtInr(idx.levels?.support)} / break Resistance ${fmtInr(idx.levels?.resistance)} towards Predicted ${fmtInr(idx.predictedLevel)}`
      : `Stay below OI Resistance ${fmtInr(idx.levels?.resistance)} / slip under ATM ${fmtInr(atmStrike)} towards Predicted ${fmtInr(idx.predictedLevel)}`;

    const oiWritingNote = isCall
      ? strikeOiChange > 0
        ? `Strike has ${strikeOi.toLocaleString('en-IN')} Call OI (${fmtSigned(strikeOiChange, 0)} Chg) so enter strictly with spot confirmation above ₹${fmtInr(triggerPrice)}`
        : `Call OI unwinding (${fmtSigned(strikeOiChange, 0)} lots) reduces overhead call resistance`
      : strikeOiChange > 0
        ? `Put OI addition (${fmtSigned(strikeOiChange, 0)} lots) shows active hedging/writing; momentum accelerates cleanly below ₹${fmtInr(atmStrike)}`
        : `Put OI unwinding (${fmtSigned(strikeOiChange, 0)} lots) confirms Put writers exiting downside protection`;

    const smc = analyzeSmartMoneyConcepts({
      intradayCandles: idxCharts.intradayCandles,
      dailyCandles: idxCharts.dailyCandles,
      livePrice: spot,
      tradeDirection: isCall ? 'BUY' : 'SELL',
    });

    const expiryDayCaution =
      dteDays != null && dteDays <= schedule.expiryRollDte
        ? `0-DTE Gamma Caution (DTE ${dteDays}d) — strict 60m time stop & prefer next expiry after 13:30 IST`
        : null;

    const reason =
      `Market Bias is ${dominantBias} (Sell ${sellPct}% vs Buy ${buyPct}%) while ${idx.symbol} [${schedule.scheduleNote}] live OI reports ${idx.oiSentiment} sentiment (PCR ${idx.pcr}, Max Pain ${fmtInr(
        idx.levels?.maxPain
      )}, Expected OI Target ${fmtInr(idx.predictedLevel)}, ${fmtSigned(idx.predictedPointsMove, 0)} pts). ` +
      `Major Call Resistance wall sits at ${fmtInr(idx.levels?.resistance)} against Put Support wall at ${fmtInr(
        idx.levels?.support
      )}. ` +
      `Selected ${chosen.strike} ${optionType} (${idx.expiry}${dteDays != null ? `, DTE ${dteDays}d` : ''}, Δ ${selectedMeta?.delta}) @ ₹${fmtInr(ltp)} (< ₹${maxPremiumCap} cap · Lot ${idx.lotSize}, Opp OI ${oppStrikeOi.toLocaleString(
        'en-IN'
      )}): ${oiWritingNote}; Underlying Invalidation ₹${fmtInr(spotInvalidation)}${indiaVix?.value ? `; India VIX @ ${indiaVix.value} (${indiaVix.regime})` : ''}.${
        smc?.available ? ` SMC: ${smc.summary}.` : ''
      }`;

    const minWallBuffer = idx.symbol === 'NIFTY' ? 40 : 100;
    const distToWall = isCall
      ? callWall > spot
        ? round2(callWall - spot)
        : null
      : putWall > 0 && putWall < spot
        ? round2(spot - putWall)
        : null;
    const wallClearanceAtr =
      distToWall != null && spotAtr14 > 0 ? round2(distToWall / spotAtr14) : null;
    const oiWallWarning =
      distToWall != null && ((wallClearanceAtr != null && wallClearanceAtr < 0.8) || distToWall < minWallBuffer)
        ? `Spot is only ${distToWall} pts (${wallClearanceAtr ?? '—'}x ATR) from ${isCall ? 'Call Resistance' : 'Put Support'} wall (${
            isCall ? callWall : putWall
          })`
        : null;

    const lot = Number(idx.lotSize || 1);
    const optFactorScore = round2(Math.min(100, Math.max(32, Math.abs(score) * 14 + (alignment.startsWith('ALIGNED') ? 15 : 0))));

    items.push({
      symbol: idx.symbol,
      underlying: idx.symbol,
      label: idx.label,
      origin: 'MARKET_BIAS_OI_LEVELS',
      originLabel: 'Market Bias + Live OI & Levels',
      contractName: `${idx.symbol} ${chosen.strike} ${optionType}`,
      strike: chosen.strike,
      optionType,
      direction: 'BUY OPTION',
      alignment,
      oiWallWarning,
      wallClearanceAtr,
      expiry: idx.expiry,
      expirySchedule: schedule.scheduleNote,
      hasWeeklyExpiry: schedule.hasWeekly,
      dteDays,
      expiryDayCaution,
      delta: selectedMeta?.delta ?? null,
      volume: selectedMeta?.legVol ?? 0,
      spreadPct: selectedMeta?.spreadPct ?? null,
      liquidityStatus: chainHasVol
        ? selectedMeta?.liquidityPass
          ? 'VERIFIED_LIQUID'
          : 'THIN_LIQUIDITY_FALLBACK'
        : 'OI_ONLY_FEED',
      maxPremiumCap,
      lotSize: lot,
      riskPerUnitInr: risk,
      riskPerLotInr: round2(risk * lot),
      thesisInvalidationLevel: spotInvalidation,
      maxHoldMinutes: dteDays != null && dteDays <= 0.5 ? 60 : 120,
      doNotChaseBeyond,
      scoreSnapshot: {
        factorScore: optFactorScore,
        scoreBucket: scoreToBucketLabel(optFactorScore),
      },
      spotPrice: spot,
      predictedLevel: idx.predictedLevel,
      predictedPointsMove: idx.predictedPointsMove,
      pcr: idx.pcr,
      oiSentiment: idx.oiSentiment,
      ltp,
      strikeOi,
      strikeOiChange,
      entryZone: `₹${fmtInr(entryLow)} – ₹${fmtInr(entryHigh)}`,
      entryLow,
      entryHigh,
      stopLoss,
      target1,
      target2,
      riskReward: `1 : ${round2((target1 - safeLtp) / Math.max(0.5, risk))}`,
      spotTrigger,
      smc,
      oiWalls: {
        support: idx.levels?.support ?? null,
        resistance: idx.levels?.resistance ?? null,
        maxPain: idx.levels?.maxPain ?? null,
        atmStrike,
      },
      reason,
    });
  }

  return {
    origin: 'MARKET_BIAS_OI_LEVELS',
    originLabel: 'Origin 2 · Market Bias + Live OI & Levels',
    title: 'Index Options Suggestions',
    subtitle: 'Near-expiry CE/PE strike setups derived from Weighted NIFTY Bias, PCR, Max Pain & Call/Put OI Walls (Strictly < ₹150 NIFTY · < ₹400 BANKNIFTY & SENSEX)',
    marketBiasUsed: dominantBias,
    count: items.length,
    items,
  };
}

/**
 * Resolves the nearest-month Futures contract descriptor (Index or F&O Stock) & fetches its live FNO quote.
 */
async function fetchLiveFuturesContract({
  underlying,
  instrumentType = 'INDEX_FUTURE',
  fallbackTitle,
  defaultLotSize = null,
  requireLiveContract = false,
  oiInfo = null,
  stockQuote = null,
  masterContracts = [],
  indicatorInterval = 15,
  accessToken = '',
  fetchImpl = fetch,
}) {
  const searched = await searchGrowwNearFuture(underlying, fetchImpl).catch(() => null);
  const masterMatches = (Array.isArray(masterContracts) ? masterContracts : [])
    .filter(
      (c) =>
        String(c.underlying || '').toUpperCase() === underlying.toUpperCase() &&
        String(c.instType || '').toUpperCase() === 'FUT' &&
        String(c.segment || '').toUpperCase() === 'FNO'
    )
    .sort((a, b) => String(a.expiry || '').localeCompare(String(b.expiry || '')));
  const todayKey = getIstDateKey();
  const masterNear =
    masterMatches.find((m) => !m.expiry || m.expiry >= todayKey) || masterMatches[0] || null;
  const masterNext =
    masterMatches.find((m) => masterNear && m.expiry && masterNear.expiry && m.expiry > masterNear.expiry) ||
    masterMatches[1] ||
    null;

  const contractSymbol = searched?.contractSymbol || masterNear?.symbol || '';
  const title = searched?.title || fallbackTitle || `${underlying} Near Month Future`;
  const expiry = searched?.expiry || masterNear?.expiry || oiInfo?.expiry || 'Near Month';
  const underlyingSearchId = searched?.underlyingSearchId || null;

  if (requireLiveContract && !contractSymbol) {
    return null;
  }

  let fnoQuote = null;
  if (contractSymbol) {
    fnoQuote = await fetchGrowwFnoLiveQuote(contractSymbol, fetchImpl).catch(() => null);
  }

  if (requireLiveContract && !fnoQuote) {
    return null;
  }

  let lotSizeSource = 'fallback';
  let resolvedLotSize = 0;
  if (Number(masterNear?.lotSize) > 0) {
    resolvedLotSize = Number(masterNear.lotSize);
    lotSizeSource = 'instrument_master';
  } else if (Number(oiInfo?.lotSize) > 0) {
    resolvedLotSize = Number(oiInfo.lotSize);
    lotSizeSource = 'groww_option_chain';
  }
  if (!resolvedLotSize && underlyingSearchId) {
    try {
      const ocRes = await fetchImpl(
        `https://groww.in/v1/api/option_chain_service/v1/option_chain/${encodeURIComponent(
          underlyingSearchId
        )}`,
        {
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        }
      );
      if (ocRes.ok) {
        const ocJson = await ocRes.json();
        const lot = Number(ocJson?.optionChain?.expiryDetailsDto?.expiryLotSize ?? 0);
        if (lot > 0) {
          resolvedLotSize = lot;
          lotSizeSource = 'groww_option_chain';
        }
      }
    } catch {
      resolvedLotSize = 0;
    }
  }
  if (!(resolvedLotSize > 0) && Number(defaultLotSize) > 0) {
    resolvedLotSize = Number(defaultLotSize);
    lotSizeSource = 'fallback';
  }

  const charts = await fetchSymbolCharts({
    symbol: underlying,
    exchange: 'NSE',
    intervalMinutes: indicatorInterval,
    accessToken,
    fetchImpl,
  }).catch(() => ({ intradayCandles: [], dailyCandles: [], quote: null }));

  const spotPrice = Number(
    oiInfo?.spotPrice ||
      charts.quote?.last_price ||
      charts.intradayCandles.at(-1)?.[4] ||
      stockQuote?.ltp ||
      fnoQuote?.ltp ||
      0
  );

  const ltp = Number(fnoQuote?.ltp || spotPrice);
  const prevClose = Number(
    fnoQuote?.close || charts.quote?.ohlc_parsed?.close || stockQuote?.prevClose || ltp
  );
  const dayChange = round2(fnoQuote?.dayChange ?? ltp - prevClose);
  const dayChangePct = round2(
    fnoQuote?.dayChangePerc ?? (prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0)
  );
  const basisPts = round2(ltp - spotPrice);
  const basisPct = spotPrice > 0 ? round2((basisPts / spotPrice) * 100) : 0;

  const openInterest = Number(fnoQuote?.openInterest ?? 0);
  const prevOpenInterest = Number(fnoQuote?.prevOpenInterest ?? openInterest);
  const oiChange = Number((openInterest - prevOpenInterest).toFixed(0));
  const oiChangePct = round2(
    fnoQuote?.oiDayChangePerc ?? (prevOpenInterest > 0 ? (oiChange / prevOpenInterest) * 100 : 0)
  );
  const totalBuyQty = Number(fnoQuote?.totalBuyQty ?? 0);
  const totalSellQty = Number(fnoQuote?.totalSellQty ?? 0);

  let oiBuildup = 'LIVE STRUCTURE FLOW';
  if (openInterest > 0 && prevOpenInterest > 0) {
    if (dayChange >= 0 && oiChange >= 0) oiBuildup = 'LONG BUILDUP';
    else if (dayChange < 0 && oiChange >= 0) oiBuildup = 'SHORT BUILDUP';
    else if (dayChange >= 0 && oiChange < 0) oiBuildup = 'SHORT COVERING';
    else oiBuildup = 'LONG UNWINDING';
  }

  // Compute spot 15m/1D technicals and calibrate pivots/levels into Futures pricing space using basis offset
  const indicators = computeInstrumentIndicators({
    intradayCandles: charts.intradayCandles,
    dailyCandles: charts.dailyCandles,
  });
  const spotPivots = calculateAllPivots(charts.dailyCandles, charts.intradayCandles);
  const dailyStructure = analyzeSwingStructure(charts.dailyCandles, spotPrice, 2);
  const intradayStructure = analyzeSwingStructure(charts.intradayCandles, spotPrice, 2);

  const spotPlan = buildTradeEntryPlan({
    symbol: underlying,
    spotPrice,
    pivots: spotPivots,
    dailyStructure,
    intradayStructure,
    indicators,
    optionChain: oiInfo,
  });

  const shiftPrice = (p) => (Number.isFinite(Number(p)) ? round2(Number(p) + basisPts) : null);

  const dteDays = computeDteDaysIst(expiry);
  const annualizedBasisPct =
    spotPrice > 0 && dteDays != null && dteDays > 0
      ? round2((basisPts / spotPrice) * (365 / Math.max(1, dteDays)) * 100)
      : null;
  const rolloverRequired = Boolean(dteDays != null && dteDays <= 2);
  const rolloverContractSymbol = rolloverRequired && masterNext?.symbol ? masterNext.symbol : null;
  const effectiveLot = resolvedLotSize || 1;
  const marginPct = instrumentType === 'INDEX_FUTURE' ? 0.16 : 0.22;
  const estimatedMarginInr = round2(ltp * effectiveLot * marginPct);

  return {
    underlying,
    instrumentType,
    contractSymbol: contractSymbol || `${underlying}_NEAR_FUT`,
    title,
    expiry,
    dteDays,
    lotSize: effectiveLot,
    lotSizeSource,
    rolloverRequired,
    rolloverContractSymbol,
    annualizedBasisPct,
    estimatedMarginInr,
    staleFallback: Boolean(charts.staleFallback),
    ltp: round2(ltp),
    spotPrice: round2(spotPrice),
    basisPts,
    basisPct,
    open: round2(fnoQuote?.open ?? charts.quote?.ohlc_parsed?.open ?? stockQuote?.open ?? ltp),
    high: round2(fnoQuote?.high ?? charts.quote?.ohlc_parsed?.high ?? stockQuote?.high ?? ltp),
    low: round2(fnoQuote?.low ?? charts.quote?.ohlc_parsed?.low ?? stockQuote?.low ?? ltp),
    prevClose: round2(prevClose),
    dayChange,
    dayChangePct,
    openInterest,
    oiChange,
    oiChangePct,
    oiBuildup,
    totalBuyQty,
    totalSellQty,
    volume: Number(fnoQuote?.volume ?? 0),
    feedSource: fnoQuote ? 'groww_live_fno' : 'spot_basis_estimate',
    indicators: {
      ...indicators,
      vwap: shiftPrice(indicators.vwap),
      supertrend: shiftPrice(indicators.supertrend),
      ema30: shiftPrice(indicators.ema30),
    },
    pivot: shiftPrice(spotPivots?.classic?.pivot),
    supports: (spotPlan.supports || []).map((s) => ({ ...s, price: shiftPrice(s.price) })),
    resistances: (spotPlan.resistances || []).map((r) => ({ ...r, price: shiftPrice(r.price) })),
    intradayStructure,
    dailyStructure,
    oiInfo,
    _charts: {
      intradayCandles: charts.intradayCandles,
      dailyCandles: charts.dailyCandles,
    },
  };
}

/**
 * Origin 3: Top 2 Live Futures Contract Entries evaluated across Index Futures AND F&O Stock Futures.
 */
async function buildFuturesEntries({
  biasData,
  oiData,
  masterContracts = [],
  indicatorInterval = 15,
  accessToken = '',
  fetchImpl = fetch,
}) {
  const dominantBias = normalizeMarketBias(biasData?.niftyBias?.dominant);
  const oiMap = new Map((oiData?.indices || []).map((i) => [i.symbol, i]));

  // Select top F&O stock futures candidates from NIFTY 50 breadth alongside NIFTY & BANKNIFTY index futures
  const evaluatedStocks = (biasData?.stocks || [])
    .filter((s) => Number(s.ltp) > 0 && Number(s.prevClose) > 0)
    .map(evaluateStockExcelRow)
    .sort((a, b) => {
      const alignedA =
        (dominantBias === 'BEARISH' && (a.isSellTarget || a.pctChange < 0)) ||
        (dominantBias === 'BULLISH' && (a.isBuyTarget || a.pctChange > 0))
          ? 20
          : 0;
      const alignedB =
        (dominantBias === 'BEARISH' && (b.isSellTarget || b.pctChange < 0)) ||
        (dominantBias === 'BULLISH' && (b.isBuyTarget || b.pctChange > 0))
          ? 20
          : 0;
      return alignedB + Math.abs(b.pctChange) - (alignedA + Math.abs(a.pctChange));
    })
    .slice(0, 6);

  const specs = [
    {
      underlying: 'NIFTY',
      instrumentType: 'INDEX_FUTURE',
      fallbackTitle: 'NIFTY Near Month Future',
      defaultLotSize: oiMap.get('NIFTY')?.lotSize || 65,
      requireLiveContract: false,
    },
    {
      underlying: 'BANKNIFTY',
      instrumentType: 'INDEX_FUTURE',
      fallbackTitle: 'BANKNIFTY Near Month Future',
      defaultLotSize: oiMap.get('BANKNIFTY')?.lotSize || 30,
      requireLiveContract: false,
    },
    ...evaluatedStocks.map((stock) => ({
      underlying: stock.symbol,
      instrumentType: 'STOCK_FUTURE',
      fallbackTitle: `${stock.symbol} Near Month Future`,
      defaultLotSize: null,
      requireLiveContract: true,
      stockQuote: stock,
    })),
  ];

  const settled = await Promise.allSettled(
    specs.map((spec) =>
      fetchLiveFuturesContract({
        ...spec,
        oiInfo: oiMap.get(spec.underlying) || null,
        masterContracts,
        indicatorInterval,
        accessToken,
        fetchImpl,
      })
    )
  );

  let staleCount = 0;
  const candidates = settled
    .filter((r) => r.status === 'fulfilled' && r.value?.ltp > 0)
    .map((r) => {
      const f = r.value;
      if (f.staleFallback) staleCount += 1;
      // Sanity check on live FNO contracts: block dead zero-OI/zero-vol stock futures & extreme anomalous basis
      if (
        f.instrumentType === 'STOCK_FUTURE' &&
        f.feedSource === 'groww_live_fno' &&
        f.openInterest > 0 &&
        f.openInterest < 100
      ) {
        return null;
      }
      if (f.annualizedBasisPct != null && Math.abs(f.annualizedBasisPct) > 45) {
        return null;
      }

      let score = 0;

      if (dominantBias === 'BULLISH') score += 2.2;
      else if (dominantBias === 'BEARISH') score -= 2.2;

      if (f.oiBuildup === 'LONG BUILDUP' || f.oiBuildup === 'SHORT COVERING') score += 1.8;
      else if (f.oiBuildup === 'SHORT BUILDUP' || f.oiBuildup === 'LONG UNWINDING') score -= 1.8;

      if (f.totalSellQty > 0 || f.totalBuyQty > 0) {
        score += f.totalBuyQty >= f.totalSellQty ? 1.1 : -1.1;
      }

      if (f.indicators.vwap != null) score += f.ltp >= f.indicators.vwap ? 1 : -1;
      if (f.indicators.supertrendTrend != null) score += f.indicators.supertrendTrend === 1 ? 1.5 : -1.5;
      if (f.indicators.rsi14 != null) {
        if (f.indicators.rsi14 >= 54) score += 0.9;
        else if (f.indicators.rsi14 <= 46) score -= 0.9;
      }
      if (f.oiInfo?.oiSentiment === 'BULLISH') score += 1;
      else if (f.oiInfo?.oiSentiment === 'BEARISH') score -= 1;
      if (f.dayChangePct >= 0.4) score += 0.8;
      else if (f.dayChangePct <= -0.4) score -= 0.8;

      // Quantitative conviction magnitude for ranking across BOTH Index Futures and F&O Stock Futures
      let convictionScore = Math.abs(score) * 10;
      if (f.oiBuildup === 'SHORT BUILDUP' || f.oiBuildup === 'LONG BUILDUP') convictionScore += 14;
      else if (f.oiBuildup === 'SHORT COVERING' || f.oiBuildup === 'LONG UNWINDING') convictionScore += 9;
      convictionScore += Math.min(14, Math.abs(f.oiChangePct) * 3);
      convictionScore += Math.min(12, Math.abs(f.dayChangePct) * 4);
      if (f.feedSource === 'groww_live_fno') convictionScore += 8;

      const direction = score <= 0 ? 'SELL FUTURES' : 'BUY FUTURES';
      const tradeDir = direction.startsWith('SELL') ? 'SELL' : 'BUY';

      const smc = analyzeSmartMoneyConcepts({
        intradayCandles: f._charts?.intradayCandles || [],
        dailyCandles: f._charts?.dailyCandles || [],
        livePrice: f.spotPrice || f.ltp,
        tradeDirection: tradeDir,
      });

      const safeAtr = f.indicators.atr14 || Math.max(f.ltp * 0.006, 5);
      const plan = buildDirectionalPlan({
        direction: tradeDir,
        price: f.ltp,
        atr: safeAtr,
        supports: f.supports,
        resistances: f.resistances,
      });

      const midEntry = (plan.entryLow + plan.entryHigh) / 2;
      const riskPerUnit = round2(Math.max(0.5, Math.abs(midEntry - plan.stopLoss)));
      const riskPerLotInr = round2(riskPerUnit * Math.max(1, Number(f.lotSize || 1)));
      const doNotChaseBeyond =
        tradeDir === 'SELL'
          ? round2(Math.max(1, plan.entryLow - safeAtr * 0.35))
          : round2(plan.entryHigh + safeAtr * 0.35);

      const orderFlowNote =
        f.totalBuyQty > 0 || f.totalSellQty > 0
          ? `Order Book Depth shows ${f.totalSellQty.toLocaleString('en-IN')} Sell Qty vs ${f.totalBuyQty.toLocaleString(
              'en-IN'
            )} Buy Qty`
          : `Intraday move ${fmtSigned(f.dayChangePct)}%`;

      const oiNote =
        f.openInterest > 0
          ? `Futures OI is ${f.openInterest.toLocaleString('en-IN')} (${fmtSigned(f.oiChangePct)}% day chg -> ${f.oiBuildup})`
          : `OI Regime: ${f.oiBuildup}`;

      const techBits = [
        f.indicators.vwap ? `VWAP ₹${fmtInr(f.indicators.vwap)}` : null,
        f.indicators.supertrend
          ? `Supertrend ₹${fmtInr(f.indicators.supertrend)} (${f.indicators.supertrendTrend === 1 ? 'BUY' : 'SELL'})`
          : null,
        f.indicators.rsi14 != null ? `RSI(14) ${f.indicators.rsi14}` : null,
        f.intradayStructure?.trend ? `15m Structure ${f.intradayStructure.trend}` : null,
      ]
        .filter(Boolean)
        .join(' · ');

      const rolloverText = f.rolloverRequired
        ? ` [EXPIRY ROLLOVER NOTICE: DTE ${f.dteDays}d${f.rolloverContractSymbol ? ` -> Next ${f.rolloverContractSymbol}` : ''}]`
        : '';

      const assetClassLabel = f.instrumentType === 'STOCK_FUTURE' ? 'F&O Stock Future' : 'Index Future';
      const futFactorScore = round2(Math.min(100, Math.max(32, convictionScore)));
      const reason =
        `[${assetClassLabel}] ${f.contractSymbol} (${f.expiry}, Lot ${f.lotSize} via ${f.lotSizeSource}) trades at ₹${fmtInr(
          f.ltp
        )} vs Spot ₹${fmtInr(f.spotPrice)} (Basis ${fmtSigned(f.basisPts)} pts${
          f.annualizedBasisPct != null ? ` · Ann ${f.annualizedBasisPct}%` : ''
        }). ` +
        `${oiNote}; ${orderFlowNote}; Risk/Lot ₹${fmtInr(riskPerLotInr)} (Est Margin ₹${fmtInr(
          f.estimatedMarginInr
        )}). ` +
        `Live technicals (${techBits || `Pivot ₹${fmtInr(f.pivot)}`}) align with ${dominantBias} NIFTY Bias for a ${direction} setup from ₹${fmtInr(
          plan.entryLow
        )}–₹${fmtInr(plan.entryHigh)}, SL ₹${fmtInr(plan.stopLoss)}, targeting ₹${fmtInr(plan.target1)} & ₹${fmtInr(
          plan.target2
        )} (${plan.riskReward} R:R).${rolloverText}${smc?.available ? ` SMC: ${smc.summary}.` : ''}`;

      return {
        convictionScore: round2(convictionScore),
        _underlying: f.underlying,
        _charts: f._charts,
        item: {
          origin: 'LIVE_FUTURES_ANALYSIS',
          originLabel: 'Live Futures Market Structure & OI Flow (Index + F&O Stocks)',
          instrumentType: f.instrumentType,
          contractSymbol: f.contractSymbol,
          title: f.title,
          underlying: f.underlying,
          expiry: f.expiry,
          dteDays: f.dteDays,
          lotSize: f.lotSize,
          lotSizeSource: f.lotSizeSource,
          rolloverRequired: f.rolloverRequired,
          rolloverContractSymbol: f.rolloverContractSymbol,
          marginRequiredInr: f.estimatedMarginInr,
          riskPerUnitInr: riskPerUnit,
          riskPerLotInr,
          doNotChaseBeyond,
          thesisInvalidationLevel: plan.stopLoss,
          scoreSnapshot: {
            factorScore: futFactorScore,
            scoreBucket: scoreToBucketLabel(futFactorScore),
          },
          direction,
          action: direction === 'SELL FUTURES' ? 'SHORT FUTURES ON BOUNCE' : 'LONG FUTURES ON PULLBACK',
          ltp: f.ltp,
          spotPrice: f.spotPrice,
          basisPts: f.basisPts,
          basisPct: f.basisPct,
          annualizedBasisPct: f.annualizedBasisPct,
          dayChange: f.dayChange,
          dayChangePct: f.dayChangePct,
          openInterest: f.openInterest,
          oiChangePct: f.oiChangePct,
          oiBuildup: f.oiBuildup,
          totalBuyQty: f.totalBuyQty,
          totalSellQty: f.totalSellQty,
          volume: f.volume,
          feedSource: f.feedSource,
          entryZone: plan.entryZone,
          entryLow: plan.entryLow,
          entryHigh: plan.entryHigh,
          stopLoss: plan.stopLoss,
          target1: plan.target1,
          target2: plan.target2,
          riskReward: plan.riskReward,
          indicators: {
            rsi14: f.indicators.rsi14,
            vwap: f.indicators.vwap,
            supertrend: f.indicators.supertrend,
            supertrendTrend: f.indicators.supertrendTrend,
            atr14: f.indicators.atr14,
            pivot: f.pivot,
          },
          structureTrend: f.intradayStructure?.trend || 'INSUFFICIENT DATA',
          smc,
          reason,
        },
      };
    })
    .filter(Boolean);

  candidates.sort((a, b) => b.convictionScore - a.convictionScore);
  const top2 = candidates.slice(0, 2).map((c) => c.item);
  const futuresByContract = {};
  const chartsByUnderlying = new Map();
  for (const c of candidates) {
    futuresByContract[c.item.contractSymbol] = c.item.ltp;
    if (c._underlying && c._charts) {
      chartsByUnderlying.set(c._underlying, c._charts);
    }
  }

  return {
    section: {
      origin: 'LIVE_FUTURES_ANALYSIS',
      originLabel: 'Origin 3 · Live Futures Market Structure & OI Flow (Index + F&O Stocks)',
      title: 'Live Futures Contract Entries (2)',
      subtitle:
        'Evaluated across Index Futures & liquid F&O Stock Futures using Instrument-Master lot sizing, basis sanity, OI buildup, flow & 15m technicals',
      marketBiasUsed: dominantBias,
      evaluatedCount: candidates.length,
      staleCount,
      count: top2.length,
      items: top2,
    },
    futuresByContract,
    chartsByUnderlying,
  };
}

/**
 * Origin 4: Gann Square of 9 Filtered Stock Recommendations directly from <= 0.002% scanner + SMC.
 */
async function buildGannRecommendationsSection(
  gannScan,
  { indicatorInterval = 15, accessToken = '', fetchImpl = fetch } = {}
) {
  const combined = [
    ...(gannScan?.sellSuggested || []),
    ...(gannScan?.buySuggested || []),
  ].sort((a, b) => Number(b.priorityScore ?? 0) - Number(a.priorityScore ?? 0));

  // Fill SMC for any Gann filtered item whose snapshot did not yet carry active SMC bars
  const enrichTargets = combined.filter((s) => !s?.smc?.available).slice(0, 10);
  if (enrichTargets.length > 0) {
    await Promise.allSettled(
      enrichTargets.map(async (stock) => {
        const charts = await fetchSymbolCharts({
          symbol: stock.symbol,
          exchange: stock.exchange || 'NSE',
          intervalMinutes: indicatorInterval,
          accessToken,
          fetchImpl,
        }).catch(() => ({ intradayCandles: [], dailyCandles: [] }));
        stock.smc = analyzeSmartMoneyConcepts({
          intradayCandles: charts.intradayCandles,
          dailyCandles: charts.dailyCandles,
          livePrice: stock.ltp,
          tradeDirection: stock.direction,
        });
      })
    );
  }

  const items = combined.map((stock) => {
    const tList = Array.isArray(stock.activeTargets) && stock.activeTargets.length
      ? stock.activeTargets
      : stock.direction === 'SELL'
        ? stock.sellTargets || []
        : stock.buyTargets || [];
    const target1 = tList[0] ?? null;
    const target2 = tList[1] ?? null;

    const matchErrPct = stock.matchedLevel?.errPct ?? stock.matchedLevel?.errorPct ?? 0;
    const matchDesc = stock.matchedLevel
      ? `${stock.matchedLevel.name} (₹${fmtInr(stock.matchedLevel.price)}, Error ${matchErrPct}% ≤ 0.002%)`
      : 'Gann Recommendation Level';

    const smcNote = stock.smc?.available ? ` SMC: ${stock.smc.summary}.` : '';
    const reason =
      `${stock.accurateReason}. Computed from Previous Close ₹${fmtInr(stock.prevClose)} via Gann Square of 9 (${matchDesc}): ` +
      `LTP ₹${fmtInr(stock.ltp)} strictly holds ${
        stock.direction === 'SELL' ? `below Resistance High ₹${fmtInr(stock.high)}` : `above Support Low ₹${fmtInr(stock.low)}`
      } without invalidation, qualifying directly under the strict ≤ 0.002% filter with Entry ₹${fmtInr(
        stock.activeEntry
      )}, SL ₹${fmtInr(stock.activeStopLoss)}${target1 ? `, Target 1 ₹${fmtInr(target1)}` : ''}.${smcNote}`;

    return {
      ...stock,
      origin: 'GANN_SQ9_FILTER',
      originLabel: 'Gann Square of 9 (Strict ≤ 0.002% H/L Filter)',
      entryPrice: stock.activeEntry,
      stopLoss: stock.activeStopLoss,
      target1,
      target2,
      allTargets: tList,
      smc: stock.smc || null,
      reason,
    };
  });

  const removedStocks = (gannScan?.removedStocks || []).map((r) => ({
    symbol: r.symbol,
    direction: r.direction,
    ltp: r.ltp,
    high: r.high,
    low: r.low,
    reason: r.removalStatus?.reason || r.accurateReason || 'Crossed kept Gann level and removed immediately.',
  }));

  return {
    origin: 'GANN_SQ9_FILTER',
    originLabel: 'Origin 4 · Gann Square of 9 (Strict ≤ 0.002% H/L Filter)',
    title: 'Gann Filtered Stock Recommendations',
    subtitle: `Direct live feed from NIFTY 500 Gann Square of 9 scanner (${gannScan?.totalTracked ?? 500} tracked, strictly ≤ 0.002% H/L match, auto-removed on break)`,
    totalTracked: gannScan?.totalTracked ?? 500,
    maxAllowedErrorPct: gannScan?.maxAllowedErrorPct ?? 0.002,
    summary: gannScan?.summary || {
      sellTriggeredCount: 0,
      buyTriggeredCount: 0,
      totalSuggestedCount: items.length,
      removedCount: removedStocks.length,
    },
    count: items.length,
    items,
    removedStocks,
  };
}

/**
 * Orchestrates live multi-origin market analysis for the `My View` page:
 * 1) Top 4 Equity Tips (NIFTY Bias + Top Live Technical Indicators)
 * 2) Index Options Suggestions (Market Bias + OI & Levels)
 * 3) 2 Live Futures Contract Entries (Live Futures OI Flow + Basis + Technicals)
 * 4) Gann Filtered Stock Recommendations (Direct Gann Sq 9 <= 0.002% H/L scanner)
 */
export async function buildMyViewRecommendations({
  accessToken = '',
  force = false,
  indicatorInterval = 15,
  fetchImpl = fetch,
  sheetOptions = {},
  isMarketOpenFn = isNseMarketOpen,
} = {}) {
  const myViewFile = resolveSnapshotPath(sheetOptions, 'myViewFile', 'my-view-recommendations.json') || DEFAULT_MY_VIEW_FILE;
  const reportFile =
    resolveSnapshotPath(sheetOptions, 'tipsReportFile', 'tips-eod-report.json') ||
    DEFAULT_TIPS_REPORT_FILE;
  const gannFile = resolveSnapshotPath(sheetOptions, 'gannFile', 'gann-nifty500.json') || DEFAULT_GANN_FILE;
  const gannStateFile =
    sheetOptions?.gannStateFile ||
    (sheetOptions?.gannFile
      ? sheetOptions.gannFile.replace(/[^\\/]+$/, 'gann-session-state.json')
      : resolveSnapshotPath(sheetOptions, 'gannStateFile', 'gann-session-state.json')) ||
    DEFAULT_GANN_STATE_FILE;
  const oiFile = resolveSnapshotPath(sheetOptions, 'oiFile', 'oi-predictions.json') || DEFAULT_OI_FILE;

  const isDefaultRuntime = fetchImpl === fetch && !sheetOptions?.myViewFile && !sheetOptions?.dataFile;
  const cacheKey = `${accessToken ? 'auth' : 'anon'}:${indicatorInterval}`;
  const marketOpen = Boolean(isMarketOpenFn());

  if (
    isDefaultRuntime &&
    !force &&
    lastMyViewCache.payload &&
    lastMyViewCache.key === cacheKey &&
    (!marketOpen || Date.now() - lastMyViewCache.timestamp < MY_VIEW_CACHE_TTL_MS)
  ) {
    return {
      ...lastMyViewCache.payload,
      ...(marketOpen ? {} : { marketClosed: true, cachedSnapshot: true }),
    };
  }

  if (!force && !marketOpen) {
    try {
      const saved = JSON.parse(await fs.readFile(myViewFile, 'utf8'));
      if (saved?.sections) {
        return { ...saved, marketClosed: true, cachedSnapshot: true };
      }
    } catch {
      // No saved snapshot yet — proceed once to populate initial snapshot
    }
  }

  const [biasSettled, oiSettled, gannSettled, vixSettled, masterSettled, prevTrackerSettled] =
    await Promise.allSettled([
      getBuySellBias({
        refresh: true,
        force,
        indicatorInterval,
        accessToken,
        fetchImpl,
        ...sheetOptions,
      }),
      getIndicesOiPredictions({
        accessToken,
        force,
        oiFile,
        fetchImpl,
      }),
      scanNifty500GannEntries({
        accessToken,
        force,
        gannFile,
        gannStateFile,
        fetchImpl,
        ...(sheetOptions.gannSymbols ? { symbols: sheetOptions.gannSymbols } : {}),
        ...(sheetOptions.dataFile ? { dataFile: sheetOptions.dataFile } : {}),
      }),
      fetchIndiaVix(fetchImpl),
      isDefaultRuntime
        ? loadInstrumentMaster({ fetchImpl }).catch(() => null)
        : Promise.resolve(sheetOptions?.masterIndex || null),
      readTrackerStore(reportFile).catch(() => ({ days: {} })),
    ]);

  const biasData = biasSettled.status === 'fulfilled' ? biasSettled.value : null;
  const oiData = oiSettled.status === 'fulfilled' ? oiSettled.value : { indices: [] };
  const gannData = gannSettled.status === 'fulfilled' ? gannSettled.value : null;
  const indiaVix = vixSettled.status === 'fulfilled' ? vixSettled.value : null;
  const masterContracts =
    masterSettled.status === 'fulfilled' && Array.isArray(masterSettled.value?.contracts)
      ? masterSettled.value.contracts
      : [];

  const todayKeyIst = getIstDateKey();
  const prevDayItems =
    prevTrackerSettled.status === 'fulfilled'
      ? prevTrackerSettled.value?.days?.[todayKeyIst]?.items || []
      : [];
  const realizedClosedPnlInr = prevDayItems
    .filter((x) => x.origin !== 'GANN_SQ9_FILTER' && x.completed)
    .reduce((acc, x) => acc + Number(x.netPnlInr ?? Number(x.pnlPts || 0) * (x.lotSize || 1)), 0);

  const [equityTipsRaw, futuresResult] = await Promise.all([
    buildTopEquityTips({ biasData, indiaVix, indicatorInterval, accessToken, fetchImpl }),
    buildFuturesEntries({ biasData, oiData, masterContracts, indicatorInterval, accessToken, fetchImpl }),
  ]);

  const futuresEntriesRaw = futuresResult.section;
  const sharedCharts = new Map(futuresResult.chartsByUnderlying || []);
  const [indexOptionsRaw, gannRecommendations] = await Promise.all([
    buildIndexOptionsSuggestions({
      biasData,
      oiData,
      indiaVix,
      chartsBySymbol: sharedCharts,
      indicatorInterval,
      accessToken,
      fetchImpl,
    }),
    buildGannRecommendationsSection(gannData, {
      indicatorInterval,
      accessToken,
      fetchImpl,
    }),
  ]);

  // Evaluate portfolio & data-freshness risk guards for Origins 1–3 (never touching Origin 4!)
  const staleFeedDetected =
    Boolean(biasData?.staleFallback) ||
    Number(equityTipsRaw?.staleCount || 0) >= 3 ||
    Number(futuresEntriesRaw?.staleCount || 0) >= 2;
  const riskGuardStatus = evaluatePortfolioRiskGuards({
    todayClosedPnlInr: realizedClosedPnlInr,
    dateKeyIst: todayKeyIst,
    staleFeedDetected,
    staleReason: staleFeedDetected
      ? 'Upstream chart candles fell back to cached stale bars — new Origins 1–3 entries paused.'
      : '',
  });

  // Apply frozen hysteresis so active Origins 1–3 setups do not flip/vanish on 15s auto-refresh!
  const applyFreezeAndHysteresis = (section, originKey, maxSlots, isOrigin2 = false) => {
    const getItemKeySym = (x) =>
      isOrigin2
        ? x.contractName || x.symbol
        : originKey === 'LIVE_FUTURES_ANALYSIS'
          ? x.contractSymbol || x.symbol
          : x.symbol;

    const existingActive = prevDayItems.filter((t) => t.origin === originKey && !t.completed);
    const normalizedCandidates = (section?.items || []).map((x) => ({
      ...x,
      _normSym: getItemKeySym(x),
      symbol: getItemKeySym(x),
    }));
    const { freshToPublish } = riskGuardStatus.paused
      ? { freshToPublish: [] }
      : selectWithHysteresis({
          existingDayTips: prevDayItems,
          newCandidates: normalizedCandidates,
          origin: originKey,
          maxActivePerOrigin: maxSlots,
          hysteresisMargin: 8,
          pendingCooldownMs: 15 * 60_000,
        });
    const freshKeySet = new Set(freshToPublish.map((f) => `${f.symbol}:${f.direction}`));

    const out = [];
    const seenSymDir = new Set();

    // Retain all frozen active items first so UI never flickers across 15s polls
    for (const active of existingActive) {
      const k = `${active.symbol}:${active.direction}`;
      if (seenSymDir.has(k)) continue;
      seenSymDir.add(k);
      const liveCandidate = (section?.items || []).find(
        (x) => `${getItemKeySym(x)}:${x.direction}` === k
      );
      out.push({
        ...(active.uiMeta || {}),
        ...(liveCandidate || {}),
        symbol: isOrigin2 ? liveCandidate?.symbol || active.underlying || active.symbol : active.symbol,
        ...(isOrigin2 ? { contractName: active.symbol } : {}),
        ...(originKey === 'LIVE_FUTURES_ANALYSIS' ? { contractSymbol: active.symbol } : {}),
        underlying: active.underlying || active.symbol,
        origin: active.origin,
        originLabel: active.originLabel,
        direction: active.direction,
        ltp: liveCandidate?.ltp ?? active.currentLtp ?? active.entryPrice,
        entryZone: active.entryZone || liveCandidate?.entryZone,
        entryLow: active.entryZoneLow ?? liveCandidate?.entryLow,
        entryHigh: active.entryZoneHigh ?? liveCandidate?.entryHigh,
        doNotChaseBeyond: active.doNotChaseBeyond ?? liveCandidate?.doNotChaseBeyond,
        stopLoss: active.stopLoss ?? liveCandidate?.stopLoss,
        target1: active.target1 ?? liveCandidate?.target1,
        target2: active.target2 ?? liveCandidate?.target2,
        thesisInvalidationLevel: active.thesisInvalidationLevel ?? liveCandidate?.thesisInvalidationLevel,
        validUntil: active.validUntil || null,
        validUntilIst: active.validUntilIst || null,
        frozen: true,
        lifecycleState: active.lifecycleState || 'ENTERED',
        statusHistory: active.statusHistory || [],
        scoreSnapshot: active.scoreSnapshot || liveCandidate?.scoreSnapshot,
        reason: liveCandidate?.reason || active.reason,
        smc: liveCandidate?.smc || active.smc || null,
      });
    }

    for (const item of section?.items || []) {
      const k = `${getItemKeySym(item)}:${item.direction}`;
      if (seenSymDir.has(k) || !freshKeySet.has(k)) continue;
      seenSymDir.add(k);
      out.push(item);
      if (out.length >= maxSlots) break;
    }

    return {
      ...section,
      items: out.slice(0, maxSlots).map((x, idx) => (originKey === 'NIFTY_BIAS_INDICATORS' ? { ...x, rank: idx + 1 } : x)),
      count: Math.min(maxSlots, out.length),
      riskPaused: riskGuardStatus.paused,
    };
  };

  // Preserve Origins 1–3 items while annotating any cross-origin underlying overlap cleanly
  const equityTips = applyFreezeAndHysteresis(equityTipsRaw, 'NIFTY_BIAS_INDICATORS', 4, false);
  const indexOptions = applyFreezeAndHysteresis(indexOptionsRaw, 'MARKET_BIAS_OI_LEVELS', 3, true);
  const futuresEntries = applyFreezeAndHysteresis(futuresEntriesRaw, 'LIVE_FUTURES_ANALYSIS', 2, false);

  const annotateOverlaps = () => {
    const originsMap = new Map();
    const register = (u, tag) => {
      const clean = String(u || '').toUpperCase();
      if (!clean) return;
      if (!originsMap.has(clean)) originsMap.set(clean, new Set());
      originsMap.get(clean).add(tag);
    };
    equityTips.items.forEach((x) => register(x.symbol, 'Origin 1 Equity'));
    indexOptions.items.forEach((x) => register(x.underlying || x.symbol, 'Origin 2 Option'));
    futuresEntries.items.forEach((x) => register(x.underlying || x.contractSymbol, 'Origin 3 Future'));

    const applyWarn = (item, ownTag, keyField) => {
      const u = String(item[keyField] || item.symbol || '').toUpperCase();
      const set = originsMap.get(u);
      if (set && set.size > 1) {
        const others = [...set].filter((t) => t !== ownTag);
        item.correlationOverlap = others;
        item.overlapWarning = `Correlated exposure: ${u} also active in ${others.join(' & ')}`;
      }
    };
    equityTips.items.forEach((x) => applyWarn(x, 'Origin 1 Equity', 'symbol'));
    indexOptions.items.forEach((x) => applyWarn(x, 'Origin 2 Option', 'underlying'));
    futuresEntries.items.forEach((x) => applyWarn(x, 'Origin 3 Future', 'underlying'));
  };
  annotateOverlaps();

  const sections = {
    equityTips,
    indexOptions,
    futuresEntries,
    gannRecommendations,
  };

  const trackedDay = await recordAndFollowDailyTips({
    sections,
    biasData,
    oiData,
    gannData,
    futuresByContract: futuresResult.futuresByContract,
    accessToken,
    fetchImpl,
    reportFile,
  });

  const indVote = biasData?.weights?.indicators;
  const clockNow = getIstClock();
  const minsNow = clockNow.hour * 60 + clockNow.minute;
  const isOpeningStabilizing = Boolean(
    clockNow.isWeekday && minsNow >= 9 * 60 + 15 && minsNow < 9 * 60 + 30
  );
  const biasLeadPct = Number(biasData?.niftyBias?.leadPct ?? 0);
  const biasRegime = biasLeadPct >= 10 ? 'STRONG_DIRECTIONAL' : 'NARROW_RANGE_CHOP';

  const payload = {
    generatedAt: new Date().toISOString(),
    indicatorInterval: Number(indicatorInterval) || 15,
    niftyBias: biasData?.niftyBias || { buyPct: 0, sellPct: 0, dominant: 'NEUTRAL', leadPct: 0 },
    marketBiasDirection: normalizeMarketBias(biasData?.niftyBias?.dominant),
    biasRegime,
    riskGuardStatus,
    staleFeedDetected,
    sessionStabilization: isOpeningStabilizing ? 'PRE_0930_OBSERVATION' : 'CONFIRMED_SESSION',
    niftyPrice: indVote?.livePrice ?? null,
    niftyIndicatorVote: indVote
      ? {
          timeframe: indVote.timeframe || `${Number(indicatorInterval) || 15}m`,
          buyCount: indVote.buyCount ?? 0,
          sellCount: indVote.sellCount ?? 0,
          neutralCount: indVote.neutralCount ?? 0,
        }
      : null,
    indiaVix,
    sections,
    reportSummary: trackedDay?.summary || null,
    complianceDisclaimer:
      'Self-service educational quantitative research only — not investment advice or a guaranteed return.',
  };

  if (isDefaultRuntime) {
    lastMyViewCache = {
      key: cacheKey,
      timestamp: Date.now(),
      payload,
    };
  }

  try {
    await fs.mkdir(path.dirname(myViewFile), { recursive: true });
    await fs.writeFile(myViewFile, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // Non-fatal persistence failure
  }

  return payload;
}
