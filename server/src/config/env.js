import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '../..');

dotenv.config({ path: path.join(serverRoot, '.env') });

const isVercelRuntime = Boolean(
  process.env.VERCEL || process.env.VERCEL_ENV || process.env.NOW_REGION
);

// Vercel's /var/task bundle is read-only; default local cache files to writable /tmp while MongoDB stores durable state
const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : isVercelRuntime
    ? path.join(os.tmpdir(), 'ghost-trader-data')
    : path.join(serverRoot, 'data');

export function normalizeOriginUrl(raw = '') {
  const val = String(raw || '').trim().replace(/\/+$/, '');
  if (!val) return '';
  if (/^https?:\/\//i.test(val)) return val;
  return `https://${val}`;
}

export function parseAllowedOrigins(rawOrigin = 'http://localhost:5173', extraOrigins = []) {
  const combined = [
    ...String(rawOrigin || '').split(','),
    ...(Array.isArray(extraOrigins) ? extraOrigins : [extraOrigins]),
  ]
    .map((item) => String(item || '').trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return [...new Set(combined)];
}

/**
 * Matches exact configured origins as well as Netlify deploy-preview/permalink subdomains
 * and localhost/127.0.0.1 variants when a matching host is configured.
 */
export function isOriginAllowed(origin, allowedOrigins = []) {
  if (!origin) return true;
  const normalizedOrigin = String(origin).trim().replace(/\/+$/, '');
  if (!normalizedOrigin) return false;
  if (allowedOrigins.includes('*') || allowedOrigins.includes(normalizedOrigin)) {
    return true;
  }

  let reqUrl;
  try {
    reqUrl = new URL(normalizedOrigin);
  } catch {
    return false;
  }

  for (const allowed of allowedOrigins) {
    if (!allowed || allowed === '*') continue;
    let allowedUrl;
    try {
      allowedUrl = new URL(allowed);
    } catch {
      continue;
    }

    const reqHost = reqUrl.hostname.toLowerCase();
    const allowedHost = allowedUrl.hostname.toLowerCase();

    // Allow http:// or https:// and preview/permalink subdomains (--site.netlify.app) for Netlify sites
    if (
      allowedHost.endsWith('.netlify.app') &&
      (reqHost === allowedHost || reqHost.endsWith(`--${allowedHost}`))
    ) {
      return true;
    }

    // Allow Vercel preview deployment URLs belonging to the same configured *.vercel.app project
    if (allowedHost.endsWith('.vercel.app')) {
      const projectPrefix = allowedHost.replace(/\.vercel\.app$/i, '');
      if (
        reqHost === allowedHost ||
        (reqHost.endsWith('.vercel.app') && reqHost.startsWith(`${projectPrefix}-`))
      ) {
        return true;
      }
    }

    // Allow localhost / 127.0.0.1 interchangeably across dev ports when a local origin is configured
    if (
      (allowedHost === 'localhost' || allowedHost === '127.0.0.1') &&
      (reqHost === 'localhost' || reqHost === '127.0.0.1')
    ) {
      return true;
    }
  }

  return false;
}

const rawClientOrigin = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const clientOrigins = parseAllowedOrigins(rawClientOrigin, [
  process.env.CORS_ALLOWED_ORIGINS || '',
  process.env.RENDER_EXTERNAL_URL || '',
  normalizeOriginUrl(process.env.VERCEL_URL),
  normalizeOriginUrl(process.env.VERCEL_BRANCH_URL),
  normalizeOriginUrl(process.env.VERCEL_PROJECT_PRODUCTION_URL),
]);

export const config = {
  isProd: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT) || 5000,
  clientOrigin: clientOrigins[0] || 'http://localhost:5173',
  clientOrigins,
  dataDir,
  vercel: {
    isVercel: isVercelRuntime,
    url: normalizeOriginUrl(process.env.VERCEL_URL),
    branchUrl: normalizeOriginUrl(process.env.VERCEL_BRANCH_URL),
    productionUrl: normalizeOriginUrl(process.env.VERCEL_PROJECT_PRODUCTION_URL),
    cronSecret: (process.env.CRON_SECRET || '').trim(),
  },
  growwBaseUrl: process.env.GROWW_BASE_URL || 'https://api.groww.in/v1',
  growwApiVersion: process.env.GROWW_API_VERSION || '1.0',
  mongoUri: (process.env.MONGO_URI || process.env.MONGODB_URI || '').trim(),
  mongoDbName: (process.env.MONGO_DB_NAME || 'ghost_trader').trim(),
  sheet: {
    deploymentId: process.env.SHEET_DEPLOYMENT_ID || '',
    webUrl: process.env.SHEET_WEB_URL || '',
    dataFile: path.join(dataDir, 'sheet-data.json'),
  },
  initialAuth: {
    mode: process.env.GROWW_AUTH_MODE || 'totp',
    apiKey: process.env.GROWW_API_KEY || '',
    apiSecret: process.env.GROWW_API_SECRET || '',
    accessToken: process.env.GROWW_ACCESS_TOKEN || '',
  },
  ai: {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    model: process.env.AI_MODEL || '',
  },
  clientAuth: {
    dataFile: path.join(dataDir, 'client-users.json'),
    secret: process.env.CLIENT_AUTH_SECRET || '',
    tokenTtlMs: Number(process.env.CLIENT_TOKEN_TTL_MS) || 7 * 24 * 60 * 60 * 1000,
  },
  mail: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT) || 465,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : true,
    user: process.env.GMAIL_USER || process.env.SMTP_USER || '',
    pass: (process.env.GMAIL_APP_PASSWORD || process.env.SMTP_PASS || '').replace(/\s+/g, ''),
    from:
      process.env.MAIL_FROM ||
      process.env.GMAIL_USER ||
      process.env.SMTP_USER ||
      '',
    webhookUrl: (process.env.MAIL_WEBHOOK_URL || '').trim(),
    webhookSecret: (process.env.MAIL_WEBHOOK_SECRET || '').trim(),
    brevoApiKey: (process.env.BREVO_API_KEY || '').trim(),
    resendApiKey: (process.env.RESEND_API_KEY || '').trim(),
  },
  telegram: {
    botToken: (process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    chatId: (process.env.TELEGRAM_CHAT_ID || '').trim(),
    enabled: Boolean(
      (process.env.TELEGRAM_BOT_TOKEN || '').trim() &&
        (process.env.TELEGRAM_CHAT_ID || '').trim()
    ),
  },
  myView: {
    dailyMaxLossInr: Number(process.env.MYVIEW_DAILY_MAX_LOSS_INR ?? -10000),
    eventDatesCsv: (process.env.MYVIEW_EVENT_DATES || '').trim(),
  },
  features: {
    gannNifty500Paused: process.env.PAUSE_GANN_NIFTY500 ? process.env.PAUSE_GANN_NIFTY500 !== 'false' : true,
    exclusiveNiftyPaused: process.env.PAUSE_EXCLUSIVE_NIFTY ? process.env.PAUSE_EXCLUSIVE_NIFTY !== 'false' : true,
    scannerIncludeMcx: process.env.SCANNER_INCLUDE_MCX === 'true',
  },
};

