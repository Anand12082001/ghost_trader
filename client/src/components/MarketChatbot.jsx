import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Bot,
  CandlestickChart,
  ChevronDown,
  ChevronUp,
  Layers,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatINR, formatNumber, formatPct } from '../utils/formatters.js';

const SUGGESTED_PROMPTS = [
  'sbi smc setup',
  'how about voltas stock ?',
  'voltas kaisa hai',
  'gold mcx',
  'crude oil future',
  'analyse VOLTAS, BLUESTAR, HAVELLS',
  'Run live Supertrend scanner on Nifty 50 & MCX',
  'What are MCX market hours?',
];

const RISK_STORAGE_KEY = 'gt_ok_jaanu_risk_profile';

function loadSavedRiskProfile() {
  try {
    const raw = localStorage.getItem(RISK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Number(parsed?.capital) > 0) {
      return { capital: Number(parsed.capital), riskPct: Number(parsed.riskPct || 1) };
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

function buildLoadingLabel(prompt = '') {
  const clean = String(prompt || '').trim();
  const up = clean.toUpperCase();
  if (/\b(GOLD|SILVER|CRUDE|NATURAL\s*GAS|COPPER|ZINC|MCX)\b/.test(up)) {
    return `Fetching live MCX contract specs, OI buildup & session hours for "${clean}"...`;
  }
  if (clean.length > 0 && clean.length <= 42) {
    return `Resolving symbol & fetching live data for "${clean}"...`;
  }
  return 'Resolving entities, fetching MTF charts, fundamentals & live feeds...';
}

function renderInlineSegments(text) {
  const segments = String(text || '').split(/(\*\*[^*]+\*\*|_[^_]+_)/g);
  return segments.map((seg, j) => {
    if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
      return (
        <strong key={j} className="font-bold text-white">
          {seg.slice(2, -2)}
        </strong>
      );
    }
    if (seg.startsWith('_') && seg.endsWith('_') && seg.length > 2) {
      return (
        <em key={j} className="text-[11px] text-slate-400 not-italic">
          {seg.slice(1, -1)}
        </em>
      );
    }
    return <span key={j}>{seg}</span>;
  });
}

function RichChatText({ text }) {
  const lines = String(text || '').split('\n');
  return (
    <div className="space-y-1.5 text-[12px] leading-relaxed text-slate-200">
      {lines.map((line, i) => {
        if (!line.trim()) return <div key={i} className="h-1" />;
        const isBullet = line.trim().startsWith('•') || line.trim().startsWith('- ');
        return (
          <div key={i} className={isBullet ? 'pl-1 text-slate-200/95' : 'text-slate-100'}>
            {renderInlineSegments(line)}
          </div>
        );
      })}
    </div>
  );
}

function CollapsibleAnalysisNotes({ text, defaultExpanded = false }) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const rawLines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length === 0) return null;

  const disclaimerLine = rawLines.find((l) => /SEBI|Educational analysis/i.test(l));
  const bodyLines = rawLines.filter((l) => l !== disclaimerLine);

  if (defaultExpanded) {
    return (
      <div className="mt-3 rounded-xl border border-white/10 bg-[#050a1c]/80 p-3">
        <RichChatText text={text} />
      </div>
    );
  }

  return (
    <div className="mt-3 space-y-2 border-t border-blue-400/15 pt-2.5">
      {bodyLines.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-400/25 bg-blue-500/10 px-2.5 py-1 text-[11px] font-bold text-cyan-200 transition hover:border-cyan-400/45 hover:bg-blue-500/20"
          >
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {expanded ? 'Hide Full 5-Layer Narrative & Scenarios' : 'Show Full 5-Layer Narrative & Scenarios'}
          </button>

          {expanded && (
            <div className="mt-2.5 rounded-xl border border-blue-400/15 bg-[#040819]/90 p-3">
              <RichChatText text={bodyLines.join('\n')} />
            </div>
          )}
        </div>
      )}

      {disclaimerLine && (
        <div className="text-[10px] leading-snug text-slate-400">
          {renderInlineSegments(disclaimerLine)}
        </div>
      )}
    </div>
  );
}

function biasStyle(bias) {
  const b = String(bias || '').toUpperCase();
  if (b.includes('BULL') || b === 'BUY') {
    return {
      pill: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
      accent: 'text-emerald-300',
      Icon: TrendingUp,
    };
  }
  if (b.includes('BEAR') || b === 'SELL') {
    return {
      pill: 'border-rose-400/40 bg-rose-500/15 text-rose-300',
      accent: 'text-rose-300',
      Icon: TrendingDown,
    };
  }
  return {
    pill: 'border-amber-400/40 bg-amber-500/15 text-amber-300',
    accent: 'text-amber-300',
    Icon: Activity,
  };
}

function formatSigned(val) {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return '—';
  return `${n > 0 ? '+' : ''}${formatNumber(n)}`;
}

function hasVisualCard(structured) {
  const m = structured?.mode;
  return (
    m === 'market_overview' ||
    m === 'instrument' ||
    m === 'option' ||
    m === 'commodity' ||
    (m === 'comparison' && structured?.items?.length >= 2) ||
    (m === 'screen_stocks' && structured?.items?.length > 0) ||
    (m === 'multi_instrument' && structured?.items?.length > 0)
  );
}

