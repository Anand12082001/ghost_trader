import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Bot,
  CandlestickChart,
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
  'how about voltas stock ?',
  'voltas kaisa hai',
  'gold mcx',
  'crude oil future',
  'analyse VOLTAS, BLUESTAR, HAVELLS',
  'blue star',
  'Show My View top tips today',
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

function RichChatText({ text }) {
  const lines = String(text || '').split('\n');
  return (
    <div className="space-y-1">
      {lines.map((line, i) => {
        if (!line.trim()) return <div key={i} className="h-1" />;
        const segments = line.split(/(\*\*[^*]+\*\*)/g);
        return (
          <div key={i}>
            {segments.map((seg, j) =>
              seg.startsWith('**') && seg.endsWith('**') ? (
                <strong key={j} className="font-bold text-white">
                  {seg.slice(2, -2)}
                </strong>
              ) : (
                <span key={j}>{seg}</span>
              )
            )}
          </div>
        );
      })}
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
        'Hi, I am **OK JAANU**, your conversational NSE/BSE & MCX AI analyst. Ask naturally in English or Hinglish (*"how about voltas stock?"*, *"voltas kaisa hai"*, *"gold mcx"*, *"analyse VOLTAS, BLUESTAR, HAVELLS"*) or ask about its fundamentals, 1H chart, My View tips & EOD stats.',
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
          'Chat cleared. Ask me anything — live time & market hours, My View tips, EOD report stats, trading concepts, risk calculations, or any Stock / Index / Option contract!',
        structured: null,
      },
    ]);
  };

  const renderChatColumn = () => (
    <div
      className={`glass-panel flex flex-col overflow-hidden rounded-2xl ${
        drawerMode
          ? 'h-[min(72vh,640px)]'
          : 'h-[min(74vh,760px)] min-h-[420px] sm:min-h-[560px]'
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-400/15 bg-[#060c22]/90 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 via-indigo-500 to-cyan-400 text-white shadow-md shadow-blue-500/30">
            <Bot className="h-4.5 w-4.5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-extrabold text-white">OK JAANU · AI Assistant</h3>
              <span className="rounded-full border border-cyan-400/35 bg-cyan-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-300">
                AI + LIVE DATA
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Conversational Q&amp;A · Market Structure · My View · EOD Report · Options &amp; Futures
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
      <div className="flex gap-1.5 overflow-x-auto border-b border-blue-400/10 bg-[#040817]/70 px-3 py-2">
        {SUGGESTED_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={sending}
            onClick={() => sendQuery(q)}
            className="shrink-0 rounded-full border border-blue-400/20 bg-blue-500/10 px-2.5 py-1 text-[11px] font-semibold text-blue-200 transition hover:border-blue-400/50 hover:bg-blue-500/20 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

      {/* Messages Feed */}
      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {messages.map((msg) =>
          msg.role === 'user' ? (
            <div key={msg.id} className="flex justify-end">
              <div className="max-w-[82%] rounded-2xl rounded-tr-sm border border-blue-400/35 bg-gradient-to-r from-blue-600/85 to-cyan-600/75 px-4 py-2.5 text-xs font-semibold text-white shadow-lg shadow-blue-950/50">
                {msg.replyText}
              </div>
            </div>
          ) : (
            <div key={msg.id} className="space-y-3">
              <div
                className={`rounded-2xl rounded-tl-sm border p-4 text-xs leading-relaxed ${
                  msg.isError
                    ? 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                    : 'border-blue-400/15 bg-[#070d24]/95 text-slate-200'
                }`}
              >
                <RichChatText text={msg.replyText} />

                {msg.structured?.mode === 'market_overview' && (
                  <OverviewCard
                    data={msg.structured}
                    onInspectSymbol={(sym) =>
                      sendQuery(`${sym} detailed market structure, support, resistance, pivot levels and entry`)
                    }
                  />
                )}

                {msg.structured?.mode === 'comparison' && msg.structured?.items?.length >= 2 && (
                  <div className="mt-3 grid gap-2.5 border-t border-blue-400/15 pt-3 sm:grid-cols-2">
                    {msg.structured.items.map((item) => (
                      <div key={item.symbol} className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3 text-[11px]">
                        <div className="flex items-center justify-between">
                          <span className="font-black text-white">{item.symbol}</span>
                          <span className="font-bold text-cyan-300 tabular-nums">
                            {formatINR(item.spotPrice)} ({formatPct(item.dayChangePct)})
                          </span>
                        </div>
                        <div className="mt-1 text-slate-300">
                          Bias <b>{item.entryPlan?.bias}</b> · RSI {item.indicators?.rsi14 ?? '—'} · SL {formatINR(item.entryPlan?.stopLoss)} · T1 {formatINR(item.entryPlan?.target1)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {msg.structured?.mode === 'screen_stocks' && msg.structured?.items?.length > 0 && (
                  <div className="mt-3 space-y-2 border-t border-blue-400/15 pt-3 tabular-nums">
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
                          <div className="mt-1 text-[11px] text-slate-300">
                            Entry {item.entryZone} · SL {formatINR(item.stopLoss)} · T1 {formatINR(item.target1)} · T2 {formatINR(item.target2)}
                          </div>
                          {(item.mtfAlignment || item.fundamentalVerdict || item.newsSentiment || item.candlePattern || item.chartPattern) && (
                            <div className="mt-1.5 flex flex-wrap gap-1.5 text-[10px]">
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
                    onAskPrompt={(q) => sendQuery(q)}
                    onSelectSymbol={onSelectSymbol}
                  />
                )}

                {msg.structured?.mode === 'commodity' && (
                  <McxCommodityCard data={msg.structured} onAskPrompt={(q) => sendQuery(q)} />
                )}

                {msg.structured?.mode === 'multi_instrument' && msg.structured?.items?.length > 0 && (
                  <div className="mt-3 grid gap-2 border-t border-blue-400/15 pt-3 sm:grid-cols-2 tabular-nums">
                    {msg.structured.items.map((item) => (
                      <button
                        key={item.symbol}
                        type="button"
                        onClick={() => sendQuery(`Analyse ${item.symbol}`)}
                        className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3 text-left transition hover:border-cyan-400/50"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-black text-white">{item.symbol}</span>
                          <span className="font-bold text-cyan-300">
                            {formatINR(item.spotPrice)} ({formatPct(item.dayChangePct)})
                          </span>
                        </div>
                        <div className="mt-1 text-[10px] text-slate-300">
                          Bias <b>{item.entryPlan?.bias || '—'}</b> · RSI {item.indicators?.rsi14 ?? '—'} · Fund {item.fundamentals?.verdict || '—'}
                        </div>
                      </button>
                    ))}
                  </div>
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
            <Sparkles className="h-4 w-4 animate-pulse text-cyan-400" />
            <span>{loadingLabel}</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input Bar */}
      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-blue-400/15 bg-[#060c22]/90 p-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder='Ask in English or Hinglish (e.g. "how about voltas stock?", "gold mcx", "what about its fundamentals?")...'
          className="flex-1 rounded-xl border border-blue-400/20 bg-[#040714] px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:border-cyan-400/60 focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold text-white disabled:opacity-45"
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
            OK JAANU analyses Weekly, Daily, Hourly, 15m &amp; 5m charts, Candlestick &amp; Chart Patterns, Company Fundamentals, Live News &amp; Financial Events, Breadth, Option Chains &amp; Daily History.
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
              Sample Option Queries
            </div>
            {[
              'NIFTY 25600 PE option entry',
              'NIFTY 25700 CE option analysis',
              'BANKNIFTY best option entry',
              'SENSEX 83500 CE pivots & entry',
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

function OverviewCard({ data, onInspectSymbol }) {
  return (
    <div className="mt-4 space-y-3 border-t border-blue-400/15 pt-3 tabular-nums">
      {data.indices?.length > 0 && (
        <div className="grid gap-2.5 sm:grid-cols-3">
          {data.indices.map((idx) => {
            const st = biasStyle(idx.sentiment);
            return (
              <button
                key={idx.symbol}
                type="button"
                onClick={() => onInspectSymbol(idx.symbol)}
                className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3 text-left transition hover:border-cyan-400/50"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="font-extrabold text-white">{idx.symbol}</span>
                  <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-bold ${st.pill}`}>
                    {idx.sentiment}
                  </span>
                </div>
                <div className="mt-1.5 text-[11px] text-slate-400">
                  Spot {formatNumber(idx.spotPrice, 2)} →{' '}
                  <span className="font-bold text-cyan-300">{formatNumber(idx.predictedLevel, 2)}</span>
                </div>
                <div className="mt-1 text-[10px] text-slate-400">
                  Sup {formatNumber(idx.support)} · Res {formatNumber(idx.resistance)} · PCR {idx.pcr}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {(data.buyTargets?.length > 0 || data.sellTargets?.length > 0) && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] p-3">
            <div className="text-[10px] font-bold text-emerald-300 uppercase">
              Top Buy Target Stocks (Click for Pivots &amp; Entry)
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {data.buyTargets.map((s) => (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => onInspectSymbol(s.symbol)}
                  className="rounded-lg border border-emerald-400/30 bg-emerald-500/15 px-2 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25"
                >
                  {s.symbol} ({formatPct(s.pctChange)})
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-rose-400/20 bg-rose-500/[0.06] p-3">
            <div className="text-[10px] font-bold text-rose-300 uppercase">
              Top Sell Target Stocks (Click for Pivots &amp; Entry)
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {data.sellTargets.map((s) => (
                <button
                  key={s.symbol}
                  type="button"
                  onClick={() => onInspectSymbol(s.symbol)}
                  className="rounded-lg border border-rose-400/30 bg-rose-500/15 px-2 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/25"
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

function SmcSetupCard({ smc }) {
  if (!smc) return null;
  const st = biasStyle(smc.bias);
  return (
    <div className="rounded-xl border border-violet-400/25 bg-[#070b22] p-3 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10px] font-bold text-violet-300 uppercase">
          SMC Setup · BOS/CHoCH, Order Blocks, FVG &amp; Liquidity
        </span>
        <span className={`rounded-full border px-2 py-0.5 text-[9px] font-extrabold ${st.pill}`}>
          {smc.signal || 'NEUTRAL SMC'} ({smc.score ?? 50})
        </span>
      </div>
      {smc.available ? (
        <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-[10px]">
          <div className="rounded-lg bg-white/[0.03] p-2">
            <div className="text-[9px] text-slate-400">Structure Event</div>
            <div className="font-bold text-cyan-200">{smc.structureEvent}</div>
            <div className="text-slate-400">HTF: {smc.htfTrend}</div>
          </div>
          <div className="rounded-lg bg-white/[0.03] p-2">
            <div className="text-[9px] text-slate-400">Premium / Discount</div>
            <div className="font-bold text-white">
              {smc.zone} ({smc.rangePositionPct}%)
            </div>
            <div className="text-slate-400">Eq: {formatINR(smc.equilibrium)}</div>
          </div>
          <div className="rounded-lg bg-white/[0.03] p-2">
            <div className="text-[9px] text-slate-400">Order Block &amp; FVG</div>
            <div className="font-semibold text-amber-200">{smc.orderBlock?.activeLabel}</div>
            <div className="text-slate-300">{smc.fvg?.activeLabel}</div>
          </div>
          <div className="rounded-lg bg-white/[0.03] p-2">
            <div className="text-[9px] text-slate-400">Liquidity Sweep</div>
            <div className="font-bold text-emerald-200">{smc.liquidity?.sweepLabel}</div>
            <div className="text-slate-400">
              BSL {formatNumber(smc.liquidity?.buySideLevel)} / SSL {formatNumber(smc.liquidity?.sellSideLevel)}
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-2 text-[10px] text-slate-400">{smc.summary}</div>
      )}
    </div>
  );
}

function InstrumentAnalysisCard({ data, onAskPrompt, onSelectSymbol }) {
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

  return (
    <div className="mt-4 space-y-3 border-t border-blue-400/15 pt-3 tabular-nums">
      {/* Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-400/20 bg-[#050a1c] p-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-extrabold text-white">{symbol}</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-300">
              {exchange}
            </span>
            {specificIndicator && (
              <span className="rounded border border-violet-400/35 bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-bold text-violet-200">
                {specificIndicator} Focus
              </span>
            )}
            <span className="text-sm font-extrabold text-cyan-300">{formatINR(spotPrice)}</span>
            <span className={`text-[11px] font-bold ${Number(dayChangePct) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
              ({formatPct(dayChangePct)})
            </span>
          </div>
          {excelRow && !specificIndicator && (
            <div className="mt-1 text-[10px] text-slate-400">
              Excel 50-Stock Scanner: <span className="font-bold text-blue-300">{excelRow.signal}</span> · Day Range {formatINR(excelRow.low)} – {formatINR(excelRow.high)}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-extrabold ${meta.pill}`}>
            <BiasIcon className="h-3 w-3" />
            {specificIndicator === 'SMC' && smc ? smc.signal : entryPlan?.bias}
          </span>
          {onSelectSymbol && (
            <button
              type="button"
              onClick={() => onSelectSymbol(symbol)}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-400/30 bg-blue-500/15 px-2.5 py-1 text-[10px] font-bold text-blue-200 hover:bg-blue-500/25"
            >
              <CandlestickChart className="h-3 w-3" />
              Chart
            </button>
          )}
        </div>
      </div>

      {specificIndicator === 'SMC' && <SmcSetupCard smc={smc} />}

      {!specificIndicator && (
        <>
          {smc && <SmcSetupCard smc={smc} />}

      {/* Entry Plan Highlight Box */}
      {entryPlan && (
        <div className="rounded-xl border border-cyan-400/25 bg-gradient-to-br from-blue-950/60 via-[#070f28] to-cyan-950/35 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold tracking-wide text-cyan-300 uppercase">
              Execution Setup · {entryPlan.action}
            </span>
            <span className="rounded bg-white/10 px-2 py-0.5 text-[10px] font-bold text-white">
              Risk:Reward {entryPlan.riskReward}
            </span>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-black/25 p-2">
              <div className="text-[10px] text-slate-400">Entry Zone</div>
              <div className="font-bold text-white">
                {formatINR(entryPlan.entryLow)} – {formatINR(entryPlan.entryHigh)}
              </div>
            </div>
            <div className="rounded-lg bg-rose-500/10 p-2">
              <div className="text-[10px] text-rose-300">Stop Loss</div>
              <div className="font-bold text-rose-200">{formatINR(entryPlan.stopLoss)}</div>
            </div>
            <div className="rounded-lg bg-emerald-500/10 p-2">
              <div className="text-[10px] text-emerald-300">Target 1</div>
              <div className="font-bold text-emerald-200">{formatINR(entryPlan.target1)}</div>
            </div>
            <div className="rounded-lg bg-emerald-500/10 p-2">
              <div className="text-[10px] text-emerald-300">Target 2</div>
              <div className="font-bold text-emerald-200">{formatINR(entryPlan.target2)}</div>
            </div>
          </div>

          <div className="mt-2 text-[11px] text-slate-200">{entryPlan.triggerCondition}</div>
          <div className="mt-1 flex items-start gap-1.5 text-[10px] text-amber-300/90">
            <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
            <span>{entryPlan.alternatePlan}</span>
          </div>
        </div>
      )}

      {/* Specific Option Contract Box */}
      {entryPlan?.optionSetup && (
        <div className="rounded-xl border border-indigo-400/30 bg-indigo-950/30 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-indigo-200 uppercase">
              Option Contract · {entryPlan.optionSetup.contractName} (Exp {entryPlan.optionSetup.expiry})
            </span>
            <span className="rounded border border-indigo-400/30 bg-indigo-500/20 px-2 py-0.5 text-[10px] font-bold text-indigo-200">
              LTP {formatINR(entryPlan.optionSetup.ltp)} · Lot {entryPlan.optionSetup.lotSize}
            </span>
          </div>

          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-black/25 p-2">
              <div className="text-[10px] text-slate-400">Option Entry</div>
              <div className="font-bold text-white">{entryPlan.optionSetup.entryZone}</div>
            </div>
            <div className="rounded-lg bg-rose-500/10 p-2">
              <div className="text-[10px] text-rose-300">Option SL</div>
              <div className="font-bold text-rose-200">{formatINR(entryPlan.optionSetup.stopLoss)}</div>
            </div>
            <div className="rounded-lg bg-emerald-500/10 p-2">
              <div className="text-[10px] text-emerald-300">Option T1 / T2</div>
              <div className="font-bold text-emerald-200">
                {formatINR(entryPlan.optionSetup.target1)} / {formatINR(entryPlan.optionSetup.target2)}
              </div>
            </div>
            <div className="rounded-lg bg-white/[0.04] p-2">
              <div className="text-[10px] text-slate-400">Strike OI / Chg</div>
              <div className="font-bold text-cyan-200">
                {formatNumber(entryPlan.optionSetup.oi)} ({formatSigned(entryPlan.optionSetup.oiChange)})
              </div>
            </div>
          </div>

          <div className="mt-2 text-[11px] text-indigo-100">{entryPlan.optionSetup.spotTrigger}</div>
          <div className="mt-1 text-[10px] text-slate-400">{entryPlan.optionSetup.oiInterpretation}</div>
        </div>
      )}

      {/* Market Structure + Technical Indicators */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-blue-400/15 bg-[#050a1c] p-3">
          <div className="text-[10px] font-bold text-blue-300 uppercase">Swing Market Structure</div>
          <div className="mt-2 space-y-1.5 text-[11px]">
            <div className="flex justify-between">
              <span className="text-slate-400">Daily Structure (1D)</span>
              <span className="font-bold text-white">{marketStructure?.daily?.trend}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Intraday (15m)</span>
              <span className="font-bold text-white">{marketStructure?.intraday?.trend}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">BOS Status</span>
              <span className="font-bold text-cyan-300">{marketStructure?.intraday?.bos}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">15m Swing Low / High</span>
              <span className="font-semibold text-slate-200">
                {formatNumber(marketStructure?.intraday?.lastSwingLow, 2)} /{' '}
                {formatNumber(marketStructure?.intraday?.lastSwingHigh, 2)}
              </span>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-blue-400/15 bg-[#050a1c] p-3">
          <div className="text-[10px] font-bold text-blue-300 uppercase">Key Technicals &amp; OI Context</div>
          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
            <div className="flex justify-between">
              <span className="text-slate-400">RSI (14)</span>
              <span className="font-bold text-white">{indicators?.rsi14 ?? '—'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">VWAP</span>
              <span className="font-bold text-white">{formatNumber(indicators?.vwap, 2)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Supertrend</span>
              <span className={`font-bold ${indicators?.supertrendTrend === 1 ? 'text-emerald-300' : 'text-rose-300'}`}>
                {formatNumber(indicators?.supertrend, 2)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">ATR (14)</span>
              <span className="font-bold text-white">{indicators?.atr14 ?? '—'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">EMA 30 / 100</span>
              <span className="font-semibold text-slate-200">
                {formatNumber(indicators?.ema30, 0)} / {formatNumber(indicators?.ema100, 0)}
              </span>
            </div>
            {optionChainSummary && (
              <div className="flex justify-between">
                <span className="text-slate-400">PCR / Max Pain</span>
                <span className="font-bold text-amber-300">
                  {optionChainSummary.pcr} / {formatNumber(optionChainSummary.levels?.maxPain)}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Multi-Timeframe (Weekly / Daily / Hourly / Lower) + Candlestick & Chart Patterns */}
      {multiTimeframe?.timeframes && (
        <div className="rounded-xl border border-blue-400/20 bg-[#050a1c] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] font-bold text-blue-300 uppercase">
              Multi-Timeframe Charts &amp; Pattern Scan
            </span>
            <span className="rounded bg-blue-500/15 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
              {multiTimeframe.alignmentLabel}
            </span>
          </div>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {[
              multiTimeframe.timeframes.weekly,
              multiTimeframe.timeframes.daily,
              multiTimeframe.timeframes.hourly,
              multiTimeframe.timeframes.lower,
              multiTimeframe.timeframes.scalp5m,
            ]
              .filter(Boolean)
              .map((tf) => {
                const st = biasStyle(tf.bias);
                return (
                  <div key={tf.label} className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5 text-[10px]">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-slate-200">{tf.label}</span>
                      <span className={`rounded px-1.5 py-0.5 text-[9px] font-black ${st.pill}`}>
                        {tf.available ? tf.bias : 'N/A'}
                      </span>
                    </div>
                    {tf.available && (
                      <div className="mt-1 text-slate-400">
                        RSI {tf.rsi14 ?? '—'} · ST {tf.supertrendTrend === 1 ? 'BUY' : 'SELL'}
                      </div>
                    )}
                    {tf.candlePatterns?.length > 0 && (
                      <div className="mt-1 text-cyan-200">
                        Candle: <b>{tf.candlePatterns[0].name}</b>
                      </div>
                    )}
                    {tf.chartPatterns?.length > 0 && (
                      <div className="mt-0.5 text-amber-200">
                        Pattern: <b>{tf.chartPatterns[0].name}</b>
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        </div>
      )}

      {/* Fundamentals + Current News & Financial Events */}
      {(fundamentals || newsAndEvents?.headlines?.length > 0) && (
        <div className="grid gap-3 md:grid-cols-2">
          {fundamentals && (
            <div className="rounded-xl border border-indigo-400/20 bg-[#050a1c] p-3 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold text-indigo-300 uppercase">
                  Fundamentals ({fundamentals.sector})
                </span>
                <span className="rounded border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 text-[9px] font-extrabold text-indigo-200">
                  {fundamentals.verdict}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-1.5 text-[10px] text-slate-300">
                <div>Mkt Cap: <b className="text-white">{fundamentals.marketCap || 'N/A'}</b></div>
                <div>ROE / ROCE: <b className="text-white">{fundamentals.roePct ?? '—'}% / {fundamentals.rocePct != null ? `${fundamentals.rocePct}%` : 'N/A'}</b></div>
                <div>P/E / Ind: <b className="text-white">{fundamentals.peRatio ?? '—'} / {fundamentals.industryPe ?? '—'}</b></div>
                <div>Debt/Eq: <b className="text-white">{fundamentals.debtToEquity ?? '—'}</b></div>
                <div>
                  Profit YoY:{' '}
                  <b className={Number(fundamentals.profitGrowth?.yoyPct) >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                    {fundamentals.profitGrowth?.yoyPct != null ? `${fundamentals.profitGrowth.yoyPct}%` : 'N/A'}
                  </b>
                </div>
                <div>Promoter / Pledge: <b className="text-white">{fundamentals.shareholding?.promoterPct ?? '—'}% / {fundamentals.promoterPledgePct != null ? `${fundamentals.promoterPledgePct}%` : 'N/A'}</b></div>
                <div>52W Range: <b className="text-cyan-200">{fundamentals.week52Low ? `${formatNumber(fundamentals.week52Low, 0)}–${formatNumber(fundamentals.week52High, 0)}` : 'N/A'}</b></div>
                <div>DII/FII: <b className="text-cyan-200">{fundamentals.shareholding?.institutionalTrend || 'N/A'}</b></div>
              </div>
            </div>
          )}

          {newsAndEvents?.headlines?.length > 0 && (
            <div className="rounded-xl border border-amber-400/20 bg-[#050a1c] p-3 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold text-amber-300 uppercase">
                  News Trends &amp; Financial Events
                </span>
                <span className="rounded border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[9px] font-extrabold text-amber-200">
                  {newsAndEvents.sentiment}
                </span>
              </div>
              <div className="mt-2 space-y-1.5 text-[10px] text-slate-300">
                {newsAndEvents.headlines.slice(0, 3).map((h, idx) => (
                  <div key={idx} className="leading-snug">
                    <span className="mr-1 rounded bg-white/10 px-1 py-0.5 text-[9px] font-bold text-cyan-200">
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

      {/* Support & Resistance Ladder + Pivot Table */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/[0.04] p-3">
          <div className="text-[10px] font-bold text-emerald-300 uppercase">Support Zones (Below Spot)</div>
          <div className="mt-2 space-y-1 text-[11px]">
            {(entryPlan?.supports || []).map((s, idx) => (
              <div key={`${s.price}-${idx}`} className="flex items-center justify-between gap-2">
                <span className="font-extrabold text-emerald-200">{formatINR(s.price)}</span>
                <span className="truncate text-[10px] text-slate-400">{s.label}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-rose-400/20 bg-rose-500/[0.04] p-3">
          <div className="text-[10px] font-bold text-rose-300 uppercase">Resistance Zones (Above Spot)</div>
          <div className="mt-2 space-y-1 text-[11px]">
            {(entryPlan?.resistances || []).map((r, idx) => (
              <div key={`${r.price}-${idx}`} className="flex items-center justify-between gap-2">
                <span className="font-extrabold text-rose-200">{formatINR(r.price)}</span>
                <span className="truncate text-[10px] text-slate-400">{r.label}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {pivots && (
        <div className="rounded-xl border border-blue-400/15 bg-[#050a1c] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[10px] font-bold text-blue-300 uppercase">
              Classic, CPR &amp; Camarilla Pivots (Ref {pivots.referenceDate})
            </span>
            <span className="rounded bg-blue-500/15 px-2 py-0.5 text-[10px] font-bold text-blue-200">
              CPR: {formatNumber(pivots.cpr.bc, 1)} – {formatNumber(pivots.cpr.tc, 1)} ({pivots.cpr.regime})
            </span>
          </div>

          <div className="mt-2 grid grid-cols-2 gap-1.5 text-center text-[10px] min-[380px]:grid-cols-4 sm:grid-cols-7">
            {[
              ['S3', pivots.classic.s3, 'text-emerald-300'],
              ['S2', pivots.classic.s2, 'text-emerald-300'],
              ['S1', pivots.classic.s1, 'text-emerald-200'],
              ['PIVOT', pivots.classic.pivot, 'text-amber-300'],
              ['R1', pivots.classic.r1, 'text-rose-200'],
              ['R2', pivots.classic.r2, 'text-rose-300'],
              ['R3', pivots.classic.r3, 'text-rose-300'],
            ].map(([lbl, val, cls]) => (
              <div key={lbl} className="rounded-lg bg-white/[0.04] px-1.5 py-1.5">
                <div className="text-[9px] text-slate-400">{lbl}</div>
                <div className={`font-bold ${cls}`}>{formatNumber(val, 1)}</div>
              </div>
            ))}
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-blue-400/10 pt-2 text-[10px] text-slate-400">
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
                  className="rounded border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 font-bold text-emerald-300 hover:bg-emerald-500/20"
                >
                  Check {optionChainSummary.levels?.atmStrike} CE
                </button>
                <button
                  type="button"
                  onClick={() => onAskPrompt(`${symbol} ${optionChainSummary.levels?.atmStrike} PE option entry`)}
                  className="rounded border border-rose-400/30 bg-rose-500/10 px-2 py-0.5 font-bold text-rose-300 hover:bg-rose-500/20"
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

function McxCommodityCard({ data, onAskPrompt }) {
  return (
    <div className="mt-4 space-y-3 border-t border-amber-400/20 pt-3 tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/25 bg-[#0a0f24] p-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-extrabold text-white">{data.displayName}</span>
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
              MCX · {data.contractSymbol}
            </span>
          </div>
          <div className="mt-1 text-[10px] text-slate-400">
            Expiry: <b className="text-slate-200">{data.expiryDate || 'Near-Month'}</b> · Lot Size:{' '}
            <b className="text-cyan-200">{data.lotSize ?? 'N/A'}</b> · Hours: {data.marketHours?.hoursLabel}
          </div>
        </div>
        <div className="text-right">
          <div className="text-sm font-black text-cyan-300">
            {data.ltp != null ? formatINR(data.ltp) : 'Quote N/A'}
          </div>
          {data.dayChangePct != null && (
            <div className={`text-[10px] font-bold ${data.dayChangePct >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
              {formatPct(data.dayChangePct)} (Prev {formatINR(data.prevClose)})
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-3 text-[11px]">
        <div className="rounded-xl border border-white/10 bg-[#050a1c] p-2.5">
          <div className="text-[9px] font-bold text-slate-400 uppercase">Day Range &amp; Volume</div>
          <div className="mt-1 font-semibold text-white">
            L {data.dayLow != null ? formatINR(data.dayLow) : 'N/A'} – H {data.dayHigh != null ? formatINR(data.dayHigh) : 'N/A'}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">Vol: {data.volume ? formatNumber(data.volume) : 'N/A'}</div>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#050a1c] p-2.5">
          <div className="text-[9px] font-bold text-slate-400 uppercase">OI Buildup</div>
          <div className="mt-1 font-bold text-cyan-200">{data.oiBuildup?.label || 'N/A'}</div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            OI: {data.openInterest ? formatNumber(data.openInterest) : 'N/A'}
          </div>
        </div>

        <div className="rounded-xl border border-white/10 bg-[#050a1c] p-2.5">
          <div className="text-[9px] font-bold text-slate-400 uppercase">MCX Technicals</div>
          {data.technicals ? (
            <div className="mt-1 text-[10px] text-emerald-200">
              RSI {data.technicals.rsi14 ?? '—'} · ST {formatINR(data.technicals.supertrend)} · VWAP {formatINR(data.technicals.vwap)}
            </div>
          ) : (
            <div className="mt-1 text-[10px] text-amber-300">
              OHLC candles unavailable without connected Groww Trade API MCX feed
            </div>
          )}
        </div>
      </div>

      {data.nseProxies?.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-300">
          <span className="font-bold text-slate-400">Supported NSE Liquid Alternatives:</span>
          {data.nseProxies.map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => onAskPrompt(`Analyse ${sym}`)}
              className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 font-bold text-emerald-200 hover:bg-emerald-500/20"
            >
              {sym}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
