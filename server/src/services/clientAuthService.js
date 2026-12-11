import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { config } from '../config/env.js';
import {
  isDefaultStoragePath,
  mongoStore as defaultMongoStore,
} from './mongoStore.js';

export const DEFAULT_CLIENT_USERS_FILE = config.clientAuth.dataFile;
export const CLIENT_COOKIE_NAME = 'gt_client_token';

export class ClientAuthError extends Error {
  constructor(message, { statusCode = 400, code = 'CLIENT_AUTH_ERROR' } = {}) {
    super(message);
    this.name = 'ClientAuthError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function normalizeEmail(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) {
    throw new ClientAuthError('Please enter a valid email address.', {
      statusCode: 400,
      code: 'INVALID_EMAIL',
    });
  }
  return clean;
}

export function normalizeMobile(raw) {
  let digits = String(raw || '').replace(/[^\d]/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length < 10 || digits.length > 15) {
    throw new ClientAuthError('Please enter a valid 10-digit mobile number.', {
      statusCode: 400,
      code: 'INVALID_MOBILE',
    });
  }
  return digits;
}

export function normalizeRequiredText(raw, label, minLen = 2) {
  const clean = String(raw || '').trim().replace(/\s+/g, ' ');
  if (clean.length < minLen) {
    throw new ClientAuthError(`${label} must be at least ${minLen} characters.`, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
  }
  return clean;
}

export const ADMIN_CREDENTIALS = {
  id: 'admin_muruga',
  email: (process.env.ADMIN_EMAIL || 'muruga.zebu@gmail.com').trim().toLowerCase(),
  password: process.env.ADMIN_PASSWORD || 'Lonewolf@96',
  name: 'Muruga (Admin)',
  location: 'Admin HQ',
  role: 'admin',
};

export function normalizeTradingExperience(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'beginner' || clean === 'beginer' || clean === 'new') {
    return 'Beginner';
  }
  if (clean === 'experienced' || clean === 'experience' || clean === 'pro' || clean === 'intermediate') {
    return 'Experienced';
  }
  throw new ClientAuthError('Please select Trading Experience (Beginner or Experienced).', {
    statusCode: 400,
    code: 'INVALID_TRADING_EXPERIENCE',
  });
}

export function validatePassword(raw) {
  const pass = String(raw || '');
  if (pass.length < 6) {
    throw new ClientAuthError('Password must be at least 6 characters long.', {
      statusCode: 400,
      code: 'WEAK_PASSWORD',
    });
  }
  return pass;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPassword(password, salt, storedHash) {
  if (!password || !salt || !storedHash) return false;
  const computed = crypto.scryptSync(String(password), String(salt), 64);
  const stored = Buffer.from(String(storedHash), 'hex');
  if (computed.length !== stored.length) return false;
  return crypto.timingSafeEqual(computed, stored);
}

function hashOtp(email, purpose, otp, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(`${email}:${purpose}:${otp}`)
    .digest('hex');
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = String(str).replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(b64, 'base64').toString('utf8');
}

export function signClientToken(user, secret, ttlMs = config.clientAuth.tokenTtlMs) {
  const now = Date.now();
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'GT_CLIENT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.id,
      email: user.email,
      role: user.role || 'client',
      iat: now,
      exp: now + ttlMs,
    })
  );
  const signature = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest()
  );
  return `${header}.${payload}.${signature}`;
}

