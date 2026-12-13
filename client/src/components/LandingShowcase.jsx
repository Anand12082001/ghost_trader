import {
  Activity,
  ArrowRight,
  Bot,
  CandlestickChart,
  Check,
  Compass,
  Grid3x3,
  KeyRound,
  LayoutDashboard,
  Lock,
  PhoneCall,
  Radio,
  Scale,
  ShieldCheck,
  Snowflake,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
  UserPlus,
  Zap,
} from 'lucide-react';
import { formatINR, formatPct, pnlColor } from '../utils/formatters.js';
import { BiasGaugeMeter } from './BuySellBiasSection.jsx';

export default function LandingShowcase({
  watchlist = [],
  niftyBias = null,
  connected = false,
  clientUser = null,
  onSelectTab,
  onOpenCharts,
  onOpenBias,
  onOpenAuth,
  onOpenLogin,
  onOpenSignup,
  onOpenForgot,
  onOpenFreeAccount,
  onSelectSymbol,
}) {
  const niftyWatch = watchlist.find((w) => w.symbol === 'NIFTY') || watchlist[0];

  const sellPct = Number(niftyBias?.sellPct ?? 28);
  const buyPct = Number(niftyBias?.buyPct ?? 24);
  const nowDate = new Date();
  const holidayYear = nowDate.getMonth() === 0 ? nowDate.getFullYear() : nowDate.getFullYear() + 1;

  const clientSections = [
    {
      num: '01',
      tabId: 'overview',
      icon: LayoutDashboard,
      badge: 'Public Preview',
      title: 'Home Dashboard',
      summary: 'Live NIFTY pulse, real-time market tickers & instant Buy/Sell sentiment overview.',
      highlight: 'Always open for market overview & client access.',
    },
    {
      num: '02',
      tabId: 'bias',
      icon: Scale,
      badge: '50% + 50%',
      title: 'NIFTY Bias',
      summary: 'Combines 50% weighted NIFTY 50 stocks + 50% 10 live technical indicators into live BUY/SELL meters.',
      highlight: 'Clear direction before taking any intraday trade.',
    },
    {
      num: '03',
      tabId: 'gann',
      icon: Grid3x3,
      badge: 'NIFTY 100 Scan',
      title: 'Gann Sq 9',
      summary: 'Precision Square-of-9 calculator plus automated NIFTY 100 Resistance-High SELL & Support-Low BUY levels.',
      highlight: 'Instant breakout & breakdown level invalidation.',
    },
    {
      num: '04',
      tabId: 'oi',
      icon: Target,
      badge: 'Call / Put Walls',
      title: 'OI & Levels',
      summary: 'Tracks NIFTY, BANKNIFTY & SENSEX Open Interest buildup, PCR shifts & Max Pain gravity zones.',
      highlight: 'Spot exact option writing support & resistance walls.',
    },
    {
      num: '05',
      tabId: 'market',
      icon: CandlestickChart,
      badge: 'Live Watchlist + Charts',
      title: 'Watchlist',
      summary: 'Full-width live NSE/BSE watchlist with OHLCV streaming alongside interactive zoomable candlestick charts.',
      highlight: 'Watch 15+ stocks live on screen & inspect any chart cleanly.',
    },
    {
      num: '06',
      tabId: 'builder',
      icon: ShieldCheck,
      badge: 'NSE F&O + MCX',
      title: 'Strategy Builder',
      summary: '12 predefined hedging & calendar spread strategies with Payoff Chart, POP %, Margin & Max Profit/Loss.',
      highlight: 'Supports NIFTY, BANKNIFTY, Stocks & MCX scripts.',
    },
    {
      num: '07',
      tabId: 'scanner',
      icon: Radio,
      badge: 'NIFTY 50 + MCX',
      title: 'Scanner',
      summary: 'Automatic live 3-rule NIFTY 50 & MCX Supertrend scanner (1H signal, 15m confirmation & 15m Support/Resistance touch).',
      highlight: 'Auto-runs live with Touching Now vs Touched Since Flip modes.',
    },
    {
      num: '08',
      tabId: 'ai',
      icon: Bot,
      badge: 'MTF + News AI',
      title: 'OK JAANU AI',
      summary: 'Ask plain-English questions for Weekly/Daily/Hourly/15m charts, candlesticks, pivots, fundamentals & news.',
      highlight: 'Instant conversational trade breakdown.',
    },
  ];

  return (
    <div className="space-y-10">
      {/* HERO SECTION WITH STRUCTURED CLIENT ACCESS */}
      <section className="glass-panel-glow relative overflow-hidden rounded-3xl px-4 py-6 sm:px-10 sm:py-10">
        <div className="relative grid items-center gap-8 lg:grid-cols-12">
          {/* Left Hero Copy + Structured Login / Sign Up Panel */}
          <div className="space-y-5 lg:col-span-6">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-2 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-3 py-1 text-[11px] font-bold tracking-wider text-emerald-200 uppercase">
                <img
                  src="/logos/ghost-trader-candlestick.jpg"
                  alt="Ghost Trader emblem"
                  className="h-5 w-5 rounded-md object-cover ring-1 ring-emerald-400/40"
                />
                MONEY Trading API · All-In-One Quant &amp; AI Desk
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/45 bg-gradient-to-r from-rose-500/20 via-emerald-500/20 to-amber-500/20 px-3 py-1 text-[11px] font-extrabold text-amber-200 shadow-sm">
                <Snowflake className="h-3.5 w-3.5 text-amber-300" />
                Merry Christmas &amp; Happy New Year {holidayYear}
                <Sparkles className="h-3 w-3 text-rose-300" />
              </span>
            </div>

            <h2 className="text-3xl leading-[1.12] font-extrabold tracking-tight text-white sm:text-5xl">
              Trade Smarter With{' '}
              <span className="bg-gradient-to-r from-emerald-300 via-cyan-300 to-amber-300 bg-clip-text text-transparent">
                Quant Clarity
              </span>
              <br />
              &amp; Live Market AI.
            </h2>

            <p className="max-w-xl text-sm leading-relaxed text-slate-300 sm:text-base">
              Real-time NIFTY Buy/Sell Bias, Gann Square of 9 screener, OI walls, F&amp;O/MCX Strategy Builder, NIFTY 50 &amp; MCX Supertrend Scanner, OK JAANU AI, and Live Momentum Radar — structured clearly in 8 easy client sections.
            </p>

            {/* Properly Aligned Access Card on First Screen */}
            {!clientUser ? (
              <div className="rounded-2xl border border-white/15 bg-black/40 p-4 sm:p-5 backdrop-blur-md">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <div>
                    <div className="text-[11px] font-extrabold tracking-wider text-emerald-300 uppercase">
                      Client Access Portal
                    </div>
                    <div className="text-xs font-semibold text-slate-200">
                      Homepage preview is free — Log in or Sign Up to unlock all 8 live tools
                    </div>
                  </div>
                  <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-200">
                    Quick Verification
                  </span>
                </div>

                <div className="mt-3.5 grid gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={onOpenLogin}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-4 py-3 text-xs font-extrabold text-cyan-100 transition hover:border-cyan-400/70 hover:bg-cyan-500/25 sm:text-sm"
                  >
                    <Lock className="h-4 w-4 text-cyan-300" />
                    Client Login
                  </button>

                  <button
                    type="button"
                    onClick={onOpenSignup}
                    className="btn-electric inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-xs font-extrabold text-white transition sm:text-sm"
                  >
                    <UserPlus className="h-4 w-4" />
                    New User Sign Up
                  </button>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span>Collects Name, Mobile, Mail ID, Location &amp; Experience</span>
                  <button
                    type="button"
                    onClick={onOpenForgot}
                    className="inline-flex items-center gap-1 font-bold text-amber-300 hover:text-amber-200 hover:underline"
                  >
                    <KeyRound className="h-3 w-3" />
                    Forgot Password?
                  </button>
                </div>

                {onOpenFreeAccount && (
                  <button
                    type="button"
                    onClick={onOpenFreeAccount}
                    className="mt-3.5 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-400/40 bg-emerald-500/12 px-3.5 py-2.5 text-left transition hover:border-emerald-400/70 hover:bg-emerald-500/20"
                  >
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-300">
                        <PhoneCall className="h-4 w-4" />
                      </span>
                      <div>
                        <div className="text-xs font-extrabold text-emerald-100">
                          Free Trading Account Opening · Unlock All Pro Features FREE
                        </div>
                        <div className="text-[10px] text-emerald-200/85">
                          Request callback (Mobile, Mail ID &amp; Free Hours) — Account opening clients use all Pro features at free of cost
                        </div>
                      </div>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-emerald-300" />
                  </button>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={onOpenCharts}
                  className="btn-electric inline-flex items-center gap-2 rounded-xl px-6 py-3 text-xs font-bold text-white transition sm:text-sm"
                >
                  <CandlestickChart className="h-4 w-4" />
                  Open Watchlist
                </button>

                <button
                  type="button"
                  onClick={onOpenBias}
                  className="inline-flex items-center gap-2 rounded-xl border border-white/20 bg-white/5 px-5 py-3 text-xs font-semibold text-slate-100 backdrop-blur transition hover:border-white/40 hover:bg-white/10 sm:text-sm"
                >
                  <Scale className="h-4 w-4 text-emerald-300" />
                  View NIFTY Bias
                </button>

                {onOpenFreeAccount && (
                  <button
                    type="button"
                    onClick={onOpenFreeAccount}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-4 py-3 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/25 sm:text-sm"
                  >
                    <PhoneCall className="h-4 w-4 text-emerald-300" />
                    Free Trading Account · All Pro Free
                  </button>
                )}

                {clientUser?.role === 'admin' && !connected && (
                  <button
                    type="button"
                    onClick={onOpenAuth}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/15 px-4 py-3 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/25"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Connect MONEY
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-300">
              {[
                '8 Clear Client Sections',
                'Live NIFTY Bias & OI',
                'NSE F&O + MCX Hedging',
                'Live Corner Pop-Up Radar',
              ].map((item) => (
                <span key={item} className="inline-flex items-center gap-1.5">
                  <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                    <Check className="h-2.5 w-2.5" />
                  </span>
                  {item}
                </span>
              ))}
            </div>
          </div>

          {/* Right Hero Visual Terminal Card */}
          <div className="relative lg:col-span-6">
            <div className="pointer-events-none absolute -top-2.5 left-4 z-20 flex h-10 w-10 items-center justify-center rounded-full border border-emerald-300/40 bg-gradient-to-br from-emerald-500 to-amber-400 text-sm font-extrabold text-white shadow-lg sm:-top-3 sm:left-6 sm:h-11 sm:w-11 sm:text-base">
              ₹
            </div>
            <div className="pointer-events-none absolute right-2 bottom-3 z-20 flex h-10 w-10 items-center justify-center rounded-2xl border border-amber-300/30 bg-black/80 text-amber-300 shadow-lg backdrop-blur-md sm:-right-2 sm:bottom-6 sm:h-12 sm:w-12">
              <Activity className="h-5 w-5 sm:h-6 sm:w-6" />
            </div>

            <div className="glass-panel relative overflow-hidden rounded-2xl p-4 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3.5">
                <div>
                  <div className="text-[11px] font-semibold tracking-wider text-emerald-300 uppercase">
                    Live Market Pulse
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
                    <span className="text-base font-bold text-white sm:text-lg">
                      {niftyWatch?.symbol || 'NIFTY 50'}
                    </span>
                    <span className="text-lg font-extrabold text-amber-300 tabular-nums sm:text-xl">
                      {niftyWatch ? formatINR(niftyWatch.last_price) : 'Live Feed'}
                    </span>
                    {niftyWatch?.day_change !== null && niftyWatch?.day_change !== undefined && (
                      <span className={`text-xs font-semibold tabular-nums ${pnlColor(niftyWatch.day_change)}`}>
                        {formatPct(niftyWatch.day_change_perc)}
                      </span>
                    )}
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-1 text-[10px] font-semibold text-emerald-300">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                  LIVE
                </span>
              </div>

              {/* Clean Market Curve Graphic */}
              <div className="my-4 rounded-xl border border-white/10 bg-black/45 p-3">
                <svg viewBox="0 0 420 120" className="h-24 w-full overflow-visible sm:h-28">
                  <defs>
                    <linearGradient id="heroAreaGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.45" />
                      <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.02" />
                    </linearGradient>
                    <linearGradient id="heroLineGrad" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#10b981" />
                      <stop offset="100%" stopColor="#fbbf24" />
                    </linearGradient>
                  </defs>
                  {[25, 55, 85].map((y) => (
                    <line
                      key={y}
                      x1="0"
                      x2="420"
                      y1={y}
                      y2={y}
                      stroke="rgba(255,255,255,0.08)"
                      strokeDasharray="3 4"
                    />
                  ))}
                  <path
                    d="M0,96 L38,84 L74,90 L110,68 L148,74 L186,48 L224,58 L262,36 L300,44 L340,22 L380,30 L420,14 L420,120 L0,120 Z"
                    fill="url(#heroAreaGrad)"
                  />
                  <path
                    d="M0,96 L38,84 L74,90 L110,68 L148,74 L186,48 L224,58 L262,36 L300,44 L340,22 L380,30 L420,14"
                    fill="none"
                    stroke="url(#heroLineGrad)"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  {[38, 110, 186, 262, 340].map((x, idx) => (
                    <rect
                      key={x}
                      x={x - 4}
                      y={32 + (4 - idx) * 11}
                      width="8"
                      height={78 - (4 - idx) * 11}
                      rx="3"
                      fill="rgba(52,211,153,0.14)"
                    />
                  ))}
                  <circle cx="420" cy="14" r="5" fill="#fbbf24" />
                </svg>
              </div>

              <div className="grid grid-cols-1 gap-3 min-[380px]:grid-cols-2">
                <BiasGaugeMeter label="SELL BIAS" percentage={sellPct} variant="sell" size="sm" />
                <BiasGaugeMeter label="BUY BIAS" percentage={buyPct} variant="buy" size="sm" />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* LIVE TICKER STRIP */}
      {watchlist.length > 0 && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <span className="text-xs font-semibold tracking-wider text-slate-300 uppercase">
              Live NSE Market Watchlist · Click any symbol to open chart
            </span>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
              Auto-updates every 10s
            </span>
          </div>
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-5">
            {watchlist.map((item) => {
              const up = Number(item.day_change ?? 0) >= 0;
              return (
                <button
                  key={item.symbol}
                  type="button"
                  onClick={() => onSelectSymbol?.(item.symbol)}
                  className="glass-panel card-3d-tilt group rounded-2xl p-4 text-left hover:border-emerald-400/45"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold tracking-wide text-slate-200 group-hover:text-emerald-300">
                      {item.symbol}
                    </span>
                    {item.day_change !== null &&
                      (up ? (
                        <TrendingUp className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <TrendingDown className="h-4 w-4 text-rose-400" />
                      ))}
                  </div>
                  <div className="mt-2 text-lg font-extrabold text-white tabular-nums">
                    {formatINR(item.last_price)}
                  </div>
                  <div className={`mt-0.5 text-[11px] font-semibold tabular-nums ${pnlColor(item.day_change)}`}>
                    {item.day_change !== null
                      ? `${formatINR(item.day_change)} (${formatPct(item.day_change_perc)})`
                      : 'Live LTP'}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* CLIENT 8-SECTION CLEAR OVERVIEW GRID (2 SYMMETRICAL ROWS OF 4) */}
      <section className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-[11px] font-bold tracking-[0.2em] text-emerald-300 uppercase">
              Simple &amp; Easy Client Workspace
            </div>
            <h3 className="mt-1.5 text-2xl font-extrabold text-white sm:text-3xl">
              All 8 Trading Sections{' '}
              <span className="bg-gradient-to-r from-emerald-300 to-amber-300 bg-clip-text text-transparent">
                Inside Your Client Panel
              </span>
            </h3>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-300 sm:text-sm">
              Organized clearly from market direction to trade execution and AI analysis — log in or sign up with quick OTP verification to unlock sections 02–08 instantly.
            </p>
          </div>
          {!clientUser && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onOpenSignup}
                className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
              >
                <UserPlus className="h-3.5 w-3.5" />
                Sign Up Free
              </button>
              <button
                type="button"
                onClick={onOpenLogin}
                className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-4 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25"
              >
                <Lock className="h-3.5 w-3.5" />
                Login
              </button>
            </div>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {clientSections.map((sec) => {
            const Icon = sec.icon;
            const locked = sec.tabId !== 'overview' && !clientUser;
            return (
              <div
                key={sec.tabId}
                className="glass-panel card-3d-tilt flex h-full flex-col justify-between rounded-2xl p-5 hover:border-emerald-400/45"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-emerald-300">
                      <Icon className="h-5 w-5" />
                    </div>
                    <span className="rounded-full border border-white/15 bg-black/40 px-2.5 py-0.5 text-[10px] font-bold text-amber-200">
                      {sec.num} · {sec.badge}
                    </span>
                  </div>

                  <h4 className="mt-3.5 text-base font-extrabold text-white">{sec.title}</h4>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{sec.summary}</p>
                  <p className="mt-2.5 text-[11px] font-medium text-emerald-300/90">
                    {sec.highlight}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onSelectTab?.(sec.tabId)}
                  className="mt-4 inline-flex w-full items-center justify-between rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-xs font-bold text-slate-100 transition hover:border-emerald-400/50 hover:bg-emerald-500/15"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {locked && <Lock className="h-3 w-3 text-amber-300" />}
                    {locked ? 'Login to Open' : `Open ${sec.title}`}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Continuous Corner Live Radar Highlight Strip */}
        <div className="glass-panel-glow flex flex-wrap items-center justify-between gap-4 rounded-3xl p-5 sm:p-6">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-amber-400/35 bg-amber-500/15 text-amber-300">
              <Radio className="h-5 w-5" />
            </div>
            <div className="max-w-3xl">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-extrabold text-amber-200 uppercase">
                  Live Corner Alerts Included
                </span>
                <span className="text-xs font-bold text-white">
                  NIFTY 100 High-Liquidity Fast Movers &amp; Sudden Index Spike Radar
                </span>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-300">
                Once signed in, Ghost Trader continuously tracks all 100 NIFTY stocks plus NIFTY (`±22 pts`) &amp; BANKNIFTY (`±60 pts`) — popping instant corner alerts with Entry Zone, Stop Loss, Target 1, Target 2, and 1-click jump to Watchlist or OK JAANU AI.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onSelectTab?.('market')}
            className="btn-electric inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold text-white"
          >
            {!clientUser && <Lock className="h-3.5 w-3.5" />}
            <Zap className="h-3.5 w-3.5" />
            {clientUser ? 'Explore Live Movers' : 'Login to Activate Radar'}
          </button>
        </div>
      </section>

      {/* VERTICAL TIMELINE ("Unlock Everything In 4 Simple Steps") */}
      <section className="glass-panel relative overflow-hidden rounded-3xl px-6 py-10 sm:px-10">
        <div className="relative mx-auto max-w-3xl text-center">
          <div className="text-[11px] font-bold tracking-[0.2em] text-emerald-300 uppercase">
            How To Get Started
          </div>
          <h3 className="mt-2 text-2xl font-extrabold text-white sm:text-3xl">
            Start Trading Smarter In 4 Simple Steps
          </h3>
          <p className="mt-2 text-xs text-slate-300 sm:text-sm">
            Register once with OTP confirmation to unlock your complete 8-section client workspace.
          </p>
        </div>

        <div className="relative mx-auto mt-10 max-w-3xl space-y-6 before:absolute before:left-5 before:top-4 before:bottom-4 before:w-px before:border-l before:border-dashed before:border-emerald-500/35 sm:before:left-1/2">
          {[
            {
              num: '01',
              title: 'Sign Up & Verify OTP',
              desc: 'Enter your Name, Mobile Number, Mail ID, Location & Trading Experience (Beginner or Experienced) and confirm with OTP.',
              side: 'left',
            },
            {
              num: '02',
              title: 'Check NIFTY Bias & OI Walls',
              desc: 'Start every session by inspecting the 50% + 50% NIFTY Bias meters, PCR & Max Pain levels.',
              side: 'right',
            },
            {
              num: '03',
              title: 'Pick Setups From Scanner, Gann 9 & Strategy Builder',
              desc: 'Select bias-aligned Equities, Index Options, Futures, Gann Sq 9 levels, or hedged F&O/MCX spreads.',
              side: 'left',
            },
            {
              num: '04',
              title: 'Confirm With OK JAANU AI & Live Radar',
              desc: 'Review multi-timeframe charts & fundamentals in OK JAANU while catching fast NIFTY 100 breakouts via Live Radar.',
              side: 'right',
            },
          ].map((step) => (
            <div
              key={step.num}
              className={`relative flex items-center gap-4 sm:gap-8 ${
                step.side === 'right' ? 'sm:flex-row-reverse' : ''
              }`}
            >
              <div className="hidden flex-1 sm:block" />
              <div className="btn-electric relative z-10 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-extrabold text-white">
                {step.num}
              </div>
              <div className="glass-panel flex-1 rounded-2xl p-4">
                <h4 className="text-sm font-bold text-white">{step.title}</h4>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">{step.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
