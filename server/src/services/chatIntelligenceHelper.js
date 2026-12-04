import { getIstClock } from './historyService.js';

function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function fmtInr(n) {
  if (!Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

const IST_FULL_DATE_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
});

const IST_TIME_12_FMT = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

export function getDetailedIstStatus(now = new Date()) {
  const clock = getIstClock(now);
  const fullDate = IST_FULL_DATE_FMT.format(now);
  const time12 = IST_TIME_12_FMT.format(now);

  const totalMins = clock.hour * 60 + clock.minute;
  let marketSession = 'CLOSED (Weekend)';
  let sessionDetail = 'NSE & BSE equity markets are closed today (weekend). Next regular session opens Monday at 09:15 AM IST.';

  if (clock.isWeekday) {
    if (totalMins < 9 * 60) {
      marketSession = 'PRE-MARKET';
      sessionDetail = 'Pre-open session starts at 09:00 AM IST; live continuous trading opens at 09:15 AM IST.';
    } else if (totalMins < 9 * 60 + 15) {
      marketSession = 'PRE-OPEN SESSION';
      sessionDetail = 'NSE Pre-Open order matching is active (09:00–09:15 AM IST). Regular live trading starts at 09:15 AM IST.';
    } else if (totalMins < 15 * 60 + 30) {
      const rem = 15 * 60 + 30 - totalMins;
      const h = Math.floor(rem / 60);
      const m = rem % 60;
      marketSession = 'LIVE MARKET OPEN';
      sessionDetail = `NSE/BSE live trading is OPEN right now and closes at 03:30 PM IST (${h > 0 ? `${h}h ` : ''}${m}m remaining).`;
    } else {
      marketSession = 'POST-MARKET (CLOSED)';
      sessionDetail = 'Regular NSE/BSE live session closed at 03:30 PM IST. Tomorrow/next weekday opens at 09:15 AM IST.';
    }
  }

  return {
    dateKey: clock.dateKey,
    weekday: clock.weekday,
    isWeekday: clock.isWeekday,
    fullDate,
    time12,
    istLabel: `${time12} IST`,
    marketSession,
    sessionDetail,
  };
}

/**
 * Safely evaluates basic arithmetic expressions (+, -, *, /, parentheses) without eval().
 */
export function evaluateSafeArithmetic(expr) {
  const clean = String(expr || '').replace(/,/g, '').trim();
  if (!clean || !/^[\d.+\-*/()\s]+$/.test(clean) || !/[+\-*/]/.test(clean)) {
    return null;
  }

  const tokens = clean.match(/(\d+(?:\.\d+)?|\.\d+|[+\-*/()])/g);
  if (!tokens) return null;

  let pos = 0;
  const parseExpr = () => {
    let val = parseTerm();
    while (tokens[pos] === '+' || tokens[pos] === '-') {
      const op = tokens[pos++];
      const rhs = parseTerm();
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  };
  const parseTerm = () => {
    let val = parseFactor();
    while (tokens[pos] === '*' || tokens[pos] === '/') {
      const op = tokens[pos++];
      const rhs = parseFactor();
      if (op === '/' && rhs === 0) throw new Error('Division by zero');
      val = op === '*' ? val * rhs : val / rhs;
    }
    return val;
  };
  const parseFactor = () => {
    if (tokens[pos] === '+') {
      pos++;
      return parseFactor();
    }
    if (tokens[pos] === '-') {
      pos++;
      return -parseFactor();
    }
    if (tokens[pos] === '(') {
      pos++;
      const inner = parseExpr();
      if (tokens[pos] !== ')') throw new Error('Mismatched parenthesis');
      pos++;
      return inner;
    }
    const num = Number(tokens[pos++]);
    if (!Number.isFinite(num)) throw new Error('Invalid number');
    return num;
  };

  try {
    const value = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(value)) return null;
    return Number(value.toFixed(4));
  } catch {
    return null;
  }
}

/**
 * Handles financial math, position sizing, risk-reward, and direct arithmetic questions.
 */
export function handleMathOrRiskQuery(message) {
  const clean = String(message || '').trim();

  // Pattern 1: "calculate 2% risk on 100000" or "2% of 250000"
  const pctOfMatch = clean.match(/(\d+(?:\.\d+)?)\s*%\s*(?:risk\s*)?(?:of|on)\s*₹?\s*([\d,]+(?:\.\d+)?)/i);
  if (pctOfMatch) {
    const pct = Number(pctOfMatch[1]);
    const cap = Number(pctOfMatch[2].replace(/,/g, ''));
    if (cap > 0 && pct >= 0) {
      const amt = round2((cap * pct) / 100);
      return {
        mode: 'general_ai',
        category: 'math_risk',
        replyText: `${pct}% of ₹${fmtInr(cap)} is **₹${fmtInr(amt)}**.\nIf this is your per-trade risk budget, divide ₹${fmtInr(amt)} by your (Entry − Stop Loss) risk per share to get the exact safe quantity.`,
        structured: { mode: 'general_ai', topic: 'Risk Sizing Calculation' },
      };
    }
  }

  // Pattern 2: Entry / SL / Lot / Target calculation
  const entryMatch = clean.match(/entry\s*(?:at|@|=|:)?\s*₹?\s*([\d,]+(?:\.\d+)?)/i);
  const slMatch = clean.match(/(?:sl|stoploss|stop\s*loss)\s*(?:at|@|=|:)?\s*₹?\s*([\d,]+(?:\.\d+)?)/i);
  const targetMatch = clean.match(/(?:target|tgt|t1)\s*(?:at|@|=|:)?\s*₹?\s*([\d,]+(?:\.\d+)?)/i);
  const lotMatch = clean.match(/(?:lot|qty|quantity|shares)\s*(?:size|of|=|:)?\s*([\d,]+)/i);
  const capMatch = clean.match(/(?:capital|budget|with|for)\s*₹?\s*([\d,]+(?:\.\d+)?)/i);

  if (entryMatch && slMatch) {
    const entry = Number(entryMatch[1].replace(/,/g, ''));
    const sl = Number(slMatch[1].replace(/,/g, ''));
    const qty = lotMatch ? Number(lotMatch[1].replace(/,/g, '')) : 1;
    const riskPerUnit = Math.abs(entry - sl);
    const totalRisk = round2(riskPerUnit * qty);
    const parts = [
      `Entry **₹${fmtInr(entry)}**, Stop Loss **₹${fmtInr(sl)}** → Risk per unit: **₹${fmtInr(riskPerUnit)}** (${round2(
        (riskPerUnit / entry) * 100
      )}%).`,
    ];
    if (lotMatch) {
      parts.push(`For quantity/lot size **${qty}**, total risk = **₹${fmtInr(totalRisk)}**.`);
    }
    if (targetMatch) {
      const target = Number(targetMatch[1].replace(/,/g, ''));
      const rewardPerUnit = Math.abs(target - entry);
      const rr = riskPerUnit > 0 ? round2(rewardPerUnit / riskPerUnit) : 0;
      parts.push(
        `Target **₹${fmtInr(target)}** gives Reward **₹${fmtInr(rewardPerUnit)}/unit**${
          lotMatch ? ` (**₹${fmtInr(rewardPerUnit * qty)}** total)` : ''
        } → Risk : Reward = **1 : ${rr}**.`
      );
    }
    return {
      mode: 'general_ai',
      category: 'math_risk',
      replyText: parts.join('\n'),
      structured: { mode: 'general_ai', topic: 'Trade Risk & R:R Calculator' },
    };
  }

  // Pattern 3: Share count for capital: "how many shares at 1380 for 50000"
  if (capMatch && /\b(HOW\s+MANY|SHARES|QTY|QUANTITY|UNITS)\b/i.test(clean)) {
    const cap = Number(capMatch[1].replace(/,/g, ''));
    const nums = clean.match(/[\d,]+(?:\.\d+)?/g)?.map((n) => Number(n.replace(/,/g, ''))) || [];
    const price = nums.find((n) => n !== cap && n > 0);
    if (cap > 0 && price > 0) {
      const qty = Math.floor(cap / price);
      const used = round2(qty * price);
      const left = round2(cap - used);
      return {
        mode: 'general_ai',
        category: 'math_risk',
        replyText: `With capital **₹${fmtInr(cap)}** at ₹${fmtInr(price)} per share, you can buy **${qty} shares** (deployed ₹${fmtInr(
          used
        )}, remaining cash ₹${fmtInr(left)}).`,
        structured: { mode: 'general_ai', topic: 'Position Sizing' },
      };
    }
  }

  // Pattern 4: Direct arithmetic expression
  const mathStripped = clean.replace(/^(what is|calculate|calc|solve|compute|how much is|=)\s*/i, '').replace(/\?+$/, '').trim();
  const arith = evaluateSafeArithmetic(mathStripped);
  if (arith != null) {
    return {
      mode: 'general_ai',
      category: 'math_calc',
      replyText: `${mathStripped} = **${arith.toLocaleString('en-IN')}**`,
      structured: { mode: 'general_ai', topic: 'Calculator' },
    };
  }

  return null;
}

