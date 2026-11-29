import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Award,
  CheckCircle2,
  Download,
  FileBarChart2,
  FileCode2,
  History,
  KeyRound,
  Mail,
  MapPin,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatDateTime } from '../utils/formatters.js';

export default function AdminPanelPage({ onOpenTab, onOpenApiSettings }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [search, setSearch] = useState('');
  const [expFilter, setExpFilter] = useState('ALL');

  // Google Mail (Gmail) Live OTP configuration state
  const [mailStatus, setMailStatus] = useState(null);
  const [gmailUser, setGmailUser] = useState('muruga.zebu@gmail.com');
  const [appPassword, setAppPassword] = useState('');
  const [senderName, setSenderName] = useState('Ghost Trader');
  const [testEmail, setTestEmail] = useState('muruga.zebu@gmail.com');
  const [mailSaving, setMailSaving] = useState(false);
  const [mailTesting, setMailTesting] = useState(false);
  const [mailNotice, setMailNotice] = useState({ type: '', text: '' });

  const loadClients = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const [clientsRes, mailRes] = await Promise.all([
        api.getAdminClients(),
        api.getAdminMailConfig().catch(() => null),
      ]);
      setData(clientsRes);
      if (mailRes) {
        setMailStatus(mailRes);
        if (mailRes.gmailUser) {
          setGmailUser(mailRes.gmailUser);
          setTestEmail(mailRes.gmailUser);
        }
        if (mailRes.senderName) setSenderName(mailRes.senderName);
      }
    } catch (err) {
      setErrorMsg(err.message || 'Unable to load registered clients.');
    } finally {
      setLoading(false);
    }
  }, []);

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

  useEffect(() => {
    loadClients();
  }, [loadClients]);

  const clients = useMemo(() => data?.clients || [], [data]);
  const stats = data?.stats || {
    totalClients: 0,
    beginnerCount: 0,
    experiencedCount: 0,
    uniqueLocations: 0,
  };

  const filteredClients = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clients.filter((c) => {
      if (expFilter !== 'ALL' && c.tradingExperience !== expFilter) return false;
      if (!q) return true;
      return (
        String(c.name || '').toLowerCase().includes(q) ||
        String(c.mobile || '').toLowerCase().includes(q) ||
        String(c.email || '').toLowerCase().includes(q) ||
        String(c.location || '').toLowerCase().includes(q)
      );
    });
  }, [clients, search, expFilter]);

  const handleExportCsv = () => {
    const header = ['Name', 'Mobile Number', 'Email ID', 'Location', 'Trading Experience', 'Email Verified', 'Registered At', 'Last Login'];
    const rows = filteredClients.map((c) => [
      c.name,
      c.mobile,
      c.email,
      c.location,
      c.tradingExperience,
      c.emailVerified ? 'Verified' : 'Pending',
      c.createdAt || '',
      c.lastLoginAt || '',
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

  return (
    <div className="space-y-6">
      {/* Admin Command Header & Quick Module Strip */}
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
                Admin Panel · Client Database &amp; Platform Controls
              </h2>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-300">
                Manage verified client signups (Name, Mobile, Email ID, Location &amp; Trading Experience), configure live Gmail OTP delivery, and access broker &amp; reporting modules.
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
              onClick={handleExportCsv}
              disabled={filteredClients.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/15 px-3.5 py-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>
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

        {/* Aligned Admin Quick Navigation Cards */}
        {onOpenTab && (
          <div className="mt-5 grid gap-3 border-t border-white/10 pt-4 sm:grid-cols-3">
            {[
              {
                id: 'eod',
                title: 'EOD Report',
                desc: 'Daily AI tips accuracy & end-of-day performance ledger',
                icon: FileBarChart2,
                tone: 'border-emerald-400/25 bg-emerald-500/10 text-emerald-300',
              },
              {
                id: 'history',
                title: 'Orderbook & History',
                desc: 'Track historical broker orders, trades & execution logs',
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
                  className="flex items-start gap-3 rounded-2xl border border-white/10 bg-black/30 p-3.5 text-left transition hover:border-white/25 hover:bg-white/[0.04]"
                >
                  <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${item.tone}`}>
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-extrabold text-white">{item.title}</div>
                    <p className="mt-0.5 text-[11px] leading-snug text-slate-400">{item.desc}</p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Summary KPI Stats */}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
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
        ].map((card) => {
          const Icon = card.icon;
          return (
            <div key={card.label} className="glass-panel flex flex-col justify-between rounded-2xl p-4 sm:p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-300">{card.label}</span>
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

      {/* Google Mail (Gmail) Live OTP Configuration Section */}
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

      {/* Client Records Section */}
      <section className="glass-panel overflow-hidden rounded-3xl">
        <div className="flex flex-col gap-3 border-b border-white/10 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h3 className="text-base font-extrabold text-white">
              Registered Client Database ({filteredClients.length})
            </h3>
            <p className="mt-0.5 text-xs text-slate-400">
              Captured from fresh user Sign Up with Email OTP confirmation
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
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

        {errorMsg && (
          <div className="m-5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[840px] text-left text-xs">
            <thead className="border-b border-white/10 bg-black/35 text-[11px] font-bold tracking-wider text-slate-400 uppercase">
              <tr>
                <th className="px-5 py-3.5">#</th>
                <th className="px-4 py-3.5">Client Name</th>
                <th className="px-4 py-3.5">Mobile Number</th>
                <th className="px-4 py-3.5">Mail ID</th>
                <th className="px-4 py-3.5">Location</th>
                <th className="px-4 py-3.5">Trading Experience</th>
                <th className="px-4 py-3.5">Email OTP</th>
                <th className="px-4 py-3.5">Signed Up</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {loading && filteredClients.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-slate-400">
                    Loading registered clients...
                  </td>
                </tr>
              ) : filteredClients.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-slate-400">
                    No client signups found yet matching your filter.
                  </td>
                </tr>
              ) : (
                filteredClients.map((client, idx) => {
                  const isExp = client.tradingExperience === 'Experienced';
                  return (
                    <tr key={client.id} className="transition hover:bg-white/[0.03]">
                      <td className="px-5 py-3.5 font-mono text-slate-400">{idx + 1}</td>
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
    </div>
  );
}

