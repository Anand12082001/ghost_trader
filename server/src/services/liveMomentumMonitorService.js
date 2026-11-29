import { NIFTY_100_SYMBOLS } from '../config/nifty100Universe.js';
import { fetchLtp, fetchOhlc, parseOhlcValue } from './growwClient.js';
import { getIstClock } from './historyService.js';
import { fetchPublicTick } from './publicMarketFeed.js';
import { sessionStore } from './sessionStore.js';

const GROWW_CASH_LIVE_BASE =
  'https://groww.in/v1/api/stocks_data/v1/tr_live_prices/exchange/NSE/segment/CASH';

export const INDEX_SUDDEN_THRESHOLDS = {
  NIFTY: {
    ptsThreshold: 22,
    pctThreshold: 0.09,
    windowMs: 3 * 60 * 1000,
    criticalMultiplier: 1.8,
  },
  BANKNIFTY: {
    ptsThreshold: 60,
    pctThreshold: 0.11,
    windowMs: 3 * 60 * 1000,
    criticalMultiplier: 1.8,
  },
};

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function roundPrice(v) {
  const n = toNum(v, 0);
  if (!n) return 0;
  return Number(n.toFixed(2));
}

export function formatIstTimestamp(date = new Date()) {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(date);
}

export function getMarketSessionInfo(date = new Date()) {
  const clk = getIstClock(date);
  const mins = clk.hour * 60 + clk.minute;
  const isLive = clk.isWeekday && mins >= 9 * 60 && mins <= 15 * 60 + 35;
  return {
    ...clk,
    isLive,
    label: isLive ? 'LIVE MARKET' : 'AFTER HOURS',
    istTime: formatIstTimestamp(date),
  };
}

