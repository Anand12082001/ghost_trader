import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Award,
  BellRing,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  FileBarChart2,
  FileCode2,
  History,
  KeyRound,
  Link2,
  LogIn,
  Mail,
  MapPin,
  PauseCircle,
  Phone,
  PhoneCall,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatDateTime, formatDuration, formatRelativeTime } from '../utils/formatters.js';

export default function AdminPanelPage({
  onOpenTab,
  onOpenApiSettings,
  onNotificationsUpdated = null,
  killSwitch = null,
  killSwitchBusy = false,
  onKillSwitchAction = null,
}) {
  const [adminKillSwitch, setAdminKillSwitch] = useState(null);
  const effectiveKillSwitch = adminKillSwitch || killSwitch;
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [search, setSearch] = useState('');
  const [expFilter, setExpFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [clockOffsetMs, setClockOffsetMs] = useState(0);

  // Free Trading Account Opening Callbacks state
  const [callbackData, setCallbackData] = useState(null);
  const [callbackStatusFilter, setCallbackStatusFilter] = useState('ALL');
  const [updatingCallbackId, setUpdatingCallbackId] = useState('');
  const [openingUrlInput, setOpeningUrlInput] = useState('');
  const [openingUrlSaving, setOpeningUrlSaving] = useState(false);
  const [openingUrlNotice, setOpeningUrlNotice] = useState({ type: '', text: '' });
  const [copiedShareLink, setCopiedShareLink] = useState(false);

  // Google Mail (Gmail) Live OTP configuration state
  const [mailStatus, setMailStatus] = useState(null);
  const [gmailUser, setGmailUser] = useState('muruga.zebu@gmail.com');
  const [appPassword, setAppPassword] = useState('');
  const [senderName, setSenderName] = useState('Ghost Trader');
  const [testEmail, setTestEmail] = useState('muruga.zebu@gmail.com');
  const [mailSaving, setMailSaving] = useState(false);
  const [mailTesting, setMailTesting] = useState(false);
  const [mailNotice, setMailNotice] = useState({ type: '', text: '' });

  // Admin -> User Notifications Composer & History state
  const [sentNotifications, setSentNotifications] = useState([]);
  const [notifTitle, setNotifTitle] = useState('');
  const [notifMessage, setNotifMessage] = useState('');
  const [notifTone, setNotifTone] = useState('amber');
  const [notifTarget, setNotifTarget] = useState('ALL');
  const [notifSymbol, setNotifSymbol] = useState('');
  const [notifTab, setNotifTab] = useState('');
  const [notifSending, setNotifSending] = useState(false);
  const [notifNotice, setNotifNotice] = useState({ type: '', text: '' });
  const [activeView, setActiveView] = useState('HUB');

  const openView = useCallback((nextView) => {
    setActiveView(nextView);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const loadClients = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [clientsRes, mailRes, callbacksRes, notifRes, ksRes] = await Promise.all([
        api.getAdminClients(),
        api.getAdminMailConfig().catch(() => null),
        api.getAdminAccountCallbacks().catch(() => null),
        api.getAdminNotifications().catch(() => null),
        api.getAdminKillSwitch().catch(() => null),
      ]);
      if (ksRes) setAdminKillSwitch(ksRes);
      setData(clientsRes);
      if (clientsRes?.serverNow) {
        const parsedServerMs = Date.parse(clientsRes.serverNow);
        if (Number.isFinite(parsedServerMs)) {
          const clientNow = Date.now();
          setClockOffsetMs(parsedServerMs - clientNow);
          setNowMs(clientNow);
        }
      }
      if (mailRes) {
        setMailStatus(mailRes);
        if (mailRes.gmailUser) {
          setGmailUser(mailRes.gmailUser);
          setTestEmail(mailRes.gmailUser);
        }
        if (mailRes.senderName) setSenderName(mailRes.senderName);
      }
      if (callbacksRes) {
        setCallbackData(callbacksRes);
        setOpeningUrlInput(callbacksRes.openingLinkUrl || '');
      }
      if (Array.isArray(notifRes?.items)) {
        setSentNotifications(notifRes.items);
      }
    } catch (err) {
      setErrorMsg(err.message || 'Unable to load registered clients.');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleSaveOpeningLink = async (e) => {
    e.preventDefault();
    setOpeningUrlSaving(true);
    setOpeningUrlNotice({ type: '', text: '' });
    try {
      const res = await api.saveAdminAccountOpeningConfig({
        openingLinkUrl: openingUrlInput,
      });
      setOpeningUrlInput(res.openingLinkUrl || '');
      setCallbackData((prev) =>
        prev ? { ...prev, openingLinkUrl: res.openingLinkUrl || '' } : prev
      );
      setOpeningUrlNotice({
        type: 'ok',
        text: res.openingLinkUrl
          ? 'Partner Free Trading Account link saved!'
          : 'Partner account link cleared (callback-only mode).',
      });
    } catch (err) {
      setOpeningUrlNotice({
        type: 'err',
        text: err.message || 'Unable to save opening link URL.',
      });
    } finally {
      setOpeningUrlSaving(false);
    }
  };

  const handleUpdateCallbackStatus = async (id, nextStatus) => {
    setUpdatingCallbackId(id);
    try {
      const res = await api.updateAdminAccountCallback(id, { status: nextStatus });
      if (res?.request) {
        setCallbackData((prev) => {
          if (!prev) return prev;
          const updatedRequests = (prev.requests || []).map((item) =>
            item.id === id ? res.request : item
          );
          return {
            ...prev,
            requests: updatedRequests,
            stats: {
              totalRequests: updatedRequests.length,
              pendingCount: updatedRequests.filter((r) => (r.status || 'PENDING') === 'PENDING').length,
              calledCount: updatedRequests.filter((r) => r.status === 'CALLED').length,
              openedCount: updatedRequests.filter((r) => r.status === 'ACCOUNT_OPENED').length,
              closedCount: updatedRequests.filter((r) => r.status === 'CLOSED').length,
            },
          };
        });
      }
    } catch (err) {
      setErrorMsg(err.message || 'Failed to update callback status.');
    } finally {
      setUpdatingCallbackId('');
    }
  };

  const handleCopyShareLink = async () => {
    const shareUrl = `${window.location.origin}/#free-trading-account`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedShareLink(true);
      window.setTimeout(() => setCopiedShareLink(false), 2000);
    } catch {
      setOpeningUrlNotice({ type: 'ok', text: `Share link: ${shareUrl}` });
    }
  };

  const handleSaveGmailConfig = async (e) => {
    e.preventDefault();
    setMailSaving(true);
    setMailNotice({ type: '', text: '' });
    try {
      const res = await api.saveAdminMailConfig({
        gmailUser,
        appPassword,
        senderName,
      });
      setMailStatus(res.mailStatus);
      setAppPassword('');
      setMailNotice({ type: 'ok', text: res.message || 'Gmail verified and connected!' });
    } catch (err) {
      setMailNotice({ type: 'err', text: err.message || 'Failed to verify Gmail settings.' });
    } finally {
      setMailSaving(false);
    }
  };

  const handleSendTestEmail = async () => {
    setMailTesting(true);
    setMailNotice({ type: '', text: '' });
    try {
      const res = await api.sendAdminTestMail(testEmail || gmailUser);
      setMailNotice({ type: 'ok', text: res.message || 'Test email delivered!' });
    } catch (err) {
      setMailNotice({ type: 'err', text: err.message || 'Failed to send test email.' });
    } finally {
      setMailTesting(false);
    }
  };

  const handleClearGmailConfig = async () => {
    setMailSaving(true);
    setMailNotice({ type: '', text: '' });
    try {
      await api.clearAdminMailConfig();
      const updated = await api.getAdminMailConfig().catch(() => null);
      setMailStatus(updated);
      setMailNotice({ type: 'ok', text: 'Saved Admin Panel Gmail config cleared.' });
    } catch (err) {
      setMailNotice({ type: 'err', text: err.message || 'Unable to clear config.' });
    } finally {
      setMailSaving(false);
    }
  };

  const handleSendAdminNotification = async (e) => {
    e.preventDefault();
    setNotifSending(true);
    setNotifNotice({ type: '', text: '' });
    try {
      const selectedClient =
        notifTarget !== 'ALL' ? clients.find((c) => c.id === notifTarget) : null;
      const res = await api.sendAdminNotification({
        title: notifTitle,
        message: notifMessage,
        tone: notifTone,
        symbol: notifSymbol,
        targetTab: notifTab,
        targetType: selectedClient ? 'USER' : 'ALL',
        targetUserId: selectedClient?.id || '',
        targetEmail: selectedClient?.email || '',
        targetName: selectedClient?.name || '',
      });
      if (res?.notification) {
        setSentNotifications((prev) => [res.notification, ...prev]);
      }
      setNotifTitle('');
      setNotifMessage('');
      setNotifSymbol('');
      setNotifTab('');
      setNotifNotice({
        type: 'ok',
        text: selectedClient
          ? `Notification sent to ${selectedClient.name} (${selectedClient.email}).`
          : 'Broadcast notification sent to all users.',
      });
      onNotificationsUpdated?.();
    } catch (err) {
      setNotifNotice({
        type: 'err',
        text: err.message || 'Failed to send notification.',
      });
    } finally {
      setNotifSending(false);
    }
  };

  const handleDeleteAdminNotification = async (id) => {
    setNotifNotice({ type: '', text: '' });
    try {
      await api.deleteAdminNotification(id);
      setSentNotifications((prev) => prev.filter((item) => item.id !== id));
      onNotificationsUpdated?.();
    } catch (err) {
      setNotifNotice({
        type: 'err',
        text: err.message || 'Unable to delete notification.',
      });
    }
  };

  useEffect(() => {
    loadClients();
  }, [loadClients]);

  // Local clock tick every 30s so active login durations count up without background network traffic
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const effectiveNowMs = nowMs + clockOffsetMs;
  const serverNowMs = useMemo(() => {
    const ms = data?.serverNow ? Date.parse(data.serverNow) : NaN;
    return Number.isFinite(ms) ? ms : effectiveNowMs;
  }, [data?.serverNow, effectiveNowMs]);
  const elapsedSinceFetchMs = Math.max(0, effectiveNowMs - serverNowMs);

  const clients = useMemo(() => data?.clients || [], [data]);
  const stats = data?.stats || {
    totalClients: 0,
    activeNowCount: 0,
    idleCount: 0,
    offlineCount: 0,
    beginnerCount: 0,
    experiencedCount: 0,
    uniqueLocations: 0,
  };

  const activeClients = useMemo(
    () => clients.filter((c) => c.isActive || c.activityStatus === 'ACTIVE'),
    [clients]
  );

  const getLiveDurationLabel = useCallback(
    (client) => {
      if (client.isActive && client.lastLoginAt) {
        const baseMs = Number.isFinite(Number(client.currentSessionDurationMs))
          ? Number(client.currentSessionDurationMs)
          : Math.max(0, serverNowMs - Date.parse(client.lastLoginAt));
        return formatDuration(baseMs + elapsedSinceFetchMs);
      }
      if (client.sessionDurationMs !== null && client.sessionDurationMs !== undefined) {
        return formatDuration(client.sessionDurationMs);
      }
      return client.sessionDurationLabel || '—';
    },
    [elapsedSinceFetchMs, serverNowMs]
  );

  const getTotalDurationLabel = useCallback(
    (client) => {
      if (client.totalLoggedInMs === null || client.totalLoggedInMs === undefined) {
        return client.totalLoggedInLabel || '—';
      }
      const baseMs = Number(client.totalLoggedInMs) || 0;
      const extraMs = client.isActive ? elapsedSinceFetchMs : 0;
      if (baseMs + extraMs <= 0 && !client.isLoggedIn) return '—';
      return formatDuration(baseMs + extraMs);
    },
    [elapsedSinceFetchMs]
  );

  const callbackRequests = useMemo(() => callbackData?.requests || [], [callbackData]);
  const callbackStats = callbackData?.stats || {
    totalRequests: 0,
    pendingCount: 0,
    calledCount: 0,
    openedCount: 0,
    closedCount: 0,
  };
  const filteredCallbacks = useMemo(() => {
    if (callbackStatusFilter === 'ALL') return callbackRequests;
    return callbackRequests.filter((r) => (r.status || 'PENDING') === callbackStatusFilter);
  }, [callbackRequests, callbackStatusFilter]);

  const handleExportCallbacksCsv = () => {
    const header = [
      'Request ID',
      'Full Name',
      'Mobile to Link',
      'Mail ID to Link',
      'Free Hours to Contact',
      'Status',
      'Notes',
      'Submitted At',
    ];
    const rows = filteredCallbacks.map((r) => [
      r.id,
      r.fullName,
      r.mobile,
      r.email,
      r.freeHours,
      r.status,
      r.notes || '',
      r.createdAt || '',
    ]);
    const csv = [header, ...rows]
      .map((cols) => cols.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ghost-trader-account-callbacks-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clients.filter((c) => {
      if (expFilter !== 'ALL' && c.tradingExperience !== expFilter) return false;
      if (statusFilter === 'ACTIVE' && !(c.isActive || c.activityStatus === 'ACTIVE')) return false;
      if (statusFilter === 'OFFLINE' && (c.isActive || c.activityStatus === 'ACTIVE')) return false;
      if (!q) return true;
      return (
        String(c.name || '').toLowerCase().includes(q) ||
        String(c.mobile || '').toLowerCase().includes(q) ||
        String(c.email || '').toLowerCase().includes(q) ||
        String(c.location || '').toLowerCase().includes(q)
      );
    });
  }, [clients, search, expFilter, statusFilter]);

  const handleExportCsv = () => {
    const header = [
      'Name',
      'Mobile Number',
      'Email ID',
      'Location',
      'Trading Experience',
      'Status',
      'Email Verified',
      'Signed Up',
      'Last Login',
      'Last Active',
      'Last Logout',
      'Login Duration',
      'Total Logged In',
    ];
    const rows = filteredClients.map((c) => [
      c.name,
      c.mobile,
      c.email,
      c.location,
      c.tradingExperience,
      c.activityStatus || (c.isActive ? 'ACTIVE' : 'OFFLINE'),
      c.emailVerified ? 'Verified' : 'Pending',
      c.createdAt || '',
      c.lastLoginAt || '',
      c.lastActiveAt || '',
      c.lastLogoutAt || '',
      getLiveDurationLabel(c),
      getTotalDurationLabel(c),
    ]);
    const csv = [header, ...rows]
      .map((cols) => cols.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ghost-trader-clients-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activityModules = [
    {
      id: 'login-base',
      title: 'Users Login Base',
      badge: `${stats.activeNowCount ?? activeClients.length} Active Now · ${stats.totalClients} Verified`,
      desc: 'Live user presence KPIs, currently active spotlight, login/logout timestamps & session duration audit.',
      icon: Activity,
      tone: 'border-emerald-400/35 bg-emerald-500/12 text-emerald-300',
      badgeCls: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200',
    },
    {
      id: 'gmail-otp',
      title: 'Gmail Real OTP Delivery',
      badge: mailStatus?.configured ? 'Live Gmail Active' : 'Setup Required',
      desc: 'Connect Google App Password (smtp.gmail.com), inspect SMTP health & dispatch test OTP verification emails.',
      icon: Mail,
      tone: 'border-cyan-400/35 bg-cyan-500/12 text-cyan-300',
      badgeCls: mailStatus?.configured
        ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
        : 'border-amber-400/35 bg-amber-500/15 text-amber-200',
    },
    {
      id: 'clients-db',
      title: 'Registered Client Database',
      badge: `${clients.length} Clients · CSV Export`,
      desc: 'Full client directory with mobile numbers, emails, cities, trading experience & verification filters.',
      icon: Database,
      tone: 'border-blue-400/35 bg-blue-500/12 text-blue-300',
      badgeCls: 'border-blue-400/35 bg-blue-500/15 text-cyan-200',
    },
    {
      id: 'callbacks',
      title: 'Free Trading Account Opening Callbacks',
      badge: `${callbackStats.pendingCount} Pending · ${callbackStats.openedCount} Opened`,
      desc: 'Manage callback requests, copy referral link, configure partner account opening URL & track lead status.',
      icon: PhoneCall,
      tone: 'border-emerald-400/35 bg-teal-500/12 text-teal-300',
      badgeCls: 'border-amber-400/35 bg-amber-500/15 text-amber-200',
    },
    {
      id: 'send-notifications',
      title: 'Send Notifications to Users',
      badge: `${sentNotifications.length} Sent`,
      desc: 'Compose broadcast alerts or targeted direct messages pushed straight to users’ Notifications tab.',
      icon: BellRing,
      tone: 'border-amber-400/35 bg-amber-500/12 text-amber-300',
      badgeCls: 'border-amber-400/35 bg-amber-500/15 text-amber-200',
    },
  ];

  const kpiCards = [
    {
      label: 'Active Users Now',
      sub: `Active in last ${data?.activeWindowMinutes || 15}m`,
      value: stats.activeNowCount ?? activeClients.length,
      icon: Activity,
      tone: 'text-emerald-300 border-emerald-400/35 bg-emerald-500/15',
      onClick: () => setStatusFilter((prev) => (prev === 'ACTIVE' ? 'ALL' : 'ACTIVE')),
      highlighted: statusFilter === 'ACTIVE',
      pulse: (stats.activeNowCount ?? activeClients.length) > 0,
    },
    {
      label: 'Total Verified Clients',
      sub: 'OTP-confirmed signups',
      value: stats.totalClients,
      icon: Users,
      tone: 'text-cyan-300 border-cyan-400/25 bg-cyan-500/10',
    },
    {
      label: 'Beginner Traders',
      sub: 'Learning & guided tier',
      value: stats.beginnerCount,
      icon: Sparkles,
      tone: 'text-amber-300 border-amber-400/25 bg-amber-500/10',
    },
    {
      label: 'Experienced Traders',
      sub: 'Active F&O & equity tier',
      value: stats.experiencedCount,
      icon: Award,
      tone: 'text-emerald-300 border-emerald-400/25 bg-emerald-500/10',
    },
    {
      label: 'Cities / Locations',
      sub: 'Distinct regional hubs',
      value: stats.uniqueLocations,
      icon: MapPin,
      tone: 'text-indigo-300 border-indigo-400/25 bg-indigo-500/10',
    },
  ];

  const renderClientActivityBadge = (client) => {
    const isActiveNow = Boolean(client.isActive || client.activityStatus === 'ACTIVE');
    const isIdle = !isActiveNow && client.activityStatus === 'IDLE';
    if (isActiveNow) {
      return (
        <div className="flex flex-col gap-0.5">
          <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-bold text-emerald-200">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
            </span>
            Active Now
          </span>
          <span className="text-[10px] text-emerald-300/80">
            Seen {formatRelativeTime(client.lastActiveAt || client.lastLoginAt, effectiveNowMs)}
          </span>
        </div>
      );
    }
    if (isIdle) {
      return (
        <div className="flex flex-col gap-0.5">
          <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-200">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            Idle
          </span>
          <span className="text-[10px] text-slate-400">
            Seen {formatRelativeTime(client.lastActiveAt || client.lastLoginAt, effectiveNowMs)}
          </span>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-0.5">
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-[11px] font-semibold text-slate-300">
          <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
          Offline
        </span>
        <span className="text-[10px] text-slate-500">
          {client.lastLogoutAt
            ? `Left ${formatRelativeTime(client.lastLogoutAt, effectiveNowMs)}`
            : client.lastActiveAt
              ? `Seen ${formatRelativeTime(client.lastActiveAt, effectiveNowMs)}`
              : 'No activity'}
        </span>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Sub-Page Top Bar when viewing an individual Admin activity page */}
      {activeView !== 'HUB' && (
        <section className="glass-panel-glow flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => openView('HUB')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-3 py-1.5 text-xs font-bold text-cyan-200 transition hover:bg-cyan-500/25"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Command Center
            </button>

            <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/10 bg-black/35 p-1">
              {activityModules.map((mod) => {
                const Icon = mod.icon;
                const active = activeView === mod.id;
                return (
                  <button
                    key={mod.id}
                    type="button"
                    onClick={() => openView(mod.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition ${
                      active
                        ? 'btn-electric text-white'
                        : 'text-slate-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{mod.title}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={loadClients}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </section>
      )}

      {/* HUB VIEW: Administrator Command Center Dashboard */}
      {activeView === 'HUB' && (
        <>
          <section className="glass-panel-glow overflow-hidden rounded-3xl p-5 sm:p-6">
            <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex items-start gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-amber-500 text-white shadow-lg">
                  <ShieldCheck className="h-6 w-6" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-amber-400/40 bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-extrabold tracking-wider text-amber-200 uppercase">
                      Administrator Command Center
                    </span>
                    <span className="rounded-full border border-white/10 bg-black/30 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                      {data?.adminEmail || 'muruga.zebu@gmail.com'}
                    </span>
                  </div>
                  <h2 className="mt-1.5 text-xl font-extrabold tracking-tight text-white sm:text-2xl">
                    Command Center Dashboard
                  </h2>
                  <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-300">
                    Launch any administrative workspace below — click a card to open its dedicated management page.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 lg:justify-end">
                {onOpenApiSettings && (
                  <button
                    type="button"
                    onClick={onOpenApiSettings}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:border-cyan-400/35 hover:bg-white/10"
                  >
                    <KeyRound className="h-3.5 w-3.5 text-amber-300" />
                    MONEY API Settings
                  </button>
                )}
                <button
                  type="button"
                  onClick={loadClients}
                  disabled={loading}
                  className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  Refresh Data
                </button>
              </div>
            </div>

            {/* Master Kill Switch Control Panel (Admin Only) */}
            <div
              className={`mt-5 rounded-2xl border p-4 sm:p-5 ${
                effectiveKillSwitch?.killed
                  ? 'border-rose-400/50 bg-gradient-to-r from-rose-950/65 via-slate-950/75 to-amber-950/45'
                  : 'border-emerald-400/40 bg-gradient-to-r from-emerald-950/50 via-slate-950/75 to-cyan-950/40'
              }`}
            >
              <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-black tracking-wider uppercase ${
                        effectiveKillSwitch?.killed
                          ? 'border-rose-400/60 bg-rose-500/25 text-rose-100'
                          : 'border-emerald-400/60 bg-emerald-500/25 text-emerald-100'
                      }`}
                    >
                      <Power className="h-3 w-3" />
                      {effectiveKillSwitch?.killed ? 'Master Kill Switch: PAUSED / OFF' : 'Master Kill Switch: LIVE / RUNNING'}
                    </span>
                    <span className="rounded-full border border-white/15 bg-black/40 px-2.5 py-0.5 text-[10px] font-bold text-slate-200">
                      Mode: {effectiveKillSwitch?.mode || 'AUTO'}
                    </span>
                    {effectiveKillSwitch?.nextHoliday && (
                      <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-semibold text-amber-200">
                        Next Holiday: {effectiveKillSwitch.nextHoliday.dateKey} ({effectiveKillSwitch.nextHoliday.name})
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm font-extrabold text-white sm:text-base">
                    {effectiveKillSwitch?.reasonLabel || 'Auto Schedule Active (09:15 AM – 04:00 PM IST)'}
                  </h3>
                  <p className="text-[11px] text-slate-300">
                    Controls <strong>All Scanners (1, 2 &amp; 3), NIFTY Bias, Watchlist, Notifications &amp; Live Radar</strong>. Automatically starts at <strong>09:15 AM IST</strong> on market days, turns OFF after <strong>04:00 PM IST</strong>, and stays OFF on weekends &amp; NSE holidays.
                  </p>
                  <p className="text-[11px] text-cyan-200">
                    {effectiveKillSwitch?.nextTransitionLabel || '09:15 AM – 04:00 PM IST (Mon–Fri, excl. NSE Holidays)'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={killSwitchBusy}
                    onClick={async () => {
                      await onKillSwitchAction?.('pause');
                      const fresh = await api.getAdminKillSwitch().catch(() => null);
                      if (fresh) setAdminKillSwitch(fresh);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/60 bg-rose-500/25 px-3.5 py-2 text-xs font-extrabold text-rose-100 transition hover:bg-rose-500/35 disabled:opacity-50"
                  >
                    <PauseCircle className="h-3.5 w-3.5" />
                    Pause Website Now
                  </button>
                  <button
                    type="button"
                    disabled={killSwitchBusy}
                    onClick={async () => {
                      await onKillSwitchAction?.('restart');
                      const fresh = await api.getAdminKillSwitch().catch(() => null);
                      if (fresh) setAdminKillSwitch(fresh);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/60 bg-emerald-500/25 px-3.5 py-2 text-xs font-extrabold text-emerald-100 transition hover:bg-emerald-500/35 disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Restart Website Now
                  </button>
                  <button
                    type="button"
                    disabled={killSwitchBusy}
                    onClick={async () => {
                      await onKillSwitchAction?.('auto');
                      const fresh = await api.getAdminKillSwitch().catch(() => null);
                      if (fresh) setAdminKillSwitch(fresh);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-cyan-500/15 px-3.5 py-2 text-xs font-bold text-cyan-100 transition hover:bg-cyan-500/25 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Auto (09:15–16:00)
                  </button>
                </div>
              </div>

              <div className="mt-3.5 flex flex-wrap gap-2">
                {[
                  { key: 'scanners', label: 'Scanners 1, 2 & 3' },
                  { key: 'niftyBias', label: 'NIFTY Bias' },
                  { key: 'watchlist', label: 'Watchlist' },
                  { key: 'notifications', label: 'Notifications' },
                  { key: 'liveRadar', label: 'Live Radar' },
                ].map((sc) => {
                  const active = Boolean(effectiveKillSwitch?.scopes?.[sc.key] ?? !effectiveKillSwitch?.killed);
                  return (
                    <span
                      key={sc.key}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[10px] font-bold ${
                        active
                          ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                          : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-emerald-400' : 'bg-rose-400'}`}
                      />
                      {sc.label}: {active ? 'LIVE' : 'PAUSED'}
                    </span>
                  );
                })}
              </div>

              {Array.isArray(effectiveKillSwitch?.history) && effectiveKillSwitch.history.length > 0 && (
                <div className="mt-3 border-t border-white/10 pt-2.5 text-[10px] text-slate-300">
                  <span className="font-bold text-slate-400 uppercase">Recent Switch Log:</span>{' '}
                  {effectiveKillSwitch.history.slice(0, 3).map((h, i) => (
                    <span key={`${h.at}-${i}`} className="mr-3 inline-block">
                      <strong className="text-white">{h.action}</strong> ({h.atIst} by {h.actor})
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Command Center Activity Links Grid */}
            <div className="mt-6 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {activityModules.map((mod) => {
                const Icon = mod.icon;
                return (
                  <button
                    key={mod.id}
                    type="button"
                    onClick={() => openView(mod.id)}
                    className="group flex flex-col justify-between rounded-2xl border border-white/12 bg-black/35 p-4 text-left transition hover:-translate-y-0.5 hover:border-cyan-400/45 hover:bg-white/[0.05] hover:shadow-[0_12px_30px_-14px_rgba(34,211,238,0.35)]"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${mod.tone}`}>
                          <Icon className="h-5 w-5" />
                        </div>
                        <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold tabular-nums ${mod.badgeCls}`}>
                          {mod.badge}
                        </span>
                      </div>
                      <h3 className="mt-3 text-sm font-extrabold text-white group-hover:text-cyan-200">
                        {mod.title}
                      </h3>
                      <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{mod.desc}</p>
                    </div>

                    <div className="mt-3.5 inline-flex items-center gap-1 text-[11px] font-bold text-cyan-300 group-hover:text-cyan-200">
                      <span>Open Page</span>
                      <ArrowUpRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                    </div>
                  </button>
                );
              })}
            </div>

            {/* External Console Reports & Diagnostics Strip */}
            {onOpenTab && (
              <div className="mt-5 grid gap-3 border-t border-white/10 pt-4 sm:grid-cols-3">
                {[
                  {
                    id: 'eod',
                    title: 'EOD Report',
                    desc: 'Daily AI tips accuracy, date archive & cleanup tools',
                    icon: FileBarChart2,
                    tone: 'border-emerald-400/25 bg-emerald-500/10 text-emerald-300',
                  },
                  {
                    id: 'history',
                    title: 'Orderbook & History',
                    desc: 'Daily NIFTY Bias snapshots, CSV export & history cleanup',
                    icon: History,
                    tone: 'border-cyan-400/25 bg-cyan-500/10 text-cyan-300',
                  },
                  {
                    id: 'raw',
                    title: 'API Inspector',
                    desc: 'Inspect live MONEY broker payload & diagnostics JSON',
                    icon: FileCode2,
                    tone: 'border-amber-400/25 bg-amber-500/10 text-amber-300',
                  },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onOpenTab(item.id)}
                      className="flex items-start justify-between gap-3 rounded-2xl border border-white/10 bg-black/30 p-3.5 text-left transition hover:border-white/25 hover:bg-white/[0.04]"
                    >
                      <div className="flex items-start gap-3">
                        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${item.tone}`}>
                          <Icon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-white">{item.title}</div>
                          <p className="mt-0.5 text-[11px] leading-snug text-slate-400">{item.desc}</p>
                        </div>
                      </div>
                      <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-400" />
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Compact System Glance KPIs */}
          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {kpiCards.map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.label}
                  className="glass-panel flex flex-col justify-between rounded-2xl p-4 text-left sm:p-5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
                      {card.pulse && (
                        <span className="relative flex h-2 w-2">
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                        </span>
                      )}
                      {card.label}
                    </span>
                    <span className={`rounded-xl border p-2 ${card.tone}`}>
                      <Icon className="h-4 w-4" />
                    </span>
                  </div>
                  <div className="mt-3 flex items-baseline justify-between gap-2">
                    <div className="text-3xl font-extrabold text-white tabular-nums">
                      {card.value}
                    </div>
                    <span className="text-[11px] text-slate-400">{card.sub}</span>
                  </div>
                </div>
              );
            })}
          </section>
        </>
      )}

      {/* PAGE 1: Users Login Base */}
      {activeView === 'login-base' && (
        <div className="space-y-6">
          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {kpiCards.map((card) => {
              const Icon = card.icon;
              const Tag = card.onClick ? 'button' : 'div';
              return (
                <Tag
                  key={card.label}
                  type={card.onClick ? 'button' : undefined}
                  onClick={card.onClick}
                  className={`glass-panel flex flex-col justify-between rounded-2xl p-4 text-left sm:p-5 ${
                    card.onClick ? 'cursor-pointer transition hover:border-emerald-400/45' : ''
                  } ${card.highlighted ? 'ring-1 ring-emerald-400/60 bg-emerald-500/[0.06]' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-bold text-slate-300">
                      {card.pulse && (
                        <span className="relative flex h-2 w-2">
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                        </span>
                      )}
                      {card.label}
                    </span>
                    <span className={`rounded-xl border p-2 ${card.tone}`}>
                      <Icon className="h-4 w-4" />
                    </span>
                  </div>
                  <div className="mt-3 flex items-baseline justify-between gap-2">
                    <div className="text-3xl font-extrabold text-white tabular-nums">
                      {card.value}
                    </div>
                    <span className="text-[11px] text-slate-400">{card.sub}</span>
                  </div>
                </Tag>
              );
            })}
          </section>

          <section className="glass-panel overflow-hidden rounded-3xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
              <div>
                <h3 className="text-base font-extrabold text-white">
                  Users Login Base &amp; Live Session Activity ({filteredClients.length})
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Real-time active status, login/logout timestamps, login counts &amp; duration tracking
                </p>
              </div>
              <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-black/30 p-1 text-[11px]">
                {[
                  { id: 'ALL', label: 'All Status' },
                  { id: 'ACTIVE', label: `Active (${activeClients.length})` },
                  { id: 'OFFLINE', label: 'Offline' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStatusFilter(opt.id)}
                    className={`rounded-lg px-2.5 py-1 font-bold transition ${
                      statusFilter === opt.id
                        ? 'border border-cyan-400/40 bg-cyan-500/20 text-cyan-200'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-black/25 px-5 py-2.5 text-xs">
              <span className="inline-flex items-center gap-1.5 font-bold text-slate-300">
                <Activity className={`h-3.5 w-3.5 ${activeClients.length > 0 ? 'text-emerald-400' : 'text-slate-500'}`} />
                Currently Active:
              </span>
              {activeClients.length === 0 ? (
                <span className="text-slate-400">
                  No client users currently active in the last {data?.activeWindowMinutes || 15} minutes.
                </span>
              ) : (
                activeClients.map((c) => (
                  <span
                    key={`lb-active-${c.id}`}
                    className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span>{c.name}</span>
                    <span className="text-emerald-300/80">· {getLiveDurationLabel(c)}</span>
                  </span>
                ))
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-xs">
                <thead className="border-b border-white/10 bg-black/35 text-[11px] font-bold tracking-wider text-slate-400 uppercase">
                  <tr>
                    <th className="px-5 py-3.5">#</th>
                    <th className="px-4 py-3.5">Status</th>
                    <th className="px-4 py-3.5">User</th>
                    <th className="px-4 py-3.5">Email</th>
                    <th className="px-4 py-3.5">Last Login</th>
                    <th className="px-4 py-3.5">Session Duration</th>
                    <th className="px-4 py-3.5">Total Logged In</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filteredClients.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-10 text-center text-slate-400">
                        No users match the selected login filter.
                      </td>
                    </tr>
                  ) : (
                    filteredClients.map((client, idx) => (
                      <tr key={`lb-row-${client.id}`} className="transition hover:bg-white/[0.03]">
                        <td className="px-5 py-3.5 font-mono text-slate-400">{idx + 1}</td>
                        <td className="px-4 py-3.5">{renderClientActivityBadge(client)}</td>
                        <td className="px-4 py-3.5 font-bold text-white">{client.name}</td>
                        <td className="px-4 py-3.5 text-cyan-200">{client.email}</td>
                        <td className="px-4 py-3.5 text-[11px] text-slate-300">
                          {client.lastLoginAt ? formatDateTime(client.lastLoginAt) : '—'}
                        </td>
                        <td className="px-4 py-3.5 font-mono font-bold text-emerald-200">
                          {getLiveDurationLabel(client)}
                        </td>
                        <td className="px-4 py-3.5 font-mono text-slate-300">
                          {getTotalDurationLabel(client)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* PAGE 2: Google Mail (Gmail) Real OTP Delivery */}
      {activeView === 'gmail-otp' && (
      <section className="glass-panel rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-400/30 bg-cyan-500/15 text-cyan-300">
              <Mail className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-extrabold text-white">
                  Google Mail (Gmail) Real OTP Delivery
                </h3>
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[10px] font-extrabold uppercase ${
                    mailStatus?.configured
                      ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                      : 'border-amber-400/40 bg-amber-500/20 text-amber-200'
                  }`}
                >
                  {mailStatus?.configured
                    ? `Live Gmail Active (${mailStatus.gmailUser})`
                    : 'Setup Required For Client OTP'}
                </span>
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Connect your Google Account via a 16-digit <strong>Google App Password</strong> (smtp.gmail.com) so fresh client Signups &amp; Password Resets deliver real OTP emails directly to users&apos; inboxes.
              </p>
            </div>
          </div>

          {mailStatus?.configured && mailStatus?.source === 'admin_panel' && (
            <button
              type="button"
              onClick={handleClearGmailConfig}
              disabled={mailSaving}
              className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20"
            >
              Disconnect Saved Gmail
            </button>
          )}
        </div>

        <div className="mt-5 grid gap-5 lg:grid-cols-12 lg:items-stretch">
          <form onSubmit={handleSaveGmailConfig} className="flex flex-col justify-between space-y-3.5 rounded-2xl border border-white/10 bg-black/25 p-4 lg:col-span-7">
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Sender Google Mail Address
                  </label>
                  <input
                    type="email"
                    required
                    value={gmailUser}
                    onChange={(e) => setGmailUser(e.target.value)}
                    placeholder="your-gmail@gmail.com"
                    className="w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Sender Display Name
                  </label>
                  <input
                    type="text"
                    required
                    value={senderName}
                    onChange={(e) => setSenderName(e.target.value)}
                    placeholder="Ghost Trader"
                    className="w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  16-Character Google App Password
                </label>
                <input
                  type="password"
                  required
                  value={appPassword}
                  onChange={(e) => setAppPassword(e.target.value)}
                  placeholder="Paste 16-char Google App Password (e.g. abcd efgh ijkl mnop)"
                  className="w-full rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              {mailNotice.text && (
                <div
                  className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                    mailNotice.type === 'ok'
                      ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                      : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                  }`}
                >
                  {mailNotice.text}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-white/10 pt-3">
              <button
                type="submit"
                disabled={mailSaving}
                className="btn-electric inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-bold text-white disabled:opacity-60"
              >
                {mailSaving && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                Verify &amp; Connect Gmail
              </button>

              {mailStatus?.configured && (
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <input
                    type="email"
                    value={testEmail}
                    onChange={(e) => setTestEmail(e.target.value)}
                    placeholder="Test recipient email"
                    className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none sm:w-48"
                  />
                  <button
                    type="button"
                    onClick={handleSendTestEmail}
                    disabled={mailTesting}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-3.5 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-60"
                  >
                    {mailTesting && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                    Send Test Email
                  </button>
                </div>
              )}
            </div>
          </form>

          <div className="flex flex-col justify-between rounded-2xl border border-white/10 bg-black/35 p-4 text-xs text-slate-300 lg:col-span-5">
            <div>
              <div className="font-extrabold text-amber-200">
                How to get your Google App Password (30 sec):
              </div>
              <ol className="mt-2.5 list-inside list-decimal space-y-2 text-[11px] leading-relaxed text-slate-300">
                <li>
                  Open your Google Account Security page and ensure{' '}
                  <strong className="text-white">2-Step Verification</strong> is turned ON.
                </li>
                <li>
                  Visit{' '}
                  <a
                    href="https://myaccount.google.com/apppasswords"
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-cyan-300 underline hover:text-cyan-200"
                  >
                    myaccount.google.com/apppasswords
                  </a>
                  .
                </li>
                <li>
                  Enter App name <strong className="text-white">Ghost Trader</strong> and click{' '}
                  <strong className="text-white">Create</strong>.
                </li>
                <li>
                  Copy the 16-character App Password and paste it on the left (spaces are removed automatically).
                </li>
              </ol>
            </div>
            <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] text-slate-400">
              Source: <strong className="text-slate-200">{mailStatus?.source || 'server .env'}</strong> · SMTP host{' '}
              <span className="font-mono text-slate-300">smtp.gmail.com</span>
            </div>
          </div>
        </div>
      </section>
      )}

      {/* PAGE 3: Registered Client Database */}
      {activeView === 'clients-db' && (
      <section className="glass-panel overflow-hidden rounded-3xl">
        <div className="flex flex-col gap-3 border-b border-white/10 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h3 className="text-base font-extrabold text-white">
              Registered Client Database ({filteredClients.length})
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              Live active presence, last login timestamps, session duration &amp; verified OTP signup details
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredClients.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
            <div className="relative min-w-[220px] flex-1 sm:flex-initial">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, mobile, email, city..."
                className="w-full rounded-xl border border-white/15 bg-black/40 py-2 pr-3 pl-8 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none sm:w-64"
              />
            </div>

            <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-black/30 p-1 text-[11px]">
              {[
                { id: 'ALL', label: 'All Status' },
                { id: 'ACTIVE', label: `Active (${activeClients.length})` },
                { id: 'OFFLINE', label: 'Offline' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatusFilter(opt.id)}
                  className={`rounded-lg px-2.5 py-1 font-bold transition ${
                    statusFilter === opt.id
                      ? 'border border-cyan-400/40 bg-cyan-500/20 text-cyan-200'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-black/30 p-1 text-[11px]">
              {['ALL', 'Beginner', 'Experienced'].map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setExpFilter(opt)}
                  className={`rounded-lg px-2.5 py-1 font-bold transition ${
                    expFilter === opt
                      ? 'border border-emerald-400/40 bg-emerald-500/25 text-emerald-200'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {opt === 'ALL' ? 'All Levels' : opt}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Currently Active Users Spotlight */}
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-black/25 px-5 py-2.5 text-xs">
          <span className="inline-flex items-center gap-1.5 font-bold text-slate-300">
            <Activity className={`h-3.5 w-3.5 ${activeClients.length > 0 ? 'text-emerald-400' : 'text-slate-500'}`} />
            Currently Active:
          </span>
          {activeClients.length === 0 ? (
            <span className="text-slate-400">No client users currently active in the last {data?.activeWindowMinutes || 15} minutes.</span>
          ) : (
            activeClients.map((c) => (
              <span
                key={`active-pill-${c.id}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>{c.name}</span>
                <span className="text-emerald-300/80">· {getLiveDurationLabel(c)}</span>
                <span className="text-[10px] text-emerald-200/70">
                  ({formatRelativeTime(c.lastActiveAt || c.lastLoginAt, effectiveNowMs)})
                </span>
              </span>
            ))
          )}
        </div>

        {errorMsg && (
          <div className="m-5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1160px] text-left text-xs">
            <thead className="border-b border-white/10 bg-black/35 text-[11px] font-bold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="px-5 py-3.5">#</th>
                <th className="px-4 py-3.5">Status</th>
                <th className="px-4 py-3.5">Client Name</th>
                <th className="px-4 py-3.5">Mobile Number</th>
                <th className="px-4 py-3.5">Mail ID</th>
                <th className="px-4 py-3.5">Location</th>
                <th className="px-4 py-3.5">Trading Experience</th>
                <th className="px-4 py-3.5">Last Logged In</th>
                <th className="px-4 py-3.5">Login Duration</th>
                <th className="px-4 py-3.5">Email OTP</th>
                <th className="px-4 py-3.5">Signed Up</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {loading && filteredClients.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-5 py-10 text-center text-slate-400">
                    Loading registered clients...
                  </td>
                </tr>
              ) : filteredClients.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-5 py-10 text-center text-slate-400">
                    No client signups found yet matching your filter.
                  </td>
                </tr>
              ) : (
                filteredClients.map((client, idx) => {
                  const isExp = client.tradingExperience === 'Experienced';
                  const isActiveNow = Boolean(client.isActive || client.activityStatus === 'ACTIVE');
                  const isIdle = !isActiveNow && client.activityStatus === 'IDLE';
                  const sessionDuration = getLiveDurationLabel(client);
                  const totalDuration = getTotalDurationLabel(client);
                  const showTotal =
                    totalDuration !== '—' &&
                    totalDuration !== sessionDuration &&
                    (client.loginCount || 0) > 1;
                  return (
                    <tr key={client.id} className="transition hover:bg-white/[0.03]">
                      <td className="px-5 py-3.5 font-mono text-slate-400">{idx + 1}</td>
                      <td className="px-4 py-3.5">
                        {isActiveNow ? (
                          <div className="flex flex-col gap-0.5">
                            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-bold text-emerald-200">
                              <span className="relative flex h-2 w-2">
                                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                              </span>
                              Active Now
                            </span>
                            <span className="text-[10px] text-emerald-300/80">
                              Seen {formatRelativeTime(client.lastActiveAt || client.lastLoginAt, effectiveNowMs)}
                            </span>
                          </div>
                        ) : isIdle ? (
                          <div className="flex flex-col gap-0.5">
                            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-bold text-amber-200">
                              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                              Idle
                            </span>
                            <span className="text-[10px] text-slate-400">
                              Seen {formatRelativeTime(client.lastActiveAt || client.lastLoginAt, effectiveNowMs)}
                            </span>
                          </div>
                        ) : (
                          <div className="flex flex-col gap-0.5">
                            <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-2.5 py-0.5 text-[11px] font-semibold text-slate-300">
                              <span className="h-1.5 w-1.5 rounded-full bg-slate-500" />
                              Offline
                            </span>
                            <span className="text-[10px] text-slate-500">
                              {client.lastLogoutAt
                                ? `Left ${formatRelativeTime(client.lastLogoutAt, effectiveNowMs)}`
                                : client.lastActiveAt
                                  ? `Seen ${formatRelativeTime(client.lastActiveAt, effectiveNowMs)}`
                                  : 'No activity'}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 font-bold text-white">{client.name}</td>
                      <td className="px-4 py-3.5 font-mono text-slate-200">
                        <span className="inline-flex items-center gap-1.5">
                          <Phone className="h-3 w-3 text-emerald-400" />
                          {client.mobile}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-cyan-200">
                        <span className="inline-flex items-center gap-1.5">
                          <Mail className="h-3 w-3 text-cyan-400" />
                          {client.email}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-slate-300">
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3 w-3 text-amber-400" />
                          {client.location}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                            isExp
                              ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                              : 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                          }`}
                        >
                          {client.tradingExperience || 'Beginner'}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-[11px]">
                        {client.lastLoginAt ? (
                          <div className="flex flex-col gap-0.5">
                            <span className="inline-flex items-center gap-1 font-semibold text-slate-200">
                              <LogIn className="h-3 w-3 text-cyan-400" />
                              {formatDateTime(client.lastLoginAt)}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {client.lastLogoutAt && !client.isLoggedIn
                                ? `Signed out ${formatDateTime(client.lastLogoutAt)}`
                                : client.lastActiveAt
                                  ? `Last active ${formatRelativeTime(client.lastActiveAt, effectiveNowMs)}`
                                  : 'Signed in'}
                              {(client.loginCount || 0) > 1 ? ` · ${client.loginCount} logins` : ''}
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex flex-col gap-0.5">
                          <span
                            className={`inline-flex w-fit items-center gap-1 rounded-lg border px-2 py-0.5 font-mono text-[11px] font-bold ${
                              isActiveNow
                                ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                                : sessionDuration !== '—'
                                  ? 'border-white/15 bg-white/5 text-slate-200'
                                  : 'border-white/10 bg-black/20 text-slate-500'
                            }`}
                          >
                            <Clock className="h-3 w-3" />
                            {sessionDuration}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {isActiveNow
                              ? 'Active session'
                              : isIdle
                                ? 'Idle session'
                                : sessionDuration !== '—'
                                  ? 'Last session'
                                  : 'No session data'}
                            {showTotal ? ` · Total ${totalDuration}` : ''}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {client.emailVerified ? 'Verified' : 'Pending'}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-[11px] text-slate-400">
                        {client.createdAt ? formatDateTime(client.createdAt) : '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {/* PAGE 4: Free Trading Account Opening Callbacks */}
      {activeView === 'callbacks' && (
      <section className="glass-panel overflow-hidden rounded-3xl">
        <div className="flex flex-col gap-3 border-b border-white/10 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-400/35 bg-emerald-500/15 text-emerald-300">
              <PhoneCall className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-extrabold text-white">
                  Free Trading Account Opening Callbacks ({filteredCallbacks.length})
                </h3>
                <span className="rounded-full border border-amber-400/35 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-200">
                  {callbackStats.pendingCount} Pending
                </span>
                <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-200">
                  {callbackStats.openedCount} Opened
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Leads from Free Trading Account Opening link with Mobile to Link, Mail ID to Link &amp; Free Hours (All Pro features free for account clients)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyShareLink}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-2 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/25"
            >
              <Copy className="h-3.5 w-3.5" />
              {copiedShareLink ? 'Copied Share Link!' : 'Copy Free A/c Link'}
            </button>

            <button
              type="button"
              onClick={handleExportCallbacksCsv}
              disabled={filteredCallbacks.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export Callbacks CSV
            </button>
          </div>
        </div>

        {/* Optional Partner / Broker Account Opening URL + Filter Controls */}
        <div className="grid gap-3 border-b border-white/10 bg-black/25 px-5 py-3.5 lg:grid-cols-12 lg:items-center">
          <form onSubmit={handleSaveOpeningLink} className="flex flex-wrap items-center gap-2 lg:col-span-7">
            <div className="relative min-w-[220px] flex-1">
              <Link2 className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-cyan-400" />
              <input
                type="url"
                value={openingUrlInput}
                onChange={(e) => setOpeningUrlInput(e.target.value)}
                placeholder="Optional direct partner/broker Free Account Opening URL (https://...)"
                className="w-full rounded-xl border border-white/15 bg-black/45 py-2 pr-3 pl-8 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={openingUrlSaving}
              className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-3.5 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-60"
            >
              {openingUrlSaving && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
              Save Partner Link
            </button>
            {openingUrlNotice.text && (
              <span
                className={`text-[11px] font-semibold ${
                  openingUrlNotice.type === 'err' ? 'text-rose-300' : 'text-emerald-300'
                }`}
              >
                {openingUrlNotice.text}
              </span>
            )}
          </form>

          <div className="flex flex-wrap items-center justify-start gap-1 rounded-xl border border-white/10 bg-black/30 p-1 text-[11px] lg:col-span-5 lg:justify-end">
            {[
              { id: 'ALL', label: `All (${callbackStats.totalRequests})` },
              { id: 'PENDING', label: `Pending (${callbackStats.pendingCount})` },
              { id: 'CALLED', label: `Called (${callbackStats.calledCount})` },
              { id: 'ACCOUNT_OPENED', label: `Opened (${callbackStats.openedCount})` },
              { id: 'CLOSED', label: 'Closed' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCallbackStatusFilter(opt.id)}
                className={`rounded-lg px-2.5 py-1 font-bold transition ${
                  callbackStatusFilter === opt.id
                    ? 'border border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] text-left text-xs">
            <thead className="border-b border-white/10 bg-black/35 text-[11px] font-bold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="px-5 py-3.5">#</th>
                <th className="px-4 py-3.5">Applicant</th>
                <th className="px-4 py-3.5">Mobile to Link</th>
                <th className="px-4 py-3.5">Mail ID to Link</th>
                <th className="px-4 py-3.5">Free Hours to Contact</th>
                <th className="px-4 py-3.5">Status</th>
                <th className="px-4 py-3.5">Requested At</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {filteredCallbacks.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-slate-400">
                    No Free Trading Account callback requests matching this filter yet.
                  </td>
                </tr>
              ) : (
                filteredCallbacks.map((req, idx) => {
                  const currentStatus = req.status || 'PENDING';
                  return (
                    <tr key={req.id} className="transition hover:bg-white/[0.03]">
                      <td className="px-5 py-3.5 font-mono text-slate-400">{idx + 1}</td>
                      <td className="px-4 py-3.5">
                        <div className="font-bold text-white">{req.fullName}</div>
                        {req.notes && (
                          <div className="mt-0.5 max-w-[200px] truncate text-[10px] text-slate-400" title={req.notes}>
                            {req.notes}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 font-mono">
                        <a
                          href={`tel:${req.mobile}`}
                          className="inline-flex items-center gap-1.5 font-semibold text-emerald-300 hover:underline"
                        >
                          <Phone className="h-3 w-3" />
                          {req.mobile}
                        </a>
                      </td>
                      <td className="px-4 py-3.5">
                        <a
                          href={`mailto:${req.email}`}
                          className="inline-flex items-center gap-1.5 text-cyan-200 hover:underline"
                        >
                          <Mail className="h-3 w-3 text-cyan-400" />
                          {req.email}
                        </a>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-500/15 px-2.5 py-1 text-[11px] font-bold text-amber-200">
                          <Clock className="h-3 w-3 shrink-0" />
                          {req.freeHours}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <select
                          value={currentStatus}
                          disabled={updatingCallbackId === req.id}
                          onChange={(e) => handleUpdateCallbackStatus(req.id, e.target.value)}
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold focus:outline-none ${
                            currentStatus === 'ACCOUNT_OPENED'
                              ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
                              : currentStatus === 'CALLED'
                                ? 'border-cyan-400/45 bg-cyan-500/20 text-cyan-200'
                                : currentStatus === 'CLOSED'
                                  ? 'border-slate-500/40 bg-slate-700/40 text-slate-300'
                                  : 'border-amber-400/45 bg-amber-500/20 text-amber-200'
                          }`}
                        >
                          <option value="PENDING" className="bg-slate-900 text-amber-200">Pending</option>
                          <option value="CALLED" className="bg-slate-900 text-cyan-200">Called</option>
                          <option value="ACCOUNT_OPENED" className="bg-slate-900 text-emerald-200">Account Opened</option>
                          <option value="CLOSED" className="bg-slate-900 text-slate-300">Closed</option>
                        </select>
                      </td>
                      <td className="px-4 py-3.5 text-[11px] text-slate-400">
                        {req.createdAt ? formatDateTime(req.createdAt) : '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {/* PAGE 5: Send Notifications to Users */}
      {activeView === 'send-notifications' && (
      <section className="glass-panel-glow rounded-3xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-amber-400/35 bg-amber-500/15 text-amber-300">
              <BellRing className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-white">
                Send Notifications to Users
              </h3>
              <p className="text-xs text-slate-400">
                Broadcast market announcements or send direct alerts to any verified client&apos;s Notifications tab
              </p>
            </div>
          </div>

          <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-[11px] font-semibold text-slate-300 tabular-nums">
            {sentNotifications.length} Sent
          </span>
        </div>

        <div className="mt-5 grid gap-5 lg:grid-cols-12">
          {/* Compose Form */}
          <form onSubmit={handleSendAdminNotification} className="space-y-3 lg:col-span-6">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-bold text-slate-300">
                  Target Audience
                </label>
                <select
                  value={notifTarget}
                  onChange={(e) => setNotifTarget(e.target.value)}
                  className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                >
                  <option value="ALL" className="bg-slate-900 text-white">
                    All Registered Users (Broadcast)
                  </option>
                  {clients
                    .filter((c) => c.role !== 'admin')
                    .map((c) => (
                      <option key={c.id} value={c.id} className="bg-slate-900 text-white">
                        {c.name} ({c.email})
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-bold text-slate-300">
                  Alert Type / Color
                </label>
                <select
                  value={notifTone}
                  onChange={(e) => setNotifTone(e.target.value)}
                  className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                >
                  <option value="amber" className="bg-slate-900 text-amber-200">
                    Announcement (Amber)
                  </option>
                  <option value="emerald" className="bg-slate-900 text-emerald-200">
                    Bullish / Opportunity (Green)
                  </option>
                  <option value="rose" className="bg-slate-900 text-rose-200">
                    Warning / Risk Alert (Red)
                  </option>
                  <option value="info" className="bg-slate-900 text-cyan-200">
                    Info / Platform Update (Blue)
                  </option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-300">
                Notification Title
              </label>
              <input
                type="text"
                required
                maxLength={120}
                value={notifTitle}
                onChange={(e) => setNotifTitle(e.target.value)}
                placeholder="e.g. NIFTY 25,800 Breakout Alert or Market Update"
                className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-bold text-slate-300">
                Message
              </label>
              <textarea
                required
                rows={3}
                maxLength={800}
                value={notifMessage}
                onChange={(e) => setNotifMessage(e.target.value)}
                placeholder="Write clear trade instructions, announcement details, or important updates..."
                className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-bold text-slate-300">
                  Stock / Index Tag (Optional)
                </label>
                <input
                  type="text"
                  value={notifSymbol}
                  onChange={(e) => setNotifSymbol(e.target.value.toUpperCase())}
                  placeholder="e.g. NIFTY, RELIANCE"
                  className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 font-mono text-xs text-white placeholder:font-sans placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-bold text-slate-300">
                  Link Button Tab (Optional)
                </label>
                <select
                  value={notifTab}
                  onChange={(e) => setNotifTab(e.target.value)}
                  className="w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-xs text-white focus:border-cyan-400 focus:outline-none"
                >
                  <option value="" className="bg-slate-900 text-slate-300">
                    None
                  </option>
                  <option value="gann" className="bg-slate-900 text-white">
                    Gann Sq 9
                  </option>
                  <option value="oi" className="bg-slate-900 text-white">
                    OI Levels
                  </option>
                  <option value="bias" className="bg-slate-900 text-white">
                    NIFTY Bias
                  </option>
                  <option value="builder" className="bg-slate-900 text-white">
                    Strategy Builder
                  </option>
                  <option value="market" className="bg-slate-900 text-white">
                    Watchlist
                  </option>
                  <option value="scanner" className="bg-slate-900 text-white">
                    Scanner
                  </option>
                </select>
              </div>
            </div>

            {notifNotice.text && (
              <div
                className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                  notifNotice.type === 'ok'
                    ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                    : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{notifNotice.text}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={notifSending}
              className="btn-electric inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {notifSending ? 'Sending...' : 'Send Notification'}
            </button>
          </form>

          {/* Sent Notifications History */}
          <div className="rounded-2xl border border-white/10 bg-black/30 p-4 lg:col-span-6">
            <div className="mb-3 flex items-center justify-between text-xs font-bold text-slate-200">
              <span>Sent Notifications History</span>
              <span className="text-[11px] font-normal text-slate-400">
                Visible immediately in users&apos; Notifications tab
              </span>
            </div>

            {sentNotifications.length === 0 ? (
              <div className="flex min-h-[220px] items-center justify-center rounded-xl border border-dashed border-white/10 p-6 text-center text-xs text-slate-400">
                No admin notifications sent yet. Compose a broadcast or user alert on the left.
              </div>
            ) : (
              <div className="max-h-[340px] space-y-2.5 overflow-y-auto pr-1">
                {sentNotifications.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-2.5 rounded-xl border border-white/10 bg-slate-950/70 p-3 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-bold uppercase text-amber-200">
                          {item.targetType === 'USER'
                            ? `To: ${item.targetName || item.targetEmail}`
                            : 'All Users'}
                        </span>
                        {item.symbol && (
                          <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold text-cyan-200">
                            {item.symbol}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-500">
                          {item.createdAt ? formatDateTime(item.createdAt) : ''}
                        </span>
                      </div>
                      <div className="mt-1 font-bold text-white">{item.title}</div>
                      <p className="mt-0.5 text-[11px] leading-snug text-slate-300">
                        {item.message}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteAdminNotification(item.id)}
                      title="Delete notification"
                      className="shrink-0 rounded-lg p-1.5 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
      )}
    </div>
  );
}

