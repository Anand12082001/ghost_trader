import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  KeyRound,
  Lock,
  ShieldAlert,
  Sparkles,
  Unplug,
  X,
} from 'lucide-react';
import { api } from '../services/api.js';
import { formatDateTime } from '../utils/formatters.js';

const AUTH_TABS = [
  { id: 'approval', label: 'API Key + Secret' },
  { id: 'totp', label: 'TOTP Token + Secret / OTP' },
  { id: 'access_token', label: 'Daily Access Token' },
];

export default function AuthPanel({
  authStatus,
  onConnected,
  onDisconnected,
  onToggleSamplePreview,
  onClose,
  isSamplePreview,
}) {
  const [mode, setMode] = useState(authStatus?.mode || 'approval');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [showJwtDetails, setShowJwtDetails] = useState(false);

  useEffect(() => {
    if (authStatus?.mode) {
      setMode(authStatus.mode);
    }
  }, [authStatus?.mode]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const payload = { mode };
      if (apiKey.trim()) payload.apiKey = apiKey.trim();

      if (mode === 'totp') {
        if (apiSecret.trim()) payload.apiSecret = apiSecret.trim();
        if (totpCode.trim()) payload.totpCode = totpCode.trim();
      } else if (mode === 'approval') {
        if (apiSecret.trim()) payload.apiSecret = apiSecret.trim();
      } else if (mode === 'access_token') {
        payload.accessToken = accessToken.trim();
      }

      const res = await api.connectGroww(payload);
      setSuccessMsg(res.message || 'Connected to MONEY API.');
      setTotpCode('');
      await onConnected?.(res.authStatus);
    } catch (err) {
      setErrorMsg(err.message || 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDisconnect = async () => {
    setSubmitting(true);
    setErrorMsg('');
    setSuccessMsg('');
    try {
      const res = await api.disconnectGroww();
      setSuccessMsg('Session disconnected.');
      await onDisconnected?.(res.authStatus);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const jwt = authStatus?.jwtInspection;
  const diagnostics = authStatus?.diagnostics || [];

  return (
    <section className="glass-panel-glow rounded-3xl backdrop-blur-xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-400/15 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-cyan-400 text-white shadow-[0_0_20px_rgba(37,99,235,0.5)]">
            <KeyRound className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              {authStatus?.connected ? 'MONEY API Connection Settings' : 'Connect Your MONEY Account'}
            </h2>
            <p className="text-xs text-slate-400">
              {authStatus?.connected
                ? `Active session (${authStatus.mode?.toUpperCase()}) · Key: ${authStatus.apiKeyMasked || 'Configured'}`
                : 'Choose how you generated your credentials in MONEY Cloud (Profile → Trading APIs)'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleSamplePreview}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition border ${
              isSamplePreview
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {isSamplePreview ? 'Exit Sample Preview' : 'Preview Sample Portfolio'}
          </button>

          {authStatus?.connected && (
            <button
              type="button"
              onClick={handleDisconnect}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
            >
              <Unplug className="h-3.5 w-3.5" />
              Disconnect
            </button>
          )}

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              aria-label="Close settings"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-6 p-5 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-5">
          {diagnostics.map((d) => {
            const style =
              d.severity === 'error'
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                : d.severity === 'warning'
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                  : d.severity === 'success'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-sky-500/30 bg-sky-500/10 text-sky-200';
            const Icon =
              d.severity === 'error'
                ? ShieldAlert
                : d.severity === 'warning'
                  ? AlertTriangle
                  : d.severity === 'success'
                    ? CheckCircle2
                    : Info;
            return (
              <div key={d.code} className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs leading-relaxed ${style}`}>
                <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                <div>{d.message}</div>
              </div>
            );
          })}

          {jwt?.isJwt && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/70">
              <button
                type="button"
                onClick={() => setShowJwtDetails((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-slate-300 hover:bg-slate-900/60"
              >
                <span>Technical Token Metadata</span>
                {showJwtDetails ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>

              {showJwtDetails && (
                <div className="border-t border-slate-800 px-4 py-3 text-xs">
                  <dl className="grid grid-cols-1 gap-y-2 sm:grid-cols-2 sm:gap-x-4">
                    <div>
                      <dt className="text-slate-500">Algorithm / Key ID</dt>
                      <dd className="font-mono text-slate-200">
                        {jwt.header?.alg} / {jwt.header?.kid}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Role / Vendor</dt>
                      <dd className="font-mono text-emerald-300">
                        {jwt.role || '—'} ({jwt.vendorName || '—'})
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Issued At</dt>
                      <dd className="text-slate-200">{formatDateTime(jwt.iatIso)}</dd>
                    </div>
                    <div>
                      <dt className="text-slate-500">Expires At</dt>
                      <dd className={jwt.isExpired ? 'text-rose-400' : 'text-slate-200'}>
                        {formatDateTime(jwt.expIso)}
                      </dd>
                    </div>
                  </dl>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="lg:col-span-7">
          <div className="mb-4 flex flex-wrap gap-1.5 rounded-xl border border-blue-400/15 bg-[#050a1c] p-1">
            {AUTH_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setMode(tab.id);
                  setErrorMsg('');
                }}
                className={`flex-1 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  mode === tab.id
                    ? 'btn-electric text-white'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/5'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode !== 'access_token' && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  {mode === 'totp' ? 'TOTP Token (JWT)' : 'MONEY API Key (JWT)'}
                </label>
                <textarea
                  rows={2}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={
                    authStatus?.hasApiKey
                      ? `Leave blank to keep loaded key (${authStatus.apiKeyMasked}), or paste a new JWT`
                      : 'Paste eyJ... MONEY API Key'
                  }
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            {mode === 'totp' && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Base32 TOTP Secret
                  </label>
                  <input
                    type="password"
                    value={apiSecret}
                    onChange={(e) => setApiSecret(e.target.value)}
                    placeholder="e.g. UG3XTATB22XLH5SG..."
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-slate-300">
                    Or 6-Digit Authenticator OTP
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="e.g. 482910"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs tracking-widest text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {mode === 'approval' && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  MONEY API Secret
                </label>
                <input
                  type="password"
                  value={apiSecret}
                  onChange={(e) => setApiSecret(e.target.value)}
                  placeholder="Paste your MONEY API Secret"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            {mode === 'access_token' && (
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Daily MONEY Access Token
                </label>
                <textarea
                  rows={3}
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="Paste daily Bearer Access Token from MONEY Cloud"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}
            {successMsg && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                {successMsg}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                <Lock className="h-3.5 w-3.5" />
                Credentials stay on your local server only.
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="btn-electric inline-flex items-center justify-center rounded-xl px-5 py-2.5 text-xs font-bold text-white transition disabled:opacity-50"
              >
                {submitting ? 'Connecting...' : 'Connect & Sync Account'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}
