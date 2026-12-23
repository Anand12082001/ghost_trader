import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config/env.js';
import { NIFTY_50_UNIVERSE } from '../config/niftyUniverse.js';
import { NIFTY_100_SYMBOLS } from '../config/nifty100Universe.js';
import { NIFTY_500_SYMBOLS } from '../config/nifty500Universe.js';
import { extractEntitiesViaLlm } from './aiAssistantClient.js';
import { getIstClock } from './historyService.js';
import { mongoStore } from './mongoStore.js';

export const DEFAULT_INSTRUMENT_MASTER_FILE = path.join(config.dataDir, 'instrument-master-cache.json');
export const GROWW_INSTRUMENTS_CSV_URL = 'https://growwapi-assets.groww.in/instruments/instrument.csv';
const INSTRUMENT_MASTER_TTL_MS = 24 * 60 * 60 * 1000;

export const INDEX_SHORTCUTS = {
  NIFTY: { symbol: 'NIFTY', label: 'NIFTY 50', exchange: 'NSE', segment: 'CASH', isIndex: true, publicSlug: 'nifty' },
  NIFTY50: { symbol: 'NIFTY', label: 'NIFTY 50', exchange: 'NSE', segment: 'CASH', isIndex: true, publicSlug: 'nifty' },
  'NIFTY 50': { symbol: 'NIFTY', label: 'NIFTY 50', exchange: 'NSE', segment: 'CASH', isIndex: true, publicSlug: 'nifty' },
  BANKNIFTY: { symbol: 'BANKNIFTY', label: 'BANK NIFTY', exchange: 'NSE', segment: 'CASH', isIndex: true, publicSlug: 'nifty-bank' },
  'BANK NIFTY': { symbol: 'BANKNIFTY', label: 'BANK NIFTY', exchange: 'NSE', segment: 'CASH', isIndex: true, publicSlug: 'nifty-bank' },
  NIFTYBANK: { symbol: 'BANKNIFTY', label: 'BANK NIFTY', exchange: 'NSE', segment: 'CASH', isIndex: true, publicSlug: 'nifty-bank' },
  SENSEX: { symbol: 'SENSEX', label: 'BSE SENSEX', exchange: 'BSE', segment: 'CASH', isIndex: true, publicSlug: 'sp-bse-sensex' },
  'BSE SENSEX': { symbol: 'SENSEX', label: 'BSE SENSEX', exchange: 'BSE', segment: 'CASH', isIndex: true, publicSlug: 'sp-bse-sensex' },
  FINNIFTY: { symbol: 'FINNIFTY', label: 'FINNIFTY', exchange: 'NSE', segment: 'CASH', isIndex: true, publicSlug: 'nifty-financial-services' },
};

export const CORPORATE_ALIASES = {
  ZOMATO: { symbol: 'ETERNAL', label: 'Eternal (formerly Zomato)' },
  'ZOMATO LTD': { symbol: 'ETERNAL', label: 'Eternal (formerly Zomato)' },
  TATAMOTORS: { symbol: 'TMPV', label: 'Tata Motors Passenger Vehicles (TMPV)' },
  'TATA MOTORS': { symbol: 'TMPV', label: 'Tata Motors Passenger Vehicles (TMPV)' },
  TMCV: { symbol: 'TMPV', label: 'Tata Motors Passenger Vehicles (TMPV)' },
  'HDFC BANK': { symbol: 'HDFCBANK', label: 'HDFC Bank' },
  'ICICI BANK': { symbol: 'ICICIBANK', label: 'ICICI Bank' },
  'AXIS BANK': { symbol: 'AXISBANK', label: 'Axis Bank' },
  'KOTAK BANK': { symbol: 'KOTAKBANK', label: 'Kotak Mahindra Bank' },
  'KOTAK MAHINDRA': { symbol: 'KOTAKBANK', label: 'Kotak Mahindra Bank' },
  'STATE BANK': { symbol: 'SBIN', label: 'State Bank of India' },
  SBI: { symbol: 'SBIN', label: 'State Bank of India' },
  'BAJAJ AUTO': { symbol: 'BAJAJ-AUTO', label: 'Bajaj Auto' },
  AIRTEL: { symbol: 'BHARTIARTL', label: 'Bharti Airtel' },
  'BHARTI AIRTEL': { symbol: 'BHARTIARTL', label: 'Bharti Airtel' },
  INFOSYS: { symbol: 'INFY', label: 'Infosys' },
  'ASIAN PAINTS': { symbol: 'ASIANPAINT', label: 'Asian Paints' },
  'SUN PHARMA': { symbol: 'SUNPHARMA', label: 'Sun Pharmaceutical' },
  'TATA STEEL': { symbol: 'TATASTEEL', label: 'Tata Steel' },
  'JSW STEEL': { symbol: 'JSWSTEEL', label: 'JSW Steel' },
  'TATA POWER': { symbol: 'TATAPOWER', label: 'Tata Power' },
  'TATA CONSUMER': { symbol: 'TATACONSUM', label: 'Tata Consumer Products' },
  ULTRATECH: { symbol: 'ULTRACEMCO', label: 'UltraTech Cement' },
  'ULTRATECH CEMENT': { symbol: 'ULTRACEMCO', label: 'UltraTech Cement' },
  MAHINDRA: { symbol: 'M&M', label: 'Mahindra & Mahindra' },
  'L&T': { symbol: 'LT', label: 'Larsen & Toubro' },
  LARSEN: { symbol: 'LT', label: 'Larsen & Toubro' },
  'BLUE STAR': { symbol: 'BLUESTARCO', label: 'Blue Star Ltd' },
  BLUESTAR: { symbol: 'BLUESTARCO', label: 'Blue Star Ltd' },
  VOLTAS: { symbol: 'VOLTAS', label: 'Voltas Ltd' },
  HAVELLS: { symbol: 'HAVELLS', label: 'Havells India Ltd' },
  RELIANCE: { symbol: 'RELIANCE', label: 'Reliance Industries' },
};

