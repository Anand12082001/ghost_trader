import path from 'node:path';
import { config } from '../config/env.js';
import { fetchGrowwOptionChain } from './growwClient.js';
import { isNseMarketOpen } from './historyService.js';
import { docKeyFromFile, mongoStore } from './mongoStore.js';
import { fetchPublicTick } from './publicMarketFeed.js';

export const DEFAULT_OI_FILE = path.join(
  path.dirname(config.sheet.dataFile),
  'oi-predictions.json'
);

export const OI_INDEX_CONFIGS = [
  {
    symbol: 'NIFTY',
    label: 'NIFTY 50',
    exchange: 'NSE',
    underlying: 'NIFTY',
    publicSlug: 'nifty',
    yahooSymbol: '^NSEI',
    stepHint: 50,
  },
  {
    symbol: 'BANKNIFTY',
    label: 'BANK NIFTY',
    exchange: 'NSE',
    underlying: 'BANKNIFTY',
    publicSlug: 'nifty-bank',
    yahooSymbol: '^NSEBANK',
    stepHint: 100,
  },
  {
    symbol: 'SENSEX',
    label: 'BSE SENSEX',
    exchange: 'BSE',
    underlying: 'SENSEX',
    publicSlug: 'sp-bse-sensex',
    yahooSymbol: '^BSESN',
    stepHint: 100,
  },
];

export const MCX_COMMODITY_CONFIGS = [
  { symbol: 'CRUDEOIL', label: 'Crude Oil (MCX)', exchange: 'MCX', publicSlug: 'mcx_crudeoil', stepHint: 50, defaultLotSize: 100, defaultIvPct: 45 },
  { symbol: 'CRUDEOILM', label: 'Crude Oil Mini (MCX)', exchange: 'MCX', publicSlug: 'mcx_crudeoilm', stepHint: 50, defaultLotSize: 10, defaultIvPct: 45 },
  { symbol: 'NATURALGAS', label: 'Natural Gas (MCX)', exchange: 'MCX', publicSlug: 'mcx_naturalgas', stepHint: 5, defaultLotSize: 1250, defaultIvPct: 62 },
  { symbol: 'NATGASMINI', label: 'Natural Gas Mini (MCX)', exchange: 'MCX', publicSlug: 'mcx_natgasmini', stepHint: 5, defaultLotSize: 250, defaultIvPct: 62 },
  { symbol: 'GOLD', label: 'Gold (MCX)', exchange: 'MCX', publicSlug: 'mcx_gold', stepHint: 100, defaultLotSize: 100, defaultIvPct: 22 },
  { symbol: 'GOLDM', label: 'Gold Mini (MCX)', exchange: 'MCX', publicSlug: 'mcx_goldm', stepHint: 100, defaultLotSize: 10, defaultIvPct: 22 },
  { symbol: 'SILVER', label: 'Silver (MCX)', exchange: 'MCX', publicSlug: 'mcx_silver', stepHint: 500, defaultLotSize: 30, defaultIvPct: 28 },
  { symbol: 'SILVERM', label: 'Silver Mini (MCX)', exchange: 'MCX', publicSlug: 'mcx_silverm', stepHint: 500, defaultLotSize: 5, defaultIvPct: 28 },
  { symbol: 'COPPER', label: 'Copper (MCX)', exchange: 'MCX', publicSlug: 'mcx_copper', stepHint: 5, defaultLotSize: 2500, defaultIvPct: 28 },
  { symbol: 'ZINC', label: 'Zinc (MCX)', exchange: 'MCX', publicSlug: 'mcx_zinc', stepHint: 2.5, defaultLotSize: 5000, defaultIvPct: 26 },
];

const MCX_ALIASES = {
  'CRUDE OIL': 'CRUDEOIL',
  CRUDE: 'CRUDEOIL',
  'CRUDE OIL MINI': 'CRUDEOILM',
  CRUDEOILMINI: 'CRUDEOILM',
  'NATURAL GAS': 'NATURALGAS',
  NATGAS: 'NATURALGAS',
  'NATURAL GAS MINI': 'NATGASMINI',
  NATURALGASMINI: 'NATGASMINI',
  'GOLD MINI': 'GOLDM',
  GOLDMINI: 'GOLDM',
  'SILVER MINI': 'SILVERM',
  SILVERMINI: 'SILVERM',
};

export function resolveMcxCommodityConfig(rawSymbol = '') {
  const clean = String(rawSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/^MCX[:_]/, '');
  const canonical = MCX_ALIASES[clean] || clean;
  return MCX_COMMODITY_CONFIGS.find((c) => c.symbol === canonical) || null;
}

const OI_CACHE_TTL_MS = 10_000;
let lastOiCache = { key: '', timestamp: 0, payload: null };

function roundToNearestStep(price, step = 50) {
  if (!Number.isFinite(price) || price <= 0) return 0;
  return Math.round(price / step) * step;
}