async function fetchGrowwCashLivePrice(symbol, fetchImpl = fetch) {
  const clean = String(symbol || '').trim().toUpperCase();
  if (!clean) return null;

  const url = `${GROWW_CASH_LIVE_BASE}/${encodeURIComponent(clean)}/latest`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);

  try {
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; GhostTrader/1.0)',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const ltp = toNum(data?.ltp, 0);
    if (ltp <= 0) return null;

    const prevClose = toNum(data?.close, ltp);
    const open = toNum(data?.open, ltp);
    const high = toNum(data?.high, Math.max(open, ltp));
    const low = toNum(data?.low, Math.min(open, ltp));
    const volume = toNum(data?.volume, 0);
    const dayChange =
      data?.dayChange !== undefined && data?.dayChange !== null
        ? toNum(data.dayChange, ltp - prevClose)
        : ltp - prevClose;
    const dayChangePct =
      data?.dayChangePerc !== undefined && data?.dayChangePerc !== null
        ? toNum(data.dayChangePerc, prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0)
        : prevClose > 0
          ? ((ltp - prevClose) / prevClose) * 100
          : 0;

    return {
      symbol: clean,
      ltp: roundPrice(ltp),
      open: roundPrice(open),
      high: roundPrice(Math.max(high, ltp)),
      low: roundPrice(low > 0 ? Math.min(low, ltp) : ltp),
      prevClose: roundPrice(prevClose),
      dayChange: roundPrice(dayChange),
      dayChangePct: Number(dayChangePct.toFixed(2)),
      volume,
      buyQty: toNum(data?.cumulativeBuyQty ?? data?.totalBuyQty, 0),
      sellQty: toNum(data?.cumulativeSellQty ?? data?.totalSellQty, 0),
      tsMs: Date.now(),
      source: 'groww-cash-live',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPublicEquityQuote(symbol, fetchImpl = fetch) {
  const growwSample = await fetchGrowwCashLivePrice(symbol, fetchImpl);
  if (growwSample) return growwSample;

  try {
    const tick = await fetchPublicTick({ tradingSymbol: symbol, exchange: 'NSE' }, fetchImpl);
    const q = tick?.quote;
    const ltp = toNum(q?.last_price, 0);
    if (ltp <= 0) return null;

    const ohlc = q?.ohlc_parsed || {};
    const prevClose = toNum(ohlc.close, ltp);
    const open = toNum(ohlc.open, ltp);
    const high = toNum(ohlc.high, ltp);
    const low = toNum(ohlc.low, ltp);

    return {
      symbol: String(symbol).toUpperCase(),
      ltp: roundPrice(ltp),
      open: roundPrice(open),
      high: roundPrice(Math.max(high, ltp)),
      low: roundPrice(low > 0 ? Math.min(low, ltp) : ltp),
      prevClose: roundPrice(prevClose),
      dayChange: roundPrice(toNum(q?.day_change, ltp - prevClose)),
      dayChangePct: Number(
        toNum(
          q?.day_change_perc,
          prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0
        ).toFixed(2)
      ),
      volume: toNum(q?.volume, 0),
      buyQty: 0,
      sellQty: 0,
      tsMs: Date.now(),
      source: 'yahoo-public-fallback',
    };
  } catch {
    return null;
  }
}

export async function fetchStockQuoteBatch(
  symbols = NIFTY_100_SYMBOLS,
  { accessToken = null, fetchImpl = fetch, concurrency = 20 } = {}
) {
  const list = Array.from(
    new Set(
      (symbols || [])
        .map((s) => String(s || '').trim().toUpperCase())
        .filter(Boolean)
    )
  );
  if (list.length === 0) return [];

  const growwMerged = new Map();

  // When authenticated via Groww API, batch LTP + OHLC in 25-symbol chunks first for low-latency prices.
  if (accessToken) {
    for (let i = 0; i < list.length; i += 25) {
      const chunk = list.slice(i, i + 25);
      const exchangeSymbols = chunk.map((sym) => `NSE_${sym}`);
      try {
        const [ltpRes, ohlcRes] = await Promise.all([
          fetchLtp(accessToken, { segment: 'CASH', exchangeSymbols }, fetchImpl),
          fetchOhlc(accessToken, { segment: 'CASH', exchangeSymbols }, fetchImpl),
        ]);
        const ltpMap = ltpRes?.payload || ltpRes || {};
        const ohlcMap = ohlcRes?.payload || ohlcRes || {};
        for (const sym of chunk) {
          const key = `NSE_${sym}`;
          const ltp = toNum(ltpMap?.[key] ?? ltpMap?.[sym], 0);
          const parsedOhlc = parseOhlcValue(ohlcMap?.[key] ?? ohlcMap?.[sym]);
          if (ltp > 0 && parsedOhlc) {
            const prevClose = toNum(parsedOhlc.close, ltp);
            const dayChange = ltp - prevClose;
            const dayChangePct = prevClose > 0 ? (dayChange / prevClose) * 100 : 0;
            growwMerged.set(sym, {
              symbol: sym,
              ltp: roundPrice(ltp),
              open: roundPrice(toNum(parsedOhlc.open, ltp)),
              high: roundPrice(Math.max(toNum(parsedOhlc.high, ltp), ltp)),
              low: roundPrice(toNum(parsedOhlc.low, ltp) > 0 ? Math.min(parsedOhlc.low, ltp) : ltp),
              prevClose: roundPrice(prevClose),
              dayChange: roundPrice(dayChange),
              dayChangePct: Number(dayChangePct.toFixed(2)),
              volume: 0,
              buyQty: 0,
              sellQty: 0,
              tsMs: Date.now(),
              source: 'groww-api-batch',
            });
          }
        }
      } catch {
        // Gracefully fall back to public cash endpoint below.
      }
    }
  }

  const out = [];
  for (let i = 0; i < list.length; i += concurrency) {
    const chunk = list.slice(i, i + concurrency);
    const settled = await Promise.allSettled(
      chunk.map(async (sym) => {
        const pub = await fetchPublicEquityQuote(sym, fetchImpl);
        const apiItem = growwMerged.get(sym);
        if (apiItem && pub) {
          return {
            ...pub,
            ltp: apiItem.ltp,
            open: apiItem.open || pub.open,
            high: Math.max(apiItem.high, pub.high, apiItem.ltp),
            low:
              apiItem.low > 0 && pub.low > 0
                ? Math.min(apiItem.low, pub.low, apiItem.ltp)
                : apiItem.low || pub.low,
            prevClose: apiItem.prevClose || pub.prevClose,
            dayChange: apiItem.dayChange,
            dayChangePct: apiItem.dayChangePct,
            source: 'groww-api+volume',
          };
        }
        return apiItem || pub || null;
      })
    );

    for (const item of settled) {
      if (item.status === 'fulfilled' && item.value) {
        out.push(item.value);
      }
    }
  }

  return out;
}

export function evaluateFastMovingStocks(
  samples = [],
  prevSampleMap = new Map(),
  { minTurnoverCr = 25, maxResults = 25 } = {}
) {
  const scored = [];

  for (const s of samples || []) {
    const ltp = toNum(s?.ltp, 0);
    if (ltp <= 0) continue;

    const symbol = String(s.symbol || '').toUpperCase();
    const prev = prevSampleMap?.get?.(symbol) || null;

    const open = toNum(s.open, ltp);
    const high = Math.max(toNum(s.high, ltp), ltp);
    const low = toNum(s.low, ltp) > 0 ? Math.min(toNum(s.low, ltp), ltp) : ltp;
    const prevClose = toNum(s.prevClose, open || ltp);
    const volume = Math.max(0, toNum(s.volume, 0));

    const dayChange = roundPrice(toNum(s.dayChange, ltp - prevClose));
    const dayChangePct = Number(
      toNum(s.dayChangePct, prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0).toFixed(2)
    );
    const absDayChangePct = Math.abs(dayChangePct);

    const tickDeltaPts = prev?.ltp ? roundPrice(ltp - prev.ltp) : 0;
    const tickDeltaPct =
      prev?.ltp > 0 ? Number((((ltp - prev.ltp) / prev.ltp) * 100).toFixed(2)) : 0;
    const absTickPct = Math.abs(tickDeltaPct);

    const turnoverCr = Number(((ltp * volume) / 1e7).toFixed(2));
    const rangeSpan = Math.max(0.01, high - low);
    const dayRangePct = Number(Math.max(0, Math.min(100, ((ltp - low) / rangeSpan) * 100)).toFixed(1));
    const intradayRangePct = Number(((rangeSpan / ltp) * 100).toFixed(2));

    const buyQty = toNum(s.buyQty, 0);
    const sellQty = toNum(s.sellQty, 0);
    const totalOrderQty = buyQty + sellQty;
    const orderImbalance =
      totalOrderQty > 0 ? Number(((buyQty - sellQty) / totalOrderQty).toFixed(2)) : 0;

    const isBullish =
      tickDeltaPct > 0.14
        ? dayChangePct >= -0.4
        : tickDeltaPct < -0.14 && dayChangePct <= 0.4
          ? false
          : dayChangePct >= 0;

    const direction = isBullish ? 'BUY MOMENTUM' : 'SELL MOMENTUM';

    // Liquidity + momentum composite score (0..100)
    const liquidityScore =
      turnoverCr > 0
        ? Math.min(24, Math.log10(Math.max(1, turnoverCr)) * 8.5)
        : 6; // modest baseline if feed omits volume
    const moveScore = Math.min(40, absDayChangePct * 14);
    const burstScore = Math.min(26, absTickPct * 70);
    const breakoutBonus =
      (isBullish && dayRangePct >= 78) || (!isBullish && dayRangePct <= 22) ? 10 : 0;

    const momentumScore = Number(
      Math.min(100, liquidityScore + moveScore + burstScore + breakoutBonus).toFixed(1)
    );

    const isHighLiquidity = turnoverCr >= minTurnoverCr || volume >= 1500000;
    const isNearExtreme =
      (isBullish && dayRangePct >= 74) || (!isBullish && dayRangePct <= 26);

    const isActivated = Boolean(
      isHighLiquidity &&
        (absTickPct >= 0.18 ||
          (absDayChangePct >= 1.35 && isNearExtreme) ||
          (absDayChangePct >= 2.1 && momentumScore >= 60))
    );

    // Tight intraday momentum execution bracket
    const step = Math.max(ltp * 0.0045, rangeSpan * 0.22);
    const entryLow = roundPrice(ltp * 0.9985);
    const entryHigh = roundPrice(ltp * 1.0015);
    let stopLoss;
    let target1;
    let target2;

    if (isBullish) {
      stopLoss = roundPrice(Math.max(low * 0.999, ltp - step * 0.85));
      if (stopLoss >= ltp) stopLoss = roundPrice(ltp * 0.993);
      target1 = roundPrice(ltp + step * 1.35);
      target2 = roundPrice(ltp + step * 2.25);
    } else {
      stopLoss = roundPrice(Math.min(high * 1.001, ltp + step * 0.85));
      if (stopLoss <= ltp) stopLoss = roundPrice(ltp * 1.007);
      target1 = roundPrice(ltp - step * 1.35);
      target2 = roundPrice(ltp - step * 2.25);
    }

    const risk = Math.max(0.05, Math.abs(ltp - stopLoss));
    const reward = Math.abs(target1 - ltp);
    const riskReward = `1:${Number((reward / risk).toFixed(1))}`;

    const reasons = [];
    if (absTickPct >= 0.18) {
      reasons.push(
        `Live burst ${tickDeltaPct > 0 ? '+' : ''}${tickDeltaPct}% (${tickDeltaPts > 0 ? '+' : ''}₹${tickDeltaPts})`
      );
    }
    if (absDayChangePct >= 1.2) {
      reasons.push(
        `Strong ${dayChangePct > 0 ? '+' : ''}${dayChangePct}% day impulse`
      );
    }
    if (isHighLiquidity && turnoverCr > 0) {
      reasons.push(`High liquidity ₹${turnoverCr} Cr`);
    }
    if (isBullish && dayRangePct >= 80) {
      reasons.push(`Near Day High (${dayRangePct}% range)`);
    } else if (!isBullish && dayRangePct <= 20) {
      reasons.push(`Near Day Low (${dayRangePct}% range)`);
    }
    if (Math.abs(orderImbalance) >= 0.22) {
      reasons.push(
        orderImbalance > 0 ? 'Buyer depth dominance' : 'Seller depth dominance'
      );
    }
    if (reasons.length === 0) {
      reasons.push(
        `Intraday range ${intradayRangePct}% · ${direction === 'BUY MOMENTUM' ? 'Positive' : 'Negative'} drift`
      );
    }

    scored.push({
      symbol,
      ltp,
      open,
      high,
      low,
      prevClose,
      dayChange,
      dayChangePct,
      tickDeltaPts,
      tickDeltaPct,
      volume,
      turnoverCr,
      dayRangePct,
      intradayRangePct,
      orderImbalance,
      direction,
      momentumScore,
      isHighLiquidity,
      isActivated,
      entryZone: `₹${entryLow} – ₹${entryHigh}`,
      stopLoss,
      target1,
      target2,
      riskReward,
      catalyst: reasons.join(' · '),
      source: s.source || 'live',
      updatedAtMs: s.tsMs || Date.now(),
    });
  }

  scored.sort((a, b) => {
    if (a.isActivated !== b.isActivated) return a.isActivated ? -1 : 1;
    if (a.isHighLiquidity !== b.isHighLiquidity) return a.isHighLiquidity ? -1 : 1;
    return b.momentumScore - a.momentumScore;
  });

  const activatedStocks = scored.filter((item) => item.isActivated);
  const topFastMovers = scored.slice(0, maxResults);

  return {
    activatedStocks,
    topFastMovers,
    evaluatedCount: scored.length,
  };
}

export function detectIndexSuddenMove(
  indexSymbol,
  currentSample,
  historySamples = [],
  { nowMs = Date.now(), thresholds = INDEX_SUDDEN_THRESHOLDS } = {}
) {
  const sym = String(indexSymbol || '').toUpperCase();
  const cfg = thresholds[sym] || INDEX_SUDDEN_THRESHOLDS.NIFTY;
  const ltp = toNum(currentSample?.ltp, 0);

  if (ltp <= 0) {
    return {
      status: null,
      alert: null,
    };
  }

  const open = toNum(currentSample.open, ltp);
  const high = Math.max(toNum(currentSample.high, ltp), ltp);
  const low = toNum(currentSample.low, ltp) > 0 ? Math.min(toNum(currentSample.low, ltp), ltp) : ltp;
  const prevClose = toNum(currentSample.prevClose, open || ltp);
  const dayChange = roundPrice(toNum(currentSample.dayChange, ltp - prevClose));
  const dayChangePct = Number(
    toNum(currentSample.dayChangePct, prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0).toFixed(2)
  );

  const validHistory = (historySamples || []).filter((h) => toNum(h?.ltp, 0) > 0);
  const recentWindow = validHistory.filter((h) => nowMs - toNum(h.tsMs, nowMs) <= cfg.windowMs);
  const windowSamples = recentWindow.length > 0 ? recentWindow : validHistory.slice(-1);

  let upDeltaPts = 0;
  let upDeltaPct = 0;
  let downDeltaPts = 0;
  let downDeltaPct = 0;

  if (windowSamples.length > 0) {
    let minSample = windowSamples[0];
    let maxSample = windowSamples[0];
    for (const h of windowSamples) {
      if (h.ltp < minSample.ltp) minSample = h;
      if (h.ltp > maxSample.ltp) maxSample = h;
    }
    upDeltaPts = roundPrice(ltp - minSample.ltp);
    upDeltaPct = minSample.ltp > 0 ? Number(((upDeltaPts / minSample.ltp) * 100).toFixed(3)) : 0;

    downDeltaPts = roundPrice(ltp - maxSample.ltp);
    downDeltaPct = maxSample.ltp > 0 ? Number(((downDeltaPts / maxSample.ltp) * 100).toFixed(3)) : 0;
  }

  const isUpStronger = Math.abs(upDeltaPts) >= Math.abs(downDeltaPts);
  const recentDeltaPts = isUpStronger ? upDeltaPts : downDeltaPts;
  const recentDeltaPct = isUpStronger ? upDeltaPct : downDeltaPct;
  const absBurstPts = Math.abs(recentDeltaPts);
  const absBurstPct = Math.abs(recentDeltaPct);

  const triggered = absBurstPts >= cfg.ptsThreshold || absBurstPct >= cfg.pctThreshold;
  const isBullish = recentDeltaPts !== 0 ? recentDeltaPts > 0 : dayChangePct >= 0;
  const optionBias = isBullish ? 'CE Momentum Active' : 'PE Momentum Active';
  const speedLabel = triggered
    ? absBurstPts >= cfg.ptsThreshold * cfg.criticalMultiplier
      ? 'FLASH SPIKE'
      : 'SUDDEN MOVE'
    : Math.abs(dayChangePct) >= 0.8
      ? 'TRENDING'
      : 'STEADY';

  const status = {
    symbol: sym,
    ltp,
    open,
    high,
    low,
    prevClose,
    dayChange,
    dayChangePct,
    recentDeltaPts,
    recentDeltaPct,
    optionBias,
    speedLabel,
    triggered,
    thresholdPts: cfg.ptsThreshold,
    updatedAtIst: formatIstTimestamp(new Date(nowMs)),
  };

  if (!triggered) {
    return { status, alert: null };
  }

  const severity =
    absBurstPts >= cfg.ptsThreshold * cfg.criticalMultiplier ? 'CRITICAL' : 'HIGH';
  const direction = recentDeltaPts >= 0 ? 'SUDDEN SURGE (BULLISH)' : 'SUDDEN DROP (BEARISH)';

  const alert = {
    id: `IDX-${sym}-${Math.floor(nowMs / 1000)}-${Math.round(absBurstPts)}`,
    kind: 'INDEX_SPIKE',
    severity,
    symbol: sym,
    direction,
    optionBias,
    ltp,
    deltaPts: recentDeltaPts,
    deltaPct: recentDeltaPct,
    dayChangePct,
    dayHigh: high,
    dayLow: low,
    triggeredAtMs: nowMs,
    triggeredAtIst: formatIstTimestamp(new Date(nowMs)),
    catalyst: `${sym} moved ${recentDeltaPts > 0 ? '+' : ''}${recentDeltaPts} pts (${recentDeltaPct > 0 ? '+' : ''}${recentDeltaPct}%) sharply inside live window · ${optionBias}`,
  };

  return { status, alert };
}

async function fetchIndexSample(symbol, fetchImpl = fetch) {
  try {
    const tick = await fetchPublicTick({ tradingSymbol: symbol, exchange: 'NSE' }, fetchImpl);
    const q = tick?.quote;
    const ltp = toNum(q?.last_price, 0);
    if (ltp <= 0) return null;
    const ohlc = q?.ohlc_parsed || {};
    const prevClose = toNum(ohlc.close, ltp);
    return {
      symbol,
      ltp: roundPrice(ltp),
      open: roundPrice(toNum(ohlc.open, ltp)),
      high: roundPrice(Math.max(toNum(ohlc.high, ltp), ltp)),
      low: roundPrice(toNum(ohlc.low, ltp) > 0 ? Math.min(ohlc.low, ltp) : ltp),
      prevClose: roundPrice(prevClose),
      dayChange: roundPrice(toNum(q?.day_change, ltp - prevClose)),
      dayChangePct: Number(
        toNum(
          q?.day_change_perc,
          prevClose > 0 ? ((ltp - prevClose) / prevClose) * 100 : 0
        ).toFixed(2)
      ),
      tsMs: Date.now(),
    };
  } catch {
    return null;
  }
}

export function createLiveMomentumMonitor({
  store = sessionStore,
  fetchImpl = fetch,
  universe = NIFTY_100_SYMBOLS,
  indexIntervalMs = 5000,
  sweepBatchIntervalMs = 1800,
  batchSize = 12,
  minTurnoverCr = 25,
} = {}) {
  let paused = false;
  let started = false;
  let indexTimer = null;
  let sweepTimer = null;
  let inFlightIndex = false;
  let inFlightSweep = false;
  let sweepCursor = 0;
  let sweepsCompleted = 0;
  let lastSweepAtMs = null;

  const stockSamples = new Map();
  const prevStockSamples = new Map();
  const indexHistory = { NIFTY: [], BANKNIFTY: [] };
  const indexQuotes = { NIFTY: null, BANKNIFTY: null };
  let alerts = [];
  const lastAlertByKey = new Map();
  let lastEvaluated = { activatedStocks: [], topFastMovers: [], evaluatedCount: 0 };

  function pushAlert(alert, cooldownMs = 150000) {
    if (!alert) return false;
    const key = `${alert.kind}:${alert.symbol}:${alert.direction}`;
    const prevMeta = lastAlertByKey.get(key);
    const nowMs = alert.triggeredAtMs || Date.now();
    if (prevMeta && nowMs - prevMeta.tsMs < cooldownMs) {
      const prevMag = Math.abs(prevMeta.magnitude || 0);
      const curMag = Math.abs(alert.deltaPct ?? alert.dayChangePct ?? 0);
      if (curMag < prevMag + 0.45) {
        return false;
      }
    }
    lastAlertByKey.set(key, {
      tsMs: nowMs,
      magnitude: Math.abs(alert.deltaPct ?? alert.dayChangePct ?? 0),
    });
    alerts = [alert, ...alerts.filter((a) => a.id !== alert.id)].slice(0, 30);
    return true;
  }

  async function refreshIndices({ nowMs = Date.now() } = {}) {
    if (inFlightIndex) return indexQuotes;
    inFlightIndex = true;
    try {
      const [niftySample, bankSample] = await Promise.all([
        fetchIndexSample('NIFTY', fetchImpl),
        fetchIndexSample('BANKNIFTY', fetchImpl),
      ]);

      for (const sample of [niftySample, bankSample]) {
        if (!sample) continue;
        const sym = sample.symbol;
        const hist = indexHistory[sym] || [];
        const { status, alert } = detectIndexSuddenMove(sym, sample, hist, { nowMs });
        indexQuotes[sym] = status;
        hist.push({ ltp: sample.ltp, tsMs: nowMs });
        if (hist.length > 40) hist.shift();
        indexHistory[sym] = hist;
        if (alert) {
          pushAlert(alert, 90000);
        }
      }
      return indexQuotes;
    } finally {
      inFlightIndex = false;
    }
  }

  async function runSweepBatch({ all = false, nowMs = Date.now(), isWarmup = false } = {}) {
    if (inFlightSweep) return lastEvaluated;
    inFlightSweep = true;
    try {
      const targetSymbols = all
        ? universe
        : Array.from({ length: Math.min(batchSize, universe.length) }, (_, idx) => {
            const pos = (sweepCursor + idx) % universe.length;
            return universe[pos];
          });

      if (!all) {
        sweepCursor = (sweepCursor + targetSymbols.length) % universe.length;
      } else {
        sweepCursor = 0;
      }

      const accessToken = store?.getAccessToken?.() || null;
      const fetched = await fetchStockQuoteBatch(targetSymbols, {
        accessToken,
        fetchImpl,
        concurrency: all ? 20 : 12,
      });

      for (const quote of fetched) {
        const existing = stockSamples.get(quote.symbol);
        if (existing) {
          prevStockSamples.set(quote.symbol, existing);
        }
        stockSamples.set(quote.symbol, quote);
      }

      if (all || sweepCursor === 0 || sweepsCompleted === 0) {
        sweepsCompleted += 1;
      }
      lastSweepAtMs = nowMs;

      const evaluated = evaluateFastMovingStocks(
        Array.from(stockSamples.values()),
        prevStockSamples,
        { minTurnoverCr, maxResults: 25 }
      );
      lastEvaluated = evaluated;

      // Surface newest activated fast movers (cap warmup bursts at top 3 so UI isn't flooded at boot)
      const candidates = isWarmup
        ? evaluated.activatedStocks.slice(0, 3)
        : evaluated.activatedStocks.slice(0, 8);

      for (const stock of candidates) {
        pushAlert(
          {
            id: `STK-${stock.symbol}-${stock.direction === 'BUY MOMENTUM' ? 'BUY' : 'SELL'}-${Math.floor(nowMs / 1000)}`,
            kind: 'FAST_MOVING_STOCK',
            severity: Math.abs(stock.tickDeltaPct) >= 0.35 || Math.abs(stock.dayChangePct) >= 3 ? 'CRITICAL' : 'HIGH',
            symbol: stock.symbol,
            direction: stock.direction,
            ltp: stock.ltp,
            dayChangePct: stock.dayChangePct,
            deltaPts: stock.tickDeltaPts || stock.dayChange,
            deltaPct: stock.tickDeltaPct || stock.dayChangePct,
            turnoverCr: stock.turnoverCr,
            momentumScore: stock.momentumScore,
            entryZone: stock.entryZone,
            stopLoss: stock.stopLoss,
            target1: stock.target1,
            target2: stock.target2,
            riskReward: stock.riskReward,
            triggeredAtMs: nowMs,
            triggeredAtIst: formatIstTimestamp(new Date(nowMs)),
            catalyst: stock.catalyst,
          },
          180000
        );
      }

      return evaluated;
    } finally {
      inFlightSweep = false;
    }
  }

  function start() {
    if (started) return;
    started = true;

    // Immediate non-blocking initial warm-up scan across NIFTY/BANKNIFTY + all 100 NIFTY 100 stocks
    void (async () => {
      await Promise.allSettled([
        refreshIndices(),
        runSweepBatch({ all: true, isWarmup: true }),
      ]);
    })();

    indexTimer = setInterval(() => {
      if (paused) return;
      void refreshIndices();
    }, indexIntervalMs);
    indexTimer.unref?.();

    sweepTimer = setInterval(() => {
      if (paused) return;
      void runSweepBatch({ all: false });
    }, sweepBatchIntervalMs);
    sweepTimer.unref?.();
  }

  function stop() {
    if (indexTimer) {
      clearInterval(indexTimer);
      indexTimer = null;
    }
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    started = false;
  }

  function setPaused(nextPaused) {
    paused = Boolean(nextPaused);
    return {
      paused,
      isMonitoring: !paused,
      started,
    };
  }

  async function getSnapshot({ refresh = false } = {}) {
    if (refresh || stockSamples.size === 0 || !indexQuotes.NIFTY) {
      await Promise.allSettled([
        refreshIndices(),
        stockSamples.size === 0 || refresh
          ? runSweepBatch({ all: true, isWarmup: stockSamples.size === 0 })
          : Promise.resolve(),
      ]);
    }

    const session = getMarketSessionInfo();

    return {
      universeName: 'NIFTY 100',
      totalUniverse: universe.length,
      indexQuotes: {
        NIFTY: indexQuotes.NIFTY,
        BANKNIFTY: indexQuotes.BANKNIFTY,
      },
      activatedStocks: lastEvaluated.activatedStocks,
      topFastMovers: lastEvaluated.topFastMovers,
      alerts,
      monitorStats: {
        isMonitoring: !paused,
        paused,
        trackedCount: stockSamples.size,
        totalUniverse: universe.length,
        activatedCount: lastEvaluated.activatedStocks.length,
        sweepsCompleted,
        lastSweepAtMs,
        lastSweepIst: lastSweepAtMs ? formatIstTimestamp(new Date(lastSweepAtMs)) : null,
        marketSession: session.label,
        isMarketLive: session.isLive,
        istTime: session.istTime,
      },
    };
  }

  return {
    start,
    stop,
    setPaused,
    refreshIndices,
    runSweepBatch,
    getSnapshot,
    pushAlert,
    getAlerts: () => alerts,
  };
}

