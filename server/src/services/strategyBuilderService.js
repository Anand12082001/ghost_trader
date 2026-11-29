import {
  MCX_COMMODITY_CONFIGS,
  OI_INDEX_CONFIGS,
  getOptionChainForInstrument,
  resolveMcxCommodityConfig,
} from './optionChainService.js';
import { resolveInstrument } from './marketChatbotService.js';
import { fetchIndiaVix } from './publicMarketFeed.js';

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function roundStep(price, step = 50) {
  if (!Number.isFinite(price) || price <= 0) return 0;
  return Number((Math.round(price / step) * step).toFixed(2));
}

function inferStep(allStrikes = [], spot = 25000) {
  const sorted = allStrikes
    .map((r) => Number(r.strike))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  if (sorted.length >= 2) {
    let centerIdx = Math.floor(sorted.length / 2);
    if (spot > 0) {
      let bestD = Infinity;
      sorted.forEach((k, idx) => {
        const d = Math.abs(k - spot);
        if (d < bestD) {
          bestD = d;
          centerIdx = idx;
        }
      });
    }
    const nearWindow = sorted.slice(Math.max(0, centerIdx - 5), Math.min(sorted.length, centerIdx + 6));
    const diffs = [];
    for (let i = 1; i < nearWindow.length; i++) {
      const d = Number((nearWindow[i] - nearWindow[i - 1]).toFixed(4));
      if (d > 0) diffs.push(d);
    }
    if (diffs.length) {
      diffs.sort((a, b) => a - b);
      return diffs[0];
    }
  }
  if (spot >= 80000) return 500;
  if (spot >= 40000) return 100;
  if (spot >= 5000) return 50;
  if (spot >= 1000) return 20;
  return 5;
}

function pickNearestStrikeRow(allStrikes = [], targetStrike, excludeStrikes = []) {
  if (!allStrikes.length) return null;
  const excludeSet = new Set((excludeStrikes || []).map((x) => Number(x)));
  const pool = allStrikes.filter((r) => !excludeSet.has(Number(r.strike)));
  const candidates = pool.length ? pool : allStrikes;

  let best = candidates[0];
  let bestDiff = Math.abs(Number(best.strike) - Number(targetStrike));
  for (const row of candidates) {
    const diff = Math.abs(Number(row.strike) - Number(targetStrike));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = row;
    }
  }
  return best;
}

/**
 * Standard Normal CDF (Abramowitz & Stegun rational approximation).
 */
export function normalCdf(x) {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * absX);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const erf = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-absX * absX);
  return 0.5 * (1 + sign * erf);
}

/**
 * Black-Scholes European Option Price (risk-free rate r = 6.5% RBI repo proxy).
 */
function blackScholesPrice(spot, strike, tYears, ivDecimal, optionType = 'CE', r = 0.065) {
  const s = Math.max(0.01, Number(spot));
  const k = Math.max(0.01, Number(strike));
  const t = Math.max(1e-5, Number(tYears));
  const v = Math.max(0.05, Number(ivDecimal));
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(s / k) + (r + 0.5 * v * v) * t) / (v * sqrtT);
  const d2 = d1 - v * sqrtT;

  if (optionType === 'CE') {
    return Math.max(0, s * normalCdf(d1) - k * Math.exp(-r * t) * normalCdf(d2));
  }
  return Math.max(0, k * Math.exp(-r * t) * normalCdf(-d2) - s * normalCdf(-d1));
}

function estimateDaysToExpiry(expiryStr = '') {
  const raw = String(expiryStr || '').trim();
  const parsed = Date.parse(raw);
  if (Number.isFinite(parsed)) {
    const diffDays = (parsed - Date.now()) / (24 * 60 * 60 * 1000);
    return Math.max(2, Math.min(90, Math.ceil(diffDays)));
  }
  return 7;
}

/**
 * Evaluates PnL of a strategy across arbitrary custom legs at a given spot & horizon DTE.
 * Legs with expiry beyond `horizonDte` retain Black-Scholes extrinsic time value (for Calendar/Diagonal Spreads).
 */
export function evaluateCustomPayoffAtSpot(
  spot,
  legs = [],
  lotSize = 65,
  { horizonDte = 0, ivDecimal = 0.15, useRemainingTime = false } = {}
) {
  let pnlPerUnit = 0;
  let totalBuyQty = 0;
  let totalSellQty = 0;

  for (const leg of legs) {
    const k = Number(leg.strike);
    const ltp = Number(leg.ltp || 0);
    const lots = Math.max(1, Number(leg.lots || 1));
    const remDays = useRemainingTime ? Math.max(0, Number(leg.dte ?? horizonDte) - horizonDte) : 0;

    let legValue;
    if (useRemainingTime && remDays > 0.25) {
      legValue = blackScholesPrice(spot, k, remDays / 365, ivDecimal, leg.optionType);
    } else {
      legValue = leg.optionType === 'CE' ? Math.max(0, spot - k) : Math.max(0, k - spot);
    }

    const unitDiff = leg.action === 'BUY' ? legValue - ltp : ltp - legValue;
    pnlPerUnit += unitDiff * lots;
    if (leg.action === 'BUY') totalBuyQty += lots;
    else totalSellQty += lots;
  }

  return {
    spot: round2(spot),
    pnlPerUnit: round2(pnlPerUnit),
    pnlPerLot: round2(pnlPerUnit * lotSize),
    totalBuyLots: totalBuyQty,
    totalSellLots: totalSellQty,
  };
}

