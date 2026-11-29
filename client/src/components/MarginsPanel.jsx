import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { formatINR } from '../utils/formatters.js';

export default function MarginsPanel({ margins }) {
  const hasNonZero = Boolean(
    margins &&
      (Number(margins.clear_cash) > 0 ||
        Number(margins.net_margin_used) > 0 ||
        Number(margins.collateral_available) > 0)
  );
  const [expanded, setExpanded] = useState(hasNonZero);

  if (!margins) {
    return null;
  }

  const eq = margins.equity_margin_details || {};
  const fno = margins.fno_margin_details || {};

  const rowsSummary = [
    { label: 'Clear Cash', val: margins.clear_cash },
    { label: 'Net Margin Used', val: margins.net_margin_used },
    { label: 'Collateral Available', val: margins.collateral_available },
    { label: 'Collateral Used', val: margins.collateral_used },
    { label: 'Adhoc Margin', val: margins.adhoc_margin },
    { label: 'Brokerage & Charges', val: margins.brokerage_and_charges },
  ];

  return (
    <div className="glass-panel rounded-2xl overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between px-5 py-3.5 text-left transition hover:bg-slate-800/40"
      >
        <div>
          <span className="text-sm font-semibold text-slate-100">
            Detailed Margin Breakdown (Cash, Equity &amp; F&amp;O)
          </span>
          <span className="ml-3 text-xs text-slate-400">
            Clear Cash: {formatINR(margins.clear_cash)} · Used: {formatINR(margins.net_margin_used)}
          </span>
        </div>
        <span className="inline-flex items-center gap-1 text-xs text-slate-400">
          {expanded ? 'Hide details' : 'View details'}
          {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </span>
      </button>

      {expanded && (
        <div className="grid gap-4 border-t border-slate-800 p-5 lg:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Account Cash &amp; Collateral
            </h3>
            <dl className="mt-3 divide-y divide-slate-800/80 text-xs">
              {rowsSummary.map((r) => (
                <div key={r.label} className="flex items-center justify-between py-2">
                  <dt className="text-slate-400">{r.label}</dt>
                  <dd className="font-semibold text-slate-100 tabular-nums">{formatINR(r.val)}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Equity Margin (CASH)
            </h3>
            <dl className="mt-3 divide-y divide-slate-800/80 text-xs">
              <Row label="Net Equity Margin Used" val={eq.net_equity_margin_used} />
              <Row label="CNC Delivery Used" val={eq.cnc_margin_used} />
              <Row label="MIS Intraday Used" val={eq.mis_margin_used} />
              <Row label="CNC Balance Available" val={eq.cnc_balance_available} highlight />
              <Row label="MIS Balance Available" val={eq.mis_balance_available} highlight />
            </dl>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Derivatives Margin (F&amp;O)
            </h3>
            <dl className="mt-3 divide-y divide-slate-800/80 text-xs">
              <Row label="Net F&O Margin Used" val={fno.net_fno_margin_used} />
              <Row label="SPAN Margin Used" val={fno.span_margin_used} />
              <Row label="Exposure Margin Used" val={fno.exposure_margin_used} />
              <Row label="Futures Available" val={fno.future_balance_available} highlight />
              <Row label="Option Buy Available" val={fno.option_buy_balance_available} highlight />
              <Row label="Option Sell Available" val={fno.option_sell_balance_available} highlight />
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ label, val, highlight = false }) {
  return (
    <div className="flex items-center justify-between py-2">
      <dt className="text-slate-400">{label}</dt>
      <dd className={`font-semibold tabular-nums ${highlight ? 'text-emerald-300' : 'text-slate-100'}`}>
        {formatINR(val)}
      </dd>
    </div>
  );
}
