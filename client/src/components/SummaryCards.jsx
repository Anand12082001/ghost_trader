import { Activity, Briefcase, IndianRupee, Layers, ShieldCheck, Wallet } from 'lucide-react';
import { formatINR, formatPct, pnlColor } from '../utils/formatters.js';

export default function SummaryCards({ dashboard }) {
  const user = dashboard?.user;
  const margins = dashboard?.margins;
  const holdings = dashboard?.holdings || [];
  const positions = dashboard?.positions || [];
  const orders = dashboard?.orders || [];

  const totalInvested = holdings.reduce((acc, h) => acc + Number(h.invested_value ?? 0), 0);
  const totalCurrent = holdings.reduce(
    (acc, h) => acc + Number(h.current_value ?? h.invested_value ?? 0),
    0
  );
  const holdingsPnl = totalCurrent - totalInvested;
  const holdingsPnlPct = totalInvested > 0 ? (holdingsPnl / totalInvested) * 100 : 0;

  const totalPositionsPnl = positions.reduce(
    (acc, p) => acc + Number(p.realised_pnl ?? 0) + Number(p.unrealised_pnl ?? 0),
    0
  );
  const openOrdersCount = orders.filter((o) =>
    ['OPEN', 'PENDING', 'TRIGGER_PENDING', 'NEW'].includes(String(o.order_status || '').toUpperCase())
  ).length;

  return (
    <div className="space-y-4">
      {user && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-100">
                <span>MONEY Account · UCC {user.ucc || '—'}</span>
                {Array.isArray(user.active_segments) &&
                  user.active_segments.map((seg) => (
                    <span
                      key={seg}
                      className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300"
                    >
                      {seg}
                    </span>
                  ))}
              </div>
              <div className="text-xs text-slate-400">
                Ready for trading on enabled exchanges
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge label="NSE" active={user.nse_enabled} />
            <Badge label="BSE" active={user.bse_enabled} />
            <Badge label="DDPI" active={user.ddpi_enabled} />
          </div>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          title="Available Cash"
          icon={Wallet}
          accent="emerald"
          value={margins ? formatINR(margins.clear_cash) : '—'}
          sub={
            margins
              ? `Collateral Available: ${formatINR(margins.collateral_available)}`
              : 'Your free cash balance'
          }
        />
        <KpiCard
          title="Margin Used"
          icon={IndianRupee}
          accent="sky"
          value={margins ? formatINR(margins.net_margin_used) : '—'}
          sub={
            margins
              ? `Brokerage & Charges: ${formatINR(margins.brokerage_and_charges)}`
              : 'Blocked for active trades'
          }
        />
        <KpiCard
          title="Portfolio Holdings"
          icon={Briefcase}
          accent="indigo"
          value={holdings.length > 0 ? formatINR(totalCurrent) : formatINR(0)}
          sub={
            holdings.length > 0 ? (
              <span className={pnlColor(holdingsPnl)}>
                {holdings.length} stocks · P&amp;L {formatINR(holdingsPnl)} ({formatPct(holdingsPnlPct)})
              </span>
            ) : (
              '0 stocks currently in Demat'
            )
          }
        />
        <KpiCard
          title="Positions & Orders"
          icon={Activity}
          accent="amber"
          value={`${positions.length} Pos · ${orders.length} Orders`}
          sub={
            positions.length > 0 || orders.length > 0 ? (
              <span className="flex items-center gap-2">
                <span className={pnlColor(totalPositionsPnl)}>
                  P&amp;L: {formatINR(totalPositionsPnl)}
                </span>
                <span className="text-slate-500">·</span>
                <span className="text-amber-300">{openOrdersCount} Open</span>
              </span>
            ) : (
              'No active positions or orders today'
            )
          }
        />
      </div>
    </div>
  );
}

function Badge({ label, active }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
        active
          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
          : 'border-slate-700 bg-slate-800/60 text-slate-400'
      }`}
    >
      <Layers className="h-3 w-3" />
      {label}: {active ? 'On' : 'Off'}
    </span>
  );
}

function KpiCard({ title, value, sub, icon: Icon, accent }) {
  const accentMap = {
    emerald: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
    sky: 'bg-sky-500/15 text-sky-400 border-sky-500/30',
    indigo: 'bg-indigo-500/15 text-indigo-400 border-indigo-500/30',
    amber: 'bg-amber-500/15 text-amber-400 border-amber-500/30',
  };

  return (
    <div className="glass-panel rounded-2xl p-5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-400">{title}</span>
        <span className={`flex h-9 w-9 items-center justify-center rounded-xl border ${accentMap[accent]}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <div className="mt-3 text-2xl font-extrabold tracking-tight text-white tabular-nums">{value}</div>
      <div className="mt-1.5 text-xs text-slate-400 tabular-nums">{sub}</div>
    </div>
  );
}