/**
 * Computes exact Margin Required, Hedge Margin Benefit, Max Profit/Loss, POP %, Risk, Breakevens, and Payoff Curve.
 * Supports single-expiry spreads as well as multi-expiry Calendar & Diagonal Spreads.
 */
export function analyzeCustomOptionStrategy({
  symbol = 'NIFTY',
  spotPrice = 25600,
  lotSize = 65,
  expiry = 'Near Expiry',
  vixValue = 15,
  stepHint = 50,
  legs = [],
}) {
  const safeSpot = Math.max(1, Number(spotPrice || 25600));
  const safeLotSize = Math.max(1, Number(lotSize || 65));
  const safeIv = Math.max(0.08, Math.min(1.5, Number(vixValue || 15) / 100));
  const fallbackExpiry = expiry || 'Near Expiry';

  const normalizedLegs = (legs || [])
    .filter((l) => Number.isFinite(Number(l.strike)) && Number(l.strike) > 0)
    .map((l, idx) => {
      const legExpiry = String(l.expiry || fallbackExpiry).trim();
      const legDte = estimateDaysToExpiry(legExpiry);
      return {
        id: l.id || `leg-${idx + 1}`,
        action: String(l.action || 'BUY').toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
        optionType: String(l.optionType || 'CE').toUpperCase() === 'PE' ? 'PE' : 'CE',
        strike: Number(l.strike),
        expiry: legExpiry,
        dte: legDte,
        lots: Math.max(1, Math.round(Number(l.lots || 1))),
        ltp: round2(Math.max(0.05, Number(l.ltp ?? 0))),
        oi: Number(l.oi ?? 0),
        role:
          l.role ||
          `${String(l.action || 'BUY').toUpperCase()} ${l.strike} ${String(l.optionType || 'CE').toUpperCase()} (${legExpiry})`,
      };
    });

  const uniqueExpiries = Array.from(new Set(normalizedLegs.map((l) => l.expiry)));
  const isMultiExpiry = uniqueExpiries.length > 1;
  const horizonLeg = normalizedLegs.reduce(
    (best, cur) => (!best || cur.dte < best.dte ? cur : best),
    null
  );
  const dte = horizonLeg ? horizonLeg.dte : estimateDaysToExpiry(fallbackExpiry);
  const horizonExpiry = horizonLeg?.expiry || fallbackExpiry;
  const tFull = dte / 365;
  const tHalf = Math.max(1 / 365, tFull * 0.45);
  const horizonEvalOpts = {
    horizonDte: dte,
    ivDecimal: safeIv,
    useRemainingTime: isMultiExpiry,
  };

  if (normalizedLegs.length === 0) {
    return {
      symbol,
      spotPrice: round2(safeSpot),
      lotSize: safeLotSize,
      expiry: fallbackExpiry,
      horizonExpiry: fallbackExpiry,
      isMultiExpiry: false,
      dte,
      ivPct: round2(safeIv * 100),
      legs: [],
      summary: {
        netType: 'NONE',
        netPremiumInr: 0,
        maxProfitInr: 0,
        maxLossInr: 0,
        isMaxProfitUnlimited: false,
        isMaxLossUnlimited: false,
        riskAmountInr: 0,
        riskReward: '—',
        popPct: 0,
        marginRequiredInr: 0,
        nakedMarginInr: 0,
        hedgeMarginSavedInr: 0,
        roiOnMarginPct: 0,
        breakevens: [],
        isCalendarSpread: false,
      },
      payoffCurve: [],
      scenarioMatrix: [],
    };
  }

  // 1. Net Cashflow (Positive = Net Credit received, Negative = Net Debit paid)
  const netCashPerBaseUnit = normalizedLegs.reduce(
    (sum, l) => sum + (l.action === 'SELL' ? l.ltp : -l.ltp) * l.lots,
    0
  );
  const netPremiumInr = round2(Math.abs(netCashPerBaseUnit) * safeLotSize);
  const netType = netCashPerBaseUnit >= 0 ? 'NET CREDIT' : 'NET DEBIT';

  // 2. Wing Slopes & Bounded Extrema at Earliest Expiry (`horizonDte`)
  const strikes = normalizedLegs.map((l) => l.strike);
  const minK = Math.min(...strikes);
  const maxK = Math.max(...strikes);

  const upsideCallSlopeLots = normalizedLegs
    .filter((l) => l.optionType === 'CE')
    .reduce((s, l) => s + (l.action === 'BUY' ? l.lots : -l.lots), 0);

  const downsidePutSlopeLots = normalizedLegs
    .filter((l) => l.optionType === 'PE')
    .reduce((s, l) => s + (l.action === 'BUY' ? l.lots : -l.lots), 0);

  const isMaxProfitUnlimited = upsideCallSlopeLots > 0;
  const isMaxLossUnlimited = upsideCallSlopeLots < 0;

  const wingPad = Math.max(stepHint * 8, safeSpot * 0.06);
  const scanStart = Math.max(1, round2(Math.min(minK, safeSpot) - wingPad));
  const scanEnd = round2(Math.max(maxK, safeSpot) + wingPad);
  const scanStep = Math.max(0.25, round2((scanEnd - scanStart) / 400));

  const scanPoints = [];
  const breakevens = [];
  let prev = null;
  for (let s = scanStart; s <= scanEnd; s = Number((s + scanStep).toFixed(4))) {
    const cur = evaluateCustomPayoffAtSpot(s, normalizedLegs, safeLotSize, horizonEvalOpts);
    scanPoints.push(cur);
    if (prev && ((prev.pnlPerLot < 0 && cur.pnlPerLot >= 0) || (prev.pnlPerLot > 0 && cur.pnlPerLot <= 0))) {
      const denom = cur.pnlPerLot - prev.pnlPerLot;
      const frac = denom !== 0 ? Math.abs(prev.pnlPerLot / denom) : 0;
      const be = round2(prev.spot + frac * (cur.spot - prev.spot));
      if (!breakevens.length || Math.abs(be - breakevens[breakevens.length - 1]) > Math.max(1, stepHint * 0.25)) {
        breakevens.push(be);
      }
    }
    prev = cur;
  }

  const highAnchor = Math.max(maxK * 1.5, safeSpot * 1.5);
  const lowAnchor = 0;
  const vertices = Array.from(new Set([lowAnchor, ...strikes, safeSpot, highAnchor])).sort((a, b) => a - b);
  const evalVertices = [
    ...vertices.map((s) => evaluateCustomPayoffAtSpot(s, normalizedLegs, safeLotSize, horizonEvalOpts)),
    ...scanPoints,
  ];

  let maxProfitInr = Math.max(...evalVertices.map((e) => e.pnlPerLot));
  let minPnlInr = Math.min(...evalVertices.map((e) => e.pnlPerLot));
  if (isMaxProfitUnlimited) {
    maxProfitInr = null;
  } else {
    maxProfitInr = round2(Math.max(0, maxProfitInr));
  }

  let maxLossInr = minPnlInr < 0 ? round2(Math.abs(minPnlInr)) : 0;
  if (isMaxLossUnlimited) {
    maxLossInr = null;
  }

  const riskAmountInr = isMaxLossUnlimited
    ? round2(
        Math.abs(
          Math.min(
            0,
            evaluateCustomPayoffAtSpot(safeSpot * 1.12, normalizedLegs, safeLotSize, horizonEvalOpts).pnlPerLot
          )
        )
      )
    : maxLossInr;

  // 4. Probability of Profit (POP %) at `horizonDte` using Log-Normal expiry density over +/- 4 sigma
  const r = 0.065;
  const drift = (r - 0.5 * safeIv * safeIv) * tFull;
  const volSqrtT = safeIv * Math.sqrt(tFull);
  const bins = 360;
  const zMin = -4.2;
  const zMax = 4.2;
  const dz = (zMax - zMin) / bins;
  let popAccum = 0;

  for (let i = 0; i < bins; i++) {
    const zMid = zMin + (i + 0.5) * dz;
    const spotAtZ = safeSpot * Math.exp(drift + volSqrtT * zMid);
    const { pnlPerLot } = evaluateCustomPayoffAtSpot(spotAtZ, normalizedLegs, safeLotSize, horizonEvalOpts);
    if (pnlPerLot > 0) {
      const probMass = normalCdf(zMid + dz / 2) - normalCdf(zMid - dz / 2);
      popAccum += probMass;
    }
  }
  const popPct = round2(Math.max(0.5, Math.min(99.5, popAccum * 100)));

  // 5. Exchange Margin Estimate & Calendar / Vertical Hedge Relief
  let sellCallLots = 0;
  let buyCallLots = 0;
  let sellPutLots = 0;
  let buyPutLots = 0;
  let buyPremiumOutflow = 0;
  let sellPremiumInflow = 0;

  for (const l of normalizedLegs) {
    if (l.action === 'BUY') {
      buyPremiumOutflow += l.ltp * l.lots * safeLotSize;
      if (l.optionType === 'CE') buyCallLots += l.lots;
      else buyPutLots += l.lots;
    } else {
      sellPremiumInflow += l.ltp * l.lots * safeLotSize;
      if (l.optionType === 'CE') sellCallLots += l.lots;
      else sellPutLots += l.lots;
    }
  }

  const pairedCallHedges = Math.min(sellCallLots, buyCallLots);
  const pairedPutHedges = Math.min(sellPutLots, buyPutLots);
  const unhedgedShortCalls = Math.max(0, sellCallLots - pairedCallHedges);
  const unhedgedShortPuts = Math.max(0, sellPutLots - pairedPutHedges);
  const totalShortLots = sellCallLots + sellPutLots;

  const spanPct = Math.min(0.26, Math.max(0.11, 0.095 + Number(safeIv) * 0.22));
  const perNakedShortLotMargin = safeSpot * safeLotSize * spanPct;
  const nakedMarginInr =
    totalShortLots > 0
      ? round2(totalShortLots * perNakedShortLotMargin + buyPremiumOutflow)
      : round2(buyPremiumOutflow);

  let marginRequiredInr = 0;
  if (totalShortLots === 0) {
    marginRequiredInr = round2(buyPremiumOutflow);
  } else if (unhedgedShortCalls === 0 && unhedgedShortPuts === 0 && !isMaxLossUnlimited) {
    const lotNotion = Math.max(sellCallLots, sellPutLots) * safeSpot * safeLotSize;
    const exposureCushion = isMultiExpiry
      ? lotNotion * 0.018
      : netCashPerBaseUnit < 0
        ? Math.min(maxLossInr * 0.25 + lotNotion * 0.006, lotNotion * 0.012)
        : lotNotion * 0.011;
    marginRequiredInr = round2(maxLossInr + exposureCushion);
  } else {
    const pairedCount = pairedCallHedges + pairedPutHedges;
    const unhedgedCount = unhedgedShortCalls + unhedgedShortPuts;
    const pairedCost = pairedCount * perNakedShortLotMargin * 0.32;
    const nakedCost = unhedgedCount * perNakedShortLotMargin;
    marginRequiredInr = round2(Math.max(buyPremiumOutflow, pairedCost + nakedCost - sellPremiumInflow * 0.25));
  }

  const hedgeMarginSavedInr = round2(Math.max(0, nakedMarginInr - marginRequiredInr));
  const roiOnMarginPct =
    !isMaxProfitUnlimited && marginRequiredInr > 0
      ? round2((maxProfitInr / marginRequiredInr) * 100)
      : null;

  const riskReward =
    isMaxProfitUnlimited
      ? '1 : Unlimited'
      : isMaxLossUnlimited
        ? 'Uncapped Risk'
        : maxLossInr > 0
          ? `1 : ${round2(maxProfitInr / maxLossInr)}`
          : 'Zero Loss';

  // 6. Smooth Payoff Curve (At Nearest Horizon Expiry + T+Halfway Black-Scholes Value)
  const curveMinSpot = roundStep(Math.min(safeSpot * 0.94, minK - stepHint * 4), Math.max(0.5, stepHint));
  const curveMaxSpot = roundStep(Math.max(safeSpot * 1.06, maxK + stepHint * 4), Math.max(0.5, stepHint));
  const curvePointsCount = 48;
  const curveDelta = Math.max(1, (curveMaxSpot - curveMinSpot) / curvePointsCount);
  const payoffCurve = [];

  for (let i = 0; i <= curvePointsCount; i++) {
    const s = round2(curveMinSpot + i * curveDelta);
    const expiryEval = evaluateCustomPayoffAtSpot(s, normalizedLegs, safeLotSize, horizonEvalOpts);

    let midPnlPerUnit = 0;
    for (const l of normalizedLegs) {
      const legRemAtHalfT = Math.max(1 / 365, l.dte / 365 - (tFull - tHalf));
      const bs = blackScholesPrice(s, l.strike, legRemAtHalfT, safeIv, l.optionType);
      midPnlPerUnit += (l.action === 'BUY' ? bs - l.ltp : l.ltp - bs) * l.lots;
    }

    payoffCurve.push({
      spot: s,
      pnlPerLot: expiryEval.pnlPerLot,
      pnlMidTerm: round2(midPnlPerUnit * safeLotSize),
    });
  }

  // 7. Scenario Spot Matrix (-4%, -2%, -1%, CMP, +1%, +2%, +4%)
  const scenarioMatrix = [-4, -2, -1, 0, 1, 2, 4].map((pct) => {
    const s = round2(safeSpot * (1 + pct / 100));
    const ev = evaluateCustomPayoffAtSpot(s, normalizedLegs, safeLotSize, horizonEvalOpts);
    return {
      movePct: pct,
      spot: s,
      pnlInr: ev.pnlPerLot,
      roiPct: marginRequiredInr > 0 ? round2((ev.pnlPerLot / marginRequiredInr) * 100) : 0,
    };
  });

  return {
    symbol,
    spotPrice: round2(safeSpot),
    lotSize: safeLotSize,
    expiry: fallbackExpiry,
    horizonExpiry,
    isMultiExpiry,
    dte,
    ivPct: round2(safeIv * 100),
    legs: normalizedLegs,
    summary: {
      netType,
      netPremiumInr,
      maxProfitInr,
      maxLossInr,
      isMaxProfitUnlimited,
      isMaxLossUnlimited,
      riskAmountInr,
      riskReward,
      popPct,
      marginRequiredInr,
      nakedMarginInr,
      hedgeMarginSavedInr,
      roiOnMarginPct,
      breakevens,
      isCalendarSpread: isMultiExpiry,
      downsideRiskNote:
        isMultiExpiry
          ? `Multi-expiry Calendar/Diagonal evaluated @ earliest expiry (${horizonExpiry})`
          : downsidePutSlopeLots < 0 && !isMaxLossUnlimited
            ? 'Defined floor at zero'
            : isMaxLossUnlimited
              ? 'Uncapped upside risk above upper strike — add an OTM Call hedge wing'
              : '100% Defined Risk Hedged Structure',
    },
    payoffCurve,
    scenarioMatrix,
  };
}