/**
 * Pure Option Chain OI & Predicted Level analyzer for a single near-expiry index chain.
 * Expects normalized strikes array: [{ strike, ceOi, cePrevOi, ceLtp, ceVol, peOi, pePrevOi, peLtp, peVol }]
 */
export function analyzeOptionChain({
  symbol,
  label,
  exchange,
  expiry,
  lotSize = 1,
  spotPrice = 0,
  stepHint = 50,
  strikes = [],
}) {
  const validRows = [...strikes]
    .filter((r) => Number.isFinite(r.strike) && r.strike > 0)
    .sort((a, b) => a.strike - b.strike);

  let totalCallOi = 0;
  let totalPutOi = 0;
  let totalCallPrevOi = 0;
  let totalPutPrevOi = 0;

  for (const r of validRows) {
    const ceOi = Number(r.ceOi ?? 0);
    const peOi = Number(r.peOi ?? 0);
    const cePrev = Number(r.cePrevOi ?? ceOi);
    const pePrev = Number(r.pePrevOi ?? peOi);
    r.ceOi = ceOi;
    r.peOi = peOi;
    r.cePrevOi = cePrev;
    r.pePrevOi = pePrev;
    r.ceOiChange = ceOi - cePrev;
    r.peOiChange = peOi - pePrev;

    totalCallOi += ceOi;
    totalPutOi += peOi;
    totalCallPrevOi += cePrev;
    totalPutPrevOi += pePrev;
  }

  const callOiChange = totalCallOi - totalCallPrevOi;
  const putOiChange = totalPutOi - totalPutPrevOi;
  const totalOi = totalCallOi + totalPutOi;
  const totalOiChange = callOiChange + putOiChange;
  const pcr = totalCallOi > 0 ? Number((totalPutOi / totalCallOi).toFixed(2)) : 0;

  // Estimate spot if missing from ATM parity
  let spot = Number(spotPrice || 0);
  if (!spot && validRows.length > 0) {
    const midRow = validRows[Math.floor(validRows.length / 2)];
    spot = midRow.strike;
  }

  // ATM strike & straddle expected move
  let atmRow = validRows[0] || null;
  let minDist = Infinity;
  for (const r of validRows) {
    const dist = Math.abs(r.strike - spot);
    if (dist < minDist) {
      minDist = dist;
      atmRow = r;
    }
  }
  const atmStrike = atmRow ? atmRow.strike : roundToNearestStep(spot, stepHint);
  const atmStraddle = atmRow
    ? Number((Number(atmRow.ceLtp ?? 0) + Number(atmRow.peLtp ?? 0)).toFixed(2))
    : 0;

  // Near-spot window (+/- 6%) for realistic Support / Resistance OI walls & Max Pain
  const bandRows = validRows.filter((r) => Math.abs(r.strike - spot) <= spot * 0.06);
  const analysisRows = bandRows.length >= 5 ? bandRows : validRows;

  // Resistance: strikes >= spot - stepHint
  const resistanceCandidates = analysisRows.filter((r) => r.strike >= spot - stepHint);
  const supportCandidates = analysisRows.filter((r) => r.strike <= spot + stepHint);

  const pickMax = (arr, field) => {
    if (!arr.length) return { strike: atmStrike, val: 0 };
    let best = arr[0];
    for (const item of arr) {
      if (Number(item[field] ?? -Infinity) > Number(best[field] ?? -Infinity)) {
        best = item;
      }
    }
    return { strike: best.strike, val: Number(best[field] ?? 0) };
  };

  const immediateResistance = pickMax(resistanceCandidates, 'ceOi');
  const freshResistance = pickMax(resistanceCandidates, 'ceOiChange');
  const immediateSupport = pickMax(supportCandidates, 'peOi');
  const freshSupport = pickMax(supportCandidates, 'peOiChange');

  // Max Pain strike calculation
  let minPain = Infinity;
  let maxPain = atmStrike;
  for (const cand of analysisRows) {
    let pain = 0;
    for (const r of analysisRows) {
      if (r.strike < cand.strike) pain += (cand.strike - r.strike) * r.ceOi;
      if (r.strike > cand.strike) pain += (r.strike - cand.strike) * r.peOi;
    }
    if (pain < minPain) {
      minPain = pain;
      maxPain = cand.strike;
    }
  }

  // Near-ATM (+/- 6 strikes) OI change balance for intraday institutional pressure
  const atmIdx = validRows.findIndex((r) => r.strike === atmStrike);
  const nearSlice =
    atmIdx >= 0
      ? validRows.slice(Math.max(0, atmIdx - 6), Math.min(validRows.length, atmIdx + 7))
      : analysisRows;
  const nearCeChg = nearSlice.reduce((s, r) => s + r.ceOiChange, 0);
  const nearPeChg = nearSlice.reduce((s, r) => s + r.peOiChange, 0);

  // Determine OI Sentiment & Predicted Index Level
  let bullishScore = 0;
  let bearishScore = 0;

  if (pcr >= 1.15) bullishScore += 2;
  else if (pcr >= 1.0) bullishScore += 1;
  else if (pcr <= 0.75) bearishScore += 2;
  else if (pcr < 0.95) bearishScore += 1;

  if (putOiChange > callOiChange * 1.15) bullishScore += 2;
  else if (callOiChange > putOiChange * 1.15) bearishScore += 2;

  if (nearPeChg > nearCeChg * 1.1) bullishScore += 1;
  else if (nearCeChg > nearPeChg * 1.1) bearishScore += 1;

  let oiSentiment = 'RANGE-BOUND';
  if (bullishScore - bearishScore >= 2) oiSentiment = 'BULLISH';
  else if (bearishScore - bullishScore >= 2) oiSentiment = 'BEARISH';

  const expectedUpper = Number(
    (atmStraddle > 0 ? Math.min(immediateResistance.strike, spot + atmStraddle) : immediateResistance.strike).toFixed(2)
  );
  const expectedLower = Number(
    (atmStraddle > 0 ? Math.max(immediateSupport.strike, spot - atmStraddle) : immediateSupport.strike).toFixed(2)
  );

  let rawPredicted = spot;
  let predictionReason = '';

  if (oiSentiment === 'BEARISH') {
    const straddlePull = atmStraddle > 0 ? spot - atmStraddle * 0.4 : spot * 0.995;
    const supportAnchor = immediateSupport.strike;
    rawPredicted = straddlePull * 0.5 + supportAnchor * 0.3 + maxPain * 0.2;
    rawPredicted = Math.max(supportAnchor, Math.min(immediateResistance.strike, rawPredicted));
    predictionReason = `Call writing dominates (PCR ${pcr}, Call OI Chg ${callOiChange >= 0 ? '+' : ''}${callOiChange.toLocaleString('en-IN')}). Downside pressure targets ${immediateSupport.strike.toLocaleString('en-IN')} support.`;
  } else if (oiSentiment === 'BULLISH') {
    const straddlePull = atmStraddle > 0 ? spot + atmStraddle * 0.4 : spot * 1.005;
    const resAnchor = immediateResistance.strike;
    rawPredicted = straddlePull * 0.5 + resAnchor * 0.3 + maxPain * 0.2;
    rawPredicted = Math.min(resAnchor, Math.max(immediateSupport.strike, rawPredicted));
    predictionReason = `Put writing leads (PCR ${pcr}, Put OI Chg ${putOiChange >= 0 ? '+' : ''}${putOiChange.toLocaleString('en-IN')}). Upside momentum targets ${immediateResistance.strike.toLocaleString('en-IN')} resistance.`;
  } else {
    rawPredicted = spot * 0.45 + maxPain * 0.55;
    predictionReason = `Balanced Call/Put OI (PCR ${pcr}). Price expected to consolidate between ${immediateSupport.strike.toLocaleString('en-IN')} and ${immediateResistance.strike.toLocaleString('en-IN')} around Max Pain ${maxPain.toLocaleString('en-IN')}.`;
  }

  const predictedLevel = Number(rawPredicted.toFixed(2));
  const predictedPointsMove = Number((predictedLevel - spot).toFixed(2));
  const predictedPctMove = spot > 0 ? Number(((predictedPointsMove / spot) * 100).toFixed(2)) : 0;

  // Compact ladder of +/- 7 strikes around ATM for UI visualization
  const nearStrikes = (atmIdx >= 0
    ? validRows.slice(Math.max(0, atmIdx - 7), Math.min(validRows.length, atmIdx + 8))
    : analysisRows.slice(0, 15)
  ).map((r) => ({
    strike: r.strike,
    isAtm: r.strike === atmStrike,
    ceOi: r.ceOi,
    ceOiChange: r.ceOiChange,
    ceLtp: Number(r.ceLtp ?? 0),
    peOi: r.peOi,
    peOiChange: r.peOiChange,
    peLtp: Number(r.peLtp ?? 0),
  }));

  return {
    symbol,
    label,
    exchange,
    expiry: expiry || 'Near Expiry',
    lotSize,
    spotPrice: Number(spot.toFixed(2)),
    totalCallOi,
    totalPutOi,
    totalOi,
    totalCallOiQty: totalCallOi * lotSize,
    totalPutOiQty: totalPutOi * lotSize,
    totalOiQty: totalOi * lotSize,
    callOiChange,
    putOiChange,
    totalOiChange,
    callOiChangeQty: callOiChange * lotSize,
    putOiChangeQty: putOiChange * lotSize,
    totalOiChangeQty: totalOiChange * lotSize,
    pcr,
    oiSentiment,
    predictedLevel,
    predictedPointsMove,
    predictedPctMove,
    predictionReason,
    levels: {
      support: immediateSupport.strike,
      supportOi: immediateSupport.val,
      freshSupport: freshSupport.strike,
      freshSupportOiChg: freshSupport.val,
      resistance: immediateResistance.strike,
      resistanceOi: immediateResistance.val,
      freshResistance: freshResistance.strike,
      freshResistanceOiChg: freshResistance.val,
      maxPain,
      atmStrike,
      atmStraddle,
      expectedLower,
      expectedUpper,
    },
    nearStrikes,
  };
}

