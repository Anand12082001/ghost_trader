import { NIFTY_50_UNIVERSE } from '../config/niftyUniverse.js';
import { NIFTY_100_SYMBOLS } from '../config/nifty100Universe.js';
import { generateGroundedAiReply } from './aiAssistantClient.js';
import { analyzeStockFundamentalsAndNews } from './fundamentalsNewsService.js';
import { calculateGannSquareOf9, scanNifty100GannEntries } from './gannSq9Service.js';
import { analyzeMultiTimeframeSuite } from './patternRecognition.js';
import { evaluateStockExcelRow } from './excelBiasCalculator.js';
import { fetchHistoricalCandles, fetchQuote } from './growwClient.js';
import { DEFAULT_HISTORY_FILE, readBiasHistory } from './historyService.js';
import { getNiftyHedgingSuggestion } from './niftyHedgeService.js';
import {
  DEFAULT_OI_FILE,
  OI_INDEX_CONFIGS,
  getIndicesOiPredictions,
  getOptionChainForInstrument,
} from './optionChainService.js';
import {
  buildFollowupSummaryOrMore,
  buildGreetingOrIdentityReply,
  buildMarketVerdictResponse,
  buildStockScreenResponse,
  buildTimeAndMarketReply,
  formatFocusedInstrumentReply,
  getDetailedIstStatus,
  handleMathOrRiskQuery,
  matchConceptQuestion,
} from './chatIntelligenceHelper.js';
import { dedupeAndSortCandles, fetchIndiaVix, fetchPublicMarketChart } from './publicMarketFeed.js';
import {
  DEFAULT_LIVE_BIAS_FILE,
  getBuySellBias,
  loadSavedSheetData,
} from './sheetBiasService.js';
import { getDailyTipsReport } from './tipsTrackerService.js';
import {
  calcAtrSeries,
  calcBollingerBands,
  calcCprFromCandles,
  calcEmaSeries,
  calcIntradayVwap,
  calcKeltnerChannel,
  calcMacd,
  calcRsi,
  calcSupertrend,
} from './technicalIndicators.js';

const INDEX_SHORTCUTS = {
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

const NAME_TO_SYMBOL_ALIASES = {
  ZOMATO: 'ETERNAL',
  TATAMOTORS: 'TMPV',
  'TATA MOTORS': 'TMPV',
  'HDFC BANK': 'HDFCBANK',
  'ICICI BANK': 'ICICIBANK',
  'AXIS BANK': 'AXISBANK',
  'KOTAK BANK': 'KOTAKBANK',
  'STATE BANK': 'SBIN',
  SBI: 'SBIN',
  'BAJAJ AUTO': 'BAJAJ-AUTO',
  AIRTEL: 'BHARTIARTL',
  INFOSYS: 'INFY',
  'ASIAN PAINTS': 'ASIANPAINT',
  'SUN PHARMA': 'SUNPHARMA',
  'TATA STEEL': 'TATASTEEL',
  'JSW STEEL': 'JSWSTEEL',
  'ULTRATECH': 'ULTRACEMCO',
  MAHINDRA: 'M&M',
  'L&T': 'LT',
  LARSEN: 'LT',
  ADANI: 'ADANIENT',
};

const QUERY_STOPWORDS = new Set([
  'ANALYSE', 'ANALYZE', 'ANALYSIS', 'MARKET', 'DATA', 'STRUCTURE', 'SUPPORT', 'RESISTANCE',
  'PIVOT', 'PIVOTS', 'LEVEL', 'LEVELS', 'ENTRY', 'EXIT', 'TARGET', 'TARGETS', 'STOPLOSS',
  'SL', 'STOCK', 'STOCKS', 'SHARE', 'SHARES', 'OPTION', 'OPTIONS', 'CHAIN', 'OI', 'OPEN',
  'CLOSE', 'CLOSED', 'INTEREST', 'OF', 'FOR', 'ON', 'IN', 'THE', 'AND', 'OR', 'WITH', 'TELL',
  'ME', 'SHOW', 'GIVE', 'WHAT', 'WHEN', 'WHERE', 'WHY', 'HOW', 'WHO', 'WHICH', 'WHOSE', 'WHOM',
  'IS', 'ARE', 'WAS', 'WERE', 'BE', 'BEEN', 'AM', 'MUCH', 'MANY', 'PRICE', 'CMP', 'LTP', 'RATE',
  'LIVE', 'CHART', 'TRADE', 'TRADES', 'TRADING', 'SETUP', 'SETUPS', 'BUY', 'SELL', 'HOLD', 'CE',
  'PE', 'CALL', 'CALLS', 'PUT', 'PUTS', 'STRIKE', 'EXPIRY', 'PCR', 'MAX', 'PAIN', 'TODAY',
  'TOMORROW', 'YESTERDAY', 'NOW', 'TIME', 'DATE', 'DAY', 'WEEK', 'MONTH', 'YEAR', 'MORNING',
  'AFTERNOON', 'EVENING', 'NIGHT', 'RIGHT', 'DETAILED', 'DETAIL', 'DETAILS', 'PLEASE', 'PLS',
  'PLZ', 'CAN', 'COULD', 'WOULD', 'SHOULD', 'WILL', 'SHALL', 'MAY', 'MIGHT', 'MUST', 'NEED',
  'WANT', 'LIKE', 'PREFER', 'YOU', 'YOUR', 'MY', 'OUR', 'ITS', 'IT', 'THIS', 'THAT', 'THESE',
  'THOSE', 'CHECK', 'ABOUT', 'ALL', 'ANY', 'SOME', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'FEW',
  'BEST', 'BETTER', 'WORST', 'TOP', 'GOOD', 'BAD', 'FINE', 'GREAT', 'NICE', 'SUPER', 'AWESOME',
  'COOL', 'WOW', 'ENTER', 'INTO', 'CPR', 'CAMARILLA', 'RSI', 'EMA', 'VWAP', 'SUPERTREND',
  'MACD', 'ATR', 'PREDICTED', 'PREDICTION', 'BIASES', 'BIAS', 'TREND', 'BULL', 'BEAR', 'BULLISH',
  'BEARISH', 'LONG', 'SHORT', 'NEUTRAL', 'OVERVIEW', 'SUMMARY', 'SUMMARIZE', 'BRIEF', 'TLDR',
  'ELABORATE', 'SIMPLIFY', 'REPEAT', 'AGAIN', 'HISTORY', 'FIND', 'SEARCH', 'PICK', 'PICKS',
  'CHOOSE', 'SELECT', 'SUGGEST', 'SUGGESTS', 'SUGGESTION', 'SUGGESTIONS', 'RECOMMEND',
  'RECOMMENDATION', 'RECOMMENDATIONS', 'ADVICE', 'IDEA', 'IDEAS', 'OPPORTUNITY', 'OPPORTUNITIES',
  'GAINER', 'GAINERS', 'LOSER', 'LOSERS', 'GAP', 'GAPUP', 'GAPDOWN', 'INTRADAY', 'SWING',
  'POSITIONAL', 'SCALP', 'MOMENTUM', 'TRENDING', 'BREAKOUT', 'BREAKDOWN', 'REVERSAL', 'STRONG',
  'STRONGEST', 'WEAK', 'WEAKEST', 'SAFE', 'SAFEST', 'RISKY', 'PROFIT', 'PROFITABLE', 'OVERBOUGHT',
  'OVERSOLD', 'EQUITY', 'EQUITIES', 'LIST', 'NAME', 'NAMES', 'GET', 'HI', 'HELLO', 'HEY', 'HELP',
  'START', 'MENU', 'OK', 'OKAY', 'THANKS', 'THANK', 'SORRY', 'YES', 'NO', 'SURE', 'JAANU',
  'EXPLAIN', 'MEANING', 'DEFINE', 'COMPARE', 'VS', 'VERSUS', 'BETWEEN', 'VIEW', 'TIPS', 'TIP',
  'EOD', 'REPORT', 'STATUS', 'FUTURE', 'FUTURES', 'FUT', 'CONTRACT', 'CONTRACTS', 'GANN', 'SQ',
  'SQUARE', 'HEDGE', 'HEDGING', 'SPREAD', 'STRATEGY', 'STRATEGIES', 'RISK', 'REWARD', 'CAPITAL',
  'LOT', 'LOTS', 'QTY', 'QUANTITY', 'LOSS', 'PERCENT', 'CALCULATE', 'COMPUTE', 'DO', 'DOES',
  'DID', 'DONE', 'HAVE', 'HAS', 'HAD', 'FROM', 'TO', 'AT', 'BY', 'AS', 'AN', 'A', 'THEM',
  'THEY', 'THERE', 'HERE', 'HAPPENED', 'HAPPENING', 'HAPPEN', 'GOING', 'WEATHER', 'JOKE', 'NAME',
  'WHOAMI', 'VIX', 'INDIA', 'THETA', 'DELTA', 'GAMMA', 'VEGA', 'DECAY', 'DISCIPLINE',
  'PSYCHOLOGY', 'SETTLEMENT', 'DELIVERY', 'PROPERLY', 'PROPER', 'EXACT', 'EXACTLY', 'TRAIN',
  'UNDERSTAND', 'QUESTION', 'QUESTIONS', 'ANSWER', 'WORK', 'WORKS', 'WORKING', 'THINK', 'FEEL',
  'LOOKING', 'REALLY', 'ACTUALLY', 'WHETHER', 'INSTEAD', 'EITHER', 'NEITHER', 'HIGHER', 'LOWER',
  'ABOVE', 'BELOW', 'NEAR', 'AROUND', 'ONLY', 'EVEN', 'ALSO', 'STILL', 'MORE', 'MOST', 'JUST',
  'ALREADY', 'GOT', 'SENSE', 'BRO', 'SIR', 'BUDDY', 'FRIEND', 'YAAR', 'UP', 'DOWN', 'NEXT',
  'FUNDAMENTAL', 'FUNDAMENTALS', 'VALUATION', 'ROE', 'EPS', 'EARNINGS', 'REVENUE', 'FINANCIAL',
  'FINANCIALS', 'RATIO', 'DEBT', 'SHAREHOLDING', 'FII', 'DII', 'DIVIDEND', 'BONUS', 'SPLIT',
  'BUYBACK', 'ANNOUNCEMENT', 'NEWS', 'HEADLINE', 'HEADLINES', 'EVENT', 'EVENTS', 'CURRENT',
  'PATTERN', 'PATTERNS', 'CANDLE', 'CANDLES', 'CANDLESTICK', 'CANDLESTICKS', 'WEEKLY', 'HOURLY',
  'TIMEFRAME', 'TIMEFRAMES', 'MULTI', 'MTF', 'TRENDING', 'DOUBLE', 'HEAD', 'SHOULDERS',
  'TRIANGLE', 'WEDGE', 'FLAG', 'ENGULFING', 'HAMMER', 'DOJI', 'USING', 'BASED', 'BOT', 'CHATBOT',
]);

const NIFTY_100_SET = new Set(NIFTY_100_SYMBOLS);

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

const IST_DATE_KEY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function toIstDateKey(tsSeconds) {
  return IST_DATE_KEY_FMT.format(new Date(Number(tsSeconds) * 1000));
}

function formatInr(n) {
  if (!Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatSigned(n) {
  const num = Number(n ?? 0);
  if (!Number.isFinite(num)) return '—';
  const sign = num > 0 ? '+' : '';
  return `${sign}${Math.round(num).toLocaleString('en-IN')}`;
}

function inferOptionUnderlyingFromStrike(strikePrice) {
  const s = Number(strikePrice);
  if (!Number.isFinite(s) || s <= 0) return 'NIFTY';
  if (s >= 72000) return 'SENSEX';
  if (s >= 42000) return 'BANKNIFTY';
  if (s >= 15000) return 'NIFTY';
  return 'NIFTY';
}

function detectQuestionFocus(message) {
  const wantsFund = /\b(FUNDAMENTAL|FUNDAMENTALS|VALUATION|PE\s*RATIO|ROE|DEBT|EPS|EARNINGS|REVENUE|FINANCIALS?|SHAREHOLDING|FII|DII|DIVIDEND|BALANCE\s*SHEET|FUNDAMENTALLY)\b/i.test(message);
  const wantsNews = /\b(NEWS|HEADLINE|HEADLINES|CURRENT\s+EVENTS?|FINANCIAL\s+EVENTS?|CORPORATE\s+ACTION|RESULTS?\s+DATE|ANNOUNCEMENT|BONUS|SPLIT|BUYBACK)\b/i.test(message);
  const wantsMtfPatterns = /\b(PATTERN|PATTERNS|CANDLE|CANDLESTICK|CANDLESTICKS|WEEKLY|DAILY|HOURLY|MULTI\s*TIMEFRAME|MTF|ENGULFING|HAMMER|DOJI|HEAD\s+AND\s+SHOULDERS|DOUBLE\s+TOP|DOUBLE\s+BOTTOM|TRIANGLE|WEDGE|FLAG)\b/i.test(message);
  const wantsEntry = /\b(ENTRY|STOPLOSS|STOP\s*LOSS|SL|TARGET|TARGETS|TGT|TIP|TIPS)\b/i.test(message);

  const combinedAspects = [wantsFund, wantsNews, wantsMtfPatterns].filter(Boolean).length;
  if (combinedAspects >= 2) {
    return 'full_analysis';
  }
  if (wantsFund && !wantsEntry) return 'fundamentals';
  if (wantsNews && !wantsEntry) return 'news_events';
  if (wantsMtfPatterns && !wantsEntry && !/\b(PIVOTS)\b/i.test(message)) {
    return 'mtf_patterns';
  }
  if (/\b(WHY|REASON|CAUSE|EXPLAIN\s+BIAS)\b/i.test(message)) return 'why_bias';
  if (/\b(SHOULD\s+I|CAN\s+I|GOOD\s+TO|SAFE\s+TO)\s*(BUY|SELL|LONG|SHORT|ENTER|TRADE)\b/i.test(message)) {
    return 'buy_sell_advice';
  }
  if (/\b(RSI|VWAP|SUPERTREND|EMA|MACD|INDICATOR|INDICATORS)\b/i.test(message)) return 'indicators_only';
  if (wantsEntry && !/\b(STRUCTURE|PIVOT|LEVEL)\b/i.test(message)) {
    return 'entry_targets';
  }
  if (/\b(SUPPORT|RESISTANCE|PIVOT|PIVOTS|CPR|CAMARILLA|LEVELS)\b/i.test(message) && !/\b(ENTRY|STRUCTURE)\b/i.test(message)) {
    return 'levels_only';
  }
  if (/\b(WHAT\s+IS\s+.*(PRICE|LTP|CMP|RATE)|CURRENT\s+PRICE|TRADING\s+AT|HOW\s+MUCH\s+IS)\b/i.test(message)) {
    return 'price_only';
  }
  return 'full_analysis';
}

function findMentionedSymbols(rawMessage = '') {
  const upper = String(rawMessage || '').toUpperCase();
  const found = [];
  const pushUnique = (sym) => {
    if (sym && !found.includes(sym)) found.push(sym);
  };

  for (const key of Object.keys(INDEX_SHORTCUTS)) {
    const re = new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (re.test(upper)) pushUnique(INDEX_SHORTCUTS[key].symbol);
  }
  for (const key of Object.keys(NAME_TO_SYMBOL_ALIASES)) {
    const re = new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (re.test(upper)) pushUnique(NAME_TO_SYMBOL_ALIASES[key]);
  }
  for (const item of NIFTY_50_UNIVERSE) {
    const escaped = item.symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^A-Z0-9])${escaped}([^A-Z0-9]|$)`, 'i').test(upper)) {
      pushUnique(item.symbol);
    }
  }
  for (const sym of NIFTY_100_SYMBOLS) {
    const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^A-Z0-9])${escaped}([^A-Z0-9]|$)`, 'i').test(upper)) {
      pushUnique(sym);
    }
  }
  return found;
}