const CONCEPT_KNOWLEDGE = [
  {
    key: 'PCR',
    patterns: [/\bPCR\b/i, /\bPUT\s*CALL\s*RATIO\b/i],
    title: 'Put-Call Ratio (PCR)',
    explain:
      'PCR = Total Put Open Interest ÷ Total Call Open Interest. In NSE option selling, option writers typically dominate: a low PCR (≤ 0.75) means heavier Call writing overhead acting as resistance (bearish pressure unless short-covering breaks above the Call wall), whereas high PCR (≥ 1.15) means strong Put writing support underneath (bullish cushion).',
    liveHook: (ctx) => {
      const nifty = ctx?.oiData?.indices?.find((i) => i.symbol === 'NIFTY');
      return nifty
        ? `Right now in Ghost Trader live data, NIFTY PCR is **${nifty.pcr}** (${nifty.oiSentiment}), with Put Support at ${nifty.levels?.support} and Call Resistance at ${nifty.levels?.resistance}.`
        : '';
    },
  },
  {
    key: 'MAX_PAIN',
    patterns: [/\bMAX\s*PAIN\b/i],
    title: 'Options Max Pain',
    explain:
      'Max Pain is the expiry strike price where combined option buyers (both Calls and Puts) would suffer the maximum net loss and institutional option sellers keep the maximum premium. Spot price often gravitates toward Max Pain going into expiry unless a strong trending breakout overwhelms open writers.',
    liveHook: (ctx) => {
      const nifty = ctx?.oiData?.indices?.find((i) => i.symbol === 'NIFTY');
      return nifty
        ? `Current NIFTY Max Pain sits at **${nifty.levels?.maxPain}** (Spot ${fmtInr(nifty.spotPrice)}).`
        : '';
    },
  },
  {
    key: 'GANN',
    patterns: [/\b(WHAT\s+IS|EXPLAIN|HOW\s+DOES)\b.*\bGANN\b/i, /\bGANN\s+RULE\b/i],
    title: "Gann's Square of 9 (Ghost Trader Filter)",
    explain:
      "Gann's Square of 9 projects dynamic Resistance and Support geometry from a stock's Previous Day Close using square-root rotations (45°/90°/180° increments). In Ghost Trader, a NIFTY 100 stock only enters the Sell list when its live High accurately hits a Gann Resistance Recommendation within ≤ 0.002% error while LTP rejects below it (and is removed immediately if it crosses above that kept High), and symmetrically for Buy on Support Low.",
    liveHook: () => '',
  },
  {
    key: 'CPR',
    patterns: [/\b(WHAT\s+IS|EXPLAIN)\b.*\b(CPR|CAMARILLA|PIVOT)\b/i],
    title: 'CPR & Floor/Camarilla Pivots',
    explain:
      'Central Pivot Range (CPR) uses yesterday’s High, Low, and Close to mark today’s institutional equilibrium band (Pivot, Bottom Central BC, Top Central TC). A narrow CPR (< 0.25% width) warns of a trending breakout day, while a wide CPR (> 0.55%) favors range-bound mean reversion between R1/R2 and S1/S2.',
    liveHook: () => '',
  },
  {
    key: 'SUPERTREND',
    patterns: [/\b(WHAT\s+IS|EXPLAIN)\b.*\bSUPERTREND\b/i],
    title: 'Supertrend (10, 3)',
    explain:
      'Supertrend overlays Average True Range (ATR × 3 over 10 periods) above or below price to define trend regime and trailing stop loss. Price trading below the Supertrend line keeps the trend bearish (trailing ceiling), and reclaiming above it flips the signal to bullish.',
    liveHook: () => '',
  },
  {
    key: 'OI_BUILDUP',
    patterns: [/\b(LONG\s+UNWINDING|SHORT\s+BUILDUP|SHORT\s+COVERING|LONG\s+BUILDUP)\b/i],
    title: 'Futures & Option OI Buildup Matrix',
    explain:
      '• Price UP + OI UP = Long Buildup (fresh bullish positions)\n• Price DOWN + OI UP = Short Buildup (aggressive shorting)\n• Price UP + OI DOWN = Short Covering (bears exiting, sharp squeeze fuel)\n• Price DOWN + OI DOWN = Long Unwinding (bulls booking/exiting positions).',
    liveHook: () => '',
  },
  {
    key: 'VWAP',
    patterns: [/\b(WHAT\s+IS|EXPLAIN)\b.*\bVWAP\b/i],
    title: 'VWAP (Volume Weighted Average Price)',
    explain:
      'VWAP measures the true average traded price weighted by volume from market open. Institutional desks benchmark fills against VWAP: holding below VWAP shows sellers controlling intraday value, while holding above indicates institutional demand.',
    liveHook: () => '',
  },
  {
    key: 'RSI',
    patterns: [/\b(WHAT\s+IS|EXPLAIN)\b.*\bRSI\b/i],
    title: 'RSI (Relative Strength Index - 14)',
    explain:
      'RSI(14) oscillates from 0 to 100 based on recent average gains vs losses. Above 55–60 indicates bullish momentum (above 75 = stretched overbought); below 45 indicates bearish momentum (below 25 = oversold).',
    liveHook: () => '',
  },
  {
    key: 'VIX',
    patterns: [/\b(WHAT\s+IS|EXPLAIN)\b.*\b(INDIA\s*VIX|VIX)\b/i],
    title: 'India VIX (Volatility Index)',
    explain:
      'India VIX measures the market’s expected annualized 30-day NIFTY volatility from option prices. Low VIX (< 13) favors steady moves and smaller option premiums; elevated VIX (17–22+) widens intraday swings and inflates option prices, making defined-risk spreads safer than naked stops.',
    liveHook: () => '',
  },
  {
    key: 'CE_PE',
    patterns: [/\bDIFFERENCE\s+BETWEEN\s+CE\s+AND\s+PE\b/i, /\bWHAT\s+IS\s+CE\s+AND\s+PE\b/i],
    title: 'CE (Call) vs PE (Put) Options',
    explain:
      'CE (Call Option) gains value when the underlying index/stock rises above the strike price (bullish view for buyers). PE (Put Option) gains value when the underlying falls below the strike price (bearish view for buyers). Note: Option buyers require fast directional movement because time decay (Theta) works against them every day.',
    liveHook: () => '',
  },
  {
    key: 'THETA_GREEKS',
    patterns: [
      /\b(THETA|TIME\s*DECAY|OPTION\s*DECAY|DELTA|GAMMA|VEGA|IV\s*CRUSH|OPTION\s*GREEKS?)\b/i,
    ],
    title: 'Option Greeks & Time Decay (Theta / Delta / IV)',
    explain:
      '• **Delta**: How much the option moves per ₹1 move in the spot (~0.50 ATM, higher ITM, lower OTM).\n• **Theta (Time Decay)**: Daily erosion of option extrinsic premium — accelerates sharply on expiry week, hurting sideways buyers.\n• **Vega / IV Crush**: Rising India VIX inflates option premiums; after big events or sharp pauses, falling IV deflates both Calls and Puts even if spot barely moves.',
    liveHook: () => '',
  },
  {
    key: 'TRAILING_SL_RISK',
    patterns: [
      /\b(TRAIL|TRAILING)\s*(SL|STOPLOSS|STOP\s*LOSS)\b/i,
      /\bRISK\s*MANAGEMENT\b/i,
      /\b1%\s*RULE\b|\b2%\s*RULE\b/i,
      /\bHOW\s+TO\s+(AVOID\s+LOSS|MANAGE\s+RISK|SET\s+STOP\s*LOSS)\b/i,
    ],
    title: 'Trailing Stop Loss & Capital Protection Rules',
    explain:
      '• **Fixed Risk Rule**: Risk only 1%–2% of trading capital on any single setup (`Capital × 0.02 ÷ (Entry − SL)`).\n• **Stop Loss Placement**: Place SL strictly beyond structural invalidation (last 15m Swing Low/High or Supertrend/ATR buffer), never at random round numbers.\n• **Trailing After Target 1**: Once Target 1 hits, book 50% and move Stop Loss to Cost (breakeven) or behind the latest 15m Supertrend/Pivot so a winning trade never turns into a red EOD close.',
    liveHook: () => '',
  },
  {
    key: 'NIFTY_BIAS_FORMULA',
    patterns: [
      /\bHOW\s+(IS|DOES)\s+.*BIAS\s+(CALCULATED|WORK)\b/i,
      /\b25\s*\/\s*50\s*\/\s*25\b/i,
      /\bWEIGHTED\s+BIAS\b/i,
    ],
    title: 'How Ghost Trader Weighted NIFTY Bias Works (25% / 50% / 25%)',
    explain:
      '• **25% Breadth (Excel 50-Stock Formula)**: Evaluates all 50 NIFTY stocks vs Previous Close with 0.50% Target vs Stoploss rules.\n• **50% Live Technicals (10 NIFTY Indicators)**: Scores live 15m/5m RSI(14), EMA 100, EMA 30, VWAP, Supertrend(10,3), MACD, ATR, Bollinger Bands, Keltner Channel, and CPR (5% weight each).\n• **25% Manual / Institutional Overlay**: Combines your manual institutional bias adjustment.',
    liveHook: (ctx) => {
      const nb = ctx?.biasData?.niftyBias;
      return nb
        ? `Live NIFTY Bias right now: **${nb.dominant}** (Sell ${nb.sellPct}% vs Buy ${nb.buyPct}%, Lead ${nb.leadPct}%).`
        : '';
    },
  },
  {
    key: 'GAP_STRATEGY',
    patterns: [/\b(GAP\s*UP|GAP\s*DOWN|UNFILLED\s+GAP)\b/i],
    title: 'Gap-Up & Gap-Down Intraday Trading Rule',
    explain:
      'An **Unfilled Gap Up** (`Open > PrevClose` AND `Low > PrevClose`) shows buyers defending the gap without filling yesterday’s close — high-conviction bullish continuation above opening range. If `Open > PrevClose` but price slips below `PrevClose` by 0.50%+, it triggers **SELL TARGET** gap-fill weakness.',
    liveHook: (ctx) => {
      const b = ctx?.biasData?.breakdown;
      return b
        ? `Today’s NIFTY 50 Scanner shows **${b.gapUpCount || 0} Gap Up** and **${b.gapDownCount || 0} Gap Down** stocks.`
        : '';
    },
  },
  {
    key: 'EXPIRY_SCHEDULE',
    patterns: [/\bWHEN\s+IS\s+.*EXPIRY\b|\bEXPIRY\s+(DAY|DAYS|SCHEDULE)\b/i],
    title: 'NSE / BSE Index & F&O Expiry Context',
    explain:
      'Weekly and monthly F&O contracts expire sequentially across exchanges (active contract expiries update live from MONEY Option Chain & Future Search in Ghost Trader).',
    liveHook: (ctx) => {
      const idxs = ctx?.oiData?.indices || [];
      return idxs.length
        ? `Live active expiries loaded right now: ${idxs.map((i) => `**${i.symbol}**: ${i.expiry}`).join(' · ')}.`
        : '';
    },
  },
];

