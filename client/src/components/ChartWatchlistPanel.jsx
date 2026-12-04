import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight,
  Bookmark,
  BookmarkCheck,
  Plus,
  RefreshCw,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatINR, formatNumber, formatPct, pnlColor } from '../utils/formatters.js';

const WATCHLIST_FONT_KEY = 'gt_watchlist_font_size_v1';

function loadWatchlistFontPx() {
  try {
    const raw = Number(localStorage.getItem(WATCHLIST_FONT_KEY));
    if (Number.isFinite(raw) && raw >= 10 && raw <= 22) return raw;
  } catch {
    // ignore storage errors
  }
  return 12;
}

function formatCompactVolume(vol) {
  const n = Number(vol);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1e7) return `${(n / 1e7).toFixed(2)}Cr`;
  if (n >= 1e5) return `${(n / 1e5).toFixed(2)}L`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return formatNumber(n, 0);
}

export default function ChartWatchlistPanel({
  symbols = [],
  items = [],
  activeSymbol = 'RELIANCE',
  activeExchange = 'NSE',
  loading = false,
  adding = false,
  errorMsg = '',
  liveEnabled = true,
  marketOpen = false,
  pollSeconds = 5,
  isSamplePreview = false,
  lastSyncedAt = null,
  onSelectStock,
  onJumpToChart,
  onAddSymbol,
  onRemoveSymbol,
  onRefresh,
  isSymbolWatched,
  onToggleWatchActive,
}) {
  const [addInput, setAddInput] = useState('');
  const [addExchange, setAddExchange] = useState('NSE');
  const [suggestions, setSuggestions] = useState([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sortMode, setSortMode] = useState('DEFAULT');
  const [fontPx, setFontPx] = useState(loadWatchlistFontPx);
  const [flashMap, setFlashMap] = useState({});
  const prevPricesRef = useRef({});

  const updateFontPx = (nextPx) => {
    const clamped = Math.min(22, Math.max(10, Number(nextPx) || 12));
    setFontPx(clamped);
    try {
      localStorage.setItem(WATCHLIST_FONT_KEY, String(clamped));
    } catch {
      // ignore storage errors
    }
  };

  // Track individual price ticks for emerald/rose row price flash
  useEffect(() => {
    const nextFlashes = {};
    let hasChanges = false;
    for (const item of items) {
      const key = item.symbol;
      const cur = Number(item.last_price);
      const prev = prevPricesRef.current[key];
      if (prev !== undefined && Number.isFinite(cur) && cur !== prev) {
        nextFlashes[key] = cur > prev ? 'up' : 'down';
        hasChanges = true;
      }
      if (Number.isFinite(cur)) {
        prevPricesRef.current[key] = cur;
      }
    }
    if (hasChanges) {
      setFlashMap(nextFlashes);
      const t = window.setTimeout(() => setFlashMap({}), 850);
      return () => window.clearTimeout(t);
    }
    return undefined;
  }, [items]);

  // Live autocomplete lookup as user types in Add Stock input
  useEffect(() => {
    const q = addInput.trim().toUpperCase();
    if (!q || !searchOpen) {
      setSuggestions([]);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchMarketSymbols(q);
        if (!cancelled) {
          setSuggestions(Array.isArray(res?.items) ? res.items : []);
        }
      } catch {
        if (!cancelled) setSuggestions([]);
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addInput, searchOpen]);

  const itemBySymbol = useMemo(() => {
    const map = new Map();
    for (const item of items) {
      map.set(item.symbol, item);
      if (item.tradingSymbol) {
        map.set(`${item.exchange || 'NSE'}:${item.tradingSymbol}`, item);
      }
    }
    return map;
  }, [items]);

  const orderedRows = useMemo(() => {
    const base = symbols.map((symSpec) => {
      const hit = itemBySymbol.get(symSpec) || null;
      const hasEx = symSpec.includes(':');
      const [exPart, symPart] = hasEx
        ? symSpec.split(':')
        : [symSpec === 'SENSEX' ? 'BSE' : 'NSE', symSpec];
      return (
        hit || {
          symbol: symSpec,
          tradingSymbol: symPart,
          exchange: exPart,
          last_price: null,
          day_change: null,
          day_change_perc: null,
          open: null,
          high: null,
          low: null,
          prev_close: null,
          volume: null,
          market_time: null,
        }
      );
    });

    if (sortMode === 'GAINERS') {
      return [...base].sort(
        (a, b) => Number(b.day_change_perc ?? -999) - Number(a.day_change_perc ?? -999)
      );
    }
    if (sortMode === 'LOSERS') {
      return [...base].sort(
        (a, b) => Number(a.day_change_perc ?? 999) - Number(b.day_change_perc ?? 999)
      );
    }
    if (sortMode === 'ALPHA') {
      return [...base].sort((a, b) =>
        String(a.tradingSymbol || a.symbol).localeCompare(String(b.tradingSymbol || b.symbol))
      );
    }
    return base;
  }, [symbols, itemBySymbol, sortMode]);

  const handleSubmitAdd = async (e) => {
    e.preventDefault();
    const raw = addInput.trim().toUpperCase();
    if (!raw) return;
    const spec = raw.includes(':')
      ? raw
      : addExchange === 'BSE' && raw !== 'SENSEX'
        ? `BSE:${raw}`
        : raw;
    const ok = await onAddSymbol?.(spec);
    if (ok) {
      setAddInput('');
      setSuggestions([]);
      setSearchOpen(false);
    }
  };

  const handlePickSuggestion = async (sug) => {
    const spec =
      sug.exchange === 'BSE' && sug.symbol !== 'SENSEX' ? `BSE:${sug.symbol}` : sug.symbol;
    setSearchOpen(false);
    const ok = await onAddSymbol?.(spec);
    if (ok) {
      setAddInput('');
      setSuggestions([]);
    }
  };

  return (
    <div className="glass-panel rounded-2xl p-4 sm:p-5">
      {/* Top Toolbar: Title + Add Stock Input + Sort + Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-400/35 bg-amber-500/15 text-amber-300 shadow-[0_0_16px_rgba(251,191,36,0.18)]">
            <Star className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-extrabold text-white sm:text-lg">Watchlist</h3>
              <span className="rounded-full border border-blue-400/25 bg-blue-500/15 px-2.5 py-0.5 text-[11px] font-bold text-cyan-200 tabular-nums">
                {symbols.length} / 30 Stocks
              </span>
              <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                {!marketOpen
                  ? 'Market closed · Last quote'
                  : liveEnabled && !isSamplePreview
                    ? `Live streaming every ${pollSeconds}s`
                    : 'Auto-refresh paused'}
                {lastSyncedAt
                  ? ` · ${new Date(lastSyncedAt).toLocaleTimeString('en-IN', {
                      hour12: false,
                      timeZone: 'Asia/Kolkata',
                    })} IST`
                  : ''}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Add any NSE/BSE equity or index below · Click any row to load its chart &amp; price breakdown below
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Add Stock Form */}
          <form onSubmit={handleSubmitAdd} className="relative flex items-center gap-1.5">
            <select
              value={addExchange}
              onChange={(e) => setAddExchange(e.target.value)}
              aria-label="Watchlist exchange"
              className="rounded-xl border border-blue-400/20 bg-[#050a1c] px-2.5 py-1.5 text-xs font-semibold text-slate-200 focus:border-cyan-400 focus:outline-none"
            >
              <option value="NSE">NSE</option>
              <option value="BSE">BSE</option>
            </select>

            <div className="relative w-56 sm:w-64">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={addInput}
                onFocus={() => setSearchOpen(true)}
                onBlur={() => window.setTimeout(() => setSearchOpen(false), 160)}
                onChange={(e) => {
                  setAddInput(e.target.value.toUpperCase());
                  setSearchOpen(true);
                }}
                placeholder="Add stock (e.g. SBIN, INFY)..."
                className="w-full rounded-xl border border-blue-400/20 bg-[#050a1c] py-1.5 pr-2.5 pl-8 font-mono text-xs text-white placeholder:font-sans placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
              />

              {searchOpen && suggestions.length > 0 && (
                <div className="absolute right-0 left-0 z-30 mt-1.5 max-h-60 overflow-y-auto rounded-xl border border-cyan-400/30 bg-[#070f28] shadow-2xl">
                  {suggestions.map((sug) => (
                    <button
                      key={`${sug.exchange}:${sug.symbol}`}
                      type="button"
                      onMouseDown={(ev) => {
                        ev.preventDefault();
                        handlePickSuggestion(sug);
                      }}
                      className="flex w-full items-center justify-between border-b border-white/5 px-3 py-2 text-left text-xs transition hover:bg-cyan-500/15 last:border-b-0"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-white">{sug.symbol}</span>
                        <span className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] text-slate-400">
                          {sug.exchange}
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-cyan-300">
                        <Plus className="h-3 w-3" />
                        Add
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={adding || !addInput.trim()}
              className="btn-electric inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {adding ? 'Adding...' : 'Add'}
            </button>
          </form>

          {onToggleWatchActive && (
            <button
              type="button"
              onClick={onToggleWatchActive}
              disabled={adding}
              title={
                isSymbolWatched
                  ? `${activeSymbol} is already in your watchlist`
                  : `Add ${activeSymbol} to watchlist`
              }
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-bold transition ${
                isSymbolWatched
                  ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                  : 'border-amber-400/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
              }`}
            >
              {isSymbolWatched ? (
                <BookmarkCheck className="h-3.5 w-3.5" />
              ) : (
                <Bookmark className="h-3.5 w-3.5" />
              )}
              {isSymbolWatched ? 'Watching' : `+ ${activeSymbol}`}
            </button>
          )}

          {/* Sort Controls */}
          <div className="flex items-center gap-0.5 rounded-xl border border-blue-400/15 bg-[#050a1c] p-1">
            {[
              { id: 'DEFAULT', label: 'Added' },
              { id: 'GAINERS', label: '% ▲' },
              { id: 'LOSERS', label: '% ▼' },
              { id: 'ALPHA', label: 'A-Z' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSortMode(opt.id)}
                className={`rounded-lg px-2 py-0.5 text-[11px] font-semibold transition ${
                  sortMode === opt.id
                    ? 'bg-blue-500/25 text-cyan-200'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Watchlist Font Size Controls */}
          <div
            className="flex items-center gap-0.5 rounded-xl border border-blue-400/15 bg-[#050a1c] p-1"
            role="group"
            aria-label="Watchlist font size"
          >
            <button
              type="button"
              onClick={() => updateFontPx(fontPx - 2)}
              disabled={fontPx <= 10}
              title="Decrease Watchlist font size"
              aria-label="Decrease Watchlist font size"
              className="rounded-lg px-2 py-0.5 text-[11px] font-bold text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
            >
              A-
            </button>
            <button
              type="button"
              onClick={() => updateFontPx(12)}
              title="Reset Watchlist font size (12px)"
              aria-label={`Watchlist font size ${fontPx}px, click to reset`}
              className="rounded-lg bg-blue-500/20 px-2 py-0.5 font-mono text-[11px] font-bold text-cyan-200 tabular-nums transition hover:bg-blue-500/30"
            >
              {fontPx}px
            </button>
            <button
              type="button"
              onClick={() => updateFontPx(fontPx + 2)}
              disabled={fontPx >= 22}
              title="Increase Watchlist font size"
              aria-label="Increase Watchlist font size"
              className="rounded-lg px-2 py-0.5 text-[11px] font-bold text-slate-300 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
            >
              A+
            </button>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            title="Refresh all watchlist prices"
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-cyan-400/40 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="mt-3 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Full-Width High-Density Table (Sized so 15–16+ Stocks Fit Visibly at Once) */}
      <div className="mt-3 h-[536px] overflow-x-auto overflow-y-auto rounded-xl border border-blue-400/15 bg-[#050a1c]/80">
        {orderedRows.length === 0 ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs text-slate-400">
            Your watchlist is empty. Search and add any NSE/BSE stock above to watch live prices.
          </div>
        ) : (
          <table
            className="w-full min-w-[880px] border-collapse text-left tabular-nums"
            style={{ fontSize: `${fontPx}px` }}
          >
            <thead className="sticky top-0 z-10 bg-[#08102b] text-[0.83em] font-bold uppercase tracking-wider text-slate-400 shadow-[0_1px_0_rgba(96,165,250,0.18)]">
              <tr>
                <th className="w-9 px-[0.75em] py-[0.55em] text-center">#</th>
                <th className="px-[0.75em] py-[0.55em]">Stock</th>
                <th className="px-[0.75em] py-[0.55em] text-right">Live LTP</th>
                <th className="px-[0.75em] py-[0.55em] text-right">Day Change</th>
                <th className="px-[0.75em] py-[0.55em] text-right">Open</th>
                <th className="px-[0.75em] py-[0.55em] text-right">Day High</th>
                <th className="px-[0.75em] py-[0.55em] text-right">Day Low</th>
                <th className="px-[0.75em] py-[0.55em] text-right">Prev Close</th>
                <th className="px-[0.75em] py-[0.55em] text-right">Volume</th>
                <th className="px-[0.75em] py-[0.55em] text-right">Time (IST)</th>
                <th className="px-[0.75em] py-[0.55em] text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-[1em]">
              {orderedRows.map((row, idx) => {
                const rowTradingSym = row.tradingSymbol || row.symbol;
                const rowExch = row.exchange || (row.symbol === 'SENSEX' ? 'BSE' : 'NSE');
                const isActive =
                  rowTradingSym === activeSymbol && rowExch === activeExchange;
                const flash = flashMap[row.symbol];
                const chg = Number(row.day_change ?? 0);
                const hasPrice = Number(row.last_price) > 0;
                const hasChg =
                  hasPrice && row.day_change !== null && row.day_change !== undefined;

                return (
                  <tr
                    key={row.symbol}
                    onClick={() => onSelectStock?.(rowTradingSym, rowExch)}
                    className={`group cursor-pointer transition ${
                      isActive
                        ? 'bg-blue-500/18 shadow-[inset_3px_0_0_#22d3ee]'
                        : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <td className="px-[0.75em] py-[0.45em] text-center font-mono text-[0.9em] text-slate-500">
                      {idx + 1}
                    </td>

                    <td className="px-[0.75em] py-[0.45em]">
                      <div className="flex items-center gap-[0.45em]">
                        <span className="font-mono text-[1em] font-extrabold text-white">
                          {rowTradingSym}
                        </span>
                        <span className="rounded bg-white/5 px-[0.4em] py-[0.15em] text-[0.75em] font-bold leading-none text-slate-400">
                          {rowExch}
                        </span>
                        {isActive && (
                          <span className="rounded bg-cyan-500/20 px-[0.4em] py-[0.15em] text-[0.75em] font-bold leading-none text-cyan-200">
                            ACTIVE
                          </span>
                        )}
                      </div>
                    </td>

                    <td
                      className={`px-[0.75em] py-[0.45em] text-right font-mono text-[1em] font-extrabold transition-colors duration-300 ${
                        flash === 'up'
                          ? 'text-emerald-300'
                          : flash === 'down'
                            ? 'text-rose-300'
                            : 'text-white'
                      }`}
                    >
                      {hasPrice ? formatINR(row.last_price) : 'Loading...'}
                    </td>

                    <td
                      className={`px-[0.75em] py-[0.45em] text-right font-mono text-[0.92em] font-bold ${
                        hasChg ? pnlColor(row.day_change) : 'text-slate-500'
                      }`}
                    >
                      {hasChg ? (
                        <>
                          {chg > 0 ? '+' : ''}
                          {formatNumber(row.day_change, 2)} ({formatPct(row.day_change_perc)})
                        </>
                      ) : (
                        '—'
                      )}
                    </td>

                    <td className="px-[0.75em] py-[0.45em] text-right font-mono text-[0.92em] text-slate-200">
                      {row.open != null ? formatINR(row.open) : '—'}
                    </td>

                    <td className="px-[0.75em] py-[0.45em] text-right font-mono text-[0.92em] font-semibold text-emerald-300">
                      {row.high != null ? formatINR(row.high) : '—'}
                    </td>

                    <td className="px-[0.75em] py-[0.45em] text-right font-mono text-[0.92em] font-semibold text-rose-300">
                      {row.low != null ? formatINR(row.low) : '—'}
                    </td>

                    <td className="px-[0.75em] py-[0.45em] text-right font-mono text-[0.92em] text-cyan-200">
                      {row.prev_close != null ? formatINR(row.prev_close) : '—'}
                    </td>

                    <td className="px-[0.75em] py-[0.45em] text-right font-mono text-[0.92em] text-slate-300">
                      {formatCompactVolume(row.volume)}
                    </td>

                    <td className="px-[0.75em] py-[0.45em] text-right font-mono text-[0.92em] text-slate-400">
                      {row.market_time
                        ? new Date(Number(row.market_time) * 1000).toLocaleTimeString('en-IN', {
                            hour12: false,
                            hour: '2-digit',
                            minute: '2-digit',
                            timeZone: 'Asia/Kolkata',
                          })
                        : '—'}
                    </td>

                    <td className="px-[0.75em] py-[0.45em] text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (onJumpToChart) {
                              onJumpToChart(rowTradingSym, rowExch);
                            } else {
                              onSelectStock?.(rowTradingSym, rowExch);
                            }
                          }}
                          title={`Jump to ${rowTradingSym} Live Chart`}
                          className="inline-flex items-center gap-0.5 rounded-md border border-blue-400/20 bg-blue-500/10 px-[0.45em] py-[0.2em] text-[0.83em] font-semibold text-cyan-200 transition hover:border-cyan-400/45 hover:bg-blue-500/20"
                        >
                          Chart
                          <ArrowDownRight className="h-[0.85em] w-[0.85em]" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveSymbol?.(row.symbol);
                          }}
                          title={`Remove ${rowTradingSym} from watchlist`}
                          className="rounded-md p-[0.25em] text-slate-500 opacity-75 transition hover:bg-rose-500/15 hover:text-rose-300 group-hover:opacity-100"
                        >
                          <Trash2 className="h-[1em] w-[1em]" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
