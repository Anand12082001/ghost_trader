/**
 * Complete NIFTY 50 Sector Mapping + Macro/Corporate Event Guards for Origin 1 diversification.
 */
export const NIFTY_50_SECTOR_MAP = {
  ADANIENT: 'CONGLOMERATE',
  ADANIPORTS: 'INFRA',
  APOLLOHOSP: 'HEALTHCARE',
  ASIANPAINT: 'CONSUMER',
  AXISBANK: 'FINANCIALS',
  'BAJAJ-AUTO': 'AUTO',
  BAJAJFINSV: 'FINANCIALS',
  BAJFINANCE: 'FINANCIALS',
  BEL: 'DEFENCE',
  BHARTIARTL: 'TELECOM',
  BSE: 'EXCHANGE',
  CIPLA: 'PHARMA',
  COALINDIA: 'ENERGY',
  DRREDDY: 'PHARMA',
  EICHERMOT: 'AUTO',
  ETERNAL: 'CONSUMER',
  GRASIM: 'CEMENT',
  HCLTECH: 'IT',
  HDFCBANK: 'FINANCIALS',
  HDFCLIFE: 'FINANCIALS',
  HINDALCO: 'METALS',
  HINDUNILVR: 'FMCG',
  ICICIBANK: 'FINANCIALS',
  INDIGO: 'AVIATION',
  INFY: 'IT',
  ITC: 'FMCG',
  JIOFIN: 'FINANCIALS',
  JSWSTEEL: 'METALS',
  KOTAKBANK: 'FINANCIALS',
  LT: 'INFRA',
  'M&M': 'AUTO',
  MARUTI: 'AUTO',
  MAXHEALTH: 'HEALTHCARE',
  NESTLEIND: 'FMCG',
  NTPC: 'POWER',
  ONGC: 'ENERGY',
  POWERGRID: 'POWER',
  RELIANCE: 'ENERGY',
  SBILIFE: 'FINANCIALS',
  SBIN: 'FINANCIALS',
  SHRIRAMFIN: 'FINANCIALS',
  SUNPHARMA: 'PHARMA',
  TATACONSUM: 'FMCG',
  TATASTEEL: 'METALS',
  TCS: 'IT',
  TECHM: 'IT',
  TITAN: 'CONSUMER',
  TMPV: 'AUTO',
  TRENT: 'CONSUMER',
  ULTRACEMCO: 'CEMENT',
};

export function getNiftyStockSector(symbol = '') {
  const clean = String(symbol || '')
    .trim()
    .toUpperCase()
    .replace(/^NSE[:_]/, '')
    .replace(/-EQ$/, '');
  return NIFTY_50_SECTOR_MAP[clean] || 'OTHER';
}

const MAJOR_MACRO_EVENT_DATES_IST = new Set([
  // Union Budget / Major known Policy Dates can also be injected via MYVIEW_EVENT_DATES env CSV
  '2026-02-01',
  '2026-04-08',
  '2026-06-05',
  '2026-08-06',
  '2026-10-08',
  '2026-12-04',
  '2027-02-01',
]);

export function checkMajorMacroEventDay(dateKeyIst = '', extraCsv = '') {
  const clean = String(dateKeyIst || '').trim();
  const extraSet = new Set(
    String(extraCsv || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  return Boolean(clean && (MAJOR_MACRO_EVENT_DATES_IST.has(clean) || extraSet.has(clean)));
}

const STOCK_CORPORATE_EVENT_RE =
  /\b(Q[1-4]\s*RESULTS?|QUARTERLY\s*RESULTS?|EARNINGS\s*(?:TODAY|CALL|RELEASE)|EX-DATE|EX-DIVIDEND|RECORD\s*DATE|STOCK\s*SPLIT|BONUS\s*ISSUE|AGM|BOARD\s*MEETING\s*TO\s*CONSIDER\s*(?:DIVIDEND|RESULTS))\b/i;

export const INDEX_EXPIRY_SCHEDULE = {
  NIFTY: {
    exchange: 'NSE',
    hasWeekly: true,
    expiryWeekday: 'Tuesday',
    scheduleNote: 'Weekly & Monthly (Tuesday)',
    targetDeltaBand: [0.28, 0.65],
    expiryRollDte: 0.35,
  },
  BANKNIFTY: {
    exchange: 'NSE',
    hasWeekly: false,
    expiryWeekday: 'Tuesday',
    scheduleNote: 'Monthly Only (Weekly Discontinued · Tuesday)',
    targetDeltaBand: [0.30, 0.68],
    expiryRollDte: 0.5,
  },
  SENSEX: {
    exchange: 'BSE',
    hasWeekly: true,
    expiryWeekday: 'Thursday',
    scheduleNote: 'Weekly & Monthly (Thursday)',
    targetDeltaBand: [0.28, 0.65],
    expiryRollDte: 0.35,
  },
};

export function detectCorporateEventRisk(headlines = []) {
  for (const h of Array.isArray(headlines) ? headlines : []) {
    const title = String(h?.title || h || '');
    if (STOCK_CORPORATE_EVENT_RE.test(title)) {
      return { hasEventRisk: true, headline: title.slice(0, 120) };
    }
  }
  return { hasEventRisk: false, headline: null };
}
