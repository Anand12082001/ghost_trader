import path from 'node:path';
import { config } from '../config/env.js';
import { analyzeSwingStructure, calculateAllPivots } from './marketChatbotService.js';
import { OI_INDEX_CONFIGS, getOptionChainForInstrument } from './optionChainService.js';
import { fetchIndiaVix, fetchNiftyIndicatorCandles } from './publicMarketFeed.js';
import {
  composeWeightedNiftyBias,
  getBuySellBias,
  loadSavedSheetData,
} from './sheetBiasService.js';
import {
  calcAtrSeries,
  calcEmaSeries,
  calcIntradayVwap,
  calcMacd,
  calcRsi,
  calcSupertrend,
} from './technicalIndicators.js';

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function roundStep(price, step = 50) {
  if (!Number.isFinite(price) || price <= 0) return 0;
  return Math.round(price / step) * step;
}

function formatInr(n) {
  if (!Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function pickStrikeRow(allStrikes = [], targetStrike, avoidStrikes = []) {
  if (!allStrikes.length) return null;
  const avoidSet = new Set(avoidStrikes.map((x) => Number(x)));
  const pool = allStrikes.filter((r) => !avoidSet.has(Number(r.strike)));
  const candidates = pool.length ? pool : allStrikes;

  let best = candidates[0];
  let minDiff = Math.abs(Number(best.strike) - Number(targetStrike));
  for (const row of candidates) {
    const diff = Math.abs(Number(row.strike) - Number(targetStrike));
    if (diff < minDiff) {
      minDiff = diff;
      best = row;
    }
  }
  return best;
}

/**
 * Evaluates exact expiry PnL per lot across any list of hedged option legs.
 */
export function evalStrategyPayoffAtExpiry(spot, legs = [], lotSize = 65) {
  let pnlPerUnit = 0;
  for (const leg of legs) {
    const k = Number(leg.strike);
    const ltp = Number(leg.ltp || 0);
    const intrinsic = leg.optionType === 'CE' ? Math.max(0, spot - k) : Math.max(0, k - spot);
    const legPnl = leg.action === 'BUY' ? intrinsic - ltp : ltp - intrinsic;
    pnlPerUnit += legPnl;
  }
  return {
    spot: round2(spot),
    pnlPerUnit: round2(pnlPerUnit),
    pnlPerLot: round2(pnlPerUnit * lotSize),
  };
}

function computeStrategyPayoffSummary(legs = [], spotPrice = 25600, lotSize = 65) {
  const strikes = legs.map((l) => Number(l.strike)).filter(Number.isFinite);
  const minK = strikes.length ? Math.min(...strikes) : spotPrice - 200;
  const maxK = strikes.length ? Math.max(...strikes) : spotPrice + 200;

  // Net premium flow: +ve = Net Credit received, -ve = Net Debit paid
  const netCashPerUnit = legs.reduce(
    (sum, l) => sum + (l.action === 'SELL' ? Number(l.ltp || 0) : -Number(l.ltp || 0)),
    0
  );
  const isCredit = netCashPerUnit >= 0;

  // Piecewise-linear vertices + wings strictly determine global Max Profit, Max Loss, and Breakevens
  const criticalSpots = Array.from(
    new Set([minK - 1000, minK - 300, ...strikes, maxK + 300, maxK + 1000])
  ).sort((a, b) => a - b);

  const criticalEval = criticalSpots.map((s) => evalStrategyPayoffAtExpiry(s, legs, lotSize));
  const maxProfitPts = Math.max(...criticalEval.map((e) => e.pnlPerUnit));
  const minPnlPts = Math.min(...criticalEval.map((e) => e.pnlPerUnit));
  const maxLossPts = minPnlPts < 0 ? Math.abs(minPnlPts) : 0;

  // Find expiry breakevens between consecutive vertices around strikes
  const scanStart = Math.floor((minK - 350) / 5) * 5;
  const scanEnd = Math.ceil((maxK + 350) / 5) * 5;
  const breakevens = [];
  let prevPt = null;
  for (let s = scanStart; s <= scanEnd; s += 5) {
    const cur = evalStrategyPayoffAtExpiry(s, legs, lotSize);
    if (prevPt) {
      if ((prevPt.pnlPerUnit < 0 && cur.pnlPerUnit >= 0) || (prevPt.pnlPerUnit > 0 && cur.pnlPerUnit <= 0)) {
        const denom = cur.pnlPerUnit - prevPt.pnlPerUnit;
        const frac = denom !== 0 ? Math.abs(prevPt.pnlPerUnit / denom) : 0;
        const be = Math.round(prevPt.spot + frac * (cur.spot - prevPt.spot));
        if (!breakevens.length || Math.abs(be - breakevens[breakevens.length - 1]) > 15) {
          breakevens.push(be);
        }
      }
    }
    prevPt = cur;
  }

  // Smooth chart curve centered on spot (+/- 500 pts)
  const baseSpot = roundStep(spotPrice, 50);
  const curve = [];
  for (let offset = -500; offset <= 500; offset += 50) {
    curve.push(evalStrategyPayoffAtExpiry(baseSpot + offset, legs, lotSize));
  }

  const rr = maxLossPts > 0 ? round2(maxProfitPts / maxLossPts) : 1;

  return {
    netType: isCredit ? 'NET CREDIT' : 'NET DEBIT',
    netPremiumPerUnit: round2(Math.abs(netCashPerUnit)),
    netPremiumPerLot: round2(Math.abs(netCashPerUnit) * lotSize),
    maxProfitPts: round2(maxProfitPts),
    maxProfitPerLot: round2(maxProfitPts * lotSize),
    maxLossPts: round2(maxLossPts),
    maxLossPerLot: round2(maxLossPts * lotSize),
    riskReward: `1 : ${rr}`,
    breakevens,
    curve,
  };
}

function makeLeg({ row, action, role, optionType, expiry, lotSize }) {
  const isCall = optionType === 'CE';
  return {
    action,
    role,
    strike: Number(row.strike),
    optionType,
    expiry,
    qtyPerLot: lotSize,
    ltp: round2(isCall ? row.ceLtp : row.peLtp),
    oi: Number(isCall ? row.ceOi : row.peOi),
    oiChange: Number((isCall ? row.ceOiChange : row.peOiChange) ?? 0),
  };
}

function buildBearCallSpread({ allStrikes, atmStrike, expiry, lotSize, spot, vix, pivots, oiLevels, biasPctText, structureText, whyOverride }) {
  const shortRow = pickStrikeRow(allStrikes, roundStep(Math.max(spot, atmStrike), 50));
  const hedgeRow = pickStrikeRow(allStrikes, Number(shortRow.strike) + 200, [shortRow.strike]);
  const legs = [
    makeLeg({ row: shortRow, action: 'SELL', role: 'Core Short Call (Income)', optionType: 'CE', expiry, lotSize }),
    makeLeg({ row: hedgeRow, action: 'BUY', role: 'Protective Upside Wing (Hedge)', optionType: 'CE', expiry, lotSize }),
  ];
  const payoff = computeStrategyPayoffSummary(legs, spot, lotSize);
  const resWall = oiLevels?.resistance || pivots?.classic?.r1 || Number(shortRow.strike) + 100;
  const supTarget = pivots?.classic?.s1 || oiLevels?.support || spot - 150;

  return {
    id: 'bear_call_spread',
    name: 'Bear Call Credit Spread (Hedged)',
    category: 'CREDIT HEDGE (Defined-Risk Income)',
    biasAlignment: 'BEARISH',
    conviction: vix?.value >= 15 ? 'HIGH' : 'MODERATE',
    whyThisStrategy:
      whyOverride ||
      `${biasPctText} combined with ${structureText} favors selling upside calls (${shortRow.strike} CE) while capping gap-up risk with a protective ${hedgeRow.strike} CE wing (${vix?.value ? `India VIX ${vix.value}` : 'defined risk'}).`,
    legs,
    payoff,
    managementRules: {
      entryRule: `Deploy when NIFTY Spot trades below ${formatInr(pivots?.classic?.r1 || shortRow.strike)} / VWAP.`,
      stopLossRule: `Exit or roll hedge if 15m candle closes above ${formatInr(pivots?.classic?.r1 || hedgeRow.strike)} (max loss capped at ₹${payoff.maxLossPerLot.toLocaleString('en-IN')}/lot).`,
      profitTargetRule: `Trail for full premium decay toward ${formatInr(supTarget)} support or book at 60–70% of max credit (₹${payoff.maxProfitPerLot.toLocaleString('en-IN')}/lot).`,
      adjustmentHint: `If Spot drops swiftly below ${formatInr(supTarget)}, lock gains or sell an OTM Put Spread (turning into an Iron Condor). Resistance ceiling: ${formatInr(resWall)}.`,
    },
  };
}

function buildBearPutSpread({ allStrikes, atmStrike, expiry, lotSize, spot, vix, pivots, oiLevels, biasPctText, structureText }) {
  const longRow = pickStrikeRow(allStrikes, roundStep(spot + 50, 50));
  const hedgeRow = pickStrikeRow(allStrikes, Number(longRow.strike) - 200, [longRow.strike]);
  const legs = [
    makeLeg({ row: longRow, action: 'BUY', role: 'Directional Bearish Put', optionType: 'PE', expiry, lotSize }),
    makeLeg({ row: hedgeRow, action: 'SELL', role: 'Theta-Offset Hedge Put', optionType: 'PE', expiry, lotSize }),
  ];
  const payoff = computeStrategyPayoffSummary(legs, spot, lotSize);
  const stopSpot = pivots?.classic?.r1 || pivots?.cpr?.tc || spot + 120;
  const tgtSpot = oiLevels?.support || pivots?.classic?.s2 || hedgeRow.strike;

  return {
    id: 'bear_put_spread',
    name: 'Bear Put Debit Spread (Hedged)',
    category: 'DEBIT HEDGE (Momentum + Low Theta)',
    biasAlignment: 'BEARISH',
    conviction: 'HIGH',
    whyThisStrategy: `${biasPctText} and ${structureText} point to downside momentum. Buying ${longRow.strike} PE funded by shorting ${hedgeRow.strike} PE slashes option cost and shields against theta decay${vix?.value ? ` at India VIX ${vix.value}` : ''}.`,
    legs,
    payoff,
    managementRules: {
      entryRule: `Enter on 15m breakdown or rejection near ${formatInr(pivots?.classic?.pivot || spot)}.`,
      stopLossRule: `Close spread if NIFTY reclaims 15m close above ${formatInr(stopSpot)} (max debit risk ₹${payoff.maxLossPerLot.toLocaleString('en-IN')}/lot).`,
      profitTargetRule: `Scale out 50% near ${formatInr(pivots?.classic?.s1 || hedgeRow.strike)} and trail remainder toward ${formatInr(tgtSpot)}.`,
      adjustmentHint: `If VIX spikes suddenly, shorting ${hedgeRow.strike} PE protects gains while keeping defined risk.`,
    },
  };
}

function buildBullPutSpread({ allStrikes, atmStrike, expiry, lotSize, spot, vix, pivots, oiLevels, biasPctText, structureText, whyOverride }) {
  const shortRow = pickStrikeRow(allStrikes, roundStep(Math.min(spot, atmStrike), 50));
  const hedgeRow = pickStrikeRow(allStrikes, Number(shortRow.strike) - 200, [shortRow.strike]);
  const legs = [
    makeLeg({ row: shortRow, action: 'SELL', role: 'Core Short Put (Income)', optionType: 'PE', expiry, lotSize }),
    makeLeg({ row: hedgeRow, action: 'BUY', role: 'Protective Downside Wing (Hedge)', optionType: 'PE', expiry, lotSize }),
  ];
  const payoff = computeStrategyPayoffSummary(legs, spot, lotSize);
  const supFloor = oiLevels?.support || pivots?.classic?.s1 || Number(shortRow.strike) - 100;
  const resTarget = pivots?.classic?.r1 || oiLevels?.resistance || spot + 150;

  return {
    id: 'bull_put_spread',
    name: 'Bull Put Credit Spread (Hedged)',
    category: 'CREDIT HEDGE (Defined-Risk Income)',
    biasAlignment: 'BULLISH',
    conviction: vix?.value >= 15 ? 'HIGH' : 'MODERATE',
    whyThisStrategy:
      whyOverride ||
      `${biasPctText} supported by ${structureText} favors selling Put premium at ${shortRow.strike} PE with an automatic ${hedgeRow.strike} PE tail-risk hedge.`,
    legs,
    payoff,
    managementRules: {
      entryRule: `Deploy while NIFTY holds above ${formatInr(pivots?.classic?.s1 || shortRow.strike)} support / VWAP.`,
      stopLossRule: `Exit or adjust if 15m candle closes below ${formatInr(pivots?.classic?.s1 || hedgeRow.strike)} (max loss strictly capped at ₹${payoff.maxLossPerLot.toLocaleString('en-IN')}/lot).`,
      profitTargetRule: `Collect theta decay as NIFTY moves toward ${formatInr(resTarget)} or close at 60–70% max profit.`,
      adjustmentHint: `If Spot stalls under ${formatInr(resTarget)}, sell an OTM Call Spread above resistance to convert into an Iron Condor. Support floor: ${formatInr(supFloor)}.`,
    },
  };
}

function buildBullCallSpread({ allStrikes, atmStrike, expiry, lotSize, spot, vix, pivots, oiLevels, biasPctText, structureText }) {
  const longRow = pickStrikeRow(allStrikes, roundStep(spot - 50, 50));
  const hedgeRow = pickStrikeRow(allStrikes, Number(longRow.strike) + 200, [longRow.strike]);
  const legs = [
    makeLeg({ row: longRow, action: 'BUY', role: 'Directional Bullish Call', optionType: 'CE', expiry, lotSize }),
    makeLeg({ row: hedgeRow, action: 'SELL', role: 'Theta-Offset Hedge Call', optionType: 'CE', expiry, lotSize }),
  ];
  const payoff = computeStrategyPayoffSummary(legs, spot, lotSize);
  const stopSpot = pivots?.classic?.s1 || pivots?.cpr?.bc || spot - 120;
  const tgtSpot = oiLevels?.resistance || pivots?.classic?.r2 || hedgeRow.strike;

  return {
    id: 'bull_call_spread',
    name: 'Bull Call Debit Spread (Hedged)',
    category: 'DEBIT HEDGE (Momentum + Low Theta)',
    biasAlignment: 'BULLISH',
    conviction: 'HIGH',
    whyThisStrategy: `${biasPctText} aligned with ${structureText} supports defined-risk upside capture via ${longRow.strike} CE, hedged by selling ${hedgeRow.strike} CE to lower capital outlay.`,
    legs,
    payoff,
    managementRules: {
      entryRule: `Enter on pullback holding VWAP / ${formatInr(pivots?.classic?.pivot || spot)} or breakout above R1.`,
      stopLossRule: `Exit if 15m candle closes below ${formatInr(stopSpot)} (max debit capped at ₹${payoff.maxLossPerLot.toLocaleString('en-IN')}/lot).`,
      profitTargetRule: `Take partial profit near ${formatInr(pivots?.classic?.r1 || hedgeRow.strike)} and target ${formatInr(tgtSpot)}.`,
      adjustmentHint: `Do not hold unhedged past ${formatInr(hedgeRow.strike)}; selling the higher Call reduces IV crush impact.`,
    },
  };
}

function buildIronCondor({ allStrikes, atmStrike, expiry, lotSize, spot, vix, pivots, oiLevels, atmStraddle, biasPctText, structureText }) {
  const halfMove = Math.max(150, roundStep(Number(atmStraddle || 200) * 0.75, 50));
  const rawShortPe = roundStep(Math.max(spot - halfMove, oiLevels?.support ? Math.min(oiLevels.support, spot - 100) : spot - halfMove), 50);
  const rawShortCe = roundStep(Math.min(spot + halfMove, oiLevels?.resistance ? Math.max(oiLevels.resistance, spot + 100) : spot + halfMove), 50);

  const shortPeRow = pickStrikeRow(allStrikes, rawShortPe);
  const longPeRow = pickStrikeRow(allStrikes, Number(shortPeRow.strike) - 200, [shortPeRow.strike]);
  const shortCeRow = pickStrikeRow(allStrikes, rawShortCe, [shortPeRow.strike, longPeRow.strike]);
  const longCeRow = pickStrikeRow(allStrikes, Number(shortCeRow.strike) + 200, [
    shortPeRow.strike,
    longPeRow.strike,
    shortCeRow.strike,
  ]);

  const legs = [
    makeLeg({ row: shortPeRow, action: 'SELL', role: 'Short Put Support Wall', optionType: 'PE', expiry, lotSize }),
    makeLeg({ row: longPeRow, action: 'BUY', role: 'Put Downside Tail Hedge', optionType: 'PE', expiry, lotSize }),
    makeLeg({ row: shortCeRow, action: 'SELL', role: 'Short Call Resistance Wall', optionType: 'CE', expiry, lotSize }),
    makeLeg({ row: longCeRow, action: 'BUY', role: 'Call Upside Tail Hedge', optionType: 'CE', expiry, lotSize }),
  ];
  const payoff = computeStrategyPayoffSummary(legs, spot, lotSize);

  return {
    id: 'iron_condor',
    name: 'Defined-Risk Iron Condor (4-Leg Hedge)',
    category: 'NEUTRAL HEDGE (Range & Theta Capture)',
    biasAlignment: 'NEUTRAL / RANGE-BOUND',
    conviction: vix?.value >= 13.5 ? 'HIGH' : 'MODERATE',
    whyThisStrategy: `Mixed or range-bound signals (${biasPctText}) and ${structureText} favor collecting both Put (${shortPeRow.strike}) and Call (${shortCeRow.strike}) time value inside Max Pain ${formatInr(oiLevels?.maxPain || spot)}, fully hedged by ±200 wings.`,
    legs,
    payoff,
    managementRules: {
      entryRule: `Enter when Spot stays inside ${formatInr(shortPeRow.strike)} – ${formatInr(shortCeRow.strike)} range.`,
      stopLossRule: `Exit or roll tested side if 15m candle breaks ${formatInr(payoff.breakevens[0] || shortPeRow.strike)} (down) or ${formatInr(payoff.breakevens[1] || shortCeRow.strike)} (up).`,
      profitTargetRule: `Target 50–65% of Net Credit (₹${Math.round(payoff.maxProfitPerLot * 0.6).toLocaleString('en-IN')}/lot) on quiet theta sessions.`,
      adjustmentHint: `Roll the untested spread closer to Spot to harvest extra credit if Spot approaches one wing (${vix?.regime || 'Volatility Check'}).`,
    },
  };
}

/**
 * Pure strategy synthesizer given Final NIFTY Bias, VIX, technical structure/pivots & option chain.
 */
export function buildNiftyHedgeStrategy({
  niftyBias,
  vix = null,
  spotPrice = 0,
  intradayStructure = null,
  dailyStructure = null,
  pivots = null,
  indicators = null,
  optionChain = null,
}) {
  const allStrikes = optionChain?.allStrikes || optionChain?.nearStrikes || [];
  const spot = Number(spotPrice || optionChain?.spotPrice || 25600);
  const expiry = optionChain?.expiry || 'Near Expiry';
  const lotSize = Number(optionChain?.lotSize || 65);
  const atmStrike = optionChain?.levels?.atmStrike || roundStep(spot, 50);
  const atmStraddle = optionChain?.levels?.atmStraddle || 0;
  const oiLevels = optionChain?.levels || {};

  const sellPct = Number(niftyBias?.sellPct ?? 0);
  const buyPct = Number(niftyBias?.buyPct ?? 0);
  const diff = Number((buyPct - sellPct).toFixed(2));
  const dominant = Math.abs(diff) < 0.01 ? 'BALANCED' : diff > 0 ? 'BUY' : 'SELL';
  const leadPct = Math.abs(diff);

  const biasPctText = `Final NIFTY Bias (${sellPct.toFixed(1)}% SELL vs ${buyPct.toFixed(1)}% BUY)`;
  const trendPart = [
    dailyStructure?.trend ? `1D ${dailyStructure.trend}` : null,
    intradayStructure?.trend ? `15m ${intradayStructure.trend}` : null,
    indicators?.supertrendTrend === 1
      ? 'Supertrend BUY'
      : indicators?.supertrendTrend === -1
        ? 'Supertrend SELL'
        : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const structureText = trendPart || 'live technical structure';

  const vixVal = Number(vix?.value ?? 15);
  const highOrElevIv = vixVal >= 14.5;

  let regimeLabel = 'RANGE-BOUND / CONSOLIDATION';
  if (dominant === 'SELL' && leadPct >= 20) regimeLabel = `STRONG BEARISH (${vix?.regime || 'Live Vol'})`;
  else if (dominant === 'SELL' && leadPct >= 6) regimeLabel = `MODERATE BEARISH (${vix?.regime || 'Live Vol'})`;
  else if (dominant === 'BUY' && leadPct >= 20) regimeLabel = `STRONG BULLISH (${vix?.regime || 'Live Vol'})`;
  else if (dominant === 'BUY' && leadPct >= 6) regimeLabel = `MODERATE BULLISH (${vix?.regime || 'Live Vol'})`;
  else regimeLabel = `BALANCED / RANGE-BOUND (${vix?.regime || 'Live Vol'})`;

  let primaryStrategy = null;
  let alternateStrategy = null;

  if (allStrikes.length >= 2) {
    if (dominant === 'SELL' && leadPct >= 6) {
      if (highOrElevIv) {
        primaryStrategy = buildBearCallSpread({
          allStrikes,
          atmStrike,
          expiry,
          lotSize,
          spot,
          vix,
          pivots,
          oiLevels,
          biasPctText,
          structureText,
        });
        alternateStrategy = buildBearPutSpread({
          allStrikes,
          atmStrike,
          expiry,
          lotSize,
          spot,
          vix,
          pivots,
          oiLevels,
          biasPctText,
          structureText,
        });
      } else {
        primaryStrategy = buildBearPutSpread({
          allStrikes,
          atmStrike,
          expiry,
          lotSize,
          spot,
          vix,
          pivots,
          oiLevels,
          biasPctText,
          structureText,
        });
        alternateStrategy = buildBearCallSpread({
          allStrikes,
          atmStrike,
          expiry,
          lotSize,
          spot,
          vix,
          pivots,
          oiLevels,
          biasPctText,
          structureText,
        });
      }
    } else if (dominant === 'BUY' && leadPct >= 6) {
      if (highOrElevIv) {
        primaryStrategy = buildBullPutSpread({
          allStrikes,
          atmStrike,
          expiry,
          lotSize,
          spot,
          vix,
          pivots,
          oiLevels,
          biasPctText,
          structureText,
        });
        alternateStrategy = buildBullCallSpread({
          allStrikes,
          atmStrike,
          expiry,
          lotSize,
          spot,
          vix,
          pivots,
          oiLevels,
          biasPctText,
          structureText,
        });
      } else {
        primaryStrategy = buildBullCallSpread({
          allStrikes,
          atmStrike,
          expiry,
          lotSize,
          spot,
          vix,
          pivots,
          oiLevels,
          biasPctText,
          structureText,
        });
        alternateStrategy = buildBullPutSpread({
          allStrikes,
          atmStrike,
          expiry,
          lotSize,
          spot,
          vix,
          pivots,
          oiLevels,
          biasPctText,
          structureText,
        });
      }
    } else {
      primaryStrategy = buildIronCondor({
        allStrikes,
        atmStrike,
        expiry,
        lotSize,
        spot,
        vix,
        pivots,
        oiLevels,
        atmStraddle,
        biasPctText,
        structureText,
      });
      alternateStrategy =
        dominant === 'SELL'
          ? buildBearCallSpread({
              allStrikes,
              atmStrike,
              expiry,
              lotSize,
              spot,
              vix,
              pivots,
              oiLevels,
              biasPctText,
              structureText,
              whyOverride: `Directional fallback if Spot loses ${formatInr(pivots?.classic?.s1 || spot - 100)} support: defined-risk Bear Call Credit Spread.`,
            })
          : buildBullPutSpread({
              allStrikes,
              atmStrike,
              expiry,
              lotSize,
              spot,
              vix,
              pivots,
              oiLevels,
              biasPctText,
              structureText,
              whyOverride: `Directional fallback if Spot breaks above ${formatInr(pivots?.classic?.r1 || spot + 100)} resistance: defined-risk Bull Put Credit Spread.`,
            });
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    regimeLabel,
    inputs: {
      niftyBias: {
        sellPct,
        buyPct,
        dominant,
        leadPct,
      },
      spotPrice: round2(spot),
      expiry,
      lotSize,
      pcr: optionChain?.pcr ?? null,
      maxPain: oiLevels?.maxPain ?? null,
      atmStrike,
      atmStraddle: round2(atmStraddle),
      vix: vix || { value: null, regime: 'UNAVAILABLE', change: 0, changePct: 0 },
      structure: {
        dailyTrend: dailyStructure?.trend || '—',
        intradayTrend: intradayStructure?.trend || '—',
        bos: intradayStructure?.bos || '—',
        lastSwingHigh: intradayStructure?.lastSwingHigh ?? null,
        lastSwingLow: intradayStructure?.lastSwingLow ?? null,
      },
      trendMetrics: {
        supertrend: indicators?.supertrend ?? null,
        supertrendTrend: indicators?.supertrendTrend ?? null,
        vwap: indicators?.vwap ?? null,
        rsi14: indicators?.rsi14 ?? null,
        ema30: indicators?.ema30 ?? null,
        ema100: indicators?.ema100 ?? null,
        atr14: indicators?.atr14 ?? null,
        cprRegime: pivots?.cpr?.regime || '—',
        cprTop: pivots?.cpr?.tc ?? null,
        cprBottom: pivots?.cpr?.bc ?? null,
        pivot: pivots?.classic?.pivot ?? null,
        s1: pivots?.classic?.s1 ?? null,
        r1: pivots?.classic?.r1 ?? null,
        oiSupport: oiLevels?.support ?? null,
        oiResistance: oiLevels?.resistance ?? null,
      },
    },
    primaryStrategy,
    alternateStrategy,
  };
}

/**
 * Fetches live NIFTY Final Bias, Market Structure/Trend, India VIX & Option Chain,
 * then builds the complete defined-risk NIFTY Option Hedging Strategy.
 */
export async function getNiftyHedgingSuggestion({
  accessToken = '',
  indicatorInterval = 15,
  manualSell,
  manualBuy,
  dataFile = config.sheet.dataFile,
  liveFile = path.join(path.dirname(dataFile), 'live-bias-snapshot.json'),
  manualFile = path.join(path.dirname(dataFile), 'manual-bias.json'),
  historyFile = path.join(path.dirname(dataFile), 'bias-history.json'),
  fetchImpl = fetch,
} = {}) {
  const intv = Number(indicatorInterval) === 5 ? 5 : 15;
  const niftyOiCfg = OI_INDEX_CONFIGS.find((c) => c.symbol === 'NIFTY');

  const [biasSettled, candlesSettled, vixSettled, ocSettled] = await Promise.allSettled([
    loadSavedSheetData(liveFile).then((saved) =>
      saved?.weights
        ? saved
        : getBuySellBias({
            refresh: true,
            accessToken,
            indicatorInterval: intv,
            dataFile,
            liveFile,
            manualFile,
            historyFile,
            fetchImpl,
          })
    ),
    fetchNiftyIndicatorCandles(intv, fetchImpl),
    fetchIndiaVix(fetchImpl),
    getOptionChainForInstrument({
      symbol: 'NIFTY',
      label: 'NIFTY 50',
      exchange: 'NSE',
      publicSlug: niftyOiCfg?.publicSlug || 'nifty',
      stepHint: 50,
      accessToken,
      fetchImpl,
    }),
  ]);

  let biasSnapshot = biasSettled.status === 'fulfilled' ? biasSettled.value : null;

  // Apply live manual overrides immediately when slider/input edits are passed in
  if (biasSnapshot?.weights && (manualSell !== undefined || manualBuy !== undefined)) {
    const recomposed = composeWeightedNiftyBias({
      excelRawBias: {
        sellPct: biasSnapshot.weights.excel?.rawSellPct ?? 0,
        buyPct: biasSnapshot.weights.excel?.rawBuyPct ?? 0,
      },
      indicatorsResult: biasSnapshot.weights.indicators,
      manualBias: {
        sellPct: manualSell ?? biasSnapshot.weights.manual?.sellPct ?? 0,
        buyPct: manualBuy ?? biasSnapshot.weights.manual?.buyPct ?? 0,
      },
    });
    biasSnapshot = { ...biasSnapshot, ...recomposed };
  }

  const niftyBias = biasSnapshot?.niftyBias || { sellPct: 0, buyPct: 0, dominant: 'BALANCED', leadPct: 0 };
  const candleData = candlesSettled.status === 'fulfilled' ? candlesSettled.value : null;
  const intradayCandles = candleData?.intradayCandles || [];
  const dailyCandles = candleData?.dailyCandles || [];
  const optionChain = ocSettled.status === 'fulfilled' ? ocSettled.value : null;
  const vix = vixSettled.status === 'fulfilled' ? vixSettled.value : null;

  const spotPrice = Number(
    candleData?.livePrice ||
      optionChain?.spotPrice ||
      biasSnapshot?.weights?.indicators?.livePrice ||
      0
  );

  const closes15m = intradayCandles.map((c) => Number(c[4]));
  const lastIdx = intradayCandles.length - 1;
  const rsi14 = calcRsi(closes15m, 14);
  const ema30 = calcEmaSeries(closes15m, 30)[lastIdx] ?? null;
  const ema100 = calcEmaSeries(closes15m, 100)[lastIdx] ?? null;
  const atr14 = calcAtrSeries(intradayCandles, 14)[lastIdx] ?? null;
  const vwapObj = calcIntradayVwap(intradayCandles);
  const stObj = calcSupertrend(intradayCandles, 10, 3);
  const macdObj = calcMacd(closes15m, 12, 26, 9);

  const indicators = {
    rsi14: rsi14 != null ? round2(rsi14) : null,
    ema30: ema30 != null ? round2(ema30) : null,
    ema100: ema100 != null ? round2(ema100) : null,
    vwap: vwapObj?.value != null ? round2(vwapObj.value) : null,
    supertrend: stObj?.value != null ? round2(stObj.value) : null,
    supertrendTrend: stObj?.trend ?? null,
    macd: macdObj?.macd != null ? round2(macdObj.macd) : null,
    atr14: atr14 != null ? round2(atr14) : null,
  };

  const pivots = calculateAllPivots(dailyCandles, intradayCandles);
  const dailyStructure = analyzeSwingStructure(dailyCandles, spotPrice, 2);
  const intradayStructure = analyzeSwingStructure(intradayCandles, spotPrice, 2);

  return buildNiftyHedgeStrategy({
    niftyBias,
    vix,
    spotPrice,
    intradayStructure,
    dailyStructure,
    pivots,
    indicators,
    optionChain,
  });
}

