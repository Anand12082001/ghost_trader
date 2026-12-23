import path from 'node:path';
import { generateGroundedAiReply, sanitizeAndVerifyLlmReply } from './aiAssistantClient.js';
import { analyzeStockFundamentalsAndNews } from './fundamentalsNewsService.js';
import { calculateGannSquareOf9, scanNifty100GannEntries } from './gannSq9Service.js';
import { analyzeMcxCommodity, getMcxMarketHoursStatus } from './mcxCommodityService.js';
import { analyzeMultiTimeframeSuite } from './patternRecognition.js';
import { analyzeSmartMoneyConcepts } from './smcIndicatorService.js';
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
  CORPORATE_ALIASES,
  DEFAULT_INSTRUMENT_MASTER_FILE,
  INDEX_SHORTCUTS,
  computeFuzzySimilarity,
  detectUserLanguage,
  extractEntityCandidatesSync,
  loadInstrumentMaster,
  resolveSingleCandidate,
  resolveUniversalQuery,
} from './symbolResolverService.js';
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

const NAME_TO_SYMBOL_ALIASES = Object.fromEntries(
  Object.entries(CORPORATE_ALIASES).map(([k, v]) => [k, v.symbol])
);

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

function detectRequestedIndicator(message = '') {
  const m = String(message || '').trim();
  if (!m) return null;
  if (/\b(FUNDAMENTAL|FUNDAMENTALS|NEWS|EVENTS?|ALL|FULL|DETAILED|MARKET\s+STRUCTURE|AND\s+ENTRY|COMPARE|VS|VERSUS)\b/i.test(m)) {
    return null;
  }
  const matches = [];
  if (/\b(SMC|SMART\s+MONEY|ORDER\s*BLOCKS?|FVG|FAIR\s+VALUE\s+GAPS?|CHOCH|LIQUIDITY\s*SWEEPS?|PREMIUM\s*DISCOUNT|BSL|SSL|\bBOS\b)\b/i.test(m)) {
    matches.push('SMC');
  }
  if (/\b(RSI|RELATIVE\s+STRENGTH)\b/i.test(m)) matches.push('RSI');
  if (/\b(VWAP|VOLUME\s+WEIGHTED)\b/i.test(m)) matches.push('VWAP');
  if (/\b(SUPERTREND)\b/i.test(m)) matches.push('SUPERTREND');
  if (/\b(MACD)\b/i.test(m)) matches.push('MACD');
  if (/\b(EMA|EMAs|MOVING\s+AVERAGE)\b/i.test(m)) matches.push('EMA');
  if (/\b(BOLLINGER|BB\s*BANDS?)\b/i.test(m)) matches.push('BOLLINGER');
  if (/\b(ATR|AVERAGE\s+TRUE\s+RANGE)\b/i.test(m)) matches.push('ATR');
  if (/\b(CPR|CENTRAL\s+PIVOT\s+RANGE)\b/i.test(m)) matches.push('CPR');
  if (/\b(PCR|MAX\s*PAIN|OPEN\s*INTEREST|\bOI\b)\b/i.test(m)) matches.push('OI_PCR');

  return matches.length === 1 ? matches[0] : null;
}

function detectQuestionFocus(message) {
  const specificIndicator = detectRequestedIndicator(message);
  if (specificIndicator) return 'indicators_only';
  const wantsFund = /\b(FUNDAMENTAL|FUNDAMENTALS|VALUATION|PE\s*RATIO|ROE|ROCE|DEBT|EPS|EARNINGS|REVENUE|FINANCIALS?|SHAREHOLDING|PLEDGE|FII|DII|DIVIDEND|BALANCE\s*SHEET|FUNDAMENTALLY)\b/i.test(message);
  const wantsNews = /\b(NEWS|HEADLINE|HEADLINES|CURRENT\s+EVENTS?|FINANCIAL\s+EVENTS?|CORPORATE\s+ACTION|RESULTS?\s+DATE|ANNOUNCEMENT|BONUS|SPLIT|BUYBACK)\b/i.test(message);
  const wantsHourlyFollowup = /^(AND\s+THE|WHAT\s+ABOUT\s+THE|HOW\s+ABOUT\s+THE|SHOW|CHECK)?\s*(1\s*HOUR|1H|HOURLY)\b/i.test(message.trim());
  const wantsMtfPatterns = /\b(PATTERN|PATTERNS|CANDLE|CANDLESTICK|CANDLESTICKS|WEEKLY|DAILY|HOURLY|MULTI\s*TIMEFRAME|MTF|ENGULFING|HAMMER|DOJI|HEAD\s+AND\s+SHOULDERS|DOUBLE\s+TOP|DOUBLE\s+BOTTOM|TRIANGLE|WEDGE|FLAG)\b/i.test(message);
  const wantsEntry = /\b(ENTRY|STOPLOSS|STOP\s*LOSS|SL|TARGET|TARGETS|TGT|TIP|TIPS)\b/i.test(message);

  const combinedAspects = [wantsFund, wantsNews, wantsMtfPatterns].filter(Boolean).length;
  if (combinedAspects >= 2) {
    return 'full_analysis';
  }
  if (wantsHourlyFollowup) return 'hourly_1h';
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
  if (/\b(WHAT\s+IS\s+.*(PRICE|LTP|CMP|RATE)|CURRENT\s+PRICE|TRADING\s+AT|HOW\s+MUCH\s+IS|(SHARE|STOCK)\s+PRICE|^(?:\w+\s+)?PRICE\??$)\b/i.test(message)) {
    return 'price_only';
  }
  return 'full_analysis';
}

/**
 * Parses natural-language English & Hinglish user prompts into structured intents,
 * guaranteeing explicit casual stock/commodity names override stale contextSymbol.
 */