export default function MarketChatbot({
  contextSymbol = '',
  drawerMode = false,
  onSelectSymbol = null,
  niftyBias = null,
}) {
  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      role: 'assistant',
      timestamp: new Date().toISOString(),
      replyText:
        'Hi, I am **OK JAANU**, your conversational NSE/BSE & MCX AI analyst. Ask naturally in English or Hinglish (*"sbi smc setup"*, *"how about voltas stock?"*, *"voltas kaisa hai"*, *"gold mcx"*, *"analyse VOLTAS, BLUESTAR, HAVELLS"*) or ask about any indicator, fundamentals, NIFTY 50 & MCX Supertrend Scanner & EOD stats.',
      structured: null,
    },
  ]);
  const [input, setInput] = useState('');
  const [activeContextSymbol, setActiveContextSymbol] = useState(contextSymbol || '');
  const [sending, setSending] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState('Thinking & analysing live Ghost Trader data...');
  const [autoBootstrapped, setAutoBootstrapped] = useState(false);
  const [riskProfile, setRiskProfile] = useState(loadSavedRiskProfile);
  const [showRiskEditor, setShowRiskEditor] = useState(false);
  const [capitalDraft, setCapitalDraft] = useState(() => String(loadSavedRiskProfile()?.capital || '100000'));
  const [riskPctDraft, setRiskPctDraft] = useState(() => String(loadSavedRiskProfile()?.riskPct || '1'));
  const bottomRef = useRef(null);

  useEffect(() => {
    if (contextSymbol) {
      setActiveContextSymbol(contextSymbol);
    }
  }, [contextSymbol]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, sending]);

  const persistRiskProfile = (next) => {
    setRiskProfile(next);
    try {
      if (next?.capital > 0) localStorage.setItem(RISK_STORAGE_KEY, JSON.stringify(next));
      else localStorage.removeItem(RISK_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  const sendQuery = useCallback(
    async (textToSend) => {
      const prompt = String(textToSend || '').trim();
      if (!prompt || sending) return;

      const userMsg = {
        id: `u-${Date.now()}`,
        role: 'user',
        timestamp: new Date().toISOString(),
        replyText: prompt,
      };

      setMessages((prev) => [...prev, userMsg]);
      setInput('');
      setLoadingLabel(buildLoadingLabel(prompt));
      setSending(true);

      const historyPayload = messages.slice(-8).map((m) => ({
        role: m.role,
        text: m.replyText,
        resolvedSymbol: m.resolvedSymbol || null,
      }));

      try {
        const res = await api.askAnalyst({
          message: prompt,
          contextSymbol: activeContextSymbol,
          indicatorInterval: 15,
          history: historyPayload,
          riskProfile,
        });

        if (res?.riskProfile?.capital > 0) {
          persistRiskProfile(res.riskProfile);
          setCapitalDraft(String(res.riskProfile.capital));
          setRiskPctDraft(String(res.riskProfile.riskPct || 1));
        }

        const mode = res?.intent?.mode;
        if (
          res?.resolvedSymbol &&
          (mode === 'instrument' ||
            mode === 'option' ||
            mode === 'compare' ||
            mode === 'gann_symbol' ||
            mode === 'commodity' ||
            mode === 'multi_instrument')
        ) {
          setActiveContextSymbol(res.resolvedSymbol);
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            timestamp: res?.timestamp || new Date().toISOString(),
            replyText: res?.replyText || 'Analysis ready.',
            structured: res?.structured || null,
            resolvedSymbol: res?.resolvedSymbol,
            assistantEngine: res?.assistantEngine || 'ok_jaanu_ai',
            originalPrompt: prompt,
          },
        ]);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'assistant',
            isError: true,
            originalPrompt: prompt,
            timestamp: new Date().toISOString(),
            replyText: err?.message || 'Unable to fetch market data right now. Please tap Retry.',
            structured: { mode: 'upstream_error', canRetry: true, query: prompt },
          },
        ]);
      } finally {
        setSending(false);
      }
    },
    [activeContextSymbol, messages, riskProfile, sending]
  );

  // Auto-load a live market snapshot on first open of the dedicated AI Analyst tab
  useEffect(() => {
    if (!drawerMode && !autoBootstrapped) {
      setAutoBootstrapped(true);
      sendQuery('Analyse all market data today');
    }
  }, [drawerMode, autoBootstrapped, sendQuery]);

  const handleSubmit = (e) => {
    e.preventDefault();
    sendQuery(input);
  };

  const handleReset = () => {
    setActiveContextSymbol('');
    setMessages([
      {
        id: `welcome-${Date.now()}`,
        role: 'assistant',
        timestamp: new Date().toISOString(),
        replyText:
          'Chat cleared. Ask me anything — live time & market hours, NIFTY 50 & MCX Supertrend Scanner, EOD report stats, trading concepts, risk calculations, or any Stock / Index / Option contract!',
        structured: null,
      },
    ]);
  };

  const renderChatColumn = () => (
    <div
      className={`glass-panel flex flex-col overflow-hidden rounded-2xl ${
        drawerMode
          ? 'h-[min(75vh,680px)]'
          : 'h-[min(76vh,780px)] min-h-[460px] sm:min-h-[600px]'
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-400/15 bg-[#060c22]/95 px-3.5 py-2.5 sm:px-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 via-indigo-500 to-cyan-400 text-white shadow-md shadow-blue-500/30 sm:h-9 sm:w-9">
            <Bot className="h-4 w-4 sm:h-4.5 sm:w-4.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-sm font-extrabold text-white">OK JAANU · AI Assistant</h3>
              <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                AI + LIVE DATA
              </span>
            </div>
            <p className="truncate text-[11px] text-slate-400">
              SMC · MTF Structure · Fundamentals · Options · MCX
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowRiskEditor((v) => !v)}
            title="Set Capital & Risk % for Position Sizing"
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-2 py-1 text-[10px] font-bold text-emerald-200 hover:border-emerald-400/50"
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span>
              {riskProfile?.capital > 0
                ? `₹${formatNumber(riskProfile.capital)} · ${riskProfile.riskPct || 1}%`
                : 'Risk Profile'}
            </span>
          </button>
          {activeContextSymbol && (
            <button
              type="button"
              onClick={() => setActiveContextSymbol('')}
              title="Clear stock focus"
              className="inline-flex items-center gap-1 rounded-lg border border-blue-400/25 bg-blue-500/10 px-2 py-1 text-[10px] font-bold text-blue-200 hover:border-rose-400/40 hover:text-rose-200"
            >
              <span>Focus: {activeContextSymbol}</span>
              <X className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            onClick={handleReset}
            title="Clear conversation"
            className="rounded-lg border border-slate-700/70 bg-white/5 p-1.5 text-slate-400 hover:border-rose-400/40 hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {showRiskEditor && (
        <div className="flex flex-wrap items-center gap-2 border-b border-emerald-400/15 bg-[#050d1e] px-4 py-2 text-[11px]">
          <span className="font-bold text-emerald-300">Capital &amp; Risk:</span>
          <input
            type="number"
            min="1000"
            step="1000"
            value={capitalDraft}
            onChange={(e) => setCapitalDraft(e.target.value)}
            placeholder="Capital ₹"
            className="w-28 rounded-lg border border-emerald-400/25 bg-[#040714] px-2 py-1 text-white"
          />
          <input
            type="number"
            min="0.25"
            max="10"
            step="0.25"
            value={riskPctDraft}
            onChange={(e) => setRiskPctDraft(e.target.value)}
            placeholder="Risk %"
            className="w-20 rounded-lg border border-emerald-400/25 bg-[#040714] px-2 py-1 text-white"
          />
          <button
            type="button"
            onClick={() => {
              const cap = Number(capitalDraft);
              const pct = Number(riskPctDraft || 1);
              if (cap > 0) {
                persistRiskProfile({ capital: cap, riskPct: pct > 0 ? pct : 1 });
              } else {
                persistRiskProfile(null);
              }
              setShowRiskEditor(false);
            }}
            className="rounded-lg bg-emerald-500/25 px-2.5 py-1 font-bold text-emerald-200 hover:bg-emerald-500/40"
          >
            Save
          </button>
        </div>
      )}

      {/* Quick Prompts */}
      <div className="flex gap-1.5 overflow-x-auto border-b border-blue-400/15 bg-[#040817]/80 px-3 py-2">
        {SUGGESTED_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={sending}
            onClick={() => sendQuery(q)}
            className="shrink-0 rounded-full border border-blue-400/25 bg-blue-500/10 px-2.5 py-1 text-[11px] font-semibold text-blue-200 transition hover:border-cyan-400/50 hover:bg-blue-500/20 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Messages Feed */}
      <div className="flex-1 space-y-4 overflow-y-auto px-3 py-3 sm:px-4 sm:py-4">
        {messages.map((msg) =>
          msg.role === 'user' ? (
            <div key={msg.id} className="flex justify-end">
              <div className="max-w-[84%] rounded-2xl rounded-tr-sm border border-blue-400/35 bg-gradient-to-r from-blue-600/85 to-cyan-600/75 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-blue-950/50">
                {msg.replyText}
              </div>
            </div>
          ) : (
            <div key={msg.id} className="space-y-3">
              <div
                className={`rounded-2xl rounded-tl-sm border p-3.5 sm:p-4 text-xs leading-relaxed ${
                  msg.isError
                    ? 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                    : 'border-blue-400/20 bg-[#070d24]/95 text-slate-200'
                }`}
              >
                {/* Plain/clarification/error responses keep text at the top */}
                {!hasVisualCard(msg.structured) && <RichChatText text={msg.replyText} />}

                {msg.structured?.mode === 'market_overview' && (
                  <OverviewCard
                    data={msg.structured}
                    compact={drawerMode}
                    onInspectSymbol={(sym) =>
                      sendQuery(`${sym} detailed market structure, support, resistance, pivot levels and entry`)
                    }
                  />
                )}

                {msg.structured?.mode === 'comparison' && msg.structured?.items?.length >= 2 && (
                  <div className={`grid gap-2.5 ${drawerMode ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'}`}>
                    {msg.structured.items.map((item) => {
                      const st = biasStyle(item.entryPlan?.bias);
                      return (
                        <div key={item.symbol} className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3 text-xs tabular-nums">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-black text-white">{item.symbol}</span>
                              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${st.pill}`}>
                                {item.entryPlan?.bias || 'NEUTRAL'}
                              </span>
                            </div>
                            <span className="font-extrabold text-cyan-300">
                              {formatINR(item.spotPrice)} ({formatPct(item.dayChangePct)})
                            </span>
                          </div>
                          <div className="mt-2 grid grid-cols-3 gap-1.5 text-[11px]">
                            <div className="rounded-lg bg-white/[0.04] px-2 py-1">
                              <div className="text-[9px] text-slate-400">RSI (14)</div>
                              <div className="font-bold text-white">{item.indicators?.rsi14 ?? '—'}</div>
                            </div>
                            <div className="rounded-lg bg-rose-500/10 px-2 py-1">
                              <div className="text-[9px] text-rose-300">Stop Loss</div>
                              <div className="font-bold text-rose-200">{formatINR(item.entryPlan?.stopLoss)}</div>
                            </div>
                            <div className="rounded-lg bg-emerald-500/10 px-2 py-1">
                              <div className="text-[9px] text-emerald-300">Target 1</div>
                              <div className="font-bold text-emerald-200">{formatINR(item.entryPlan?.target1)}</div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {msg.structured?.mode === 'screen_stocks' && msg.structured?.items?.length > 0 && (
                  <div className="space-y-2 tabular-nums">
                    {msg.structured.items.map((item) => {
                      const isSell = String(item.direction || '').toUpperCase() === 'SELL';
                      return (
                        <button
                          key={item.symbol}
                          type="button"
                          onClick={() =>
                            sendQuery(`${item.symbol} detailed market structure, support, resistance, pivot levels and entry`)
                          }
                          className="w-full rounded-xl border border-blue-400/20 bg-[#050a1c] p-3 text-left transition hover:border-cyan-400/50"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-black text-white">{item.symbol}</span>
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-black ${
                                  isSell
                                    ? 'bg-rose-500/20 text-rose-300'
                                    : 'bg-emerald-500/20 text-emerald-300'
                                }`}
                              >
                                {item.direction}
                              </span>
                              <span className="text-[10px] text-slate-400">{item.badge}</span>
                            </div>
                            <span className="text-xs font-bold text-cyan-300">
                              {formatINR(item.ltp)} ({formatPct(item.pctChange)})
                            </span>
                          </div>
                          <div className="mt-1.5 grid grid-cols-2 gap-1.5 text-[11px] text-slate-300 sm:grid-cols-4">
                            <div>Entry: <strong className="text-white">{item.entryZone}</strong></div>
                            <div>SL: <strong className="text-rose-200">{formatINR(item.stopLoss)}</strong></div>
                            <div>T1: <strong className="text-emerald-200">{formatINR(item.target1)}</strong></div>
                            <div>T2: <strong className="text-emerald-200">{formatINR(item.target2)}</strong></div>
                          </div>
                          {(item.mtfAlignment || item.fundamentalVerdict || item.newsSentiment || item.candlePattern || item.chartPattern) && (
                            <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
                              {item.mtfAlignment && (
                                <span className="rounded bg-blue-500/15 px-1.5 py-0.5 font-semibold text-cyan-200">
                                  {item.mtfAlignment}
                                </span>
                              )}
                              {item.candlePattern && (
                                <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-cyan-200">
                                  Candle: {item.candlePattern}
                                </span>
                              )}
                              {item.chartPattern && (
                                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-200">
                                  Chart: {item.chartPattern}
                                </span>
                              )}
                              {item.fundamentalVerdict && (
                                <span className="rounded bg-indigo-500/15 px-1.5 py-0.5 text-indigo-200">
                                  {item.fundamentalVerdict}
                                </span>
                              )}
                              {item.newsSentiment && (
                                <span className="rounded bg-white/10 px-1.5 py-0.5 text-slate-200">
                                  News: {item.newsSentiment}
                                </span>
                              )}
                            </div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {(msg.structured?.mode === 'instrument' || msg.structured?.mode === 'option') && (
                  <InstrumentAnalysisCard
                    data={msg.structured}
                    compact={drawerMode}
                    onAskPrompt={(q) => sendQuery(q)}
                    onSelectSymbol={onSelectSymbol}
                  />
                )}

                {msg.structured?.mode === 'commodity' && (
                  <McxCommodityCard data={msg.structured} compact={drawerMode} onAskPrompt={(q) => sendQuery(q)} />
                )}

                {msg.structured?.mode === 'multi_instrument' && msg.structured?.items?.length > 0 && (
                  <div className={`grid gap-2 ${drawerMode ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'} tabular-nums`}>
                    {msg.structured.items.map((item) => (
                      <button
                        key={item.symbol}
                        type="button"
                        onClick={() => sendQuery(`Analyse ${item.symbol}`)}
                        className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3 text-left transition hover:border-cyan-400/50"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-black text-white">{item.symbol}</span>
                          <span className="font-bold text-cyan-300">
                            {formatINR(item.spotPrice)} ({formatPct(item.dayChangePct)})
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-slate-300">
                          Bias <b className="text-white">{item.entryPlan?.bias || '—'}</b> · RSI{' '}
                          <b className="text-white">{item.indicators?.rsi14 ?? '—'}</b> · Fund{' '}
                          <b className="text-cyan-200">{item.fundamentals?.verdict || '—'}</b>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {/* Visual cards put detailed prose + scenarios right underneath */}
                {hasVisualCard(msg.structured) && (
                  <CollapsibleAnalysisNotes
                    text={msg.replyText}
                    defaultExpanded={Boolean(msg.structured?.specificIndicator)}
                  />
                )}

                {msg.structured?.mode === 'clarification' && msg.structured?.clarificationOptions?.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2 border-t border-amber-400/20 pt-3">
                    {msg.structured.clarificationOptions.map((opt) => (
                      <button
                        key={`${opt.symbol}-${opt.exchange}`}
                        type="button"
                        onClick={() => sendQuery(`Analyse ${opt.symbol}`)}
                        className="rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-1.5 text-[11px] font-bold text-amber-200 transition hover:border-amber-300 hover:bg-amber-500/25"
                      >
                        {opt.symbol} · {opt.label} ({opt.exchange})
                      </button>
                    ))}
                  </div>
                )}

                {msg.structured?.mode === 'not_found' && msg.structured?.didYouMean?.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2 border-t border-blue-400/15 pt-3">
                    <span className="w-full text-[10px] font-bold text-slate-400 uppercase">Did You Mean:</span>
                    {msg.structured.didYouMean.map((sug) => (
                      <button
                        key={`${sug.symbol}-${sug.exchange}`}
                        type="button"
                        onClick={() => sendQuery(`Analyse ${sug.symbol}`)}
                        className="rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-3 py-1.5 text-[11px] font-bold text-cyan-200 transition hover:bg-cyan-500/25"
                      >
                        {sug.symbol} — {sug.label}
                      </button>
                    ))}
                  </div>
                )}

                {msg.structured?.mode === 'upstream_error' && msg.structured?.canRetry && msg.originalPrompt && (
                  <div className="mt-3 border-t border-rose-400/20 pt-3">
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => sendQuery(msg.originalPrompt)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/40 bg-rose-500/20 px-3 py-1.5 text-[11px] font-bold text-rose-200 hover:bg-rose-500/30 disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Retry Request
                    </button>
                  </div>
                )}

                {Array.isArray(msg.structured?.followUpChips) && msg.structured.followUpChips.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5 border-t border-white/10 pt-2.5">
                    {msg.structured.followUpChips.map((chip) => (
                      <button
                        key={chip.label}
                        type="button"
                        disabled={sending}
                        onClick={() => sendQuery(chip.query)}
                        className="rounded-lg border border-blue-400/25 bg-blue-500/10 px-2.5 py-1 text-[10px] font-bold text-cyan-200 transition hover:border-cyan-400/50 hover:bg-blue-500/25 disabled:opacity-50"
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )
        )}

        {sending && (
          <div className="flex items-center gap-2.5 rounded-2xl border border-blue-400/20 bg-[#070d24]/85 px-4 py-3 text-xs text-blue-300">
            <Sparkles className="h-4 w-4 shrink-0 animate-pulse text-cyan-400" />
            <span>{loadingLabel}</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input Bar */}
      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-blue-400/15 bg-[#060c22]/95 p-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder='Ask anything (e.g. "sbi smc setup", "voltas vwap", "gold mcx")...'
          className="flex-1 rounded-xl border border-blue-400/20 bg-[#040714] px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:border-cyan-400/60 focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="btn-electric inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold text-white disabled:opacity-45"
        >
          <Send className="h-3.5 w-3.5" />
          Ask
        </button>
      </form>
    </div>
  );

  if (drawerMode) {
    return renderChatColumn();
  }

  return (
    <div className="grid gap-5 lg:grid-cols-12">
      {/* Left Market Context Sidebar */}
      <aside className="space-y-4 lg:col-span-4">
        <div className="glass-panel rounded-2xl p-5">
          <div className="flex items-center gap-2 text-xs font-extrabold tracking-wider text-blue-300 uppercase">
            <Layers className="h-4 w-4 text-cyan-400" />
            Live Market Desk Tools
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            OK JAANU analyses Weekly, Daily, Hourly, 15m &amp; 5m charts, SMC Setup (BOS/CHoCH, Order Blocks, FVG), Candlestick &amp; Chart Patterns, Fundamentals, Live News &amp; Option Chains.
          </p>

          {niftyBias && (
            <div className="mt-4 rounded-xl border border-blue-400/15 bg-[#050a1c] p-3 text-xs tabular-nums">
              <div className="text-[10px] font-bold text-slate-400 uppercase">
                Current NIFTY Weighted Bias
              </div>
              <div className="mt-1.5 flex items-center justify-between">
                <span className="font-extrabold text-rose-300">SELL {niftyBias.sellPct}%</span>
                <span className="rounded bg-white/5 px-2 py-0.5 text-[10px] font-bold text-white">
                  {niftyBias.dominant}
                </span>
                <span className="font-extrabold text-emerald-300">BUY {niftyBias.buyPct}%</span>
              </div>
            </div>
          )}

          <div className="mt-4 space-y-2">
            <div className="text-[11px] font-bold text-slate-300 uppercase">
              Quick One-Click Analysis
            </div>
            <div className="grid grid-cols-2 gap-2">
              {['NIFTY', 'BANKNIFTY', 'SENSEX', 'RELIANCE', 'HDFCBANK', 'TCS', 'INFY', 'SBIN'].map(
                (sym) => (
                  <button
                    key={sym}
                    type="button"
                    disabled={sending}
                    onClick={() =>
                      sendQuery(`${sym} detailed market structure, support, resistance, pivot levels and entry`)
                    }
                    className="flex items-center justify-between rounded-xl border border-blue-400/15 bg-white/[0.03] px-3 py-2 text-xs font-bold text-slate-200 transition hover:border-blue-400/45 hover:bg-blue-500/15 disabled:opacity-50"
                  >
                    <span>{sym}</span>
                    <ArrowUpRight className="h-3.5 w-3.5 text-cyan-300" />
                  </button>
                )
              )}
            </div>
          </div>

          <div className="mt-4 space-y-2 border-t border-blue-400/10 pt-3">
            <div className="text-[11px] font-bold text-slate-300 uppercase">
              Sample Option &amp; SMC Queries
            </div>
            {[
              'SBIN smc setup',
              'NIFTY 25600 PE option entry',
              'NIFTY 25700 CE option analysis',
              'BANKNIFTY best option entry',
            ].map((q) => (
              <button
                key={q}
                type="button"
                disabled={sending}
                onClick={() => sendQuery(q)}
                className="flex w-full items-center justify-between rounded-xl border border-cyan-400/15 bg-cyan-500/[0.06] px-3 py-2 text-left text-[11px] font-semibold text-cyan-200 transition hover:border-cyan-400/45 hover:bg-cyan-500/15 disabled:opacity-50"
              >
                <span>{q}</span>
                <Target className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
              </button>
            ))}
          </div>
        </div>
      </aside>

      {/* Main Chat Window */}
      <div className="lg:col-span-8">{renderChatColumn()}</div>
    </div>
  );
}

function OverviewCard({ data, compact = false, onInspectSymbol }) {
  return (
    <div className="space-y-3 tabular-nums">
      {data.indices?.length > 0 && (
        <div className={`grid gap-2.5 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-3'}`}>
          {data.indices.map((idx) => {
            const st = biasStyle(idx.sentiment);
            return (
              <button
                key={idx.symbol}
                type="button"
                onClick={() => onInspectSymbol(idx.symbol)}
                className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3 text-left transition hover:border-cyan-400/50"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-extrabold text-white">{idx.symbol}</span>
                  <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${st.pill}`}>
                    {idx.sentiment}
                  </span>
                </div>
                <div className="mt-1.5 text-xs text-slate-300">
                  Spot <strong className="text-white">{formatNumber(idx.spotPrice, 2)}</strong> →{' '}
                  <strong className="text-cyan-300">{formatNumber(idx.predictedLevel, 2)}</strong>
                </div>
                <div className="mt-1 text-[11px] text-slate-400">
                  Sup {formatNumber(idx.support)} · Res {formatNumber(idx.resistance)} · PCR {idx.pcr}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {(data.buyTargets?.length > 0 || data.sellTargets?.length > 0) && (
        <div className={`grid gap-2.5 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'}`}>
          <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] p-3">
            <div className="text-[10px] font-bold text-emerald-300 uppercase">
              Top Buy Target Stocks (Tap for Setup)
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {data.buyTargets.map((s) => (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => onInspectSymbol(s.symbol)}
                  className="rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25"
                >
                  {s.symbol} ({formatPct(s.pctChange)})
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-rose-400/20 bg-rose-500/[0.06] p-3">
            <div className="text-[10px] font-bold text-rose-300 uppercase">
              Top Sell Target Stocks (Tap for Setup)
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {data.sellTargets.map((s) => (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => onInspectSymbol(s.symbol)}
                  className="rounded-lg border border-rose-400/30 bg-rose-500/15 px-2.5 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/25"
                >
                  {s.symbol} ({formatPct(s.pctChange)})
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SmcSetupCard({ smc, compact = false }) {
  if (!smc) return null;
  const st = biasStyle(smc.bias);
  return (
    <div className="rounded-xl border border-violet-400/30 bg-[#070b22] p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-extrabold tracking-wide text-violet-300 uppercase">
          SMC Setup · BOS/CHoCH, Order Blocks, FVG &amp; Liquidity
        </span>
        <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-extrabold ${st.pill}`}>
          {smc.signal || 'NEUTRAL SMC'} ({smc.score ?? 50}/100)
        </span>
      </div>
      {smc.available ? (
        <div className={`mt-2.5 grid gap-2 ${compact ? 'grid-cols-2' : 'grid-cols-2 xl:grid-cols-4'} text-[11px]`}>
          <div className="rounded-lg border border-white/[0.06] bg-white/[0.03] p-2.5">
            <div className="text-[10px] text-slate-400">Structure Event</div>
            <div className="mt-0.5 font-extrabold text-cyan-200">{smc.structureEvent}</div>
            <div className="mt-0.5 text-[10px] text-slate-400">
              Intraday: <b className="text-slate-200">{smc.intradayTrend}</b> · HTF: <b className="text-slate-200">{smc.htfTrend}</b>
            </div>
          </div>
          <div className="rounded-lg border border-white/[0.06] bg-white/[0.03] p-2.5">
            <div className="text-[10px] text-slate-400">Dealing Range Zone</div>
            <div className="mt-0.5 font-extrabold text-white">
              {smc.zone} ({smc.rangePositionPct}%)
            </div>
            <div className="mt-0.5 text-[10px] text-slate-400">
              Eq: <b className="text-cyan-200">{formatINR(smc.equilibrium)}</b>
            </div>
          </div>
          <div className="rounded-lg border border-white/[0.06] bg-white/[0.03] p-2.5">
            <div className="text-[10px] text-slate-400">Order Block &amp; FVG</div>
            <div className="mt-0.5 font-bold text-amber-200">{smc.orderBlock?.activeLabel}</div>
            <div className="mt-0.5 text-[10px] text-slate-300">{smc.fvg?.activeLabel}</div>
          </div>
          <div className="rounded-lg border border-white/[0.06] bg-white/[0.03] p-2.5">
            <div className="text-[10px] text-slate-400">Liquidity Sweep</div>
            <div className="mt-0.5 font-extrabold text-emerald-200">{smc.liquidity?.sweepLabel}</div>
            <div className="mt-0.5 text-[10px] text-slate-400">
              BSL {formatNumber(smc.liquidity?.buySideLevel)} · SSL {formatNumber(smc.liquidity?.sellSideLevel)}
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-2 text-[11px] text-slate-400">{smc.summary}</div>
      )}
    </div>
  );
}

function SingleIndicatorCard({ data }) {
  const { specificIndicator, spotPrice, indicators = {}, pivots, optionChainSummary, multiTimeframe } = data || {};
  if (!specificIndicator || specificIndicator === 'SMC') return null;

  const tiles = [];
  let title = `${specificIndicator} Live Snapshot`;
  let statusBadge = 'INDICATOR FOCUS';
  let statusTone = 'border-violet-400/35 bg-violet-500/15 text-violet-200';

  if (specificIndicator === 'RSI') {
    const rsi = indicators.rsi14;
    title = 'RSI (14) Momentum Focus';
    statusBadge = rsi >= 75 ? 'OVERBOUGHT' : rsi >= 55 ? 'BULLISH ZONE' : rsi <= 25 ? 'OVERSOLD' : rsi <= 45 ? 'BEARISH ZONE' : 'NEUTRAL 45–55';
    statusTone = rsi >= 55 && rsi < 75 ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300' : rsi <= 45 && rsi > 25 ? 'border-rose-400/35 bg-rose-500/15 text-rose-300' : 'border-amber-400/35 bg-amber-500/15 text-amber-300';
    tiles.push({ label: '15m RSI (14)', value: rsi ?? 'N/A', tone: 'text-white' });
    tiles.push({ label: '1H / Daily RSI', value: `${multiTimeframe?.timeframes?.hourly?.rsi14 ?? '—'} / ${multiTimeframe?.timeframes?.daily?.rsi14 ?? '—'}`, tone: 'text-cyan-200' });
  } else if (specificIndicator === 'VWAP') {
    const vwap = indicators.vwap;
    const above = vwap != null && spotPrice >= vwap;
    title = 'Intraday VWAP Benchmark';
    statusBadge = vwap == null ? 'UNAVAILABLE' : above ? 'ABOVE VWAP (BULLISH)' : 'BELOW VWAP (BEARISH)';
    statusTone = above ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300' : 'border-rose-400/35 bg-rose-500/15 text-rose-300';
    tiles.push({ label: 'Session VWAP', value: vwap != null ? formatINR(vwap) : 'N/A', tone: 'text-cyan-200' });
    tiles.push({
      label: 'Spot vs VWAP',
      value: vwap != null ? `${spotPrice >= vwap ? '+' : '-'}${formatINR(Math.abs(spotPrice - vwap))}` : '—',
      tone: above ? 'text-emerald-300' : 'text-rose-300',
    });
  } else if (specificIndicator === 'SUPERTREND') {
    const isBuy = indicators.supertrendTrend === 1;
    title = 'Supertrend (10, 3) Trend Filter';
    statusBadge = isBuy ? 'BUY REGIME' : 'SELL REGIME';
    statusTone = isBuy ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300' : 'border-rose-400/35 bg-rose-500/15 text-rose-300';
    tiles.push({ label: 'Supertrend Level', value: formatINR(indicators.supertrend), tone: isBuy ? 'text-emerald-300' : 'text-rose-300' });
    tiles.push({ label: 'Regime Flip Trigger', value: `${isBuy ? 'Close below' : 'Close above'} ${formatINR(indicators.supertrend)}`, tone: 'text-slate-200' });
  } else if (specificIndicator === 'MACD') {
    const hist = indicators.macd != null && indicators.macdSignal != null ? Number((indicators.macd - indicators.macdSignal).toFixed(2)) : null;
    title = 'MACD (12, 26, 9) Momentum';
    statusBadge = hist == null ? 'N/A' : hist >= 0 ? 'BULLISH CROSS' : 'BEARISH CROSS';
    statusTone = hist >= 0 ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300' : 'border-rose-400/35 bg-rose-500/15 text-rose-300';
    tiles.push({ label: 'MACD / Signal', value: `${indicators.macd ?? '—'} / ${indicators.macdSignal ?? '—'}`, tone: 'text-white' });
    tiles.push({ label: 'Histogram', value: hist != null ? `${hist >= 0 ? '+' : ''}${hist}` : '—', tone: hist >= 0 ? 'text-emerald-300' : 'text-rose-300' });
  } else if (specificIndicator === 'EMA') {
    title = 'EMA Moving Averages';
    const bull = indicators.ema30 && indicators.ema100 && indicators.ema30 >= indicators.ema100;
    statusBadge = bull ? 'EMA 30 > 100' : 'EMA 30 < 100';
    statusTone = bull ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300' : 'border-rose-400/35 bg-rose-500/15 text-rose-300';
    tiles.push({ label: '15m EMA 30 / 100', value: `${formatNumber(indicators.ema30, 0)} / ${formatNumber(indicators.ema100, 0)}`, tone: 'text-cyan-200' });
    tiles.push({ label: 'Daily EMA 50 / 200', value: `${formatNumber(indicators.dailyEma50, 0)} / ${formatNumber(indicators.dailyEma200, 0)}`, tone: 'text-white' });
  } else if (specificIndicator === 'BOLLINGER') {
    const bb = indicators.bollinger;
    title = 'Bollinger Bands (20, 2)';
    tiles.push({ label: 'Upper / Mid (SMA20)', value: bb ? `${formatINR(bb.upper)} / ${formatINR(bb.middle)}` : 'N/A', tone: 'text-white' });
    tiles.push({ label: 'Lower Band', value: bb ? formatINR(bb.lower) : 'N/A', tone: 'text-cyan-200' });
  } else if (specificIndicator === 'ATR') {
    title = 'ATR (14) Volatility Sizing';
    tiles.push({ label: '15m ATR (14)', value: indicators.atr14 != null ? formatINR(indicators.atr14) : 'N/A', tone: 'text-cyan-200' });
    tiles.push({ label: '1.5× Move Ref', value: indicators.atr14 != null ? formatINR(indicators.atr14 * 1.5) : '—', tone: 'text-white' });
  } else if (specificIndicator === 'CPR' && pivots?.cpr) {
    title = `CPR Range (${pivots.referenceDate})`;
    statusBadge = pivots.cpr.regime || 'CPR';
    tiles.push({ label: 'BC / Pivot / TC', value: `${formatNumber(pivots.cpr.bc, 1)} · ${formatNumber(pivots.cpr.pivot, 1)} · ${formatNumber(pivots.cpr.tc, 1)}`, tone: 'text-cyan-200' });
    tiles.push({ label: 'CPR Width %', value: `${pivots.cpr.widthPct ?? '—'}%`, tone: 'text-white' });
  } else if (specificIndicator === 'OI_PCR') {
    title = 'Option Chain OI, PCR & Max Pain';
    if (optionChainSummary) {
      statusBadge = `${optionChainSummary.oiSentiment || ''} · PCR ${optionChainSummary.pcr}`;
      tiles.push({ label: 'PCR / Max Pain', value: `${optionChainSummary.pcr} / ${formatINR(optionChainSummary.levels?.maxPain)}`, tone: 'text-amber-200' });
      tiles.push({ label: 'Put Sup / Call Res', value: `${optionChainSummary.levels?.support ?? '—'} / ${optionChainSummary.levels?.resistance ?? '—'}`, tone: 'text-cyan-200' });
    } else {
      tiles.push({ label: 'Option Chain', value: 'Unavailable for cash-only script', tone: 'text-slate-300' });
    }
  }

  return (
    <div className="rounded-xl border border-violet-400/25 bg-[#070b22] p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-extrabold text-violet-300 uppercase">{title}</span>
        <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-extrabold ${statusTone}`}>
          {statusBadge}
        </span>
      </div>
      {tiles.length > 0 && (
        <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {tiles.map((t) => (
            <div key={t.label} className="rounded-lg border border-white/[0.06] bg-white/[0.03] p-2.5">
              <div className="text-[10px] text-slate-400">{t.label}</div>
              <div className={`mt-0.5 text-xs font-extrabold tabular-nums ${t.tone}`}>{t.value}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function InstrumentAnalysisCard({ data, compact = false, onAskPrompt, onSelectSymbol }) {
  const {
    symbol,
    exchange,
    spotPrice,
    dayChangePct,
    specificIndicator,
    smc,
    marketStructure,
    multiTimeframe,
    fundamentals,
    newsAndEvents,
    pivots,
    indicators,
    excelRow,
    optionChainSummary,
    entryPlan,
  } = data;
  const meta = biasStyle(specificIndicator === 'SMC' && smc ? smc.bias : entryPlan?.bias);
  const BiasIcon = meta.Icon;

  const tfList = multiTimeframe?.timeframes
    ? [
        multiTimeframe.timeframes.weekly,
        multiTimeframe.timeframes.daily,
        multiTimeframe.timeframes.hourly,
        multiTimeframe.timeframes.lower,
        multiTimeframe.timeframes.scalp5m,
      ].filter(Boolean)
    : [];

  const nearestSupport = entryPlan?.supports?.[0]?.price ?? marketStructure?.intraday?.lastSwingLow;
  const nearestResistance = entryPlan?.resistances?.[0]?.price ?? marketStructure?.intraday?.lastSwingHigh;

  return (
    <div className="space-y-3 tabular-nums">
      {/* Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-blue-400/25 bg-[#050a1c] p-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-black tracking-tight text-white">{symbol}</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-300">
              {exchange}
            </span>
            {specificIndicator && (
              <span className="rounded border border-violet-400/35 bg-violet-500/15 px-2 py-0.5 text-[10px] font-bold text-violet-200">
                {specificIndicator} Focus
              </span>
            )}
            <span className="text-base font-black text-cyan-300">{formatINR(spotPrice)}</span>
            <span
              className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${
                Number(dayChangePct) >= 0 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
              }`}
            >
              {formatPct(dayChangePct)}
            </span>
          </div>
          {excelRow && !specificIndicator && (
            <div className="mt-1 text-[11px] text-slate-400">
              Excel Scanner: <span className="font-bold text-blue-300">{excelRow.signal}</span> · Day Range{' '}
              <span className="text-slate-200">{formatINR(excelRow.low)} – {formatINR(excelRow.high)}</span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-extrabold ${meta.pill}`}>
            <BiasIcon className="h-3.5 w-3.5 shrink-0" />
            <span>{specificIndicator === 'SMC' && smc ? smc.signal : entryPlan?.bias}</span>
          </span>
          {onSelectSymbol && (
            <button
              type="button"
              onClick={() => onSelectSymbol(symbol)}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-400/30 bg-blue-500/15 px-2.5 py-1 text-[11px] font-bold text-blue-200 hover:bg-blue-500/25"
            >
              <CandlestickChart className="h-3.5 w-3.5" />
              Chart
            </button>
          )}
        </div>
      </div>

      {/* Focused Single-Indicator Card */}
      {specificIndicator === 'SMC' && <SmcSetupCard smc={smc} compact={compact} />}
      {specificIndicator && specificIndicator !== 'SMC' && <SingleIndicatorCard data={data} />}

      {!specificIndicator && (
        <>
          {/* CORE AT-A-GLANCE SNAPSHOT (Captures key actionable signals in 1 look) */}
          <div className={`grid gap-2 ${compact ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
            <div className="rounded-xl border border-cyan-400/20 bg-cyan-500/[0.06] p-2.5">
              <div className="text-[10px] font-bold text-cyan-300 uppercase">Core Signal</div>
              <div className="mt-0.5 text-xs font-black text-white">{entryPlan?.action || entryPlan?.bias || 'ANALYSING'}</div>
              <div className="mt-0.5 text-[10px] text-slate-300">R:R {entryPlan?.riskReward || '—'}</div>
            </div>
            <div className="rounded-xl border border-blue-400/20 bg-blue-500/[0.06] p-2.5">
              <div className="text-[10px] font-bold text-blue-300 uppercase">MTF Alignment</div>
              <div className="mt-0.5 text-xs font-black text-white">
                {multiTimeframe?.alignmentLabel || marketStructure?.intraday?.trend || '—'}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-300">
                15m RSI <b className="text-cyan-200">{indicators?.rsi14 ?? '—'}</b> ·{' '}
                <span className={indicators?.supertrendTrend === 1 ? 'text-emerald-300 font-bold' : 'text-rose-300 font-bold'}>
                  ST {indicators?.supertrendTrend === 1 ? 'BUY' : 'SELL'}
                </span>
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#050a1c] p-2.5">
              <div className="text-[10px] font-bold text-slate-400 uppercase">Key Guardrails</div>
              <div className="mt-0.5 text-xs font-extrabold text-emerald-300">
                S: {nearestSupport ? formatINR(nearestSupport) : '—'}
              </div>
              <div className="mt-0.5 text-xs font-extrabold text-rose-300">
                R: {nearestResistance ? formatINR(nearestResistance) : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-violet-400/25 bg-violet-500/[0.06] p-2.5">
              <div className="text-[10px] font-bold text-violet-300 uppercase">SMC / Options Flow</div>
              <div className="mt-0.5 text-xs font-extrabold text-white">
                {smc?.available ? smc.structureEvent : optionChainSummary ? `PCR ${optionChainSummary.pcr}` : 'NEUTRAL'}
              </div>
              <div className="mt-0.5 text-[10px] text-slate-300">
                {smc?.available
                  ? `${smc.zone} · Eq ${formatINR(smc.equilibrium)}`
                  : optionChainSummary
                    ? `Max Pain ${formatINR(optionChainSummary.levels?.maxPain)}`
                    : `Daily ${marketStructure?.daily?.trend || '—'}`}
              </div>
            </div>
          </div>

          {/* Entry Plan Highlight Box */}
          {entryPlan && (
            <div className="rounded-xl border border-cyan-400/25 bg-gradient-to-br from-blue-950/60 via-[#070f28] to-cyan-950/35 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-extrabold tracking-wide text-cyan-300 uppercase">
                  Execution Setup · {entryPlan.action}
                </span>
                <span className="rounded bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white">
                  Risk:Reward {entryPlan.riskReward}
                </span>
              </div>

              <div className={`mt-2.5 grid gap-2 ${compact ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
                <div className="rounded-lg bg-black/30 p-2.5">
                  <div className="text-[10px] text-slate-400">Entry Zone</div>
                  <div className="mt-0.5 text-xs font-extrabold text-white">
                    {formatINR(entryPlan.entryLow)} – {formatINR(entryPlan.entryHigh)}
                  </div>
                </div>
                <div className="rounded-lg bg-rose-500/15 p-2.5">
                  <div className="text-[10px] text-rose-300">Stop Loss</div>
                  <div className="mt-0.5 text-xs font-extrabold text-rose-200">{formatINR(entryPlan.stopLoss)}</div>
                </div>
                <div className="rounded-lg bg-emerald-500/15 p-2.5">
                  <div className="text-[10px] text-emerald-300">Target 1</div>
                  <div className="mt-0.5 text-xs font-extrabold text-emerald-200">{formatINR(entryPlan.target1)}</div>
                </div>
                <div className="rounded-lg bg-emerald-500/15 p-2.5">
                  <div className="text-[10px] text-emerald-300">Target 2</div>
                  <div className="mt-0.5 text-xs font-extrabold text-emerald-200">{formatINR(entryPlan.target2)}</div>
                </div>
              </div>

              <div className="mt-2.5 text-[11px] leading-snug text-slate-200">{entryPlan.triggerCondition}</div>
              <div className="mt-1.5 flex items-start gap-1.5 text-[10px] leading-snug text-amber-300/95">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{entryPlan.alternatePlan}</span>
              </div>
            </div>
          )}

          {/* SMC Setup Card */}
          {smc && <SmcSetupCard smc={smc} compact={compact} />}

          {/* Specific Option Contract Box */}
          {entryPlan?.optionSetup && (
            <div className="rounded-xl border border-indigo-400/30 bg-indigo-950/30 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-extrabold text-indigo-200 uppercase">
                  Option Contract · {entryPlan.optionSetup.contractName} (Exp {entryPlan.optionSetup.expiry})
                </span>
                <span className="rounded border border-indigo-400/30 bg-indigo-500/20 px-2 py-0.5 text-[10px] font-bold text-indigo-200">
                  LTP {formatINR(entryPlan.optionSetup.ltp)} · Lot {entryPlan.optionSetup.lotSize}
                </span>
              </div>

              <div className={`mt-2 grid gap-2 ${compact ? 'grid-cols-2' : 'grid-cols-2 lg:grid-cols-4'}`}>
                <div className="rounded-lg bg-black/30 p-2.5">
                  <div className="text-[10px] text-slate-400">Option Entry</div>
                  <div className="mt-0.5 text-xs font-extrabold text-white">{entryPlan.optionSetup.entryZone}</div>
                </div>
                <div className="rounded-lg bg-rose-500/15 p-2.5">
                  <div className="text-[10px] text-rose-300">Option SL</div>
                  <div className="mt-0.5 text-xs font-extrabold text-rose-200">{formatINR(entryPlan.optionSetup.stopLoss)}</div>
                </div>
                <div className="rounded-lg bg-emerald-500/15 p-2.5">
                  <div className="text-[10px] text-emerald-300">Option T1 / T2</div>
                  <div className="mt-0.5 text-xs font-extrabold text-emerald-200">
                    {formatINR(entryPlan.optionSetup.target1)} / {formatINR(entryPlan.optionSetup.target2)}
                  </div>
                </div>
                <div className="rounded-lg bg-white/[0.04] p-2.5">
                  <div className="text-[10px] text-slate-400">Strike OI / Chg</div>
                  <div className="mt-0.5 text-xs font-extrabold text-cyan-200">
                    {formatNumber(entryPlan.optionSetup.oi)} ({formatSigned(entryPlan.optionSetup.oiChange)})
                  </div>
                </div>
              </div>

              <div className="mt-2 text-[11px] text-indigo-100">{entryPlan.optionSetup.spotTrigger}</div>
              <div className="mt-1 text-[10px] text-slate-400">{entryPlan.optionSetup.oiInterpretation}</div>
            </div>
          )}

          {/* Market Structure + Key Technicals (Stacked cleanly in drawer, 2-col in full tab) */}
          <div className={`grid gap-3 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'}`}>
            <div className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3">
              <div className="text-[10px] font-bold tracking-wider text-blue-300 uppercase">
                Swing Market Structure
              </div>
              <div className="mt-2 divide-y divide-white/[0.06] text-xs">
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <span className="text-slate-400">Daily Structure (1D)</span>
                  <span className="shrink-0 font-bold text-white">{marketStructure?.daily?.trend}</span>
                </div>
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <span className="text-slate-400">Intraday (15m)</span>
                  <span className="shrink-0 font-bold text-white">{marketStructure?.intraday?.trend}</span>
                </div>
                <div className="flex items-center justify-between gap-3 py-1.5">
                  <span className="text-slate-400">BOS Status</span>
                  <span className="shrink-0 font-bold text-cyan-300">{marketStructure?.intraday?.bos}</span>
                </div>
                <div className="flex items-center justify-between gap-3 pt-1.5">
                  <span className="text-slate-400">15m Swing Low / High</span>
                  <span className="shrink-0 whitespace-nowrap font-bold text-slate-100">
                    {formatNumber(marketStructure?.intraday?.lastSwingLow, 2)} /{' '}
                    {formatNumber(marketStructure?.intraday?.lastSwingHigh, 2)}
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3">
              <div className="text-[10px] font-bold tracking-wider text-blue-300 uppercase">
                Key Technicals &amp; OI Context
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                  <div className="text-[10px] text-slate-400">RSI (14)</div>
                  <div className="mt-0.5 font-extrabold text-white">{indicators?.rsi14 ?? '—'}</div>
                </div>
                <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                  <div className="text-[10px] text-slate-400">VWAP</div>
                  <div className="mt-0.5 whitespace-nowrap font-extrabold text-white">
                    {formatNumber(indicators?.vwap, 2)}
                  </div>
                </div>
                <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                  <div className="text-[10px] text-slate-400">Supertrend</div>
                  <div
                    className={`mt-0.5 whitespace-nowrap font-extrabold ${
                      indicators?.supertrendTrend === 1 ? 'text-emerald-300' : 'text-rose-300'
                    }`}
                  >
                    {formatNumber(indicators?.supertrend, 2)}
                  </div>
                </div>
                <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                  <div className="text-[10px] text-slate-400">ATR (14)</div>
                  <div className="mt-0.5 font-extrabold text-white">{indicators?.atr14 ?? '—'}</div>
                </div>
                <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                  <div className="text-[10px] text-slate-400">EMA 30 / 100</div>
                  <div className="mt-0.5 whitespace-nowrap font-bold text-slate-100">
                    {formatNumber(indicators?.ema30, 0)} / {formatNumber(indicators?.ema100, 0)}
                  </div>
                </div>
                {optionChainSummary && (
                  <div className="rounded-lg bg-white/[0.03] px-2.5 py-2">
                    <div className="text-[10px] text-slate-400">PCR / Max Pain</div>
                    <div className="mt-0.5 whitespace-nowrap font-extrabold text-amber-300">
                      {optionChainSummary.pcr} / {formatNumber(optionChainSummary.levels?.maxPain)}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Multi-Timeframe Scan as Clean Horizontal Aligned Rows (Zero Badge Overlap) */}
          {tfList.length > 0 && (
            <div className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-bold tracking-wider text-blue-300 uppercase">
                  Multi-Timeframe Charts &amp; Pattern Scan
                </span>
                <span className="rounded-full border border-cyan-400/30 bg-blue-500/15 px-2.5 py-0.5 text-[10px] font-bold text-cyan-200">
                  {multiTimeframe.alignmentLabel}
                </span>
              </div>

              <div className="mt-2.5 space-y-1.5">
                {tfList.map((tf) => {
                  const st = biasStyle(tf.bias);
                  return (
                    <div
                      key={tf.label}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-[11px]"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="min-w-[86px] font-extrabold text-white">{tf.label}</span>
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-black ${st.pill}`}>
                          {tf.available ? tf.bias : 'N/A'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {tf.available && (
                          <span className="text-slate-300">
                            RSI <strong className="text-white">{tf.rsi14 ?? '—'}</strong> ·{' '}
                            <strong className={tf.supertrendTrend === 1 ? 'text-emerald-300' : 'text-rose-300'}>
                              ST {tf.supertrendTrend === 1 ? 'BUY' : 'SELL'}
                            </strong>
                          </span>
                        )}
                        {tf.candlePatterns?.length > 0 && (
                          <span className="rounded bg-cyan-500/15 px-2 py-0.5 text-[10px] font-semibold text-cyan-200">
                            {tf.candlePatterns[0].name}
                          </span>
                        )}
                        {tf.chartPatterns?.length > 0 && (
                          <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                            {tf.chartPatterns[0].name}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Fundamentals + Current News & Financial Events */}
          {(fundamentals || newsAndEvents?.headlines?.length > 0) && (
            <div className={`grid gap-3 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'}`}>
              {fundamentals && (
                <div className="rounded-xl border border-indigo-400/20 bg-[#050a1c] p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] font-bold text-indigo-300 uppercase">
                      Fundamentals ({fundamentals.sector})
                    </span>
                    <span className="shrink-0 rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-extrabold text-indigo-200">
                      {fundamentals.verdict}
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px]">
                    <div className="rounded-lg bg-white/[0.03] px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">Market Cap</div>
                      <div className="font-bold text-white">{fundamentals.marketCap || 'N/A'}</div>
                    </div>
                    <div className="rounded-lg bg-white/[0.03] px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">ROE / ROCE</div>
                      <div className="font-bold text-white">
                        {fundamentals.roePct ?? '—'}% / {fundamentals.rocePct != null ? `${fundamentals.rocePct}%` : 'N/A'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white/[0.03] px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">P/E vs Industry</div>
                      <div className="font-bold text-white">
                        {fundamentals.peRatio ?? '—'} / {fundamentals.industryPe ?? '—'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white/[0.03] px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">Debt / Equity</div>
                      <div className="font-bold text-white">{fundamentals.debtToEquity ?? '—'}</div>
                    </div>
                    <div className="rounded-lg bg-white/[0.03] px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">Profit YoY</div>
                      <div
                        className={`font-bold ${
                          Number(fundamentals.profitGrowth?.yoyPct) >= 0 ? 'text-emerald-300' : 'text-rose-300'
                        }`}
                      >
                        {fundamentals.profitGrowth?.yoyPct != null ? `${fundamentals.profitGrowth.yoyPct}%` : 'N/A'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white/[0.03] px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">Promoter / Pledge</div>
                      <div className="font-bold text-white">
                        {fundamentals.shareholding?.promoterPct ?? '—'}% /{' '}
                        {fundamentals.promoterPledgePct != null ? `${fundamentals.promoterPledgePct}%` : 'N/A'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white/[0.03] px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">52W Range</div>
                      <div className="font-bold text-cyan-200">
                        {fundamentals.week52Low
                          ? `${formatNumber(fundamentals.week52Low, 0)}–${formatNumber(fundamentals.week52High, 0)}`
                          : 'N/A'}
                      </div>
                    </div>
                    <div className="rounded-lg bg-white/[0.03] px-2 py-1.5">
                      <div className="text-[9px] text-slate-400">FII / DII Trend</div>
                      <div className="font-bold text-cyan-200">
                        {fundamentals.shareholding?.institutionalTrend || 'N/A'}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {newsAndEvents?.headlines?.length > 0 && (
                <div className="rounded-xl border border-amber-400/20 bg-[#050a1c] p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] font-bold text-amber-300 uppercase">
                      News Trends &amp; Financial Events
                    </span>
                    <span className="shrink-0 rounded-full border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[10px] font-extrabold text-amber-200">
                      {newsAndEvents.sentiment}
                    </span>
                  </div>
                  <div className="mt-2 space-y-2 text-[11px] text-slate-300">
                    {newsAndEvents.headlines.slice(0, 3).map((h, idx) => (
                      <div key={idx} className="leading-snug">
                        <span className="mr-1.5 rounded bg-white/10 px-1.5 py-0.5 text-[9px] font-bold text-cyan-200">
                          {h.eventType}
                        </span>
                        <span>{h.title}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Support & Resistance Ladder */}
          <div className={`grid gap-3 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'}`}>
            <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/[0.04] p-3">
              <div className="text-[10px] font-bold text-emerald-300 uppercase">Support Zones (Below Spot)</div>
              <div className="mt-2 divide-y divide-white/[0.05] text-xs">
                {(entryPlan?.supports || []).map((s, idx) => (
                  <div key={`${s.price}-${idx}`} className="flex items-center justify-between gap-2 py-1">
                    <span className="shrink-0 font-extrabold text-emerald-200">{formatINR(s.price)}</span>
                    <span className="truncate text-[11px] text-slate-300">{s.label}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-rose-400/20 bg-rose-500/[0.04] p-3">
              <div className="text-[10px] font-bold text-rose-300 uppercase">Resistance Zones (Above Spot)</div>
              <div className="mt-2 divide-y divide-white/[0.05] text-xs">
                {(entryPlan?.resistances || []).map((r, idx) => (
                  <div key={`${r.price}-${idx}`} className="flex items-center justify-between gap-2 py-1">
                    <span className="shrink-0 font-extrabold text-rose-200">{formatINR(r.price)}</span>
                    <span className="truncate text-[11px] text-slate-300">{r.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Pivots: Clean 2-Column Support / Resistance Split + Pivot & CPR Header */}
          {pivots && (
            <div className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10px] font-bold text-blue-300 uppercase">
                  Pivots &amp; CPR (Ref {pivots.referenceDate})
                </span>
                <span className="rounded bg-blue-500/15 px-2 py-0.5 text-[10px] font-bold text-blue-200">
                  CPR {formatNumber(pivots.cpr.bc, 1)} – {formatNumber(pivots.cpr.tc, 1)} ({pivots.cpr.regime})
                </span>
              </div>

              <div className="mt-2 rounded-lg border border-amber-400/25 bg-amber-500/[0.08] px-3 py-1.5 text-center text-xs">
                <span className="text-[10px] font-bold text-amber-200 uppercase">Central Pivot: </span>
                <strong className="text-amber-300">{formatINR(pivots.classic.pivot)}</strong>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                <div className="space-y-1 rounded-lg bg-emerald-500/[0.05] p-2">
                  {[
                    ['S1', pivots.classic.s1],
                    ['S2', pivots.classic.s2],
                    ['S3', pivots.classic.s3],
                  ].map(([lbl, val]) => (
                    <div key={lbl} className="flex items-center justify-between">
                      <span className="text-[11px] text-slate-400">{lbl}</span>
                      <span className="font-bold text-emerald-200">{formatNumber(val, 1)}</span>
                    </div>
                  ))}
                </div>
                <div className="space-y-1 rounded-lg bg-rose-500/[0.05] p-2">
                  {[
                    ['R1', pivots.classic.r1],
                    ['R2', pivots.classic.r2],
                    ['R3', pivots.classic.r3],
                  ].map(([lbl, val]) => (
                    <div key={lbl} className="flex items-center justify-between">
                      <span className="text-[11px] text-slate-400">{lbl}</span>
                      <span className="font-bold text-rose-200">{formatNumber(val, 1)}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-blue-400/10 pt-2 text-[11px] text-slate-300">
                <span>
                  Camarilla: L4 <strong className="text-emerald-300">{formatNumber(pivots.camarilla.l4, 1)}</strong> · L3{' '}
                  <strong className="text-emerald-200">{formatNumber(pivots.camarilla.l3, 1)}</strong> · H3{' '}
                  <strong className="text-rose-200">{formatNumber(pivots.camarilla.h3, 1)}</strong> · H4{' '}
                  <strong className="text-rose-300">{formatNumber(pivots.camarilla.h4, 1)}</strong>
                </span>
                {optionChainSummary && (
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => onAskPrompt(`${symbol} ${optionChainSummary.levels?.atmStrike} CE option entry`)}
                      className="rounded border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/20"
                    >
                      Check {optionChainSummary.levels?.atmStrike} CE
                    </button>
                    <button
                      type="button"
                      onClick={() => onAskPrompt(`${symbol} ${optionChainSummary.levels?.atmStrike} PE option entry`)}
                      className="rounded border border-rose-400/30 bg-rose-500/10 px-2 py-0.5 text-[10px] font-bold text-rose-300 hover:bg-rose-500/20"
                    >
                      Check {optionChainSummary.levels?.atmStrike} PE
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function McxCommodityCard({ data, compact = false, onAskPrompt }) {
  return (
    <div className="space-y-3 tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-[#0a0f24] p-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-black text-white">{data.displayName}</span>
            <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-200">
              MCX · {data.contractSymbol}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            Expiry: <b className="text-slate-200">{data.expiryDate || 'Near-Month'}</b> · Lot Size:{' '}
            <b className="text-cyan-200">{data.lotSize ?? 'N/A'}</b> · {data.marketHours?.hoursLabel}
          </div>
        </div>
        <div className="text-right">
          <div className="text-base font-black text-cyan-300">
            {data.ltp != null ? formatINR(data.ltp) : 'Quote N/A'}
          </div>
          {data.dayChangePct != null && (
            <div className={`text-[11px] font-bold ${data.dayChangePct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
              {formatPct(data.dayChangePct)} (Prev {formatINR(data.prevClose)})
            </div>
          )}
        </div>
      </div>

      <div className={`grid gap-2.5 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-3'} text-xs`}>
        <div className="rounded-xl border border-white/10 bg-[#050a1c] p-2.5">
          <div className="text-[10px] font-bold text-slate-400 uppercase">Day Range &amp; Volume</div>
          <div className="mt-1 font-bold text-white">
            L {data.dayLow != null ? formatINR(data.dayLow) : 'N/A'} – H {data.dayHigh != null ? formatINR(data.dayHigh) : 'N/A'}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-400">Vol: {data.volume ? formatNumber(data.volume) : 'N/A'}</div>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#050a1c] p-2.5">
          <div className="text-[10px] font-bold text-slate-400 uppercase">OI Buildup</div>
          <div className="mt-1 font-extrabold text-cyan-200">{data.oiBuildup?.label || 'N/A'}</div>
          <div className="mt-0.5 text-[11px] text-slate-400">
            OI: {data.openInterest ? formatNumber(data.openInterest) : 'N/A'}
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#050a1c] p-2.5">
          <div className="text-[10px] font-bold text-slate-400 uppercase">MCX Technicals</div>
          {data.technicals ? (
            <div className="mt-1 text-[11px] font-semibold text-emerald-200">
              RSI {data.technicals.rsi14 ?? '—'} · ST {formatINR(data.technicals.supertrend)} · VWAP {formatINR(data.technicals.vwap)}
            </div>
          ) : (
            <div className="mt-1 text-[11px] text-amber-300">
              OHLC candles unavailable without connected Groww Trade API MCX feed
            </div>
          )}
        </div>
      </div>

      {data.nseProxies?.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
          <span className="font-bold text-slate-400">Supported NSE Liquid Alternatives:</span>
          {data.nseProxies.map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => onAskPrompt(`Analyse ${sym}`)}
              className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-0.5 font-bold text-emerald-200 hover:bg-emerald-500/20"
            >
              {sym}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
