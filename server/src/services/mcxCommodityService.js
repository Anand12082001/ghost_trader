import { getIstClock } from './historyService.js';
import { fetchHistoricalCandles, fetchQuote } from './growwClient.js';
import { dedupeAndSortCandles } from './publicMarketFeed.js';
import {
  calcAtrSeries,
  calcBollingerBands,
  calcCprFromCandles,
  calcEmaSeries,
  calcIntradayVwap,
  calcMacd,
  calcRsi,
  calcSupertrend,
} from './technicalIndicators.js';

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function fmtInr(n) {
  if (!Number.isFinite(Number(n))) return 'not available right now';
  return `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Returns exact MCX Commodity Exchange trading hours & live status in Asia/Kolkata IST.
 * Metals/Bullion/Energy run 09:00 AM - 11:30 PM IST (or 11:55 PM IST during US DST).
 */
export function getMcxMarketHoursStatus(sessionType = 'NON_AGRI', now = new Date()) {
  const clock = getIstClock(now);
  const totalMins = clock.hour * 60 + clock.minute;
  const openMins = 9 * 60; // 09:00 IST
  const closeMinsStd = sessionType === 'AGRI' ? 17 * 60 : 23 * 60 + 30;
  const closeMinsExtended = sessionType === 'AGRI' ? 21 * 60 : 23 * 60 + 55;
  const hoursLabel =
    sessionType === 'AGRI'
      ? '09:00 AM – 05:00 PM / 09:00 PM IST (Mon–Fri)'
      : '09:00 AM – 11:30 PM / 11:55 PM IST (Mon–Fri, seasonal DST)';

  let marketSession = 'CLOSED (Weekend)';
  let isOpen = false;
  let sessionDetail = `MCX commodity markets are closed for the weekend. Regular trading opens Monday at 09:00 AM IST (${hoursLabel}).`;

  if (clock.isWeekday) {
    if (totalMins < openMins) {
      marketSession = 'MCX PRE-OPEN';
      sessionDetail = `MCX session opens at 09:00 AM IST (${hoursLabel}).`;
    } else if (totalMins <= closeMinsStd) {
      isOpen = true;
      marketSession = 'MCX LIVE SESSION';
      const rem = closeMinsStd - totalMins;
      const h = Math.floor(rem / 60);
      const m = rem % 60;
      sessionDetail = `MCX is OPEN (${hoursLabel}; ${h > 0 ? `${h}h ` : ''}${m}m remaining to 23:30 IST).`;
    } else if (totalMins <= closeMinsExtended) {
      isOpen = true;
      marketSession = 'MCX EXTENDED / DST WINDOW';
      sessionDetail = `MCX late evening window (${hoursLabel}) active up to 23:55 IST depending on US DST schedule.`;
    } else {
      marketSession = 'MCX POST-CLOSE';
      sessionDetail = `MCX trading session has closed for today (${hoursLabel}).`;
    }
  }

  return {
    exchange: 'MCX',
    dateKey: clock.dateKey,
    hoursLabel,
    isOpen,
    marketSession,
    sessionDetail,
  };
}

export function getMcxCommodityDrivers(root = 'GOLD') {
  const r = String(root || 'GOLD').toUpperCase();
  const baseDisclaimer = 'General fundamental context only (not live external feed data unless supplied separately).';

  if (r.startsWith('GOLD')) {
    return {
      disclaimer: baseDisclaimer,
      drivers: [
        'USD/INR exchange rate (rupee weakness supports MCX INR gold prices)',
        'Global spot COMEX Gold ($/oz) & US 10-year real Treasury yields / Fed rate outlook',
        'Central bank bullion demand & Indian seasonal jewellery/festive physical demand',
      ],
    };
  }
  if (r.startsWith('SILVER')) {
    return {
      disclaimer: baseDisclaimer,
      drivers: [
        'USD/INR exchange rate + Global COMEX Silver ($/oz) dual bullion/industrial sensitivity',
        'Solar/electronics industrial demand & Gold-Silver Ratio mean reversion',
        'US macro inflation prints & Fed liquidity expectations',
      ],
    };
  }
  if (r.startsWith('CRUDE')) {
    return {
      disclaimer: baseDisclaimer,
      drivers: [
        'Global WTI & Brent benchmark futures pricing',
        'Weekly US EIA Crude Oil Inventory report & OPEC+ production quotas',
        'USD/INR currency move & geopolitical Middle East/shipping disruptions',
      ],
    };
  }
  if (r.startsWith('NAT') || r === 'NATURALGAS') {
    return {
      disclaimer: baseDisclaimer,
      drivers: [
        'US Henry Hub benchmark & weekly US EIA Natural Gas storage injections/withdrawals',
        'Seasonal heating (winter) / cooling (summer) weather forecasts in US & Europe',
        'US LNG export flows & domestic pipeline disruptions + USD/INR',
      ],
    };
  }
  return {
    disclaimer: baseDisclaimer,
    drivers: [
      'LME global industrial metal inventories & spot premiums',
      'China industrial PMI / infrastructure stimulus demand outlook',
      'USD Index (DXY) strength & USD/INR conversion',
    ],
  };
}

function classifyOiBuildup(priceChange = 0, oiChange = null) {
  if (oiChange == null || !Number.isFinite(Number(oiChange))) {
    return { label: 'OI data not available right now', bias: 'NEUTRAL' };
  }
  const dp = Number(priceChange || 0);
  const doI = Number(oiChange || 0);
  if (dp > 0 && doI > 0) return { label: 'LONG BUILDUP (Price Up + OI Up)', bias: 'BULLISH' };
  if (dp < 0 && doI > 0) return { label: 'SHORT BUILDUP (Price Down + OI Up)', bias: 'BEARISH' };
  if (dp > 0 && doI < 0) return { label: 'SHORT COVERING (Price Up + OI Down)', bias: 'BULLISH' };
  if (dp < 0 && doI < 0) return { label: 'LONG UNWINDING (Price Down + OI Down)', bias: 'BEARISH' };
  return { label: 'FLAT / NEUTRAL OI', bias: 'NEUTRAL' };
}

/**
 * Fetches Groww Commodity SSR __NEXT_DATA__ for live INR MCX quote, OI, and verified contract metadata.
 */
export async function fetchGrowwCommoditySsrQuote({ searchId, tradingSymbol, fetchImpl = fetch }) {
  const slug = searchId || (tradingSymbol ? `mcx_${String(tradingSymbol).toLowerCase()}` : null);
  if (!slug) return null;
  try {
    const res = await fetchImpl(`https://groww.in/commodities/${encodeURIComponent(slug)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/html' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) return null;
    const json = JSON.parse(match[1]);
    const staticData = json?.props?.pageProps?.staticData;
    if (!staticData?.livePriceDetails && !staticData?.commodityContractDetails) return null;
    return {
      contract: staticData.commodityContractDetails || null,
      livePrice: staticData.livePriceDetails || null,
    };
  } catch {
    return null;
  }
}