function legFromRow(row, action, optionType, lots = 1, role = '', expiry = undefined) {
  const isCe = optionType === 'CE';
  return {
    action,
    optionType,
    strike: Number(row.strike),
    lots,
    ltp: round2(Math.max(0.05, isCe ? row.ceLtp : row.peLtp)),
    oi: Number(isCe ? row.ceOi : row.peOi),
    role,
    ...(expiry ? { expiry } : {}),
  };
}

/**
 * Generates all 10 Pre-Defined Options Hedging Strategies calibrated with live Option Chain strikes & premiums.
 */
export function buildPredefinedStrategiesCatalog({
  symbol = 'NIFTY',
  spotPrice = 25600,
  lotSize = 65,
  expiry = 'Near Expiry',
  vixValue = 15,
  allStrikes = [],
  nextExpiry = null,
  nextExpiryStrikes = [],
}) {
  if (!allStrikes.length) return [];
  const step = inferStep(allStrikes, spotPrice);
  const atm = roundStep(spotPrice, step);
  const rowAt = (offsetSteps, excludeStrikes = []) =>
    pickNearestStrikeRow(allStrikes, atm + offsetSteps * step, excludeStrikes);
  const halfSideSteps = Math.max(2, Math.floor((allStrikes.length - 1) / 2));
  const condorShort = halfSideSteps >= 8 ? 4 : 2;
  const condorWing = halfSideSteps >= 8 ? 7 : Math.min(4, halfSideSteps);

  const defs = [
    {
      id: 'bull_call_spread',
      name: 'Bull Call Spread',
      outlook: 'BULLISH',
      category: 'Debit Vertical Hedge',
      description: 'Buy ATM Call + Sell higher OTM Call to cut premium cost & cap theta bleed.',
      buildLegs: () => [
        legFromRow(rowAt(0), 'BUY', 'CE', 1, 'Core Long ATM Call'),
        legFromRow(rowAt(3), 'SELL', 'CE', 1, 'Hedge OTM Call Cap'),
      ],
    },
    {
      id: 'bull_put_spread',
      name: 'Bull Put Credit Spread',
      outlook: 'BULLISH',
      category: 'Credit Income Hedge',
      description: 'Sell ATM/slightly OTM Put + Buy lower OTM Put to earn credit with capped downside.',
      buildLegs: () => [
        legFromRow(rowAt(0), 'SELL', 'PE', 1, 'Core Short Put (Income)'),
        legFromRow(rowAt(-3), 'BUY', 'PE', 1, 'Protective Put Wing'),
      ],
    },
    {
      id: 'bear_put_spread',
      name: 'Bear Put Spread',
      outlook: 'BEARISH',
      category: 'Debit Vertical Hedge',
      description: 'Buy ATM Put + Sell lower OTM Put for defined-risk downside participation.',
      buildLegs: () => [
        legFromRow(rowAt(0), 'BUY', 'PE', 1, 'Core Long ATM Put'),
        legFromRow(rowAt(-3), 'SELL', 'PE', 1, 'Hedge OTM Put Cap'),
      ],
    },
    {
      id: 'bear_call_spread',
      name: 'Bear Call Credit Spread',
      outlook: 'BEARISH',
      category: 'Credit Income Hedge',
      description: 'Sell ATM/slightly OTM Call + Buy higher OTM Call to earn credit below resistance.',
      buildLegs: () => [
        legFromRow(rowAt(0), 'SELL', 'CE', 1, 'Core Short Call (Income)'),
        legFromRow(rowAt(3), 'BUY', 'CE', 1, 'Protective Call Wing'),
      ],
    },
    {
      id: 'iron_condor',
      name: 'Iron Condor (4-Leg)',
      outlook: 'NEUTRAL',
      category: 'Range & Theta Hedge',
      description: 'Sell OTM Strangle + Buy far OTM Call & Put wings for wide range high-POP theta income.',
      buildLegs: () => {
        const shortPe = rowAt(-condorShort);
        const longPe = rowAt(-condorWing, [shortPe.strike]);
        const shortCe = rowAt(condorShort);
        const longCe = rowAt(condorWing, [shortCe.strike]);
        return [
          legFromRow(shortPe, 'SELL', 'PE', 1, 'Short OTM Put'),
          legFromRow(longPe, 'BUY', 'PE', 1, 'Downside Put Wing'),
          legFromRow(shortCe, 'SELL', 'CE', 1, 'Short OTM Call'),
          legFromRow(longCe, 'BUY', 'CE', 1, 'Upside Call Wing'),
        ];
      },
    },
    {
      id: 'iron_butterfly',
      name: 'Iron Butterfly (4-Leg)',
      outlook: 'NEUTRAL',
      category: 'Tight Pinning Credit Hedge',
      description: 'Sell ATM Straddle + Buy protective OTM Call & Put wings for high credit & defined tail risk.',
      buildLegs: () => [
        legFromRow(rowAt(-3), 'BUY', 'PE', 1, 'Put Tail Protection'),
        legFromRow(rowAt(0), 'SELL', 'PE', 1, 'Short ATM Put'),
        legFromRow(rowAt(0), 'SELL', 'CE', 1, 'Short ATM Call'),
        legFromRow(rowAt(3), 'BUY', 'CE', 1, 'Call Tail Protection'),
      ],
    },
    {
      id: 'jade_lizard',
      name: 'Jade Lizard Hedge',
      outlook: 'BULLISH',
      category: 'Zero-Upside-Risk Credit',
      description: 'Sell OTM Put + Sell Bear Call Credit Spread; no upside risk if total credit exceeds call spread width.',
      buildLegs: () => [
        legFromRow(rowAt(-2), 'SELL', 'PE', 1, 'Short OTM Put'),
        legFromRow(rowAt(1), 'SELL', 'CE', 1, 'Short OTM Call'),
        legFromRow(rowAt(3), 'BUY', 'CE', 1, 'Upside Call Protection'),
      ],
    },
    {
      id: 'long_call_butterfly',
      name: 'Long Call Butterfly',
      outlook: 'NEUTRAL',
      category: 'Low-Margin Target Pin Hedge',
      description: 'Buy 1 ITM Call + Sell 2 OTM Calls + Buy 1 Far Call for ultra-low risk pinned near target.',
      buildLegs: () => [
        legFromRow(rowAt(-2), 'BUY', 'CE', 1, 'Lower Long Call'),
        legFromRow(rowAt(0), 'SELL', 'CE', 2, 'Short 2x ATM Calls'),
        legFromRow(rowAt(2), 'BUY', 'CE', 1, 'Upper Wing Call'),
      ],
    },
    {
      id: 'long_straddle',
      name: 'Long Straddle',
      outlook: 'VOLATILE',
      category: 'Breakout / Event Hedge',
      description: 'Buy ATM Call + Buy ATM Put to profit from a sharp breakout in either direction with strict debit risk.',
      buildLegs: () => [
        legFromRow(rowAt(0), 'BUY', 'CE', 1, 'Long ATM Call'),
        legFromRow(rowAt(0), 'BUY', 'PE', 1, 'Long ATM Put'),
      ],
    },
    {
      id: 'long_strangle',
      name: 'Long Strangle',
      outlook: 'VOLATILE',
      category: 'Low-Cost Breakout Hedge',
      description: 'Buy OTM Call + Buy OTM Put for lower debit cost ahead of RBI policy, earnings, or expiry spikes.',
      buildLegs: () => [
        legFromRow(rowAt(2), 'BUY', 'CE', 1, 'Long OTM Call'),
        legFromRow(rowAt(-2), 'BUY', 'PE', 1, 'Long OTM Put'),
      ],
    },
  ];

  const hasCalendarPair =
    Boolean(nextExpiry) && nextExpiry !== expiry && Array.isArray(nextExpiryStrikes) && nextExpiryStrikes.length >= 3;
  const farRowAt = (offsetSteps) =>
    pickNearestStrikeRow(nextExpiryStrikes, atm + offsetSteps * step);

  if (hasCalendarPair) {
    defs.push(
      {
        id: 'call_calendar_spread',
        name: 'Call Calendar Spread',
        outlook: 'NEUTRAL',
        category: 'Multi-Expiry Time-Decay Hedge',
        description: `Sell Near ATM Call (${expiry}) + Buy Far ATM Call (${nextExpiry}) to profit from faster near-term theta decay.`,
        buildLegs: () => [
          legFromRow(rowAt(0), 'SELL', 'CE', 1, `Short Near ATM Call (${expiry})`, expiry),
          legFromRow(farRowAt(0), 'BUY', 'CE', 1, `Long Far ATM Call (${nextExpiry})`, nextExpiry),
        ],
      },
      {
        id: 'put_calendar_spread',
        name: 'Put Calendar Spread',
        outlook: 'NEUTRAL',
        category: 'Multi-Expiry Time-Decay Hedge',
        description: `Sell Near ATM Put (${expiry}) + Buy Far ATM Put (${nextExpiry}) to capture near-weekly theta while hedged long.`,
        buildLegs: () => [
          legFromRow(rowAt(0), 'SELL', 'PE', 1, `Short Near ATM Put (${expiry})`, expiry),
          legFromRow(farRowAt(0), 'BUY', 'PE', 1, `Long Far ATM Put (${nextExpiry})`, nextExpiry),
        ],
      }
    );
  }

  return defs.map((def) => {
    const rawLegs = def.buildLegs();
    const evaluated = analyzeCustomOptionStrategy({
      symbol,
      spotPrice,
      lotSize,
      expiry,
      vixValue,
      stepHint: step,
      legs: rawLegs,
    });
    return {
      id: def.id,
      name: def.name,
      outlook: def.outlook,
      category: def.category,
      description: def.description,
      legs: evaluated.legs,
      summary: evaluated.summary,
      payoffCurve: evaluated.payoffCurve,
      scenarioMatrix: evaluated.scenarioMatrix,
    };
  });
}