export const MCX_COMMODITY_CATALOG = [
  {
    root: 'GOLDM',
    label: 'Gold Mini (MCX)',
    yahooProxy: 'GC=F',
    category: 'BULLION',
    sessionType: 'NON_AGRI',
    aliases: ['GOLDM', 'GOLD MINI', 'GOLD-MINI', 'GOLDM FUT', 'GOLDM MCX'],
    nseProxies: ['GOLDBEES', 'HDFCGOLD'],
  },
  {
    root: 'GOLDPETAL',
    label: 'Gold Petal (MCX)',
    yahooProxy: 'GC=F',
    category: 'BULLION',
    sessionType: 'NON_AGRI',
    aliases: ['GOLDPETAL', 'GOLD PETAL'],
    nseProxies: ['GOLDBEES'],
  },
  {
    root: 'GOLDGUINEA',
    label: 'Gold Guinea (MCX)',
    yahooProxy: 'GC=F',
    category: 'BULLION',
    sessionType: 'NON_AGRI',
    aliases: ['GOLDGUINEA', 'GOLD GUINEA'],
    nseProxies: ['GOLDBEES'],
  },
  {
    root: 'GOLDTEN',
    label: 'Gold Ten (MCX)',
    yahooProxy: 'GC=F',
    category: 'BULLION',
    sessionType: 'NON_AGRI',
    aliases: ['GOLDTEN', 'GOLD TEN'],
    nseProxies: ['GOLDBEES'],
  },
  {
    root: 'GOLD',
    label: 'Gold Standard (MCX)',
    yahooProxy: 'GC=F',
    category: 'BULLION',
    sessionType: 'NON_AGRI',
    aliases: ['GOLD', 'GOLD MCX', 'GOLD FUT', 'GOLD FUTURE', 'SONA', 'MCX GOLD'],
    nseProxies: ['GOLDBEES', 'HDFCGOLD'],
  },
  {
    root: 'SILVERM',
    label: 'Silver Mini (MCX)',
    yahooProxy: 'SI=F',
    category: 'BULLION',
    sessionType: 'NON_AGRI',
    aliases: ['SILVERM', 'SILVER MINI', 'SILVER-MINI', 'SILVER MINI LOT SIZE'],
    nseProxies: ['SILVERBEES', 'HINDZINC'],
  },
  {
    root: 'SILVERMIC',
    label: 'Silver Micro (MCX)',
    yahooProxy: 'SI=F',
    category: 'BULLION',
    sessionType: 'NON_AGRI',
    aliases: ['SILVERMIC', 'SILVER MICRO'],
    nseProxies: ['SILVERBEES'],
  },
  {
    root: 'SILVER',
    label: 'Silver Standard (MCX)',
    yahooProxy: 'SI=F',
    category: 'BULLION',
    sessionType: 'NON_AGRI',
    aliases: ['SILVER', 'SILVER MCX', 'SILVER FUT', 'SILVER FUTURE', 'CHANDI', 'MCX SILVER'],
    nseProxies: ['SILVERBEES', 'HINDZINC'],
  },
  {
    root: 'CRUDEOILM',
    label: 'Crude Oil Mini (MCX)',
    yahooProxy: 'CL=F',
    category: 'ENERGY',
    sessionType: 'NON_AGRI',
    aliases: ['CRUDEOILM', 'CRUDE OIL MINI', 'CRUDE MINI'],
    nseProxies: ['ONGC', 'RELIANCE'],
  },
  {
    root: 'CRUDEOIL',
    label: 'Crude Oil (MCX)',
    yahooProxy: 'CL=F',
    category: 'ENERGY',
    sessionType: 'NON_AGRI',
    aliases: ['CRUDEOIL', 'CRUDE OIL', 'CRUDE', 'CRUDE OIL FUTURE', 'CRUDE MCX', 'MCX CRUDE'],
    nseProxies: ['ONGC', 'OIL', 'RELIANCE'],
  },
  {
    root: 'NATGASMINI',
    label: 'Natural Gas Mini (MCX)',
    yahooProxy: 'NG=F',
    category: 'ENERGY',
    sessionType: 'NON_AGRI',
    aliases: ['NATGASMINI', 'NATURAL GAS MINI', 'NAT GAS MINI'],
    nseProxies: ['GAIL', 'IGL'],
  },
  {
    root: 'NATURALGAS',
    label: 'Natural Gas (MCX)',
    yahooProxy: 'NG=F',
    category: 'ENERGY',
    sessionType: 'NON_AGRI',
    aliases: ['NATURALGAS', 'NATURAL GAS', 'NAT GAS', 'NATGAS', 'NATURAL GAS FUTURE'],
    nseProxies: ['GAIL', 'GUJGASLTD', 'IGL'],
  },
  {
    root: 'COPPER',
    label: 'Copper (MCX)',
    yahooProxy: 'HG=F',
    category: 'BASE_METAL',
    sessionType: 'NON_AGRI',
    aliases: ['COPPER', 'MCX COPPER', 'COPPER FUT'],
    nseProxies: ['HINDCOPPER', 'VEDL'],
  },
  {
    root: 'ZINC',
    label: 'Zinc (MCX)',
    yahooProxy: 'ZNC=F',
    category: 'BASE_METAL',
    sessionType: 'NON_AGRI',
    aliases: ['ZINC', 'ZINCMINI', 'ZINC MINI', 'MCX ZINC'],
    nseProxies: ['HINDZINC', 'VEDL'],
  },
  {
    root: 'ALUMINIUM',
    label: 'Aluminium (MCX)',
    yahooProxy: 'ALI=F',
    category: 'BASE_METAL',
    sessionType: 'NON_AGRI',
    aliases: ['ALUMINIUM', 'ALUMINUM', 'ALUMINI', 'MCX ALUMINIUM'],
    nseProxies: ['HINDALCO', 'NATIONALUM'],
  },
  {
    root: 'LEAD',
    label: 'Lead (MCX)',
    yahooProxy: null,
    category: 'BASE_METAL',
    sessionType: 'NON_AGRI',
    aliases: ['LEAD', 'LEADMINI', 'MCX LEAD'],
    nseProxies: ['VEDL', 'HINDZINC'],
  },
  {
    root: 'MENTHAOIL',
    label: 'Mentha Oil (MCX)',
    yahooProxy: null,
    category: 'AGRI',
    sessionType: 'AGRI',
    aliases: ['MENTHAOIL', 'MENTHA OIL', 'MENTHA'],
    nseProxies: [],
  },
  {
    root: 'COTTON',
    label: 'Cotton Candy / Cotton (MCX)',
    yahooProxy: 'CT=F',
    category: 'AGRI',
    sessionType: 'AGRI',
    aliases: ['COTTON', 'COTTONCNDY', 'MCX COTTON'],
    nseProxies: ['WELSPUNLIV', 'TRIDENT'],
  },
];

