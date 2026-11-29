import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Gauge,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatINR, formatNumber } from '../utils/formatters.js';

function PayoffChartSvg({ curve = [], spotPrice = 0, breakevens = [] }) {
  const uid = useId();
  if (!curve.length) return null;

  const w = 440;
  const h = 190;
  const padX = 28;
  const padY = 20;
  const innerW = w - padX * 2;
  const innerH = h - padY * 2;

  const spots = curve.map((p) => Number(p.spot));
  const pnls = curve.map((p) => Number(p.pnlPerLot));
  const minSpot = Math.min(...spots);
  const maxSpot = Math.max(...spots);
  const maxAbsPnl = Math.max(100, ...pnls.map((v) => Math.abs(v)));

  const xOf = (s) =>
    maxSpot > minSpot ? padX + ((s - minSpot) / (maxSpot - minSpot)) * innerW : padX + innerW / 2;
  const yOf = (pnl) => padY + ((maxAbsPnl - pnl) / (2 * maxAbsPnl)) * innerH;
  const zeroY = yOf(0);

  const linePts = curve.map((p) => `${xOf(p.spot).toFixed(1)},${yOf(p.pnlPerLot).toFixed(1)}`).join(' ');
  const areaPts = `${xOf(curve[0].spot).toFixed(1)},${zeroY.toFixed(1)} ${linePts} ${xOf(
    curve[curve.length - 1].spot
  ).toFixed(1)},${zeroY.toFixed(1)}`;

  const spotX = xOf(spotPrice);
  const clipPosId = `payoff-pos-${uid}`;
  const clipNegId = `payoff-neg-${uid}`;

  return (
    <div className="rounded-xl border border-blue-400/15 bg-[#040818] p-3">
      <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold tracking-wider text-slate-400 uppercase">
        <span>Expiry Payoff Curve (₹ / 1 Lot)</span>
        <span className="text-cyan-300 tabular-nums">Spot {formatNumber(spotPrice, 1)}</span>
      </div>

      <svg viewBox={`0 0 ${w} ${h}`} className="w-full overflow-visible">
        <defs>
          <clipPath id={clipPosId}>
            <rect x="0" y="0" width={w} height={zeroY} />
          </clipPath>
          <clipPath id={clipNegId}>
            <rect x="0" y={zeroY} width={w} height={h - zeroY} />
          </clipPath>
        </defs>

        {/* Zero PnL axis */}
        <line
          x1={padX}
          y1={zeroY}
          x2={w - padX}
          y2={zeroY}
          stroke="rgba(148, 163, 184, 0.35)"
          strokeDasharray="4 4"
          strokeWidth="1"
        />

        {/* Profit Fill */}
        <polygon points={areaPts} fill="rgba(16, 185, 129, 0.22)" clipPath={`url(#${clipPosId})`} />
        {/* Loss Fill */}
        <polygon points={areaPts} fill="rgba(244, 63, 94, 0.22)" clipPath={`url(#${clipNegId})`} />

        {/* Payoff Line */}
        <polyline
          points={linePts}
          fill="none"
          stroke="#38bdf8"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />

        {/* Current Spot Vertical Marker */}
        {spotPrice >= minSpot && spotPrice <= maxSpot && (
          <g>
            <line
              x1={spotX}
              y1={padY - 4}
              x2={spotX}
              y2={h - padY + 4}
              stroke="#fbbf24"
              strokeDasharray="3 3"
              strokeWidth="1.4"
            />
            <text
              x={spotX}
              y={padY - 7}
              textAnchor="middle"
              fill="#fbbf24"
              fontSize="9"
              fontWeight="700"
            >
              CMP {Math.round(spotPrice)}
            </text>
          </g>
        )}

        {/* Breakeven Dots */}
        {breakevens.map((be) => {
          if (be < minSpot || be > maxSpot) return null;
          const bx = xOf(be);
          return (
            <g key={be}>
              <circle cx={bx} cy={zeroY} r="4" fill="#22d3ee" stroke="#040818" strokeWidth="1.5" />
              <text
                x={bx}
                y={zeroY + 13}
                textAnchor="middle"
                fill="#67e8f9"
                fontSize="8.5"
                fontWeight="700"
              >
                BE {be}
              </text>
            </g>
          );
        })}

        {/* Left & Right Spot Range Labels */}
        <text x={padX} y={h - 2} fill="#64748b" fontSize="9" fontWeight="600">
          {minSpot}
        </text>
        <text x={w - padX} y={h - 2} textAnchor="end" fill="#64748b" fontSize="9" fontWeight="600">
          {maxSpot}
        </text>
      </svg>
    </div>
  );
}

