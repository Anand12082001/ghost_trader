import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { evaluateStockExcelRow } from './excelBiasCalculator.js';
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
import {
  DEFAULT_TIPS_REPORT_FILE,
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
  };
}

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
    };
  }

  // Shortlist top 10 bias-aligned equity candidates so deep indicator scans stay fast & focused
  const scoredPool = evaluated.map((row) => {
    let preScore = 0;
    if (dominantBias === 'BEARISH') {
      if (row.isSellTarget) preScore += 60;
      else if (row.isSellStoploss) preScore += 28;
      else if (row.isGapDown) preScore += 22;
      else if (row.isBuyTarget) preScore -= 15;
      preScore += row.pctChange < 0 ? Math.min(22, Math.abs(row.pctChange) * 6) : -Math.min(10, row.pctChange * 3);
    } else if (dominantBias === 'BULLISH') {
      if (row.isBuyTarget) preScore += 60;
      else if (row.isBuyStoploss) preScore += 28;
      else if (row.isGapUp) preScore += 22;
      else if (row.isSellTarget) preScore -= 15;
      preScore += row.pctChange > 0 ? Math.min(22, row.pctChange * 6) : -Math.min(10, Math.abs(row.pctChange) * 3);
    } else {
      if (row.isBuyTarget || row.isSellTarget) preScore += 45;
      else if (row.isBuyStoploss || row.isSellStoploss) preScore += 20;
      preScore += Math.min(22, Math.abs(row.pctChange) * 5);
    }
    return { row, preScore };
  });

  scoredPool.sort((a, b) => b.preScore - a.preScore);
  const shortlisted = scoredPool.slice(0, Math.min(10, scoredPool.length)).map((x) => x.row);

  const analyzedSettled = await Promise.allSettled(
    shortlisted.map(async (row) => {
      const charts = await fetchSymbolCharts({
        symbol: row.symbol,
        exchange: 'NSE',
        intervalMinutes: indicatorInterval,
        accessToken,
        fetchImpl,
      }).catch(() => ({ intradayCandles: [], dailyCandles: [], quote: null }));

      const spotPrice = row.ltp;
      const indicators = computeInstrumentIndicators({
        intradayCandles: charts.intradayCandles,
        dailyCandles: charts.dailyCandles,
      });
      const pivots = calculateAllPivots(charts.dailyCandles, charts.intradayCandles);
      const dailyStructure = analyzeSwingStructure(charts.dailyCandles, spotPrice, 2);
      const intradayStructure = analyzeSwingStructure(charts.intradayCandles, spotPrice, 2);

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

      // Evaluate directional technical alignment & quality guards (Lead strength, RelVol surge, VWAP extension)
      let bullScore = 0;
      let bearScore = 0;
      const bullSignals = [];
      const bearSignals = [];
      const biasBoost = strongDirectionalBias ? 22 : 10;

      if (dominantBias === 'BULLISH') {
        bullScore += biasBoost;
        bullSignals.push(
          `aligned with ${dominantBias} NIFTY Bias (${buyPct}% Buy · ${strongDirectionalBias ? 'strong lead' : `narrow ${leadPct}% lead`})`
        );
      } else if (dominantBias === 'BEARISH') {
        bearScore += biasBoost;
        bearSignals.push(
          `aligned with ${dominantBias} NIFTY Bias (${sellPct}% Sell · ${strongDirectionalBias ? 'strong lead' : `narrow ${leadPct}% lead`})`
        );
      }

      if (row.isBuyTarget) {
        bullScore += 18;
        bullSignals.push(`Excel BUY TARGET triggered (High +${fmtInr(row.buyMove)} > 0.5%)`);
      } else if (row.isBuyStoploss) {
        bullScore += 7;
        bullSignals.push(`Excel BUY Setup active`);
      } else if (row.isGapUp) {
        bullScore += 9;
        bullSignals.push(`Unfilled Gap-Up strength`);
      }

      if (row.isSellTarget) {
        bearScore += 18;
        bearSignals.push(`Excel SELL TARGET triggered (Low -${fmtInr(row.sellMove)} > 0.5%)`);
      } else if (row.isSellStoploss) {
        bearScore += 7;
        bearSignals.push(`Excel SELL Setup active`);
      } else if (row.isGapDown) {
        bearScore += 9;
        bearSignals.push(`Gap-Down supply pressure`);
      }

      if (indicators.vwap != null) {
        if (spotPrice >= indicators.vwap) {
          bullScore += 11;
          bullSignals.push(`trading above VWAP ₹${fmtInr(indicators.vwap)}`);
        } else {
          bearScore += 11;
          bearSignals.push(`trading below VWAP ₹${fmtInr(indicators.vwap)}`);
        }
      }

      if (indicators.supertrendTrend != null) {
        if (indicators.supertrendTrend === 1) {
          bullScore += 12;
          bullSignals.push(`Supertrend(10,3) BUY @ ₹${fmtInr(indicators.supertrend)}`);
        } else {
          bearScore += 12;
          bearSignals.push(`Supertrend(10,3) SELL @ ₹${fmtInr(indicators.supertrend)}`);
        }
      }

      if (indicators.ema30 != null) {
        if (spotPrice >= indicators.ema30) {
          bullScore += 8;
          bullSignals.push(`holding above 15m EMA30 ₹${fmtInr(indicators.ema30)}`);
        } else {
          bearScore += 8;
          bearSignals.push(`rejected below 15m EMA30 ₹${fmtInr(indicators.ema30)}`);
        }
      }

      if (indicators.rsi14 != null) {
        if (indicators.rsi14 >= 54) {
          bullScore += indicators.rsi14 <= 74 ? 9 : 4;
          bullSignals.push(`15m RSI(14) bullish at ${indicators.rsi14}`);
        } else if (indicators.rsi14 <= 46) {
          bearScore += indicators.rsi14 >= 26 ? 9 : 4;
          bearSignals.push(`15m RSI(14) bearish at ${indicators.rsi14}`);
        }
      }

      if (indicators.macd != null && indicators.macdSignal != null) {
        if (indicators.macd >= indicators.macdSignal) {
          bullScore += 6;
          bullSignals.push(`MACD above Signal (${indicators.macd} > ${indicators.macdSignal})`);
        } else {
          bearScore += 6;
          bearSignals.push(`MACD below Signal (${indicators.macd} < ${indicators.macdSignal})`);
        }
      }

      if (intradayStructure?.trend?.includes('UPTREND') || intradayStructure?.bos?.startsWith('BULLISH')) {
        bullScore += 10;
        bullSignals.push(`15m structure ${intradayStructure.trend} (${intradayStructure.bos})`);
      } else if (
        intradayStructure?.trend?.includes('DOWNTREND') ||
        intradayStructure?.bos?.startsWith('BEARISH')
      ) {
        bearScore += 10;
        bearSignals.push(`15m structure ${intradayStructure.trend} (${intradayStructure.bos})`);
      }

      if (pivots?.cpr) {
        if (spotPrice > pivots.cpr.tc) {
          bullScore += 6;
          bullSignals.push(`above CPR Top ₹${fmtInr(pivots.cpr.tc)}`);
        } else if (spotPrice < pivots.cpr.bc) {
          bearScore += 6;
          bearSignals.push(`below CPR Bottom ₹${fmtInr(pivots.cpr.bc)}`);
        }
      }

      // Compute Relative Volume surge & Anti-Chasing VWAP Extension Guard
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
        Math.abs(row.pctChange) >= 2.2 || (vwapDistAtr != null && vwapDistAtr > 1.5);

      let direction;
      if (dominantBias === 'BEARISH' && strongDirectionalBias) {
        direction = bearScore >= bullScore - 10 ? 'SELL' : 'BUY';
      } else if (dominantBias === 'BULLISH' && strongDirectionalBias) {
        direction = bullScore >= bearScore - 10 ? 'BUY' : 'SELL';
      } else if (dominantBias === 'BEARISH') {
        direction = bearScore >= bullScore ? 'SELL' : 'BUY';
      } else if (dominantBias === 'BULLISH') {
        direction = bullScore >= bearScore ? 'BUY' : 'SELL';
      } else {
        direction = bullScore >= bearScore ? 'BUY' : 'SELL';
      }

      let rawScore = direction === 'SELL' ? bearScore : bullScore;
      const matchedReasons = [...(direction === 'SELL' ? bearSignals : bullSignals)];

      if (highVolumeSurge) {
        rawScore += 14;
        matchedReasons.push(`strong ${relativeVolume}x Relative Volume surge`);
      } else if (relativeVolume != null && relativeVolume >= 1.2) {
        rawScore += 6;
        matchedReasons.push(`healthy ${relativeVolume}x Relative Volume`);
      } else if (lowVolumeCaution) {
        rawScore = Math.max(10, rawScore - 14);
      }

      if (isOverExtended) {
        rawScore = Math.max(10, rawScore - 12);
      }

      const smc = analyzeSmartMoneyConcepts({
        intradayCandles: charts.intradayCandles,
        dailyCandles: charts.dailyCandles,
        livePrice: spotPrice,
        tradeDirection: direction,
      });
      if (smc.available && smc.confluenceWithTrade === 'ALIGNED') {
        rawScore += 8;
        matchedReasons.push(`SMC ${smc.signal} (${smc.structureEvent} · ${smc.zone})`);
      } else if (smc.available && smc.confluenceWithTrade === 'CONFLICT') {
        rawScore = Math.max(10, rawScore - 6);
      }

      const entryTimingStatus = isOverExtended
        ? 'WAIT_VWAP_PULLBACK'
        : lowVolumeCaution
          ? 'LOW_VOLUME_CAUTION'
          : 'IMMEDIATE_ENTRY';

      const conviction = Math.min(98, Math.max(48, Math.round(40 + rawScore * 0.6)));

      const plan = buildDirectionalPlan({
        direction,
        price: spotPrice,
        atr: indicators.atr14,
        supports: basePlan.supports,
        resistances: basePlan.resistances,
        pivots,
      });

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
          )} before chasing.`
        : lowVolumeCaution
          ? ` Caution: thin ${relativeVolume}x relative volume.`
          : '';

      const smcNote = smc?.available ? ` SMC: ${smc.summary}.` : '';
      const reason =
        `${biasSentence} ${row.symbol} qualifies for a ${direction} entry because ${
          indNotes || `${row.signal} setup at ₹${fmtInr(spotPrice)} (${fmtSigned(row.pctChange)}%)`
        }. Entry zone ₹${fmtInr(plan.entryLow)}–₹${fmtInr(plan.entryHigh)} anchors near ${plan.anchorLevel}, with strict SL ₹${fmtInr(
          plan.stopLoss
        )} targeting ₹${fmtInr(plan.target1)} & ₹${fmtInr(plan.target2)} (${plan.riskReward} R:R).${guardNote}${smcNote}`;

      return {
        symbol: row.symbol,
        indexGroup: 'NIFTY 50',
        origin: 'NIFTY_BIAS_INDICATORS',
        originLabel: 'NIFTY Bias + Top Live Technical Indicators',
        direction,
        action: dirAction,
        conviction,
        rawScore,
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

  const items = analyzedSettled
    .filter((r) => r.status === 'fulfilled')
    .map((r) => r.value)
    .sort((a, b) => b.rawScore - a.rawScore || Math.abs(b.pctChange) - Math.abs(a.pctChange))
    .slice(0, 4)
    .map((item, idx) => ({
      rank: idx + 1,
      ...item,
    }));

  return {
    origin: 'NIFTY_BIAS_INDICATORS',
    originLabel: 'Origin 1 · NIFTY Bias + Live Top Technical Indicators',
    title: 'Top 4 Equity Stock Tips',
    subtitle: `Top 4 NIFTY 50 stocks ranked by Weighted NIFTY Bias (${dominantBias} · ${
      strongDirectionalBias ? 'Strong Lead' : 'Chop Caution'
    }), RelVol Surge, VWAP Extension & ${indicatorInterval}m Technicals`,
    marketBiasUsed: dominantBias,
    biasRegime: strongDirectionalBias ? 'STRONG_DIRECTIONAL' : 'NARROW_RANGE_CHOP',
    leadPct,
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
    const getLegLtp = (row) => Number(isCall ? row.ceLtp : row.peLtp);
    const getLegOi = (row) => Number((isCall ? row.ceOi : row.peOi) ?? 0);

    const eligibleUnderCap = strikes
      .filter((s) => {
        const p = getLegLtp(s);
        return Number.isFinite(p) && p > 0.2 && p < maxPremiumCap;
      })
      .sort((a, b) => {
        const aLtp = getLegLtp(a);
        const bLtp = getLegLtp(b);
        const aViable = aLtp >= 5 && getLegOi(a) > 0;
        const bViable = bLtp >= 5 && getLegOi(b) > 0;
        if (aViable !== bViable) return aViable ? -1 : 1;

        const aNonPenny = aLtp >= 5;
        const bNonPenny = bLtp >= 5;
        if (aNonPenny !== bNonPenny) return aNonPenny ? -1 : 1;

        const distDiff = Math.abs(a.strike - atmStrike) - Math.abs(b.strike - atmStrike);
        if (distDiff !== 0) return distDiff;
        return bLtp - aLtp;
      });

    const chosen = eligibleUnderCap[0] || null;
    if (!chosen) continue;

    const ltp = round2(isCall ? chosen.ceLtp : chosen.peLtp);
    const strikeOi = Number(isCall ? chosen.ceOi : chosen.peOi);
    const strikeOiChange = Number(isCall ? chosen.ceOiChange : chosen.peOiChange);
    const oppStrikeOi = Number(isCall ? chosen.peOi : chosen.ceOi);

    const safeLtp = Math.max(0.5, ltp);
    const entryLow = round2(Math.max(0.5, safeLtp * 0.96));
    const entryHigh = round2(
      safeLtp >= maxPremiumCap - 0.05
        ? safeLtp
        : Math.min(maxPremiumCap - 0.05, safeLtp * 1.03)
    );
    const risk = round2(Math.max(safeLtp * 0.22, Math.min(safeLtp * 0.35, safeLtp * 0.28)));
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

    const idxCharts = chartsBySymbol.get(idx.symbol) || { intradayCandles: [], dailyCandles: [] };
    const smc = analyzeSmartMoneyConcepts({
      intradayCandles: idxCharts.intradayCandles,
      dailyCandles: idxCharts.dailyCandles,
      livePrice: spot,
      tradeDirection: isCall ? 'BUY' : 'SELL',
    });

    const reason =
      `Market Bias is ${dominantBias} (Sell ${sellPct}% vs Buy ${buyPct}%) while ${idx.symbol} live OI reports ${idx.oiSentiment} sentiment (PCR ${idx.pcr}, Max Pain ${fmtInr(
        idx.levels?.maxPain
      )}, Expected OI Target ${fmtInr(idx.predictedLevel)}, ${fmtSigned(idx.predictedPointsMove, 0)} pts). ` +
      `Major Call Resistance wall sits at ${fmtInr(idx.levels?.resistance)} against Put Support wall at ${fmtInr(
        idx.levels?.support
      )}. ` +
      `Selected ${chosen.strike} ${optionType} (${idx.expiry}) @ ₹${fmtInr(ltp)} (< ₹${maxPremiumCap} cap · Lot ${idx.lotSize}, Opp OI ${oppStrikeOi.toLocaleString(
        'en-IN'
      )}): ${oiWritingNote}${indiaVix?.value ? `; India VIX @ ${indiaVix.value} (${indiaVix.regime})` : ''}.${
        smc?.available ? ` SMC: ${smc.summary}.` : ''
      }`;

    const callWall = Number(idx.levels?.resistance ?? 0);
    const putWall = Number(idx.levels?.support ?? 0);
    const minWallBuffer = idx.symbol === 'NIFTY' ? 40 : 100;
    const distToWall = isCall
      ? callWall > spot
        ? round2(callWall - spot)
        : null
      : putWall > 0 && putWall < spot
        ? round2(spot - putWall)
        : null;
    const oiWallWarning =
      distToWall != null && distToWall < minWallBuffer
        ? `Spot is only ${distToWall} pts away from ${isCall ? 'Call Resistance' : 'Put Support'} wall (${
            isCall ? callWall : putWall
          })`
        : null;

    items.push({
      symbol: idx.symbol,
      label: idx.label,
      origin: 'MARKET_BIAS_OI_LEVELS',
      originLabel: 'Market Bias + Live OI & Levels',
      contractName: `${idx.symbol} ${chosen.strike} ${optionType}`,
      strike: chosen.strike,
      optionType,
      direction: 'BUY OPTION',
      alignment,
      oiWallWarning,
      expiry: idx.expiry,
      maxPremiumCap,
      lotSize: idx.lotSize,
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
  indicatorInterval = 15,
  accessToken = '',
  fetchImpl = fetch,
}) {
  const searched = await searchGrowwNearFuture(underlying, fetchImpl).catch(() => null);
  const contractSymbol = searched?.contractSymbol || '';
  const title = searched?.title || fallbackTitle || `${underlying} Near Month Future`;
  const expiry = searched?.expiry || oiInfo?.expiry || 'Near Month';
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

  let resolvedLotSize = Number(oiInfo?.lotSize || defaultLotSize || 0) || null;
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
        if (lot > 0) resolvedLotSize = lot;
      }
    } catch {
      resolvedLotSize = null;
    }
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

  return {
    underlying,
    instrumentType,
    contractSymbol: contractSymbol || `${underlying}_NEAR_FUT`,
    title,
    expiry,
    lotSize: resolvedLotSize || 1,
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
      defaultLotSize: 65,
      requireLiveContract: false,
    },
    {
      underlying: 'BANKNIFTY',
      instrumentType: 'INDEX_FUTURE',
      fallbackTitle: 'BANKNIFTY Near Month Future',
      defaultLotSize: 30,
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
        indicatorInterval,
        accessToken,
        fetchImpl,
      })
    )
  );

  const candidates = settled
    .filter((r) => r.status === 'fulfilled' && r.value?.ltp > 0)
    .map((r) => {
      const f = r.value;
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

      const plan = buildDirectionalPlan({
        direction: tradeDir,
        price: f.ltp,
        atr: f.indicators.atr14 || Math.max(f.ltp * 0.006, 5),
        supports: f.supports,
        resistances: f.resistances,
      });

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

      const assetClassLabel = f.instrumentType === 'STOCK_FUTURE' ? 'F&O Stock Future' : 'Index Future';
      const reason =
        `[${assetClassLabel}] ${f.contractSymbol} (${f.expiry}, Lot ${f.lotSize}) trades at ₹${fmtInr(
          f.ltp
        )} vs Spot ₹${fmtInr(f.spotPrice)} (Basis ${fmtSigned(f.basisPts)} pts). ` +
        `${oiNote}; ${orderFlowNote}. ` +
        `Live technicals (${techBits || `Pivot ₹${fmtInr(f.pivot)}`}) align with ${dominantBias} NIFTY Bias for a ${direction} setup from ₹${fmtInr(
          plan.entryLow
        )}–₹${fmtInr(plan.entryHigh)}, SL ₹${fmtInr(plan.stopLoss)}, targeting ₹${fmtInr(plan.target1)} & ₹${fmtInr(
          plan.target2
        )} (${plan.riskReward} R:R).${smc?.available ? ` SMC: ${smc.summary}.` : ''}`;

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
          lotSize: f.lotSize,
          direction,
          action: direction === 'SELL FUTURES' ? 'SHORT FUTURES ON BOUNCE' : 'LONG FUTURES ON PULLBACK',
          ltp: f.ltp,
          spotPrice: f.spotPrice,
          basisPts: f.basisPts,
          basisPct: f.basisPct,
          dayChange: f.dayChange,
          dayChangePct: f.dayChangePct,
          openInterest: f.openInterest,
          oiChangePct: f.oiChangePct,
          oiBuildup: f.oiBuildup,
          totalBuyQty: f.totalBuyQty,
          totalSellQty: f.totalSellQty,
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
    });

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
        'Evaluated across Index Futures (NIFTY, BANKNIFTY) & liquid F&O Stock Futures using OI buildup, order-book flow, basis & 15m technicals',
      marketBiasUsed: dominantBias,
      evaluatedCount: candidates.length,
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

  const [biasSettled, oiSettled, gannSettled, vixSettled] = await Promise.allSettled([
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
  ]);

  const biasData = biasSettled.status === 'fulfilled' ? biasSettled.value : null;
  const oiData = oiSettled.status === 'fulfilled' ? oiSettled.value : { indices: [] };
  const gannData = gannSettled.status === 'fulfilled' ? gannSettled.value : null;
  const indiaVix = vixSettled.status === 'fulfilled' ? vixSettled.value : null;

  const [equityTips, futuresResult] = await Promise.all([
    buildTopEquityTips({ biasData, indicatorInterval, accessToken, fetchImpl }),
    buildFuturesEntries({ biasData, oiData, indicatorInterval, accessToken, fetchImpl }),
  ]);

  const futuresEntries = futuresResult.section;
  const sharedCharts = new Map(futuresResult.chartsByUnderlying || []);
  const [indexOptions, gannRecommendations] = await Promise.all([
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
