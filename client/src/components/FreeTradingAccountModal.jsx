import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Crown,
  ExternalLink,
  Mail,
  Phone,
  PhoneCall,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { api } from '../services/api.js';

const FREE_HOURS_PRESETS = [
  'Morning (9:00 AM - 12:00 PM)',
  'Afternoon (12:00 PM - 3:30 PM)',
  'Evening (3:30 PM - 7:00 PM)',
  'Late Evening (7:00 PM - 9:30 PM)',
  'Anytime (9:00 AM - 9:00 PM)',
];

const PRO_BENEFITS = [
  'NIFTY Live Bias Meter',
  'Gann Sq 9 NIFTY 500 Scanner',
  'OI Walls & Max Pain',
  'F&O / MCX Strategy Builder',
  'NIFTY 50 + MCX Supertrend Scanner & OK JAANU AI',
  'Live Pop-Up Momentum Radar',
];

export default function FreeTradingAccountModal({ clientUser = null, onClose }) {
  const [openingLinkUrl, setOpeningLinkUrl] = useState('');
  const [fullName, setFullName] = useState(clientUser?.name || '');
  const [mobile, setMobile] = useState(
    clientUser?.mobile && clientUser.mobile !== '—' ? clientUser.mobile : ''
  );
  const [email, setEmail] = useState(clientUser?.email || '');
  const [freeHours, setFreeHours] = useState(FREE_HOURS_PRESETS[2]);
  const [notes, setNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [receipt, setReceipt] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getAccountOpeningConfig()
      .then((res) => {
        if (!cancelled && res?.openingLinkUrl) {
          setOpeningLinkUrl(res.openingLinkUrl);
        }
      })
      .catch(() => {
        // Optional direct partner link
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');

    if (fullName.trim().length < 2) {
      setErrorMsg('Please enter your Full Name (at least 2 characters).');
      return;
    }
    if (mobile.replace(/[^\d]/g, '').length < 10) {
      setErrorMsg('Please enter a valid 10-digit Mobile Number to link.');
      return;
    }
    if (!email.includes('@')) {
      setErrorMsg('Please enter a valid Mail ID to link.');
      return;
    }
    if (freeHours.trim().length < 2) {
      setErrorMsg('Please select or enter your free hours to contact.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.submitAccountCallback({
        fullName: fullName.trim(),
        mobile: mobile.trim(),
        email: email.trim(),
        freeHours: freeHours.trim(),
        notes: notes.trim(),
      });
      setReceipt(res);
      if (res?.openingLinkUrl) {
        setOpeningLinkUrl(res.openingLinkUrl);
      }
    } catch (err) {
      setErrorMsg(err.message || 'Unable to submit callback request right now.');
    } finally {
      setSubmitting(false);
    }
  };

  const resetForm = () => {
    setReceipt(null);
    setErrorMsg('');
    setNotes('');
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-[#020510]/85 p-3 backdrop-blur-md sm:items-center sm:p-5"
    >
      <div className="glass-panel-glow relative my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-xl overflow-y-auto rounded-3xl border border-emerald-400/30 bg-[#060b1f]/95 shadow-[0_24px_80px_rgba(2,6,23,0.9)] sm:max-h-[92dvh]">
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-emerald-400/20 bg-[#060b1f]/95 px-4 py-3.5 backdrop-blur-md sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-amber-500 text-white shadow-[0_0_20px_rgba(16,185,129,0.4)]">
              <PhoneCall className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-sm font-extrabold text-white sm:text-base">
                  Free Trading Account Opening
                </h2>
                <span className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                  Request Callback
                </span>
              </div>
              <p className="truncate text-[11px] text-slate-400">
                Share your Mobile, Mail ID &amp; Free Hours — All Pro features FREE for account clients
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Free Trading Account modal"
            className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-4 sm:p-6">
          {/* Pro Features Free Benefit Banner */}
          <div className="rounded-2xl border border-amber-400/35 bg-gradient-to-br from-amber-500/15 via-emerald-500/10 to-cyan-500/10 p-4">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-500/20 text-amber-300">
                <Crown className="h-4 w-4" />
              </div>
              <div>
                <div className="text-xs font-extrabold text-amber-200 sm:text-sm">
                  All Pro Features FREE of Cost for Account Opening Clients
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-200">
                  Clients who open a Free Trading Account with us get complimentary access to{' '}
                  <strong className="text-emerald-300">all Ghost Trader Pro features at zero cost</strong>:
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {PRO_BENEFITS.map((item) => (
                    <span
                      key={item}
                      className="rounded-full border border-emerald-400/30 bg-black/35 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-200"
                    >
                      {item}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Optional Direct Partner Account Opening Link if configured by Admin */}
          {openingLinkUrl && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-cyan-400/35 bg-cyan-500/10 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-xs font-extrabold text-cyan-200">
                  Direct Free Trading Account Opening Link
                </div>
                <p className="mt-0.5 text-[11px] text-slate-300">
                  Open directly online or request a callback below for guided setup &amp; Pro activation.
                </p>
              </div>
              <a
                href={openingLinkUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-cyan-500/20 px-3.5 py-2 text-xs font-extrabold text-white transition hover:bg-cyan-500/30"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Open Account Link
              </a>
            </div>
          )}

          {receipt ? (
            <div className="space-y-4 rounded-2xl border border-emerald-400/35 bg-emerald-500/10 p-5">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-emerald-400" />
                <div>
                  <h3 className="text-base font-extrabold text-white">
                    Callback Request Confirmed!
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-emerald-100">
                    {receipt.message}
                  </p>
                </div>
              </div>

              <div className="grid gap-2.5 rounded-xl border border-white/10 bg-black/40 p-3.5 text-xs sm:grid-cols-2">
                <div>
                  <span className="text-[10px] text-slate-400 uppercase">Request ID</span>
                  <div className="font-mono font-bold text-amber-200">{receipt.id}</div>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase">Applicant</span>
                  <div className="font-bold text-white">{receipt.request?.fullName}</div>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase">Mobile to Link</span>
                  <div className="font-mono font-semibold text-emerald-200">
                    {receipt.request?.mobile}
                  </div>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase">Mail ID to Link</span>
                  <div className="truncate font-semibold text-cyan-200">
                    {receipt.request?.email}
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <span className="text-[10px] text-slate-400 uppercase">Free Hours to Contact</span>
                  <div className="font-bold text-amber-200">{receipt.request?.freeHours}</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                {openingLinkUrl && (
                  <a
                    href={openingLinkUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/40 bg-cyan-500/20 px-4 py-2 text-xs font-bold text-cyan-100 hover:bg-cyan-500/30"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Visit Account Portal
                  </a>
                )}
                <button
                  type="button"
                  onClick={resetForm}
                  className="rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10"
                >
                  Submit Another Request
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="btn-electric rounded-xl px-5 py-2 text-xs font-bold text-white"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {errorMsg && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  {errorMsg}
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  Full Name
                </label>
                <div className="relative">
                  <User className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-500" />
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Anand Kumar"
                    className="w-full rounded-xl border border-white/15 bg-black/45 py-2.5 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                    Mobile Number to Link
                  </label>
                  <div className="relative">
                    <Phone className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-cyan-400/80" />
                    <input
                      type="tel"
                      required
                      value={mobile}
                      onChange={(e) => setMobile(e.target.value)}
                      placeholder="e.g. 9876543210"
                      className="w-full rounded-xl border border-white/15 bg-black/45 py-2.5 pr-3 pl-9 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                    />
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400">
                    Mobile number to link with your trading account &amp; callback
                  </p>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                    Mail ID to Link
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-cyan-400/80" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full rounded-xl border border-white/15 bg-black/45 py-2.5 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                    />
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400">
                    Email to receive activation details &amp; Pro feature access
                  </p>
                </div>
              </div>

              {/* Free Hours to Contact */}
              <div className="rounded-2xl border border-white/10 bg-black/30 p-3.5">
                <label className="mb-2 flex items-center gap-1.5 text-xs font-bold text-slate-200">
                  <Clock className="h-3.5 w-3.5 text-amber-300" />
                  Free Hours to Contact
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {FREE_HOURS_PRESETS.map((slot) => {
                    const selected = freeHours === slot;
                    return (
                      <button
                        key={slot}
                        type="button"
                        onClick={() => setFreeHours(slot)}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                          selected
                            ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                            : 'border-white/10 bg-white/[0.04] text-slate-300 hover:border-white/25 hover:text-white'
                        }`}
                      >
                        {slot}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  required
                  value={freeHours}
                  onChange={(e) => setFreeHours(e.target.value)}
                  placeholder="Or type exact custom free hours (e.g. 6:30 PM - 8:30 PM)"
                  className="mt-2.5 w-full rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-slate-400">
                  Additional Note (Optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g. Interested in Equity + F&O / Commodity trading"
                  className="w-full rounded-xl border border-white/15 bg-black/45 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              <div className="flex items-start gap-2 rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] px-3 py-2 text-[11px] text-slate-300">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                <span>
                  No PAN or Aadhaar details needed here — our onboarding desk assists you privately during your chosen free hours, and once opened, you enjoy all Pro features at <strong>free of cost</strong>.
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-slate-300 hover:bg-white/10"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-electric inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-extrabold text-white disabled:opacity-60"
                >
                  {submitting ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {submitting ? 'Submitting Request...' : 'Request Free Account Callback'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