// Comprehensive English + Hinglish stopwords stripped cleanly before symbol matching
export const CONVERSATIONAL_STOPWORDS = new Set([
  'A', 'ABOUT', 'ALL', 'AN', 'AND', 'ANY', 'ARE', 'AS', 'AT', 'BE', 'BEEN', 'BEST', 'BETWEEN', 'BOTH', 'BRO', 'BUDDY',
  'BUY', 'BY', 'CAN', 'CANNOT', 'CALL', 'CALLS', 'CE', 'CHAIN', 'CHART', 'CHARTS', 'CHECK', 'CLOSE', 'CMP',
  'COMPARE', 'CONTRACT', 'CONTRACTS', 'COULD', 'CURRENT', 'DAILY', 'DATA', 'DATE', 'DAY', 'DEFINE', 'DELIVERY',
  'DETAIL', 'DETAILED', 'DETAILS', 'DID', 'DO', 'DOES', 'DONE', 'DOWN', 'EACH', 'ELABORATE', 'EMA', 'ENTER',
  'ENTRY', 'EQUITY', 'EQUITIES', 'EVEN', 'EVENT', 'EVENTS', 'EXIT', 'EXPLAIN', 'EXPIRY', 'FEATURES', 'FEW',
  'FIND', 'FIVE', 'FOR', 'FOUR', 'FROM', 'FUNDAMENTAL', 'FUNDAMENTALS', 'FUNDAMENTALLY', 'FUT', 'FUTURE',
  'FUTURES', 'GAIN', 'GAINER', 'GAINERS', 'GET', 'GIVE', 'GOOD', 'BAD', 'GOT', 'GREAT', 'HAD', 'HAS', 'HAVE',
  'HELLO', 'HELP', 'HERE', 'HEY', 'HI', 'HIGH', 'HISTORY', 'HOLD', 'HOUR', 'HOURLY', 'HOW', 'IDEA', 'IDEAS',
  'IF', 'IN', 'INDICATOR', 'INDICATORS', 'INFO', 'INSIDE', 'INTEREST', 'INTO', 'INTRADAY', 'IS', 'IT', 'ITS',
  'JAANU', 'JUST', 'LEVEL', 'LEVELS', 'LIKE', 'LIST', 'LIVE', 'LONG', 'LOOK', 'LOOKING', 'LOSER', 'LOSERS',
  'LOSS', 'LOT', 'LOTS', 'LOW', 'LTP', 'MACD', 'MANY', 'MARKET', 'MAX', 'MAY', 'MCX', 'ME', 'MEANING',
  'MIGHT', 'MIN', 'MINUTE', 'MINUTES', 'MORE', 'MOST', 'MTF', 'MUCH', 'MUST', 'MY', 'NAME', 'NAMES', 'NEAR',
  'NEED', 'NEWS', 'NEXT', 'NICE', 'NO', 'NOT', 'NOW', 'OF', 'OI', 'OK', 'OKAY', 'ON', 'ONE', 'ONLY', 'OPEN',
  'OPTION', 'OPTIONS', 'OR', 'OUR', 'OUT', 'OVERVIEW', 'PAIN', 'PATTERN', 'PATTERNS', 'PCR', 'PE', 'PEER',
  'PEERS', 'PERCENT', 'PICK', 'PICKS', 'PIVOT', 'PIVOTS', 'PLEASE', 'PLS', 'PLZ', 'PRICE', 'PRICES', 'PROFIT',
  'PUT', 'PUTS', 'QTY', 'QUANTITY', 'QUERY', 'RATE', 'REALLY', 'RECOMMEND', 'REPORT', 'RESISTANCE', 'RESULTS',
  'REWARD', 'RIGHT', 'RISK', 'RSI', 'SETUP', 'SETUPS', 'SHALL', 'SHARE', 'SHARES', 'SHORT', 'SHOULD', 'SHOW',
  'SIMPLIFY', 'SIR', 'SIZE', 'SL', 'SO', 'SOME', 'STATUS', 'STOCK', 'STOCKS', 'STOPLOSS', 'STRONG', 'STRUCTURE',
  'SUGGEST', 'SUGGESTION', 'SUMMARIZE', 'SUMMARY', 'SUPERTREND', 'SUPPORT', 'SWING', 'TARGET', 'TARGETS',
  'TECHNICAL', 'TECHNICALS', 'TELL', 'TGT', 'THANK', 'THANKS', 'THAT', 'THE', 'THEIR', 'THEM', 'THEN', 'THERE',
  'THESE', 'THEY', 'THINK', 'THIS', 'THOSE', 'THREE', 'TIME', 'TIMEFRAME', 'TIMEFRAMES', 'TIP', 'TIPS', 'TLDR',
  'TO', 'TODAY', 'TOMORROW', 'TOP', 'TRADE', 'TRADES', 'TRADING', 'TREND', 'TRENDING', 'TWO', 'UP', 'UPDATE',
  'USE', 'USING', 'VALUE', 'VERSUS', 'VIEW', 'VS', 'VWAP', 'WANT', 'WAS', 'WEEK', 'WEEKLY', 'WERE', 'WHAT',
  'WHEN', 'WHERE', 'WHETHER', 'WHICH', 'WHO', 'WHY', 'WILL', 'WITH', 'WOULD', 'YAAR', 'YES', 'YESTERDAY',
  'YOU', 'YOUR', '1H', '15M', '5M', '1D', '1W', '30M', 'ANALYSE', 'ANALYZE', 'ANALYSIS', 'NSE', 'BSE',
  'ALERT', 'SET', 'FINANCIAL', 'FINANCIALS', 'CORPORATE', 'ACTION', 'ACTIONS', 'EARNINGS', 'REVENUE',
  'QUARTER', 'QUARTERLY', 'ANNUAL', 'DEBT', 'ROE', 'ROCE', 'PLEDGE', 'PROMOTER', 'PROMOTERS', 'FII', 'DII',
  'DIVIDEND', 'BONUS', 'SPLIT', 'BUYBACK', 'ANNOUNCEMENT', 'UPCOMING', 'SECTOR', 'INDUSTRY', 'VALUATION',
  'CATALYST', 'CATALYSTS', 'SCENARIO', 'SCENARIOS', 'HINGLISH', 'ENGLISH', 'CAPITAL', 'CANDLE', 'CANDLES',
  'CANDLESTICK', 'CANDLESTICKS', 'HEADLINE', 'HEADLINES', 'BOLLINGER', 'RATIO', 'DOJI', 'ENGULFING', 'HAMMER',
  'THETA', 'DELTA', 'GAMMA', 'VEGA', 'DECAY', 'GREEKS', 'IV', 'CRUSH', 'TRENDS', 'BUILDUP', 'UNWINDING', 'COVERING',
  'GAP', 'GAPUP', 'GAPDOWN', 'UNFILLED', 'VIX', 'INDIA', 'TRAIL', 'TRAILING', 'SENTIMENT', 'PULSE', 'OVERALL',
  'SIGNAL', 'SIGNALS', 'WATCHLIST', 'PORTFOLIO', 'POSITION', 'POSITIONS', 'SIZING', 'BREAKOUT', 'BREAKDOWN',
  'REVERSAL', 'CONTINUATION', 'CONSOLIDATION', 'VOLUME', 'AVERAGE', 'ATR', 'ADX', 'CPR', 'PDH', 'PDL', 'OHLC',
  'BIAS', 'BIASES', 'WEIGHTED', 'WEIGHTAGE', 'GANN', 'SQUARE', 'STRADDLE', 'SPREAD', 'CAMARILLA',
  'SMC', 'SMART', 'MONEY', 'CONCEPT', 'CONCEPTS', 'BOS', 'CHOCH', 'FVG', 'OB', 'ORDER', 'BLOCK', 'BLOCKS',
  'LIQUIDITY', 'SWEEP', 'SWEEPS', 'IMBALANCE', 'FAIR', 'PREMIUM', 'DISCOUNT', 'EQUILIBRIUM', 'BSL', 'SSL',
  'BAND', 'BANDS', 'KELTNER', 'CHANNEL', 'CROSSOVER', 'EXPONENTIAL', 'MOVING', 'RELATIVE', 'STRENGTH', 'STOCHASTIC',
  // Hinglish / Hindi-Romanized conversational tokens
  'KA', 'KI', 'KE', 'KO', 'KYA', 'KAISA', 'KAISI', 'KAISE', 'HAI', 'HAIN', 'HO', 'HOGA', 'HOGI', 'SCENE',
  'BATAO', 'BATA', 'BATAIYE', 'BATANA', 'LENA', 'LIYA', 'LE', 'LO', 'CHAHIYE', 'CHAIYE', 'KHARIDU', 'KHARIDNA',
  'BECHU', 'BECHNA', 'ISKA', 'ISKI', 'ISKE', 'YE', 'YEH', 'WO', 'WOH', 'ABHI', 'AUR', 'WALA', 'WALI', 'WALE',
  'MEIN', 'PE', 'PAR', 'SE', 'TAK', 'LAG', 'RAHA', 'RAHI', 'KAR', 'KARU', 'KARNA', 'KYU', 'KYUN', 'SAMJHAO',
  'KITNA', 'KITNI', 'KITNE', 'ACHHA', 'ACHA', 'THEEK', 'THIK', 'SAHI', 'GALAT', 'BADA', 'CHHOTA', 'NAYA',
]);

const HINGLISH_MARKERS =
  /\b(KAISA|KAISI|KAISE|KYA|HAI|HAIN|LENA|CHAHIYE|CHAIYE|KHARIDU|BECHU|BATAO|BATA|BATAIYE|ISKA|ISKI|ISKE|SCENE|KA\s+TREND|KA\s+PRICE|KI\s+NEWS|SAMJHAO|KHOLNA|KARU|MEIN)\b/i;

export function detectUserLanguage(text = '') {
  return HINGLISH_MARKERS.test(String(text || '')) ? 'hinglish' : 'en';
}