export default function NiftyHedgePanel({
  indicatorInterval = 15,
  manualSell,
  manualBuy,
  biasSyncKey = '',
}) {
  const [hedgeData, setHedgeData] = useState(null);
  const [selectedView, setSelectedView] = useState('primary');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const fetchHedge = useCallback(
    async (isManual = false) => {
      if (isManual) setRefreshing(true);
      setError('');
      try {
        const res = await api.getNiftyHedge({
          indicatorInterval,
          manualSell,
          manualBuy,
        });
        setHedgeData(res);
      } catch (err) {
        setError(err.message || 'Unable to compute NIFTY hedging strategy.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [indicatorInterval, manualSell, manualBuy]
  );

  // Debounce refresh when manual bias boxes change or main bias recalculates
  useEffect(() => {
    const timer = window.setTimeout(() => {
      fetchHedge(false);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [fetchHedge, biasSyncKey]);

  const activeStrategy = useMemo(() => {
    if (!hedgeData) return null;
    if (selectedView === 'alternate' && hedgeData.alternateStrategy) {
      return hedgeData.alternateStrategy;
    }
    return hedgeData.primaryStrategy || hedgeData.alternateStrategy || null;
  }, [hedgeData, selectedView]);

  const inputs = hedgeData?.inputs;
  const vix = inputs?.vix;
  const structure = inputs?.structure;
  const trend = inputs?.trendMetrics;
  const nb = inputs?.niftyBias;

  const vixColor =
    vix?.value >= 20
      ? 'text-rose-300 border-rose-500/35 bg-rose-500/15'
      : vix?.value >= 15
        ? 'text-amber-300 border-amber-500/35 bg-amber-500/15'
        : 'text-emerald-300 border-emerald-500/35 bg-emerald-500/15';

  const biasBadgeCls =
    activeStrategy?.biasAlignment === 'BULLISH'
      ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
      : activeStrategy?.biasAlignment === 'BEARISH'
        ? 'border-rose-400/40 bg-rose-500/15 text-rose-300'
        : 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200';

  return (
    <section className="glass-panel-glow mx-auto max-w-6xl overflow-hidden rounded-3xl">
      {/* Top Strategy Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-400/15 bg-[#050a1c]/90 px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 via-blue-500 to-cyan-400 text-white shadow-lg shadow-blue-500/30">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-extrabold tracking-wide text-white uppercase">
                NIFTY Option Hedging Strategy Engine
              </h3>
              {hedgeData?.regimeLabel && (
                <span className="rounded-full border border-blue-400/30 bg-blue-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
                  {hedgeData.regimeLabel}
                </span>
              )}
              {inputs?.expiry && (
                <span className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                  Exp {inputs.expiry} · Lot {inputs.lotSize}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Synthesized live from Final NIFTY Bias, 1D &amp; 15m Market Structure, Trend Indicators, India VIX &amp; Option Chain OI
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hedgeData?.primaryStrategy && hedgeData?.alternateStrategy && (
            <div className="flex rounded-xl border border-blue-400/20 bg-[#040714] p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setSelectedView('primary')}
                className={`rounded-lg px-3 py-1 transition ${
                  selectedView === 'primary'
                    ? 'btn-electric text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Recommended Hedge
              </button>
              <button
                type="button"
                onClick={() => setSelectedView('alternate')}
                className={`rounded-lg px-3 py-1 transition ${
                  selectedView === 'alternate'
                    ? 'btn-electric text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Alternate Setup
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => fetchHedge(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/25 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh Hedge
          </button>
        </div>
      </div>

      {error && (
        <div className="m-5 flex items-center gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {loading && !hedgeData ? (
        <div className="p-10 text-center text-xs text-slate-400">
          Evaluating Final NIFTY Bias, India VIX, Swing Structure &amp; live Option Chain premiums...
        </div>
      ) : (
        <div className="space-y-5 p-5 sm:p-6">
          {/* 4 Live Regime Inputs Strip */}
          {inputs && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 tabular-nums">
              <div className="rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3.5">
                <div className="flex items-center justify-between text-[10px] font-bold text-slate-400 uppercase">
                  <span>Final NIFTY Bias</span>
                  <ScaleBadge dominant={nb?.dominant} />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2 text-sm font-extrabold">
                  <span className="text-rose-400">{nb?.sellPct?.toFixed(1)}% SELL</span>
                  <span className="text-slate-600">/</span>
                  <span className="text-emerald-400">{nb?.buyPct?.toFixed(1)}% BUY</span>
                </div>
                <div className="mt-1 text-[10px] text-slate-400">
                  Spread Lead: {nb?.leadPct?.toFixed(1)}% · NIFTY Spot {formatNumber(inputs.spotPrice, 2)}
                </div>
              </div>

              <div className="rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3.5">
                <div className="flex items-center justify-between text-[10px] font-bold text-slate-400 uppercase">
                  <span>India VIX (Volatility)</span>
                  <Gauge className="h-3.5 w-3.5 text-cyan-300" />
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <span className="text-lg font-extrabold text-white">
                    {vix?.value != null ? vix.value.toFixed(2) : '—'}
                  </span>
                  {vix?.value != null && (
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${vixColor}`}>
                      {vix.change > 0 ? '+' : ''}
                      {vix.changePct}%
                    </span>
                  )}
                </div>
                <div className="mt-1 text-[10px] text-slate-400">{vix?.regime || 'Checking VIX...'}</div>
              </div>

              <div className="rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3.5">
                <div className="flex items-center justify-between text-[10px] font-bold text-slate-400 uppercase">
                  <span>Market Structure &amp; Trend</span>
                  <Activity className="h-3.5 w-3.5 text-blue-300" />
                </div>
                <div className="mt-1.5 text-xs font-extrabold text-white">
                  1D: {structure?.dailyTrend}
                </div>
                <div className="mt-0.5 text-[11px] font-semibold text-cyan-300">
                  15m: {structure?.intradayTrend}
                </div>
                <div className="mt-0.5 text-[10px] text-slate-400">
                  RSI {trend?.rsi14 ?? '—'} · ST {trend?.supertrendTrend === 1 ? 'BUY' : 'SELL'} (
                  {formatNumber(trend?.supertrend, 0)}) · {trend?.cprRegime}
                </div>
              </div>

              <div className="rounded-xl border border-blue-400/15 bg-[#050a1c]/85 p-3.5">
                <div className="flex items-center justify-between text-[10px] font-bold text-slate-400 uppercase">
                  <span>Option Chain Context</span>
                  <Target className="h-3.5 w-3.5 text-emerald-300" />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2 text-xs font-extrabold text-white">
                  <span>PCR {inputs.pcr ?? '—'}</span>
                  <span className="text-slate-600">·</span>
                  <span className="text-amber-300">Max Pain {formatNumber(inputs.maxPain)}</span>
                </div>
                <div className="mt-1 text-[10px] text-slate-400">
                  OI Sup {formatNumber(trend?.oiSupport)} · OI Res {formatNumber(trend?.oiResistance)} ·
                  Straddle ±{formatNumber(inputs.atmStraddle, 1)}
                </div>
              </div>
            </div>
          )}

          {/* Main Strategy Detail Grid */}
          {activeStrategy ? (
            <div className="grid gap-5 lg:grid-cols-12">
              {/* Left 7 Cols: Strategy Specs, Legs, Payoff Summary */}
              <div className="space-y-4 lg:col-span-7">
                <div className="rounded-2xl border border-blue-400/20 bg-gradient-to-br from-blue-950/45 via-[#070f28] to-indigo-950/35 p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                          {activeStrategy.category}
                        </span>
                        <span className="rounded border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-bold text-slate-200">
                          Conviction: {activeStrategy.conviction}
                        </span>
                      </div>
                      <h4 className="mt-2 text-lg font-extrabold text-white">
                        {activeStrategy.name}
                      </h4>
                    </div>

                    <span className={`rounded-full border px-3 py-1 text-[11px] font-extrabold ${biasBadgeCls}`}>
                      {activeStrategy.biasAlignment}
                    </span>
                  </div>

                  <p className="mt-2.5 flex items-start gap-2 rounded-xl border border-blue-400/15 bg-black/25 p-3 text-xs leading-relaxed text-slate-200">
                    <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" />
                    <span>{activeStrategy.whyThisStrategy}</span>
                  </p>

                  {/* Actionable Option Legs Table */}
                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full min-w-[520px] border-collapse text-xs tabular-nums">
                      <thead>
                        <tr className="border-b border-blue-400/15 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                          <th className="py-2 text-left">Action</th>
                          <th className="py-2 text-left">Strike &amp; Type</th>
                          <th className="py-2 text-left">Hedge Role</th>
                          <th className="py-2 text-right">Live LTP</th>
                          <th className="py-2 text-right">Qty</th>
                          <th className="py-2 text-right">Strike OI</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-blue-400/10">
                        {activeStrategy.legs.map((leg, i) => (
                          <tr key={`${leg.action}-${leg.strike}-${leg.optionType}-${i}`}>
                            <td className="py-2.5">
                              <span
                                className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-extrabold ${
                                  leg.action === 'BUY'
                                    ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300'
                                    : 'border-rose-400/40 bg-rose-500/15 text-rose-300'
                                }`}
                              >
                                {leg.action}
                              </span>
                            </td>
                            <td className="py-2.5 font-extrabold text-white">
                              NIFTY {formatNumber(leg.strike)} {leg.optionType}
                            </td>
                            <td className="py-2.5 text-[11px] text-slate-300">{leg.role}</td>
                            <td className="py-2.5 text-right font-bold text-cyan-300">
                              {formatINR(leg.ltp)}
                            </td>
                            <td className="py-2.5 text-right text-slate-300">{leg.qtyPerLot}</td>
                            <td className="py-2.5 text-right text-slate-400">
                              {formatNumber(leg.oi)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Payoff Stats Strip */}
                  <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4 tabular-nums">
                    <div className="rounded-xl border border-blue-400/15 bg-[#040818]/90 p-2.5">
                      <div className="text-[10px] text-slate-400">{activeStrategy.payoff.netType}</div>
                      <div className="mt-0.5 text-sm font-extrabold text-white">
                        {formatINR(activeStrategy.payoff.netPremiumPerUnit)} / sh
                      </div>
                      <div className="text-[10px] text-cyan-300">
                        {formatINR(activeStrategy.payoff.netPremiumPerLot)} / lot
                      </div>
                    </div>

                    <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/[0.08] p-2.5">
                      <div className="text-[10px] text-emerald-300">Max Profit (1 Lot)</div>
                      <div className="mt-0.5 text-sm font-extrabold text-emerald-200">
                        {formatINR(activeStrategy.payoff.maxProfitPerLot)}
                      </div>
                      <div className="text-[10px] text-emerald-300/80">
                        +{activeStrategy.payoff.maxProfitPts} pts
                      </div>
                    </div>

                    <div className="rounded-xl border border-rose-400/20 bg-rose-500/[0.08] p-2.5">
                      <div className="text-[10px] text-rose-300">Max Loss (Capped)</div>
                      <div className="mt-0.5 text-sm font-extrabold text-rose-200">
                        {formatINR(activeStrategy.payoff.maxLossPerLot)}
                      </div>
                      <div className="text-[10px] text-rose-300/80">
                        -{activeStrategy.payoff.maxLossPts} pts
                      </div>
                    </div>

                    <div className="rounded-xl border border-blue-400/15 bg-[#040818]/90 p-2.5">
                      <div className="text-[10px] text-slate-400">Breakeven / R:R</div>
                      <div className="mt-0.5 text-sm font-extrabold text-amber-300">
                        {activeStrategy.payoff.breakevens.map((b) => formatNumber(b)).join(' / ') || '—'}
                      </div>
                      <div className="text-[10px] text-slate-300">
                        R:R {activeStrategy.payoff.riskReward}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right 5 Cols: Expiry Payoff Curve + Management Rules */}
              <div className="space-y-4 lg:col-span-5">
                <PayoffChartSvg
                  curve={activeStrategy.payoff.curve}
                  spotPrice={inputs?.spotPrice || 0}
                  breakevens={activeStrategy.payoff.breakevens}
                />

                <div className="space-y-2.5 rounded-xl border border-blue-400/15 bg-[#050a1c] p-4 text-xs">
                  <div className="text-[11px] font-extrabold tracking-wider text-blue-300 uppercase">
                    Execution &amp; Hedge Adjustment Plan
                  </div>
                  <div className="rounded-lg bg-white/[0.03] p-2.5">
                    <span className="font-bold text-cyan-300">Entry Trigger: </span>
                    <span className="text-slate-200">{activeStrategy.managementRules.entryRule}</span>
                  </div>
                  <div className="rounded-lg bg-rose-500/[0.06] p-2.5">
                    <span className="font-bold text-rose-300">Stop Loss / Invalidation: </span>
                    <span className="text-slate-200">{activeStrategy.managementRules.stopLossRule}</span>
                  </div>
                  <div className="rounded-lg bg-emerald-500/[0.06] p-2.5">
                    <span className="font-bold text-emerald-300">Profit Target: </span>
                    <span className="text-slate-200">{activeStrategy.managementRules.profitTargetRule}</span>
                  </div>
                  <div className="rounded-lg bg-amber-500/[0.06] p-2.5">
                    <span className="font-bold text-amber-300">Adjustment Rule: </span>
                    <span className="text-slate-200">{activeStrategy.managementRules.adjustmentHint}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-700/60 bg-slate-900/50 p-6 text-center text-xs text-slate-400">
              Option chain strikes unavailable to construct spread legs right now. Click Refresh Hedge to retry.
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ScaleBadge({ dominant }) {
  if (dominant === 'BUY') {
    return (
      <span className="inline-flex items-center gap-0.5 text-emerald-300">
        <TrendingUp className="h-3 w-3" /> BUY
      </span>
    );
  }
  if (dominant === 'SELL') {
    return (
      <span className="inline-flex items-center gap-0.5 text-rose-300">
        <TrendingDown className="h-3 w-3" /> SELL
      </span>
    );
  }
  return <span className="text-amber-300">BALANCED</span>;
}