async function fetchPublicGrowwOptionChain(slug, fetchImpl = fetch) {
  const url = `https://groww.in/v1/api/option_chain_service/v1/option_chain/${encodeURIComponent(
    slug
  )}?_=${Date.now()}`;
  const res = await fetchImpl(url, {
    cache: 'no-store',
    headers: {
      'User-Agent': 'Mozilla/5.0',
      Accept: 'application/json',
      'Cache-Control': 'no-cache',
    },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`Option chain feed HTTP ${res.status} for ${slug}`);
  }
  const json = await res.json();
  const oc = json?.optionChain;
  if (!oc || !Array.isArray(oc.optionChains)) {
    throw new Error(`Malformed option chain response for ${slug}`);
  }

  const lotSize = Number(oc.expiryDetailsDto?.expiryLotSize ?? 0);
  const expiry = oc.expiryDetailsDto?.currentExpiry || 'Near Expiry';
  const rawDates = Array.isArray(oc.expiryDetailsDto?.expiryDates) ? oc.expiryDetailsDto.expiryDates : [];
  const expiryDates = rawDates.length
    ? Array.from(new Set([expiry, ...rawDates].filter(Boolean)))
    : [expiry];
  const strikes = oc.optionChains.map((row) => ({
    strike: Number(row.strikePrice ?? 0) / 100,
    ceOi: Number(row.callOption?.openInterest ?? 0),
    cePrevOi: Number(row.callOption?.prevOpenInterest ?? row.callOption?.openInterest ?? 0),
    ceLtp: Number(row.callOption?.ltp ?? 0),
    ceVol: Number(row.callOption?.volume ?? 0),
    ceBuyQty: Number(row.callOption?.totalBuyQty ?? 0),
    ceSellQty: Number(row.callOption?.totalSellQty ?? 0),
    ceBid: Number(row.callOption?.bestBidPrice ?? row.callOption?.bidPrice ?? 0) || null,
    ceAsk: Number(row.callOption?.bestAskPrice ?? row.callOption?.askPrice ?? 0) || null,
    ceIv: Number(row.callOption?.iv ?? row.callOption?.impliedVolatility ?? 0) || null,
    ceDelta: Number(row.callOption?.greeks?.delta ?? row.callOption?.delta ?? 0) || null,
    ceLastTradeTime: Number(row.callOption?.lastTradeTime ?? 0) || null,
    ceContractSymbol: row.callOption?.growwContractId || null,
    ceMarketLot: Number(row.callOption?.marketLot ?? lotSize) || null,
    ceFreezeQty: Number(row.callOption?.freezeQty ?? 0) || null,
    peOi: Number(row.putOption?.openInterest ?? 0),
    pePrevOi: Number(row.putOption?.prevOpenInterest ?? row.putOption?.openInterest ?? 0),
    peLtp: Number(row.putOption?.ltp ?? 0),
    peVol: Number(row.putOption?.volume ?? 0),
    peBuyQty: Number(row.putOption?.totalBuyQty ?? 0),
    peSellQty: Number(row.putOption?.totalSellQty ?? 0),
    peBid: Number(row.putOption?.bestBidPrice ?? row.putOption?.bidPrice ?? 0) || null,
    peAsk: Number(row.putOption?.bestAskPrice ?? row.putOption?.askPrice ?? 0) || null,
    peIv: Number(row.putOption?.iv ?? row.putOption?.impliedVolatility ?? 0) || null,
    peDelta: Number(row.putOption?.greeks?.delta ?? row.putOption?.delta ?? 0) || null,
    peLastTradeTime: Number(row.putOption?.lastTradeTime ?? 0) || null,
    peContractSymbol: row.putOption?.growwContractId || null,
    peMarketLot: Number(row.putOption?.marketLot ?? lotSize) || null,
    peFreezeQty: Number(row.putOption?.freezeQty ?? 0) || null,
  }));

  return { expiry, expiryDates, lotSize, strikes, fetchedAt: new Date().toISOString() };
}