/**
 * Loads live Option Chain, Spot Price, IV/VIX & Predefined Hedging Strategies for
 * any NSE/BSE Index, F&O Stock, OR MCX Commodity script.
 */
export async function getStrategyBuilderChain({
  symbol = 'NIFTY',
  expiry = '',
  includeSecondaryExpiry = true,
  accessToken = '',
  fetchImpl = fetch,
}) {
  const cleanRaw = String(symbol || 'NIFTY').trim().toUpperCase();
  const idxCfg = OI_INDEX_CONFIGS.find((c) => c.symbol === cleanRaw);
  const mcxCfg = resolveMcxCommodityConfig(cleanRaw);

  let resolvedSymbol = idxCfg?.symbol || mcxCfg?.symbol || cleanRaw;
  let publicSlug = idxCfg?.publicSlug || mcxCfg?.publicSlug || null;
  let label = idxCfg?.label || mcxCfg?.label || resolvedSymbol;
  let exchange = idxCfg?.exchange || mcxCfg?.exchange || 'NSE';
  let stepHint = idxCfg?.stepHint || mcxCfg?.stepHint;

  if (!publicSlug) {
    // Check Groww Search first for both F&O Stocks and dynamic MCX Underlyings/Option Chains
    try {
      const sRes = await fetchImpl(
        `https://groww.in/v1/api/search/v3/query/global/st_p_query?page=0&query=${encodeURIComponent(
          cleanRaw
        )}&size=8&web=true`,
        { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, signal: AbortSignal.timeout(6000) }
      );
      if (sRes.ok) {
        const sJson = await sRes.json();
        const items = sJson?.data?.content || [];
        const mcxHit = items.find(
          (x) =>
            String(x.exchange || '').toUpperCase() === 'MCX' &&
            (x.entity_type === 'OPTION_CHAIN' || x.entity_type === 'Underlying') &&
            x.search_id
        );
        if (mcxHit) {
          exchange = 'MCX';
          publicSlug = mcxHit.search_id;
          resolvedSymbol = String(mcxHit.id || cleanRaw).replace(/^MCX_/, '').toUpperCase();
          label = `${mcxHit.title || resolvedSymbol} (MCX)`;
        }
      }
    } catch {
      // Fallback cleanly to NSE/BSE instrument resolution
    }

    if (!publicSlug) {
      const resolved = await resolveInstrument(cleanRaw, fetchImpl);
      resolvedSymbol = resolved.symbol || cleanRaw;
      publicSlug = resolved.publicSlug;
      label = resolved.label || resolvedSymbol;
      exchange = resolved.exchange || 'NSE';
    }
  }

  const isMcx = exchange === 'MCX' || String(publicSlug || '').startsWith('mcx_');

  const [ocSettled, vixSettled] = await Promise.allSettled([
    getOptionChainForInstrument({
      symbol: resolvedSymbol,
      label,
      exchange,
      publicSlug,
      stepHint,
      expiry,
      accessToken,
      fetchImpl,
    }),
    isMcx ? Promise.resolve(null) : fetchIndiaVix(fetchImpl),
  ]);

  const optionChain = ocSettled.status === 'fulfilled' ? ocSettled.value : null;
  const vix = isMcx
    ? {
        value: optionChain?.impliedVolPct ?? mcxCfg?.defaultIvPct ?? 35,
        regime: 'MCX IMPLIED VOLATILITY',
        change: 0,
        changePct: 0,
      }
    : vixSettled.status === 'fulfilled' && vixSettled.value
      ? vixSettled.value
      : { value: 15, regime: 'NORMAL', change: 0, changePct: 0 };

  if (!optionChain || !optionChain.allStrikes?.length) {
    throw new Error(
      `Live Option Chain unavailable for ${resolvedSymbol}. Try NIFTY, BANKNIFTY, SENSEX, RELIANCE, CRUDEOIL, NATURALGAS, GOLD, SILVER, COPPER, or ZINC.`
    );
  }

  const allStrikes = optionChain.allStrikes;
  const stepSize = inferStep(allStrikes, optionChain.spotPrice);
  const atmStrike = optionChain.levels?.atmStrike || roundStep(optionChain.spotPrice, stepSize);
  const atmIdx = allStrikes.findIndex((r) => Number(r.strike) === Number(atmStrike));
  const chainWindow =
    atmIdx >= 0
      ? allStrikes.slice(Math.max(0, atmIdx - 12), Math.min(allStrikes.length, atmIdx + 13))
      : allStrikes.slice(0, 25);

  const expiryDates = optionChain.expiryDates || [optionChain.expiry];
  const chainsByExpiry = {
    [optionChain.expiry]: {
      expiry: optionChain.expiry,
      atmStrike,
      lotSize: optionChain.lotSize,
      strikes: chainWindow,
    },
  };

  let nextExp = null;
  let nextExpiryStrikes = [];
  if (includeSecondaryExpiry) {
    nextExp = expiryDates.find((d) => d && d !== optionChain.expiry) || null;
    if (nextExp) {
      try {
        const nextOc = await getOptionChainForInstrument({
          symbol: resolvedSymbol,
          label,
          exchange,
          publicSlug,
          stepHint,
          expiry: nextExp,
          accessToken,
          fetchImpl,
        });
        if (nextOc?.allStrikes?.length && nextOc.expiry === nextExp) {
          const nextAtm = nextOc.levels?.atmStrike || atmStrike;
          const nIdx = nextOc.allStrikes.findIndex((r) => Number(r.strike) === Number(nextAtm));
          const nWin =
            nIdx >= 0
              ? nextOc.allStrikes.slice(
                  Math.max(0, nIdx - 12),
                  Math.min(nextOc.allStrikes.length, nIdx + 13)
                )
              : nextOc.allStrikes.slice(0, 25);
          nextExpiryStrikes = nextOc.allStrikes;
          chainsByExpiry[nextExp] = {
            expiry: nextExp,
            atmStrike: nextAtm,
            lotSize: nextOc.lotSize,
            strikes: nWin,
          };
        }
      } catch {
        // Non-fatal: per-leg expiry dropdown still fetches on demand
      }
    }
  }

  const presets = buildPredefinedStrategiesCatalog({
    symbol: resolvedSymbol,
    spotPrice: optionChain.spotPrice,
    lotSize: optionChain.lotSize,
    expiry: optionChain.expiry,
    vixValue: vix?.value ?? 15,
    allStrikes,
    nextExpiry: nextExp,
    nextExpiryStrikes,
  });

  return {
    generatedAt: new Date().toISOString(),
    symbol: resolvedSymbol,
    label,
    exchange,
    segment: isMcx ? 'COMMODITY' : 'FNO',
    assetClass: isMcx ? 'MCX_COMMODITY' : idxCfg ? 'INDEX_FNO' : 'STOCK_FNO',
    expiry: optionChain.expiry,
    expiryDates,
    lotSize: optionChain.lotSize,
    spotPrice: optionChain.spotPrice,
    atmStrike,
    atmStraddle: optionChain.levels?.atmStraddle ?? 0,
    pcr: optionChain.pcr,
    oiSentiment: optionChain.oiSentiment,
    levels: optionChain.levels,
    vix,
    ivSource: isMcx ? 'MCX Option Chain ATM IV' : 'India VIX',
    stepSize,
    strikes: chainWindow,
    chainsByExpiry,
    mcxScriptsCatalog: MCX_COMMODITY_CONFIGS.map((c) => ({ symbol: c.symbol, label: c.label })),
    predefinedStrategies: presets,
  };
}