export function matchConceptQuestion(message, globalCtx = {}) {
  for (const item of CONCEPT_KNOWLEDGE) {
    if (item.patterns.some((re) => re.test(message))) {
      const hook = item.liveHook ? item.liveHook(globalCtx) : '';
      return {
        mode: 'general_ai',
        category: 'trading_concept',
        replyText: `${item.title}:\n${item.explain}${hook ? `\n\n${hook}` : ''}`,
        structured: { mode: 'general_ai', topic: item.title },
      };
    }
  }
  return null;
}

export function buildTimeAndMarketReply(now = new Date(), biasData = null) {
  const ist = getDetailedIstStatus(now);
  const nb = biasData?.niftyBias;
  const biasLine = nb
    ? `\n• Latest Ghost Trader NIFTY Bias: ${nb.dominant} (${nb.sellPct}% Sell vs ${nb.buyPct}% Buy).`
    : '';
  return {
    mode: 'general_ai',
    category: 'time_date',
    replyText:
      `Current time is **${ist.istLabel}** (${ist.fullDate}).\n` +
      `• Market Status: **${ist.marketSession}** — ${ist.sessionDetail}` +
      `${biasLine}\nWould you like me to check My View tips, today's EOD report, or analyse a specific stock/option?`,
    structured: {
      mode: 'general_ai',
      topic: 'IST Clock & Market Hours',
      ist,
    },
  };
}