function normalizeTradeApiOptionChain(tradeJson) {
  const payload = tradeJson?.payload || tradeJson || {};
  const strikesObj = payload.strikes || {};
  const spot = Number(payload.underlying_ltp ?? 0);

  const strikes = Object.entries(strikesObj).map(([strikeKey, legs]) => ({
    strike: Number(strikeKey),
    ceOi: Number(legs?.CE?.open_interest ?? 0),
    cePrevOi: Number(legs?.CE?.prev_open_interest ?? legs?.CE?.open_interest ?? 0),
    ceLtp: Number(legs?.CE?.ltp ?? 0),
    ceVol: Number(legs?.CE?.volume ?? 0),
    ceBid: Number(legs?.CE?.bid_price ?? legs?.CE?.depth?.buy?.[0]?.price ?? 0) || null,
    ceAsk: Number(legs?.CE?.ask_price ?? legs?.CE?.depth?.sell?.[0]?.price ?? 0) || null,
    ceIv: Number(legs?.CE?.greeks?.iv ?? legs?.CE?.iv ?? 0) || null,
    ceDelta: Number(legs?.CE?.greeks?.delta ?? legs?.CE?.delta ?? 0) || null,
    peOi: Number(legs?.PE?.open_interest ?? 0),
    pePrevOi: Number(legs?.PE?.prev_open_interest ?? legs?.PE?.open_interest ?? 0),
    peLtp: Number(legs?.PE?.ltp ?? 0),
    peVol: Number(legs?.PE?.volume ?? 0),
    peBid: Number(legs?.PE?.bid_price ?? legs?.PE?.depth?.buy?.[0]?.price ?? 0) || null,
    peAsk: Number(legs?.PE?.ask_price ?? legs?.PE?.depth?.sell?.[0]?.price ?? 0) || null,
    peIv: Number(legs?.PE?.greeks?.iv ?? legs?.PE?.iv ?? 0) || null,
    peDelta: Number(legs?.PE?.greeks?.delta ?? legs?.PE?.delta ?? 0) || null,
  }));

  return { spotPrice: spot, strikes };
}

