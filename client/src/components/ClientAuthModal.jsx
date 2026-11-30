import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  MapPin,
  Phone,
  RefreshCw,
  ShieldCheck,
  User,
  UserPlus,
  X,
} from 'lucide-react';
import { api, setClientToken } from '../services/api.js';

export default function ClientAuthModal({
  initialMode = 'login',
  reason = '',
  onClose,
  onAuthenticated,
}) {
  const [mode, setMode] = useState(initialMode || 'login');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [cooldownSec, setCooldownSec] = useState(0);

  // Login fields
  const [loginId, setLoginId] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Sign Up fields
  const [signupStep, setSignupStep] = useState('details'); // 'details' | 'otp'
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [location, setLocation] = useState('');
  const [email, setEmail] = useState('');
  const [tradingExperience, setTradingExperience] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [signupOtp, setSignupOtp] = useState('');

  // Forgot Password fields
  const [forgotStep, setForgotStep] = useState('email'); // 'email' | 'reset'
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');

  useEffect(() => {
    setMode(initialMode || 'login');
    setErrorMsg('');
    setInfoMsg('');
  }, [initialMode]);

  useEffect(() => {
    if (cooldownSec <= 0) return undefined;
    const t = window.setTimeout(() => setCooldownSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [cooldownSec]);

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setErrorMsg('');
    setInfoMsg('');
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      const res = await api.loginClient({
        identifier: loginId,
        password: loginPassword,
      });
      if (res?.token) setClientToken(res.token);
      await onAuthenticated?.(res.user);
    } catch (err) {
      setErrorMsg(err.message || 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendSignupOtp = async (e) => {
    e?.preventDefault?.();
    setErrorMsg('');
    setInfoMsg('');

    if (!tradingExperience) {
      setErrorMsg('Please select your Trading Experience (Beginner or Experienced).');
      return;
    }

    const trimmedEmail = String(email || '').trim().toLowerCase();
    if (/@[a-z0-9.-]+\.(cor|con|cmo|vom|gamil)$/i.test(trimmedEmail) || /@(gamil|gmial|gmal)\./i.test(trimmedEmail)) {
      setErrorMsg('Please check your Email ID for a spelling typo (for example @gmail.com).');
      return;
    }

    if (password !== confirmPassword) {
      setErrorMsg('Password and Confirm Password do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.sendSignupOtp({
        name,
        mobile,
        location,
        email,
        tradingExperience,
        password,
      });
      setSignupStep('otp');
      setCooldownSec(18);
      setInfoMsg(
        res.message ||
          `Verification Email OTP sent via Google Mail to ${email}. Check your Inbox or Spam folder.`
      );
    } catch (err) {
      setErrorMsg(err.message || 'Failed to send verification OTP.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifySignupOtp = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      const res = await api.verifySignupOtp({
        email,
        otp: signupOtp,
      });
      if (res?.token) setClientToken(res.token);
      await onAuthenticated?.(res.user);
    } catch (err) {
      setErrorMsg(err.message || 'Invalid OTP.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendForgotOtp = async (e) => {
    e?.preventDefault?.();
    setSubmitting(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      const res = await api.sendForgotOtp({ email: forgotEmail });
      setForgotStep('reset');
      setCooldownSec(18);
      setInfoMsg(
        res.message ||
          `Password reset Email OTP sent via Google Mail to ${forgotEmail}. Check your Inbox or Spam folder.`
      );
    } catch (err) {
      setErrorMsg(err.message || 'Failed to send reset OTP.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetPassword = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    if (newPassword !== confirmNewPassword) {
      setErrorMsg('New Password and Confirm Password do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.resetForgotPassword({
        email: forgotEmail,
        otp: forgotOtp,
        newPassword,
      });
      if (res?.token) setClientToken(res.token);
      await onAuthenticated?.(res.user);
    } catch (err) {
      setErrorMsg(err.message || 'Unable to reset password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
      className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto bg-[#020510]/85 p-3 backdrop-blur-md sm:items-center sm:p-5"
    >
      <div className="glass-panel-glow relative my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-lg overflow-y-auto rounded-3xl border border-blue-400/25 bg-[#060b1f]/95 shadow-[0_24px_80px_rgba(2,6,23,0.9)] sm:max-h-[90dvh]">
        {/* Top Modal Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-blue-400/15 bg-[#060b1f]/95 px-4 py-3 backdrop-blur-md sm:px-6 sm:py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-cyan-400 text-white shadow-[0_0_20px_rgba(37,99,235,0.45)] sm:h-10 sm:w-10">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-extrabold text-white sm:text-base">
                {mode === 'signup'
                  ? signupStep === 'otp'
                    ? 'Client Sign Up · Email OTP Verification'
                    : 'Client Sign Up · OTP Verification'
                  : mode === 'forgot'
                    ? forgotStep === 'reset'
                      ? 'Forgot Password · Reset via Email OTP'
                      : 'Forgot Password · Reset via OTP'
                    : 'Client Login · Ghost Trader'}
              </h2>
              <p className="truncate text-[11px] text-slate-400">
                Sign in with your verified client account to unlock all trading tools
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close authentication modal"
            className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        <div className="grid grid-cols-3 gap-1.5 border-b border-white/10 bg-black/25 px-3 py-2 text-[11px] sm:px-6 sm:py-2.5 sm:text-xs">
          {[
            { id: 'login', label: 'Login', icon: Lock },
            { id: 'signup', label: 'Sign Up', icon: UserPlus },
            { id: 'forgot', label: 'Forgot', fullLabel: 'Forgot Password', icon: KeyRound },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => switchMode(tab.id)}
                className={`inline-flex items-center justify-center gap-1 rounded-xl px-2 py-2 font-bold transition sm:gap-1.5 sm:px-2.5 ${
                  active
                    ? 'border border-blue-400/40 bg-blue-500/20 text-cyan-200 shadow-[0_0_16px_rgba(37,99,235,0.2)]'
                    : 'text-slate-400 hover:bg-white/5 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                {tab.fullLabel ? (
                  <>
                    <span className="sm:hidden">{tab.label}</span>
                    <span className="hidden sm:inline">{tab.fullLabel}</span>
                  </>
                ) : (
                  tab.label
                )}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="space-y-3 p-4 sm:space-y-4 sm:p-5">
          {reason && (
            <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              {reason}
            </div>
          )}

          {infoMsg && (
            <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>{infoMsg}</span>
              </div>
              <p className="mt-1.5 text-[11px] text-emerald-200/80">
                Check your Inbox (and Spam/Promotions folder if not in Primary) for the 6-digit verification code sent from Ghost Trader.
              </p>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          {/* LOGIN FORM */}
          {mode === 'login' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  Email ID or Mobile Number
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-500" />
                  <input
                    type="text"
                    required
                    value={loginId}
                    onChange={(e) => setLoginId(e.target.value)}
                    placeholder="you@example.com or 9876543210"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pr-3.5 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <label className="font-semibold text-slate-300">Password</label>
                  <button
                    type="button"
                    onClick={() => {
                      if (loginId.includes('@')) setForgotEmail(loginId.trim());
                      switchMode('forgot');
                    }}
                    className="font-semibold text-cyan-300 hover:text-cyan-200 hover:underline"
                  >
                    Forgot Password?
                  </button>
                </div>
                <div className="relative">
                  <Lock className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-500" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pr-10 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute top-2.5 right-3 text-slate-400 hover:text-white"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="btn-electric inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-xs font-extrabold text-white transition disabled:opacity-60"
              >
                {submitting && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                Login to Ghost Trader
              </button>

              <p className="text-center text-xs text-slate-400">
                New client?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('signup')}
                  className="font-bold text-cyan-300 hover:underline"
                >
                  Create Account with OTP Verification
                </button>
              </p>
            </form>
          )}

          {/* SIGN UP FORM + OTP */}
          {mode === 'signup' && signupStep === 'details' && (
            <form onSubmit={handleSendSignupOtp} className="space-y-2.5 sm:space-y-3">
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Full Name
                  </label>
                  <div className="relative">
                    <User className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Anand Sharma"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Mobile Number
                  </label>
                  <div className="relative">
                    <Phone className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
                    <input
                      type="tel"
                      required
                      value={mobile}
                      onChange={(e) => setMobile(e.target.value)}
                      placeholder="10-digit mobile number"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Location / City
                  </label>
                  <div className="relative">
                    <MapPin className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
                    <input
                      type="text"
                      required
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      placeholder="e.g. Chennai, Mumbai"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Email ID
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute top-2.5 left-3 h-3.5 w-3.5 text-slate-500" />
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="trader@example.com"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pr-3 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  Trading Experience
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  {[
                    {
                      id: 'Beginner',
                      title: 'Beginner',
                      desc: 'New to live markets & F&O',
                    },
                    {
                      id: 'Experienced',
                      title: 'Experienced',
                      desc: 'Active intraday / options trader',
                    },
                  ].map((opt) => {
                    const active = tradingExperience === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setTradingExperience(opt.id)}
                        className={`rounded-xl border px-3 py-1.5 text-left transition ${
                          active
                            ? 'border-emerald-400/60 bg-emerald-500/20 text-white shadow-[0_0_16px_rgba(16,185,129,0.2)]'
                            : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        <div className="text-xs font-extrabold">{opt.title}</div>
                        <div className="text-[10px] text-slate-400">{opt.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Password (min 6 chars)
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Create password"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Confirm Password
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat password"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="btn-electric inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-extrabold text-white transition disabled:opacity-60"
              >
                {submitting && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                {submitting ? 'Sending OTP...' : 'Send OTP'}
              </button>

              <p className="text-center text-xs text-slate-400">
                Already have an account?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="font-bold text-cyan-300 hover:underline"
                >
                  Login here
                </button>
              </p>
            </form>
          )}

          {mode === 'signup' && signupStep === 'otp' && (
            <form onSubmit={handleVerifySignupOtp} className="space-y-4">
              <div className="rounded-xl border border-blue-400/20 bg-white/[0.03] px-3.5 py-2.5 text-xs text-slate-300">
                Verifying <strong>{name}</strong> ({mobile} · {location} · {tradingExperience}) —{' '}
                <strong className="text-cyan-300">{email}</strong>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  Enter 6-Digit Mail OTP
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={signupOtp}
                  onChange={(e) => setSignupOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="Enter 6-digit OTP"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center font-mono text-lg font-extrabold tracking-[0.4em] text-white placeholder:text-xs placeholder:tracking-normal placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || signupOtp.length !== 6}
                className="btn-electric inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-xs font-extrabold text-white transition disabled:opacity-60"
              >
                {submitting && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                Verify Mail OTP &amp; Activate Account
              </button>

              <div className="flex items-center justify-between text-xs text-slate-400">
                <button
                  type="button"
                  onClick={() => {
                    setSignupStep('details');
                    setErrorMsg('');
                  }}
                  className="font-semibold text-slate-300 hover:text-white hover:underline"
                >
                  ← Edit details
                </button>
                <button
                  type="button"
                  disabled={submitting || cooldownSec > 0}
                  onClick={handleSendSignupOtp}
                  className="font-semibold text-cyan-300 hover:underline disabled:opacity-50"
                >
                  {cooldownSec > 0 ? `Resend OTP in ${cooldownSec}s` : 'Resend Mail OTP'}
                </button>
              </div>
            </form>
          )}

          {/* FORGOT PASSWORD + MAIL OTP */}
          {mode === 'forgot' && forgotStep === 'email' && (
            <form onSubmit={handleSendForgotOtp} className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  Registered Email ID
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-500" />
                  <input
                    type="email"
                    required
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    placeholder="Enter your registered email"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pr-3.5 pl-9 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>

              {errorMsg && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-200">
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="btn-electric inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-xs font-extrabold text-white transition disabled:opacity-60"
              >
                {submitting && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                {submitting ? 'Sending OTP...' : 'Send OTP'}
              </button>

              <p className="text-center text-xs text-slate-400">
                Remembered your password?{' '}
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="font-bold text-cyan-300 hover:underline"
                >
                  Back to Login
                </button>
              </p>
            </form>
          )}

          {mode === 'forgot' && forgotStep === 'reset' && (
            <form onSubmit={handleResetPassword} className="space-y-4">
              <div className="rounded-xl border border-blue-400/20 bg-white/[0.03] px-3.5 py-2.5 text-xs text-slate-300">
                Resetting password for <strong className="text-cyan-300">{forgotEmail}</strong>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-300">
                  6-Digit Mail OTP
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={forgotOtp}
                  onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="Enter 6-digit OTP"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-center font-mono text-base font-extrabold tracking-[0.4em] text-white placeholder:text-xs placeholder:tracking-normal placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    New Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Confirm New Password
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Repeat new password"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2.5 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || forgotOtp.length !== 6}
                className="btn-electric inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-xs font-extrabold text-white transition disabled:opacity-60"
              >
                {submitting && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                Verify OTP &amp; Reset Password
              </button>

              <div className="flex items-center justify-between text-xs text-slate-400">
                <button
                  type="button"
                  onClick={() => {
                    setForgotStep('email');
                    setErrorMsg('');
                  }}
                  className="font-semibold text-slate-300 hover:text-white hover:underline"
                >
                  ← Change Email
                </button>
                <button
                  type="button"
                  disabled={submitting || cooldownSec > 0}
                  onClick={handleSendForgotOtp}
                  className="font-semibold text-cyan-300 hover:underline disabled:opacity-50"
                >
                  {cooldownSec > 0 ? `Resend OTP in ${cooldownSec}s` : 'Resend Mail OTP'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

