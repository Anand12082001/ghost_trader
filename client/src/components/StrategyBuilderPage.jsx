import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Layers,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatINR, formatNumber, formatPct } from '../utils/formatters.js';

const QUICK_UNDERLYINGS = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'SBIN'];

const QUICK_MCX_SCRIPTS = [
  'CRUDEOIL',
  'CRUDEOILM',
  'NATURALGAS',
  'NATGASMINI',
  'GOLD',
  'GOLDM',
  'SILVER',
  'SILVERM',
  'COPPER',
  'ZINC',
];

const OUTLOOK_FILTERS = ['ALL', 'BULLISH', 'BEARISH', 'NEUTRAL', 'VOLATILE'];

function outlookBadgeCls(outlook) {
  const o = String(outlook || '').toUpperCase();
  if (o === 'BULLISH') return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300';
  if (o === 'BEARISH') return 'border-rose-400/40 bg-rose-500/15 text-rose-300';
  if (o === 'VOLATILE') return 'border-amber-400/40 bg-amber-500/15 text-amber-300';
  return 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200';
}

function InteractivePayoffChart({ curve = [], spotPrice = 0, breakevens = [], symbol = 'NIFTY' }) {
  const uid = useId();
  const svgRef = useRef(null);
  const [hoverIdx, setHoverIdx] = useState(null);

  if (!curve.length) {
    return (
      <div className="flex h-64 items-center justify-center rounded-2xl border border-blue-400/15 bg-[#040818] text-xs text-slate-400">
        Add at least 1 option leg or pick a pre-defined hedging strategy to render the interactive payoff chart.
      </div>
    );
  }

  const w = 680;
  const h = 290;
  const padL = 64;
  const padR = 24;
  const padT = 28;
  const padB = 34;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  const spots = curve.map((p) => Number(p.spot));
  const allVals = curve.flatMap((p) => [Number(p.pnlPerLot), Number(p.pnlMidTerm ?? p.pnlPerLot)]);
  const minSpot = Math.min(...spots);
  const maxSpot = Math.max(...spots);
  const minYVal = Math.min(0, ...allVals);
  const maxYVal = Math.max(0, ...allVals);
  const spanY = Math.max(200, maxYVal - minYVal);
  const yPadTop = maxYVal + spanY * 0.14;
  const yPadBot = minYVal - spanY * 0.14;

  const xOf = (s) =>
    maxSpot > minSpot ? padL + ((s - minSpot) / (maxSpot - minSpot)) * innerW : padL + innerW / 2;
  const yOf = (v) => padT + ((yPadTop - v) / Math.max(1, yPadTop - yPadBot)) * innerH;
  const zeroY = yOf(0);

  const linePts = curve.map((p) => `${xOf(p.spot).toFixed(1)},${yOf(p.pnlPerLot).toFixed(1)}`).join(' ');
  const midPts = curve
    .map((p) => `${xOf(p.spot).toFixed(1)},${yOf(p.pnlMidTerm ?? p.pnlPerLot).toFixed(1)}`)
    .join(' ');
  const areaPts = `${xOf(curve[0].spot).toFixed(1)},${zeroY.toFixed(1)} ${linePts} ${xOf(
    curve[curve.length - 1].spot
  ).toFixed(1)},${zeroY.toFixed(1)}`;

  const clipPosId = `sb-pos-${uid}`;
  const clipNegId = `sb-neg-${uid}`;

  const yTicks = [yPadTop * 0.85, yPadTop * 0.42, 0, yPadBot * 0.42, yPadBot * 0.85];
  const xTickIndices = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(f * (curve.length - 1)));

  const handleMouseMove = (e) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * w;
    const clampedX = Math.max(padL, Math.min(w - padR, relX));
    const frac = (clampedX - padL) / Math.max(1, innerW);
    const idx = Math.max(0, Math.min(curve.length - 1, Math.round(frac * (curve.length - 1))));
    setHoverIdx(idx);
  };

  const activePoint = hoverIdx != null ? curve[hoverIdx] : null;
  const activeMovePct =
    activePoint && spotPrice > 0 ? (((activePoint.spot - spotPrice) / spotPrice) * 100).toFixed(2) : null;

  return (
    <div className="rounded-2xl border border-blue-400/20 bg-[#040818] p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-extrabold tracking-wider text-slate-200 uppercase">
            {symbol} Expiry Payoff Chart
          </span>
          <span className="inline-flex items-center gap-1.5 text-[10px] text-cyan-300">
            <span className="h-0.5 w-3.5 bg-cyan-400" />
            At Expiry
          </span>
          <span className="inline-flex items-center gap-1.5 text-[10px] text-violet-300">
            <span className="h-0.5 w-3.5 border-t border-dashed border-violet-400" />
            Mid-DTE Theoretical
          </span>
          <span className="inline-flex items-center gap-1.5 text-[10px] text-amber-300">
            <span className="h-2.5 w-0.5 bg-amber-400" />
            CMP {formatNumber(spotPrice, 2)}
          </span>
        </div>

        {activePoint ? (
          <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-2.5 py-1 text-[10px] font-bold tabular-nums">
            <span className="text-white">
              Spot: {formatNumber(activePoint.spot, 1)} ({Number(activeMovePct) >= 0 ? '+' : ''}
              {activeMovePct}%)
            </span>
            <span className={activePoint.pnlPerLot >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
              Expiry: {activePoint.pnlPerLot >= 0 ? '+' : ''}
              {formatINR(activePoint.pnlPerLot)}
            </span>
            <span className="text-violet-300">
              Mid-DTE: {activePoint.pnlMidTerm >= 0 ? '+' : ''}
              {formatINR(activePoint.pnlMidTerm)}
            </span>
          </div>
        ) : (
          <span className="text-[10px] text-slate-500">Hover chart to inspect Spot &amp; PnL</span>
        )}
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${w} ${h}`}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
        className="w-full cursor-crosshair select-none overflow-visible"
      >
        <defs>
          <clipPath id={clipPosId}>
            <rect x={padL} y={padT} width={innerW} height={Math.max(0, zeroY - padT)} />
          </clipPath>
          <clipPath id={clipNegId}>
            <rect x={padL} y={zeroY} width={innerW} height={Math.max(0, h - padB - zeroY)} />
          </clipPath>
        </defs>

        {/* Horizontal gridlines + Y labels */}
        {yTicks.map((val, idx) => {
          const y = yOf(val);
          const isZero = Math.abs(val) < 1;
          return (
            <g key={idx}>
              <line
                x1={padL}
                y1={y}
                x2={w - padR}
                y2={y}
                stroke={isZero ? 'rgba(226, 232, 240, 0.45)' : 'rgba(51, 65, 85, 0.4)'}
                strokeDasharray={isZero ? '5 4' : '2 4'}
                strokeWidth={isZero ? '1.3' : '0.8'}
              />
              <text
                x={padL - 8}
                y={y + 3}
                textAnchor="end"
                fill={isZero ? '#e2e8f0' : val > 0 ? '#6ee7b7' : '#fda4af'}
                fontSize="9"
                fontWeight="700"
              >
                {val >= 0 ? '+' : '-'}₹{Math.abs(Math.round(val)).toLocaleString('en-IN')}
              </text>
            </g>
          );
        })}

        {/* Profit / Loss Shaded Regions */}
        <polygon points={areaPts} fill="rgba(16, 185, 129, 0.24)" clipPath={`url(#${clipPosId})`} />
        <polygon points={areaPts} fill="rgba(244, 63, 94, 0.24)" clipPath={`url(#${clipNegId})`} />

        {/* Theoretical Mid-DTE dashed curve */}
        <polyline
          points={midPts}
          fill="none"
          stroke="#a78bfa"
          strokeWidth="1.6"
          strokeDasharray="4 4"
          strokeLinejoin="round"
          opacity="0.85"
        />

        {/* Expiry solid payoff curve */}
        <polyline
          points={linePts}
          fill="none"
          stroke="#38bdf8"
          strokeWidth="2.8"
          strokeLinejoin="round"
        />

        {/* Current Spot Marker */}
        {spotPrice >= minSpot && spotPrice <= maxSpot && (
          <g>
            <line
              x1={xOf(spotPrice)}
              y1={padT}
              x2={xOf(spotPrice)}
              y2={h - padB}
              stroke="#fbbf24"
              strokeDasharray="3 3"
              strokeWidth="1.5"
            />
            <text
              x={xOf(spotPrice)}
              y={padT - 8}
              textAnchor="middle"
              fill="#fbbf24"
              fontSize="9.5"
              fontWeight="800"
            >
              CMP {Math.round(spotPrice)}
            </text>
          </g>
        )}

        {/* Breakevens */}
        {breakevens.map((be) => {
          if (be < minSpot || be > maxSpot) return null;
          const bx = xOf(be);
          return (
            <g key={be}>
              <line
                x1={bx}
                y1={zeroY - 12}
                x2={bx}
                y2={zeroY + 12}
                stroke="#22d3ee"
                strokeWidth="1.2"
                strokeDasharray="2 2"
              />
              <circle cx={bx} cy={zeroY} r="4.5" fill="#22d3ee" stroke="#040818" strokeWidth="1.6" />
              <text
                x={bx}
                y={zeroY - 9}
                textAnchor="middle"
                fill="#67e8f9"
                fontSize="8.5"
                fontWeight="800"
              >
                BE {Math.round(be)}
              </text>
            </g>
          );
        })}

        {/* Hover Crosshair */}
        {activePoint && (
          <g>
            <line
              x1={xOf(activePoint.spot)}
              y1={padT}
              x2={xOf(activePoint.spot)}
              y2={h - padB}
              stroke="#38bdf8"
              strokeWidth="1.2"
              opacity="0.7"
            />
            <circle
              cx={xOf(activePoint.spot)}
              cy={yOf(activePoint.pnlPerLot)}
              r="5"
              fill={activePoint.pnlPerLot >= 0 ? '#10b981' : '#f43f5e'}
              stroke="#ffffff"
              strokeWidth="1.8"
            />
          </g>
        )}

        {/* X Axis Spot Ticks */}
        {xTickIndices.map((idx) => {
          const pt = curve[idx];
          if (!pt) return null;
          return (
            <text
              key={idx}
              x={xOf(pt.spot)}
              y={h - 10}
              textAnchor="middle"
              fill="#94a3b8"
              fontSize="9"
              fontWeight="600"
            >
              {Math.round(pt.spot)}
            </text>
          );
        })}
      </svg>
    </div>
  );
}

export default function StrategyBuilderPage() {
  const [symbolInput, setSymbolInput] = useState('NIFTY');
  const [chainData, setChainData] = useState(null);
  const [chainsByExpiry, setChainsByExpiry] = useState({});
  const [quickAddExpiry, setQuickAddExpiry] = useState('');
  const [loadingLegExpiryIdx, setLoadingLegExpiryIdx] = useState(null);
  const [selectedPresetId, setSelectedPresetId] = useState('iron_condor');
  const [outlookFilter, setOutlookFilter] = useState('ALL');
  const [legs, setLegs] = useState([]);
  const [vixOverride, setVixOverride] = useState('15');
  const [evaluation, setEvaluation] = useState(null);
  const [loading, setLoading] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState('');

  const runEvaluate = useCallback(
    async (legsToEval, chainSnapshot, customVix) => {
      if (!chainSnapshot) return;
      setEvaluating(true);
      try {
        const res = await api.evaluateStrategyBuilder({
          symbol: chainSnapshot.symbol,
          spotPrice: chainSnapshot.spotPrice,
          lotSize: chainSnapshot.lotSize,
          expiry: chainSnapshot.expiry,
          vixValue: Number(customVix ?? chainSnapshot.vix?.value ?? 15),
          stepHint: chainSnapshot.stepSize || 50,
          legs: legsToEval,
        });
        setEvaluation(res);
      } catch (err) {
        setError(err.message || 'Unable to compute payoff analysis.');
      } finally {
        setEvaluating(false);
      }
    },
    []
  );

  const loadSymbolChain = useCallback(async (targetSym, targetExpiry = '') => {
    const clean = String(targetSym || 'NIFTY').trim().toUpperCase();
    if (!clean) return;
    setLoading(true);
    setError('');
    try {
      const data = await api.getStrategyBuilderChain(clean, targetExpiry);
      setChainData(data);
      setChainsByExpiry(data.chainsByExpiry || { [data.expiry]: { expiry: data.expiry, atmStrike: data.atmStrike, lotSize: data.lotSize, strikes: data.strikes } });
      setQuickAddExpiry(data.expiry);
      setSymbolInput(data.symbol);
      const liveVix = String(data.vix?.value ?? 15);
      setVixOverride(liveVix);

      const defaultPreset =
        data.predefinedStrategies?.find((s) => s.id === 'iron_condor') ||
        data.predefinedStrategies?.[0] ||
        null;

      if (defaultPreset) {
        setSelectedPresetId(defaultPreset.id);
        const mapped = defaultPreset.legs.map((l, i) => ({
          ...l,
          expiry: l.expiry || data.expiry,
          id: `${defaultPreset.id}-${i}-${Date.now()}`,
        }));
        setLegs(mapped);
        setEvaluation({
          symbol: data.symbol,
          spotPrice: data.spotPrice,
          lotSize: data.lotSize,
          expiry: data.expiry,
          ivPct: data.vix?.value ?? 15,
          legs: mapped,
          summary: defaultPreset.summary,
          payoffCurve: defaultPreset.payoffCurve,
          scenarioMatrix: defaultPreset.scenarioMatrix,
        });
      }
    } catch (err) {
      setError(err.message || `Failed to load live Option Chain for ${clean}.`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSymbolChain('NIFTY');
  }, [loadSymbolChain]);

  // Recalculate whenever custom legs, leg expiries, or VIX change cleanly
  const legsSignature = JSON.stringify(
    legs.map((l) => [l.action, l.optionType, l.strike, l.expiry, l.lots, l.ltp])
  );
  useEffect(() => {
    if (!chainData || legs.length === 0) {
      if (chainData && legs.length === 0) {
        runEvaluate([], chainData, vixOverride);
      }
      return undefined;
    }
    const timer = window.setTimeout(() => {
      runEvaluate(legs, chainData, vixOverride);
    }, 180);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [legsSignature, vixOverride, chainData]);

  const ensureExpiryChain = useCallback(
    async (targetExpiry) => {
      if (!chainData || !targetExpiry) return null;
      if (chainsByExpiry[targetExpiry]?.strikes?.length) {
        return chainsByExpiry[targetExpiry];
      }
      const res = await api.getStrategyBuilderExpiryChain(chainData.symbol, targetExpiry);
      const entry = {
        expiry: res.expiry || targetExpiry,
        atmStrike: res.atmStrike || chainData.atmStrike,
        lotSize: res.lotSize || chainData.lotSize,
        strikes: res.strikes || [],
      };
      setChainsByExpiry((prev) => ({ ...prev, [entry.expiry]: entry }));
      return entry;
    },
    [chainData, chainsByExpiry]
  );

  const handleSelectPreset = (preset) => {
    setSelectedPresetId(preset.id);
    const nextLegs = preset.legs.map((l, idx) => ({
      ...l,
      expiry: l.expiry || chainData.expiry,
      id: `${preset.id}-${idx}-${Date.now()}`,
    }));
    setLegs(nextLegs);
    setEvaluation({
      symbol: chainData.symbol,
      spotPrice: chainData.spotPrice,
      lotSize: chainData.lotSize,
      expiry: chainData.expiry,
      ivPct: Number(vixOverride || 15),
      legs: nextLegs,
      summary: preset.summary,
      payoffCurve: preset.payoffCurve,
      scenarioMatrix: preset.scenarioMatrix,
    });
  };

  const updateLeg = (idx, patch) => {
    setSelectedPresetId('custom');
    setLegs((prev) =>
      prev.map((leg, i) => {
        if (i !== idx) return leg;
        const next = { ...leg, ...patch };
        const legExp = next.expiry || chainData?.expiry;
        const expStrikes = chainsByExpiry[legExp]?.strikes || chainData?.strikes || [];
        if (patch.strike !== undefined || patch.optionType !== undefined || patch.expiry !== undefined) {
          const row = expStrikes.find((r) => Number(r.strike) === Number(next.strike)) || expStrikes[0];
          if (row) {
            if (patch.expiry !== undefined && !expStrikes.some((r) => Number(r.strike) === Number(next.strike))) {
              next.strike = Number(row.strike);
            }
            next.ltp = Number(next.optionType === 'CE' ? row.ceLtp : row.peLtp) || next.ltp;
            next.oi = Number(next.optionType === 'CE' ? row.ceOi : row.peOi) || 0;
          }
        }
        return next;
      })
    );
  };

  const handleLegExpiryChange = async (idx, nextExpiry) => {
    setSelectedPresetId('custom');
    setLoadingLegExpiryIdx(idx);
    try {
      const expChain = await ensureExpiryChain(nextExpiry);
      const expStrikes = expChain?.strikes || chainData?.strikes || [];
      setLegs((prev) =>
        prev.map((leg, i) => {
          if (i !== idx) return leg;
          let row = expStrikes.find((r) => Number(r.strike) === Number(leg.strike));
          if (!row && expStrikes.length) {
            row = expStrikes.reduce((best, cur) =>
              Math.abs(cur.strike - leg.strike) < Math.abs(best.strike - leg.strike) ? cur : best
            );
          }
          const nextStrike = row ? Number(row.strike) : leg.strike;
          const nextLtp = row ? Number(leg.optionType === 'CE' ? row.ceLtp : row.peLtp) || leg.ltp : leg.ltp;
          const nextOi = row ? Number(leg.optionType === 'CE' ? row.ceOi : row.peOi) || 0 : leg.oi;
          return {
            ...leg,
            expiry: nextExpiry,
            strike: nextStrike,
            ltp: nextLtp,
            oi: nextOi,
            role: `${leg.action} ${nextStrike} ${leg.optionType} (${nextExpiry})`,
          };
        })
      );
    } catch (err) {
      setError(err.message || `Unable to load ${nextExpiry} option chain.`);
    } finally {
      setLoadingLegExpiryIdx(null);
    }
  };

  const handleQuickAddExpiryChange = async (nextExpiry) => {
    setQuickAddExpiry(nextExpiry);
    try {
      await ensureExpiryChain(nextExpiry);
    } catch (err) {
      setError(err.message || `Unable to load ${nextExpiry} option chain.`);
    }
  };

  const addLeg = (action = 'BUY', optionType = 'CE', customStrike = null, explicitExpiry = '') => {
    const activeExp = explicitExpiry || quickAddExpiry || chainData?.expiry;
    const expStrikes = chainsByExpiry[activeExp]?.strikes || chainData?.strikes || [];
    if (!expStrikes.length) return;
    setSelectedPresetId('custom');
    const targetK = customStrike ?? chainsByExpiry[activeExp]?.atmStrike ?? chainData.atmStrike ?? expStrikes[0].strike;
    const row =
      expStrikes.find((r) => Number(r.strike) === Number(targetK)) ||
      expStrikes[Math.floor(expStrikes.length / 2)];
    const ltp = Number(optionType === 'CE' ? row.ceLtp : row.peLtp) || 50;
    const oi = Number(optionType === 'CE' ? row.ceOi : row.peOi) || 0;
    setLegs((prev) => [
      ...prev,
      {
        id: `custom-${Date.now()}-${Math.random()}`,
        action,
        optionType,
        strike: Number(row.strike),
        expiry: activeExp,
        lots: 1,
        ltp,
        oi,
        role: `Custom ${action} ${optionType} (${activeExp})`,
      },
    ]);
  };

  const removeLeg = (idx) => {
    setSelectedPresetId('custom');
    setLegs((prev) => prev.filter((_, i) => i !== idx));
  };

  const scaleAllLots = (factor) => {
    setSelectedPresetId('custom');
    setLegs((prev) =>
      prev.map((l) => ({
        ...l,
        lots: Math.max(1, Math.min(50, Number(l.lots || 1) + factor)),
      }))
    );
  };

  const filteredPresets = useMemo(() => {
    const list = chainData?.predefinedStrategies || [];
    if (outlookFilter === 'ALL') return list;
    return list.filter((s) => s.outlook === outlookFilter);
  }, [chainData, outlookFilter]);

  const summary = evaluation?.summary || null;

  return (
    <div className="space-y-6">
      {/* Header & Underlying Switcher */}
      <section className="glass-panel-glow rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 via-blue-500 to-cyan-400 text-white shadow-lg shadow-blue-500/30">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-black tracking-tight text-white">
                  Options Hedging Strategy Builder
                </h2>
                <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-200 uppercase">
                  NSE / BSE F&amp;O + MCX Commodities
                </span>
                {chainData?.exchange === 'MCX' && (
                  <span className="rounded-full border border-amber-400/40 bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-black text-amber-200 uppercase">
                    MCX · {chainData.label}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Pre-defined &amp; custom hedging strategies for NIFTY, BANKNIFTY, F&amp;O Stocks &amp; MCX Commodities (Crude Oil, Natural Gas, Gold, Silver, Copper, Zinc)
              </p>
            </div>
          </div>

          {/* Search / Underlying Switcher */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadSymbolChain(symbolInput);
            }}
            className="flex w-full flex-wrap items-center gap-2 lg:w-auto"
          >
            <div className="relative min-w-[170px] flex-1 sm:flex-initial">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={symbolInput}
                onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
                placeholder="NIFTY, CRUDEOIL, GOLDM..."
                className="w-full rounded-xl border border-blue-400/25 bg-[#040714] py-2 pr-3 pl-8 text-xs font-bold text-white uppercase focus:border-cyan-400/60 focus:outline-none sm:w-48"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Load Chain
            </button>
          </form>
        </div>

        {/* Quick Underlying Chips + MCX Scripts + Market Context Strip */}
        <div className="mt-4 space-y-2.5 border-t border-blue-400/15 pt-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[10px] font-extrabold tracking-wider text-blue-300 uppercase">
              NSE/BSE F&amp;O:
            </span>
            {QUICK_UNDERLYINGS.map((sym) => {
              const active = chainData?.symbol === sym && chainData?.exchange !== 'MCX';
              return (
                <button
                  key={sym}
                  type="button"
                  onClick={() => loadSymbolChain(sym)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                    active
                      ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                      : 'border-blue-400/20 bg-white/[0.03] text-slate-300 hover:border-blue-400/45 hover:text-white'
                  }`}
                >
                  {sym}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[10px] font-extrabold tracking-wider text-amber-300 uppercase">
                MCX Commodities:
              </span>
              {QUICK_MCX_SCRIPTS.map((sym) => {
                const active = chainData?.symbol === sym && chainData?.exchange === 'MCX';
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => loadSymbolChain(sym)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                      active
                        ? 'border-amber-400/70 bg-amber-500/25 text-amber-200'
                        : 'border-amber-400/20 bg-amber-500/[0.05] text-amber-100/80 hover:border-amber-400/50 hover:text-white'
                    }`}
                  >
                    {sym}
                  </button>
                );
              })}
            </div>

            {chainData && (
              <div className="flex flex-wrap items-center gap-2.5 text-[11px] tabular-nums">
                <span className="rounded-lg border border-blue-400/20 bg-[#050a1c] px-2.5 py-1 text-slate-300">
                  {chainData.exchange} Spot <strong className="text-cyan-300">{formatINR(chainData.spotPrice)}</strong>
                </span>
                {chainData.expiryDates?.length > 1 ? (
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-blue-400/20 bg-[#050a1c] px-2 py-1 text-slate-300">
                    <span>Exp</span>
                    <select
                      value={chainData.expiry}
                      onChange={(e) => loadSymbolChain(chainData.symbol, e.target.value)}
                      className="rounded bg-black/50 px-1.5 py-0.5 font-bold text-white focus:outline-none"
                    >
                      {chainData.expiryDates.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                    <span>· Lot <strong className="text-white">{chainData.lotSize}</strong></span>
                  </label>
                ) : (
                  <span className="rounded-lg border border-blue-400/20 bg-[#050a1c] px-2.5 py-1 text-slate-300">
                    Exp <strong className="text-white">{chainData.expiry}</strong> · Lot{' '}
                    <strong className="text-white">{chainData.lotSize}</strong>
                  </span>
                )}
                <span className="rounded-lg border border-blue-400/20 bg-[#050a1c] px-2.5 py-1 text-slate-300">
                  PCR <strong className="text-amber-300">{chainData.pcr}</strong> ({chainData.oiSentiment})
                </span>
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-blue-400/20 bg-[#050a1c] px-2.5 py-1 text-slate-300">
                  <span>{chainData.exchange === 'MCX' ? 'ATM IV %:' : 'IV / VIX %:'}</span>
                  <input
                    type="number"
                    step="0.5"
                    min="5"
                    max="150"
                    value={vixOverride}
                    onChange={(e) => setVixOverride(e.target.value)}
                    className="w-14 rounded bg-black/50 px-1.5 py-0.5 text-center font-bold text-cyan-300 focus:outline-none"
                  />
                </label>
              </div>
            )}
          </div>
        </div>
      </section>

      {error && (
        <div className="flex items-center gap-2 rounded-2xl border border-rose-500/35 bg-rose-500/10 p-4 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Pre-Defined Hedging Strategies Catalogue */}
      {chainData?.predefinedStrategies?.length > 0 && (
        <section className="glass-panel rounded-3xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-cyan-400" />
              <h3 className="text-sm font-extrabold tracking-wide text-white uppercase">
                Pre-Defined Hedging Strategies ({filteredPresets.length})
              </h3>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {OUTLOOK_FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setOutlookFilter(f)}
                  className={`rounded-lg border px-2.5 py-1 text-[10px] font-bold transition ${
                    outlookFilter === f
                      ? 'border-cyan-400/60 bg-cyan-500/20 text-cyan-200'
                      : 'border-white/10 bg-white/[0.03] text-slate-400 hover:text-white'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-3.5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {filteredPresets.map((preset) => {
              const active = selectedPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleSelectPreset(preset)}
                  className={`flex flex-col justify-between rounded-2xl border p-3.5 text-left transition tabular-nums ${
                    active
                      ? 'border-cyan-400 bg-gradient-to-br from-blue-900/60 via-[#07102b] to-cyan-950/50 shadow-[0_0_20px_rgba(34,211,238,0.2)]'
                      : 'border-blue-400/15 bg-[#050a1c]/85 hover:border-blue-400/45 hover:bg-[#08102b]'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className={`rounded border px-1.5 py-0.5 text-[9px] font-black ${outlookBadgeCls(preset.outlook)}`}>
                        {preset.outlook}
                      </span>
                      <span className="text-[10px] font-bold text-cyan-300">
                        POP {preset.summary.popPct}%
                      </span>
                    </div>
                    <div className="mt-2 text-xs font-extrabold text-white">{preset.name}</div>
                    <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-slate-400">
                      {preset.description}
                    </p>
                  </div>

                  <div className="mt-3 space-y-1 border-t border-white/10 pt-2 text-[10px]">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Margin</span>
                      <span className="font-bold text-white">{formatINR(preset.summary.marginRequiredInr)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-emerald-300">Max Profit</span>
                      <span className="font-bold text-emerald-200">
                        {preset.summary.isMaxProfitUnlimited ? 'Unlimited' : formatINR(preset.summary.maxProfitInr)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-rose-300">Max Loss</span>
                      <span className="font-bold text-rose-200">
                        {preset.summary.isMaxLossUnlimited ? 'Unlimited' : formatINR(preset.summary.maxLossInr)}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Main Strategy Builder Workspace Grid */}
      {chainData && (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left 5 Cols: Custom Legs Builder & Quick Option Chain */}
          <div className="space-y-4 lg:col-span-5">
            <div className="glass-panel rounded-3xl p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-cyan-400" />
                  <h3 className="text-sm font-extrabold text-white uppercase">
                    Strategy Legs ({legs.length})
                  </h3>
                  {selectedPresetId === 'custom' && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-bold text-amber-300">
                      CUSTOMIZED
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => scaleAllLots(-1)}
                    className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-bold text-slate-300 hover:text-white"
                    title="Decrease all lots by 1"
                  >
                    -1 Lot
                  </button>
                  <button
                    type="button"
                    onClick={() => scaleAllLots(1)}
                    className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-bold text-slate-300 hover:text-white"
                    title="Increase all lots by 1"
                  >
                    +1 Lot
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPresetId('custom');
                      setLegs([]);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-400/25 bg-rose-500/10 px-2 py-1 text-[10px] font-bold text-rose-300 hover:bg-rose-500/20"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Clear
                  </button>
                </div>
              </div>

              {/* Active Legs List */}
              <div className="mt-3 space-y-2.5 tabular-nums">
                {legs.length === 0 && (
                  <div className="rounded-xl border border-dashed border-slate-700 p-5 text-center text-xs text-slate-400">
                    No legs selected. Pick any pre-defined hedging strategy above or add Call/Put legs below.
                  </div>
                )}

                {legs.map((leg, idx) => {
                  const legExp = leg.expiry || chainData.expiry;
                  const legStrikes = chainsByExpiry[legExp]?.strikes || chainData?.strikes || [];
                  const availExpiries = chainData?.expiryDates?.length ? chainData.expiryDates : [chainData.expiry];
                  return (
                  <div
                    key={leg.id || idx}
                    className="rounded-2xl border border-blue-400/20 bg-[#050a1c] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {/* BUY / SELL Toggle */}
                        <button
                          type="button"
                          onClick={() =>
                            updateLeg(idx, { action: leg.action === 'BUY' ? 'SELL' : 'BUY' })
                          }
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-black transition ${
                            leg.action === 'BUY'
                              ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-300'
                              : 'border-rose-400/50 bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {leg.action}
                        </button>

                        {/* CE / PE Toggle */}
                        <button
                          type="button"
                          onClick={() =>
                            updateLeg(idx, { optionType: leg.optionType === 'CE' ? 'PE' : 'CE' })
                          }
                          className="rounded-lg border border-blue-400/35 bg-blue-500/15 px-2.5 py-1 text-[11px] font-black text-cyan-200"
                        >
                          {leg.optionType}
                        </button>

                        {/* Per-Leg Expiry Changer Link (Calendar / Diagonal Spreads) */}
                        <label
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2 py-1 text-[10px] font-bold text-amber-200 hover:border-amber-400/65"
                          title="Change expiry date on this individual leg for Calendar / Diagonal Spreads"
                        >
                          <span className="text-amber-300/90">Exp:</span>
                          <select
                            value={legExp}
                            disabled={loadingLegExpiryIdx === idx}
                            onChange={(e) => handleLegExpiryChange(idx, e.target.value)}
                            className="cursor-pointer bg-transparent font-extrabold text-amber-100 focus:outline-none"
                          >
                            {availExpiries.map((expDate) => (
                              <option key={expDate} value={expDate} className="bg-[#050a1c] text-white">
                                {expDate}
                              </option>
                            ))}
                          </select>
                        </label>

                        {/* Strike Dropdown */}
                        <select
                          value={leg.strike}
                          onChange={(e) => updateLeg(idx, { strike: Number(e.target.value) })}
                          className="rounded-lg border border-slate-700 bg-[#030612] px-2 py-1 text-xs font-extrabold text-white focus:border-cyan-400 focus:outline-none"
                        >
                          {legStrikes.map((row) => (
                            <option key={row.strike} value={row.strike}>
                              {row.strike}
                              {row.isAtm ? ' (ATM)' : ''} · ₹
                              {leg.optionType === 'CE' ? row.ceLtp : row.peLtp}
                            </option>
                          ))}
                        </select>
                      </div>

                      <button
                        type="button"
                        onClick={() => removeLeg(idx)}
                        className="rounded-lg p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                        title="Remove leg"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-2 text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <span className="text-slate-400">Lots:</span>
                        <button
                          type="button"
                          onClick={() =>
                            updateLeg(idx, { lots: Math.max(1, Number(leg.lots || 1) - 1) })
                          }
                          className="rounded border border-white/10 bg-white/5 p-1 text-slate-300 hover:text-white"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="w-6 text-center font-extrabold text-white">{leg.lots}</span>
                        <button
                          type="button"
                          onClick={() =>
                            updateLeg(idx, { lots: Math.min(50, Number(leg.lots || 1) + 1) })
                          }
                          className="rounded border border-white/10 bg-white/5 p-1 text-slate-300 hover:text-white"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                        <span className="text-[10px] text-slate-500">
                          ({leg.lots * chainData.lotSize} qty)
                        </span>
                      </div>

                      <label className="flex items-center gap-1 text-slate-400">
                        <span>Price ₹</span>
                        <input
                          type="number"
                          step="0.05"
                          min="0.05"
                          value={leg.ltp}
                          onChange={(e) => updateLeg(idx, { ltp: Number(e.target.value) })}
                          className="w-20 rounded border border-slate-700 bg-black/40 px-1.5 py-0.5 text-right font-bold text-cyan-300 focus:border-cyan-400 focus:outline-none"
                        />
                      </label>
                    </div>
                  </div>
                  );
                })}
              </div>

              {/* Add Leg Quick Buttons */}
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => addLeg('BUY', 'CE')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-500/10 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/20"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Call (CE)
                </button>
                <button
                  type="button"
                  onClick={() => addLeg('BUY', 'PE')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/10 py-2 text-xs font-bold text-rose-300 hover:bg-rose-500/20"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Put (PE)
                </button>
              </div>
            </div>

            {/* Compact Live Option Chain Quick-Add Ladder (Multi-Expiry Switcher) */}
            <div className="glass-panel rounded-3xl p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-extrabold tracking-wider text-blue-300 uppercase">
                  Quick Add from Live Option Chain
                </span>
                {chainData?.expiryDates?.length > 1 ? (
                  <label className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                    <span>Expiry:</span>
                    <select
                      value={quickAddExpiry || chainData.expiry}
                      onChange={(e) => handleQuickAddExpiryChange(e.target.value)}
                      className="cursor-pointer bg-transparent font-extrabold text-amber-100 focus:outline-none"
                    >
                      {chainData.expiryDates.map((d) => (
                        <option key={d} value={d} className="bg-[#050a1c] text-white">
                          {d}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span className="text-[10px] text-slate-400">Click B / S to add leg</span>
                )}
              </div>

              <div className="mt-3 max-h-72 overflow-y-auto pr-1 text-[10px] tabular-nums">
                <table className="w-full border-collapse">
                  <thead className="sticky top-0 bg-[#060b1f] text-slate-400 uppercase">
                    <tr className="border-b border-blue-400/15">
                      <th className="py-1.5 text-left">Call (CE)</th>
                      <th className="py-1.5 text-center">Strike</th>
                      <th className="py-1.5 text-right">Put (PE)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {(chainsByExpiry[quickAddExpiry || chainData.expiry]?.strikes || chainData?.strikes || []).map((row) => (
                      <tr
                        key={row.strike}
                        className={row.isAtm ? 'bg-amber-500/10' : 'hover:bg-white/[0.03]'}
                      >
                        <td className="py-1.5">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => addLeg('BUY', 'CE', row.strike)}
                              className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-black text-emerald-300 hover:bg-emerald-500/35"
                            >
                              B
                            </button>
                            <button
                              type="button"
                              onClick={() => addLeg('SELL', 'CE', row.strike)}
                              className="rounded bg-rose-500/20 px-1.5 py-0.5 font-black text-rose-300 hover:bg-rose-500/35"
                            >
                              S
                            </button>
                            <span className="ml-1 font-bold text-slate-200">{formatINR(row.ceLtp)}</span>
                          </div>
                        </td>
                        <td className="py-1.5 text-center font-extrabold text-amber-200">
                          {row.strike}
                          {row.isAtm && <span className="ml-1 text-[8px] text-amber-400">ATM</span>}
                        </td>
                        <td className="py-1.5">
                          <div className="flex items-center justify-end gap-1">
                            <span className="mr-1 font-bold text-slate-200">{formatINR(row.peLtp)}</span>
                            <button
                              type="button"
                              onClick={() => addLeg('BUY', 'PE', row.strike)}
                              className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-black text-emerald-300 hover:bg-emerald-500/35"
                            >
                              B
                            </button>
                            <button
                              type="button"
                              onClick={() => addLeg('SELL', 'PE', row.strike)}
                              className="rounded bg-rose-500/20 px-1.5 py-0.5 font-black text-rose-300 hover:bg-rose-500/35"
                            >
                              S
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Right 7 Cols: Margin, Profit Probability, Max Profit, Max Loss, Risk, Payoff Chart & Scenarios */}
          <div className="space-y-4 lg:col-span-7">
            {/* 6 Core Analytics Cards */}
            {summary && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 tabular-nums">
                {/* 1. Estimated Margin */}
                <div className="glass-panel rounded-2xl border border-blue-400/20 p-3.5">
                  <div className="text-[10px] font-bold text-slate-400 uppercase">
                    Est. Margin Required
                  </div>
                  <div className="mt-1 text-lg font-black text-white">
                    {formatINR(summary.marginRequiredInr)}
                  </div>
                  <div className="mt-1 text-[10px] text-cyan-300">
                    {summary.hedgeMarginSavedInr > 0
                      ? `Hedge Benefit Saved ${formatINR(summary.hedgeMarginSavedInr)}`
                      : 'Defined Premium Outlay'}
                  </div>
                </div>

                {/* 2. Profit Probability (POP) */}
                <div className="glass-panel rounded-2xl border border-cyan-400/25 p-3.5">
                  <div className="flex items-center justify-between text-[10px] font-bold text-cyan-300 uppercase">
                    <span>Profit Probability</span>
                    <span>IV {evaluation?.ivPct ?? vixOverride}%</span>
                  </div>
                  <div className="mt-1 text-lg font-black text-cyan-200">{summary.popPct}%</div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-blue-500 to-emerald-400 transition-all"
                      style={{ width: `${Math.min(100, Math.max(2, summary.popPct))}%` }}
                    />
                  </div>
                </div>

                {/* 3. Maximum Profit */}
                <div className="glass-panel rounded-2xl border border-emerald-400/25 bg-emerald-500/[0.06] p-3.5">
                  <div className="text-[10px] font-bold text-emerald-300 uppercase">
                    Maximum Profit
                  </div>
                  <div className="mt-1 text-lg font-black text-emerald-200">
                    {summary.isMaxProfitUnlimited ? 'Unlimited' : formatINR(summary.maxProfitInr)}
                  </div>
                  <div className="mt-1 text-[10px] text-emerald-300/80">
                    {summary.roiOnMarginPct != null
                      ? `Max ROI: +${summary.roiOnMarginPct}% on Margin`
                      : 'Uncapped Upside Potential'}
                  </div>
                </div>

                {/* 4. Maximum Loss & Risk */}
                <div className="glass-panel rounded-2xl border border-rose-400/25 bg-rose-500/[0.06] p-3.5">
                  <div className="text-[10px] font-bold text-rose-300 uppercase">
                    Maximum Loss / Risk
                  </div>
                  <div className="mt-1 text-lg font-black text-rose-200">
                    {summary.isMaxLossUnlimited ? 'Unlimited' : formatINR(summary.maxLossInr)}
                  </div>
                  <div className="mt-1 text-[10px] text-rose-300/80">
                    {summary.downsideRiskNote}
                  </div>
                </div>

                {/* 5. Risk : Reward & Net Cashflow */}
                <div className="glass-panel rounded-2xl border border-blue-400/20 p-3.5">
                  <div className="text-[10px] font-bold text-slate-400 uppercase">
                    Risk : Reward &amp; Cashflow
                  </div>
                  <div className="mt-1 text-base font-black text-amber-300">{summary.riskReward}</div>
                  <div className="mt-1 text-[10px] text-slate-300">
                    {summary.netType}: <b>{formatINR(summary.netPremiumInr)}</b>
                  </div>
                </div>

                {/* 6. Breakeven Point(s) */}
                <div className="glass-panel rounded-2xl border border-blue-400/20 p-3.5">
                  <div className="text-[10px] font-bold text-slate-400 uppercase">
                    Breakeven Level(s)
                  </div>
                  <div className="mt-1 text-sm font-black text-white">
                    {summary.breakevens?.length
                      ? summary.breakevens.map((b) => formatNumber(b, 0)).join(' / ')
                      : 'No BE'}
                  </div>
                  <div className="mt-1 text-[10px] text-slate-400">
                    {evaluating
                      ? 'Recalculating...'
                      : evaluation?.isMultiExpiry
                        ? `Calendar Horizon: ${evaluation.horizonExpiry} (${evaluation?.dte ?? 7}d)`
                        : `Expiry DTE ~${evaluation?.dte ?? 7}d`}
                  </div>
                </div>
              </div>
            )}

            {evaluation?.isMultiExpiry && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-400/35 bg-amber-500/10 px-4 py-2 text-[11px] text-amber-100">
                <span className="font-extrabold text-amber-300">
                  Calendar / Multi-Expiry Spread Active
                </span>
                <span className="text-slate-200">
                  Payoff evaluated at earliest expiry (<strong>{evaluation.horizonExpiry}</strong>); longer-dated legs retain Black-Scholes remaining time value.
                </span>
              </div>
            )}

            {/* Interactive SVG Payoff Chart */}
            <InteractivePayoffChart
              curve={evaluation?.payoffCurve || []}
              spotPrice={evaluation?.spotPrice || chainData.spotPrice}
              breakevens={summary?.breakevens || []}
              symbol={chainData.symbol}
            />

            {/* What-If Spot Move Scenario Matrix */}
            {evaluation?.scenarioMatrix?.length > 0 && (
              <div className="glass-panel rounded-3xl p-4 sm:p-5 tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-extrabold tracking-wider text-blue-300 uppercase">
                    <BarChart3 className="h-4 w-4 text-cyan-400" />
                    Expiry Spot Scenario Breakdown
                  </div>
                  <span className="text-[10px] text-slate-400">
                    Based on total active lots ({chainData.lotSize} qty/lot)
                  </span>
                </div>

                <div className="mt-3 overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-blue-400/15 text-[10px] text-slate-400 uppercase">
                        <th className="py-2 text-left">Spot Move</th>
                        <th className="py-2 text-right">Expiry Spot</th>
                        <th className="py-2 text-right">Net Expiry P&amp;L</th>
                        <th className="py-2 text-right">ROI on Margin</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {evaluation.scenarioMatrix.map((row) => (
                        <tr
                          key={row.movePct}
                          className={row.movePct === 0 ? 'bg-amber-500/10 font-bold' : ''}
                        >
                          <td className="py-2 text-slate-300">
                            {row.movePct === 0
                              ? 'Current CMP (0%)'
                              : `${row.movePct > 0 ? '+' : ''}${row.movePct}%`}
                          </td>
                          <td className="py-2 text-right font-semibold text-white">
                            {formatINR(row.spot)}
                          </td>
                          <td
                            className={`py-2 text-right font-extrabold ${
                              row.pnlInr >= 0 ? 'text-emerald-300' : 'text-rose-300'
                            }`}
                          >
                            {row.pnlInr >= 0 ? '+' : ''}
                            {formatINR(row.pnlInr)}
                          </td>
                          <td
                            className={`py-2 text-right font-bold ${
                              row.roiPct >= 0 ? 'text-emerald-300' : 'text-rose-300'
                            }`}
                          >
                            {formatPct(row.roiPct)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