async function fetchSingleIndexOi(cfg, { accessToken, fetchImpl }) {
  // Always get public near-expiry metadata + spot price in parallel as fast anchor
  let publicOc = null;
  let spotPrice = 0;
  let source = 'groww_option_chain';

  const [spotSettled, publicOcSettled] = await Promise.allSettled([
    fetchPublicTick({ tradingSymbol: cfg.symbol, exchange: cfg.exchange }, fetchImpl),
    fetchPublicGrowwOptionChain(cfg.publicSlug, fetchImpl),
  ]);

  if (spotSettled.status === 'fulfilled') {
    spotPrice = Number(spotSettled.value?.quote?.last_price ?? 0);
  }
  if (publicOcSettled.status === 'fulfilled') {
    publicOc = publicOcSettled.value;
  }

  // Try official Groww Trade API Option Chain first when user has an active session token
  if (accessToken && publicOc?.expiry) {
    try {
      const tradeRes = await fetchGrowwOptionChain(
        accessToken,
        {
          exchange: cfg.exchange,
          underlying: cfg.underlying,
          expiryDate: publicOc.expiry,
        },
        fetchImpl
      );
      const normalized = normalizeTradeApiOptionChain(tradeRes);
      if (normalized.strikes.length > 0) {
        return {
          source: 'groww_trade_api',
          fetchedAt: publicOc.fetchedAt || new Date().toISOString(),
          ...analyzeOptionChain({
            symbol: cfg.symbol,
            label: cfg.label,
            exchange: cfg.exchange,
            expiry: publicOc.expiry,
            lotSize: Math.max(1, Number(publicOc.lotSize || 1)),
            spotPrice: normalized.spotPrice || spotPrice,
            stepHint: cfg.stepHint,
            strikes: normalized.strikes,
          }),
          allStrikes: normalized.strikes,
        };
      }
    } catch {
      // Fall back cleanly to public Groww Option Chain JSON
    }
  }

  if (!publicOc) {
    throw publicOcSettled.reason || new Error(`Unable to fetch Option Chain for ${cfg.symbol}`);
  }

  return {
    source,
    fetchedAt: publicOc.fetchedAt || new Date().toISOString(),
    ...analyzeOptionChain({
      symbol: cfg.symbol,
      label: cfg.label,
      exchange: cfg.exchange,
      expiry: publicOc.expiry,
      lotSize: Math.max(1, Number(publicOc.lotSize || publicOc.strikes?.[0]?.ceMarketLot || 1)),
      spotPrice,
      stepHint: cfg.stepHint,
      strikes: publicOc.strikes,
    }),
    rawLotSizeAvailable: Number(publicOc.lotSize || publicOc.strikes?.[0]?.ceMarketLot || 0) > 0,
    allStrikes: publicOc.strikes,
  };
}

const IST_DATE_KEY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function getTodayIstDateKey() {
  return IST_DATE_KEY_FMT.format(new Date());
}

/**
 * Fetches live multi-expiry Option Chain from Groww SSR option pages (`/commodities/options` or `/options`),
 * automatically stepping to the next active expiry if the default expiry is in the past.
 */