export function buildGreetingOrIdentityReply(intentKind, rawMessage, biasData = null, now = new Date()) {
  const ist = getDetailedIstStatus(now);
  const nb = biasData?.niftyBias;

  if (intentKind === 'identity') {
    return {
      mode: 'general_ai',
      category: 'identity',
      replyText:
        `I'm **OK JAANU**, your conversational AI market analyst inside Ghost Trader.\n` +
        `I can answer general questions (IST time, market hours, trading concepts, position/risk math) AND analyse live Ghost Trader data:\n` +
        `• **Multi-Timeframe & Pattern Entries**: Analyses **Weekly (1W), Daily (1D), Hourly (1H), 15m & 5m** charts, Candlestick Patterns (Engulfing, Hammer, Morning/Evening Star, Inside Bar) & Chart Patterns (Double Top/Bottom, Head & Shoulders, Triangles, Wedges, Breakouts)\n` +
        `• **Fundamentals, News Trends & Events**: Scores ROE, P/E vs Industry P/E, Debt/Equity, QoQ/YoY Profit growth, FII/MF accumulation & live Google News / corporate events\n` +
        `• **My View, Options, Futures & EOD Report**: Top 4 Equities, Index Options, 2 F&O Stock/Index Futures, strict ≤ 0.002% Gann Sq 9 picks & live target/SL performance tracking.`,
      structured: { mode: 'general_ai', topic: 'OK JAANU Capabilities' },
    };
  }

  const lower = String(rawMessage || '').trim().toLowerCase();
  if (/thank|thx|ty|appreciated/.test(lower)) {
    return {
      mode: 'general_ai',
      category: 'greeting',
      replyText: `You're welcome! Anytime you want live pivots, option chains, My View picks, EOD tip performance, or quick risk math, just ask.`,
      structured: { mode: 'general_ai', topic: 'Conversation' },
    };
  }
  if (/how are you|how's it going|what'?s up|sup\b/.test(lower)) {
    const pulse = nb
      ? ` Market bias is **${nb.dominant}** (${nb.sellPct}% Sell vs ${nb.buyPct}% Buy) at ${ist.istLabel}.`
      : ` Clock is ${ist.istLabel} (${ist.marketSession}).`;
    return {
      mode: 'general_ai',
      category: 'greeting',
      replyText: `Doing great and tracking all live feeds!${pulse} What stock, option, or question can I help you with today?`,
      structured: { mode: 'general_ai', topic: 'Conversation' },
    };
  }
  if (/bye|goodbye|see you|good night/.test(lower)) {
    return {
      mode: 'general_ai',
      category: 'greeting',
      replyText: `See you! Don't forget to review the **EOD Report** tab to check completed targets, stoplosses, and win rate for the session.`,
      structured: { mode: 'general_ai', topic: 'Conversation' },
    };
  }

  const greetingLead = /morning/.test(lower)
    ? 'Good morning!'
    : /afternoon/.test(lower)
      ? 'Good afternoon!'
      : /evening/.test(lower)
        ? 'Good evening!'
        : 'Hello!';
  const biasNote = nb
    ? ` Live NIFTY Bias is **${nb.dominant}** (${nb.sellPct}% Sell / ${nb.buyPct}% Buy) · Market status: ${ist.marketSession}.`
    : ` It is ${ist.istLabel} (${ist.marketSession}).`;

  return {
    mode: 'general_ai',
    category: 'greeting',
    replyText: `${greetingLead} I'm **OK JAANU**, ready to help.${biasNote}\nAsk me anything — e.g. *"show My View tips"*, *"what is RELIANCE RSI?"*, *"should I buy NIFTY 25600 PE?"*, or even *"calculate 2% risk on 100000"*.`,
    structured: { mode: 'general_ai', topic: 'Greeting' },
  };
}

/**
 * Tailors the natural-language answer to the user's exact question focus on a stock/option.
 */