/**
 * Parses natural-language user prompts into structured conversational & trading intents.
 */
export function parseUserPrompt(rawMessage = '', contextSymbol = '', history = []) {
  const message = String(rawMessage || '').trim();
  const upper = message.toUpperCase();
  const questionFocus = detectQuestionFocus(message);

  // 1. Check general non-ticker intents FIRST (clock, market hours, greetings, identity, math, concepts)
  const isTimeDateQuery =
    /\b(WHAT\s*(IS|'S)?\s*(THE\s*)?(TIME|DATE|DAY)|TIME\s*NOW|CURRENT\s*TIME|TODAY'?S?\s*DATE|WHAT\s*TIME\s*IS\s*IT|IS\s*(THE\s*)?MARKET\s*OPEN|MARKET\s*(TIMING|HOURS|OPEN|CLOSE)|WHEN\s*DOES\s*(MARKET|NSE|BSE)\s*(OPEN|CLOSE))\b/i.test(
      message
    ) || /^TIME\??$/i.test(message);

  if (isTimeDateQuery) {
    return { mode: 'time_date', querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  const isIdentityQuery =
    /\b(WHO\s+ARE\s+YOU|WHAT\s+IS\s+OK\s*JAANU|WHAT\s+CAN\s+YOU\s+DO|YOUR\s+CAPABILITIES|HOW\s+DOES\s+GHOST\s+TRADER|FEATURES|HELP\s+ME)\b/i.test(
      message
    ) || /^HELP\??$/i.test(message);

  if (isIdentityQuery) {
    return { mode: 'identity', querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  const isGreetingSmalltalk =
    /^(HI|HELLO|HEY|GOOD\s+(MORNING|AFTERNOON|EVENING|NIGHT)|HOW\s+ARE\s+YOU|WHAT'?S\s+UP|THANKS?|THANK\s+YOU|OKAY|OK|GOT\s+IT|MAKES\s+SENSE|NICE|GREAT|AWESOME|COOL|BYE|GOODBYE)[!.?\s]*$/i.test(
      message
    ) || /^(HI|HELLO|HEY)\s+(OK\s*)?JAANU[!.?\s]*$/i.test(message);

  if (isGreetingSmalltalk) {
    return {
      mode: 'greeting',
      isGreeting: true,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  // Follow-up conversation meta-queries ("summarize", "in short", "what did I ask?", "tell me more")
  if (
    /\b(WHAT\s+DID\s+I\s+(ASK|SAY)|IN\s+SHORT|SUMMARIZE|SUMMARY\s+PLEASE|TLDR|ELABORATE|TELL\s+ME\s+MORE)\b/i.test(
      message
    )
  ) {
    return { mode: 'followup_meta', querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  const mathAttempt = handleMathOrRiskQuery(message);
  if (mathAttempt) {
    return {
      mode: 'math_calc',
      mathResult: mathAttempt,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  const mentionedSymbols = findMentionedSymbols(message);

  // Concept questions (unless user specifically asked option chain/levels on an explicit symbol)
  const isConcept = matchConceptQuestion(message, {});
  if (isConcept && mentionedSymbols.length === 0) {
    return {
      mode: 'concept',
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  // 2. Compare two symbols ("compare RELIANCE and TCS", "RELIANCE vs INFY")
  if (/\b(COMPARE|VS|VERSUS)\b/i.test(message) && mentionedSymbols.length >= 2) {
    return {
      mode: 'compare',
      symbols: mentionedSymbols.slice(0, 2),
      querySymbol: mentionedSymbols[0],
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  // 3. Ghost Trader multi-module intents (EOD Report, My View, Option Suggestion, Stock Screening, Gann, Futures, Hedge, Verdict)
  if (/\b(EOD\s*REPORT|TIPS?\s*REPORT|TIP\s*STATUS|TARGETS?\s*HIT|WIN\s*RATE|ACTIVE\s*TIPS|CALL\s*REPORT|HOW\s+DID\s+TIPS)\b/i.test(message)) {
    return { mode: 'eod_report', querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  if (/\b(MY\s*VIEW|4\s*ORIGINS?|TOP\s*4|TODAY'?S?\s*TIPS|ALL\s+TIPS)\b/i.test(message)) {
    return { mode: 'my_view', querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  if (/\b(GANN|SQUARE\s+OF\s+9|SQ\s*9)\b/i.test(message)) {
    return {
      mode: mentionedSymbols.length > 0 ? 'gann_symbol' : 'gann_scan',
      querySymbol: mentionedSymbols[0] || null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (/\b(FUTURES?|FUT\s+CONTRACTS?|SHORT\s+BUILDUP|LONG\s+BUILDUP|STOCK\s+FUT)\b/i.test(message)) {
    return {
      mode: 'futures_analysis',
      querySymbol: mentionedSymbols[0] || null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (/\b(HEDGE|HEDGING|IRON\s+CONDOR|CREDIT\s+SPREAD|DEBIT\s+SPREAD|BULL\s+CALL\s+SPREAD|BEAR\s+CALL\s+SPREAD)\b/i.test(message)) {
    return { mode: 'hedge_strategy', querySymbol: 'NIFTY', isOptionQuery: true, strikePrice: null, optionType: null };
  }

  // Best option suggestion without a concrete strike ("which option should I buy CE or PE?", "suggest best nifty option")
  const hasOptionWords = /\b(OPTION|OPTIONS|CE|PE|CALL|PUT)\b/i.test(upper);
  const hasStrikeNum = /\d{3,6}/.test(upper);
  const isAdvisoryAsk =
    /\b(SUGGEST|RECOMMEND|PICK|WHICH|BEST|TOP|FIND|ANY|GIVE|SHOULD\s+I|WHAT\s+TO|IDEAS?|TIPS?)\b/i.test(message);

  if (hasOptionWords && !hasStrikeNum && isAdvisoryAsk && (mentionedSymbols.length === 0 || mentionedSymbols.every((s) => ['NIFTY', 'BANKNIFTY', 'SENSEX'].includes(s)))) {
    return {
      mode: 'suggest_best_option',
      querySymbol: mentionedSymbols[0] || null,
      isOptionQuery: true,
      strikePrice: null,
      optionType: null,
    };
  }

  // Stock screening / buy-sell / pattern / fundamental suggestions ("suggest me a top buy stock", "give stock tips from fundamentals, news, chart patterns & weekly/daily/hourly")
  const asksStockSelection =
    mentionedSymbols.length === 0 &&
    !hasOptionWords &&
    (isAdvisoryAsk ||
      /\b(GAINERS?|LOSERS?|GAP\s*UP|GAP\s*DOWN|BULLISH\s+STOCK|BEARISH\s+STOCK|GIVE\s+.*TIPS?|GET\s+.*TIPS?|FIND\s+.*STOCKS?|PATTERN\s+STOCKS?|FUNDAMENTAL\s+STOCKS?)\b/i.test(
        message
      )) &&
    /\b(STOCK|STOCKS|SHARE|SHARES|EQUITY|EQUITIES|BUY|SELL|ENTRY|PICK|TRADE|TIPS?|INTRADAY|SWING|GAINER|GAINERS|LOSER|LOSERS|GAP|PATTERN|FUNDAMENTAL)\b/i.test(
      message
    );

  if (asksStockSelection) {
    const wantsBuy = /\b(BUY|BULL|BULLISH|LONG|GAINER|GAINERS|GAP\s*UP|UPSIDE)\b/i.test(message);
    const wantsSell = /\b(SELL|BEAR|BEARISH|SHORT|LOSER|LOSERS|GAP\s*DOWN|DOWNSIDE)\b/i.test(message);
    const side = wantsBuy && !wantsSell ? 'BUY' : wantsSell && !wantsBuy ? 'SELL' : 'AUTO';
    return {
      mode: 'screen_stocks',
      side,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  // Directional verdict ("will market go up or down?", "market prediction", "is nifty bullish or bearish?")
  if (
    /\b(WILL\s+(THE\s*)?(MARKET|NIFTY|BANKNIFTY|SENSEX)\s+(GO\s+)?(UP|DOWN|CRASH|RALLY)|UP\s+OR\s+DOWN|BULLISH\s+OR\s+BEARISH|MARKET\s+PREDICTION|TOMORROW\s+(MARKET|NIFTY))\b/i.test(
      message
    )
  ) {
    return { mode: 'market_direction_verdict', querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  // 4. Explicit market overview queries
  const overviewKeywords =
    /\b(ALL\s+MARKET|MARKET\s+DATA|MARKET\s+OVERVIEW|FULL\s+MARKET|DAILY\s+HISTORY|NIFTY\s+BIAS|TOP\s+BUY|TOP\s+SELL|BUY\s+TARGET|SELL\s+TARGET|COMPARE\s+INDICES|MARKET\s+PULSE|BEST\s+STOCKS|HOW\s+IS\s+THE\s+MARKET|MARKET\s+SENTIMENT|MARKET\s+SUMMARY)\b/i.test(
      message
    );
  const asksInstrumentLevels =
    /\b(SUPPORT|RESISTANCE|PIVOT|PIVOTS|STRUCTURE|ENTRY|STOPLOSS|SL|TARGET|CPR|CAMARILLA)\b/i.test(
      message
    );

  // Detect option signature: e.g. "25600 CE", "25600CE", "63500 CALL", "83500 PE", "1300 PUT"
  const optionMatch =
    upper.match(/(\d[\d,]*(?:\.\d+)?)\s*(CE|PE|CALL|PUT)\b/) ||
    upper.match(/\b(CE|PE|CALL|PUT)\b/);

  let strikePrice = null;
  let optionType = null;
  let isOptionQuery = /\b(OPTION|OPTIONS|STRADDLE|STRIKE|EXPIRY|CE|PE|CALL|PUT)\b/i.test(upper);

  if (optionMatch) {
    isOptionQuery = true;
    const fullStr = optionMatch[0];
    const numMatch = fullStr.match(/(\d[\d,]*(?:\.\d+)?)/);
    const typeMatch = fullStr.match(/(CE|PE|CALL|PUT)/);
    if (numMatch) {
      strikePrice = Number(numMatch[1].replace(/,/g, ''));
    }
    if (typeMatch) {
      const t = typeMatch[1];
      optionType = t === 'CALL' || t === 'CE' ? 'CE' : 'PE';
    }
  }

  let matchedCandidate = mentionedSymbols[0] || null;
  let explicitStockLookup = false;

  // Fallback token extraction ONLY when user clearly named an unknown ticker (uppercase symbol OR short entity query)
  if (!matchedCandidate) {
    const rawWords = message
      .replace(/(\d[\d,]*(?:\.\d+)?)\s*(CE|PE|CALL|PUT)\b/gi, ' ')
      .replace(/[^A-Za-z0-9&-]+/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);

    const hasEntityLookupPattern = /\b(ANALYSE|ANALYZE|CHECK|CHART|SHARE|PRICE|TARGET|PIVOT|RSI)\b/i.test(message);
    const candidateTokens = rawWords.filter((orig) => {
      const t = orig.toUpperCase();
      if (!t || QUERY_STOPWORDS.has(t) || /^\d+$/.test(t) || t.length < 2 || t.length > 14) {
        return false;
      }
      // Accept explicit ALL-CAPS custom ticker (e.g. IRCTC, SUZLON) or concise entity lookup (<= 4 words like "analyse suzlon")
      return orig === t || (hasEntityLookupPattern && rawWords.length <= 4);
    });

    if (candidateTokens.length === 1 && (candidateTokens[0] === candidateTokens[0].toUpperCase() || hasEntityLookupPattern)) {
      matchedCandidate = candidateTokens[0].toUpperCase();
      explicitStockLookup = true;
    }
  }

  if (
    overviewKeywords &&
    !strikePrice &&
    !isOptionQuery &&
    (!matchedCandidate || (!asksInstrumentLevels && matchedCandidate === 'NIFTY'))
  ) {
    return {
      mode: 'market_overview',
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (!matchedCandidate && strikePrice) {
    matchedCandidate = inferOptionUnderlyingFromStrike(strikePrice);
  }

  // Only reuse contextSymbol for explicit follow-up questions about the currently discussed stock/index!
  const looksLikeFollowup =
    /\b(ITS|THAT|THIS|IT|SL|STOPLOSS|STOP\s*LOSS|TARGET|TARGETS|ENTRY|PIVOT|PIVOTS|CPR|RSI|VWAP|EMA|MACD|SUPERTREND|SUPPORT|RESISTANCE|SHOULD\s+I|BUY|SELL|WHY|PRICE|CMP|LTP|CE|PE)\b/i.test(
      message
    );

  if (!matchedCandidate && contextSymbol && (looksLikeFollowup || isOptionQuery)) {
    matchedCandidate = String(contextSymbol).trim().toUpperCase();
  } else if (!matchedCandidate && Array.isArray(history) && history.length > 0 && looksLikeFollowup) {
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i]?.resolvedSymbol) {
        matchedCandidate = String(history[i].resolvedSymbol).trim().toUpperCase();
        break;
      }
    }
  }

  if (!matchedCandidate) {
    return {
      mode: 'general_ai',
      questionFocus,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  return {
    mode: isOptionQuery ? 'option' : 'instrument',
    questionFocus,
    querySymbol: matchedCandidate,
    explicitStockLookup,
    isOptionQuery,
    strikePrice,
    optionType,
  };
}

/**
 * Resolves a query symbol or company name to exact NSE/BSE ticker + optional Groww Option Chain slug.
 */
export async function resolveInstrument(rawSymbol, fetchImpl = fetch) {
  const clean = String(rawSymbol || '')
    .trim()
    .toUpperCase()
    .replace(/^NSE[:_]/, '')
    .replace(/^BSE[:_]/, '')
    .replace(/-EQ$/, '');

  if (INDEX_SHORTCUTS[clean]) {
    return { ...INDEX_SHORTCUTS[clean] };
  }

  const aliased = NAME_TO_SYMBOL_ALIASES[clean] || clean;
  if (INDEX_SHORTCUTS[aliased]) {
    return { ...INDEX_SHORTCUTS[aliased] };
  }

  const inUniverse =
    NIFTY_50_UNIVERSE.some((x) => x.symbol === aliased) || NIFTY_100_SET.has(aliased);

  // Query Groww Search & Yahoo Finance Search in parallel to discover exact scrip + Option Chain slug
  const [growwSettled, yahooSettled] = await Promise.allSettled([
    fetchImpl(
      `https://groww.in/v1/api/search/v3/query/global/st_p_query?page=0&query=${encodeURIComponent(
        aliased
      )}&size=6&web=true`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      }
    ).then((r) => (r.ok ? r.json() : null)),
    fetchImpl(
      `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
        aliased
      )}&quotesCount=6&newsCount=0`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
        signal: AbortSignal.timeout(6000),
      }
    ).then((r) => (r.ok ? r.json() : null)),
  ]);

  let symbol = aliased;
  let label = aliased;
  let exchange = 'NSE';
  let publicSlug = null;
  let companySlug = null;
  let matchedExact = inUniverse;

  const growwItems =
    growwSettled.status === 'fulfilled' ? growwSettled.value?.data?.content || [] : [];

  const exactStockItem = growwItems.find(
    (x) =>
      x.entity_type === 'Stocks' &&
      (String(x.nse_scrip_code || '').toUpperCase() === aliased ||
        String(x.title || '').toUpperCase() === aliased)
  );

  if (exactStockItem) {
    matchedExact = true;
    symbol = String(exactStockItem.nse_scrip_code || aliased).toUpperCase();
    label = exactStockItem.title || symbol;
    exchange = exactStockItem.nse_scrip_code ? 'NSE' : 'BSE';
    companySlug = exactStockItem.search_id || null;
    const matchingOc = growwItems.find(
      (x) =>
        x.entity_type === 'OPTION_CHAIN' &&
        (x.search_id === exactStockItem.search_id ||
          String(x.title || '').toUpperCase().startsWith(`${symbol} `))
    );
    publicSlug = matchingOc?.search_id || exactStockItem.search_id || null;
  } else if (!inUniverse && yahooSettled.status === 'fulfilled') {
    const quotes = yahooSettled.value?.quotes || [];
    const nseMatch =
      quotes.find((q) => {
        const sym = String(q.symbol || '').toUpperCase();
        return sym === `${aliased}.NS` || sym === `${aliased}.BO`;
      }) || null;
    if (nseMatch?.symbol) {
      matchedExact = true;
      if (nseMatch.symbol.endsWith('.BO')) {
        exchange = 'BSE';
        symbol = nseMatch.symbol.replace(/\.BO$/, '');
      } else {
        exchange = 'NSE';
        symbol = nseMatch.symbol.replace(/\.NS$/, '');
      }
      label = nseMatch.shortname || nseMatch.longname || symbol;
    }
  }

  return {
    symbol,
    label,
    exchange,
    segment: 'CASH',
    isIndex: false,
    publicSlug,
    companySlug,
    verified: matchedExact,
  };
}

/**
 * Computes Classic Floor Pivots, Camarilla Pivots, and CPR from the last completed session.
 */
export function calculateAllPivots(dailyCandles = [], intradayCandles = []) {
  const latestDate =
    intradayCandles.length > 0
      ? toIstDateKey(intradayCandles[intradayCandles.length - 1][0])
      : dailyCandles.length > 0
        ? toIstDateKey(dailyCandles[dailyCandles.length - 1][0])
        : null;

  let prevHigh = null;
  let prevLow = null;
  let prevClose = null;
  let referenceDate = null;

  if (dailyCandles.length >= 2) {
    const completed = dailyCandles.filter((c) => toIstDateKey(c[0]) < latestDate);
    const prevBar = completed.length
      ? completed[completed.length - 1]
      : dailyCandles[dailyCandles.length - 2];
    prevHigh = Number(prevBar[2]);
    prevLow = Number(prevBar[3]);
    prevClose = Number(prevBar[4]);
    referenceDate = toIstDateKey(prevBar[0]);
  } else if (intradayCandles.length > 0) {
    const byDay = new Map();
    for (const c of intradayCandles) {
      const k = toIstDateKey(c[0]);
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(c);
    }
    const keys = Array.from(byDay.keys()).sort();
    const targetKey = keys.length >= 2 ? keys[keys.length - 2] : keys[0];
    const bars = byDay.get(targetKey) || [];
    if (bars.length > 0) {
      prevHigh = Math.max(...bars.map((b) => Number(b[2])));
      prevLow = Math.min(...bars.map((b) => Number(b[3])));
      prevClose = Number(bars[bars.length - 1][4]);
      referenceDate = targetKey;
    }
  }

  if (prevHigh == null || prevLow == null || prevClose == null) {
    return null;
  }

  const range = prevHigh - prevLow;
  const pivot = (prevHigh + prevLow + prevClose) / 3;
  const r1 = 2 * pivot - prevLow;
  const r2 = pivot + range;
  const r3 = prevHigh + 2 * (pivot - prevLow);
  const s1 = 2 * pivot - prevHigh;
  const s2 = pivot - range;
  const s3 = prevLow - 2 * (prevHigh - pivot);

  const cprRaw = calcCprFromCandles(dailyCandles, intradayCandles);
  const cprTop = cprRaw ? cprRaw.top : Math.max(2 * pivot - (prevHigh + prevLow) / 2, (prevHigh + prevLow) / 2);
  const cprBottom = cprRaw ? cprRaw.bottom : Math.min(2 * pivot - (prevHigh + prevLow) / 2, (prevHigh + prevLow) / 2);
  const cprWidthPct = pivot > 0 ? round2(((cprTop - cprBottom) / pivot) * 100) : 0;
  const cprRegime =
    cprWidthPct < 0.25 ? 'NARROW (Trending)' : cprWidthPct <= 0.55 ? 'MODERATE' : 'WIDE (Range-Bound)';

  // Camarilla Intraday Pivots
  const h3 = prevClose + (range * 1.1) / 4;
  const h4 = prevClose + (range * 1.1) / 2;
  const l3 = prevClose - (range * 1.1) / 4;
  const l4 = prevClose - (range * 1.1) / 2;

  return {
    referenceDate,
    prevHigh: round2(prevHigh),
    prevLow: round2(prevLow),
    prevClose: round2(prevClose),
    classic: {
      r3: round2(r3),
      r2: round2(r2),
      r1: round2(r1),
      pivot: round2(pivot),
      s1: round2(s1),
      s2: round2(s2),
      s3: round2(s3),
    },
    cpr: {
      tc: round2(cprTop),
      pivot: round2(pivot),
      bc: round2(cprBottom),
      widthPct: cprWidthPct,
      regime: cprRegime,
    },
    camarilla: {
      h4: round2(h4),
      h3: round2(h3),
      l3: round2(l3),
      l4: round2(l4),
    },
  };
}

/**
 * Analyzes HH/HL vs LH/LL swing market structure and BOS status on a candle series.
 */
export function analyzeSwingStructure(candles = [], spotPrice = null, lookback = 2) {
  if (!candles || candles.length < lookback * 2 + 3) {
    return {
      trend: 'INSUFFICIENT DATA',
      lastSwingHigh: null,
      prevSwingHigh: null,
      lastSwingLow: null,
      prevSwingLow: null,
      bos: 'NONE',
    };
  }

  const swingHighs = [];
  const swingLows = [];

  for (let i = lookback; i < candles.length - lookback; i++) {
    const hi = Number(candles[i][2]);
    const lo = Number(candles[i][3]);
    let isHigh = true;
    let isLow = true;

    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue;
      if (Number(candles[j][2]) > hi || (j > i && Number(candles[j][2]) === hi)) isHigh = false;
      if (Number(candles[j][3]) < lo || (j > i && Number(candles[j][3]) === lo)) isLow = false;
    }

    if (isHigh) swingHighs.push({ ts: candles[i][0], price: round2(hi) });
    if (isLow) swingLows.push({ ts: candles[i][0], price: round2(lo) });
  }

  const lastSh = swingHighs[swingHighs.length - 1] || null;
  const prevSh = swingHighs[swingHighs.length - 2] || null;
  const lastSl = swingLows[swingLows.length - 1] || null;
  const prevSl = swingLows[swingLows.length - 2] || null;

  const hh = lastSh && prevSh ? lastSh.price > prevSh.price : null;
  const hl = lastSl && prevSl ? lastSl.price > prevSl.price : null;

  let trend = 'RANGE / CONSOLIDATION';
  if (hh === true && hl === true) trend = 'UPTREND (HH + HL)';
  else if (hh === false && hl === false) trend = 'DOWNTREND (LH + LL)';
  else if (hh === true && hl === false) trend = 'EXPANDING VOLATILITY (HH + LL)';
  else if (hh === false && hl === true) trend = 'COILING / TRIANGLE (LH + HL)';

  const live = Number(spotPrice ?? candles[candles.length - 1][4]);
  let bos = 'INSIDE SWING RANGE';
  if (lastSh && live > lastSh.price) {
    bos = `BULLISH BOS ABOVE ${lastSh.price}`;
  } else if (lastSl && live < lastSl.price) {
    bos = `BEARISH BOS BELOW ${lastSl.price}`;
  }

  return {
    trend,
    lastSwingHigh: lastSh?.price ?? round2(Math.max(...candles.slice(-20).map((c) => Number(c[2])))),
    prevSwingHigh: prevSh?.price ?? null,
    lastSwingLow: lastSl?.price ?? round2(Math.min(...candles.slice(-20).map((c) => Number(c[3])))),
    prevSwingLow: prevSl?.price ?? null,
    bos,
  };
}

function dedupeNearbyLevels(candidates, toleranceRatio = 0.0012) {
  const sorted = [...candidates]
    .filter((c) => Number.isFinite(c.price) && c.price > 0)
    .sort((a, b) => a.price - b.price);

  const merged = [];
  for (const item of sorted) {
    const last = merged[merged.length - 1];
    if (last && Math.abs(item.price - last.price) <= Math.max(1, last.price * toleranceRatio)) {
      if (!last.tags.includes(item.label)) {
        last.tags.push(item.label);
      }
      if (item.priority > last.priority) {
        last.price = item.price;
        last.priority = item.priority;
      }
    } else {
      merged.push({ price: round2(item.price), tags: [item.label], priority: item.priority });
    }
  }
  return merged.map((m) => ({ price: m.price, label: m.tags.slice(0, 2).join(' / ') }));
}

/**
 * Combines market structure, pivots, indicators, and option walls into exact S/R & Entry Setup.
 */
export function buildTradeEntryPlan({
  symbol,
  spotPrice,
  pivots,
  dailyStructure,
  intradayStructure,
  indicators,
  optionChain = null,
  requestedOption = null,
  quote = {},
  multiTimeframe = null,
  fundamentalsNews = null,
}) {
  const atr = Number(indicators?.atr14 || Math.max(spotPrice * 0.006, 1));
  const rawLevels = [];

  if (pivots) {
    rawLevels.push(
      { price: pivots.classic.s1, label: 'Pivot S1', priority: 9 },
      { price: pivots.classic.s2, label: 'Pivot S2', priority: 8 },
      { price: pivots.classic.s3, label: 'Pivot S3', priority: 6 },
      { price: pivots.classic.pivot, label: 'Central Pivot (P)', priority: 9 },
      { price: pivots.classic.r1, label: 'Pivot R1', priority: 9 },
      { price: pivots.classic.r2, label: 'Pivot R2', priority: 8 },
      { price: pivots.classic.r3, label: 'Pivot R3', priority: 6 },
      { price: pivots.cpr.tc, label: 'CPR Top (TC)', priority: 7 },
      { price: pivots.cpr.bc, label: 'CPR Bottom (BC)', priority: 7 },
      { price: pivots.camarilla.h3, label: 'Camarilla H3', priority: 8 },
      { price: pivots.camarilla.h4, label: 'Camarilla H4', priority: 7 },
      { price: pivots.camarilla.l3, label: 'Camarilla L3', priority: 8 },
      { price: pivots.camarilla.l4, label: 'Camarilla L4', priority: 7 },
      { price: pivots.prevHigh, label: 'Prev Day High (PDH)', priority: 10 },
      { price: pivots.prevLow, label: 'Prev Day Low (PDL)', priority: 10 }
    );
  }

  if (intradayStructure?.lastSwingHigh) {
    rawLevels.push({ price: intradayStructure.lastSwingHigh, label: '15m Swing High', priority: 9 });
  }
  if (intradayStructure?.lastSwingLow) {
    rawLevels.push({ price: intradayStructure.lastSwingLow, label: '15m Swing Low', priority: 9 });
  }
  if (dailyStructure?.lastSwingHigh) {
    rawLevels.push({ price: dailyStructure.lastSwingHigh, label: 'Daily Swing High', priority: 10 });
  }
  if (dailyStructure?.lastSwingLow) {
    rawLevels.push({ price: dailyStructure.lastSwingLow, label: 'Daily Swing Low', priority: 10 });
  }
  if (indicators?.vwap) rawLevels.push({ price: indicators.vwap, label: 'VWAP', priority: 8 });
  if (indicators?.supertrend) rawLevels.push({ price: indicators.supertrend, label: 'Supertrend', priority: 8 });
  if (indicators?.ema30) rawLevels.push({ price: indicators.ema30, label: '15m EMA 30', priority: 6 });
  if (indicators?.dailyEma50) rawLevels.push({ price: indicators.dailyEma50, label: 'Daily EMA 50', priority: 8 });
  if (Number(quote?.ohlc?.high) > 0) rawLevels.push({ price: Number(quote.ohlc.high), label: 'Today High', priority: 7 });
  if (Number(quote?.ohlc?.low) > 0) rawLevels.push({ price: Number(quote.ohlc.low), label: 'Today Low', priority: 7 });

  if (optionChain?.levels) {
    rawLevels.push(
      { price: optionChain.levels.support, label: 'OI Put Support Wall', priority: 10 },
      { price: optionChain.levels.resistance, label: 'OI Call Resistance Wall', priority: 10 },
      { price: optionChain.levels.maxPain, label: 'Options Max Pain', priority: 8 }
    );
  }

  const minGap = Math.max(spotPrice * 0.0005, 0.5);
  const supports = dedupeNearbyLevels(rawLevels.filter((x) => x.price < spotPrice - minGap))
    .sort((a, b) => b.price - a.price)
    .slice(0, 6);
  const resistances = dedupeNearbyLevels(rawLevels.filter((x) => x.price > spotPrice + minGap))
    .sort((a, b) => a.price - b.price)
    .slice(0, 6);

  // Quantitative Bias Score
  let score = 0;
  if (dailyStructure?.trend?.includes('UPTREND')) score += 2;
  else if (dailyStructure?.trend?.includes('DOWNTREND')) score -= 2;

  if (intradayStructure?.trend?.includes('UPTREND')) score += 1.5;
  else if (intradayStructure?.trend?.includes('DOWNTREND')) score -= 1.5;

  if (intradayStructure?.bos?.startsWith('BULLISH')) score += 1.5;
  else if (intradayStructure?.bos?.startsWith('BEARISH')) score -= 1.5;

  if (indicators?.vwap) score += spotPrice >= indicators.vwap ? 1 : -1;
  if (indicators?.supertrendTrend != null) score += indicators.supertrendTrend === 1 ? 1.5 : -1.5;
  if (indicators?.ema30) score += spotPrice >= indicators.ema30 ? 0.5 : -0.5;
  if (indicators?.ema100) score += spotPrice >= indicators.ema100 ? 0.5 : -0.5;
  if (indicators?.rsi14 != null) {
    if (indicators.rsi14 >= 56) score += 1;
    else if (indicators.rsi14 <= 44) score -= 1;
  }
  if (indicators?.macd != null && indicators?.macdSignal != null) {
    score += indicators.macd >= indicators.macdSignal ? 0.5 : -0.5;
  }
  if (pivots) {
    score += spotPrice > pivots.cpr.tc ? 1 : spotPrice < pivots.cpr.bc ? -1 : 0;
  }
  if (optionChain?.oiSentiment === 'BULLISH') score += 1.5;
  else if (optionChain?.oiSentiment === 'BEARISH') score -= 1.5;

  if (multiTimeframe?.dominantMtfBias === 'BULLISH') score += 1;
  else if (multiTimeframe?.dominantMtfBias === 'BEARISH') score -= 1;

  const topCandle = multiTimeframe?.allCandlePatterns?.[0];
  if (topCandle?.bias === 'BULLISH') score += 0.5;
  else if (topCandle?.bias === 'BEARISH') score -= 0.5;

  const topChartPat = multiTimeframe?.allChartPatterns?.[0];
  if (topChartPat?.bias === 'BULLISH') score += 0.5;
  else if (topChartPat?.bias === 'BEARISH') score -= 0.5;

  if (fundamentalsNews?.fundamentals?.score >= 3) score += 0.5;
  else if (fundamentalsNews?.fundamentals?.score <= -1.5) score -= 0.5;

  if (fundamentalsNews?.newsAndEvents?.sentiment === 'POSITIVE TREND') score += 0.5;
  else if (fundamentalsNews?.newsAndEvents?.sentiment === 'NEGATIVE / CAUTIOUS') score -= 0.5;

  const bias = score >= 2 ? 'BULLISH' : score <= -2 ? 'BEARISH' : 'RANGE-BOUND / WAIT';

  const s1 = supports[0]?.price ?? round2(spotPrice - atr * 1.1);
  const s2 = supports[1]?.price ?? round2(s1 - atr * 1.1);
  const r1 = resistances[0]?.price ?? round2(spotPrice + atr * 1.1);
  const r2 = resistances[1]?.price ?? round2(r1 + atr * 1.1);

  let action = 'BREAKOUT / RANGE WATCH';
  let triggerCondition = '';
  let entryLow = round2(spotPrice);
  let entryHigh = round2(spotPrice);
  let stopLoss = s1;
  let target1 = r1;
  let target2 = r2;
  let alternatePlan = '';

  if (bias === 'BULLISH') {
    const pullbackLevel = supports[0]?.price && spotPrice - supports[0].price <= atr * 1.2
      ? supports[0].price
      : round2(spotPrice - atr * 0.25);
    action = spotPrice > r1 ? 'MOMENTUM LONG' : 'BUY ON DIP / ABOVE PIVOT';
    entryLow = round2(Math.min(pullbackLevel, spotPrice));
    entryHigh = round2(spotPrice + atr * 0.12);
    const entryMid = (entryLow + entryHigh) / 2;
    stopLoss = round2(Math.min(entryMid - Math.max(atr * 1.1, spotPrice * 0.004), s1 - atr * 0.2));
    const risk = Math.max(1, entryMid - stopLoss);
    target1 = round2(Math.max(r1, entryMid + risk * 1.5));
    target2 = round2(Math.max(r2, entryMid + risk * 2.4));
    triggerCondition = `Enter Long near ₹${formatInr(entryLow)}–₹${formatInr(entryHigh)} while holding above ${supports[0]?.label || 'Support'} (₹${formatInr(s1)}).`;
    alternatePlan = `Invalidation / Counter-Short: Only if 15m candle closes below ₹${formatInr(stopLoss)}, targeting ₹${formatInr(s2)}.`;
  } else if (bias === 'BEARISH') {
    const bounceLevel = resistances[0]?.price && resistances[0].price - spotPrice <= atr * 1.2
      ? resistances[0].price
      : round2(spotPrice + atr * 0.25);
    action = spotPrice < s1 ? 'BREAKDOWN SHORT' : 'SELL ON RISE / BELOW RESISTANCE';
    entryLow = round2(spotPrice - atr * 0.12);
    entryHigh = round2(Math.max(bounceLevel, spotPrice));
    const entryMid = (entryLow + entryHigh) / 2;
    stopLoss = round2(Math.max(entryMid + Math.max(atr * 1.1, spotPrice * 0.004), r1 + atr * 0.2));
    const risk = Math.max(1, stopLoss - entryMid);
    target1 = round2(Math.min(s1, entryMid - risk * 1.5));
    target2 = round2(Math.min(s2, entryMid - risk * 2.4));
    triggerCondition = `Enter Short near ₹${formatInr(entryLow)}–₹${formatInr(entryHigh)} on rejection below ${resistances[0]?.label || 'Resistance'} (₹${formatInr(r1)}).`;
    alternatePlan = `Invalidation / Counter-Long: Reclaim & 15m close above ₹${formatInr(stopLoss)} negates bearish bias and opens ₹${formatInr(r2)}.`;
  } else {
    const bullTrigger = r1;
    const bearTrigger = s1;
    action = 'WAIT FOR BREAKOUT OR TRADE PIVOT RANGE';
    entryLow = round2(bullTrigger);
    entryHigh = round2(bullTrigger + atr * 0.15);
    const entryMidRange = (entryLow + entryHigh) / 2;
    stopLoss = round2(Math.min(s1, entryMidRange - Math.max(atr * 1.1, spotPrice * 0.003)));
    const rangeRisk = Math.max(1, entryMidRange - stopLoss);
    target1 = round2(Math.max(r2, entryMidRange + rangeRisk * 1.3));
    target2 = round2(Math.max(r2 + atr, entryMidRange + rangeRisk * 2.1));
    const bearSl = round2(Math.max(r1, bearTrigger + Math.max(atr * 1.1, spotPrice * 0.003)));
    triggerCondition = `Range zone between ₹${formatInr(bearTrigger)} and ₹${formatInr(bullTrigger)}. Bullish Breakout Entry ONLY on 15m close > ₹${formatInr(bullTrigger)} (SL ₹${formatInr(stopLoss)}, T1 ₹${formatInr(target1)}).`;
    alternatePlan = `Bearish Breakdown Trigger: Enter Short / PE ONLY on 15m close < ₹${formatInr(bearTrigger)} (SL ₹${formatInr(bearSl)}, T1 ₹${formatInr(s2)}).`;
  }

  const entryMid = (entryLow + entryHigh) / 2;
  const riskPts = Math.max(0.5, Math.abs(entryMid - stopLoss));
  const rewardPts = Math.abs(target1 - entryMid);
  const riskReward = `1 : ${round2(rewardPts / riskPts)}`;

  // Optional Derivative Contract Setup
  let optionSetup = null;
  if (optionChain && (optionChain.allStrikes?.length || optionChain.nearStrikes?.length)) {
    const allStrikes = optionChain.allStrikes || optionChain.nearStrikes || [];
    const desiredType =
      requestedOption?.optionType || (bias === 'BULLISH' ? 'CE' : 'PE');
    let targetStrike = requestedOption?.strikePrice;

    if (!targetStrike) {
      // Pick optimal near-ATM strike
      targetStrike = optionChain.levels?.atmStrike || allStrikes[0]?.strike;
    }

    // Find closest matching strike in live option chain
    let chosenRow = allStrikes[0];
    let minDiff = Infinity;
    for (const row of allStrikes) {
      const diff = Math.abs(Number(row.strike) - Number(targetStrike));
      if (diff < minDiff) {
        minDiff = diff;
        chosenRow = row;
      }
    }

    if (chosenRow) {
      const isCall = desiredType === 'CE';
      const ltp = Number(isCall ? chosenRow.ceLtp : chosenRow.peLtp);
      const oi = Number(isCall ? chosenRow.ceOi : chosenRow.peOi);
      const oiChg = Number(isCall ? chosenRow.ceOiChange : chosenRow.peOiChange);
      const oppOi = Number(isCall ? chosenRow.peOi : chosenRow.ceOi);
      const distancePct = spotPrice > 0 ? Math.abs(chosenRow.strike - spotPrice) / spotPrice : 0;
      const inTheMoney = isCall ? spotPrice > chosenRow.strike : spotPrice < chosenRow.strike;
      const estDelta = inTheMoney
        ? Math.min(0.8, 0.55 + distancePct * 8)
        : Math.max(0.22, 0.5 - distancePct * 8);

      const safeLtp = Math.max(0.05, ltp);
      const isIlliquid = ltp <= 0.2;
      const optEntryLow = round2(Math.max(0.05, safeLtp * 0.96));
      const optEntryHigh = round2(safeLtp * 1.02);
      const optRisk = round2(Math.max(safeLtp * 0.22, Math.min(safeLtp * 0.45, atr * 0.9 * estDelta)));
      const optSl = round2(Math.max(0.05, safeLtp - optRisk));
      const optT1 = round2(safeLtp + optRisk * 1.5);
      const optT2 = round2(safeLtp + optRisk * 2.4);

      const spotTrigger = isCall
        ? `Buy ${chosenRow.strike} CE when ${symbol} Spot holds/breaks above ₹${formatInr(
            bias === 'BULLISH' ? Math.max(entryLow, s1) : r1
          )}`
        : `Buy ${chosenRow.strike} PE when ${symbol} Spot stays/breaks below ₹${formatInr(
            bias === 'BEARISH' ? Math.min(entryHigh, r1) : s1
          )}`;

      const oiSignal = isCall
        ? oiChg > 0
          ? 'Call OI addition overhead (Resistance zone — enter ONLY on confirmed spot breakout)'
          : 'Call OI unwinding / short covering (Bullish support for CE buyers)'
        : oiChg > 0
          ? 'Put OI addition at strike (Strong Put writing base; momentum PE needs spot break below strike)'
          : 'Put OI unwinding (Bearish acceleration if spot slips further)';

      optionSetup = {
        contractName: `${symbol} ${chosenRow.strike} ${desiredType}`,
        strike: chosenRow.strike,
        optionType: desiredType,
        expiry: optionChain.expiry,
        lotSize: optionChain.lotSize,
        ltp: round2(ltp),
        oi,
        oiChange: oiChg,
        oppositeSideOi: oppOi,
        estimatedDelta: round2(estDelta),
        oiInterpretation: oiSignal,
        spotTrigger,
        entryZone: isIlliquid
          ? 'Illiquid / Zero Bid (Use ATM strike instead)'
          : `₹${formatInr(optEntryLow)} – ₹${formatInr(optEntryHigh)}`,
        stopLoss: optSl,
        target1: optT1,
        target2: optT2,
        riskReward: `1 : ${round2((optT1 - safeLtp) / Math.max(0.05, safeLtp - optSl))}`,
      };
    }
  }

  return {
    bias,
    score: round2(score),
    action,
    triggerCondition,
    entryLow,
    entryHigh,
    stopLoss,
    target1,
    target2,
    riskReward,
    alternatePlan,
    supports,
    resistances,
    optionSetup,
  };
}

async function loadGlobalMarketContext({ accessToken, sheetOptions = {}, fetchImpl = fetch }) {
  const liveFile = sheetOptions.liveFile || DEFAULT_LIVE_BIAS_FILE;
  const oiFile = sheetOptions.oiFile || DEFAULT_OI_FILE;
  const historyFile = sheetOptions.historyFile || DEFAULT_HISTORY_FILE;

  const [biasSettled, oiSettled, historySettled] = await Promise.allSettled([
    loadSavedSheetData(liveFile).then((saved) =>
      saved?.stocks?.length
        ? saved
        : getBuySellBias({ refresh: true, accessToken, fetchImpl, ...sheetOptions })
    ),
    getIndicesOiPredictions({ accessToken, oiFile, fetchImpl }),
    readBiasHistory(historyFile),
  ]);

  const biasData = biasSettled.status === 'fulfilled' ? biasSettled.value : null;
  const oiData = oiSettled.status === 'fulfilled' ? oiSettled.value : null;
  const historyRecords = historySettled.status === 'fulfilled' ? historySettled.value : [];

  return { biasData, oiData, historyRecords };
}

function buildMarketOverviewResponse({ biasData, oiData, historyRecords, isGreeting = false }) {
  const stocks = Array.isArray(biasData?.stocks) ? biasData.stocks.map(evaluateStockExcelRow) : [];
  const buyTargets = stocks.filter((s) => s.isBuyTarget).slice(0, 6);
  const sellTargets = stocks.filter((s) => s.isSellTarget).slice(0, 6);
  const gapUps = stocks.filter((s) => s.isGapUp);
  const gapDowns = stocks.filter((s) => s.isGapDown);

  const nb = biasData?.niftyBias || { buyPct: 0, sellPct: 0, dominant: 'NEUTRAL', leadPct: 0 };
  const ind = biasData?.weights?.indicators || {};
  const excelW = biasData?.weights?.excel || {};
  const manualW = biasData?.weights?.manual || {};
  const indices = oiData?.indices || [];

  const indexSummaries = indices.map((i) => ({
    symbol: i.symbol,
    expiry: i.expiry,
    spotPrice: i.spotPrice,
    predictedLevel: i.predictedLevel,
    predictedPointsMove: i.predictedPointsMove,
    predictedPctMove: i.predictedPctMove,
    sentiment: i.oiSentiment,
    pcr: i.pcr,
    totalOi: i.totalOi,
    totalOiChange: i.totalOiChange,
    support: i.levels?.support,
    resistance: i.levels?.resistance,
    maxPain: i.levels?.maxPain,
  }));

  const lines = [];
  if (isGreeting) {
    lines.push(`OK JAANU Market Strategist online. Here is your live market data pulse:`);
  } else {
    lines.push(`Complete Market Data Synthesis (Breadth + 10 Technicals + Near-Expiry OI):`);
  }

  lines.push(
    `• Weighted NIFTY Bias: ${nb.dominant} (${nb.sellPct}% SELL vs ${nb.buyPct}% BUY · Excel ${excelW.sellPct ?? 0}%/${excelW.buyPct ?? 0}% + Indicators ${ind.sellPct ?? 0}%/${ind.buyPct ?? 0}% + Manual ${manualW.sellPct ?? 0}%/${manualW.buyPct ?? 0}%).`
  );

  if (biasData?.breakdown) {
    const b = biasData.breakdown;
    lines.push(
      `• NIFTY 50 Excel Scanner (${b.totalStocks || stocks.length} stocks): ${b.sellTarget} Sell Target / ${b.sellStoploss} Sell SL vs ${b.buyTarget} Buy Target / ${b.buyStoploss} Buy SL (${b.gapUpCount} Gap Up, ${b.gapDownCount} Gap Down).`
    );
  }

  for (const idx of indexSummaries) {
    lines.push(
      `• ${idx.symbol} (${idx.expiry}): Spot ${formatInr(idx.spotPrice)} → Predicted ${formatInr(idx.predictedLevel)} (${idx.predictedPointsMove > 0 ? '+' : ''}${idx.predictedPointsMove} pts, ${idx.sentiment}) | PCR ${idx.pcr} | Sup ${formatInr(idx.support)} / Res ${formatInr(idx.resistance)} / Max Pain ${formatInr(idx.maxPain)}.`
    );
  }

  if (historyRecords?.length > 0) {
    const latestHist = historyRecords[0];
    lines.push(
      `• Saved History: ${historyRecords.length} daily session(s) archived (latest ${latestHist.date}: ${latestHist.niftyBias?.dominant} Bias at NIFTY ${formatInr(latestHist.niftyCmp)}).`
    );
  }

  lines.push(
    `Ask me for any stock or option contract (e.g., "RELIANCE structure, pivots & entry", "NIFTY 25600 CE", or "BANKNIFTY entry levels") for detailed pivots, swing structure, and exact entry/SL/targets.`
  );

  return {
    mode: 'market_overview',
    replyText: lines.join('\n'),
    structured: {
      mode: 'market_overview',
      niftyBias: nb,
      weights: biasData?.weights || null,
      breakdown: biasData?.breakdown || null,
      buyTargets: buyTargets.map((s) => ({ symbol: s.symbol, ltp: s.ltp, pctChange: s.pctChange, signal: s.signal })),
      sellTargets: sellTargets.map((s) => ({ symbol: s.symbol, ltp: s.ltp, pctChange: s.pctChange, signal: s.signal })),
      gapUps: gapUps.map((s) => s.symbol),
      gapDowns: gapDowns.map((s) => s.symbol),
      indices: indexSummaries,
      historyCount: historyRecords?.length || 0,
      latestHistory: historyRecords?.[0] || null,
    },
  };
}

/**
 * Computes the standard 15m + daily technical indicator bundle shared across OK JAANU & My View.
 */
export function computeInstrumentIndicators({ intradayCandles = [], dailyCandles = [] } = {}) {
  const closes15m = intradayCandles.map((c) => Number(c[4]));
  const closes1d = dailyCandles.map((c) => Number(c[4]));
  const last15m = intradayCandles.length - 1;
  const last1d = dailyCandles.length - 1;

  const rsi14 = calcRsi(closes15m, 14);
  const ema30Arr = calcEmaSeries(closes15m, 30);
  const ema100Arr = calcEmaSeries(closes15m, 100);
  const dailyEma50Arr = calcEmaSeries(closes1d, 50);
  const dailyEma200Arr = calcEmaSeries(closes1d, 200);
  const vwapObj = calcIntradayVwap(intradayCandles);
  const stObj = calcSupertrend(intradayCandles, 10, 3);
  const macdObj = calcMacd(closes15m, 12, 26, 9);
  const atrArr = calcAtrSeries(intradayCandles, 14);
  const bbObj = calcBollingerBands(closes15m, 20, 2);
  const kcObj = calcKeltnerChannel(intradayCandles, 20, 10, 2);

  return {
    rsi14: rsi14 != null ? round2(rsi14) : null,
    ema30: ema30Arr[last15m] != null ? round2(ema30Arr[last15m]) : null,
    ema100: ema100Arr[last15m] != null ? round2(ema100Arr[last15m]) : null,
    dailyEma50: dailyEma50Arr[last1d] != null ? round2(dailyEma50Arr[last1d]) : null,
    dailyEma200: dailyEma200Arr[last1d] != null ? round2(dailyEma200Arr[last1d]) : null,
    vwap: vwapObj?.value != null ? round2(vwapObj.value) : null,
    supertrend: stObj?.value != null ? round2(stObj.value) : null,
    supertrendTrend: stObj?.trend ?? null,
    macd: macdObj?.macd != null ? round2(macdObj.macd) : null,
    macdSignal: macdObj?.signal != null ? round2(macdObj.signal) : null,
    atr14: atrArr[last15m] != null ? round2(atrArr[last15m]) : null,
    bollinger: bbObj
      ? { lower: round2(bbObj.lower), middle: round2(bbObj.middle), upper: round2(bbObj.upper) }
      : null,
    keltner: kcObj
      ? { lower: round2(kcObj.lower), middle: round2(kcObj.middle), upper: round2(kcObj.upper) }
      : null,
  };
}

async function analyzeSingleInstrument({
  parsed,
  globalCtx,
  symbolQuery,
  indicatorInterval = 15,
  accessToken = '',
  fetchImpl = fetch,
}) {
  const instrument = await resolveInstrument(symbolQuery, fetchImpl);
  if (parsed.explicitStockLookup && instrument.verified === false) {
    return null;
  }
  const { symbol, label, exchange, segment } = instrument;

  // Fetch Weekly (1W), Daily (1D), Hourly (1H / 60m), Lower Intraday (15m/5m), Quote, Option Chain, AND Fundamentals + News in parallel
  let quote = null;
  let intradayCandles = [];
  let scalp5mCandles = [];
  let dailyCandles = [];
  let hourlyCandles = [];
  let weeklyCandles = [];
  let feedSource = 'public_nse_live';

  if (accessToken) {
    try {
      const now = new Date();
      const formatGrowwDate = (d) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
          d.getDate()
        ).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(
          d.getMinutes()
        ).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      const from5d = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
      const from180d = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);

      const [qS, intraS, dailyS] = await Promise.allSettled([
        fetchQuote(accessToken, { exchange, segment, tradingSymbol: symbol }, fetchImpl),
        fetchHistoricalCandles(
          accessToken,
          {
            exchange,
            segment,
            tradingSymbol: symbol,
            startTime: formatGrowwDate(from5d),
            endTime: formatGrowwDate(now),
            intervalInMinutes: Number(indicatorInterval) || 15,
          },
          fetchImpl
        ),
        fetchHistoricalCandles(
          accessToken,
          {
            exchange,
            segment,
            tradingSymbol: symbol,
            startTime: formatGrowwDate(from180d),
            endTime: formatGrowwDate(now),
            intervalInMinutes: 1440,
          },
          fetchImpl
        ),
      ]);

      if (qS.status === 'fulfilled' && qS.value?.payload) {
        quote = qS.value.payload;
        feedSource = 'groww_live';
      }
      if (intraS.status === 'fulfilled' && Array.isArray(intraS.value?.payload?.candles)) {
        intradayCandles = dedupeAndSortCandles(intraS.value.payload.candles);
      }
      if (dailyS.status === 'fulfilled' && Array.isArray(dailyS.value?.payload?.candles)) {
        dailyCandles = dedupeAndSortCandles(dailyS.value.payload.candles);
      }
    } catch {
      // Fall back cleanly to public market feed
    }
  }

  const [intraPubSettled, scalp5mSettled, dailyPubSettled, hourlyPubSettled, weeklyPubSettled, fundNewsSettled] =
    await Promise.allSettled([
      intradayCandles.length > 0 && quote
        ? Promise.resolve(null)
        : fetchPublicMarketChart(
            { tradingSymbol: symbol, exchange, intervalInMinutes: Number(indicatorInterval) || 15 },
            fetchImpl
          ),
      Number(indicatorInterval) === 5
        ? Promise.resolve(null)
        : fetchPublicMarketChart({ tradingSymbol: symbol, exchange, intervalInMinutes: 5 }, fetchImpl),
      dailyCandles.length > 0
        ? Promise.resolve(null)
        : fetchPublicMarketChart({ tradingSymbol: symbol, exchange, intervalInMinutes: 1440 }, fetchImpl),
      fetchPublicMarketChart({ tradingSymbol: symbol, exchange, intervalInMinutes: 60 }, fetchImpl),
      fetchPublicMarketChart({ tradingSymbol: symbol, exchange, intervalInMinutes: 10080 }, fetchImpl),
      analyzeStockFundamentalsAndNews({
        symbol,
        label,
        publicSlug: instrument.companySlug || instrument.publicSlug,
        isIndex: Boolean(instrument.isIndex),
        fetchImpl,
      }),
    ]);

  if (intraPubSettled.status === 'fulfilled' && intraPubSettled.value) {
    if (!quote) quote = intraPubSettled.value.quote;
    if (intradayCandles.length === 0) intradayCandles = intraPubSettled.value.candles || [];
  }
  if (scalp5mSettled.status === 'fulfilled' && scalp5mSettled.value?.candles?.length) {
    scalp5mCandles = scalp5mSettled.value.candles;
  }
  if (dailyPubSettled.status === 'fulfilled' && dailyPubSettled.value && dailyCandles.length === 0) {
    dailyCandles = dailyPubSettled.value.candles || [];
    if (!quote) quote = dailyPubSettled.value.quote;
  }
  if (hourlyPubSettled.status === 'fulfilled' && hourlyPubSettled.value?.candles?.length) {
    hourlyCandles = hourlyPubSettled.value.candles;
  }
  if (weeklyPubSettled.status === 'fulfilled' && weeklyPubSettled.value?.candles?.length) {
    weeklyCandles = weeklyPubSettled.value.candles;
  }
  const fundamentalsNews =
    fundNewsSettled.status === 'fulfilled'
      ? fundNewsSettled.value
      : { isIndex: Boolean(instrument.isIndex), fundamentals: null, newsAndEvents: null };

  const spotPrice = Number(
    quote?.last_price ||
      intradayCandles.at(-1)?.[4] ||
      dailyCandles.at(-1)?.[4] ||
      0
  );

  // Fetch Option Chain for Indices or F&O stocks
  let optionChain = null;
  const cachedIndexOi = globalCtx.oiData?.indices?.find((x) => x.symbol === symbol);
  const oiCfg = OI_INDEX_CONFIGS.find((x) => x.symbol === symbol);
  const slugToUse = instrument.publicSlug || oiCfg?.publicSlug;

  if (slugToUse && (parsed.isOptionQuery || instrument.isIndex || !cachedIndexOi)) {
    try {
      optionChain = await getOptionChainForInstrument({
        symbol,
        label,
        exchange,
        publicSlug: slugToUse,
        spotPrice,
        stepHint: oiCfg?.stepHint,
        accessToken,
        fetchImpl,
      });
    } catch {
      optionChain = cachedIndexOi || null;
    }
  } else if (cachedIndexOi) {
    optionChain = cachedIndexOi;
  }

  // Compute indicators + Multi-Timeframe (Weekly, Daily, Hourly, Lower) + Candlestick & Chart Patterns
  const indicators = computeInstrumentIndicators({ intradayCandles, dailyCandles });
  const multiTimeframe = analyzeMultiTimeframeSuite({
    weeklyCandles,
    dailyCandles,
    hourlyCandles,
    lowerCandles: intradayCandles,
    scalp5mCandles,
    lowerLabel: `${Number(indicatorInterval) || 15}m Intraday`,
    spotPrice,
  });

  const pivots = calculateAllPivots(dailyCandles, intradayCandles);
  const dailyStructure = analyzeSwingStructure(dailyCandles, spotPrice, 2);
  const intradayStructure = analyzeSwingStructure(intradayCandles, spotPrice, 2);

  const excelRaw = globalCtx.biasData?.stocks?.find(
    (s) => String(s.symbol || '').toUpperCase() === symbol
  );
  const excelRow = excelRaw ? evaluateStockExcelRow(excelRaw) : null;

  const requestedOption = parsed.isOptionQuery
    ? { strikePrice: parsed.strikePrice, optionType: parsed.optionType }
    : null;

  const entryPlan = buildTradeEntryPlan({
    symbol,
    spotPrice,
    pivots,
    dailyStructure,
    intradayStructure,
    indicators,
    optionChain,
    requestedOption,
    quote,
    multiTimeframe,
    fundamentalsNews,
  });

  const replyText = formatFocusedInstrumentReply({
    symbol,
    exchange,
    label,
    spotPrice,
    quote,
    questionFocus: parsed.questionFocus || 'full_analysis',
    entryPlan,
    indicators,
    pivots,
    dailyStructure,
    intradayStructure,
    optionChain,
    requestedOption,
    niftyBias: globalCtx.biasData?.niftyBias,
    multiTimeframe,
    fundamentalsNews,
  });

  return {
    resolvedSymbol: symbol,
    replyText,
    structured: {
      mode: parsed.isOptionQuery && entryPlan.optionSetup ? 'option' : 'instrument',
      symbol,
      label,
      exchange,
      feedSource,
      spotPrice: round2(spotPrice),
      dayChange: round2(quote?.day_change ?? 0),
      dayChangePct: round2(quote?.day_change_perc ?? 0),
      quote: {
        open: quote?.ohlc?.open ?? null,
        high: quote?.ohlc?.high ?? null,
        low: quote?.ohlc?.low ?? null,
        prevClose: quote?.ohlc?.close ?? null,
        week52High: quote?.week_52_high ?? null,
        week52Low: quote?.week_52_low ?? null,
      },
      marketStructure: {
        daily: dailyStructure,
        intraday: intradayStructure,
      },
      multiTimeframe,
      fundamentals: fundamentalsNews.fundamentals || null,
      newsAndEvents: fundamentalsNews.newsAndEvents || null,
      pivots,
      indicators,
      excelRow,
      optionChainSummary: optionChain
        ? {
            expiry: optionChain.expiry,
            lotSize: optionChain.lotSize,
            pcr: optionChain.pcr,
            oiSentiment: optionChain.oiSentiment,
            predictedLevel: optionChain.predictedLevel,
            totalCallOi: optionChain.totalCallOi,
            totalPutOi: optionChain.totalPutOi,
            totalOi: optionChain.totalOi,
            callOiChange: optionChain.callOiChange,
            putOiChange: optionChain.putOiChange,
            totalOiChange: optionChain.totalOiChange,
            levels: optionChain.levels,
          }
        : null,
      entryPlan,
      niftyBiasContext: globalCtx.biasData?.niftyBias || null,
    },
  };
}

/**
 * Main conversational & technical AI entrypoint for OK JAANU.
 */
export async function analyzeChatQuery({
  message = '',
  contextSymbol = '',
  indicatorInterval = 15,
  history = [],
  accessToken = '',
  sheetOptions = {},
  fetchImpl = fetch,
}) {
  const now = new Date();
  const ist = getDetailedIstStatus(now);
  const parsed = parseUserPrompt(message, contextSymbol, history);
  const preserveSymbol = contextSymbol || null;

  // 1. Direct general time / greeting / identity / math replies (fast, natural, zero bogus ticker lookups)
  if (parsed.mode === 'math_calc' && parsed.mathResult) {
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      ...parsed.mathResult,
    };
  }

  if (parsed.mode === 'time_date') {
    const quickCtx = await loadGlobalMarketContext({ accessToken, sheetOptions, fetchImpl }).catch(() => ({}));
    const res = buildTimeAndMarketReply(now, quickCtx?.biasData);
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      ...res,
    };
  }

  if (parsed.mode === 'greeting' || parsed.mode === 'identity') {
    const quickCtx = await loadGlobalMarketContext({ accessToken, sheetOptions, fetchImpl }).catch(() => ({}));
    const res = buildGreetingOrIdentityReply(parsed.mode, message, quickCtx?.biasData, now);
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      ...res,
    };
  }

  // 2. Trading concept explanation grounded with live data
  if (parsed.mode === 'concept') {
    const globalCtx = await loadGlobalMarketContext({ accessToken, sheetOptions, fetchImpl }).catch(() => ({}));
    const concept = matchConceptQuestion(message, globalCtx);
    const llm = await generateGroundedAiReply({
      userMessage: message,
      history,
      groundedContext: {
        concept: concept?.structured?.topic,
        niftyBias: globalCtx?.biasData?.niftyBias,
        oiIndices: globalCtx?.oiData?.indices?.map((i) => ({
          symbol: i.symbol,
          pcr: i.pcr,
          maxPain: i.levels?.maxPain,
          support: i.levels?.support,
          resistance: i.levels?.resistance,
        })),
      },
      istNowLabel: ist.istLabel,
      fetchImpl,
    });
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: llm ? llm.provider : 'ok_jaanu_ai',
      replyText: llm?.text || concept?.replyText,
      structured: concept?.structured || { mode: 'general_ai' },
    };
  }

  // 3. EOD Tips Generation & Status Report
  if (parsed.mode === 'eod_report') {
    const reportFile =
      sheetOptions.tipsReportFile ||
      (sheetOptions.dataFile ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'tips-eod-report.json') : undefined);
    const oiFile =
      sheetOptions.oiFile ||
      (sheetOptions.dataFile ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'oi-predictions.json') : DEFAULT_OI_FILE);
    const rep = await getDailyTipsReport({
      refresh: true,
      accessToken,
      oiFile,
      fetchImpl,
      reportFile,
    });
    const s = rep.summary;
    const lines = [
      `EOD Tips Report for **${rep.selectedDate}** (${rep.sessionState}):`,
      `• Total Tips Generated: **${s.totalTips}** | Targets Hit: **${s.targetsCompletedCount}** (T2: ${s.target2HitCount}, T1: ${s.target1HitCount}) | Stoploss Hit: **${s.stoplossHitCount}** | Active: **${s.activeCount}**.`,
      `• Win Rate: **${s.winRatePct}%** | Average P&L: **${s.avgPnlPct >= 0 ? '+' : ''}${s.avgPnlPct}%**.`,
    ];
    for (const item of rep.items.slice(0, 6)) {
      lines.push(
        `• **${item.symbol}** (${item.direction}, Generated ${item.generatedTimeIst}): **${item.status}** (${item.pnlPct >= 0 ? '+' : ''}${item.pnlPct}%)${
          item.completedTimeIst ? ` @ ${item.completedTimeIst}` : ''
        }.`
      );
    }
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      replyText: lines.join('\n'),
      structured: {
        mode: 'eod_report',
        report: rep,
      },
    };
  }

  // 4. My View / Top 4 Equity / Futures Suggestions
  if (parsed.mode === 'my_view' || parsed.mode === 'futures_analysis') {
    const { buildMyViewRecommendations } = await import('./myViewService.js');
    const mv = await buildMyViewRecommendations({
      accessToken,
      indicatorInterval,
      fetchImpl,
      sheetOptions,
    });
    const eq = mv.sections?.equityTips?.items || [];
    const opt = mv.sections?.indexOptions?.items || [];
    const fut = mv.sections?.futuresEntries?.items || [];
    const gann = mv.sections?.gannRecommendations?.items || [];

    const lines = [];
    if (parsed.mode === 'futures_analysis') {
      lines.push(`Live F&O Futures Contracts (**${mv.marketBiasDirection}** NIFTY Bias):`);
      for (const f of fut) {
        lines.push(
          `• **${f.contractSymbol}** (${f.instrumentType === 'STOCK_FUTURE' ? 'F&O Stock Future' : 'Index Future'}, Lot ${f.lotSize}, Generated ${f.generatedTimeIst}): **${f.direction}** @ ₹${formatInr(f.ltp)} (${f.oiBuildup}) | Entry ${f.entryZone}, SL ₹${formatInr(f.stopLoss)}, T1 ₹${formatInr(f.target1)}, T2 ₹${formatInr(f.target2)}.\n  Reason: ${f.reason}`
        );
      }
    } else {
      lines.push(`Here is your live **My View** synthesis (**${mv.marketBiasDirection}** NIFTY Bias, VIX ${mv.indiaVix?.value ?? '—'}):`);
      lines.push(`• **Origin 1 — Top ${eq.length} Equity Tips**: ${eq.map((x) => `${x.symbol} (${x.direction} @ ₹${formatInr(x.ltp)}, T1 ₹${formatInr(x.target1)})`).join(' · ') || 'None'}`);
      lines.push(`• **Origin 2 — Index Options**: ${opt.map((o) => `${o.contractName} @ ₹${formatInr(o.ltp)} (T1 ₹${formatInr(o.target1)})`).join(' · ') || 'None'}`);
      lines.push(`• **Origin 3 — Top 2 Futures**: ${fut.map((f) => `${f.contractSymbol} (${f.direction}, ${f.oiBuildup})`).join(' · ') || 'None'}`);
      lines.push(`• **Origin 4 — Gann Sq 9 (≤ 0.002%)**: ${gann.length ? gann.map((g) => `${g.symbol} (${g.signal} @ ${g.matchedLevel?.errPct}%)`).join(' · ') : '0 qualifying right now'}`);
    }

    const llm = await generateGroundedAiReply({
      userMessage: message,
      history,
      groundedContext: {
        niftyBias: mv.niftyBias,
        indiaVix: mv.indiaVix,
        equityTips: eq.map((x) => ({ symbol: x.symbol, direction: x.direction, ltp: x.ltp, sl: x.stopLoss, t1: x.target1, reason: x.reason })),
        indexOptions: opt.map((o) => ({ contractName: o.contractName, ltp: o.ltp, pcr: o.pcr, sl: o.stopLoss, t1: o.target1 })),
        futuresEntries: fut.map((f) => ({ contractSymbol: f.contractSymbol, instrumentType: f.instrumentType, direction: f.direction, ltp: f.ltp, oiBuildup: f.oiBuildup, sl: f.stopLoss, t1: f.target1 })),
        gann: gann.map((g) => ({ symbol: g.symbol, signal: g.signal, entry: g.entryPrice, sl: g.stopLoss, t1: g.target1 })),
      },
      istNowLabel: ist.istLabel,
      fetchImpl,
    });

    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: llm ? llm.provider : 'ok_jaanu_ai',
      replyText: llm?.text || lines.join('\n'),
      structured: {
        mode: 'my_view',
        myView: mv,
      },
    };
  }

  // 5. Gann Square of 9 queries
  if (parsed.mode === 'gann_scan' || parsed.mode === 'gann_symbol') {
    const gannFile =
      sheetOptions.gannFile ||
      (sheetOptions.dataFile ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-nifty100.json') : undefined);
    const gannStateFile =
      sheetOptions.gannStateFile ||
      (sheetOptions.gannFile
        ? sheetOptions.gannFile.replace(/[^\\/]+$/, 'gann-session-state.json')
        : sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-session-state.json')
          : undefined);
    const scan = await scanNifty100GannEntries({
      accessToken,
      gannFile,
      gannStateFile,
      fetchImpl,
      ...(sheetOptions.gannSymbols ? { symbols: sheetOptions.gannSymbols } : {}),
      ...(sheetOptions.dataFile ? { dataFile: sheetOptions.dataFile } : {}),
    });

    if (parsed.mode === 'gann_symbol' && parsed.querySymbol) {
      const hit = scan.stocks?.find((s) => s.symbol === parsed.querySymbol);
      const calc = hit ? calculateGannSquareOf9(hit.prevClose) : null;
      if (hit && calc) {
        return {
          timestamp: now.toISOString(),
          intent: parsed,
          resolvedSymbol: hit.symbol,
          assistantEngine: 'ok_jaanu_ai',
          replyText:
            `Gann Square of 9 levels for **${hit.symbol}** (Prev Close ₹${formatInr(hit.prevClose)}, Current LTP ₹${formatInr(hit.ltp)}, Status: **${hit.signal}**):\n` +
            `• Buy Above **₹${formatInr(calc.buyEntry)}** (SL ₹${formatInr(calc.buyStopLoss)}) → Targets ${calc.buyTargets.map((t) => `₹${formatInr(t)}`).join(' · ')}\n` +
            `• Sell Below **₹${formatInr(calc.sellEntry)}** (SL ₹${formatInr(calc.sellStopLoss)}) → Targets ${calc.sellTargets.map((t) => `₹${formatInr(t)}`).join(' · ')}\n` +
            `• ${hit.accurateReason}`,
          structured: { mode: 'general_ai', topic: `${hit.symbol} Gann Square of 9` },
        };
      }
    }

    const activeList = [...(scan.sellSuggested || []), ...(scan.buySuggested || [])];
    const reply =
      activeList.length > 0
        ? `Gann Square of 9 Live Filter (${scan.totalTracked} tracked, strict ≤ 0.002% H/L match): **${activeList.length} active signal(s)**\n` +
          activeList
            .map(
              (s) =>
                `• **${s.symbol}** (${s.signal} · ${s.matchedLevel?.name}, Error ${s.matchedLevel?.errPct}%): Entry ₹${formatInr(s.activeEntry)}, SL ₹${formatInr(s.activeStopLoss)}, T1 ₹${formatInr(s.activeTargets?.[0])}`
            )
            .join('\n')
        : `Scanned **${scan.totalTracked}** NIFTY 100 stocks under the strict **≤ 0.002%** Gann Square of 9 filter — **0 stocks** currently hold an unbroken Resistance-High or Support-Low match (${scan.removedStocks?.length || 0} removed after breaking kept levels).`;
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      replyText: reply,
      structured: { mode: 'general_ai', topic: 'Gann Sq 9 Scanner' },
    };
  }

  // 6. Hedging Strategy query
  if (parsed.mode === 'hedge_strategy') {
    const hedge = await getNiftyHedgingSuggestion({
      indicatorInterval,
      accessToken,
      fetchImpl,
      ...sheetOptions,
    });
    const p = hedge.primaryStrategy;
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: 'NIFTY',
      assistantEngine: 'ok_jaanu_ai',
      replyText:
        `Recommended **${p.name}** (${p.biasLabel} · VIX ${hedge.inputs?.vix?.value ?? '—'}):\n` +
        `• Legs: ${p.legs.map((l) => `${l.side} ${l.strike} ${l.type} @ ₹${formatInr(l.ltp)}`).join(' + ')}\n` +
        `• Max Profit: **₹${formatInr(p.payoff?.maxProfitPerLot)}** | Max Loss: **₹${formatInr(p.payoff?.maxLossPerLot)}** (${p.payoff?.netType})\n` +
        `• Thesis: ${p.rationale || hedge.summary}`,
      structured: { mode: 'general_ai', topic: 'NIFTY Hedge Strategy' },
    };
  }

  const globalCtx = await loadGlobalMarketContext({ accessToken, sheetOptions, fetchImpl });

  // 6b. Meta follow-up ("summarize", "in short", "elaborate", "what did i ask")
  if (parsed.mode === 'followup_meta') {
    const fu = buildFollowupSummaryOrMore({ message, history, ist });
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      ...fu,
    };
  }

  // 6c. Market prediction / up-or-down verdict
  if (parsed.mode === 'market_direction_verdict') {
    const indiaVix = await fetchIndiaVix(fetchImpl).catch(() => null);
    const verdict = buildMarketVerdictResponse({
      biasData: globalCtx.biasData,
      oiData: globalCtx.oiData,
      indiaVix,
    });
    const llm = await generateGroundedAiReply({
      userMessage: message,
      history,
      groundedContext: {
        niftyBias: globalCtx.biasData?.niftyBias,
        oi: globalCtx.oiData?.indices,
        indiaVix,
      },
      istNowLabel: ist.istLabel,
      fetchImpl,
    });
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: 'NIFTY',
      assistantEngine: llm ? llm.provider : 'ok_jaanu_ai',
      ...verdict,
      replyText: llm?.text || verdict.replyText,
    };
  }

  // 6d. Best Index Option Suggestion (from Market Bias + Live OI & Levels)
  if (parsed.mode === 'suggest_best_option') {
    const { buildMyViewRecommendations } = await import('./myViewService.js');
    const mv = await buildMyViewRecommendations({
      accessToken,
      indicatorInterval,
      fetchImpl,
      sheetOptions,
    });
    const optItems = (mv.sections?.indexOptions?.items || []).filter(
      (o) => !parsed.querySymbol || o.symbol === parsed.querySymbol
    );
    const list = optItems.length > 0 ? optItems : mv.sections?.indexOptions?.items || [];
    const lines = [
      `Top Index Option Suggestions based on **${mv.marketBiasDirection}** NIFTY Bias + Live OI & Levels:`,
      ...list.map(
        (o) =>
          `• **${o.contractName}** (${o.expiry}, Lot ${o.lotSize}) @ **₹${formatInr(o.ltp)}** | Entry **${o.entryZone}**, SL **₹${formatInr(
            o.stopLoss
          )}**, T1 **₹${formatInr(o.target1)}**, T2 **₹${formatInr(o.target2)}**\n  Reason: ${o.reason}`
      ),
    ];
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: list[0]?.symbol || preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      replyText: lines.join('\n'),
      structured: {
        mode: 'my_view',
        myView: mv,
      },
    };
  }

  // 6e. Intelligent Top BUY / SELL / MTF+Fundamentals+News Stock Screener
  if (parsed.mode === 'screen_stocks') {
    const side = parsed.side || 'AUTO';
    const gannFile =
      sheetOptions.gannFile ||
      (sheetOptions.dataFile ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-nifty100.json') : undefined);
    const gannStateFile =
      sheetOptions.gannStateFile ||
      (sheetOptions.gannFile
        ? sheetOptions.gannFile.replace(/[^\\/]+$/, 'gann-session-state.json')
        : sheetOptions.dataFile
          ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'gann-session-state.json')
          : undefined);

    const gannScan = await scanNifty100GannEntries({
      accessToken,
      gannFile,
      gannStateFile,
      fetchImpl,
      ...(sheetOptions.gannSymbols ? { symbols: sheetOptions.gannSymbols } : {}),
      ...(sheetOptions.dataFile ? { dataFile: sheetOptions.dataFile } : {}),
    }).catch(() => ({ sellSuggested: [], buySuggested: [] }));

    const niftyDom = String(globalCtx.biasData?.niftyBias?.dominant || 'NEUTRAL').toUpperCase();
    const effectiveSide =
      side === 'AUTO'
        ? niftyDom === 'BUY' || niftyDom === 'BULLISH'
          ? 'BUY'
          : niftyDom === 'SELL' || niftyDom === 'BEARISH'
            ? 'SELL'
            : 'BOTH'
        : side;

    const stocks = (globalCtx.biasData?.stocks || [])
      .filter((s) => Number(s.ltp) > 0 && Number(s.prevClose) > 0)
      .map(evaluateStockExcelRow);

    const pool = stocks
      .filter((s) => {
        if (side === 'BUY') return s.isBuyTarget || s.isGapUp || s.isBuyStoploss || s.pctChange > 0;
        if (side === 'SELL') return s.isSellTarget || s.isGapDown || s.isSellStoploss || s.pctChange < 0;
        return true;
      })
      .sort((a, b) => {
        const calcPre = (row) => {
          if (side === 'BUY') {
            return (row.isBuyTarget ? 50 : row.isGapUp ? 35 : row.isBuyStoploss ? 20 : 0) + row.pctChange * 8;
          }
          if (side === 'SELL') {
            return (row.isSellTarget ? 50 : row.isGapDown ? 35 : row.isSellStoploss ? 20 : 0) + Math.abs(Math.min(0, row.pctChange)) * 8;
          }
          const biasBonus =
            (effectiveSide === 'BUY' && (row.isBuyTarget || row.isGapUp || row.pctChange > 0)) ||
            (effectiveSide === 'SELL' && (row.isSellTarget || row.isGapDown || row.pctChange < 0))
              ? 18
              : 0;
          return (
            biasBonus +
            (row.isBuyTarget || row.isSellTarget ? 45 : row.isGapUp || row.isGapDown ? 30 : 10) +
            Math.abs(row.pctChange) * 8
          );
        };
        return calcPre(b) - calcPre(a);
      })
      .slice(0, side === 'AUTO' ? 4 : 3);

    const inspected = await Promise.allSettled(
      pool.map((row) =>
        analyzeSingleInstrument({
          parsed: { ...parsed, questionFocus: 'full_analysis', isOptionQuery: false, explicitStockLookup: false },
          globalCtx,
          symbolQuery: row.symbol,
          indicatorInterval,
          accessToken,
          fetchImpl,
        }).then((res) => ({ row, res }))
      )
    );

    const screenedCandidates = [];
    for (const entry of inspected) {
      if (entry.status !== 'fulfilled' || !entry.value?.res) continue;
      const { row, res: instRes } = entry.value;
      const st = instRes.structured;
      const ep = st.entryPlan;
      const atr = Number(st.indicators?.atr14 || Math.max(row.ltp * 0.008, 2));

      const tradeDir =
        side === 'BUY' || side === 'SELL'
          ? side
          : ep.bias === 'BEARISH' || (ep.bias !== 'BULLISH' && row.pctChange < 0)
            ? 'SELL'
            : 'BUY';

      let sl = ep.stopLoss;
      let t1 = ep.target1;
      let t2 = ep.target2;
      let eZone = `₹${formatInr(ep.entryLow)} – ₹${formatInr(ep.entryHigh)}`;
      if (tradeDir === 'BUY' && (sl >= row.ltp || t1 <= row.ltp)) {
        sl = round2(Math.max(1, row.ltp - atr * 1.2));
        const rsk = Math.max(1, row.ltp - sl);
        t1 = round2(row.ltp + rsk * 1.5);
        t2 = round2(row.ltp + rsk * 2.4);
        eZone = `₹${formatInr(row.ltp - atr * 0.15)} – ₹${formatInr(row.ltp + atr * 0.1)}`;
      } else if (tradeDir === 'SELL' && (sl <= row.ltp || t1 >= row.ltp)) {
        sl = round2(row.ltp + atr * 1.2);
        const rsk = Math.max(1, sl - row.ltp);
        t1 = round2(row.ltp - rsk * 1.5);
        t2 = round2(row.ltp - rsk * 2.4);
        eZone = `₹${formatInr(row.ltp - atr * 0.1)} – ₹${formatInr(row.ltp + atr * 0.15)}`;
      }

      // Compute holistic score combining MTF alignment, Candle/Chart patterns, Fundamentals & News Trends
      let compositeScore = Math.abs(Number(ep.score || 0)) * 8 + Math.abs(Number(row.pctChange || 0)) * 5;
      if (st.multiTimeframe?.dominantMtfBias === (tradeDir === 'BUY' ? 'BULLISH' : 'BEARISH')) compositeScore += 18;
      const firstCandle = st.multiTimeframe?.allCandlePatterns?.[0];
      const firstChart = st.multiTimeframe?.allChartPatterns?.[0];
      if (firstCandle) compositeScore += 8;
      if (firstChart) compositeScore += 10;
      if (st.fundamentals?.verdict === 'FUNDAMENTALLY STRONG') compositeScore += 8;
      if (
        (tradeDir === 'BUY' && st.newsAndEvents?.sentiment === 'POSITIVE TREND') ||
        (tradeDir === 'SELL' && st.newsAndEvents?.sentiment === 'NEGATIVE / CAUTIOUS')
      ) {
        compositeScore += 10;
      }

      const mtfFramesText = st.multiTimeframe?.timeframes
        ? [
            st.multiTimeframe.timeframes.weekly,
            st.multiTimeframe.timeframes.daily,
            st.multiTimeframe.timeframes.hourly,
            st.multiTimeframe.timeframes.lower,
            st.multiTimeframe.timeframes.scalp5m,
          ]
            .filter((tf) => tf?.available)
            .map((tf) => `${tf.label.replace(/\s*\([^)]*\)/, '').trim()}:${tf.bias}`)
            .join('/')
        : ep.bias;

      const candleNote = firstCandle ? ` · Candle: ${firstCandle.name} (${firstCandle.timeframe})` : '';
      const chartNote = firstChart ? ` · Chart: ${firstChart.name} (${firstChart.status})` : '';
      const fundNote = st.fundamentals?.verdict
        ? ` · Fund: ${st.fundamentals.verdict} (ROE ${st.fundamentals.roePct ?? '—'}%, P/E ${st.fundamentals.peRatio ?? '—'})`
        : '';
      const newsNote = st.newsAndEvents?.sentiment
        ? ` · News: ${st.newsAndEvents.sentiment}${
            st.newsAndEvents.events?.[0] ? ` [${st.newsAndEvents.events[0].eventType}]` : ''
          }`
        : '';

      screenedCandidates.push({
        symbol: row.symbol,
        direction: tradeDir,
        ltp: row.ltp,
        pctChange: row.pctChange,
        badge: `${row.signal} (${ep.bias})`,
        entryZone: eZone,
        stopLoss: sl,
        target1: t1,
        target2: t2,
        convictionScore: round2(compositeScore),
        mtfAlignment: st.multiTimeframe?.alignmentLabel || null,
        mtfBreakdown: mtfFramesText,
        candlePattern: firstCandle ? `${firstCandle.name} (${firstCandle.timeframe})` : null,
        chartPattern: firstChart ? `${firstChart.name}` : null,
        fundamentalVerdict: st.fundamentals?.verdict || null,
        newsSentiment: st.newsAndEvents?.sentiment || null,
        topHeadline: st.newsAndEvents?.headlines?.[0]?.title || null,
        reason: `${row.signal}; MTF [${mtfFramesText}]${candleNote}${chartNote}${fundNote}${newsNote}; RSI ${st.indicators?.rsi14 ?? '—'}, VWAP ₹${formatInr(
          st.indicators?.vwap
        )}.`,
      });
    }

    screenedCandidates.sort((a, b) => Number(b.convictionScore || 0) - Number(a.convictionScore || 0));

    const gannMatches = side === 'BUY'
      ? gannScan.buySuggested || []
      : side === 'SELL'
        ? gannScan.sellSuggested || []
        : [...(gannScan.sellSuggested || []), ...(gannScan.buySuggested || [])];

    const screenOut = buildStockScreenResponse({
      side,
      biasData: globalCtx.biasData,
      candidates: screenedCandidates,
      gannMatches,
    });

    const llm = await generateGroundedAiReply({
      userMessage: message,
      history,
      groundedContext: screenOut.structured,
      istNowLabel: ist.istLabel,
      fetchImpl,
    });

    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: screenedCandidates[0]?.symbol || gannMatches[0]?.symbol || preserveSymbol,
      assistantEngine: llm ? llm.provider : 'ok_jaanu_ai',
      ...screenOut,
      replyText: llm?.text || screenOut.replyText,
    };
  }

  // 7. Side-by-side Comparison ("RELIANCE vs TCS")
  if (parsed.mode === 'compare' && Array.isArray(parsed.symbols) && parsed.symbols.length >= 2) {
    const [aRes, bRes] = await Promise.all([
      analyzeSingleInstrument({
        parsed: { ...parsed, questionFocus: 'full_analysis', isOptionQuery: false },
        globalCtx,
        symbolQuery: parsed.symbols[0],
        indicatorInterval,
        accessToken,
        fetchImpl,
      }),
      analyzeSingleInstrument({
        parsed: { ...parsed, questionFocus: 'full_analysis', isOptionQuery: false },
        globalCtx,
        symbolQuery: parsed.symbols[1],
        indicatorInterval,
        accessToken,
        fetchImpl,
      }),
    ]);

    if (aRes && bRes) {
      const a = aRes.structured;
      const b = bRes.structured;
      const aAbs = Math.abs(Number(a.entryPlan.score || 0));
      const bAbs = Math.abs(Number(b.entryPlan.score || 0));
      const winner = aAbs >= bAbs ? a : b;
      const compareText =
        `Side-by-Side Comparison: **${a.symbol}** vs **${b.symbol}**\n` +
        `• **${a.symbol}**: ₹${formatInr(a.spotPrice)} (${a.dayChangePct >= 0 ? '+' : ''}${a.dayChangePct}%) | Bias **${a.entryPlan.bias}** (Score ${a.entryPlan.score}) | RSI ${a.indicators.rsi14 ?? '—'} | Entry ${a.entryPlan.entryLow}–${a.entryPlan.entryHigh}, SL ₹${formatInr(a.entryPlan.stopLoss)}, T1 ₹${formatInr(a.entryPlan.target1)}\n` +
        `• **${b.symbol}**: ₹${formatInr(b.spotPrice)} (${b.dayChangePct >= 0 ? '+' : ''}${b.dayChangePct}%) | Bias **${b.entryPlan.bias}** (Score ${b.entryPlan.score}) | RSI ${b.indicators.rsi14 ?? '—'} | Entry ${b.entryPlan.entryLow}–${b.entryPlan.entryHigh}, SL ₹${formatInr(b.entryPlan.stopLoss)}, T1 ₹${formatInr(b.entryPlan.target1)}\n` +
        `• **AI Edge Verdict**: **${winner.symbol}** shows cleaner multi-indicator conviction right now (${winner.entryPlan.bias}, ${winner.entryPlan.action}).`;

      return {
        timestamp: now.toISOString(),
        intent: parsed,
        resolvedSymbol: winner.symbol,
        assistantEngine: 'ok_jaanu_ai',
        replyText: compareText,
        structured: {
          mode: 'comparison',
          items: [a, b],
        },
      };
    }
  }

  // 8. Market overview mode
  if (parsed.mode === 'market_overview') {
    const overview = buildMarketOverviewResponse({
      ...globalCtx,
      isGreeting: Boolean(parsed.isGreeting),
    });
    const llm = await generateGroundedAiReply({
      userMessage: message,
      history,
      groundedContext: overview.structured,
      istNowLabel: ist.istLabel,
      fetchImpl,
    });
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: contextSymbol || 'NIFTY',
      assistantEngine: llm ? llm.provider : 'ok_jaanu_ai',
      ...overview,
      replyText: llm?.text || overview.replyText,
    };
  }

  // 9. General non-stock fallback question (e.g., general conversation / unverified word)
  if (parsed.mode === 'general_ai') {
    const llm = await generateGroundedAiReply({
      userMessage: message,
      history,
      groundedContext: {
        istClock: ist,
        niftyBias: globalCtx?.biasData?.niftyBias || null,
        activeContextSymbol: contextSymbol || null,
      },
      istNowLabel: ist.istLabel,
      fetchImpl,
    });
    const fallbackText =
      llm?.text ||
      `I understood your question: "${message}". At the moment (${ist.istLabel}, ${ist.marketSession}), I don't recognize a specific NSE/BSE stock or Ghost Trader command in that message.\n` +
        `Try asking me about:\n` +
        `• Current time / market hours ("is the market open?")\n` +
        `• Any live stock or option ("what is RELIANCE RSI?", "should I buy TCS?", "NIFTY 25600 PE")\n` +
        `• My View tips, Gann Sq 9 picks, Futures contracts, or today's EOD report\n` +
        `• Trading math ("calculate 2% risk on 100000") or trading concepts ("what is PCR?")`;
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: llm ? llm.provider : 'ok_jaanu_ai',
      replyText: fallbackText,
      structured: { mode: 'general_ai', topic: 'Assistant Reply' },
    };
  }

  // 10. Specific Instrument or Option query (returns null ONLY when strict ticker validation rejects fuzzy noise)
  const analysis = await analyzeSingleInstrument({
    parsed,
    globalCtx,
    symbolQuery: parsed.querySymbol,
    indicatorInterval,
    accessToken,
    fetchImpl,
  });

  if (!analysis) {
    const indiaVix = await fetchIndiaVix(fetchImpl).catch(() => null);
    const llm = await generateGroundedAiReply({
      userMessage: message,
      history,
      groundedContext: {
        istClock: ist,
        niftyBias: globalCtx?.biasData?.niftyBias || null,
        indiaVix,
        note: `The user asked: "${message}". Respond directly and helpfully without inventing tickers.`,
      },
      istNowLabel: ist.istLabel,
      fetchImpl,
    });
    return {
      timestamp: now.toISOString(),
      intent: { ...parsed, mode: 'general_ai' },
      resolvedSymbol: preserveSymbol,
      assistantEngine: llm ? llm.provider : 'ok_jaanu_ai',
      replyText:
        llm?.text ||
        `I want to make sure I answer "${message}" accurately. Right now at **${ist.istLabel}** (${ist.marketSession}), try phrasing what you need:\n` +
          `• **Buy/Sell Stock Ideas**: *"suggest a top buy stock"*, *"suggest a sell stock"*, or *"show My View tips"*\n` +
          `• **Stock / Option Analysis**: *"RELIANCE RSI & entry"*, *"should I buy TCS?"*, *"NIFTY 25600 PE"*, or *"compare TCS vs INFY"*\n` +
          `• **Reports / Hedging / Concepts / Math**: *"EOD report"*, *"NIFTY hedge strategy"*, *"what is PCR?"*, or *"calculate 2% risk on 100000"*`,
      structured: { mode: 'general_ai', topic: 'Assistant Clarification' },
    };
  }

  const llm = await generateGroundedAiReply({
    userMessage: message,
    history,
    groundedContext: analysis.structured,
    istNowLabel: ist.istLabel,
    fetchImpl,
  });

  return {
    timestamp: now.toISOString(),
    intent: parsed,
    resolvedSymbol: analysis.resolvedSymbol,
    assistantEngine: llm ? llm.provider : 'ok_jaanu_ai',
    replyText: llm?.text || analysis.replyText,
    structured: analysis.structured,
  };
}