async function fetchGrowwSsrOptionChain({
  urlPathPrefix = 'commodities/options',
  slug,
  requestedExpiry = '',
  fetchImpl = fetch,
}) {
  const fetchPage = async (exp = '') => {
    const qs = exp ? `?expiry=${encodeURIComponent(exp)}` : '';
    const url = `https://groww.in/${urlPathPrefix}/${encodeURIComponent(slug)}${qs}`;
    const res = await fetchImpl(url, {
      cache: 'no-store',
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Accept: 'text/html,application/json',
        'Cache-Control': 'no-cache',
      },
      signal: AbortSignal.timeout(18000),
    });
    if (!res.ok) {
      throw new Error(`Option chain SSR HTTP ${res.status} for ${slug}`);
    }
    const text = await res.text();
    let payloadData = null;
    if (text.trim().startsWith('{')) {
      const json = JSON.parse(text);
      payloadData = json?.props?.pageProps?.data || json?.data || json;
    } else {
      const nextDataRaw = text.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
      if (!nextDataRaw) {
        throw new Error(`Unable to parse SSR option chain data for ${slug}`);
      }
      const nd = JSON.parse(nextDataRaw);
      payloadData = nd?.props?.pageProps?.data || null;
    }
    return payloadData;
  };

  let data = await fetchPage(requestedExpiry);
  let oc = data?.optionChain || {};
  let agg = oc?.aggregatedDetails || {};
  const todayIst = getTodayIstDateKey();

  if (!requestedExpiry && agg.currentExpiry && agg.currentExpiry < todayIst && Array.isArray(agg.expiryDates)) {
    const nextActive = agg.expiryDates.find((d) => String(d) >= todayIst) || agg.expiryDates[0];
    if (nextActive && nextActive !== agg.currentExpiry) {
      const refreshed = await fetchPage(nextActive).catch(() => null);
      if (refreshed?.optionChain?.optionContracts?.length) {
        data = refreshed;
        oc = data.optionChain;
        agg = oc.aggregatedDetails || agg;
      }
    }
  }

  const contracts = Array.isArray(oc.optionContracts) ? oc.optionContracts : [];
  if (contracts.length === 0) {
    throw new Error(`No option contracts returned for ${slug}${requestedExpiry ? ` (${requestedExpiry})` : ''}`);
  }

  const company = data?.company || {};
  const spotPrice = Number(company?.liveData?.ltp ?? company?.liveData?.close ?? 0);
  const lotSize = Number(agg.lotSize || contracts[0]?.ce?.marketLot || contracts[0]?.pe?.marketLot || 1);
  const expiry = agg.currentExpiry || company.expiryDate || requestedExpiry || 'Near Expiry';
  const expiryDates = Array.isArray(agg.expiryDates) && agg.expiryDates.length
    ? Array.from(new Set([expiry, ...agg.expiryDates].filter(Boolean)))
    : [expiry];

  const strikes = contracts.map((row) => ({
    strike: Number(row.strikePrice ?? 0) / 100,
    ceOi: Number(row.ce?.liveData?.oi ?? 0),
    cePrevOi: Number(row.ce?.liveData?.prevOI ?? row.ce?.liveData?.oi ?? 0),
    ceLtp: Number(row.ce?.liveData?.ltp ?? row.ce?.liveData?.close ?? 0),
    ceVol: Number(row.ce?.liveData?.volume ?? 0),
    ceIv: Number(row.ce?.greeks?.iv ?? 0) || null,
    ceDelta: Number.isFinite(Number(row.ce?.greeks?.delta)) ? Number(row.ce.greeks.delta) : null,
    ceTheta: Number.isFinite(Number(row.ce?.greeks?.theta)) ? Number(row.ce.greeks.theta) : null,
    ceContractSymbol: row.ce?.growwContractId || null,
    ceMarketLot: Number(row.ce?.marketLot ?? 0) || null,
    peOi: Number(row.pe?.liveData?.oi ?? 0),
    pePrevOi: Number(row.pe?.liveData?.prevOI ?? row.pe?.liveData?.oi ?? 0),
    peLtp: Number(row.pe?.liveData?.ltp ?? row.pe?.liveData?.close ?? 0),
    peVol: Number(row.pe?.liveData?.volume ?? 0),
    peIv: Number(row.pe?.greeks?.iv ?? 0) || null,
    peDelta: Number.isFinite(Number(row.pe?.greeks?.delta)) ? Number(row.pe.greeks.delta) : null,
    peTheta: Number.isFinite(Number(row.pe?.greeks?.theta)) ? Number(row.pe.greeks.theta) : null,
    peContractSymbol: row.pe?.growwContractId || null,
    peMarketLot: Number(row.pe?.marketLot ?? 0) || null,
  }));

  const sortedNearAtm = [...strikes]
    .filter((s) => s.strike > 0 && (s.ceIv || s.peIv))
    .sort((a, b) => Math.abs(a.strike - spotPrice) - Math.abs(b.strike - spotPrice))
    .slice(0, 6);
  const ivSamples = sortedNearAtm
    .flatMap((s) => [s.ceIv, s.peIv])
    .filter((v) => Number.isFinite(v) && v > 3 && v < 250)
    .sort((a, b) => a - b);
  const impliedVolPct = ivSamples.length
    ? Number(ivSamples[Math.floor(ivSamples.length / 2)].toFixed(2))
    : null;

  return {
    expiry,
    expiryDates,
    lotSize,
    spotPrice,
    impliedVolPct,
    strikes,
  };
}