export function formatFocusedInstrumentReply({
  symbol,
  exchange,
  label,
  spotPrice,
  quote,
  questionFocus,
  entryPlan,
  indicators,
  pivots,
  dailyStructure,
  intradayStructure,
  optionChain,
  requestedOption,
  niftyBias,
  multiTimeframe = null,
  fundamentalsNews = null,
}) {
  const pct = round2(quote?.day_change_perc ?? 0);
  const pctStr = `${pct >= 0 ? '+' : ''}${pct}%`;
  const stLabel = indicators.supertrendTrend === 1 ? 'BUY' : 'SELL';
  const fund = fundamentalsNews?.fundamentals || null;
  const ne = fundamentalsNews?.newsAndEvents || null;
  const lines = [];

  const formatMtfBullet = () => {
    if (!multiTimeframe?.timeframes) return null;
    const t = multiTimeframe.timeframes;
    const parts = [t.weekly, t.daily, t.hourly, t.lower, t.scalp5m]
      .filter((x) => x?.available)
      .map((x) => `${x.label}: **${x.bias}**${x.rsi14 != null ? ` (RSI ${x.rsi14})` : ''}`);
    return parts.length
      ? `• Multi-Timeframe (${multiTimeframe.alignmentLabel}): ${parts.join(' · ')}.`
      : null;
  };

  const formatPatternsBullets = () => {
    const out = [];
    if (multiTimeframe?.allCandlePatterns?.length) {
      out.push(
        `• Candlestick Patterns: ${multiTimeframe.allCandlePatterns
          .slice(0, 4)
          .map((p) => `${p.timeframe}: **${p.name}** (${p.bias})`)
          .join(' · ')}.`
      );
    }
    if (multiTimeframe?.allChartPatterns?.length) {
      out.push(
        `• Chart Patterns: ${multiTimeframe.allChartPatterns
          .slice(0, 3)
          .map((p) => `${p.timeframe}: **${p.name}** [${p.status} @ ₹${fmtInr(p.keyLevel)}]`)
          .join(' · ')}.`
      );
    }
    return out;
  };

  switch (questionFocus) {
    case 'fundamentals': {
      lines.push(`Fundamental & Financial Analysis for **${symbol}** (${fund?.companyName || label || exchange}) @ **₹${fmtInr(spotPrice)}**:`);
      if (fund) {
        lines.push(
          `• **Verdict**: **${fund.verdict}** (Score ${fund.score}) | Sector: ${fund.sector} | Mkt Cap: **${fund.marketCap || '—'}**`
        );
        lines.push(
          `• **Valuation & Ratios**: P/E **${fund.peRatio ?? '—'}** vs Industry P/E **${fund.industryPe ?? '—'}** | P/B **${fund.pbRatio ?? '—'}** | ROE **${fund.roePct ?? '—'}%** | Debt/Eq **${fund.debtToEquity ?? '—'}** | Div Yield **${fund.dividendYieldPct ?? '—'}%**`
        );
        if (fund.profitGrowth || fund.revenueGrowth) {
          lines.push(
            `• **Financial Growth**: Profit YoY **${fund.profitGrowth?.yoyPct != null ? `${fund.profitGrowth.yoyPct >= 0 ? '+' : ''}${fund.profitGrowth.yoyPct}%` : '—'}** (QoQ ${fund.profitGrowth?.qoqPct ?? '—'}%) | Revenue YoY **${fund.revenueGrowth?.yoyPct != null ? `${fund.revenueGrowth.yoyPct >= 0 ? '+' : ''}${fund.revenueGrowth.yoyPct}%` : '—'}**`
          );
        }
        if (fund.shareholding) {
          lines.push(
            `• **Shareholding (${fund.shareholding.quarter})**: Promoters **${fund.shareholding.promoterPct}%** | FII **${fund.shareholding.fiiPct}%** (${fund.shareholding.fiiChangePct >= 0 ? '+' : ''}${fund.shareholding.fiiChangePct}%) | Mutual Funds **${fund.shareholding.mfPct}%** (${fund.shareholding.mfChangePct >= 0 ? '+' : ''}${fund.shareholding.mfChangePct}%) → **${fund.shareholding.institutionalTrend}**`
          );
        }
      } else {
        lines.push(`• Detailed fundamental ratios are unavailable on public feed for ${symbol} (showing live MTF technical bias: **${entryPlan.bias}**).`);
      }
      if (ne?.headlines?.length) {
        lines.push(`• **News & Events Sentiment**: **${ne.sentiment}** — Latest: "${ne.headlines[0].title}"`);
      }
      lines.push(`• **Trading Entry Plan**: ${entryPlan.triggerCondition} SL ₹${fmtInr(entryPlan.stopLoss)}, T1 ₹${fmtInr(entryPlan.target1)}.`);
      break;
    }

    case 'news_events': {
      lines.push(`Live News Trends & Financial Events for **${symbol}** (${exchange}) @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      lines.push(`• **News Sentiment**: **${ne?.sentiment || 'NEUTRAL'}** (${ne?.positiveCount ?? 0} Positive vs ${ne?.negativeCount ?? 0} Negative headlines).`);
      if (ne?.headlines?.length) {
        for (const h of ne.headlines.slice(0, 4)) {
          lines.push(`  - [${h.eventType} · ${h.sentiment}] ${h.title} (${h.source})`);
        }
      } else {
        lines.push(`• No major breaking news or corporate event headlines detected in the latest live feed for ${symbol}.`);
      }
      if (fund?.profitGrowth) {
        lines.push(`• **Latest Earnings Event**: ${fund.profitGrowth.latestPeriod} Profit YoY ${fund.profitGrowth.yoyPct ?? '—'}% (${fund.verdict}).`);
      }
      lines.push(`• **Live Technical Reaction**: Bias **${entryPlan.bias}**, Trigger ${entryPlan.triggerCondition} SL ₹${fmtInr(entryPlan.stopLoss)}, T1 ₹${fmtInr(entryPlan.target1)}.`);
      break;
    }

    case 'mtf_patterns': {
      lines.push(`Multi-Timeframe Charts, Candlestick & Chart Patterns for **${symbol}** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      const mtfBullet = formatMtfBullet();
      if (mtfBullet) lines.push(mtfBullet);
      lines.push(...formatPatternsBullets());
      if (formatPatternsBullets().length === 0) {
        lines.push(`• Pattern Scan: Price is currently consolidating between Swing Low ₹${fmtInr(intradayStructure.lastSwingLow)} and Swing High ₹${fmtInr(intradayStructure.lastSwingHigh)}.`);
      }
      lines.push(`• **Actionable Setup (${entryPlan.bias})**: ${entryPlan.triggerCondition} SL ₹${fmtInr(entryPlan.stopLoss)} | T1 ₹${fmtInr(entryPlan.target1)} | T2 ₹${fmtInr(entryPlan.target2)} (${entryPlan.riskReward}).`);
      break;
    }

    case 'price_only':
      lines.push(
        `**${symbol}** (${exchange}) is currently at **₹${fmtInr(spotPrice)}** (${pctStr} today; Day High ₹${fmtInr(
          quote?.ohlc?.high
        )} / Low ₹${fmtInr(quote?.ohlc?.low)} / Prev Close ₹${fmtInr(quote?.ohlc?.close)}).`
      );
      lines.push(`• Technical Bias: **${entryPlan.bias}** (MTF: ${multiTimeframe?.alignmentLabel || intradayStructure.trend}).`);
      break;

    case 'indicators_only':
      lines.push(
        `Here are the live ${symbol} technical indicators at **₹${fmtInr(spotPrice)}** (${pctStr}):`
      );
      lines.push(
        `• **RSI(14)**: ${indicators.rsi14 ?? '—'} | **VWAP**: ₹${fmtInr(indicators.vwap)} (${
          indicators.vwap && spotPrice >= indicators.vwap ? 'Price Above VWAP' : 'Price Below VWAP'
        })`
      );
      lines.push(
        `• **Supertrend(10,3)**: ₹${fmtInr(indicators.supertrend)} (**${stLabel}**) | **15m EMA 30**: ₹${fmtInr(
          indicators.ema30
        )} | **MACD**: ${indicators.macd ?? '—'} (Signal ${indicators.macdSignal ?? '—'})`
      );
      if (formatMtfBullet()) lines.push(formatMtfBullet());
      lines.push(...formatPatternsBullets());
      lines.push(`• Confluence Verdict: **${entryPlan.bias}** (ATR ₹${fmtInr(indicators.atr14)}).`);
      break;

    case 'why_bias':
      lines.push(
        `${symbol} @ **₹${fmtInr(spotPrice)}** (${pctStr}) currently carries a **${entryPlan.bias}** bias (Quantitative Score: **${entryPlan.score}**) for these exact reasons:`
      );
      lines.push(`• Structure: Daily is **${dailyStructure.trend}** and 15m intraday is **${intradayStructure.trend}** (${intradayStructure.bos}).`);
      if (formatMtfBullet()) lines.push(formatMtfBullet());
      lines.push(...formatPatternsBullets());
      lines.push(
        `• Technicals: Price vs VWAP (₹${fmtInr(indicators.vwap)}), Supertrend **${stLabel}** @ ₹${fmtInr(
          indicators.supertrend
        )}, 15m RSI **${indicators.rsi14 ?? '—'}**${fund ? ` | Fundamentals: ${fund.verdict}` : ''}${
          ne ? ` | News: ${ne.sentiment}` : ''
        }.`
      );
      if (niftyBias) {
        lines.push(`• Index Context: Weighted NIFTY Bias is **${niftyBias.dominant}** (${niftyBias.sellPct}% Sell vs ${niftyBias.buyPct}% Buy).`);
      }
      break;

    case 'buy_sell_advice': {
      const verdict =
        entryPlan.bias === 'BULLISH'
          ? `Technical & multi-timeframe alignment leans **BULLISH** — favoring **BUY** setups (${entryPlan.action}).`
          : entryPlan.bias === 'BEARISH'
            ? `Technical & multi-timeframe alignment leans **BEARISH** — **SELL / Short-on-rise** is favored over chasing longs (${entryPlan.action}).`
            : `Structure is **RANGE-BOUND / WAIT** — wait for a clean breakout confirmation before entering.`;
      lines.push(`**${symbol}** @ ₹${fmtInr(spotPrice)} (${pctStr}): ${verdict}`);
      if (formatMtfBullet()) lines.push(formatMtfBullet());
      lines.push(...formatPatternsBullets());
      if (fund) {
        lines.push(`• Fundamentals: **${fund.verdict}** (ROE ${fund.roePct ?? '—'}%, P/E ${fund.peRatio ?? '—'} vs Ind ${fund.industryPe ?? '—'}) · News: **${ne?.sentiment || 'NEUTRAL'}**.`);
      }
      lines.push(`• Trigger: ${entryPlan.triggerCondition}`);
      lines.push(`• Risk Control: Stop Loss **₹${fmtInr(entryPlan.stopLoss)}** | Targets **₹${fmtInr(entryPlan.target1)}** / **₹${fmtInr(entryPlan.target2)}** (${entryPlan.riskReward}).`);
      break;
    }

    case 'entry_targets':
      lines.push(`Trade plan for **${symbol}** (${exchange}) @ **₹${fmtInr(spotPrice)}** — Bias: **${entryPlan.bias}** (${entryPlan.action}):`);
      lines.push(`• ${entryPlan.triggerCondition}`);
      lines.push(
        `• Stop Loss: **₹${fmtInr(entryPlan.stopLoss)}** | Target 1: **₹${fmtInr(entryPlan.target1)}** | Target 2: **₹${fmtInr(
          entryPlan.target2
        )}** (R:R **${entryPlan.riskReward}**).`
      );
      if (formatMtfBullet()) lines.push(formatMtfBullet());
      lines.push(`• ${entryPlan.alternatePlan}`);
      break;

    case 'levels_only':
      lines.push(`Key Support, Resistance & Pivot Levels for **${symbol}** @ **₹${fmtInr(spotPrice)}**:`);
      if (entryPlan.supports?.length) {
        lines.push(`• Supports: ${entryPlan.supports.slice(0, 4).map((s) => `₹${fmtInr(s.price)} (${s.label})`).join(' · ')}`);
      }
      if (entryPlan.resistances?.length) {
        lines.push(`• Resistances: ${entryPlan.resistances.slice(0, 4).map((r) => `₹${fmtInr(r.price)} (${r.label})`).join(' · ')}`);
      }
      if (pivots) {
        lines.push(
          `• Pivots (${pivots.referenceDate}): P ₹${fmtInr(pivots.classic.pivot)} | CPR ₹${fmtInr(pivots.cpr.bc)}–₹${fmtInr(
            pivots.cpr.tc
          )} (${pivots.cpr.regime}) | R1 ₹${fmtInr(pivots.classic.r1)}, S1 ₹${fmtInr(pivots.classic.s1)}.`
        );
      }
      break;

    default:
      lines.push(`${symbol} (${exchange}${label && label !== symbol ? ` · ${label}` : ''}) @ ₹${fmtInr(spotPrice)} (${pctStr}) — Bias: ${entryPlan.bias}`);
      lines.push(`• Market Structure: Daily ${dailyStructure.trend} | 15m ${intradayStructure.trend} (${intradayStructure.bos}).`);
      if (formatMtfBullet()) lines.push(formatMtfBullet());
      lines.push(...formatPatternsBullets());
      if (pivots) {
        lines.push(
          `• Pivots (${pivots.referenceDate}): P ₹${fmtInr(pivots.classic.pivot)} | CPR ₹${fmtInr(pivots.cpr.bc)}–₹${fmtInr(
            pivots.cpr.tc
          )} (${pivots.cpr.regime}) | R1 ₹${fmtInr(pivots.classic.r1)}, R2 ₹${fmtInr(pivots.classic.r2)} | S1 ₹${fmtInr(
            pivots.classic.s1
          )}, S2 ₹${fmtInr(pivots.classic.s2)}.`
        );
      }
      lines.push(
        `• Technicals: RSI ${indicators.rsi14 ?? '—'} | VWAP ₹${fmtInr(indicators.vwap)} | Supertrend ₹${fmtInr(
          indicators.supertrend
        )} (${stLabel}) | ATR ₹${fmtInr(indicators.atr14)}.`
      );
      if (fund) {
        lines.push(
          `• Fundamentals: **${fund.verdict}** (ROE ${fund.roePct ?? '—'}%, P/E ${fund.peRatio ?? '—'} vs Ind ${
            fund.industryPe ?? '—'
          }, Profit YoY ${fund.profitGrowth?.yoyPct != null ? `${fund.profitGrowth.yoyPct}%` : '—'}${
            fund.shareholding ? `, ${fund.shareholding.institutionalTrend}` : ''
          }).`
        );
      }
      if (ne?.headlines?.length) {
        lines.push(`• News & Financial Events (**${ne.sentiment}**): ${ne.headlines.slice(0, 3).map((h) => `[${h.eventType} · ${h.sentiment}] ${h.title}`).join(' | ')}`);
      }
      lines.push(
        `• Entry Plan (${entryPlan.action}): ${entryPlan.triggerCondition} SL ₹${fmtInr(entryPlan.stopLoss)} | T1 ₹${fmtInr(
          entryPlan.target1
        )} | T2 ₹${fmtInr(entryPlan.target2)} (${entryPlan.riskReward}).`
      );
  }

  if (optionChain && (requestedOption?.optionType || questionFocus === 'full_analysis')) {
    lines.push(
      `• Option Chain (${optionChain.expiry}): PCR ${optionChain.pcr} (${optionChain.oiSentiment}) | Total OI ${optionChain.totalOi?.toLocaleString(
        'en-IN'
      )} | Max Pain ₹${fmtInr(optionChain.levels?.maxPain)} | Predicted ₹${fmtInr(optionChain.predictedLevel)}.`
    );
  }
  if (entryPlan.optionSetup && (requestedOption?.optionType || questionFocus === 'full_analysis' || questionFocus === 'entry_targets')) {
    const o = entryPlan.optionSetup;
    lines.push(
      `• Option Contract (${o.contractName}): LTP ₹${fmtInr(o.ltp)} | Strike OI ${o.oi?.toLocaleString(
        'en-IN'
      )} | ${o.spotTrigger} | Option Entry ${o.entryZone}, SL ₹${fmtInr(o.stopLoss)}, T1 ₹${fmtInr(o.target1)}, T2 ₹${fmtInr(o.target2)}.`
    );
  }

  return lines.join('\n');
}

/**
 * Formats intelligent Buy / Sell / Intraday equity stock recommendations from live market screening.
 */
export function buildStockScreenResponse({
  side = 'AUTO',
  biasData = null,
  candidates = [],
  gannMatches = [],
}) {
  const nb = biasData?.niftyBias || { dominant: 'NEUTRAL', sellPct: 0, buyPct: 0 };
  const dom = String(nb.dominant || 'NEUTRAL').toUpperCase();
  const marketIsBearish = dom === 'SELL' || dom === 'BEARISH';
  const marketIsBullish = dom === 'BUY' || dom === 'BULLISH';

  const lines = [];
  if (side === 'BUY') {
    if (marketIsBearish) {
      lines.push(
        `Heads up: Overall NIFTY Bias is currently **BEARISH / SELL** (${nb.sellPct}% Sell vs ${nb.buyPct}% Buy), so Buy setups are counter-trend unless price holds VWAP & Supertrend support.`
      );
    } else {
      lines.push(
        `Top **BUY Entry** candidates screened from live breadth & 15m technicals (NIFTY Bias: **${nb.dominant}**, ${nb.buyPct}% Buy vs ${nb.sellPct}% Sell):`
      );
    }

    if (candidates.length > 0) {
      lines.push('Here are the strongest **BUY** stock setups active right now:');
      for (const c of candidates) {
        lines.push(
          `• **${c.symbol}** @ **₹${fmtInr(c.ltp)}** (${c.pctChange >= 0 ? '+' : ''}${c.pctChange}% · ${c.badge}) | Entry **${c.entryZone}**, SL **₹${fmtInr(c.stopLoss)}**, T1 **₹${fmtInr(c.target1)}**, T2 **₹${fmtInr(c.target2)}**\n  Why: ${c.reason}`
        );
      }
    } else {
      lines.push(
        `Right now, **0 NIFTY 50 stocks** satisfy strong confirmed BUY technicals (` +
          `almost all stocks are trading below Prev Close / VWAP under ${nb.sellPct}% sell pressure). Consider waiting for a VWAP/Supertrend reclaim before forcing long entries.`
      );
    }

    if (gannMatches.length > 0) {
      lines.push(
        `• **Gann Sq 9 Support-Low BUY Qualifiers (≤ 0.002%)**: ${gannMatches
          .map(
            (g) =>
              `${g.symbol} @ ₹${fmtInr(g.ltp)} (Matched ${g.matchedLevel?.name}, Entry ₹${fmtInr(g.activeEntry)}, SL ₹${fmtInr(g.activeStopLoss)}, T1 ₹${fmtInr(g.activeTargets?.[0])})`
          )
          .join(' · ')}`
      );
    }
  } else if (side === 'SELL') {
    if (marketIsBullish) {
      lines.push(
        `Heads up: Overall NIFTY Bias is **BULLISH / BUY** (${nb.buyPct}% Buy vs ${nb.sellPct}% Sell), so Short/SELL entries carry counter-trend squeeze risk.`
      );
    } else {
      lines.push(
        `Top **SELL / Short Entry** candidates screened from live breadth & 15m technicals (NIFTY Bias: **${nb.dominant}**, ${nb.sellPct}% Sell vs ${nb.buyPct}% Buy):`
      );
    }

    if (candidates.length > 0) {
      for (const c of candidates) {
        lines.push(
          `• **${c.symbol}** @ **₹${fmtInr(c.ltp)}** (${c.pctChange >= 0 ? '+' : ''}${c.pctChange}% · ${c.badge}) | Entry **${c.entryZone}**, SL **₹${fmtInr(c.stopLoss)}**, T1 **₹${fmtInr(c.target1)}**, T2 **₹${fmtInr(c.target2)}**\n  Why: ${c.reason}`
        );
      }
    }
    if (gannMatches.length > 0) {
      lines.push(
        `• **Gann Sq 9 Resistance-High SELL Qualifiers (≤ 0.002%)**: ${gannMatches
          .map(
            (g) =>
              `${g.symbol} @ ₹${fmtInr(g.ltp)} (Matched ${g.matchedLevel?.name}, Entry ₹${fmtInr(g.activeEntry)}, SL ₹${fmtInr(g.activeStopLoss)}, T1 ₹${fmtInr(g.activeTargets?.[0])})`
          )
          .join(' · ')}`
      );
    }
  } else {
    lines.push(
      `Live Stock Trading Tips analysed across **Weekly, Daily, Hourly & Lower (15m/5m)** charts, **Candlestick/Chart Patterns**, **Fundamentals**, & **News/Events** (NIFTY Bias: **${nb.dominant}** ${nb.sellPct}% Sell vs ${nb.buyPct}% Buy):`
    );
    if (candidates.length > 0) {
      for (const c of candidates) {
        lines.push(
          `• **${c.symbol}** (**${c.direction}**) @ **₹${fmtInr(c.ltp)}** (${c.pctChange >= 0 ? '+' : ''}${c.pctChange}% · ${c.badge}) | Entry **${c.entryZone}**, SL **₹${fmtInr(c.stopLoss)}**, T1 **₹${fmtInr(c.target1)}**, T2 **₹${fmtInr(c.target2)}**\n  Analysis: ${c.reason}`
        );
      }
    } else {
      lines.push(`No qualifying NIFTY 50 breadth candidates matched the screen at this moment.`);
    }
    if (gannMatches.length > 0) {
      lines.push(
        `• **Gann Sq 9 Qualifiers (≤ 0.002%)**: ${gannMatches
          .map(
            (g) =>
              `${g.symbol} (${g.direction} @ ₹${fmtInr(g.ltp)}, Entry ₹${fmtInr(g.activeEntry)}, SL ₹${fmtInr(g.activeStopLoss)})`
          )
          .join(' · ')}`
      );
    }
  }

  return {
    mode: 'screen_stocks',
    side,
    replyText: lines.join('\n'),
    structured: {
      mode: 'screen_stocks',
      side,
      niftyBias: nb,
      items: candidates,
      gannMatches,
    },
  };
}

/**
 * Formats a clear directional verdict for "will market go up or down?" / prediction questions.
 */
export function buildMarketVerdictResponse({ biasData = null, oiData = null, indiaVix = null }) {
  const nb = biasData?.niftyBias || { dominant: 'NEUTRAL', sellPct: 0, buyPct: 0, leadPct: 0 };
  const ind = biasData?.weights?.indicators || {};
  const niftyOi = oiData?.indices?.find((i) => i.symbol === 'NIFTY');
  const bnfOi = oiData?.indices?.find((i) => i.symbol === 'BANKNIFTY');

  const lines = [
    `**Market Direction Verdict**: Overall bias right now is **${nb.dominant}** (Weighted Score: **${nb.sellPct}% Sell** vs **${nb.buyPct}% Buy**, Lead ${nb.leadPct}%).`,
  ];
  if (ind.sellCount != null) {
    lines.push(
      `• **10 NIFTY Technical Indicators (${ind.timeframe || '15m'})**: **${ind.sellCount} Sell** vs **${ind.buyCount} Buy** at NIFTY Spot ₹${fmtInr(ind.livePrice)}.`
    );
  }
  if (niftyOi) {
    lines.push(
      `• **NIFTY OI Prediction**: Spot ₹${fmtInr(niftyOi.spotPrice)} → OI Predicted **₹${fmtInr(
        niftyOi.predictedLevel
      )}** (${niftyOi.predictedPointsMove >= 0 ? '+' : ''}${niftyOi.predictedPointsMove} pts, ${niftyOi.oiSentiment}) | PCR **${
        niftyOi.pcr
      }** | Support **${niftyOi.levels?.support}** / Resistance **${niftyOi.levels?.resistance}** / Max Pain **${
        niftyOi.levels?.maxPain
      }**.`
    );
  }
  if (bnfOi) {
    lines.push(
      `• **BANKNIFTY OI**: Spot ₹${fmtInr(bnfOi.spotPrice)} → Predicted **₹${fmtInr(bnfOi.predictedLevel)}** (${
        bnfOi.oiSentiment
      }, PCR ${bnfOi.pcr}).`
    );
  }
  if (indiaVix?.value) {
    lines.push(`• **India VIX**: **${indiaVix.value}** (${indiaVix.regime}).`);
  }

  return {
    mode: 'general_ai',
    category: 'market_verdict',
    replyText: lines.join('\n'),
    structured: { mode: 'general_ai', topic: 'Market Direction Verdict' },
  };
}

/**
 * Handles conversational meta-follow-ups like "summarize", "in short", "elaborate", "what did i ask?".
 */
export function buildFollowupSummaryOrMore({ message, history = [], ist }) {
  const lower = String(message || '').toLowerCase();
  const lastAssistant = [...(history || [])].reverse().find((m) => m.role === 'assistant' && m.text);
  const lastUser = [...(history || [])].reverse().find((m) => m.role === 'user' && m.text);

  if (/what\s+did\s+i\s+(ask|say)/i.test(lower)) {
    return {
      mode: 'general_ai',
      replyText: lastUser
        ? `Your previous message was: *"${lastUser.text}"*. Want me to expand or revisit it?`
        : `This is the start of our current chat session (${ist.istLabel}).`,
      structured: { mode: 'general_ai', topic: 'Conversation Memory' },
    };
  }

  if (!lastAssistant) {
    return {
      mode: 'general_ai',
      replyText: `There's no earlier message to summarize yet — ask me about any stock, Top Buy/Sell picks, My View tips, EOD report, or IST time!`,
      structured: { mode: 'general_ai', topic: 'Conversation' },
    };
  }

  const lines = lastAssistant.text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (/\b(SHORT|BRIEF|SUMMARIZE|SUMMARY|TLDR|QUICK)\b/i.test(lower)) {
    const concise = lines.slice(0, 3).join('\n');
    return {
      mode: 'general_ai',
      replyText: `Quick takeaway:\n${concise}`,
      structured: { mode: 'general_ai', topic: 'Quick Summary' },
    };
  }

  return {
    mode: 'general_ai',
    replyText: `Key breakdown from the last response:\n${lines.slice(0, 5).join('\n')}\n\nLet me know which part (Entry/SL/Targets, Indicators, OI Walls, or alternative setup) you want me to analyze deeper!`,
    structured: { mode: 'general_ai', topic: 'Details' },
  };
}

