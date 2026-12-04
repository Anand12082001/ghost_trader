import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Bot,
  CandlestickChart,
  ClipboardCheck,
  Code2,
  Compass,
  Grid3x3,
  History,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Palette,
  PhoneCall,
  RefreshCw,
  Scale,
  ShieldCheck,
  Sparkles,
  Target,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import AdminPanelPage from './components/AdminPanelPage.jsx';
import AuthPanel from './components/AuthPanel.jsx';
import BuySellBiasSection from './components/BuySellBiasSection.jsx';
import ClientAuthModal from './components/ClientAuthModal.jsx';
import CornerMomentumMonitor from './components/CornerMomentumMonitor.jsx';
import FreeTradingAccountModal from './components/FreeTradingAccountModal.jsx';
import GannSq9Section from './components/GannSq9Section.jsx';
import HistoryPage from './components/HistoryPage.jsx';
import LandingShowcase from './components/LandingShowcase.jsx';
import MarginsPanel from './components/MarginsPanel.jsx';
import MarketBackground3D, {
  DEFAULT_BG_THEME,
  THEME_PRESETS,
} from './components/MarketBackground3D.jsx';
import MarketChatbot from './components/MarketChatbot.jsx';
import MarketExplorer from './components/MarketExplorer.jsx';
import MyViewPage from './components/MyViewPage.jsx';
import OiPredictionSection from './components/OiPredictionSection.jsx';
import RawJsonInspector from './components/RawJsonInspector.jsx';
import SiteFooter from './components/SiteFooter.jsx';
import StrategyBuilderPage from './components/StrategyBuilderPage.jsx';
import SummaryCards from './components/SummaryCards.jsx';
import TipsReportPage from './components/TipsReportPage.jsx';
import { api, setClientToken } from './services/api.js';
import { formatDateTime } from './utils/formatters.js';
import { useNseMarketOpen } from './utils/marketHours.js';