function inferStepHint(strikes = [], spotPrice = 0) {
  const sorted = strikes
    .map((s) => Number(s.strike))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  if (sorted.length < 2) return 50;

  let centerIdx = Math.floor(sorted.length / 2);
  if (spotPrice > 0) {
    let bestD = Infinity;
    sorted.forEach((k, idx) => {
      const d = Math.abs(k - spotPrice);
      if (d < bestD) {
        bestD = d;
        centerIdx = idx;
      }
    });
  }
  const win = sorted.slice(Math.max(0, centerIdx - 5), Math.min(sorted.length, centerIdx + 6));
  const diffs = [];
  for (let i = 1; i < win.length; i++) {
    const diff = Number((win[i] - win[i - 1]).toFixed(4));
    if (diff > 0) diffs.push(diff);
  }
  if (!diffs.length) return 50;
  diffs.sort((a, b) => a - b);
  return diffs[0];
}

/**
 * Fetches & analyzes a single index, F&O stock, OR MCX commodity option chain including full strikes array.
 */
export async function getOptionChainForInstrument({
  symbol,
  label,
  exchange = 'NSE',
  publicSlug,
  spotPrice = 0,
  stepHint,
  expiry = '',
  accessToken = '',
  fetchImpl = fetch,
}) {
  if (!publicSlug) {
    return null;
  }

  const isMcx = String(exchange).toUpperCase() === 'MCX' || String(publicSlug).startsWith('mcx_');
  if (isMcx) {
    const mcxOc = await fetchGrowwSsrOptionChain({
      urlPathPrefix: 'commodities/options',
      slug: publicSlug,
      requestedExpiry: expiry,
      fetchImpl,
    });
    if (!mcxOc?.strikes?.length) return null;
    const mcxCfg = resolveMcxCommodityConfig(symbol);
    const effectiveSpot = Number(mcxOc.spotPrice || spotPrice || 0);
    const effectiveStep = stepHint || inferStepHint(mcxOc.strikes, effectiveSpot);
    const effectiveLot = Number(mcxOc.lotSize || mcxCfg?.defaultLotSize || 1);

    return {
      source: 'groww_mcx_option_chain',
      expiryDates: mcxOc.expiryDates,
      impliedVolPct: mcxOc.impliedVolPct ?? mcxCfg?.defaultIvPct ?? 35,
      ...analyzeOptionChain({
        symbol: mcxCfg?.symbol || symbol,
        label: label || mcxCfg?.label || symbol,
        exchange: 'MCX',
        expiry: mcxOc.expiry,
        lotSize: effectiveLot,
        spotPrice: effectiveSpot,
        stepHint: effectiveStep,
        strikes: mcxOc.strikes,
      }),
      allStrikes: mcxOc.strikes,
    };
  }

  let effectiveSpot = Number(spotPrice || 0);
  if (!effectiveSpot) {
    try {
      const tick = await fetchPublicTick({ tradingSymbol: symbol, exchange }, fetchImpl);
      effectiveSpot = Number(tick?.quote?.last_price ?? 0);
    } catch {
      effectiveSpot = 0;
    }
  }

  // If caller requested a specific alternate expiry on NSE/BSE, fetch Groww's multi-expiry SSR option chain
  if (expiry) {
    try {
      const ssrOc = await fetchGrowwSsrOptionChain({
        urlPathPrefix: 'options',
        slug: publicSlug,
        requestedExpiry: expiry,
        fetchImpl,
      });
      if (ssrOc?.strikes?.length) {
        const effectiveStep = stepHint || inferStepHint(ssrOc.strikes, ssrOc.spotPrice || effectiveSpot);
        return {
          source: 'groww_option_chain_expiry',
          expiryDates: ssrOc.expiryDates,
          impliedVolPct: ssrOc.impliedVolPct,
          ...analyzeOptionChain({
            symbol,
            label: label || symbol,
            exchange,
            expiry: ssrOc.expiry,
            lotSize: ssrOc.lotSize,
            spotPrice: effectiveSpot || ssrOc.spotPrice,
            stepHint: effectiveStep,
            strikes: ssrOc.strikes,
          }),
          allStrikes: ssrOc.strikes,
        };
      }
    } catch {
      // Fall back cleanly to default option_chain_service
    }
  }

  let publicOc = null;
  try {
    publicOc = await fetchPublicGrowwOptionChain(publicSlug, fetchImpl);
  } catch {
    publicOc = null;
  }

  // Fallback cleanly to Groww SSR multi-expiry option page if public JSON endpoint is temporarily blocked/throttled
  if (!publicOc?.strikes?.length) {
    try {
      const ssrOc = await fetchGrowwSsrOptionChain({
        urlPathPrefix: 'options',
        slug: publicSlug,
        requestedExpiry: '',
        fetchImpl,
      });
      if (ssrOc?.strikes?.length) {
        publicOc = {
          expiry: ssrOc.expiry,
          expiryDates: ssrOc.expiryDates,
          lotSize: ssrOc.lotSize,
          strikes: ssrOc.strikes,
        };
        if (!effectiveSpot && ssrOc.spotPrice) {
          effectiveSpot = ssrOc.spotPrice;
        }
      }
    } catch {
      // Leave null cleanly if both public & SSR Groww feeds are unreachable
    }
  }

  if (!publicOc?.strikes?.length) {
    return null;
  }

  let strikes = publicOc.strikes;
  let source = 'groww_option_chain';
  let resolvedExpiry = publicOc.expiry;

  if (accessToken && (expiry || publicOc.expiry)) {
    try {
      const targetExp = expiry || publicOc.expiry;
      const tradeRes = await fetchGrowwOptionChain(
        accessToken,
        { exchange, underlying: symbol, expiryDate: targetExp },
        fetchImpl
      );
      const normalized = normalizeTradeApiOptionChain(tradeRes);
      if (normalized.strikes.length > 0) {
        strikes = normalized.strikes;
        source = 'groww_trade_api';
        resolvedExpiry = targetExp;
        if (normalized.spotPrice) effectiveSpot = normalized.spotPrice;
      }
    } catch {
      // Fallback to public option chain
    }
  }

  const effectiveStep = stepHint || inferStepHint(strikes, effectiveSpot);
  const resolvedLotSize = Number(publicOc.lotSize || strikes[0]?.ceMarketLot || strikes[0]?.peMarketLot || 0);
  return {
    source,
    fetchedAt: publicOc.fetchedAt || new Date().toISOString(),
    expiryDates: publicOc.expiryDates || [resolvedExpiry].filter(Boolean),
    impliedVolPct: publicOc.impliedVolPct ?? null,
    ...analyzeOptionChain({
      symbol,
      label: label || symbol,
      exchange,
      expiry: resolvedExpiry,
      lotSize: resolvedLotSize > 0 ? resolvedLotSize : 1,
      spotPrice: effectiveSpot,
      stepHint: effectiveStep,
      strikes,
    }),
    rawLotSizeAvailable: resolvedLotSize > 0,
    allStrikes: strikes,
  };
}