function computeSimplePivots(prevHigh, prevLow, prevClose) {
  if (!(prevHigh > 0 && prevLow > 0 && prevClose > 0)) return null;
  const p = (prevHigh + prevLow + prevClose) / 3;
  const range = prevHigh - prevLow;
  return {
    classic: {
      r2: round2(p + range),
      r1: round2(2 * p - prevLow),
      pivot: round2(p),
      s1: round2(2 * p - prevHigh),
      s2: round2(p - range),
    },
  };
}

/**
 * Analyzes an MCX Commodity Future strictly using verified Groww Trade API / SSR data
 * without fabricating intraday candles when the provider does not supply MCX OHLC history.
 */
export async function analyzeMcxCommodity({
  instrument,
  indicatorInterval = 15,
  accessToken = '',
  language = 'en',
  riskProfile = null,
  fetchImpl = fetch,
}) {
  const now = new Date();
  const hours = getMcxMarketHoursStatus(instrument.sessionType || 'NON_AGRI', now);
  const driversInfo = getMcxCommodityDrivers(instrument.commodityRoot || instrument.symbol);
  const tradingSymbol = instrument.contractSymbol || instrument.tradingSymbol || instrument.symbol;
  const growwSymbol = instrument.growwSymbol || `MCX_${tradingSymbol}`;

  let liveQuote = null;
  let ssrMeta = null;
  let feedSource = 'none';
  let candles5m = [];
  let candles15m = [];
  let candles1h = [];
  let candles1d = [];
  let providerLimitationNote = null;

  // 1. Authorized Groww Trade API quote + multi-timeframe MCX candles (when user connected API)
  if (accessToken && tradingSymbol) {
    try {
      const formatGrowwDate = (d) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(
          d.getHours()
        ).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      const from5d = new Date(now.getTime() - 5 * 86400 * 1000);
      const from30d = new Date(now.getTime() - 30 * 86400 * 1000);
      const from180d = new Date(now.getTime() - 180 * 86400 * 1000);

      const [qRes, c5Res, c15Res, c60Res, c1dRes] = await Promise.allSettled([
        fetchQuote(accessToken, { exchange: 'MCX', segment: 'COMMODITY', tradingSymbol }, fetchImpl),
        fetchHistoricalCandles(
          accessToken,
          { exchange: 'MCX', segment: 'COMMODITY', tradingSymbol: growwSymbol, startTime: formatGrowwDate(from5d), endTime: formatGrowwDate(now), intervalInMinutes: 5 },
          fetchImpl
        ),
        fetchHistoricalCandles(
          accessToken,
          { exchange: 'MCX', segment: 'COMMODITY', tradingSymbol: growwSymbol, startTime: formatGrowwDate(from5d), endTime: formatGrowwDate(now), intervalInMinutes: Number(indicatorInterval) || 15 },
          fetchImpl
        ),
        fetchHistoricalCandles(
          accessToken,
          { exchange: 'MCX', segment: 'COMMODITY', tradingSymbol: growwSymbol, startTime: formatGrowwDate(from30d), endTime: formatGrowwDate(now), intervalInMinutes: 60 },
          fetchImpl
        ),
        fetchHistoricalCandles(
          accessToken,
          { exchange: 'MCX', segment: 'COMMODITY', tradingSymbol: growwSymbol, startTime: formatGrowwDate(from180d), endTime: formatGrowwDate(now), intervalInMinutes: 1440 },
          fetchImpl
        ),
      ]);

      if (qRes.status === 'fulfilled' && qRes.value?.payload) {
        liveQuote = qRes.value.payload;
        feedSource = 'groww_trade_api_mcx';
      }
      if (c5Res.status === 'fulfilled' && Array.isArray(c5Res.value?.payload?.candles)) candles5m = dedupeAndSortCandles(c5Res.value.payload.candles);
      if (c15Res.status === 'fulfilled' && Array.isArray(c15Res.value?.payload?.candles)) candles15m = dedupeAndSortCandles(c15Res.value.payload.candles);
      if (c60Res.status === 'fulfilled' && Array.isArray(c60Res.value?.payload?.candles)) candles1h = dedupeAndSortCandles(c60Res.value.payload.candles);
      if (c1dRes.status === 'fulfilled' && Array.isArray(c1dRes.value?.payload?.candles)) candles1d = dedupeAndSortCandles(c1dRes.value.payload.candles);
    } catch {
      // Fallback to public Groww MCX SSR metadata
    }
  }

  // 2. Public Groww SSR page (gives verified INR LTP, PrevClose, OHLC, Volume, Open Interest, Lot Size)
  if (!liveQuote || !instrument.lotSize) {
    ssrMeta = await fetchGrowwCommoditySsrQuote({
      searchId: instrument.searchId,
      tradingSymbol,
      fetchImpl,
    });
  }

  const ssrContract = ssrMeta?.contract || null;
  const ssrPrice = ssrMeta?.livePrice || null;

  const resolvedLotSize = instrument.lotSize || ssrContract?.lotSize || null;
  const resolvedTickSize = instrument.tickSize || ssrContract?.tickSize || null;
  const resolvedExpiry = instrument.expiryDate || ssrContract?.expiryDate || null;
  const resolvedDisplayName = ssrContract?.displayName || instrument.label || tradingSymbol;

  const ltp = Number(liveQuote?.last_price ?? ssrPrice?.ltp ?? candles15m.at(-1)?.[4] ?? 0) || null;
  const prevClose = Number(liveQuote?.ohlc_parsed?.close ?? ssrPrice?.close ?? (candles1d.length >= 2 ? candles1d.at(-2)[4] : 0)) || null;
  const dayOpen = Number(liveQuote?.ohlc_parsed?.open ?? ssrPrice?.open ?? candles15m.at(-1)?.[1] ?? 0) || null;
  const dayHigh = Number(liveQuote?.ohlc_parsed?.high ?? ssrPrice?.high ?? 0) || null;
  const dayLow = Number(liveQuote?.ohlc_parsed?.low ?? ssrPrice?.low ?? 0) || null;
  const volume = Number(liveQuote?.volume ?? ssrPrice?.volume ?? 0) || null;
  const openInterest = Number(liveQuote?.open_interest ?? ssrPrice?.openInterest ?? 0) || null;
  const oiChange = liveQuote?.oi_day_change ?? ssrPrice?.oiDayChange ?? (openInterest != null && ssrPrice?.prevOpenInterest != null ? openInterest - ssrPrice.prevOpenInterest : null);

  if (ssrPrice && feedSource === 'none') {
    feedSource = 'groww_public_mcx_ssr';
  }

  const dayChange = ltp && prevClose ? round2(ltp - prevClose) : Number(ssrPrice?.dayChange ?? 0) || null;
  const dayChangePct = ltp && prevClose && prevClose > 0 ? round2(((ltp - prevClose) / prevClose) * 100) : null;
  const oiBuildup = classifyOiBuildup(dayChange, oiChange);

  // 3. Technical indicators strictly ONLY when verified MCX OHLC candles exist (never invent!)
  const activeCandles = candles15m.length >= 15 ? candles15m : candles1h.length >= 15 ? candles1h : candles5m.length >= 15 ? candles5m : [];
  let technicals = null;
  let pivots = null;
  if (activeCandles.length >= 15) {
    const closes = activeCandles.map((c) => Number(c[4]));
    const lastIdx = closes.length - 1;
    const ema20Arr = calcEmaSeries(closes, 20);
    const ema50Arr = calcEmaSeries(closes, Math.min(50, Math.max(10, closes.length - 1)));
    const rsi14 = calcRsi(closes, 14);
    const vwapObj = calcIntradayVwap(activeCandles);
    const stObj = calcSupertrend(activeCandles, 10, 3);
    const macdObj = calcMacd(closes, 12, 26, 9);
    const atrArr = calcAtrSeries(activeCandles, 14);
    const bbObj = calcBollingerBands(closes, 20, 2);

    technicals = {
      timeframe: candles15m.length >= 15 ? `${indicatorInterval}m` : candles1h.length >= 15 ? '1H' : '5m',
      rsi14: rsi14 != null ? round2(rsi14) : null,
      ema20: ema20Arr[lastIdx] != null ? round2(ema20Arr[lastIdx]) : null,
      ema50: ema50Arr[lastIdx] != null ? round2(ema50Arr[lastIdx]) : null,
      vwap: vwapObj?.value != null ? round2(vwapObj.value) : null,
      supertrend: stObj?.value != null ? round2(stObj.value) : null,
      supertrendTrend: stObj?.trend ?? null,
      macd: macdObj?.macd != null ? round2(macdObj.macd) : null,
      macdSignal: macdObj?.signal != null ? round2(macdObj.signal) : null,
      atr14: atrArr[lastIdx] != null ? round2(atrArr[lastIdx]) : null,
      bollinger: bbObj ? { lower: round2(bbObj.lower), middle: round2(bbObj.middle), upper: round2(bbObj.upper) } : null,
    };
  } else {
    providerLimitationNote = accessToken
      ? `MCX historical OHLC candles were not returned by Groww Trade API for ${tradingSymbol} right now (check if MCX F&O/Commodity data entitlement is enabled on your Groww token).`
      : `MCX intraday/daily candles (5m, 15m, 1H, 1D) are not supplied on the unauthenticated public feed — RSI, EMA, VWAP, Supertrend, MACD & CPR pivots cannot be computed without live MCX candle history.`;
  }

  if (candles1d.length >= 2) {
    const prevD = candles1d[candles1d.length - 2];
    const cpr = calcCprFromCandles(candles1d, activeCandles);
    const p = computeSimplePivots(Number(prevD[2]), Number(prevD[3]), Number(prevD[4]));
    if (p) {
      pivots = {
        ...p,
        prevClose: round2(prevD[4]),
        cpr: cpr ? { tc: round2(cpr.top), pivot: round2(cpr.pivot), bc: round2(cpr.bottom) } : null,
      };
    }
  } else if (dayHigh && dayLow && prevClose) {
    pivots = computeSimplePivots(dayHigh, dayLow, prevClose);
  }

  // Build transparent structured + text response
  const isHinglish = language === 'hinglish';
  const lines = [];
  const priceLine =
    ltp != null
      ? `LTP **${fmtInr(ltp)}**${dayChange != null ? ` (${dayChange >= 0 ? '+' : ''}${dayChange}${dayChangePct != null ? ` / ${dayChangePct >= 0 ? '+' : ''}${dayChangePct}%` : ''})` : ''} · Prev Close **${fmtInr(prevClose)}**`
      : `Live MCX price is not available right now from current provider`;

  lines.push(
    `**MCX Commodity Analysis — ${resolvedDisplayName}** (\`${tradingSymbol}\`)`,
    `• **Contract & Spec**: Exchange **MCX** | Expiry **${resolvedExpiry || 'Near-Month'}** | Lot Size: **${resolvedLotSize ?? 'not available right now'}**${resolvedTickSize ? ` (Tick ${resolvedTickSize})` : ''}`,
    `• **Price & Session**: ${priceLine} | **${hours.marketSession}** (${hours.hoursLabel})`,
    `• **OI Buildup & Volume**: ${oiBuildup.label}${openInterest != null ? ` · OI ${openInterest.toLocaleString('en-IN')}${oiChange != null ? ` (${oiChange >= 0 ? '+' : ''}${oiChange})` : ''}` : ''}${volume != null ? ` · Vol ${volume.toLocaleString('en-IN')}` : ''}`
  );

  if (technicals) {
    lines.push(
      `• **MCX Technicals (${technicals.timeframe})**: RSI(14) **${technicals.rsi14 ?? '—'}** | EMA20 **${fmtInr(technicals.ema20)}** | VWAP **${fmtInr(technicals.vwap)}** | Supertrend **${fmtInr(technicals.supertrend)}** (${technicals.supertrendTrend === 1 ? 'BULLISH' : 'BEARISH'}) | ATR **${technicals.atr14 ?? '—'}**`
    );
    if (pivots?.classic) {
      lines.push(
        `• **MCX Pivots**: S1 ${fmtInr(pivots.classic.s1)} | Pivot ${fmtInr(pivots.classic.pivot)} | R1 ${fmtInr(pivots.classic.r1)}`
      );
    }
  } else {
    lines.push(
      `• **MCX Chart Indicators**: ${providerLimitationNote}`
    );
  }

  if (ltp != null && (dayHigh || pivots?.classic?.r1)) {
    const rLevel = pivots?.classic?.r1 || dayHigh || ltp;
    const sLevel = pivots?.classic?.s1 || dayLow || prevClose || ltp;
    lines.push(
      isHinglish
        ? `• **Scenarios**: Agar price **${fmtInr(rLevel)}** ke upar sustain kare aur OI support kare toh upside momentum ban sakta hai; agar **${fmtInr(sLevel)}** ke neeche break ho toh weakness badh sakti hai.`
        : `• **Scenarios**: If **${tradingSymbol}** holds above **${fmtInr(rLevel)}**, watch for momentum toward the upper range; if it breaks below **${fmtInr(sLevel)}**, watch for downside pressure.`
    );
  }

  if (riskProfile?.capital > 0 && technicals?.atr14 > 0 && resolvedLotSize > 0) {
    const riskInr = round2((Number(riskProfile.capital) * Number(riskProfile.riskPct || 1)) / 100);
    const estStopPts = round2(technicals.atr14 * 1.2);
    const estRiskPerLot = round2(estStopPts * resolvedLotSize);
    lines.push(
      `• **Position Sizing Example** (₹${Number(riskProfile.capital).toLocaleString('en-IN')} capital @ ${riskProfile.riskPct || 1}% = ₹${riskInr.toLocaleString('en-IN')} max risk): 1.2× ATR stop (~${estStopPts} pts × Lot ${resolvedLotSize} = ~₹${estRiskPerLot.toLocaleString('en-IN')}/lot).`
    );
  }

  lines.push(
    `• **Key Macro Drivers** (${driversInfo.disclaimer}): ${driversInfo.drivers.join('; ')}.`
  );

  if (instrument.nseProxies?.length) {
    lines.push(
      `• **Supported NSE Liquid Alternatives** (full multi-timeframe charts + fundamentals): ${instrument.nseProxies.map((s) => `**${s}**`).join(', ')}.`
    );
  }

  lines.push(`_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`);

  const followUpChips = [
    ...(instrument.nseProxies?.[0] ? [{ label: `Analyse NSE proxy ${instrument.nseProxies[0]}`, query: `Analyse ${instrument.nseProxies[0]}` }] : []),
    { label: 'MCX Market Hours', query: 'What are MCX market hours?' },
    { label: `Lot size & OI ${instrument.commodityRoot || instrument.symbol}`, query: `${tradingSymbol} lot size and OI buildup` },
  ];

  return {
    resolvedSymbol: tradingSymbol,
    replyText: lines.join('\n'),
    structured: {
      mode: 'commodity',
      symbol: instrument.symbol,
      contractSymbol: tradingSymbol,
      displayName: resolvedDisplayName,
      exchange: 'MCX',
      segment: 'COMMODITY',
      feedSource,
      candlesAvailable: activeCandles.length >= 15,
      providerLimitationNote,
      expiryDate: resolvedExpiry,
      lotSize: resolvedLotSize,
      tickSize: resolvedTickSize,
      ltp,
      prevClose,
      dayOpen,
      dayHigh,
      dayLow,
      dayChange,
      dayChangePct,
      volume,
      openInterest,
      oiChange,
      oiBuildup,
      marketHours: hours,
      technicals,
      pivots,
      drivers: driversInfo,
      nseProxies: instrument.nseProxies || [],
      followUpChips,
    },
  };
}

