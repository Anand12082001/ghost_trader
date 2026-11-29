import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '../..');

dotenv.config({ path: path.join(serverRoot, '.env') });

export const config = {
  port: Number(process.env.PORT) || 5000,
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  growwBaseUrl: process.env.GROWW_BASE_URL || 'https://api.groww.in/v1',
  growwApiVersion: process.env.GROWW_API_VERSION || '1.0',
  mongoUri: process.env.MONGO_URI || '',
  sheet: {
    deploymentId: process.env.SHEET_DEPLOYMENT_ID || '',
    webUrl: process.env.SHEET_WEB_URL || '',
    dataFile: path.join(serverRoot, 'data', 'sheet-data.json'),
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
    dataFile: path.join(serverRoot, 'data', 'client-users.json'),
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
  },
};

