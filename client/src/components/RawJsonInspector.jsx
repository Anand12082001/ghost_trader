import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

export default function RawJsonInspector({ dashboard, authStatus }) {
  const sections = {
    'Auth & JWT Metadata': authStatus,
    'User Detail (/v1/user/detail)': dashboard?.rawResponses?.user || dashboard?.user || null,
    'Margins (/v1/margins/detail/user)': dashboard?.rawResponses?.margins || dashboard?.margins || null,
    'Holdings (/v1/holdings/user)': dashboard?.rawResponses?.holdings || dashboard?.holdings || null,
    'Positions (/v1/positions/user)':
      dashboard?.rawResponses?.positions ||
      {
        cash: dashboard?.rawResponses?.positionsCash,
        fno: dashboard?.rawResponses?.positionsFno,
      },
    'Orders (/v1/order/list)': dashboard?.rawResponses?.orders || dashboard?.orders || null,
    'Holdings LTP (/v1/live-data/ltp)':
      dashboard?.rawResponses?.holdingsLtp || dashboard?.liveLtpMap || null,
  };

  const keys = Object.keys(sections);
  const [selectedKey, setSelectedKey] = useState(keys[0]);
  const [copied, setCopied] = useState(false);

  const jsonText = JSON.stringify(sections[selectedKey], null, 2);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(jsonText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <div className="glass-panel rounded-2xl overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">Raw MONEY API JSON Inspector</h3>
          <p className="text-xs text-slate-400">
            Inspect raw endpoint payloads and per-endpoint HTTP status
          </p>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy JSON'}
        </button>
      </div>

      <div className="grid lg:grid-cols-12">
        <div className="border-b border-slate-800 bg-slate-950/60 p-3 lg:col-span-4 lg:border-b-0 lg:border-r">
          <div className="space-y-1">
            {keys.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setSelectedKey(k)}
                className={`w-full rounded-xl px-3 py-2 text-left text-xs font-medium transition ${
                  selectedKey === k
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                    : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                }`}
              >
                {k}
              </button>
            ))}
          </div>

          {dashboard?.endpointStatus && (
            <div className="mt-4 border-t border-slate-800 pt-3">
              <div className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Endpoint Health
              </div>
              <div className="space-y-1.5 text-xs">
                {Object.entries(dashboard.endpointStatus).map(([ep, st]) => (
                  <div
                    key={ep}
                    className="flex items-center justify-between rounded-lg bg-slate-900/80 px-2.5 py-1.5"
                  >
                    <span className="font-mono text-[11px] text-slate-300">{ep}</span>
                    <span
                      className={`text-[11px] font-semibold ${
                        st.ok ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {st.ok ? 'OK' : st.error?.code || 'ERR'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="p-4 lg:col-span-8">
          <pre className="max-h-[480px] overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-emerald-200">
            {jsonText}
          </pre>
        </div>
      </div>
    </div>
  );
}