export function normalizeCompanyText(str = '') {
  return String(str || '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9\s-]/g, ' ')
    .replace(/\b(LIMITED|LTD|PVT|PRIVATE|INDIA|INDIAN|INDUSTRIES|INDS|ENTERPRISES|CORPORATION|CORP|COMPANY|CO|INC|PLC)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function collapseRepeatedLetters(str = '') {
  return String(str || '')
    .toUpperCase()
    .replace(/([A-Z])\1+/g, '$1')
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Optimal string alignment / Damerau-Levenshtein distance supporting adjacent transpositions cleanly.
 */
export function damerauLevenshtein(aRaw = '', bRaw = '') {
  const a = String(aRaw || '');
  const b = String(bRaw || '');
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

export function computeFuzzySimilarity(queryText = '', candidateSymbol = '', candidateName = '') {
  const qNorm = normalizeCompanyText(queryText).replace(/\s+/g, '');
  const qWords = normalizeCompanyText(queryText).split(/\s+/).filter(Boolean);
  const symClean = String(candidateSymbol || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const nameClean = normalizeCompanyText(candidateName).replace(/\s+/g, '');
  const nameWords = normalizeCompanyText(candidateName).split(/\s+/).filter(Boolean);

  if (!qNorm || (!symClean && !nameClean)) return 0;
  if (qNorm === symClean) return 0.99;
  if (qNorm === nameClean) return 0.96;

  // Check exact multi-word prefix on company name ("blue star" -> "Blue Star Ltd")
  if (qWords.length >= 1 && nameWords.length >= qWords.length) {
    const joinedPrefix = nameWords.slice(0, qWords.length).join('');
    if (joinedPrefix === qNorm) {
      // Exact full-word match scores slightly higher than generic prefix (e.g. "TATA" matches many companies)
      return nameWords.length === qWords.length ? 0.95 : 0.89;
    }
  }

  // Collapsed repeated letters ("voltaas" -> "VOLTAS")
  const qCollapsed = collapseRepeatedLetters(qNorm);
  const symCollapsed = collapseRepeatedLetters(symClean);
  const nameCollapsed = collapseRepeatedLetters(nameClean);
  if (qCollapsed && qCollapsed === symCollapsed) return 0.93;
  if (qCollapsed && qCollapsed === nameCollapsed) return 0.91;

  const symDist = symClean ? damerauLevenshtein(qNorm, symClean) : 99;
  const symSim = symClean ? 1 - symDist / Math.max(qNorm.length, symClean.length, 1) : 0;

  const nameCompareTarget = qWords.length === 1 && nameWords[0] ? nameWords[0] : nameClean;
  const nameDist = nameCompareTarget ? damerauLevenshtein(qNorm, nameCompareTarget) : 99;
  const nameSim = nameCompareTarget ? 1 - nameDist / Math.max(qNorm.length, nameCompareTarget.length, 1) : 0;

  const colDist = qCollapsed && symCollapsed ? damerauLevenshtein(qCollapsed, symCollapsed) : 99;
  const colSim = colDist === 0 ? 0.92 : qCollapsed && symCollapsed ? (1 - colDist / Math.max(qCollapsed.length, symCollapsed.length, 1)) * 0.95 : 0;

  let containsBonus = 0;
  if (qNorm.length >= 3 && (symClean.startsWith(qNorm) || nameWords[0]?.startsWith(qNorm))) {
    containsBonus = 0.04;
  }

  return Number(Math.min(0.97, Math.max(symSim, nameSim, colSim) + containsBonus).toFixed(4));
}

function splitCsvRow(line) {
  const fields = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

/**
 * Parses Groww instrument.csv into compact fast lookup tables for NSE/BSE equities, F&O lots, and MCX futures.
 */
export function parseInstrumentCsv(csvText = '', todayIst = getIstClock().dateKey) {
  const lines = String(csvText || '').split(/\r?\n/);
  if (lines.length < 2) return null;

  const header = splitCsvRow(lines[0]).map((h) => h.trim().toLowerCase());
  const idx = (col) => header.indexOf(col);
  const cEx = idx('exchange');
  const cTok = idx('exchange_token');
  const cSym = idx('trading_symbol');
  const cGroww = idx('groww_symbol');
  const cName = idx('name');
  const cType = idx('instrument_type');
  const cSeg = idx('segment');
  const cIsin = idx('isin');
  const cUnd = idx('underlying_symbol');
  const cExp = idx('expiry_date');
  const cLot = idx('lot_size');
  const cTick = idx('tick_size');

  if (cEx < 0 || cSym < 0 || cSeg < 0) return null;

  const equityMap = new Map();
  const fnoLots = {};
  const mcxFutures = [];

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw || !raw.trim()) continue;
    const cols = splitCsvRow(raw);
    const exchange = String(cols[cEx] || '').trim().toUpperCase();
    const segment = String(cols[cSeg] || '').trim().toUpperCase();
    const instType = String(cols[cType] || '').trim().toUpperCase();
    const tradingSymbol = String(cols[cSym] || '').trim().toUpperCase();
    const growwSymbol = String(cols[cGroww] || '').trim();
    const name = String(cols[cName] || '').trim();
    const isin = String(cols[cIsin] || '').trim().toUpperCase();
    const underlying = String(cols[cUnd] || '').trim().toUpperCase();
    const expiryDate = String(cols[cExp] || '').trim();
    const lotSize = Number(cols[cLot] || 1) || 1;
    const tickSize = Number(cols[cTick] || 0.05) || 0.05;
    const exchangeToken = String(cols[cTok] || '').trim();

    if (!tradingSymbol) continue;

    if (
      (exchange === 'NSE' || exchange === 'BSE') &&
      segment === 'CASH' &&
      (instType === 'EQ' || instType === 'BE' || instType === 'SM' || instType === 'ST' || instType === '')
    ) {
      const cleanSym = tradingSymbol.replace(/-EQ$/, '');
      const existing = equityMap.get(cleanSym);
      if (!existing || (existing.exchange === 'BSE' && exchange === 'NSE')) {
        equityMap.set(cleanSym, {
          symbol: cleanSym,
          tradingSymbol,
          growwSymbol: growwSymbol || `${exchange}-${cleanSym}`,
          name: name || cleanSym,
          exchange,
          exchanges: existing?.exchanges
            ? [...new Set([...existing.exchanges, exchange])]
            : [exchange],
          isin: isin || existing?.isin || '',
        });
      } else if (existing && !existing.exchanges.includes(exchange)) {
        existing.exchanges.push(exchange);
      }
      continue;
    }

    if ((exchange === 'NSE' || exchange === 'BSE') && segment === 'FNO' && instType === 'FUT' && underlying && lotSize > 1) {
      if (!fnoLots[underlying]) fnoLots[underlying] = lotSize;
      continue;
    }

    if (exchange === 'MCX' && segment === 'COMMODITY' && instType === 'FUT') {
      if (!expiryDate || expiryDate >= todayIst) {
        mcxFutures.push({
          exchange: 'MCX',
          segment: 'COMMODITY',
          underlying: underlying || tradingSymbol.replace(/\d+.*$/, ''),
          tradingSymbol,
          growwSymbol: growwSymbol || `MCX_${tradingSymbol}`,
          name: name || underlying || tradingSymbol,
          expiryDate,
          lotSize,
          tickSize,
          exchangeToken,
        });
      }
    }
  }

  const equities = Array.from(equityMap.values()).map((eq) => ({
    ...eq,
    fnoLotSize: fnoLots[eq.symbol] || null,
  }));

  mcxFutures.sort((a, b) => String(a.expiryDate || '9999').localeCompare(String(b.expiryDate || '9999')));

  return {
    updatedAt: new Date().toISOString(),
    dateKey: todayIst,
    source: 'groww_instrument_csv',
    equities,
    mcxFutures,
    fnoLots,
  };
}

function buildSeededFallbackMaster(todayIst = getIstClock().dateKey) {
  const seen = new Map();
  for (const item of NIFTY_50_UNIVERSE) {
    seen.set(item.symbol, {
      symbol: item.symbol,
      tradingSymbol: item.symbol,
      growwSymbol: `NSE-${item.symbol}`,
      name: item.name || item.symbol,
      exchange: 'NSE',
      exchanges: ['NSE'],
      isin: '',
      fnoLotSize: null,
    });
  }
  for (const sym of [...NIFTY_100_SYMBOLS, ...NIFTY_500_SYMBOLS]) {
    if (!seen.has(sym)) {
      seen.set(sym, {
        symbol: sym,
        tradingSymbol: sym,
        growwSymbol: `NSE-${sym}`,
        name: sym,
        exchange: 'NSE',
        exchanges: ['NSE'],
        isin: '',
        fnoLotSize: null,
      });
    }
  }
  return {
    updatedAt: new Date().toISOString(),
    dateKey: todayIst,
    source: 'universe_seed_fallback',
    equities: Array.from(seen.values()),
    mcxFutures: [],
    fnoLots: {},
  };
}

function decorateMasterIndex(raw) {
  const equities = Array.isArray(raw?.equities) ? raw.equities : [];
  const mcxFutures = Array.isArray(raw?.mcxFutures) ? raw.mcxFutures : [];
  const bySymbol = new Map();
  const byCleanName = new Map();
  const searchableEquities = [];

  for (const eq of equities) {
    const sym = String(eq.symbol || '').toUpperCase();
    if (!sym) continue;
    bySymbol.set(sym, eq);
    const clean = normalizeCompanyText(eq.name || sym);
    if (clean && !byCleanName.has(clean)) {
      byCleanName.set(clean, eq);
    }
    searchableEquities.push({
      ...eq,
      symbol: sym,
      cleanName: clean || sym,
      words: (clean || sym).split(/\s+/).filter(Boolean),
    });
  }

  const mcxByUnderlying = new Map();
  for (const m of mcxFutures) {
    const root = String(m.underlying || '').toUpperCase();
    if (!root) continue;
    if (!mcxByUnderlying.has(root)) mcxByUnderlying.set(root, []);
    mcxByUnderlying.get(root).push(m);
  }

  return {
    ...raw,
    bySymbol,
    byCleanName,
    searchableEquities,
    mcxByUnderlying,
  };
}

import { createBoundedCache } from './boundedCache.js';

const memoryMasterByFile = createBoundedCache({ maxEntries: 1, ttlMs: 30 * 60_000 });

/**
 * Loads cached daily NSE/BSE + MCX Instrument Master CSV (with offline universe fallback).
 */
export async function loadInstrumentMaster({
  masterFile = DEFAULT_INSTRUMENT_MASTER_FILE,
  fetchImpl = fetch,
  storeImpl = mongoStore,
  forceRefresh = false,
  customMaster = null,
} = {}) {
  if (customMaster) {
    return decorateMasterIndex(customMaster);
  }

  const todayIst = getIstClock().dateKey;
  const cachedMem = memoryMasterByFile.get(masterFile);
  if (!forceRefresh && cachedMem && cachedMem.dateKey === todayIst && Date.now() - cachedMem.loadedAt < INSTRUMENT_MASTER_TTL_MS) {
    return cachedMem.index;
  }

  if (!forceRefresh) {
    const diskOrMongo = await storeImpl
      .readJsonWithFallback(masterFile, 'instrumentMaster', null)
      .catch(() => null);
    if (diskOrMongo && diskOrMongo.dateKey === todayIst && Array.isArray(diskOrMongo.equities) && diskOrMongo.equities.length > 0) {
      const decorated = decorateMasterIndex(diskOrMongo);
      memoryMasterByFile.set(masterFile, { dateKey: todayIst, loadedAt: Date.now(), index: decorated });
      return decorated;
    }
  }

  // Try fetching fresh Groww Instrument Master CSV
  try {
    const res = await fetchImpl(GROWW_INSTRUMENTS_CSV_URL, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(12000),
    });
    if (res.ok) {
      const csvText = await res.text();
      const parsed = parseInstrumentCsv(csvText, todayIst);
      if (parsed && parsed.equities.length > 100) {
        await storeImpl.writeJsonAndSync(masterFile, parsed, 'instrumentMaster').catch(async () => {
          await fs.mkdir(path.dirname(masterFile), { recursive: true });
          await fs.writeFile(masterFile, JSON.stringify(parsed), 'utf8');
        });
        const decorated = decorateMasterIndex(parsed);
        memoryMasterByFile.set(masterFile, { dateKey: todayIst, loadedAt: Date.now(), index: decorated });
        return decorated;
      }
    }
  } catch {
    // Non-fatal; fallback to universe seed + Groww/Yahoo search
  }

  const fallback = decorateMasterIndex(buildSeededFallbackMaster(todayIst));
  memoryMasterByFile.set(masterFile, { dateKey: todayIst, loadedAt: Date.now(), index: fallback });
  return fallback;
}

function inferMcxMatch(phrase = '') {
  const upper = String(phrase || '').toUpperCase().replace(/[^A-Z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!upper) return null;
  for (const item of MCX_COMMODITY_CATALOG) {
    for (const alias of item.aliases) {
      const re = new RegExp(`(^|\\s)${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`, 'i');
      if (re.test(upper)) {
        return { commodity: item, matchedAlias: alias, confidence: 0.96 };
      }
    }
  }
  return null;
}

function inferOptionUnderlyingFromStrike(strikePrice) {
  const s = Number(strikePrice);
  if (!Number.isFinite(s) || s <= 0) return 'NIFTY';
  if (s >= 72000) return 'SENSEX';
  if (s >= 42000) return 'BANKNIFTY';
  return 'NIFTY';
}

/**
 * Synchronous deterministic candidate & intent extractor for English and Hinglish queries.
 * Explicit entities ALWAYS override contextSymbol; pronouns inherit contextSymbol safely.
 */
export function extractEntityCandidatesSync(userText = '', contextSymbol = '') {
  const raw = String(userText || '').trim();
  const upper = raw.toUpperCase();
  const language = detectUserLanguage(raw);

  // Extract Option contract details if present ("25600 CE", "NIFTY 25700 PUT")
  const optionMatch =
    upper.match(/(\d[\d,]*(?:\.\d+)?)\s*(CE|PE|CALL|PUT)\b/) ||
    upper.match(/\b(CE|PE|CALL|PUT)\b/);

  let strikePrice = null;
  let optionType = null;
  let isOptionQuery = /\b(OPTION|OPTIONS|STRADDLE|STRIKE|EXPIRY|CE|PE|CALL|PUT|OPTION\s*CHAIN)\b/i.test(upper);
  if (optionMatch) {
    isOptionQuery = true;
    const fullStr = optionMatch[0];
    const numMatch = fullStr.match(/(\d[\d,]*(?:\.\d+)?)/);
    const typeMatch = fullStr.match(/(CE|PE|CALL|PUT)/);
    if (numMatch) strikePrice = Number(numMatch[1].replace(/,/g, ''));
    if (typeMatch) optionType = typeMatch[1] === 'CALL' || typeMatch[1] === 'CE' ? 'CE' : 'PE';
  }

  const wantsFuture = /\b(FUTURES?|FUT|MCX|COMMODITY|LOT\s*SIZE)\b/i.test(upper);
  const hasPronounFollowup =
    /\b(IT|ITS|IT'S|THIS\s+STOCK|THAT\s+STOCK|THIS\s+SHARE|THAT\s+SHARE|THIS\s+COMPANY|ISKA|ISKI|ISKE|YE\s+STOCK|YEH\s+STOCK)\b/i.test(
      raw
    ) ||
    /^(?:AND\s+THE|WHAT\s+ABOUT\s+(?:THE\s+)?|HOW\s+ABOUT\s+(?:THE\s+)?|SHOW\s+(?:ME\s+)?|CHECK\s+)(?:THE\s+)?(?:1\s*HOUR|1H|15M|5M|WEEKLY|DAILY|FUNDAMENTALS?|TECHNICALS?|PIVOTS?|OPTION\s*CHAIN|NEWS|CHART|OI|RSI|VWAP|MACD|SMC|SMART\s+MONEY|ORDER\s*BLOCKS?|FVG|CHOCH|BOS|SUPERTREND|EMA|BOLLINGER(?:\s+BANDS?)?|ATR|CPR|PCR|MAX\s*PAIN)(?:\s+(?:SETUP|STATUS|LEVELS?|ANALYSIS|VALUE|TODAY))?[?!.\s]*$/i.test(
      raw
    );

  // Clean out option numbers/type so segments isolate underlying name cleanly
  const cleanedForSegments = raw
    .replace(/(\d[\d,]*(?:\.\d+)?)\s*(CE|PE|CALL|PUT)\b/gi, ' ')
    .replace(/\b(CE|PE|CALL|PUT)\b/gi, ' ');

  // Split by multi-stock / comparison separators BEFORE stripping stopwords (preserve M&M, L&T)
  const rawSegments = cleanedForSegments
    .split(/\s*(?:,|\/|\band\b|\bvs\b|\bversus\b|\bwith\b|\baur\b|\s+&\s+)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const candidates = [];
  const pushCandidate = (text, type = 'equity', source = 'rules') => {
    const clean = String(text || '').replace(/^[^A-Za-z0-9&.-]+|[^A-Za-z0-9&.-]+$/g, '').trim();
    if (!clean || clean.length < 2) return;
    if (/^\d+$/.test(clean)) return;
    const key = clean.toUpperCase();
    if (!candidates.some((c) => c.text.toUpperCase() === key)) {
      candidates.push({ text: clean, type, source });
    }
  };

  for (const seg of rawSegments) {
    const words = seg
      .replace(/[^A-Za-z0-9&.-]+/g, ' ')
      .split(/\s+/)
      .map((w) => w.trim())
      .filter(Boolean);

    const contentWords = words.filter((w) => {
      const up = w.toUpperCase();
      if (CONVERSATIONAL_STOPWORDS.has(up)) return false;
      if (/^\d+(?:\.\d+)?$/.test(up)) return false;
      return up.length >= 2;
    });

    if (contentWords.length === 0) continue;

    const joinedSegment = contentWords.join(' ');
    const mcxHit = inferMcxMatch(joinedSegment);
    if (mcxHit) {
      pushCandidate(mcxHit.commodity.root, 'commodity', 'mcx_catalog');
      const remainder = joinedSegment
        .toUpperCase()
        .replace(new RegExp(mcxHit.matchedAlias, 'gi'), '')
        .trim();
      if (remainder.length >= 2 && !CONVERSATIONAL_STOPWORDS.has(remainder)) {
        pushCandidate(remainder, wantsFuture ? 'future' : 'equity', 'rules');
      }
      continue;
    }

    if (contentWords.length <= 3) {
      pushCandidate(joinedSegment, isOptionQuery ? 'option' : wantsFuture ? 'future' : 'equity', 'rules');
    } else {
      for (const cw of contentWords) {
        pushCandidate(cw, isOptionQuery ? 'option' : 'equity', 'rules');
      }
    }
  }

  let inheritedFromContext = false;
  if (candidates.length === 0) {
    if (strikePrice) {
      pushCandidate(inferOptionUnderlyingFromStrike(strikePrice), 'index', 'strike_inferred');
    } else if (contextSymbol && hasPronounFollowup) {
      pushCandidate(contextSymbol, 'equity', 'context_pronoun');
      inheritedFromContext = true;
    }
  }

  const isComparePhrase = /\b(COMPARE|VS|VERSUS)\b/i.test(raw);
  if (isComparePhrase && candidates.length === 1 && contextSymbol && candidates[0].text.toUpperCase() !== String(contextSymbol).toUpperCase()) {
    candidates.unshift({ text: String(contextSymbol).trim().toUpperCase(), type: 'equity', source: 'context_compare_base' });
  }

  return {
    rawText: raw,
    language,
    candidates,
    hasExplicitCandidate: candidates.some((c) => c.source !== 'context_pronoun' && c.source !== 'strike_inferred'),
    hasPronounFollowup,
    inheritedFromContext,
    isOptionQuery,
    strikePrice,
    optionType,
    wantsFuture,
    isCompare: isComparePhrase && candidates.length >= 2,
    isMultiStock: !isComparePhrase && candidates.length >= 2,
  };
}

/**
 * Extracts explicit candidate entities, combining fast rule extraction + optional cheap LLM JSON extraction.
 */
export async function extractEntityCandidates(
  userText = '',
  contextSymbol = '',
  { extractLlmFn = extractEntitiesViaLlm, history = [], fetchImpl = fetch, useLlmExtractor = false } = {}
) {
  const base = extractEntityCandidatesSync(userText, contextSymbol);
  if (!useLlmExtractor || typeof extractLlmFn !== 'function') {
    return base;
  }

  const llmRes = await extractLlmFn({
    userMessage: base.rawText,
    contextSymbol,
    history,
    fetchImpl,
  }).catch(() => null);

  if (!llmRes) return base;

  const candidates = [...base.candidates.filter((c) => c.source !== 'context_pronoun')];
  for (const c of llmRes.candidates || []) {
    const clean = String(c?.text || '').trim();
    if (clean.length >= 2 && !candidates.some((x) => x.text.toUpperCase() === clean.toUpperCase())) {
      candidates.push({ text: clean, type: c.type || 'equity', source: 'llm' });
    }
  }

  let inheritedFromContext = base.inheritedFromContext;
  if (candidates.length === 0 && contextSymbol && (base.hasPronounFollowup || llmRes.isPronounFollowup)) {
    candidates.push({ text: contextSymbol, type: 'equity', source: 'context_pronoun' });
    inheritedFromContext = true;
  }

  return {
    ...base,
    language: llmRes.language === 'hinglish' ? 'hinglish' : base.language,
    candidates,
    hasExplicitCandidate: candidates.some((c) => c.source !== 'context_pronoun' && c.source !== 'strike_inferred'),
    inheritedFromContext,
    isCompare: /\b(COMPARE|VS|VERSUS)\b/i.test(base.rawText) && candidates.length >= 2,
    isMultiStock: !/\b(COMPARE|VS|VERSUS)\b/i.test(base.rawText) && candidates.length >= 2,
  };
}

/**
 * Resolves a single candidate phrase through layered lookup:
 * Index -> MCX Commodity -> Corporate Alias -> Local Instrument Master (exact & fuzzy) -> Groww Search v3 -> Yahoo Finance.
 */
export async function resolveSingleCandidate(
  candidate,
  { masterIndex = null, fetchImpl = fetch } = {}
) {
  const rawQuery = typeof candidate === 'string' ? candidate : String(candidate?.text || '').trim();
  const hintedType = typeof candidate === 'object' ? candidate?.type : null;
  const cleanUpper = rawQuery
    .toUpperCase()
    .replace(/^NSE[:_]/, '')
    .replace(/^BSE[:_]/, '')
    .replace(/-EQ$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanUpper) {
    return { status: 'not_found', query: rawQuery, confidence: 0, didYouMean: [] };
  }

  // Layer 1: Exact Index shortcut
  if (INDEX_SHORTCUTS[cleanUpper]) {
    return {
      status: 'resolved',
      confidence: 1.0,
      matchSource: 'index_shortcut',
      instrument: {
        ...INDEX_SHORTCUTS[cleanUpper],
        verified: true,
        confidence: 1.0,
      },
    };
  }

  // Layer 2: MCX Commodity Catalog + Dynamic Instrument Master near-month resolution
  const mcxMatch = hintedType === 'commodity' ? inferMcxMatch(cleanUpper) || inferMcxMatch(cleanUpper.replace(/\s+FUT.*$/, '')) : inferMcxMatch(cleanUpper);
  if (mcxMatch) {
    const comm = mcxMatch.commodity;
    const todayIst = getIstClock().dateKey;
    const masterList = masterIndex?.mcxByUnderlying?.get(comm.root) || [];
    const nearMaster = masterList.find((m) => !m.expiryDate || m.expiryDate >= todayIst) || masterList[0] || null;

    // Also try Groww Search v3 if master doesn't have contract details (e.g. offline seed test)
    let growwContract = null;
    if (!nearMaster) {
      try {
        const sRes = await fetchImpl(
          `https://groww.in/v1/api/search/v3/query/global/st_p_query?page=0&query=${encodeURIComponent(`${comm.root} FUT`)}&size=8&web=true`,
          { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, signal: AbortSignal.timeout(6000) }
        );
        if (sRes.ok) {
          const sJson = await sRes.json();
          const rows = (sJson?.data?.content || [])
            .filter(
              (c) =>
                String(c.exchange || '').toUpperCase() === 'MCX' &&
                c.entity_type === 'Future' &&
                String(c.id || '').toUpperCase().startsWith(`MCX_${comm.root}`)
            )
            .sort((a, b) => String(a.expiry || '').localeCompare(String(b.expiry || '')));
          const active = rows.find((r) => !r.expiry || r.expiry >= todayIst) || rows[0];
          if (active) {
            growwContract = {
              tradingSymbol: String(active.id || '').replace(/^MCX_/, '').toUpperCase(),
              growwSymbol: String(active.id || '').toUpperCase(),
              searchId: active.search_id || null,
              name: active.title || comm.label,
              expiryDate: active.expiry || null,
              lotSize: null,
              tickSize: null,
              exchangeToken: null,
            };
          }
        }
      } catch {
        // Non-fatal
      }
    }

    const contractMeta = nearMaster || growwContract;
    const tradingSym = contractMeta?.tradingSymbol || comm.root;
    const searchId = contractMeta?.searchId || (contractMeta?.tradingSymbol ? `mcx_${contractMeta.tradingSymbol.toLowerCase()}` : null);

    return {
      status: 'resolved',
      confidence: mcxMatch.confidence,
      matchSource: nearMaster ? 'instrument_master_mcx' : 'mcx_catalog',
      instrument: {
        symbol: comm.root,
        tradingSymbol: tradingSym,
        contractSymbol: tradingSym,
        growwSymbol: contractMeta?.growwSymbol || `MCX_${tradingSym}`,
        searchId,
        label: contractMeta?.name || comm.label,
        exchange: 'MCX',
        segment: 'COMMODITY',
        isIndex: false,
        isCommodity: true,
        commodityRoot: comm.root,
        commodityCategory: comm.category,
        sessionType: comm.sessionType,
        expiryDate: contractMeta?.expiryDate || null,
        lotSize: contractMeta?.lotSize || null,
        tickSize: contractMeta?.tickSize || null,
        exchangeToken: contractMeta?.exchangeToken || null,
        yahooProxy: comm.yahooProxy,
        nseProxies: comm.nseProxies,
        verified: true,
        confidence: mcxMatch.confidence,
      },
    };
  }

  // Layer 3: Known corporate rename or canonical alias ("tata motors" -> TMPV, "blue star" -> BLUESTARCO)
  const cleanAliasKey = normalizeCompanyText(cleanUpper);
  const directAlias = CORPORATE_ALIASES[cleanUpper] || CORPORATE_ALIASES[cleanAliasKey];
  if (directAlias) {
    const masterEq = masterIndex?.bySymbol?.get(directAlias.symbol);
    return {
      status: 'resolved',
      confidence: 0.96,
      matchSource: 'corporate_alias',
      instrument: {
        symbol: directAlias.symbol,
        tradingSymbol: masterEq?.tradingSymbol || directAlias.symbol,
        label: masterEq?.name || directAlias.label,
        exchange: masterEq?.exchange || 'NSE',
        segment: 'CASH',
        isIndex: false,
        isCommodity: false,
        fnoLotSize: masterEq?.fnoLotSize || null,
        verified: true,
        confidence: 0.96,
      },
    };
  }

  // Layer 4: Exact Ticket or Clean Company Name in Instrument Master CSV
  if (masterIndex?.bySymbol) {
    const exactSym = masterIndex.bySymbol.get(cleanUpper.replace(/\s+/g, ''));
    if (exactSym) {
      return {
        status: 'resolved',
        confidence: 0.98,
        matchSource: 'instrument_master_ticker',
        instrument: {
          symbol: exactSym.symbol,
          tradingSymbol: exactSym.tradingSymbol || exactSym.symbol,
          label: exactSym.name || exactSym.symbol,
          exchange: exactSym.exchange || 'NSE',
          segment: 'CASH',
          isIndex: false,
          isCommodity: false,
          fnoLotSize: exactSym.fnoLotSize || null,
          verified: true,
          confidence: 0.98,
        },
      };
    }

    const exactName = cleanAliasKey ? masterIndex.byCleanName?.get(cleanAliasKey) : null;
    if (exactName) {
      return {
        status: 'resolved',
        confidence: 0.95,
        matchSource: 'instrument_master_name',
        instrument: {
          symbol: exactName.symbol,
          tradingSymbol: exactName.tradingSymbol || exactName.symbol,
          label: exactName.name || exactName.symbol,
          exchange: exactName.exchange || 'NSE',
          segment: 'CASH',
          isIndex: false,
          isCommodity: false,
          fnoLotSize: exactName.fnoLotSize || null,
          verified: true,
          confidence: 0.95,
        },
      };
    }
  }

  // Layer 5: Fuzzy matching over local Instrument Master (detecting typos like "voltaas" vs ambiguities like "tata")
  const fuzzyMatches = [];
  if (masterIndex?.searchableEquities?.length) {
    const qCleanWord = cleanAliasKey || cleanUpper;
    for (const eq of masterIndex.searchableEquities) {
      const sim = computeFuzzySimilarity(qCleanWord, eq.symbol, eq.cleanName);
      if (sim >= 0.52) {
        fuzzyMatches.push({
          symbol: eq.symbol,
          label: eq.name || eq.symbol,
          exchange: eq.exchange || 'NSE',
          fnoLotSize: eq.fnoLotSize || null,
          score: sim,
        });
      }
    }
    fuzzyMatches.sort((a, b) => b.score - a.score);
  }

  // Layer 6: Groww Search v3 + Yahoo Finance Search (strictly for candidate name, never polluted by "stock")
  let growwOk = false;
  let yahooOk = false;
  const searchTerm = cleanAliasKey || cleanUpper;

  const [growwSettled, yahooSettled] = await Promise.allSettled([
    fetchImpl(
      `https://groww.in/v1/api/search/v3/query/global/st_p_query?page=0&query=${encodeURIComponent(searchTerm)}&size=8&web=true`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      }
    ).then(async (r) => {
      if (!r.ok) return null;
      growwOk = true;
      return r.json();
    }),
    fetchImpl(
      `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(searchTerm)}&quotesCount=8&newsCount=0`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      }
    ).then(async (r) => {
      if (!r.ok) return null;
      yahooOk = true;
      return r.json();
    }),
  ]);

  const apiCandidates = [];
  const growwItems = growwSettled.status === 'fulfilled' ? growwSettled.value?.data?.content || [] : [];
  for (const item of growwItems) {
    if (item.entity_type !== 'Stocks') continue;
    const sym = String(item.nse_scrip_code || item.bse_scrip_code || '').toUpperCase().trim();
    const title = String(item.title || sym).trim();
    if (!sym) continue;
    const sim = computeFuzzySimilarity(searchTerm, sym, title);
    const matchingOc = growwItems.find(
      (x) =>
        x.entity_type === 'OPTION_CHAIN' &&
        (x.search_id === item.search_id || String(x.title || '').toUpperCase().startsWith(`${sym} `))
    );
    apiCandidates.push({
      symbol: sym,
      label: title,
      exchange: item.nse_scrip_code ? 'NSE' : 'BSE',
      companySlug: item.search_id || null,
      publicSlug: matchingOc?.search_id || item.search_id || null,
      score: Math.max(sim, String(item.title || '').toUpperCase().startsWith(searchTerm) ? 0.91 : sim),
      source: 'groww_search_v3',
    });
  }

  const yahooQuotes = yahooSettled.status === 'fulfilled' ? yahooSettled.value?.quotes || [] : [];
  for (const q of yahooQuotes) {
    const qSym = String(q.symbol || '').toUpperCase();
    if (!qSym.endsWith('.NS') && !qSym.endsWith('.BO')) continue;
    const isBse = qSym.endsWith('.BO');
    const cleanSym = qSym.replace(/\.(NS|BO)$/, '');
    const title = String(q.shortname || q.longname || cleanSym).trim();
    const sim = computeFuzzySimilarity(searchTerm, cleanSym, title);
    if (!apiCandidates.some((c) => c.symbol === cleanSym)) {
      apiCandidates.push({
        symbol: cleanSym,
        label: title,
        exchange: isBse ? 'BSE' : 'NSE',
        companySlug: null,
        publicSlug: null,
        score: sim,
        source: 'yahoo_search',
      });
    }
  }

  // Merge local fuzzy + API search candidates preserving highest score per symbol
  const mergedMap = new Map();
  for (const item of [...apiCandidates, ...fuzzyMatches]) {
    const existing = mergedMap.get(item.symbol);
    if (!existing || item.score > existing.score) {
      mergedMap.set(item.symbol, item);
    }
  }
  const ranked = Array.from(mergedMap.values()).sort((a, b) => b.score - a.score);

  const top = ranked[0];
  const second = ranked[1];

  // Check multi-match ambiguity (e.g., short broad term "tata" matching multiple distinct Tata companies closely)
  const isBroadAmbiguousPrefix =
    searchTerm.length <= 5 &&
    ranked.filter(
      (r) =>
        r.score >= 0.72 &&
        (normalizeCompanyText(r.label).startsWith(searchTerm) || r.symbol.startsWith(searchTerm))
    ).length >= 3;

  if (top && top.score >= 0.85 && !isBroadAmbiguousPrefix && (!second || top.score - second.score >= 0.04 || top.symbol === cleanUpper.replace(/\s+/g, '') || top.score >= 0.93)) {
    const masterEq = masterIndex?.bySymbol?.get(top.symbol);
    return {
      status: 'resolved',
      confidence: top.score,
      matchSource: top.source || 'fuzzy_master',
      instrument: {
        symbol: top.symbol,
        tradingSymbol: masterEq?.tradingSymbol || top.symbol,
        label: top.label || masterEq?.name || top.symbol,
        exchange: top.exchange || masterEq?.exchange || 'NSE',
        segment: 'CASH',
        isIndex: false,
        isCommodity: false,
        companySlug: top.companySlug || null,
        publicSlug: top.publicSlug || top.companySlug || null,
        fnoLotSize: top.fnoLotSize || masterEq?.fnoLotSize || null,
        verified: true,
        confidence: top.score,
      },
    };
  }

  if ((isBroadAmbiguousPrefix || (top && top.score >= 0.72)) && ranked.length >= 2) {
    return {
      status: 'ambiguous',
      query: rawQuery,
      confidence: top?.score || 0.72,
      clarificationOptions: ranked.slice(0, 5).map((r) => ({
        symbol: r.symbol,
        label: r.label,
        exchange: r.exchange,
        score: r.score,
      })),
    };
  }

  // Upstream completely failed while local master only has offline fallback seed
  if (!growwOk && !yahooOk && (!masterIndex || masterIndex.source === 'universe_seed_fallback')) {
    return {
      status: 'upstream_error',
      query: rawQuery,
      confidence: 0,
      didYouMean: ranked.filter((r) => r.score >= 0.5).slice(0, 3),
    };
  }

  return {
    status: 'not_found',
    query: rawQuery,
    confidence: top?.score || 0,
    didYouMean: ranked.filter((r) => r.score >= 0.4).slice(0, 4),
  };
}

/**
 * Full Universal Resolver entry point:
 * Takes natural user text + active contextSymbol, extracts entities, resolves via layered lookup,
 * enforces confidence >= 0.85, and returns clean status: 'resolved' | 'ambiguous' | 'not_found' | 'upstream_error' | 'no_entity'.
 */
export async function resolveUniversalQuery(
  userText = '',
  contextSymbol = '',
  {
    masterIndex = null,
    masterFile = DEFAULT_INSTRUMENT_MASTER_FILE,
    fetchImpl = fetch,
    storeImpl = mongoStore,
    extractLlmFn = extractEntitiesViaLlm,
    history = [],
    useLlmExtractor = false,
  } = {}
) {
  const extraction = await extractEntityCandidates(userText, contextSymbol, {
    extractLlmFn,
    history,
    fetchImpl,
    useLlmExtractor,
  });

  if (extraction.candidates.length === 0) {
    return {
      status: 'no_entity',
      extraction,
      resolved: [],
      clarificationOptions: [],
      didYouMean: [],
    };
  }

  const master = masterIndex
    ? decorateMasterIndex(masterIndex)
    : await loadInstrumentMaster({ masterFile, fetchImpl, storeImpl });

  const resolvedResults = await Promise.all(
    extraction.candidates.map((c) => resolveSingleCandidate(c, { masterIndex: master, fetchImpl }))
  );

  const primary = resolvedResults[0];
  const resolvedInstruments = resolvedResults
    .filter((r) => r.status === 'resolved')
    .map((r) => r.instrument);

  const anyAmbiguous = resolvedResults.find((r) => r.status === 'ambiguous');
  const anyUpstreamErr = resolvedResults.find((r) => r.status === 'upstream_error');
  const anyNotFound = resolvedResults.find((r) => r.status === 'not_found');

  if (resolvedInstruments.length === resolvedResults.length && resolvedInstruments.length > 0) {
    return {
      status: 'resolved',
      extraction,
      confidence: Math.min(...resolvedResults.map((r) => r.confidence)),
      resolved: resolvedInstruments,
      clarificationOptions: [],
      didYouMean: [],
    };
  }

  if (anyAmbiguous) {
    return {
      status: 'ambiguous',
      extraction,
      confidence: anyAmbiguous.confidence,
      resolved: resolvedInstruments,
      failedQuery: anyAmbiguous.query,
      clarificationOptions: anyAmbiguous.clarificationOptions,
      didYouMean: [],
    };
  }

  if (anyUpstreamErr) {
    return {
      status: 'upstream_error',
      extraction,
      confidence: 0,
      resolved: resolvedInstruments,
      failedQuery: anyUpstreamErr.query,
      clarificationOptions: [],
      didYouMean: anyUpstreamErr.didYouMean || [],
    };
  }

  return {
    status: 'not_found',
    extraction,
    confidence: anyNotFound?.confidence || primary?.confidence || 0,
    resolved: resolvedInstruments,
    failedQuery: anyNotFound?.query || primary?.query || userText,
    clarificationOptions: [],
    didYouMean: anyNotFound?.didYouMean || [],
  };
}