export function verifyClientToken(token, secret) {
  if (!token || typeof token !== 'string' || !secret) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest()
  );
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(base64UrlDecode(payload));
    if (!decoded?.sub || !decoded?.exp || Date.now() > Number(decoded.exp)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export const DEFAULT_ACTIVE_WINDOW_MS = 15 * 60 * 1000;
export const DEFAULT_IDLE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function formatSessionDuration(durationMs, fallback = '—') {
  if (durationMs === null || durationMs === undefined || durationMs === '') {
    return fallback;
  }
  const num = Number(durationMs);
  if (!Number.isFinite(num) || num < 0) return fallback;
  const totalMinutes = Math.floor(num / 60000);
  if (totalMinutes < 1) return '< 1m';
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
}

function parseIsoTimestampMs(value) {
  if (!value) return null;
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function buildUserActivityMetrics(
  user,
  {
    nowMs = Date.now(),
    cachedLastActiveMs = null,
    activeWindowMs = DEFAULT_ACTIVE_WINDOW_MS,
    idleWindowMs = DEFAULT_IDLE_WINDOW_MS,
  } = {}
) {
  const loginMs = parseIsoTimestampMs(user?.lastLoginAt);
  const logoutMs = parseIsoTimestampMs(user?.lastLogoutAt);
  const storedActiveMs = parseIsoTimestampMs(user?.lastActiveAt);

  const isCurrentlyLoggedIn =
    user?.isLoggedIn !== undefined
      ? Boolean(user.isLoggedIn)
      : Boolean(loginMs && (!logoutMs || logoutMs < loginMs));

  const activeCandidates = [storedActiveMs, cachedLastActiveMs].filter(
    (v) => Number.isFinite(v) && v > 0
  );
  if (loginMs) activeCandidates.push(loginMs);
  if (logoutMs && (!loginMs || logoutMs >= loginMs)) activeCandidates.push(logoutMs);
  const effectiveLastActiveMs = activeCandidates.length > 0 ? Math.max(...activeCandidates) : null;

  let isActive = false;
  let activityStatus = 'OFFLINE';
  let currentSessionDurationMs = 0;

  if (isCurrentlyLoggedIn && loginMs) {
    const idleMs = Math.max(0, nowMs - (effectiveLastActiveMs || loginMs));
    if (idleMs <= activeWindowMs) {
      isActive = true;
      activityStatus = 'ACTIVE';
      currentSessionDurationMs = Math.max(0, nowMs - loginMs);
    } else {
      isActive = false;
      activityStatus = idleMs <= idleWindowMs ? 'IDLE' : 'OFFLINE';
      currentSessionDurationMs = Math.max(0, (effectiveLastActiveMs || loginMs) - loginMs);
    }
  }

  let lastSessionDurationMs = null;
  if (!isCurrentlyLoggedIn && loginMs) {
    if (Number.isFinite(Number(user?.lastSessionDurationMs)) && Number(user.lastSessionDurationMs) >= 0) {
      lastSessionDurationMs = Number(user.lastSessionDurationMs);
    } else if (logoutMs && logoutMs >= loginMs) {
      lastSessionDurationMs = Math.max(0, logoutMs - loginMs);
    }
  } else if (Number.isFinite(Number(user?.lastSessionDurationMs)) && Number(user.lastSessionDurationMs) > 0) {
    lastSessionDurationMs = Number(user.lastSessionDurationMs);
  }

  const sessionDurationMs = isCurrentlyLoggedIn ? currentSessionDurationMs : lastSessionDurationMs;
  const storedTotalMs = Math.max(0, Number(user?.totalLoggedInMs) || 0);
  const effectiveTotalMs = isCurrentlyLoggedIn ? storedTotalMs + currentSessionDurationMs : storedTotalMs;

  return {
    lastActiveAt: effectiveLastActiveMs ? new Date(effectiveLastActiveMs).toISOString() : null,
    lastLogoutAt: user?.lastLogoutAt || null,
    isLoggedIn: isCurrentlyLoggedIn,
    isActive,
    activityStatus,
    loginCount: Math.max(0, Number(user?.loginCount) || (loginMs ? 1 : 0)),
    currentSessionDurationMs,
    lastSessionDurationMs,
    sessionDurationMs,
    sessionDurationLabel: formatSessionDuration(sessionDurationMs, '—'),
    totalLoggedInMs: effectiveTotalMs,
    totalLoggedInLabel: effectiveTotalMs > 0 || isCurrentlyLoggedIn ? formatSessionDuration(effectiveTotalMs, '—') : '—',
  };
}

export function sanitizeClientUser(user, options = {}) {
  if (!user) return null;
  const metrics = buildUserActivityMetrics(user, options);
  return {
    id: user.id,
    name: user.name,
    mobile: user.mobile,
    location: user.location,
    email: user.email,
    role: user.role || 'client',
    tradingExperience: user.tradingExperience || 'Beginner',
    emailVerified: Boolean(user.emailVerified),
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null,
    ...metrics,
  };
}

export function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function extractClientTokenFromReq(req) {
  const auth = req?.headers?.authorization || '';
  if (/^Bearer\s+/i.test(auth)) {
    const tok = auth.replace(/^Bearer\s+/i, '').trim();
    if (tok) return tok;
  }
  const custom = req?.headers?.['x-client-token'];
  if (custom && typeof custom === 'string' && custom.trim()) {
    return custom.trim();
  }
  const cookies = parseCookies(req?.headers?.cookie);
  return cookies[CLIENT_COOKIE_NAME] || null;
}

function isCrossSiteSecureReq(req) {
  if (process.env.NODE_ENV === 'production') return true;
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').toLowerCase();
  return Boolean(req?.secure || proto.includes('https'));
}

export function setClientSessionCookie(
  res,
  token,
  maxAgeMs = config.clientAuth.tokenTtlMs,
  req = null
) {
  const maxAgeSec = Math.max(60, Math.floor(maxAgeMs / 1000));
  const crossSite = isCrossSiteSecureReq(req);
  const attrs = crossSite ? 'SameSite=None; Secure' : 'SameSite=Lax';
  res.setHeader(
    'Set-Cookie',
    `${CLIENT_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${maxAgeSec}; ${attrs}`
  );
}

export function clearClientSessionCookie(res, req = null) {
  const crossSite = isCrossSiteSecureReq(req);
  const attrs = crossSite ? 'SameSite=None; Secure' : 'SameSite=Lax';
  res.setHeader(
    'Set-Cookie',
    `${CLIENT_COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; ${attrs}`
  );
}

export function createClientAuthService({
  dataFile = DEFAULT_CLIENT_USERS_FILE,
  authSecret = config.clientAuth.secret || '',
  mailConfig = config.mail,
  mailTransport = null,
  mongoStore: explicitMongoStore = null,
  fetchImpl = fetch,
  otpTtlMs = 10 * 60 * 1000,
  resendCooldownMs = 15 * 1000,
  activeWindowMs = DEFAULT_ACTIVE_WINDOW_MS,
  touchPersistIntervalMs = 60 * 1000,
} = {}) {
  let writeQueue = Promise.resolve();
  const activeTouchCache = new Map();

  function markSessionStart(user, nowMs = Date.now()) {
    const loginMs = parseIsoTimestampMs(user.lastLoginAt);
    const logoutMs = parseIsoTimestampMs(user.lastLogoutAt);
    const hadOpenPrior =
      Boolean(loginMs) && (user.isLoggedIn === true || (user.isLoggedIn === undefined && (!logoutMs || logoutMs < loginMs)));
    if (hadOpenPrior && loginMs) {
      const cachedMs = activeTouchCache.get(user.id)?.lastActiveAtMs || 0;
      const storedActiveMs = parseIsoTimestampMs(user.lastActiveAt) || 0;
      const priorEndMs = Math.max(loginMs, Math.min(nowMs, Math.max(storedActiveMs, cachedMs)));
      const prevMs = Math.max(0, priorEndMs - loginMs);
      if (prevMs > 0) {
        user.totalLoggedInMs = Math.max(0, Number(user.totalLoggedInMs) || 0) + prevMs;
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    user.lastLoginAt = nowIso;
    user.lastActiveAt = nowIso;
    user.isLoggedIn = true;
    user.lastSessionDurationMs = 0;
    user.loginCount = Math.max(0, Number(user.loginCount) || 0) + 1;
    activeTouchCache.set(user.id, { lastActiveAtMs: nowMs, persistedAtMs: nowMs });
  }

  const activeMongo =
    explicitMongoStore ||
    (isDefaultStoragePath(dataFile, config.dataDir) ? defaultMongoStore : null);
  const canUseMongo = Boolean(activeMongo?.isConfigured?.());

  function enqueue(fn) {
    const next = writeQueue.then(fn, fn);
    writeQueue = next.catch(() => {});
    return next;
  }

  async function readLocalStore() {
    try {
      const raw = await fs.readFile(dataFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          authSecret:
            parsed.authSecret ||
            authSecret ||
            cachedMetaSecret ||
            crypto.randomBytes(32).toString('hex'),
          users: Array.isArray(parsed.users) ? parsed.users : [],
          pendingOtps: Array.isArray(parsed.pendingOtps) ? parsed.pendingOtps : [],
          mailSettings: parsed.mailSettings || null,
          hadLocalFile: true,
        };
      }
    } catch {
      // Fresh store initialized below
    }
    return {
      authSecret: authSecret || cachedMetaSecret || crypto.randomBytes(32).toString('hex'),
      users: [],
      pendingOtps: [],
      mailSettings: null,
      hadLocalFile: false,
    };
  }

  async function readStore() {
    const localState = await readLocalStore();
    if (!canUseMongo) {
      const { hadLocalFile: _ignored, ...rest } = localState;
      return rest;
    }

    try {
      const [remoteUsers, remoteMeta] = await Promise.all([
        activeMongo.listClients(),
        activeMongo.readStateDoc('client_auth_meta'),
      ]);

      let mergedUsers = Array.isArray(remoteUsers) ? remoteUsers : [];
      if (mergedUsers.length === 0 && localState.users.length > 0) {
        mergedUsers = localState.users;
        await activeMongo.saveClients(mergedUsers);
      }

      let effectiveMeta = remoteMeta;
      if (!effectiveMeta) {
        effectiveMeta = {
          authSecret: localState.authSecret,
          pendingOtps: localState.pendingOtps,
          mailSettings: localState.mailSettings,
          updatedAt: new Date().toISOString(),
        };
        if (localState.hadLocalFile) {
          await activeMongo.writeStateDoc('client_auth_meta', effectiveMeta);
        }
      }

      return {
        authSecret:
          effectiveMeta.authSecret ||
          localState.authSecret ||
          authSecret ||
          crypto.randomBytes(32).toString('hex'),
        users: mergedUsers,
        pendingOtps: Array.isArray(effectiveMeta.pendingOtps)
          ? effectiveMeta.pendingOtps
          : localState.pendingOtps,
        mailSettings: effectiveMeta.mailSettings ?? localState.mailSettings ?? null,
      };
    } catch (err) {
      console.warn('[Ghost Trader MongoDB] clientAuth read fallback:', err.message);
      const { hadLocalFile: _ignored, ...rest } = localState;
      return rest;
    }
  }

  async function writeStore(state) {
    const cleanState = {
      ...state,
      pendingOtps: (state.pendingOtps || []).filter(
        (item) => Number(item.expiresAtMs) > Date.now()
      ),
    };

    let mongoSaved = false;
    if (canUseMongo) {
      try {
        await Promise.all([
          activeMongo.saveClients(cleanState.users || []),
          activeMongo.writeStateDoc('client_auth_meta', {
            authSecret: cleanState.authSecret,
            pendingOtps: cleanState.pendingOtps,
            mailSettings: cleanState.mailSettings || null,
            updatedAt: new Date().toISOString(),
          }),
        ]);
        mongoSaved = true;
      } catch (err) {
        console.warn('[Ghost Trader MongoDB] clientAuth write fallback:', err.message);
      }
    }

    try {
      await fs.mkdir(path.dirname(dataFile), { recursive: true });
      await fs.writeFile(dataFile, JSON.stringify(cleanState, null, 2), 'utf8');
    } catch (diskErr) {
      if (!mongoSaved) {
        throw diskErr;
      }
    }
  }

  let cachedMetaSecret = authSecret || '';

  function resolveEffectiveSecret(storeState) {
    const resolved = authSecret || storeState?.authSecret || cachedMetaSecret;
    if (resolved) cachedMetaSecret = resolved;
    return resolved;
  }

  /**
   * Resolves the HMAC token signing secret without fetching the full client roster,
   * keeping Admin sign-in and token checks instant even under heavy background load.
   */
  async function resolveAuthSecretFast() {
    if (authSecret) return authSecret;
    if (cachedMetaSecret) return cachedMetaSecret;

    const localState = await readLocalStore();
    if (canUseMongo) {
      try {
        const meta = await activeMongo.readStateDoc('client_auth_meta');
        if (meta?.authSecret) {
          cachedMetaSecret = meta.authSecret;
          return cachedMetaSecret;
        }
      } catch {
        // Fall back to local store secret cleanly
      }
    }
    cachedMetaSecret = localState.authSecret;
    return cachedMetaSecret;
  }

  function resolveEffectiveMailConfig(storeState) {
    const saved = storeState?.mailSettings;
    const webhookUrl = String(mailConfig?.webhookUrl || '').trim();
    const webhookSecret = String(mailConfig?.webhookSecret || '').trim();
    const brevoApiKey = String(mailConfig?.brevoApiKey || '').trim();
    const resendApiKey = String(mailConfig?.resendApiKey || '').trim();

    if (saved?.user && saved?.appPassword) {
      return {
        source: 'admin_panel',
        provider: 'gmail',
        host: saved.host || 'smtp.gmail.com',
        port: Number(saved.port) || 465,
        secure: saved.secure !== undefined ? Boolean(saved.secure) : true,
        user: String(saved.user).trim(),
        pass: String(saved.appPassword).replace(/\s+/g, ''),
        senderName: saved.senderName || 'Ghost Trader',
        from: `${saved.senderName || 'Ghost Trader'} <${String(saved.user).trim()}>`,
        verifiedAt: saved.verifiedAt || null,
        webhookUrl,
        webhookSecret,
        brevoApiKey,
        resendApiKey,
      };
    }

    const envUser = String(mailConfig?.user || '').trim();
    const envPass = String(mailConfig?.pass || '').replace(/\s+/g, '');
    const envHost = String(mailConfig?.host || '').trim();
    if ((envUser && envPass) || envHost || webhookUrl || brevoApiKey || resendApiKey) {
      const hasHttpsRelay = Boolean(webhookUrl || brevoApiKey || resendApiKey);
      const isGmail = !envHost || envUser.toLowerCase().endsWith('@gmail.com');
      return {
        source: 'env',
        provider: webhookUrl
          ? 'gmail_webhook'
          : brevoApiKey
            ? 'brevo'
            : resendApiKey
              ? 'resend'
              : isGmail
                ? 'gmail'
                : 'smtp',
        host: envHost || (envUser && envPass ? 'smtp.gmail.com' : ''),
        port: Number(mailConfig?.port) || (isGmail ? 465 : 587),
        secure: mailConfig?.secure !== undefined ? Boolean(mailConfig.secure) : isGmail,
        user: envUser,
        pass: envPass,
        senderName: 'Ghost Trader',
        from: mailConfig?.from || (envUser ? `Ghost Trader <${envUser}>` : ''),
        verifiedAt: null,
        hasHttpsRelay,
        webhookUrl,
        webhookSecret,
        brevoApiKey,
        resendApiKey,
      };
    }

    return null;
  }

  function hasAnyMailDeliveryConfigured(effective) {
    if (!effective) return false;
    return Boolean(
      (effective.user && effective.pass) ||
        effective.host ||
        effective.webhookUrl ||
        effective.brevoApiKey ||
        effective.resendApiKey
    );
  }

  function createNodemailerTransport(cfg) {
    return nodemailer.createTransport({
      host: cfg.host || 'smtp.gmail.com',
      port: Number(cfg.port) || 465,
      secure: Boolean(cfg.secure),
      family: 4,
      auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
      tls: { servername: cfg.host || 'smtp.gmail.com' },
      connectionTimeout: 7000,
      greetingTimeout: 7000,
      socketTimeout: 10000,
    });
  }

  async function deliverViaHttpsChannel(effective, mailPayload) {
    if (effective.webhookUrl) {
      const res = await fetchImpl(effective.webhookUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: mailPayload.to,
          subject: mailPayload.subject,
          text: mailPayload.text,
          html: mailPayload.html,
          senderName: effective.senderName || 'Ghost Trader',
          from: mailPayload.from,
          ...(effective.webhookSecret ? { secret: effective.webhookSecret } : {}),
        }),
        signal: AbortSignal.timeout(12000),
      });
      const bodyText = await res.text().catch(() => '');
      let parsed = null;
      try {
        parsed = bodyText ? JSON.parse(bodyText) : null;
      } catch {
        parsed = null;
      }
      const isHtmlResponse = /^\s*(<!doctype|<html)\b/i.test(bodyText);
      if (!res.ok || parsed?.ok === false || isHtmlResponse) {
        const htmlHint = isHtmlResponse
          ? "Mail webhook returned HTML instead of JSON (check Google Apps Script 'Who has access: Anyone' permission and '/exec' URL)"
          : '';
        throw new Error(parsed?.error || parsed?.message || htmlHint || `Mail webhook returned HTTP ${res.status}`);
      }
      return {
        deliveryMode: 'gmail_webhook',
        recipient: mailPayload.to,
        senderEmail: effective.user || mailPayload.from,
      };
    }

    if (effective.brevoApiKey) {
      const senderEmail = effective.user || 'no-reply@ghosttrader.in';
      const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-key': effective.brevoApiKey,
        },
        body: JSON.stringify({
          sender: { name: effective.senderName || 'Ghost Trader', email: senderEmail },
          to: [{ email: mailPayload.to }],
          subject: mailPayload.subject,
          textContent: mailPayload.text,
          htmlContent: mailPayload.html,
        }),
        signal: AbortSignal.timeout(12000),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(body?.message || `Brevo API returned HTTP ${res.status}`);
      }
      return {
        deliveryMode: 'brevo',
        recipient: mailPayload.to,
        senderEmail,
      };
    }

    if (effective.resendApiKey) {
      const fromAddr = mailPayload.from || 'Ghost Trader <onboarding@resend.dev>';
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${effective.resendApiKey}`,
        },
        body: JSON.stringify({
          from: fromAddr,
          to: [mailPayload.to],
          subject: mailPayload.subject,
          text: mailPayload.text,
          html: mailPayload.html,
        }),
        signal: AbortSignal.timeout(12000),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(body?.message || `Resend API returned HTTP ${res.status}`);
      }
      return {
        deliveryMode: 'resend',
        recipient: mailPayload.to,
        senderEmail: fromAddr,
      };
    }

    return null;
  }

  async function deliverOtpEmail({ state, email, name, purpose, otp, customSubject, customText, customHtml }) {
    const subject =
      customSubject ||
      (purpose === 'reset'
        ? 'Ghost Trader — Password Reset Verification OTP'
        : 'Ghost Trader — Email Verification OTP');
    const actionLabel =
      purpose === 'reset' ? 'reset your Ghost Trader password' : 'verify your Ghost Trader email';
    const text =
      customText ||
      `Hi ${name || 'Trader'},\n\nYour 6-digit OTP to ${actionLabel} is: ${otp}\n\nThis OTP expires in 10 minutes. Do not share this code with anyone.\n\n— Ghost Trader`;
    const html =
      customHtml ||
      `
      <div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#070d25;color:#e2e8f0;border-radius:14px;border:1px solid #1e293b;">
        <h2 style="margin:0 0 8px;color:#38bdf8;">Ghost Trader</h2>
        <p style="margin:0 0 16px;font-size:14px;color:#cbd5e1;">Hi ${name || 'Trader'}, use the verification code below to ${actionLabel}:</p>
        <div style="padding:14px 20px;background:#020617;border:1px solid #38bdf8;border-radius:10px;text-align:center;font-size:28px;font-weight:800;letter-spacing:8px;color:#ffffff;">${otp}</div>
        <p style="margin:16px 0 0;font-size:12px;color:#94a3b8;">Valid for 10 minutes. If you did not request this, ignore this email.</p>
      </div>
    `;

    if (mailTransport) {
      await mailTransport.sendMail({
        from: mailConfig?.from || 'Ghost Trader <no-reply@ghosttrader.local>',
        to: email,
        subject,
        text,
        html,
      });
      return { deliveryMode: 'gmail', recipient: email };
    }

    const effective = resolveEffectiveMailConfig(state);
    if (!hasAnyMailDeliveryConfigured(effective)) {
      throw new ClientAuthError(
        'Google Mail OTP service is not configured yet. Admin must connect Gmail & Google App Password in Admin Panel.',
        { statusCode: 503, code: 'GMAIL_NOT_CONFIGURED' }
      );
    }

    const mailPayload = {
      from: effective.from || effective.user,
      to: email,
      subject,
      text,
      html,
    };

    let httpsRelayError = '';
    if (effective.webhookUrl || effective.brevoApiKey || effective.resendApiKey) {
      try {
        const httpsResult = await deliverViaHttpsChannel(effective, mailPayload);
        if (httpsResult) return httpsResult;
      } catch (httpsErr) {
        httpsRelayError = httpsErr?.message || 'HTTPS relay failed';
        if (!effective.user || !effective.pass) {
          throw new ClientAuthError(
            `Unable to deliver OTP via HTTPS mail relay: ${httpsRelayError}`,
            { statusCode: 502, code: 'GMAIL_DELIVERY_FAILED' }
          );
        }
      }
    }

    try {
      const transporter = createNodemailerTransport(effective);
      await transporter.sendMail(mailPayload);
      return {
        deliveryMode: 'gmail',
        recipient: email,
        senderEmail: effective.user,
      };
    } catch (err) {
      // Retry via STARTTLS port 587 locally if port 465 drops handshake (skip second wait on Render if port 465 timed out)
      const isTimeoutErr = /timeout|ETIMEDOUT|ECONNREFUSED|ENETUNREACH/i.test(String(err?.message || err?.code || ''));
      if (
        effective.provider === 'gmail' &&
        Number(effective.port) === 465 &&
        err?.responseCode !== 535 &&
        !(isTimeoutErr && process.env.RENDER)
      ) {
        try {
          const fallbackTransporter = createNodemailerTransport({
            ...effective,
            port: 587,
            secure: false,
          });
          await fallbackTransporter.sendMail(mailPayload);
          return {
            deliveryMode: 'gmail',
            recipient: email,
            senderEmail: effective.user,
          };
        } catch (fallbackErr) {
          err = fallbackErr;
        }
      }
      const timeoutHint = /timeout|ETIMEDOUT/i.test(String(err?.message || err?.code || ''))
        ? 'Connection timeout — outbound SMTP ports (465/587) may be blocked by the host. Configure MAIL_WEBHOOK_URL (free Google Apps Script Gmail relay), BREVO_API_KEY, or RESEND_API_KEY to send OTP emails over HTTPS port 443.'
        : err?.message || 'SMTP connection error.';
      const smtpReason =
        err?.responseCode === 535
          ? 'Gmail rejected the email or App Password (check 16-digit Google App Password).'
          : timeoutHint;
      throw new ClientAuthError(
        httpsRelayError
          ? `Unable to deliver Google Mail OTP: HTTPS relay failed (${httpsRelayError}); SMTP fallback also failed (${smtpReason})`
          : `Unable to deliver Google Mail OTP: ${smtpReason}`,
        { statusCode: 502, code: 'GMAIL_DELIVERY_FAILED' }
      );
    }
  }

  return {
    async getMailStatus() {
      const state = await readStore();
      if (mailTransport) {
        return {
          configured: true,
          source: 'transport',
          provider: 'gmail',
          gmailUser: mailConfig?.user || 'custom-transport',
          senderName: 'Ghost Trader',
          verifiedAt: new Date().toISOString(),
        };
      }
      const effective = resolveEffectiveMailConfig(state);
      return {
        configured: hasAnyMailDeliveryConfigured(effective),
        source: effective?.source || 'none',
        provider: effective?.provider || 'gmail',
        gmailUser: effective?.user || '',
        senderName: effective?.senderName || 'Ghost Trader',
        httpsRelayConfigured: Boolean(
          effective?.webhookUrl || effective?.brevoApiKey || effective?.resendApiKey
        ),
        verifiedAt: effective?.verifiedAt || null,
      };
    },

    getPublicConfig() {
      return {
        smtpConfigured: Boolean(
          mailTransport ||
            (mailConfig?.user && mailConfig?.pass) ||
            mailConfig?.host ||
            mailConfig?.webhookUrl ||
            mailConfig?.brevoApiKey ||
            mailConfig?.resendApiKey
        ),
      };
    },

    async saveAndVerifyGmailConfig({ gmailUser, appPassword, senderName = 'Ghost Trader' }) {
      const cleanGmail = normalizeEmail(gmailUser);
      const cleanPass = String(appPassword || '').replace(/\s+/g, '');
      const cleanSender = normalizeRequiredText(senderName || 'Ghost Trader', 'Sender Name', 2);

      if (cleanPass.length < 8) {
        throw new ClientAuthError(
          'Please enter a valid 16-character Google App Password (from Google Account → Security → App Passwords).',
          { statusCode: 400, code: 'INVALID_APP_PASSWORD' }
        );
      }

      const candidateCfg = {
        provider: 'gmail',
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        user: cleanGmail,
        pass: cleanPass,
        senderName: cleanSender,
      };

      if (mailTransport) {
        if (typeof mailTransport.verify === 'function') {
          await mailTransport.verify(candidateCfg);
        }
      } else {
        try {
          const transporter = createNodemailerTransport(candidateCfg);
          await transporter.verify();
        } catch (err) {
          throw new ClientAuthError(
            `Google Mail verification failed: ${err?.responseCode === 535 ? 'Invalid Gmail or App Password. Ensure 2-Step Verification is ON and use a Google App Password (not your regular login password).' : err?.message || 'Could not reach smtp.gmail.com.'}`,
            { statusCode: 400, code: 'GMAIL_VERIFY_FAILED' }
          );
        }
      }

      return enqueue(async () => {
        const state = await readStore();
        state.mailSettings = {
          provider: 'gmail',
          host: 'smtp.gmail.com',
          port: 465,
          secure: true,
          user: cleanGmail,
          appPassword: cleanPass,
          senderName: cleanSender,
          verifiedAt: new Date().toISOString(),
        };
        await writeStore(state);
        return {
          ok: true,
          message: `Google Mail (${cleanGmail}) verified & connected for real OTP delivery!`,
          mailStatus: {
            configured: true,
            source: 'admin_panel',
            provider: 'gmail',
            gmailUser: cleanGmail,
            senderName: cleanSender,
            verifiedAt: state.mailSettings.verifiedAt,
          },
        };
      });
    },

    async clearGmailConfig() {
      return enqueue(async () => {
        const state = await readStore();
        state.mailSettings = null;
        await writeStore(state);
        return {
          ok: true,
          message: 'Saved Admin Panel Gmail settings removed.',
        };
      });
    },

    async sendTestMail({ toEmail }) {
      const targetEmail = normalizeEmail(toEmail);
      const state = await readStore();
      const otp = String(crypto.randomInt(100000, 1000000));
      await deliverOtpEmail({
        state,
        email: targetEmail,
        name: 'Admin Test',
        purpose: 'signup',
        otp,
        customSubject: 'Ghost Trader — Live Google Mail OTP Test Confirmed',
        customText: `Your Ghost Trader Google Mail OTP service is working! Sample test code: ${otp}`,
      });
      return {
        ok: true,
        message: `Live test email delivered successfully to ${targetEmail}.`,
      };
    },

    async sendSignupOtp({ name, mobile, location, email, tradingExperience, password }) {
      const cleanName = normalizeRequiredText(name, 'Full name', 2);
      const cleanMobile = normalizeMobile(mobile);
      const cleanLocation = normalizeRequiredText(location, 'Location', 2);
      const cleanEmail = normalizeEmail(email);
      const cleanExperience = normalizeTradingExperience(tradingExperience);
      const cleanPassword = validatePassword(password);

      if (cleanEmail === ADMIN_CREDENTIALS.email) {
        throw new ClientAuthError('This email address is reserved for Administrator access.', {
          statusCode: 409,
          code: 'ADMIN_EMAIL_RESERVED',
        });
      }

      return enqueue(async () => {
        const state = await readStore();
        const existingEmail = state.users.find((u) => u.email === cleanEmail);
        if (existingEmail) {
          throw new ClientAuthError(
            'An account with this email already exists. Please log in or use Forgot Password.',
            { statusCode: 409, code: 'EMAIL_EXISTS' }
          );
        }
        const existingMobile = state.users.find((u) => u.mobile === cleanMobile);
        if (existingMobile) {
          throw new ClientAuthError(
            'An account with this mobile number already exists.',
            { statusCode: 409, code: 'MOBILE_EXISTS' }
          );
        }

        const existingPending = state.pendingOtps.find(
          (p) => p.email === cleanEmail && p.purpose === 'signup'
        );
        const now = Date.now();
        if (existingPending && now - existingPending.createdAtMs < resendCooldownMs) {
          const waitSec = Math.ceil(
            (resendCooldownMs - (now - existingPending.createdAtMs)) / 1000
          );
          throw new ClientAuthError(
            `OTP was just sent. Please wait ${waitSec}s before requesting another OTP.`,
            { statusCode: 429, code: 'OTP_COOLDOWN' }
          );
        }

        const otp = String(crypto.randomInt(100000, 1000000));
        const secret = resolveEffectiveSecret(state);
        const { salt, hash } = hashPassword(cleanPassword);

        const mailResult = await deliverOtpEmail({
          state,
          email: cleanEmail,
          name: cleanName,
          purpose: 'signup',
          otp,
        });

        state.pendingOtps = state.pendingOtps.filter(
          (p) => !(p.email === cleanEmail && p.purpose === 'signup')
        );
        state.pendingOtps.push({
          email: cleanEmail,
          purpose: 'signup',
          otpHash: hashOtp(cleanEmail, 'signup', otp, secret),
          attempts: 0,
          createdAtMs: now,
          expiresAtMs: now + otpTtlMs,
          userDraft: {
            name: cleanName,
            mobile: cleanMobile,
            location: cleanLocation,
            email: cleanEmail,
            tradingExperience: cleanExperience,
            role: 'client',
            passwordSalt: salt,
            passwordHash: hash,
          },
        });

        await writeStore(state);

        return {
          ok: true,
          email: cleanEmail,
          expiresInMinutes: Math.round(otpTtlMs / 60000),
          message: `Verification Email OTP sent via Google Mail to ${cleanEmail}. Check your Inbox or Spam folder.`,
          ...mailResult,
        };
      });
    },

    async verifySignupOtp({ email, otp }) {
      const cleanEmail = normalizeEmail(email);
      const cleanOtp = String(otp || '').trim();
      if (!/^\d{6}$/.test(cleanOtp)) {
        throw new ClientAuthError('Please enter the 6-digit OTP sent to your email.', {
          statusCode: 400,
          code: 'INVALID_OTP_FORMAT',
        });
      }

      return enqueue(async () => {
        const state = await readStore();
        const pending = state.pendingOtps.find(
          (p) => p.email === cleanEmail && p.purpose === 'signup'
        );

        if (!pending) {
          throw new ClientAuthError(
            'No pending verification OTP found for this email. Please request a new OTP.',
            { statusCode: 400, code: 'OTP_NOT_FOUND' }
          );
        }
        if (Date.now() > Number(pending.expiresAtMs)) {
          state.pendingOtps = state.pendingOtps.filter((p) => p !== pending);
          await writeStore(state);
          throw new ClientAuthError('This OTP has expired. Please request a new OTP.', {
            statusCode: 400,
            code: 'OTP_EXPIRED',
          });
        }

        const secret = resolveEffectiveSecret(state);
        const expectedHash = hashOtp(cleanEmail, 'signup', cleanOtp, secret);
        if (expectedHash !== pending.otpHash) {
          pending.attempts = Number(pending.attempts || 0) + 1;
          if (pending.attempts >= 5) {
            state.pendingOtps = state.pendingOtps.filter((p) => p !== pending);
          }
          await writeStore(state);
          throw new ClientAuthError('Incorrect Email OTP. Please check and try again.', {
            statusCode: 400,
            code: 'INVALID_OTP',
          });
        }

        const duplicate = state.users.find(
          (u) => u.email === cleanEmail || u.mobile === pending.userDraft.mobile
        );
        if (duplicate) {
          throw new ClientAuthError('Account already verified. Please log in.', {
            statusCode: 409,
            code: 'USER_EXISTS',
          });
        }

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const newUser = {
          id: `usr_${crypto.randomBytes(8).toString('hex')}`,
          ...pending.userDraft,
          role: 'client',
          emailVerified: true,
          createdAt: nowIso,
          lastLoginAt: nowIso,
          lastActiveAt: nowIso,
          lastLogoutAt: null,
          isLoggedIn: true,
          lastSessionDurationMs: 0,
          totalLoggedInMs: 0,
          loginCount: 1,
        };
        activeTouchCache.set(newUser.id, { lastActiveAtMs: nowMs, persistedAtMs: nowMs });

        state.users.push(newUser);
        state.pendingOtps = state.pendingOtps.filter((p) => p !== pending);
        await writeStore(state);

        const token = signClientToken(newUser, secret);
        return {
          ok: true,
          message: `Welcome ${newUser.name}! Email verified and account created.`,
          user: sanitizeClientUser(newUser, {
            nowMs,
            cachedLastActiveMs: nowMs,
            activeWindowMs,
          }),
          token,
        };
      });
    },

    async login({ identifier, email, mobile, password }) {
      const rawId = String(identifier || email || mobile || '').trim();
      const pass = String(password || '');
      if (!rawId || !pass) {
        throw new ClientAuthError('Please enter your Email / Mobile and Password.', {
          statusCode: 400,
          code: 'MISSING_CREDENTIALS',
        });
      }

      // Fixed Admin Panel Login (muruga.zebu@gmail.com) — verify fast without waiting on full client list I/O
      if (rawId.toLowerCase() === ADMIN_CREDENTIALS.email) {
        if (pass !== ADMIN_CREDENTIALS.password) {
          throw new ClientAuthError('Invalid admin password.', {
            statusCode: 401,
            code: 'INVALID_CREDENTIALS',
          });
        }
        const secret = await resolveAuthSecretFast();
        const adminUser = {
          id: ADMIN_CREDENTIALS.id,
          name: ADMIN_CREDENTIALS.name,
          mobile: '—',
          location: ADMIN_CREDENTIALS.location,
          email: ADMIN_CREDENTIALS.email,
          role: 'admin',
          tradingExperience: 'Admin',
          emailVerified: true,
          createdAt: 'System Admin',
          lastLoginAt: new Date().toISOString(),
        };
        const token = signClientToken(adminUser, secret);
        return {
          ok: true,
          message: 'Signed in to Ghost Trader Admin Panel.',
          user: adminUser,
          token,
        };
      }

      return enqueue(async () => {
        const state = await readStore();
        const secret = resolveEffectiveSecret(state);

        const isEmail = rawId.includes('@');
        const user = state.users.find((u) => {
          if (isEmail) return u.email === rawId.toLowerCase();
          try {
            return u.mobile === normalizeMobile(rawId);
          } catch {
            return false;
          }
        });

        if (!user || !verifyPassword(pass, user.passwordSalt, user.passwordHash)) {
          throw new ClientAuthError('Invalid email/mobile or password.', {
            statusCode: 401,
            code: 'INVALID_CREDENTIALS',
          });
        }

        const nowMs = Date.now();
        markSessionStart(user, nowMs);
        await writeStore(state);

        const token = signClientToken(user, secret);
        return {
          ok: true,
          message: `Welcome back, ${user.name}!`,
          user: sanitizeClientUser(user, {
            nowMs,
            cachedLastActiveMs: nowMs,
            activeWindowMs,
          }),
          token,
        };
      });
    },

    async sendForgotPasswordOtp({ email }) {
      const cleanEmail = normalizeEmail(email);
      if (cleanEmail === ADMIN_CREDENTIALS.email) {
        throw new ClientAuthError(
          'Admin credentials are protected and cannot be reset via public OTP.',
          { statusCode: 403, code: 'ADMIN_PROTECTED' }
        );
      }

      return enqueue(async () => {
        const state = await readStore();
        const user = state.users.find((u) => u.email === cleanEmail);
        if (!user) {
          throw new ClientAuthError(
            'No registered account found with that email address.',
            { statusCode: 404, code: 'USER_NOT_FOUND' }
          );
        }

        const existingPending = state.pendingOtps.find(
          (p) => p.email === cleanEmail && p.purpose === 'reset'
        );
        const now = Date.now();
        if (existingPending && now - existingPending.createdAtMs < resendCooldownMs) {
          const waitSec = Math.ceil(
            (resendCooldownMs - (now - existingPending.createdAtMs)) / 1000
          );
          throw new ClientAuthError(
            `Reset OTP already sent. Please wait ${waitSec}s before retrying.`,
            { statusCode: 429, code: 'OTP_COOLDOWN' }
          );
        }

        const otp = String(crypto.randomInt(100000, 1000000));
        const secret = resolveEffectiveSecret(state);

        const mailResult = await deliverOtpEmail({
          state,
          email: cleanEmail,
          name: user.name,
          purpose: 'reset',
          otp,
        });

        state.pendingOtps = state.pendingOtps.filter(
          (p) => !(p.email === cleanEmail && p.purpose === 'reset')
        );
        state.pendingOtps.push({
          email: cleanEmail,
          purpose: 'reset',
          otpHash: hashOtp(cleanEmail, 'reset', otp, secret),
          attempts: 0,
          createdAtMs: now,
          expiresAtMs: now + otpTtlMs,
        });

        await writeStore(state);

        return {
          ok: true,
          email: cleanEmail,
          expiresInMinutes: Math.round(otpTtlMs / 60000),
          message: `Password reset Email OTP sent via Google Mail to ${cleanEmail}. Check your Inbox or Spam folder.`,
          ...mailResult,
        };
      });
    },

    async resetPasswordWithOtp({ email, otp, newPassword }) {
      const cleanEmail = normalizeEmail(email);
      if (cleanEmail === ADMIN_CREDENTIALS.email) {
        throw new ClientAuthError(
          'Admin credentials cannot be reset via public OTP.',
          { statusCode: 403, code: 'ADMIN_PROTECTED' }
        );
      }
      const cleanOtp = String(otp || '').trim();
      const cleanPassword = validatePassword(newPassword);

      if (!/^\d{6}$/.test(cleanOtp)) {
        throw new ClientAuthError('Please enter the 6-digit verification OTP.', {
          statusCode: 400,
          code: 'INVALID_OTP_FORMAT',
        });
      }

      return enqueue(async () => {
        const state = await readStore();
        const user = state.users.find((u) => u.email === cleanEmail);
        if (!user) {
          throw new ClientAuthError('No registered account found for this email.', {
            statusCode: 404,
            code: 'USER_NOT_FOUND',
          });
        }

        const pending = state.pendingOtps.find(
          (p) => p.email === cleanEmail && p.purpose === 'reset'
        );
        if (!pending) {
          throw new ClientAuthError(
            'No pending password reset OTP found. Please request a fresh OTP.',
            { statusCode: 400, code: 'OTP_NOT_FOUND' }
          );
        }
        if (Date.now() > Number(pending.expiresAtMs)) {
          state.pendingOtps = state.pendingOtps.filter((p) => p !== pending);
          await writeStore(state);
          throw new ClientAuthError('This reset OTP has expired. Please request a new OTP.', {
            statusCode: 400,
            code: 'OTP_EXPIRED',
          });
        }

        const secret = resolveEffectiveSecret(state);
        const expectedHash = hashOtp(cleanEmail, 'reset', cleanOtp, secret);
        if (expectedHash !== pending.otpHash) {
          pending.attempts = Number(pending.attempts || 0) + 1;
          if (pending.attempts >= 5) {
            state.pendingOtps = state.pendingOtps.filter((p) => p !== pending);
          }
          await writeStore(state);
          throw new ClientAuthError('Incorrect reset OTP. Please check your email and try again.', {
            statusCode: 400,
            code: 'INVALID_OTP',
          });
        }

        const nowMs = Date.now();
        const { salt, hash } = hashPassword(cleanPassword);
        user.passwordSalt = salt;
        user.passwordHash = hash;
        markSessionStart(user, nowMs);
        state.pendingOtps = state.pendingOtps.filter((p) => p !== pending);
        await writeStore(state);

        const token = signClientToken(user, secret);
        return {
          ok: true,
          message: 'Password updated successfully! You are now signed in.',
          user: sanitizeClientUser(user, {
            nowMs,
            cachedLastActiveMs: nowMs,
            activeWindowMs,
          }),
          token,
        };
      });
    },

    async authenticateToken(token) {
      if (!token) return null;
      const secret = await resolveAuthSecretFast();
      const decoded = verifyClientToken(token, secret);
      if (!decoded?.sub) return null;
      if (decoded.sub === ADMIN_CREDENTIALS.id && decoded.role === 'admin') {
        return {
          id: ADMIN_CREDENTIALS.id,
          name: ADMIN_CREDENTIALS.name,
          mobile: '—',
          location: ADMIN_CREDENTIALS.location,
          email: ADMIN_CREDENTIALS.email,
          role: 'admin',
          tradingExperience: 'Admin',
          emailVerified: true,
          createdAt: 'System Admin',
          lastLoginAt: new Date(decoded.iat || Date.now()).toISOString(),
        };
      }
      const state = await readStore();
      const user = state.users.find((u) => u.id === decoded.sub);
      if (!user) return null;

      const nowMs = Date.now();
      const loginMs = parseIsoTimestampMs(user.lastLoginAt);
      const logoutMs = parseIsoTimestampMs(user.lastLogoutAt);
      const isLoggedIn =
        user.isLoggedIn !== undefined
          ? Boolean(user.isLoggedIn)
          : Boolean(loginMs && (!logoutMs || logoutMs < loginMs));

      if (isLoggedIn) {
        const cached = activeTouchCache.get(user.id);
        const lastPersistedMs =
          cached?.persistedAtMs ?? parseIsoTimestampMs(user.lastActiveAt) ?? 0;
        activeTouchCache.set(user.id, {
          lastActiveAtMs: nowMs,
          persistedAtMs: lastPersistedMs,
        });

        const shouldPersist =
          !user.lastActiveAt ||
          user.isLoggedIn === undefined ||
          nowMs - lastPersistedMs >= touchPersistIntervalMs;

        if (shouldPersist) {
          await enqueue(async () => {
            const latest = await readStore();
            const target = latest.users.find((u) => u.id === user.id);
            if (!target) return;
            if (target.isLoggedIn === false) return;
            target.lastActiveAt = new Date(nowMs).toISOString();
            if (target.isLoggedIn === undefined) target.isLoggedIn = true;
            await writeStore(latest);
            activeTouchCache.set(user.id, {
              lastActiveAtMs: nowMs,
              persistedAtMs: nowMs,
            });
          });
        }
      }

      return sanitizeClientUser(user, {
        nowMs,
        cachedLastActiveMs: isLoggedIn ? activeTouchCache.get(user.id)?.lastActiveAtMs : null,
        activeWindowMs,
      });
    },

    async recordLogout(userId) {
      if (!userId || userId === ADMIN_CREDENTIALS.id) return null;
      return enqueue(async () => {
        const state = await readStore();
        const user = state.users.find((u) => u.id === userId);
        if (!user) return null;

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const loginMs = parseIsoTimestampMs(user.lastLoginAt);
        const sessionDurationMs = loginMs ? Math.max(0, nowMs - loginMs) : 0;

        user.isLoggedIn = false;
        user.lastLogoutAt = nowIso;
        user.lastActiveAt = nowIso;
        user.lastSessionDurationMs = sessionDurationMs;
        user.totalLoggedInMs = Math.max(0, Number(user.totalLoggedInMs) || 0) + sessionDurationMs;

        activeTouchCache.set(user.id, { lastActiveAtMs: nowMs, persistedAtMs: nowMs });
        await writeStore(state);

        return sanitizeClientUser(user, {
          nowMs,
          cachedLastActiveMs: nowMs,
          activeWindowMs,
        });
      });
    },

    async listClients() {
      const state = await readStore();
      const nowMs = Date.now();
      const statusWeight = { ACTIVE: 3, IDLE: 2, OFFLINE: 1 };
      const clients = [...(state.users || [])]
        .filter((u) => u.email !== ADMIN_CREDENTIALS.email)
        .map((u) =>
          sanitizeClientUser(u, {
            nowMs,
            cachedLastActiveMs: activeTouchCache.get(u.id)?.lastActiveAtMs,
            activeWindowMs,
          })
        )
        .sort((a, b) => {
          const rankDiff = (statusWeight[b.activityStatus] || 0) - (statusWeight[a.activityStatus] || 0);
          if (rankDiff !== 0) return rankDiff;
          const bRecent = parseIsoTimestampMs(b.lastActiveAt || b.lastLoginAt || b.createdAt) || 0;
          const aRecent = parseIsoTimestampMs(a.lastActiveAt || a.lastLoginAt || a.createdAt) || 0;
          return bRecent - aRecent;
        });

      const locations = new Set(
        clients.map((c) => String(c.location || '').trim().toLowerCase()).filter(Boolean)
      );

      return {
        adminEmail: ADMIN_CREDENTIALS.email,
        serverNow: new Date(nowMs).toISOString(),
        activeWindowMinutes: Math.round(activeWindowMs / 60000),
        clients,
        stats: {
          totalClients: clients.length,
          activeNowCount: clients.filter((c) => c.isActive).length,
          idleCount: clients.filter((c) => c.activityStatus === 'IDLE').length,
          offlineCount: clients.filter((c) => c.activityStatus === 'OFFLINE').length,
          beginnerCount: clients.filter((c) => c.tradingExperience === 'Beginner').length,
          experiencedCount: clients.filter((c) => c.tradingExperience === 'Experienced').length,
          uniqueLocations: locations.size,
        },
      };
    },

    async sendNotificationEmail({ to = ADMIN_CREDENTIALS.email, subject, text, html }) {
      const state = await readStore();
      const targetEmail = normalizeEmail(to);
      return deliverOtpEmail({
        state,
        email: targetEmail,
        customSubject: subject,
        customText: text,
        customHtml:
          html ||
          `<pre style="font-family:monospace;white-space:pre-wrap;background:#070d25;color:#e2e8f0;padding:16px;border-radius:10px;">${String(text || '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</pre>`,
      });
    },
  };
}