export async function getIndicesOiPredictions({
  accessToken = '',
  force = false,
  oiFile = DEFAULT_OI_FILE,
  fetchImpl = fetch,
  isMarketOpenFn = isNseMarketOpen,
} = {}) {
  const allowCache = fetchImpl === fetch;
  const cacheKey = accessToken ? 'auth' : 'anon';
  const marketOpen = Boolean(isMarketOpenFn());

  if (
    allowCache &&
    !force &&
    lastOiCache.payload &&
    lastOiCache.key === cacheKey &&
    (!marketOpen || Date.now() - lastOiCache.timestamp < OI_CACHE_TTL_MS)
  ) {
    return {
      ...lastOiCache.payload,
      ...(marketOpen ? {} : { marketClosed: true, cachedSnapshot: true }),
    };
  }

  // After market close, serve the last saved OI snapshot unless user manually forces sync
  if (!force && !marketOpen) {
    try {
      const saved = await mongoStore.readJsonWithFallback(oiFile, docKeyFromFile(oiFile));
      if (saved?.indices?.length) {
        return { ...saved, marketClosed: true, cachedSnapshot: true };
      }
    } catch {
      // No saved snapshot yet — proceed once to populate initial snapshot
    }
  }

  const settled = await Promise.allSettled(
    OI_INDEX_CONFIGS.map((cfg) => fetchSingleIndexOi(cfg, { accessToken, fetchImpl }))
  );

  const indices = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);

  if (indices.length === 0) {
    try {
      const saved = await mongoStore.readJsonWithFallback(oiFile, docKeyFromFile(oiFile));
      if (saved?.indices?.length) {
        return { ...saved, staleFallback: true };
      }
    } catch {
      // ignore missing cache
    }
    throw settled[0]?.reason || new Error('Option Chain service unavailable');
  }

  const payload = {
    fetchedAt: new Date().toISOString(),
    savedFile: 'server/data/oi-predictions.json',
    indices,
  };

  try {
    await mongoStore.writeJsonAndSync(oiFile, payload, docKeyFromFile(oiFile));
  } catch {
    // Non-fatal snapshot cache write failure
  }

  if (allowCache) {
    lastOiCache = { key: cacheKey, timestamp: Date.now(), payload };
  }
  return payload;
}
