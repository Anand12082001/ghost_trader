import { ShieldCheck, Lock, PhoneCall, KeyRound, UserPlus, ExternalLink, Award, Code2, AlertTriangle } from 'lucide-react';
import { PAUSED_FEATURES } from '../config/pausedFeatures.js';

export default function SiteFooter({
  clientUser = null,
  isAdmin = false,
  onSelectTab,
  onOpenAuth,
  onOpenFreeAccount,
}) {
  const footerLinks = [
    { id: 'overview', label: 'Home' },
    { id: 'bias', label: 'NIFTY Bias' },
    { id: 'gann', label: 'Gann Sq 9' },
    { id: 'oi', label: 'OI & Levels' },
    { id: 'market', label: 'Watchlist' },
    { id: 'builder', label: 'Strategy Builder' },
    { id: 'scanner', label: 'Scanner' },
    {
      id: 'exclusive-nifty',
      label: PAUSED_FEATURES.exclusiveNifty ? 'Exclusive Nifty (Paused)' : 'Exclusive Nifty (PRO)',
    },
    { id: 'notifications', label: 'Notifications' },
    { id: 'ai', label: 'OK JAANU' },
    ...(isAdmin
      ? [
          { id: 'admin', label: 'Admin Panel' },
          { id: 'eod', label: 'EOD Report' },
          { id: 'history', label: 'History' },
          { id: 'raw', label: 'API Inspector' },
        ]
      : []),
  ];

  return (
    <footer className="relative z-10 mt-12 border-t border-white/10 bg-black/55 backdrop-blur-xl pb-24 sm:pb-16">
      <div className="mx-auto max-w-7xl space-y-8 px-4 py-10 sm:px-6">
        {/* Top Footer Grid: Brand + Quick Navigation + Leadership Cards */}
        <div className="grid gap-8 lg:grid-cols-12">
          {/* Column 1: Brand & Quick Links */}
          <div className="space-y-4 lg:col-span-4">
            <div className="flex items-center gap-3">
              <div className="h-11 w-11 overflow-hidden rounded-xl border border-emerald-400/35 bg-black/60 shadow-[0_0_20px_rgba(16,185,129,0.28)]">
                <img
                  src="/logos/ghost-trader-candlestick.jpg"
                  alt="Ghost Trader logo"
                  className="h-full w-full object-cover"
                />
              </div>
              <div>
                <h3 className="text-base font-extrabold tracking-tight text-white">
                  Ghost Trader
                </h3>
                <p className="text-[11px] font-medium text-emerald-300/90">
                  Quant Analytics · F&amp;O Hedging · AI Market Desk
                </p>
              </div>
            </div>

            <p className="text-xs leading-relaxed text-slate-400">
              Built to simplify live market direction, Gann Square of 9 price geometry, Open Interest mapping, multi-leg hedging &amp; AI-powered multi-timeframe chart research in one intuitive dashboard.
            </p>

            <div>
              <div className="mb-2 text-[10px] font-bold tracking-[0.18em] text-slate-400 uppercase">
                Platform Navigation
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                {footerLinks.map((lnk) => (
                  <button
                    key={lnk.id}
                    type="button"
                    onClick={() => onSelectTab?.(lnk.id)}
                    className="text-left font-medium text-slate-300 transition hover:text-emerald-300"
                  >
                    {lnk.label}
                  </button>
                ))}
              </div>

              {onOpenFreeAccount && (
                <button
                  type="button"
                  onClick={onOpenFreeAccount}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/25"
                >
                  <PhoneCall className="h-3.5 w-3.5 text-emerald-300" />
                  Free Trading Account (All Pro Features Free)
                </button>
              )}
            </div>

            {!clientUser && onOpenAuth && (
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onOpenAuth('login')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-white/10"
                >
                  <Lock className="h-3 w-3 text-cyan-300" />
                  Login
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuth('signup')}
                  className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold text-white"
                >
                  <UserPlus className="h-3 w-3" />
                  Sign Up
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuth('forgot')}
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-[11px] font-semibold text-slate-300 hover:text-amber-200"
                >
                  <KeyRound className="h-3 w-3 text-amber-300" />
                  Forgot Password
                </button>
              </div>
            )}
          </div>

          {/* Columns 2-3: Founder & Co-Founder Leadership Cards */}
          <div className="space-y-4 lg:col-span-8">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-[11px] font-bold tracking-[0.2em] text-emerald-300 uppercase">
                  Leadership &amp; Engineering
                </div>
                <h4 className="mt-0.5 text-base font-extrabold text-white">
                  Built By Finance &amp; AI Specialists
                </h4>
              </div>
              <span className="hidden rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[10px] font-semibold text-slate-300 sm:inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                Verified Team
              </span>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {/* Founder: Muruganandham (MBA Finance) */}
              <div className="glass-panel card-3d-tilt flex items-center gap-4 rounded-2xl p-4 sm:p-5">
                <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl border border-emerald-400/45 bg-slate-900 shadow-[0_0_24px_rgba(16,185,129,0.28)]">
                  <img
                    src="/team/murugu.jpeg"
                    alt="Muruganandham - Founder"
                    className="h-full w-full object-cover object-[50%_10%] brightness-[0.95] contrast-[1.06]"
                  />
                  <div className="pointer-events-none absolute inset-0 rounded-2xl bg-gradient-to-t from-black/45 via-transparent to-emerald-400/10" />
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-extrabold tracking-wider text-emerald-200 uppercase">
                    <Award className="h-3 w-3" />
                    Founder
                  </span>
                  <h5 className="truncate text-sm font-extrabold text-white sm:text-base">
                    Muruganandham
                  </h5>
                  <p className="text-xs font-bold text-amber-300">MBA Finance</p>
                  <p className="text-[11px] leading-snug text-slate-400">
                    Market Strategy, NIFTY Bias Modeling &amp; Derivatives Research
                  </p>
                </div>
              </div>

              {/* Co-Founder & Website Developer: Anand (B.Tech AI) */}
              <div className="glass-panel card-3d-tilt flex items-center gap-4 rounded-2xl p-4 sm:p-5">
                <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl border border-amber-400/45 bg-slate-900 shadow-[0_0_24px_rgba(251,191,36,0.24)]">
                  <img
                    src="/team/Anand.jpeg"
                    alt="Anand - Co-Founder & Website Developer"
                    className="h-full w-full object-cover object-[28%_16%] brightness-[0.95] contrast-[1.06]"
                  />
                  <div className="pointer-events-none absolute inset-0 rounded-2xl bg-gradient-to-t from-black/45 via-transparent to-amber-400/10" />
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-extrabold tracking-wider text-amber-200 uppercase">
                    <Code2 className="h-3 w-3" />
                    Co-Founder &amp; Developer
                  </span>
                  <h5 className="truncate text-sm font-extrabold text-white sm:text-base">
                    Anand
                  </h5>
                  <p className="text-xs font-bold text-cyan-300">B.Tech AI</p>
                  <p className="text-[11px] leading-snug text-slate-400">
                    Full-Stack Website Architecture &amp; AI Trading Systems
                  </p>
                  <a
                    href="https://www.linkedin.com/in/anand-j"
                    target="_blank"
                    rel="noreferrer noopener"
                    className="mt-1 inline-flex items-center gap-1 rounded-lg border border-blue-400/35 bg-blue-500/15 px-2.5 py-1 text-[11px] font-bold text-blue-200 transition hover:border-blue-400/60 hover:bg-blue-500/25 hover:text-white"
                  >
                    <span>LinkedIn · anand-j</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* SEBI Regulatory & Advisory Tips Disclaimer */}
        <div className="rounded-2xl border border-amber-400/30 bg-amber-500/[0.06] p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div className="space-y-1 text-[11px] leading-relaxed text-slate-300">
              <div className="font-extrabold tracking-wide text-amber-200 uppercase">
                SEBI Advisory &amp; Market Risk Disclaimer
              </div>
              <p>
                Ghost Trader is solely an educational, quantitative research, and market analytics platform. Neither <strong>Ghost Trader</strong> nor its founder (<strong>Muruganandham</strong>) or co-founder/developer (<strong>Anand</strong>) is a <strong>SEBI-registered Investment Adviser (IA)</strong> or <strong>Research Analyst (RA)</strong>. All automated insights, including <strong>NIFTY Bias</strong>, <strong>Scanner</strong> signals, <strong>Gann Square of 9</strong> levels, <strong>OI &amp; Levels</strong>, <strong>Strategy Builder</strong> payoffs, <strong>OK JAANU</strong> AI analyses, and <strong>Live Radar</strong> pop-ups, are strictly for informational and educational study — not guaranteed return tips or personalized investment advice. Trading in Equity, Futures &amp; Options (F&amp;O), and MCX Commodities carries substantial market risk. Please consult a SEBI-registered financial advisor before placing real trades.
              </p>
            </div>
          </div>
        </div>

        {/* Bottom Copyright Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-4 text-[11px] text-slate-400">
          <span>
            &copy; {new Date().getFullYear()} Ghost Trader · Founded by Muruganandham (MBA Finance) &amp; Developed by Anand (B.Tech AI)
          </span>
          <span>Live Market Analytics · Client &amp; Admin Protected Console</span>
        </div>
      </div>
    </footer>
  );
}