export default function App() {
  const [bgTheme, setBgTheme] = useState(() => {
    try {
      const saved = localStorage.getItem('gt_bg_theme_v2');
      if (THEME_PRESETS.some((t) => t.id === saved)) return saved;
    } catch {
      // ignore storage errors
    }
    return DEFAULT_BG_THEME;
  });
  const [showThemeMenu, setShowThemeMenu] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', bgTheme);
    try {
      localStorage.setItem('gt_bg_theme_v2', bgTheme);
    } catch {
      // ignore
    }
  }, [bgTheme]);

  const [clientUser, setClientUser] = useState(null);
  const [clientAuthModal, setClientAuthModal] = useState({
    open: false,
    mode: 'login',
    nextTab: null,
    reason: '',
  });
  const [authStatus, setAuthStatus] = useState(null);
  const [dashboard, setDashboard] = useState(null);
  const [watchlist, setWatchlist] = useState([]);
  const [niftyBias, setNiftyBias] = useState(null);
  const [gannEntryCount, setGannEntryCount] = useState(0);
  const [gannIndexEntryCount, setGannIndexEntryCount] = useState(0);
  const [activeTab, setActiveTab] = useState(() => {
    if (typeof window !== 'undefined' && window.location.hash.toLowerCase() === '#gann-index-options') {
      return 'gann';
    }
    return 'overview';
  });
  const [selectedSymbol, setSelectedSymbol] = useState('RELIANCE');
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [showFreeAccountModal, setShowFreeAccountModal] = useState(() => {
    if (typeof window === 'undefined') return false;
    const hash = window.location.hash.toLowerCase();
    const params = new URLSearchParams(window.location.search);
    return (
      hash === '#free-trading-account' ||
      params.get('freeAccount') === '1' ||
      window.location.pathname.toLowerCase() === '/free-trading-account'
    );
  });
  const [showAiDrawer, setShowAiDrawer] = useState(false);

  const openFreeAccountModal = useCallback(() => {
    setShowFreeAccountModal(true);
  }, []);

  useEffect(() => {
    const syncHash = () => {
      const h = window.location.hash.toLowerCase();
      if (h === '#free-trading-account') {
        setShowFreeAccountModal(true);
      } else if (h === '#gann-index-options') {
        setActiveTab('gann');
      }
    };
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, []);
  const [isSamplePreview, setIsSamplePreview] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const marketOpen = useNseMarketOpen();

  const openClientAuth = useCallback((mode = 'login', { nextTab = null, reason = '' } = {}) => {
    setClientAuthModal({
      open: true,
      mode,
      nextTab,
      reason,
    });
  }, []);

  const loadData = useCallback(async (forceSample = false) => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [clientRes, status, wl, biasRes] = await Promise.all([
        api.getClientAuthStatus().catch(() => ({ authenticated: false, user: null })),
        api.getAuthStatus(),
        api.getWatchlist().catch(() => ({ items: [] })),
        api.getBias(false).catch(() => null),
      ]);
      const verifiedUser = clientRes?.authenticated ? clientRes.user : null;
      setClientUser(verifiedUser);
      setAuthStatus(status);
      setWatchlist(wl?.items || []);
      if (biasRes?.niftyBias) {
        setNiftyBias(biasRes.niftyBias);
      }

      if (!verifiedUser) {
        setDashboard(null);
        setIsSamplePreview(false);
        setGannEntryCount(0);
        setGannIndexEntryCount(0);
        setActiveTab('overview');
      } else {
        api
          .getGannNifty500(false)
          .then((gannRes) => {
            const count = Number(
              gannRes?.summary?.accurateEntryCount ?? gannRes?.suggestedStocks?.length ?? 0
            );
            setGannEntryCount(Number.isFinite(count) && count > 0 ? count : 0);
          })
          .catch(() => {
            // Non-blocking notification count load
          });
        api
          .getGannIndexOptions(false)
          .then((idxRes) => {
            const count = Number(
              idxRes?.summary?.accurateEntryCount ?? idxRes?.suggestedStocks?.length ?? 0
            );
            setGannIndexEntryCount(Number.isFinite(count) && count > 0 ? count : 0);
          })
          .catch(() => {
            // Non-blocking index options notification count load
          });

        if (forceSample) {
          const preview = await api.getPreviewDashboard();
          setDashboard(preview);
          setIsSamplePreview(true);
        } else if (status.connected) {
          const snap = await api.getDashboard();
          setDashboard(snap);
          setIsSamplePreview(false);
        } else {
          setDashboard(null);
          setIsSamplePreview(false);
        }
      }
    } catch (err) {
      setErrorMsg(err.message || 'Unable to reach Ghost Trader backend.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(false);
  }, [loadData]);

  // Listen for API 401 CLIENT_AUTH_REQUIRED events cleanly
  useEffect(() => {
    const onAuthRequired = () => {
      setClientUser(null);
      setDashboard(null);
      setGannEntryCount(0);
      setShowAiDrawer(false);
      setActiveTab('overview');
      openClientAuth('login', {
        reason: 'Please log in with your verified client account to access Ghost Trader services.',
      });
    };
    window.addEventListener('gt:client-auth-required', onAuthRequired);
    return () => window.removeEventListener('gt:client-auth-required', onAuthRequired);
  }, [openClientAuth]);

  // Auto-refresh Overview watchlist & NIFTY Bias every 10s while visible & market is open
  useEffect(() => {
    if (!marketOpen || isSamplePreview || activeTab !== 'overview') return undefined;
    let cancelled = false;

    const refreshOverviewFeeds = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const [wl, biasRes] = await Promise.all([
          api.getWatchlist().catch(() => null),
          api.getBias(Boolean(clientUser)).catch(() => null),
        ]);
        if (!cancelled && Array.isArray(wl?.items) && wl.items.length > 0) {
          setWatchlist(wl.items);
        }
        if (!cancelled && biasRes?.niftyBias) {
          setNiftyBias(biasRes.niftyBias);
        }
      } catch {
        // Non-blocking background refresh
      }
    };

    const timerId = window.setInterval(refreshOverviewFeeds, 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, [marketOpen, isSamplePreview, activeTab, clientUser]);

  // Refresh Gann Sq 9 menu notification count every 30s while market is open on other tabs
  useEffect(() => {
    if (!marketOpen || !clientUser || activeTab === 'gann') return undefined;
    let cancelled = false;
    const refreshGannCount = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const [gannRes, idxRes] = await Promise.all([
          api.getGannNifty500(false).catch(() => null),
          api.getGannIndexOptions(false).catch(() => null),
        ]);
        if (!cancelled && gannRes) {
          const count = Number(
            gannRes?.summary?.accurateEntryCount ?? gannRes?.suggestedStocks?.length ?? 0
          );
          setGannEntryCount(Number.isFinite(count) && count > 0 ? count : 0);
        }
        if (!cancelled && idxRes) {
          const idxCount = Number(
            idxRes?.summary?.accurateEntryCount ?? idxRes?.suggestedStocks?.length ?? 0
          );
          setGannIndexEntryCount(Number.isFinite(idxCount) && idxCount > 0 ? idxCount : 0);
        }
      } catch {
        // Non-blocking badge refresh
      }
    };
    const timerId = window.setInterval(refreshGannCount, 30_000);
    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, [marketOpen, clientUser, activeTab]);

  const requireClientAccess = (targetTab, reason) => {
    if (!clientUser) {
      openClientAuth('login', {
        nextTab: targetTab,
        reason: reason || 'Sign in or create a verified account to access all Ghost Trader tools.',
      });
      return false;
    }
    return true;
  };

  const handleTabSelect = (tabId) => {
    if (tabId !== 'overview' && !clientUser) {
      openClientAuth('login', {
        nextTab: tabId,
        reason: 'Only the Homepage is public. Please log in or sign up to unlock this tool.',
      });
      return;
    }
    setActiveTab(tabId);
  };

  const handleToggleSamplePreview = async () => {
    if (!requireClientAccess('overview')) return;
    setShowAuthModal(false);
    if (isSamplePreview) {
      await loadData(false);
    } else {
      await loadData(true);
    }
  };

  const handleSelectSymbol = (sym) => {
    setSelectedSymbol(sym);
    if (!clientUser) {
      openClientAuth('login', {
        nextTab: 'market',
        reason: `Log in or sign up to view your Watchlist & live charts for ${sym}.`,
      });
      return;
    }
    setActiveTab('market');
  };

  const handleAskAiSymbol = (sym) => {
    setSelectedSymbol(sym);
    if (!clientUser) {
      openClientAuth('login', {
        nextTab: 'ai',
        reason: 'Log in or sign up to ask OK JAANU AI Assistant.',
      });
      return;
    }
    if (activeTab !== 'ai') {
      setShowAiDrawer(true);
    }
  };

  const isAdmin = clientUser?.role === 'admin';

  const handleClientAuthenticated = async (user) => {
    const nextTab = clientAuthModal.nextTab;
    setClientUser(user);
    setClientAuthModal({ open: false, mode: 'login', nextTab: null, reason: '' });
    if (nextTab && nextTab !== 'overview') {
      setActiveTab(nextTab);
    } else if (user?.role === 'admin') {
      setActiveTab('admin');
    }
    await loadData(false);
  };

  const handleClientLogout = async () => {
    try {
      await api.logoutClient();
    } catch {
      // ignore network failure on logout
    }
    setClientToken('');
    setClientUser(null);
    setDashboard(null);
    setGannEntryCount(0);
    setGannIndexEntryCount(0);
    setIsSamplePreview(false);
    setShowAuthModal(false);
    setShowAiDrawer(false);
    setActiveTab('overview');
  };

  const clientTabs = [
    { id: 'overview', label: 'Home', icon: LayoutDashboard },
    { id: 'bias', label: 'NIFTY Bias', icon: Scale },
    { id: 'gann', label: 'Gann Sq 9', icon: Grid3x3 },
    { id: 'oi', label: 'OI & Levels', icon: Target },
    { id: 'market', label: 'Watchlist', icon: CandlestickChart },
    { id: 'builder', label: 'Strategy Builder', icon: ShieldCheck },
    { id: 'myview', label: 'My View', icon: Compass },
    { id: 'ai', label: 'OK JAANU', icon: Bot },
  ];

  const tabs = isAdmin
    ? [
        ...clientTabs,
        { id: 'admin', label: 'Admin Panel', icon: Users },
        { id: 'eod', label: 'EOD Report', icon: ClipboardCheck },
        { id: 'history', label: 'History', icon: History },
        { id: 'raw', label: 'API Inspector', icon: Code2 },
      ]
    : clientTabs;

  const statusPill = authStatus?.connected
    ? {
        text: 'MONEY Live',
        cls: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300',
      }
    : isSamplePreview
      ? {
          text: 'Sample Preview',
          cls: 'border-amber-400/35 bg-amber-500/15 text-amber-300',
        }
      : {
          text: 'API Ready',
          cls: 'border-blue-400/30 bg-blue-500/10 text-blue-300',
        };

  return (
    <div className="relative flex min-h-screen flex-col text-slate-100">
      <MarketBackground3D
        theme={bgTheme}
        biasMood={niftyBias?.dominantSide || niftyBias?.verdict || 'NEUTRAL'}
      />

      {/* Sticky 2-Tier Header: Top Utility Bar + Aligned Horizontal Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-black/55 backdrop-blur-xl">
        {/* Row 1: Brand Identity + Theme & Auth Controls */}
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 sm:gap-3 sm:px-6 sm:py-3">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => handleTabSelect('overview')}
              className="h-9 w-9 shrink-0 overflow-hidden rounded-xl border border-emerald-400/35 bg-black/60 shadow-[0_0_22px_rgba(16,185,129,0.3)] transition hover:scale-[1.03] sm:h-10 sm:w-10"
            >
              <img
                src="/logos/ghost-trader-candlestick.jpg"
                alt="Ghost Trader logo"
                className="h-full w-full object-cover"
              />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <h1 className="truncate text-sm font-extrabold tracking-tight text-white sm:text-base">
                  Ghost Trader
                </h1>
                <span className="hidden rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold tracking-wider text-emerald-300 uppercase min-[420px]:inline-block">
                  Pro Console
                </span>
              </div>
              <p className="max-w-[165px] truncate text-[10px] text-slate-400 sm:max-w-none sm:text-[11px]">
                {dashboard?.fetchedAt
                  ? `MONEY synced ${formatDateTime(dashboard.fetchedAt)}`
                  : isAdmin
                    ? 'Admin & Client Protected · MONEY API Desk'
                    : 'NSE · BSE · MCX · AI Trading Terminal'}
              </p>
            </div>
          </div>

          {/* Right Action Controls */}
          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2">
            {/* Interactive 3D Theme Selector */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowThemeMenu((v) => !v)}
                title="Switch 3D Theme"
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-white/30 hover:bg-white/10"
              >
                <Palette className="h-3.5 w-3.5 text-amber-300" />
                <span className="hidden sm:inline">
                  {(THEME_PRESETS.find((t) => t.id === bgTheme) || THEME_PRESETS[0]).name}
                </span>
              </button>

              {showThemeMenu && (
                <div className="glass-panel-glow absolute right-0 z-50 mt-2 w-[min(85vw,15rem)] rounded-2xl p-2 shadow-2xl">
                  <div className="px-2 py-1 text-[10px] font-bold tracking-wider text-slate-400 uppercase">
                    Select 3D Theme
                  </div>
                  <div className="mt-1 space-y-1">
                    {THEME_PRESETS.map((preset) => {
                      const active = preset.id === bgTheme;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setBgTheme(preset.id);
                            setShowThemeMenu(false);
                          }}
                          className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition ${
                            active
                              ? 'border border-white/25 bg-white/12 text-white'
                              : 'text-slate-300 hover:bg-white/5 hover:text-white'
                          }`}
                        >
                          <span
                            className={`h-4 w-4 shrink-0 rounded-full bg-gradient-to-br shadow-sm ${preset.swatch}`}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-bold leading-tight">{preset.name}</div>
                            <div className="truncate text-[10px] text-slate-400">
                              {preset.subtitle}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {!clientUser ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={openFreeAccountModal}
                  className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-bold text-emerald-200 transition hover:bg-emerald-500/25 sm:gap-1.5 sm:px-3 sm:text-xs"
                >
                  <PhoneCall className="h-3.5 w-3.5 text-emerald-300" />
                  <span className="hidden sm:inline">Free Trading A/c</span>
                  <span className="sm:hidden">Free A/c</span>
                </button>

                <button
                  type="button"
                  onClick={() => openClientAuth('login')}
                  className="inline-flex items-center gap-1 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-2.5 py-1.5 text-[11px] font-bold text-cyan-200 transition hover:bg-cyan-500/25 sm:gap-1.5 sm:px-3 sm:text-xs"
                >
                  <Lock className="h-3.5 w-3.5" />
                  Login
                </button>

                <button
                  type="button"
                  onClick={() => openClientAuth('signup')}
                  className="btn-electric inline-flex items-center gap-1 rounded-xl px-3 py-1.5 text-[11px] font-bold text-white transition sm:gap-1.5 sm:px-3.5 sm:text-xs"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  Sign Up
                </button>

                <button
                  type="button"
                  onClick={() => openClientAuth('forgot')}
                  className="hidden sm:inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-300 transition hover:border-amber-400/40 hover:text-amber-200"
                >
                  Forgot Password
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={openFreeAccountModal}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-bold text-emerald-200 transition hover:bg-emerald-500/25 sm:px-3 sm:text-xs"
                >
                  <PhoneCall className="h-3.5 w-3.5 text-emerald-300" />
                  <span className="hidden md:inline">Free Trading A/c</span>
                  <span className="md:hidden">Free A/c</span>
                </button>

                <span
                  title={`${clientUser.email} · ${clientUser.mobile || 'Admin'}`}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold ${
                    isAdmin
                      ? 'border-amber-400/45 bg-amber-500/20 text-amber-200'
                      : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                  }`}
                >
                  <UserCheck className="h-3.5 w-3.5 shrink-0" />
                  <span className="max-w-[120px] truncate sm:max-w-none">{clientUser.name}</span>
                  <span className="hidden md:inline opacity-80">
                    · {isAdmin ? 'ADMIN' : `${clientUser.location} · ${clientUser.tradingExperience}`}
                  </span>
                </span>

                {isAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleTabSelect('admin')}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                        activeTab === 'admin'
                          ? 'border-amber-400/60 bg-amber-500/25 text-amber-100'
                          : 'border-amber-400/35 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                      }`}
                    >
                      <Users className="h-3.5 w-3.5" />
                      Admin Panel
                    </button>

                    <span
                      className={`hidden md:inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold ${statusPill.cls}`}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-current" />
                      {statusPill.text}
                    </span>

                    <button
                      type="button"
                      onClick={() => setShowAuthModal(true)}
                      className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-blue-400/25 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-blue-400/50 hover:bg-white/10"
                    >
                      <KeyRound className="h-3.5 w-3.5 text-cyan-300" />
                      {authStatus?.connected ? 'API Settings' : 'Connect MONEY'}
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => loadData(isSamplePreview)}
                  disabled={loading}
                  className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold text-white transition disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  <span className="hidden sm:inline">Sync</span>
                </button>

                <button
                  type="button"
                  onClick={handleClientLogout}
                  title="Log out"
                  className="inline-flex items-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/20"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Logout</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Row 2: Dedicated Aligned Horizontal Navigation Strip */}
        <div className="border-t border-white/10 bg-black/30">
          <nav className="mx-auto flex max-w-7xl items-center gap-1 overflow-x-auto px-4 py-2 sm:px-6">
            {tabs.map((t, idx) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              const locked = t.id !== 'overview' && !clientUser;
              const isAdminTab = ['admin', 'eod', 'history', 'raw'].includes(t.id);
              const prevIsClient = idx === 8 && isAdmin;
              return (
                <div key={t.id} className="flex shrink-0 items-center gap-1">
                  {prevIsClient && (
                    <span className="mx-1.5 hidden h-4 w-px bg-white/15 sm:inline-block" />
                  )}
                  <button
                    type="button"
                    onClick={() => handleTabSelect(t.id)}
                    title={locked ? 'Sign in required to unlock' : t.label}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                      active
                        ? isAdminTab
                          ? 'border border-amber-400/50 bg-amber-500/20 text-amber-100 shadow-sm'
                          : 'border border-emerald-400/40 bg-emerald-500/18 text-white shadow-sm'
                        : locked
                          ? 'border border-transparent text-slate-400 hover:bg-white/5 hover:text-slate-200'
                          : isAdminTab
                            ? 'border border-transparent text-amber-200/80 hover:bg-amber-500/10 hover:text-amber-100'
                            : 'border border-transparent text-slate-300 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                    {!locked && t.id === 'gann' && gannEntryCount + gannIndexEntryCount > 0 && (
                      <span
                        title={`${gannEntryCount} stocks + ${gannIndexEntryCount} index/futures kept accurate in Gann Sq 9`}
                        className="inline-flex h-4.5 min-w-[1.15rem] items-center justify-center rounded-full bg-amber-400 px-1.5 text-[10px] font-black leading-none text-slate-950 shadow-[0_0_10px_rgba(251,191,36,0.55)] tabular-nums"
                      >
                        {gannEntryCount + gannIndexEntryCount}
                      </span>
                    )}
                    {locked && <Lock className="h-2.5 w-2.5 text-amber-400/80" />}
                  </button>
                </div>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 mx-auto w-full max-w-7xl flex-1 space-y-8 px-4 py-6 sm:px-6 sm:py-8">
        {isSamplePreview && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                <strong>Sample Preview Mode:</strong> Showing simulated MONEY portfolio &amp; order data.
              </span>
            </div>
            <button
              type="button"
              onClick={() => loadData(false)}
              className="rounded-lg border border-amber-400/40 bg-amber-400/15 px-3 py-1 font-semibold text-amber-100 hover:bg-amber-400/25"
            >
              Exit Preview
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        {/* HOME / OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="space-y-8">
            <LandingShowcase
              watchlist={watchlist}
              niftyBias={niftyBias}
              connected={Boolean(authStatus?.connected)}
              clientUser={clientUser}
              onSelectTab={handleTabSelect}
              onOpenCharts={() => handleTabSelect('market')}
              onOpenBias={() => handleTabSelect('bias')}
              onOpenAuth={() => setShowAuthModal(true)}
              onOpenLogin={() => openClientAuth('login')}
              onOpenSignup={() => openClientAuth('signup')}
              onOpenForgot={() => openClientAuth('forgot')}
              onOpenFreeAccount={openFreeAccountModal}
              onSelectSymbol={handleSelectSymbol}
            />

            {clientUser && (
              <>
                <OiPredictionSection compact onOpenFull={() => handleTabSelect('oi')} />

                {/* Connected MONEY Account Dashboard Section (Admin Panel Only) */}
                {isAdmin &&
                  (dashboard ? (
                    <section className="space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="text-[11px] font-bold tracking-[0.2em] text-blue-400 uppercase">
                            Admin Broker Account
                          </div>
                          <h3 className="text-xl font-extrabold text-white">
                            MONEY Account &amp; Portfolio
                          </h3>
                        </div>
                        <button
                          type="button"
                          onClick={handleToggleSamplePreview}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/25 bg-white/5 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-blue-400/50 hover:bg-white/10"
                        >
                          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                          {isSamplePreview ? 'Exit Sample Preview' : 'Preview Sample Portfolio'}
                        </button>
                      </div>

                      <SummaryCards dashboard={dashboard} />
                      <MarginsPanel margins={dashboard.margins} />
                    </section>
                  ) : (
                    <section className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-6">
                      <div>
                        <h3 className="text-base font-bold text-white">
                          Want to see your live MONEY Account Balances &amp; Holdings?
                        </h3>
                        <p className="mt-1 text-xs text-slate-400">
                          Click Connect MONEY to link your MONEY API Key &amp; Secret, or load the Sample Portfolio Preview.
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2.5">
                        <button
                          type="button"
                          onClick={() => setShowAuthModal(true)}
                          className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold text-white"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          Connect MONEY Account
                        </button>
                        <button
                          type="button"
                          onClick={handleToggleSamplePreview}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-blue-400/25 bg-white/5 px-4 py-2.5 text-xs font-semibold text-slate-200 hover:bg-white/10"
                        >
                          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                          Preview Sample Portfolio
                        </button>
                      </div>
                    </section>
                  ))}
              </>
            )}
          </div>
        )}

        {clientUser && activeTab === 'bias' && (
          <BuySellBiasSection
            isAdmin={isAdmin}
            onBiasUpdated={(nextBias) => setNiftyBias(nextBias)}
          />
        )}

        {clientUser && activeTab === 'gann' && (
          <GannSq9Section
            onSelectSymbol={handleSelectSymbol}
            onScanUpdated={(gannRes) => {
              const count = Number(
                gannRes?.summary?.accurateEntryCount ?? gannRes?.suggestedStocks?.length ?? 0
              );
              setGannEntryCount(Number.isFinite(count) && count > 0 ? count : 0);
            }}
            onIndexScanUpdated={(idxRes) => {
              const count = Number(
                idxRes?.summary?.accurateEntryCount ?? idxRes?.suggestedStocks?.length ?? 0
              );
              setGannIndexEntryCount(Number.isFinite(count) && count > 0 ? count : 0);
            }}
          />
        )}

        {clientUser && activeTab === 'oi' && <OiPredictionSection />}

        {clientUser && activeTab === 'builder' && <StrategyBuilderPage />}

        {clientUser && activeTab === 'myview' && (
          <MyViewPage
            onSelectSymbol={handleSelectSymbol}
            onOpenReport={isAdmin ? () => handleTabSelect('eod') : undefined}
          />
        )}

        {clientUser && activeTab === 'ai' && (
          <MarketChatbot
            contextSymbol={selectedSymbol}
            niftyBias={niftyBias}
            onSelectSymbol={handleSelectSymbol}
          />
        )}

        {clientUser && activeTab === 'market' && (
          <MarketExplorer
            initialSymbol={selectedSymbol}
            isSamplePreview={isSamplePreview}
          />
        )}

        {isAdmin && activeTab === 'admin' && (
          <AdminPanelPage
            onOpenTab={handleTabSelect}
            onOpenApiSettings={() => setShowAuthModal(true)}
          />
        )}

        {isAdmin && activeTab === 'eod' && <TipsReportPage onSelectSymbol={handleSelectSymbol} />}

        {isAdmin && activeTab === 'history' && <HistoryPage />}

        {isAdmin && activeTab === 'raw' && (
          <RawJsonInspector dashboard={dashboard} authStatus={authStatus} />
        )}
      </main>

      <SiteFooter
        clientUser={clientUser}
        isAdmin={isAdmin}
        onSelectTab={handleTabSelect}
        onOpenAuth={openClientAuth}
        onOpenFreeAccount={openFreeAccountModal}
      />

      {showFreeAccountModal && (
        <FreeTradingAccountModal
          clientUser={clientUser}
          onClose={() => {
            setShowFreeAccountModal(false);
            if (window.location.hash.toLowerCase() === '#free-trading-account') {
              window.history.replaceState(null, '', window.location.pathname + window.location.search);
            }
          }}
        />
      )}

      {clientUser && (
        <CornerMomentumMonitor
          onSelectSymbol={handleSelectSymbol}
          onAskAi={handleAskAiSymbol}
        />
      )}

      {/* Floating AI Analyst Quick-Chat Drawer (shifted above Netlify badge) */}
      {clientUser && activeTab !== 'ai' && (
        <>
          {showAiDrawer && (
            <div className="fixed right-3 bottom-36 z-40 w-[calc(100vw-1.5rem)] max-w-[460px] shadow-2xl sm:right-5 sm:bottom-36 sm:w-[min(94vw,460px)]">
              <div className="mb-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowAiDrawer(false)}
                  className="inline-flex items-center gap-1 rounded-full border border-blue-400/30 bg-[#070d24] px-3 py-1 text-[11px] font-bold text-slate-200 hover:border-rose-400/50 hover:text-rose-200"
                >
                  <X className="h-3.5 w-3.5" />
                  Close OK JAANU
                </button>
              </div>
              <MarketChatbot
                drawerMode
                contextSymbol={selectedSymbol}
                niftyBias={niftyBias}
                onSelectSymbol={(sym) => {
                  setShowAiDrawer(false);
                  handleSelectSymbol(sym);
                }}
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowAiDrawer((v) => !v)}
            className="btn-electric fixed right-3 bottom-20 z-40 inline-flex items-center gap-1.5 rounded-full px-3.5 py-2.5 text-[11px] font-extrabold text-white shadow-xl sm:right-5 sm:bottom-20 sm:gap-2 sm:px-4 sm:py-3 sm:text-xs"
          >
            <Bot className="h-4 w-4 shrink-0" />
            <span className="sm:hidden">{showAiDrawer ? 'Hide AI' : 'OK JAANU'}</span>
            <span className="hidden sm:inline">{showAiDrawer ? 'Hide OK JAANU' : 'Ask OK JAANU'}</span>
          </button>
        </>
      )}

      {/* Client Auth Modal (Login / Sign Up + OTP / Forgot Password) rendered above all stacking contexts */}
      {clientAuthModal.open && (
        <ClientAuthModal
          initialMode={clientAuthModal.mode}
          reason={clientAuthModal.reason}
          onClose={() =>
            setClientAuthModal({ open: false, mode: 'login', nextTab: null, reason: '' })
          }
          onAuthenticated={handleClientAuthenticated}
        />
      )}

      {/* Broker API Settings Modal */}
      {clientUser && showAuthModal && (
        <div
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowAuthModal(false);
          }}
          className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-[#020510]/85 p-3 backdrop-blur-md sm:items-center sm:p-5"
        >
          <div className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-4xl overflow-y-auto sm:max-h-[90dvh]">
            <AuthPanel
              authStatus={authStatus}
              isSamplePreview={isSamplePreview}
              onToggleSamplePreview={handleToggleSamplePreview}
              onClose={() => setShowAuthModal(false)}
              onConnected={async () => {
                setShowAuthModal(false);
                await loadData(false);
              }}
              onDisconnected={async () => {
                await loadData(false);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