export function parseUserPrompt(rawMessage = '', contextSymbol = '', _history = []) {
  const message = String(rawMessage || '').trim();
  const upper = message.toUpperCase();
  const specificIndicator = detectRequestedIndicator(message);
  const questionFocus = specificIndicator ? 'indicators_only' : detectQuestionFocus(message);
  const language = detectUserLanguage(message);

  // 1. Check general non-ticker intents FIRST (clock, market hours, greetings, identity, math, concepts)
  const isTimeDateQuery =
    /\b(WHAT\s*(IS|'S)?\s*(THE\s*)?(TIME|DATE|DAY)|TIME\s*NOW|CURRENT\s*TIME|TODAY'?S?\s*DATE|WHAT\s*TIME\s*IS\s*IT|IS\s*(THE\s*)?(MARKET|MCX)\s*OPEN|(MARKET|MCX)\s*(TIMING|HOURS|OPEN|CLOSE)|WHEN\s*DOES\s*(MARKET|NSE|BSE|MCX)\s*(OPEN|CLOSE))\b/i.test(
      message
    ) || /^TIME\??$/i.test(message);

  if (isTimeDateQuery) {
    return { mode: 'time_date', language, querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  const isIdentityQuery =
    /\b(WHO\s+ARE\s+YOU|WHAT\s+IS\s+OK\s*JAANU|WHAT\s+CAN\s+YOU\s+DO|YOUR\s+CAPABILITIES|HOW\s+DOES\s+GHOST\s+TRADER|FEATURES|HELP\s+ME)\b/i.test(
      message
    ) || /^HELP\??$/i.test(message);

  if (isIdentityQuery) {
    return { mode: 'identity', language, querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  const isGreetingSmalltalk =
    /^(HI|HELLO|HEY|GOOD\s+(MORNING|AFTERNOON|EVENING|NIGHT)|HOW\s+ARE\s+YOU|WHAT'?S\s+UP|THANKS?|THANK\s+YOU|OKAY|OK|GOT\s+IT|MAKES\s+SENSE|NICE|GREAT|AWESOME|COOL|BYE|GOODBYE|NAMASTE)[!.?\s]*$/i.test(
      message
    ) || /^(HI|HELLO|HEY)\s+(OK\s*)?JAANU[!.?\s]*$/i.test(message);

  if (isGreetingSmalltalk) {
    return {
      mode: 'greeting',
      language,
      isGreeting: true,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (
    /\b(WHAT\s+DID\s+I\s+(ASK|SAY)|IN\s+SHORT|SUMMARIZE|SUMMARY\s+PLEASE|TLDR|ELABORATE|TELL\s+ME\s+MORE)\b/i.test(
      message
    )
  ) {
    return { mode: 'followup_meta', language, querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  const mathAttempt = handleMathOrRiskQuery(message);
  if (mathAttempt) {
    return {
      mode: 'math_calc',
      language,
      mathResult: mathAttempt,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  // Run universal entity extractor synchronously (splits compare/lists, strips English+Hinglish noise, separates pronouns)
  const extraction = extractEntityCandidatesSync(message, contextSymbol);

  const isConcept = matchConceptQuestion(message, {});
  if (isConcept && extraction.candidates.length === 0) {
    return {
      mode: 'concept',
      language,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  // Dedicated Ghost Trader module modes (when no conflicting commodity or stock entity overrides)
  if (/\b(EOD\s*REPORT|TIPS?\s*REPORT|TIP\s*STATUS|TARGETS?\s*HIT|WIN\s*RATE|ACTIVE\s*TIPS|CALL\s*REPORT|HOW\s+DID\s+TIPS)\b/i.test(message)) {
    return { mode: 'eod_report', language, querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  if (/\b(SCANNER|SUPERTREND\s*SCAN|1H\s*15M\s*SCAN|4H\s*1H\s*SCAN|1D\s*4H\s*SCAN|F\s*&\s*O\s*SCAN|MY\s*VIEW|4\s*ORIGINS?|TOP\s*4|TODAY'?S?\s*TIPS|ALL\s+TIPS)\b/i.test(message)) {
    return { mode: 'scanner', language, querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  if (/\b(GANN|SQUARE\s+OF\s+9|SQ\s*9)\b/i.test(message)) {
    const gSym = extraction.candidates[0]?.text?.toUpperCase() || null;
    return {
      mode: gSym ? 'gann_symbol' : 'gann_scan',
      language,
      querySymbol: gSym ? NAME_TO_SYMBOL_ALIASES[gSym] || gSym : null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  // Commodity check BEFORE generic futures check so "crude oil future" goes to MCX commodity mode!
  const hasCommodity = extraction.candidates.some((c) => c.type === 'commodity');
  if (hasCommodity) {
    const firstComm = extraction.candidates.find((c) => c.type === 'commodity');
    return {
      mode: 'commodity',
      language,
      questionFocus,
      querySymbol: firstComm.text.toUpperCase(),
      extraction,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (
    /\b(FUTURES?|FUT\s+CONTRACTS?|SHORT\s+BUILDUP|LONG\s+BUILDUP|STOCK\s+FUT)\b/i.test(message) &&
    (extraction.candidates.length === 0 || /\b(MY\s*VIEW|INDEX\s+FUTURES?|TOP\s*2)\b/i.test(message))
  ) {
    return {
      mode: 'futures_analysis',
      language,
      querySymbol: extraction.candidates[0]?.text?.toUpperCase() || null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (/\b(HEDGE|HEDGING|IRON\s+CONDOR|CREDIT\s+SPREAD|DEBIT\s+SPREAD|BULL\s+CALL\s+SPREAD|BEAR\s+CALL\s+SPREAD)\b/i.test(message)) {
    return { mode: 'hedge_strategy', language, querySymbol: 'NIFTY', isOptionQuery: true, strikePrice: null, optionType: null };
  }

  const hasOptionWords = /\b(OPTION|OPTIONS|CE|PE|CALL|PUT)\b/i.test(upper);
  const hasStrikeNum = /\d{3,6}/.test(upper);
  const isAdvisoryAsk =
    /\b(SUGGEST|RECOMMEND|PICK|WHICH|BEST|TOP|FIND|ANY|GIVE|SHOULD\s+I|WHAT\s+TO|IDEAS?|TIPS?)\b/i.test(message);

  if (
    hasOptionWords &&
    !hasStrikeNum &&
    isAdvisoryAsk &&
    (extraction.candidates.length === 0 ||
      extraction.candidates.every((c) => ['NIFTY', 'BANKNIFTY', 'SENSEX'].includes(c.text.toUpperCase())))
  ) {
    return {
      mode: 'suggest_best_option',
      language,
      querySymbol: extraction.candidates[0]?.text?.toUpperCase() || null,
      isOptionQuery: true,
      strikePrice: null,
      optionType: null,
    };
  }

  const asksStockSelection =
    extraction.candidates.length === 0 &&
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
      language,
      side,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (
    /\b(WILL\s+(THE\s*)?(MARKET|NIFTY|BANKNIFTY|SENSEX)\s+(GO\s+)?(UP|DOWN|CRASH|RALLY)|UP\s+OR\s+DOWN|BULLISH\s+OR\s+BEARISH|MARKET\s+PREDICTION|TOMORROW\s+(MARKET|NIFTY))\b/i.test(
      message
    )
  ) {
    return { mode: 'market_direction_verdict', language, querySymbol: null, isOptionQuery: false, strikePrice: null, optionType: null };
  }

  const overviewKeywords =
    /\b(ALL\s+MARKET|MARKET\s+DATA|MARKET\s+OVERVIEW|FULL\s+MARKET|DAILY\s+HISTORY|NIFTY\s+BIAS|TOP\s+BUY|TOP\s+SELL|BUY\s+TARGET|SELL\s+TARGET|COMPARE\s+INDICES|MARKET\s+PULSE|BEST\s+STOCKS|HOW\s+IS\s+THE\s+MARKET|MARKET\s+SENTIMENT|MARKET\s+SUMMARY)\b/i.test(
      message
    );
  const asksInstrumentLevels =
    /\b(SUPPORT|RESISTANCE|PIVOT|PIVOTS|STRUCTURE|ENTRY|STOPLOSS|SL|TARGET|CPR|CAMARILLA)\b/i.test(
      message
    );

  if (
    overviewKeywords &&
    !extraction.strikePrice &&
    !extraction.isOptionQuery &&
    (extraction.candidates.length === 0 || (!asksInstrumentLevels && extraction.candidates[0].text.toUpperCase() === 'NIFTY'))
  ) {
    return {
      mode: 'market_overview',
      language,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (extraction.isCompare && extraction.candidates.length >= 2) {
    const normalizeTok = (raw) => {
      const up = String(raw || '').toUpperCase().trim();
      return INDEX_SHORTCUTS[up]?.symbol || NAME_TO_SYMBOL_ALIASES[up] || up;
    };
    return {
      mode: 'compare',
      language,
      questionFocus,
      symbols: extraction.candidates.slice(0, 2).map((c) => normalizeTok(c.text)),
      rawCompareNames: extraction.candidates.slice(0, 2).map((c) => c.text),
      querySymbol: normalizeTok(extraction.candidates[0].text),
      extraction,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (extraction.isMultiStock && extraction.candidates.length >= 2) {
    const normalizeTok = (raw) => {
      const up = String(raw || '').toUpperCase().trim();
      return INDEX_SHORTCUTS[up]?.symbol || NAME_TO_SYMBOL_ALIASES[up] || up;
    };
    return {
      mode: 'multi_instrument',
      language,
      questionFocus,
      symbols: extraction.candidates.map((c) => normalizeTok(c.text)),
      querySymbol: normalizeTok(extraction.candidates[0].text),
      extraction,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  if (extraction.candidates.length === 0) {
    return {
      mode: 'general_ai',
      language,
      questionFocus,
      extraction,
      querySymbol: null,
      isOptionQuery: false,
      strikePrice: null,
      optionType: null,
    };
  }

  const primaryRaw = extraction.candidates[0].text;
  const primaryUp = primaryRaw.toUpperCase().trim();
  const canonical = INDEX_SHORTCUTS[primaryUp]?.symbol || NAME_TO_SYMBOL_ALIASES[primaryUp] || primaryUp;

  return {
    mode: extraction.isOptionQuery ? 'option' : 'instrument',
    language,
    questionFocus,
    specificIndicator,
    querySymbol: canonical,
    candidateText: primaryRaw,
    extraction,
    overridesContext: Boolean(contextSymbol && canonical !== String(contextSymbol).toUpperCase() && !extraction.inheritedFromContext),
    inheritedFromContext: extraction.inheritedFromContext,
    isOptionQuery: extraction.isOptionQuery,
    strikePrice: extraction.strikePrice,
    optionType: extraction.optionType,
  };
}

/**
 * Resolves a symbol or casual user text via layered Universal Symbol Resolver.
 * Keeps backward compatibility for 2-arg (rawSymbol, fetchImpl) callers while supporting universal mode.
 */
export async function resolveInstrument(rawSymbolOrText, contextOrFetchImpl = '', options = {}) {
  if (typeof contextOrFetchImpl === 'function') {
    const res = await resolveSingleCandidate(rawSymbolOrText, {
      masterIndex: options?.masterIndex || null,
      fetchImpl: contextOrFetchImpl,
    });
    if (res.status === 'resolved') return res.instrument;
    return {
      symbol: String(rawSymbolOrText || '').toUpperCase().trim(),
      label: String(rawSymbolOrText || '').toUpperCase().trim(),
      exchange: 'NSE',
      segment: 'CASH',
      isIndex: false,
      verified: false,
      confidence: res.confidence || 0,
      didYouMean: res.didYouMean || [],
      clarificationOptions: res.clarificationOptions || [],
    };
  }

  return resolveUniversalQuery(rawSymbolOrText, contextOrFetchImpl, options);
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
    `• Weighted NIFTY Bias: ${nb.dominant} (${nb.sellPct}% SELL vs ${nb.buyPct}% BUY · Excel ${excelW.sellPct ?? 0}%/${excelW.buyPct ?? 0}% + Indicators ${ind.sellPct ?? 0}%/${ind.buyPct ?? 0}%).`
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
  preResolvedInstrument = null,
  indicatorInterval = 15,
  accessToken = '',
  riskProfile = null,
  history = [],
  fetchImpl = fetch,
}) {
  const instrument = preResolvedInstrument || (await resolveInstrument(symbolQuery, fetchImpl));
  if (parsed.explicitStockLookup && instrument.verified === false) {
    return null;
  }
  const { symbol, label, exchange, segment } = instrument;

  if (instrument.isCommodity) {
    return analyzeMcxCommodity({
      instrument,
      indicatorInterval,
      accessToken,
      language: parsed.language || 'en',
      riskProfile,
      fetchImpl,
    });
  }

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
  const smc = analyzeSmartMoneyConcepts({ intradayCandles, dailyCandles, livePrice: spotPrice });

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

  const peerTop = fundamentalsNews.fundamentals?.peers?.[0] || null;
  const followUpChips = parsed.specificIndicator
    ? [
        { label: `Full Analysis (${symbol})`, query: `Analyse ${symbol}` },
        ...(parsed.specificIndicator !== 'SMC' ? [{ label: 'SMC Setup', query: `${symbol} smc setup` }] : []),
        { label: 'Fundamentals', query: `What about ${symbol} fundamentals?` },
        ...(optionChain || fundamentalsNews.fundamentals?.isFnoEnabled
          ? [{ label: 'Option Chain', query: `${symbol} option chain & max pain` }]
          : []),
      ]
    : [
        { label: 'SMC Setup', query: `${symbol} smc setup` },
        { label: 'Fundamentals', query: `What about ${symbol} fundamentals?` },
        { label: 'Technicals', query: `Show ${symbol} technical indicators & pivots` },
        ...(optionChain || fundamentalsNews.fundamentals?.isFnoEnabled
          ? [{ label: 'Option Chain', query: `${symbol} option chain & max pain` }]
          : []),
        ...(peerTop ? [{ label: `Compare w/ ${peerTop.symbol}`, query: `Compare ${symbol} vs ${peerTop.symbol}` }] : []),
        { label: '1H Chart', query: `Show ${symbol} 1 hour trend & patterns` },
      ];

  const replyText = formatFocusedInstrumentReply({
    symbol,
    exchange,
    label,
    spotPrice,
    quote,
    questionFocus: parsed.questionFocus || 'full_analysis',
    specificIndicator: parsed.specificIndicator || null,
    smc,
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
    language: parsed.language || 'en',
    riskProfile,
    fnoLotSize: instrument.fnoLotSize || optionChain?.lotSize || null,
    history,
  });

  return {
    resolvedSymbol: symbol,
    replyText,
    structured: {
      mode: parsed.isOptionQuery && entryPlan.optionSetup ? 'option' : 'instrument',
      specificIndicator: parsed.specificIndicator || null,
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
        week52High: quote?.week_52_high ?? fundamentalsNews.fundamentals?.week52High ?? null,
        week52Low: quote?.week_52_low ?? fundamentalsNews.fundamentals?.week52Low ?? null,
      },
      marketStructure: {
        daily: dailyStructure,
        intraday: intradayStructure,
      },
      smc,
      multiTimeframe,
      fundamentals: fundamentalsNews.fundamentals || null,
      newsAndEvents: fundamentalsNews.newsAndEvents || null,
      pivots,
      indicators,
      excelRow,
      fnoLotSize: instrument.fnoLotSize || optionChain?.lotSize || null,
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
      followUpChips,
    },
  };
}

function extractInlineRiskProfile(message = '', existingProfile = null) {
  const base = existingProfile && Number(existingProfile.capital) > 0
    ? { capital: Number(existingProfile.capital), riskPct: Number(existingProfile.riskPct || 1) }
    : null;
  const capMatch = String(message || '').match(/(?:capital|budget|account)\s*(?:is|of|=|:)?\s*₹?\s*([\d,]+(?:\.\d+)?)/i);
  const riskMatch = String(message || '').match(/(?:risk)\s*(?:is|of|=|:)?\s*(\d+(?:\.\d+)?)\s*%/i);
  if (!capMatch && !riskMatch) return base;
  return {
    capital: capMatch ? Number(capMatch[1].replace(/,/g, '')) : base?.capital || 0,
    riskPct: riskMatch ? Number(riskMatch[1]) : base?.riskPct || 1,
  };
}

async function tryGroundedRewrite({
  userMessage,
  history,
  groundedContext,
  istNowLabel,
  language = 'en',
  deterministicText,
  fetchImpl,
}) {
  const llm = await generateGroundedAiReply({
    userMessage,
    history,
    groundedContext,
    istNowLabel,
    language,
    fetchImpl,
  });
  if (!llm?.text) {
    return { engine: 'ok_jaanu_ai', text: deterministicText };
  }
  const verified = sanitizeAndVerifyLlmReply({
    llmText: llm.text,
    deterministicText,
    groundedContext,
    userMessage,
  });
  return {
    engine: verified.usedFallback ? 'ok_jaanu_ai' : llm.provider,
    text: verified.text,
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
  riskProfile = null,
  fetchImpl = fetch,
}) {
  const now = new Date();
  const ist = getDetailedIstStatus(now);
  const effectiveInterval = /\b(1\s*HOUR|1H|HOURLY)\b/i.test(message) ? 60 : Number(indicatorInterval) || 15;
  const parsed = parseUserPrompt(message, contextSymbol, history);
  const preserveSymbol = contextSymbol || null;
  const effectiveRisk = extractInlineRiskProfile(message, riskProfile);
  const masterFile =
    sheetOptions.masterFile ||
    (sheetOptions.dataFile
      ? path.join(path.dirname(sheetOptions.dataFile), 'instrument-master-cache.json')
      : DEFAULT_INSTRUMENT_MASTER_FILE);

  // 1. Direct fast conversational handlers
  if (parsed.mode === 'math_calc' && parsed.mathResult) {
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      riskProfile: effectiveRisk,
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
      riskProfile: effectiveRisk,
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
      riskProfile: effectiveRisk,
      ...res,
    };
  }

  // 2. Trading concept explanation grounded with live data + post-check
  if (parsed.mode === 'concept') {
    const globalCtx = await loadGlobalMarketContext({ accessToken, sheetOptions, fetchImpl }).catch(() => ({}));
    const concept = matchConceptQuestion(message, globalCtx);
    const grounded = {
      concept: concept?.structured?.topic,
      niftyBias: globalCtx?.biasData?.niftyBias,
      oiIndices: globalCtx?.oiData?.indices?.map((i) => ({
        symbol: i.symbol,
        pcr: i.pcr,
        maxPain: i.levels?.maxPain,
        support: i.levels?.support,
        resistance: i.levels?.resistance,
      })),
    };
    const rewritten = await tryGroundedRewrite({
      userMessage: message,
      history,
      groundedContext: grounded,
      istNowLabel: ist.istLabel,
      language: parsed.language,
      deterministicText: concept?.replyText,
      fetchImpl,
    });
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: rewritten.engine,
      replyText: rewritten.text,
      structured: concept?.structured || { mode: 'general_ai' },
      riskProfile: effectiveRisk,
    };
  }

  // 3. EOD Tips Report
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
      riskProfile: effectiveRisk,
    };
  }

  // 4. Live NIFTY 50 Supertrend Scanner & Futures Suggestions
  if (parsed.mode === 'scanner' || parsed.mode === 'futures_analysis') {
    if (parsed.mode === 'futures_analysis') {
      const biasRes = await getBuySellBias({
        accessToken,
        indicatorInterval: effectiveInterval,
        fetchImpl,
        ...sheetOptions,
      }).catch(() => null);
      const biasDir = biasRes?.niftyBias?.dominant || 'NEUTRAL';
      return {
        timestamp: now.toISOString(),
        intent: parsed,
        resolvedSymbol: preserveSymbol,
        assistantEngine: 'ok_jaanu_ai',
        replyText:
          `Live Market Bias is **${biasDir}** (Sell ${biasRes?.niftyBias?.sellPct ?? 0}% / Buy ${biasRes?.niftyBias?.buyPct ?? 0}%).\n` +
          `Ask me about any specific F&O future (e.g. *"NIFTY future"*, *"BANKNIFTY future"*, *"RELIANCE future"*) or open the **Scanner** / **Strategy Builder** tab for live setups.\n` +
          `_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`,
        structured: {
          mode: 'general_ai',
          topic: 'Futures Overview',
        },
        riskProfile: effectiveRisk,
      };
    }

    const { runNifty50SupertrendScanner } = await import('./scannerService.js');
    const chatPreset = /\b(SCANNER\s*3|1D[\s→\->/]+4H|DAILY[\s→\->/]+4H|F\s*&\s*O\s*SCAN|FNO\s*SCAN)\b/i.test(
      message
    )
      ? '1d_4h'
      : /\b(SCANNER\s*2|4H[\s→\->/]+1H|4HR[\s→\->/]+1HR)\b/i.test(message)
        ? '4h_1h'
        : '1h_15m';
    const scannerFile =
      chatPreset === '1d_4h'
        ? sheetOptions.scanner1d4hFile ||
          (sheetOptions.dataFile ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'scanner-fno-1d-4h.json') : undefined)
        : chatPreset === '4h_1h'
          ? sheetOptions.scanner4h1hFile ||
            (sheetOptions.dataFile ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'scanner-nifty50-4h-1h.json') : undefined)
          : sheetOptions.scannerFile ||
            (sheetOptions.dataFile ? sheetOptions.dataFile.replace(/[^\\/]+$/, 'scanner-nifty50.json') : undefined);
    const scanRes = await runNifty50SupertrendScanner({
      preset: chatPreset,
      accessToken,
      fetchImpl,
      includeMcx: sheetOptions.scannerMcxSymbols ? true : Boolean(sheetOptions.scannerIncludeMcx),
      ...(scannerFile ? { scannerFile } : {}),
      ...(sheetOptions.scannerSymbols ? { symbols: sheetOptions.scannerSymbols } : {}),
      ...(sheetOptions.scannerMcxSymbols ? { mcxSymbols: sheetOptions.scannerMcxSymbols } : {}),
    });
    const r1Tf = scanRes.rule1Timeframe || '1H';
    const r2Tf = scanRes.rule2Timeframe || '15m';
    const smcTf = scanRes.finalMatches?.[0]?.smc?.timeframe || '1H';
    const finals = scanRes.finalMatches || [];
    const mcxCountLabel =
      (scanRes.summary?.mcxCount ?? 0) > 0
        ? ` (${scanRes.universe || 'NIFTY 50'} ${scanRes.summary?.finalNiftyCount ?? 0} + MCX ${scanRes.summary?.finalMcxCount ?? 0})`
        : '';
    const lines = [
      `Live **${scanRes.universe || 'NIFTY 50'} Supertrend Scanner** (${r1Tf} → ${r2Tf} Aligned → ${r2Tf} Support/Resistance Touch):`,
      `• **Rule 1 (${r1Tf} Supertrend)**: ${scanRes.summary?.rule1Count ?? 0} | **Rule 2 (${r1Tf}+${r2Tf} Match)**: ${scanRes.summary?.rule2Count ?? 0} | **Rule 3 (Final Touch Matches)**: ${finals.length}${mcxCountLabel}`,
      ...(finals.length > 0
        ? finals.slice(0, 8).map(
            (s) =>
              `• **${s.symbol}${s.exchange === 'MCX' ? ' (MCX)' : ''}** (**${s.signal}**) @ ₹${formatInr(s.ltp)} | SL ₹${formatInr(s.tradePlan?.stopLoss)} · Tgt ₹${formatInr(s.tradePlan?.target)} (${
                s.tradePlan?.status || 'ACTIVE'
              }${s.pop?.popPct != null ? ` · POP ${s.pop.popPct}%` : ''}${
                s.smc?.available ? ` · ${s.smc?.timeframe || smcTf} ${s.smc.signal}` : ''
              } · ${s.priorTouchCount ?? 0} prior touch${(s.priorTouchCount ?? 0) === 1 ? '' : 'es'})`
          )
        : [`• No ${scanRes.universe || 'NIFTY 50'} instruments currently satisfy all 3 Supertrend touch conditions right now.`]),
    ];

    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: finals[0]?.symbol || preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      replyText: `${lines.join('\n')}\n_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`,
      structured: {
        mode: 'scanner',
        scanner: scanRes,
      },
      riskProfile: effectiveRisk,
    };
  }

  // 5. Gann Square of 9 queries
  if (parsed.mode === 'gann_scan' || parsed.mode === 'gann_symbol') {
    if (sheetOptions.gannNifty500Paused && parsed.mode === 'gann_scan') {
      return {
        timestamp: now.toISOString(),
        intent: parsed,
        resolvedSymbol: preserveSymbol,
        assistantEngine: 'ok_jaanu_ai',
        replyText:
          'Gann Square of 9 NIFTY 500 stocks scanning is currently **paused** until you ask to resume it. You can still use **Index Options (6 Scripts)** or the manual **7x7 Gann Calculator**.\n_Educational analysis, not investment advice. Consult a SEBI-registered adviser._',
        structured: { mode: 'general_ai', topic: 'Gann Sq 9 Paused' },
        riskProfile: effectiveRisk,
      };
    }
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
            `• Buy Above **₹${formatInr(calc.buyEntry)}** (SL ₹${formatInr(calc.buyStopLoss)}) → Levels ${calc.buyTargets.map((t) => `₹${formatInr(t)}`).join(' · ')}\n` +
            `• Sell Below **₹${formatInr(calc.sellEntry)}** (SL ₹${formatInr(calc.sellStopLoss)}) → Levels ${calc.sellTargets.map((t) => `₹${formatInr(t)}`).join(' · ')}\n` +
            `• ${hit.accurateReason}\n_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`,
          structured: { mode: 'general_ai', topic: `${hit.symbol} Gann Square of 9` },
          riskProfile: effectiveRisk,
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
                `• **${s.symbol}** (${s.signal} · ${s.matchedLevel?.name}, Error ${s.matchedLevel?.errPct}%): Level ₹${formatInr(s.activeEntry)}, Invalidation ₹${formatInr(s.activeStopLoss)}, L1 ₹${formatInr(s.activeTargets?.[0])}`
            )
            .join('\n')
        : `Scanned **${scan.totalTracked}** NIFTY 100 stocks under the strict **≤ 0.002%** Gann Square of 9 filter — **0 stocks** currently hold an unbroken Resistance-High or Support-Low match (${scan.removedStocks?.length || 0} removed after breaking kept levels).`;
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      replyText: `${reply}\n_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`,
      structured: { mode: 'general_ai', topic: 'Gann Sq 9 Scanner' },
      riskProfile: effectiveRisk,
    };
  }

  // 6. Hedging Strategy
  if (parsed.mode === 'hedge_strategy') {
    const hedge = await getNiftyHedgingSuggestion({
      indicatorInterval: effectiveInterval,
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
        `Hedged Option Spread Structure: **${p.name}** (${p.biasLabel} · VIX ${hedge.inputs?.vix?.value ?? '—'}):\n` +
        `• Legs: ${p.legs.map((l) => `${l.side} ${l.strike} ${l.type} @ ₹${formatInr(l.ltp)}`).join(' + ')}\n` +
        `• Defined Max Profit: **₹${formatInr(p.payoff?.maxProfitPerLot)}** | Max Loss: **₹${formatInr(p.payoff?.maxLossPerLot)}** (${p.payoff?.netType})\n` +
        `• Thesis: ${p.rationale || hedge.summary}\n_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`,
      structured: { mode: 'general_ai', topic: 'NIFTY Hedge Strategy' },
      riskProfile: effectiveRisk,
    };
  }

  const globalCtx = await loadGlobalMarketContext({ accessToken, sheetOptions, fetchImpl });

  if (parsed.mode === 'followup_meta') {
    const fu = buildFollowupSummaryOrMore({ message, history, ist });
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      riskProfile: effectiveRisk,
      ...fu,
    };
  }

  if (parsed.mode === 'market_direction_verdict') {
    const indiaVix = await fetchIndiaVix(fetchImpl).catch(() => null);
    const verdict = buildMarketVerdictResponse({
      biasData: globalCtx.biasData,
      oiData: globalCtx.oiData,
      indiaVix,
    });
    const rewritten = await tryGroundedRewrite({
      userMessage: message,
      history,
      groundedContext: {
        niftyBias: globalCtx.biasData?.niftyBias,
        oi: globalCtx.oiData?.indices,
        indiaVix,
      },
      istNowLabel: ist.istLabel,
      language: parsed.language,
      deterministicText: verdict.replyText,
      fetchImpl,
    });
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: 'NIFTY',
      assistantEngine: rewritten.engine,
      ...verdict,
      replyText: rewritten.text,
      riskProfile: effectiveRisk,
    };
  }

  if (parsed.mode === 'suggest_best_option') {
    const oi = globalCtx.oiData || (await getIndicesOiPredictions({ accessToken, fetchImpl, ...sheetOptions }).catch(() => null));
    const biasDom = globalCtx.biasData?.niftyBias?.dominant || 'NEUTRAL';
    const preferType = biasDom === 'SELL' ? 'PE' : 'CE';
    const indices = (oi?.indices || []).filter(
      (idx) => !parsed.querySymbol || idx.symbol === parsed.querySymbol
    );
    const selectedIndices = indices.length > 0 ? indices : oi?.indices || [];
    const picked = selectedIndices
      .map((idx) => {
        const strikes = idx.allStrikes?.length ? idx.allStrikes : idx.nearStrikes || [];
        const cap = idx.symbol === 'NIFTY' ? 150 : 400;
        const candidates = strikes
          .map((s) => ({
            strike: s.strike,
            ltp: preferType === 'PE' ? Number(s.peLtp) : Number(s.ceLtp),
          }))
          .filter((x) => x.ltp > 15 && x.ltp < cap);
        const best = candidates[0] || (strikes[0] ? { strike: strikes[0].strike, ltp: preferType === 'PE' ? strikes[0].peLtp : strikes[0].ceLtp } : null);
        if (!best) return null;
        return {
          symbol: idx.symbol,
          contractName: `${idx.symbol} ${best.strike} ${preferType}`,
          expiry: idx.expiry || 'Current Expiry',
          lotSize: idx.lotSize || 65,
          ltp: round2(best.ltp),
          pcr: idx.pcr,
          support: idx.levels?.support,
          resistance: idx.levels?.resistance,
        };
      })
      .filter(Boolean);

    const lines = [
      `Top Index Option Suggestions based on **${biasDom}** NIFTY Bias + Live OI & Levels:`,
      ...(picked.length > 0
        ? picked.map(
            (o) =>
              `• **${o.contractName}** (${o.expiry}, Lot ${o.lotSize}) @ **₹${formatInr(o.ltp)}** | PCR **${o.pcr ?? '—'}** (OI Support ${o.support ?? '—'} / Resistance ${o.resistance ?? '—'})`
          )
        : ['• Live index option chain data is currently unavailable — open **Exclusive Nifty PRO** or **OI & Levels** for live strikes.']),
      `_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`,
    ];
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: picked[0]?.symbol || preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      replyText: lines.join('\n'),
      structured: {
        mode: 'suggest_best_option',
        options: picked,
      },
      riskProfile: effectiveRisk,
    };
  }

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
          indicatorInterval: effectiveInterval,
          accessToken,
          riskProfile: effectiveRisk,
          history,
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

    const rewritten = await tryGroundedRewrite({
      userMessage: message,
      history,
      groundedContext: screenOut.structured,
      istNowLabel: ist.istLabel,
      language: parsed.language,
      deterministicText: screenOut.replyText,
      fetchImpl,
    });

    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: screenedCandidates[0]?.symbol || gannMatches[0]?.symbol || preserveSymbol,
      assistantEngine: rewritten.engine,
      ...screenOut,
      replyText: rewritten.text,
      riskProfile: effectiveRisk,
    };
  }

  if (parsed.mode === 'market_overview') {
    const overview = buildMarketOverviewResponse({
      ...globalCtx,
      isGreeting: Boolean(parsed.isGreeting),
    });
    const rewritten = await tryGroundedRewrite({
      userMessage: message,
      history,
      groundedContext: overview.structured,
      istNowLabel: ist.istLabel,
      language: parsed.language,
      deterministicText: overview.replyText,
      fetchImpl,
    });
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: contextSymbol || 'NIFTY',
      assistantEngine: rewritten.engine,
      ...overview,
      replyText: rewritten.text,
      riskProfile: effectiveRisk,
    };
  }

  // Run Universal Resolver for Instrument / Option / Commodity / Compare / Multi-Stock / Unknown Query
  const resolution = await resolveUniversalQuery(message, contextSymbol, {
    masterFile,
    masterIndex: sheetOptions.masterIndex || null,
    fetchImpl,
    history,
    useLlmExtractor: parsed.mode === 'general_ai' || (parsed.extraction?.candidates?.length === 0 && !parsed.extraction?.hasPronounFollowup),
  });

  if (resolution.status === 'ambiguous') {
    const optList = resolution.clarificationOptions || [];
    return {
      timestamp: now.toISOString(),
      intent: { ...parsed, mode: 'clarification' },
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      replyText:
        `Multiple NSE/BSE companies match "**${resolution.failedQuery || message}**" (confidence < 85%). Tap the exact company below to analyse:`,
      structured: {
        mode: 'clarification',
        query: resolution.failedQuery || message,
        clarificationOptions: optList,
      },
      riskProfile: effectiveRisk,
    };
  }

  if (resolution.status === 'upstream_error') {
    return {
      timestamp: now.toISOString(),
      intent: { ...parsed, mode: 'upstream_error' },
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      replyText: `I couldn't reach the market symbol directory for "**${resolution.failedQuery || message}**" due to a temporary upstream network timeout. Please tap **Retry** in a moment.`,
      structured: {
        mode: 'upstream_error',
        query: resolution.failedQuery || message,
        canRetry: true,
        didYouMean: resolution.didYouMean || [],
      },
      riskProfile: effectiveRisk,
    };
  }

  if (resolution.status === 'not_found') {
    const suggestions = resolution.didYouMean || [];
    const hintLine = suggestions.length
      ? ` Did you mean **${suggestions.map((s) => `${s.symbol} (${s.label})`).join('**, **')}**?`
      : ' Please double-check the NSE/BSE ticker or company name.';
    return {
      timestamp: now.toISOString(),
      intent: { ...parsed, mode: 'not_found' },
      resolvedSymbol: preserveSymbol,
      assistantEngine: 'ok_jaanu_ai',
      replyText: `I couldn't find any listed NSE/BSE or MCX instrument matching "**${resolution.failedQuery || message}**".${hintLine}`,
      structured: {
        mode: 'not_found',
        query: resolution.failedQuery || message,
        didYouMean: suggestions,
      },
      riskProfile: effectiveRisk,
    };
  }

  if (resolution.status === 'no_entity') {
    // Pure conversational question not naming any stock/commodity
    if (effectiveRisk && /\b(capital|risk|budget)\b/i.test(message) && /\d/.test(message)) {
      const budget = round2((effectiveRisk.capital * effectiveRisk.riskPct) / 100);
      return {
        timestamp: now.toISOString(),
        intent: { ...parsed, mode: 'general_ai' },
        resolvedSymbol: preserveSymbol,
        assistantEngine: 'ok_jaanu_ai',
        replyText: `Saved your risk profile: **₹${formatInr(effectiveRisk.capital)} capital** with **${effectiveRisk.riskPct}% per-trade risk** (max ₹${formatInr(budget)} risk per setup). Ask about any stock or MCX contract and I will size examples automatically!`,
        structured: { mode: 'general_ai', topic: 'Risk Profile Saved', riskProfile: effectiveRisk },
        riskProfile: effectiveRisk,
      };
    }

    const rewritten = await tryGroundedRewrite({
      userMessage: message,
      history,
      groundedContext: { istClock: ist, niftyBias: globalCtx?.biasData?.niftyBias || null, activeContextSymbol: contextSymbol || null },
      istNowLabel: ist.istLabel,
      language: parsed.language,
      deterministicText: `I understood "${message}" at **${ist.istLabel}** (${ist.marketSession}). Mention any NSE/BSE company (e.g. *"how about voltas stock?"*, *"blue star"*), MCX commodity (*"gold mcx"*, *"crude oil future"*), or question like *"what is RELIANCE RSI?"*.`,
      fetchImpl,
    });
    return {
      timestamp: now.toISOString(),
      intent: parsed,
      resolvedSymbol: preserveSymbol,
      assistantEngine: rewritten.engine,
      replyText: rewritten.text,
      structured: { mode: 'general_ai', topic: 'Assistant Reply' },
      riskProfile: effectiveRisk,
    };
  }

  // Multi-Stock Comparison ("RELIANCE vs TCS" or "tata motors vs tmpv")
  if ((parsed.mode === 'compare' || resolution.extraction.isCompare) && resolution.resolved.length >= 2) {
    const [instA, instB] = resolution.resolved;
    if (instA.symbol === instB.symbol) {
      const single = await analyzeSingleInstrument({
        parsed: { ...parsed, questionFocus: 'full_analysis', isOptionQuery: false },
        globalCtx,
        symbolQuery: instA.symbol,
        preResolvedInstrument: instA,
        indicatorInterval: effectiveInterval,
        accessToken,
        riskProfile: effectiveRisk,
        history,
        fetchImpl,
      });
      return {
        timestamp: now.toISOString(),
        intent: parsed,
        resolvedSymbol: instA.symbol,
        assistantEngine: 'ok_jaanu_ai',
        replyText: `Note: **Tata Motors** restructured/listed under ticker **${instA.symbol}** (${instA.label}), so both queries refer to the same NSE security:\n\n${single.replyText}`,
        structured: single.structured,
        riskProfile: effectiveRisk,
      };
    }

    const [aRes, bRes] = await Promise.all([
      analyzeSingleInstrument({
        parsed: { ...parsed, questionFocus: 'full_analysis', isOptionQuery: false },
        globalCtx,
        symbolQuery: instA.symbol,
        preResolvedInstrument: instA,
        indicatorInterval: effectiveInterval,
        accessToken,
        riskProfile: effectiveRisk,
        history,
        fetchImpl,
      }),
      analyzeSingleInstrument({
        parsed: { ...parsed, questionFocus: 'full_analysis', isOptionQuery: false },
        globalCtx,
        symbolQuery: instB.symbol,
        preResolvedInstrument: instB,
        indicatorInterval: effectiveInterval,
        accessToken,
        riskProfile: effectiveRisk,
        history,
        fetchImpl,
      }),
    ]);

    if (aRes && bRes) {
      const a = aRes.structured;
      const b = bRes.structured;
      const aAbs = Math.abs(Number(a.entryPlan?.score || 0));
      const bAbs = Math.abs(Number(b.entryPlan?.score || 0));
      const winner = aAbs >= bAbs ? a : b;
      const compareText =
        `Side-by-Side Comparison: **${a.symbol}** vs **${b.symbol}**\n` +
        `• **${a.symbol}**: ₹${formatInr(a.spotPrice)} (${a.dayChangePct >= 0 ? '+' : ''}${a.dayChangePct}%) | Bias **${a.entryPlan?.bias || '—'}** (Score ${a.entryPlan?.score ?? '—'}) | RSI ${a.indicators?.rsi14 ?? '—'} | Fund: ${a.fundamentals?.verdict || '—'}\n` +
        `• **${b.symbol}**: ₹${formatInr(b.spotPrice)} (${b.dayChangePct >= 0 ? '+' : ''}${b.dayChangePct}%) | Bias **${b.entryPlan?.bias || '—'}** (Score ${b.entryPlan?.score ?? '—'}) | RSI ${b.indicators?.rsi14 ?? '—'} | Fund: ${b.fundamentals?.verdict || '—'}\n` +
        `• **Quant Conviction Leader**: **${winner.symbol}** (${winner.entryPlan?.bias || '—'}).\n_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`;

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
        riskProfile: effectiveRisk,
      };
    }
  }

  // Multi-Stock Watchlist ("analyse VOLTAS, BLUESTAR, HAVELLS")
  if (resolution.resolved.length >= 2) {
    const analyzedAll = await Promise.allSettled(
      resolution.resolved.slice(0, 4).map((inst) =>
        analyzeSingleInstrument({
          parsed: { ...parsed, questionFocus: 'full_analysis', isOptionQuery: false },
          globalCtx,
          symbolQuery: inst.symbol,
          preResolvedInstrument: inst,
          indicatorInterval: effectiveInterval,
          accessToken,
          riskProfile: effectiveRisk,
          history,
          fetchImpl,
        })
      )
    );
    const items = analyzedAll
      .filter((r) => r.status === 'fulfilled' && r.value?.structured)
      .map((r) => r.value.structured);

    if (items.length > 0) {
      const lines = [
        `**Multi-Stock Analysis (${items.map((x) => x.symbol).join(' · ')})**:`,
        ...items.map((it) => {
          const ep = it.entryPlan;
          return `• **${it.symbol}** @ **₹${formatInr(it.spotPrice)}** (${it.dayChangePct >= 0 ? '+' : ''}${it.dayChangePct}%) | Bias **${ep?.bias || '—'}** | RSI ${it.indicators?.rsi14 ?? '—'} | Sup ₹${formatInr(ep?.supports?.[0]?.price)} / Res ₹${formatInr(ep?.resistances?.[0]?.price)} | Fund: ${it.fundamentals?.verdict || 'N/A'}`;
        }),
        `_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`,
      ];
      return {
        timestamp: now.toISOString(),
        intent: { ...parsed, mode: 'multi_instrument' },
        resolvedSymbol: items[0].symbol,
        assistantEngine: 'ok_jaanu_ai',
        replyText: lines.join('\n'),
        structured: {
          mode: 'multi_instrument',
          items,
          followUpChips: items.map((x) => ({ label: `Deep Dive ${x.symbol}`, query: `Analyse ${x.symbol}` })),
        },
        riskProfile: effectiveRisk,
      };
    }
  }

  // Single Instrument / MCX Commodity / Option Contract analysis
  const primaryInst = resolution.resolved[0];
  const analysis = await analyzeSingleInstrument({
    parsed: {
      ...parsed,
      language: resolution.extraction.language || parsed.language,
      isOptionQuery: resolution.extraction.isOptionQuery || parsed.isOptionQuery,
      strikePrice: resolution.extraction.strikePrice ?? parsed.strikePrice,
      optionType: resolution.extraction.optionType ?? parsed.optionType,
      explicitStockLookup: false,
    },
    globalCtx,
    symbolQuery: primaryInst.symbol,
    preResolvedInstrument: primaryInst,
    indicatorInterval: effectiveInterval,
    accessToken,
    riskProfile: effectiveRisk,
    history,
    fetchImpl,
  });

  const focusedContext = analysis.structured?.specificIndicator
    ? {
        instruction: `Answer STRICTLY about ${analysis.structured.specificIndicator} for ${analysis.structured.symbol} ONLY — do NOT include fundamentals, news, or other unrequested indicators.`,
        symbol: analysis.structured.symbol,
        spotPrice: analysis.structured.spotPrice,
        dayChangePct: analysis.structured.dayChangePct,
        specificIndicator: analysis.structured.specificIndicator,
        ...(analysis.structured.specificIndicator === 'SMC' ? { smc: analysis.structured.smc } : {}),
        ...(analysis.structured.specificIndicator === 'CPR' ? { cpr: analysis.structured.pivots?.cpr } : {}),
        ...(analysis.structured.specificIndicator === 'OI_PCR' ? { optionChainSummary: analysis.structured.optionChainSummary } : {}),
        indicators: analysis.structured.indicators,
      }
    : analysis.structured;

  const rewritten = await tryGroundedRewrite({
    userMessage: message,
    history,
    groundedContext: focusedContext,
    istNowLabel: ist.istLabel,
    language: resolution.extraction.language || parsed.language,
    deterministicText: analysis.replyText,
    fetchImpl,
  });

  return {
    timestamp: now.toISOString(),
    intent: parsed,
    resolvedSymbol: analysis.resolvedSymbol,
    assistantEngine: rewritten.engine,
    replyText: rewritten.text,
    structured: analysis.structured,
    riskProfile: effectiveRisk,
  };
}
