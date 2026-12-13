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
    mcxHours: '09:00 AM – 11:30 PM / 11:55 PM IST (Mon–Fri, Metals/Bullion/Energy)',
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
      /\b(50\s*\/\s*50|25\s*\/\s*50\s*\/\s*25)\b/i,
      /\bWEIGHTED\s+BIAS\b/i,
    ],
    title: 'How Ghost Trader Weighted NIFTY Bias Works (50% / 50%)',
    explain:
      '• **50% Breadth (Excel 50-Stock Formula)**: Evaluates all 50 NIFTY stocks vs Previous Close with 0.50% Target vs Stoploss rules (raw % ÷ 2).\n• **50% Live Technicals (10 NIFTY 5m Indicators)**: Scores VWAP (7.5%), 15m Opening Range (7.5%), ADX(14) (5%), RSI(14) (5%), Volume vs 20-bar Avg (5%), CPR (5%), PDH/PDL (5%), 1H EMA 20/50 (5%), ATR(14) (2.5%), and India VIX (2.5%), with automated No-Trade Chop/Session Filters.',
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
  {
    key: 'SMC',
    patterns: [/\b(WHAT\s+IS|EXPLAIN)\b.*\b(SMC|SMART\s+MONEY|ORDER\s*BLOCK|FVG|FAIR\s+VALUE\s+GAP|CHOCH)\b/i],
    title: 'Smart Money Concepts (SMC) Indicator',
    explain:
      '• **BOS / CHoCH**: Break of Structure (trend continuation) vs Change of Character (early reversal break).\n• **Order Blocks (OB)**: Last opposite-colored institutional candle before strong displacement (Bullish Demand OB / Bearish Supply OB).\n• **Fair Value Gaps (FVG)**: 3-candle liquidity imbalance zones that often act as price magnets before continuation.\n• **Liquidity Sweeps & Premium/Discount**: Stop-hunts beyond Buy-Side/Sell-Side highs/lows (`BSL`/`SSL`) plus 50% equilibrium range positioning.',
    liveHook: () => '',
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
      `• NSE/BSE Equity & F&O: **${ist.marketSession}** — ${ist.sessionDetail}\n` +
      `• MCX Commodities: **${ist.mcxHours}**` +
      `${biasLine}\nWould you like me to analyse any NSE/BSE stock, MCX commodity, NIFTY 50 & MCX Supertrend Scanner setups, or today's EOD report?`,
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
        `• **Scanner, Options & EOD Report**: Live 3-rule NIFTY 50 Supertrend Scanner (1H → 15m → 15m Support/Resistance touch), Exclusive Nifty PRO, strict ≤ 0.002% Gann Sq 9 picks & EOD performance tracking.`,
      structured: { mode: 'general_ai', topic: 'OK JAANU Capabilities' },
    };
  }

  const lower = String(rawMessage || '').trim().toLowerCase();
  if (/thank|thx|ty|appreciated/.test(lower)) {
    return {
      mode: 'general_ai',
      category: 'greeting',
      replyText: `You're welcome! Anytime you want live pivots, option chains, Supertrend Scanner setups, EOD tip performance, or quick risk math, just ask.`,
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
    replyText: `${greetingLead} I'm **OK JAANU**, ready to help.${biasNote}\nAsk me anything — e.g. *"show scanner setups"*, *"what is RELIANCE RSI?"*, *"should I buy NIFTY 25600 PE?"*, or even *"calculate 2% risk on 100000"*.`,
    structured: { mode: 'general_ai', topic: 'Greeting' },
  };
}

const SEBI_DISCLAIMER = 'Educational analysis, not investment advice. Consult a SEBI-registered adviser.';

const BEGINNER_JARGON_GLOSSARY = [
  { key: 'VWAP', pattern: /\bVWAP\b/, note: '**VWAP** = Volume-Weighted Average Price (institutional fair value intraday anchor).' },
  { key: 'CPR', pattern: /\bCPR\b/, note: '**CPR** = Central Pivot Range (narrow width hints breakout day; wide hints rangebound).' },
  { key: 'PCR', pattern: /\bPCR\b/, note: '**PCR** = Put/Call OI Ratio (>1.15 often reflects strong Put support; <0.75 heavy Call overhead).' },
  { key: 'MAX_PAIN', pattern: /\bMax Pain\b/i, note: '**Max Pain** = Expiry strike where combined option buyers experience highest time-decay loss.' },
  { key: 'SUPERTREND', pattern: /\bSupertrend\b/i, note: '**Supertrend** = ATR-based trailing trend band that flips green/red on volatility breaks.' },
];

export function pickFirstTimeJargonNote(replyText = '', history = []) {
  const pastText = (Array.isArray(history) ? history : [])
    .filter((m) => m?.role === 'assistant' && typeof m?.text === 'string')
    .map((m) => m.text)
    .join('\n');

  const notes = [];
  for (const item of BEGINNER_JARGON_GLOSSARY) {
    if (item.pattern.test(replyText) && !pastText.includes(`**${item.key === 'MAX_PAIN' ? 'Max Pain' : item.key === 'SUPERTREND' ? 'Supertrend' : item.key}** =`)) {
      notes.push(item.note);
      if (notes.length >= 2) break;
    }
  }
  return notes.length > 0 ? `ℹ️ **Term Quick Guide**: ${notes.join(' | ')}` : null;
}

/**
 * Produces a concise, focused answer explaining ONLY the exact requested indicator for a symbol,
 * without dumping unrelated fundamentals, news, or other technical metrics.
 */
export function formatSingleIndicatorFocusReply({
  symbol,
  exchange,
  spotPrice,
  quote,
  specificIndicator,
  indicators = {},
  smc = null,
  pivots = null,
  optionChain = null,
  multiTimeframe = null,
  language = 'en',
}) {
  const pct = round2(quote?.day_change_perc ?? 0);
  const pctStr = `${pct >= 0 ? '+' : ''}${pct}%`;
  const isHinglish = language === 'hinglish';
  const lines = [];

  switch (specificIndicator) {
    case 'SMC': {
      lines.push(`**${symbol} (${exchange}) · SMC Setup (Smart Money Concepts)** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      if (!smc?.available) {
        lines.push(`• Live SMC candle history for ${symbol} is not available right now.`);
        break;
      }
      lines.push(
        `• **SMC Bias & Conviction**: **${smc.signal}** (${smc.score}/100) | Intraday: **${smc.intradayTrend}** · HTF Daily: **${smc.htfTrend}**`
      );
      lines.push(`• **Structure (BOS / CHoCH)**: **${smc.structureEvent}**`);
      lines.push(
        `• **Dealing Range Zone**: **${smc.zone}** (${smc.rangePositionPct}% of ₹${fmtInr(smc.rangeLow)}–₹${fmtInr(smc.rangeHigh)} · 50% Equilibrium **₹${fmtInr(smc.equilibrium)}**)`
      );
      lines.push(
        `• **Order Blocks**: ${smc.orderBlock?.activeLabel || 'None near LTP'}${
          smc.orderBlock?.bullish ? ` | Demand OB: **₹${fmtInr(smc.orderBlock.bullish.low)}–₹${fmtInr(smc.orderBlock.bullish.high)}**` : ''
        }${smc.orderBlock?.bearish ? ` | Supply OB: **₹${fmtInr(smc.orderBlock.bearish.low)}–₹${fmtInr(smc.orderBlock.bearish.high)}**` : ''}`
      );
      lines.push(
        `• **Fair Value Gaps (FVG)**: ${smc.fvg?.activeLabel || 'Balanced'} (Unmitigated Bull: ${smc.fvg?.unmitigatedBullCount ?? 0}, Bear: ${smc.fvg?.unmitigatedBearCount ?? 0})`
      );
      lines.push(
        `• **Liquidity Pools / Sweeps**: **${smc.liquidity?.sweepLabel || 'None'}** (BSL High ₹${fmtInr(smc.liquidity?.buySideLevel)} · SSL Low ₹${fmtInr(smc.liquidity?.sellSideLevel)})`
      );
      const bullZone = smc.orderBlock?.bullish ? `Demand OB ₹${fmtInr(smc.orderBlock.bullish.low)}–₹${fmtInr(smc.orderBlock.bullish.high)}` : `SSL Low ₹${fmtInr(smc.liquidity?.sellSideLevel)}`;
      const bearZone = smc.orderBlock?.bearish ? `Supply OB ₹${fmtInr(smc.orderBlock.bearish.low)}–₹${fmtInr(smc.orderBlock.bearish.high)}` : `BSL High ₹${fmtInr(smc.liquidity?.buySideLevel)}`;
      lines.push(
        isHinglish
          ? `• **SMC Scenario**: Agar price **${bullZone}** par support / bullish CHoCH dikhaye toh **₹${fmtInr(smc.equilibrium)} / BSL** tak reaction watch karein; agar **${bearZone}** par rejection aaye toh downside discount zone test ho sakta hai.`
          : `• **SMC Scenario**: If price holds/bounces from **${bullZone}**, watch Equilibrium **₹${fmtInr(smc.equilibrium)}** → **BSL ₹${fmtInr(smc.liquidity?.buySideLevel)}**; rejection at **${bearZone}** shifts focus back toward Discount lows.`
      );
      break;
    }

    case 'RSI': {
      const rsi = indicators.rsi14;
      let zoneLabel = 'not available right now';
      if (rsi != null) {
        if (rsi >= 75) zoneLabel = 'Overbought (>75 — pullback/exhaustion risk)';
        else if (rsi >= 55) zoneLabel = 'Bullish Momentum (55–75)';
        else if (rsi <= 25) zoneLabel = 'Oversold (<25 — bounce risk)';
        else if (rsi <= 45) zoneLabel = 'Bearish Momentum (25–45)';
        else zoneLabel = 'Neutral / Range-Bound (45–55)';
      }
      lines.push(`**${symbol} (${exchange}) · RSI(14) Analysis** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      lines.push(`• **15m RSI(14)**: **${rsi ?? 'not available right now'}** → **${zoneLabel}**`);
      if (multiTimeframe?.timeframes) {
        const tf = multiTimeframe.timeframes;
        const tfRsis = [tf.weekly, tf.daily, tf.hourly, tf.scalp5m]
          .filter((x) => x?.available && x.rsi14 != null)
          .map((x) => `${x.label}: **${x.rsi14}**`);
        if (tfRsis.length) lines.push(`• **Cross-Timeframe RSI**: ${tfRsis.join(' · ')}`);
      }
      lines.push(
        `• **RSI Interpretation**: RSI above **55** confirms buyer strength; slipping below **45** favors sellers, while **45–55** warns of sideways chop.`
      );
      break;
    }

    case 'VWAP': {
      const vwap = indicators.vwap;
      const diff = vwap != null ? round2(spotPrice - vwap) : null;
      const diffPct = vwap > 0 ? round2((diff / vwap) * 100) : null;
      lines.push(`**${symbol} (${exchange}) · Intraday VWAP** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      lines.push(
        vwap != null
          ? `• **VWAP**: **₹${fmtInr(vwap)}** — Spot is **${diff >= 0 ? 'ABOVE' : 'BELOW'} VWAP** by **${Math.abs(diff)} pts** (${diffPct >= 0 ? '+' : ''}${diffPct}%).`
          : `• **VWAP**: not available right now.`
      );
      if (vwap != null) {
        lines.push(
          `• **VWAP Scenario**: Holding **above ₹${fmtInr(vwap)}** signals institutional buyer control; failing to hold/reclaim VWAP favors intraday selling back toward lower value.`
        );
      }
      break;
    }

    case 'SUPERTREND': {
      const st = indicators.supertrend;
      const stDir = indicators.supertrendTrend === 1 ? 'BULLISH (BUY)' : 'BEARISH (SELL)';
      lines.push(`**${symbol} (${exchange}) · Supertrend (10,3)** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      lines.push(`• **15m Supertrend**: **₹${fmtInr(st)}** → Signal **${stDir}**`);
      if (multiTimeframe?.timeframes) {
        const tf = multiTimeframe.timeframes;
        const tfSt = [tf.weekly, tf.daily, tf.hourly, tf.scalp5m]
          .filter((x) => x?.available && x.supertrendTrend != null)
          .map((x) => `${x.label}: **${x.supertrendTrend === 1 ? 'BUY' : 'SELL'}**`);
        if (tfSt.length) lines.push(`• **MTF Supertrend**: ${tfSt.join(' · ')}`);
      }
      if (st != null) {
        lines.push(
          `• **Supertrend Scenario**: **₹${fmtInr(st)}** acts as the active trailing ${
            indicators.supertrendTrend === 1 ? 'support floor' : 'resistance ceiling'
          } — a 15m close across it flips the trend regime.`
        );
      }
      break;
    }

    case 'MACD': {
      const m = indicators.macd;
      const sig = indicators.macdSignal;
      const hist = m != null && sig != null ? round2(m - sig) : null;
      lines.push(`**${symbol} (${exchange}) · MACD (12, 26, 9)** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      lines.push(
        m != null && sig != null
          ? `• **MACD Line**: **${m}** | **Signal**: **${sig}** | **Histogram**: **${hist >= 0 ? `+${hist}` : hist}** (${m >= sig ? 'Bullish Crossover Bias' : 'Bearish Crossover Bias'})`
          : `• **MACD**: not available right now.`
      );
      lines.push(`• **Interpretation**: MACD above Signal line with rising positive histogram reflects strengthening upward momentum; below Signal reflects weakening/bearish pressure.`);
      break;
    }

    case 'EMA': {
      const h1 = multiTimeframe?.timeframes?.hourly;
      lines.push(`**${symbol} (${exchange}) · Moving Averages (EMA)** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      lines.push(
        `• **15m EMAs**: EMA 30 **₹${fmtInr(indicators.ema30)}** | EMA 100 **₹${fmtInr(indicators.ema100)}** (${
          indicators.ema30 && indicators.ema100 ? (indicators.ema30 >= indicators.ema100 ? 'Bullish EMA 30 > 100' : 'Bearish EMA 30 < 100') : '—'
        })`
      );
      lines.push(
        `• **Daily EMAs**: Daily EMA 50 **₹${fmtInr(indicators.dailyEma50)}** | Daily EMA 200 **₹${fmtInr(indicators.dailyEma200)}**`
      );
      if (h1?.available) {
        lines.push(`• **1-Hour EMAs**: EMA 20 **₹${fmtInr(h1.ema20)}** | EMA 50 **₹${fmtInr(h1.ema50)}**`);
      }
      break;
    }

    case 'BOLLINGER': {
      const bb = indicators.bollinger;
      lines.push(`**${symbol} (${exchange}) · Bollinger Bands (20, 2)** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      lines.push(
        bb
          ? `• **Upper Band**: **₹${fmtInr(bb.upper)}** | **Middle (SMA 20)**: **₹${fmtInr(bb.middle)}** | **Lower Band**: **₹${fmtInr(bb.lower)}**`
          : `• **Bollinger Bands**: not available right now.`
      );
      if (bb) {
        const pos = spotPrice >= bb.upper ? 'Above Upper Band (stretched upside / breakout)' : spotPrice <= bb.lower ? 'Below Lower Band (stretched downside / mean-reversion watch)' : spotPrice >= bb.middle ? 'Upper half (between Mid & Upper)' : 'Lower half (between Lower & Mid)';
        lines.push(`• **Band Position**: ${pos}. Band width: **${round2(((bb.upper - bb.lower) / bb.middle) * 100)}%**.`);
      }
      break;
    }

    case 'ATR': {
      const atr = indicators.atr14;
      const atrPct = atr && spotPrice > 0 ? round2((atr / spotPrice) * 100) : null;
      lines.push(`**${symbol} (${exchange}) · ATR (14 Volatility)** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      lines.push(
        atr != null
          ? `• **15m ATR(14)**: **₹${fmtInr(atr)}** (**${atrPct}%** average candle range) → Suggested 1× ATR Buffer **₹${fmtInr(atr)}** | 1.5× ATR Move **₹${fmtInr(round2(atr * 1.5))}**`
          : `• **ATR(14)**: not available right now.`
      );
      lines.push(`• **Use**: Scale stop-loss distance outside normal noise (~1×–1.2× ATR) instead of fixed tight stops.`);
      break;
    }

    case 'CPR': {
      lines.push(`**${symbol} (${exchange}) · Central Pivot Range (CPR)** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      if (pivots?.cpr) {
        const pos = spotPrice > pivots.cpr.tc ? 'ABOVE TC (Bullish breakout zone)' : spotPrice < pivots.cpr.bc ? 'BELOW BC (Bearish pressure zone)' : 'INSIDE CPR (Chop/equilibrium zone)';
        lines.push(
          `• **CPR (${pivots.referenceDate})**: Bottom (BC) **₹${fmtInr(pivots.cpr.bc)}** | Pivot **₹${fmtInr(pivots.cpr.pivot)}** | Top (TC) **₹${fmtInr(pivots.cpr.tc)}**`
        );
        lines.push(`• **Width & Regime**: **${pivots.cpr.widthPct}%** → **${pivots.cpr.regime}** | Current Spot: **${pos}**`);
      } else {
        lines.push(`• **CPR**: not available right now.`);
      }
      break;
    }

    case 'OI_PCR': {
      lines.push(`**${symbol} (${exchange}) · Option Chain, OI & Max Pain** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      if (optionChain) {
        lines.push(
          `• **Expiry ${optionChain.expiry}** (Lot ${optionChain.lotSize}): **PCR ${optionChain.pcr}** (${optionChain.oiSentiment}) | **Max Pain ₹${fmtInr(optionChain.levels?.maxPain)}**`
        );
        lines.push(
          `• **OI Walls**: Put Support **${optionChain.levels?.support}** | Call Resistance **${optionChain.levels?.resistance}** | Total Call OI ${optionChain.totalCallOi?.toLocaleString('en-IN')} vs Put OI ${optionChain.totalPutOi?.toLocaleString('en-IN')}`
        );
      } else {
        lines.push(`• Option Chain / OI data is not available for ${symbol} (non-F&O cash stock or unavailable on current feed).`);
      }
      break;
    }

    default:
      return null;
  }

  lines.push(`_${SEBI_DISCLAIMER}_`);
  return lines.join('\n');
}

/**
 * Tailors the natural-language answer to the user's exact question focus on a stock/option,
 * structuring full analyses into 5 SEBI-compliant layers with explicit availability disclosures.
 */
export function formatFocusedInstrumentReply({
  symbol,
  exchange,
  label,
  spotPrice,
  quote,
  questionFocus,
  specificIndicator = null,
  smc = null,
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
  language = 'en',
  riskProfile = null,
  fnoLotSize = null,
  history = [],
}) {
  if (specificIndicator) {
    const focused = formatSingleIndicatorFocusReply({
      symbol,
      exchange,
      spotPrice,
      quote,
      specificIndicator,
      indicators,
      smc,
      pivots,
      optionChain,
      multiTimeframe,
      language,
    });
    if (focused) return focused;
  }
  const pct = round2(quote?.day_change_perc ?? 0);
  const pctStr = `${pct >= 0 ? '+' : ''}${pct}%`;
  const stLabel = indicators.supertrendTrend === 1 ? 'BUY' : 'SELL';
  const fund = fundamentalsNews?.fundamentals || null;
  const ne = fundamentalsNews?.newsAndEvents || null;
  const isHinglish = language === 'hinglish';
  const lines = [];

  const s1Level = entryPlan.supports?.[0]?.price ?? pivots?.classic?.s1 ?? entryPlan.stopLoss;
  const s2Level = entryPlan.supports?.[1]?.price ?? pivots?.classic?.s2 ?? entryPlan.stopLoss;
  const r1Level = entryPlan.resistances?.[0]?.price ?? pivots?.classic?.r1 ?? entryPlan.target1;
  const r2Level = entryPlan.resistances?.[1]?.price ?? pivots?.classic?.r2 ?? entryPlan.target2;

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

  const buildRiskExampleLine = () => {
    const entryMid = (Number(entryPlan.entryLow || spotPrice) + Number(entryPlan.entryHigh || spotPrice)) / 2;
    const slDist = Math.max(0.5, Math.abs(entryMid - Number(entryPlan.stopLoss || spotPrice)));
    if (riskProfile?.capital > 0) {
      const cap = Number(riskProfile.capital);
      const rPct = Number(riskProfile.riskPct || 1);
      const maxRiskInr = round2((cap * rPct) / 100);
      const qty = Math.max(1, Math.floor(maxRiskInr / slDist));
      const lotNote =
        fnoLotSize > 1
          ? ` (F&O Lot ${fnoLotSize} = ₹${fmtInr(round2(slDist * fnoLotSize))} risk/lot)`
          : '';
      return `• **Risk Sizing Example** (₹${fmtInr(cap)} capital, ${rPct}% risk = **₹${fmtInr(maxRiskInr)}** budget): ~**${qty} shares** against structural invalidation distance ₹${fmtInr(slDist)}/sh${lotNote}.`;
    }
    return `• **Position Sizing**: Share your capital & risk % (e.g., *"capital 100000 risk 1%"*) to size exact quantities/lots.`;
  };

  const buildScenarioLines = () => {
    const holdLevel = entryPlan.bias === 'BEARISH' ? r1Level : Math.max(entryPlan.entryLow, s1Level);
    const breakLevel = entryPlan.bias === 'BEARISH' ? Math.min(entryPlan.entryHigh, s1Level) : entryPlan.stopLoss;
    if (isHinglish) {
      return [
        `**Layer 5 — Scenarios & Risk Control**:`,
        `• Agar **${symbol}** **₹${fmtInr(holdLevel)}** ke upar hold karta hai, next upside levels **₹${fmtInr(r1Level)} / ₹${fmtInr(r2Level)}** watch karein.`,
        `• Agar price **₹${fmtInr(breakLevel)}** ke neeche break hota hai, downside levels **₹${fmtInr(s1Level)} / ₹${fmtInr(s2Level)}** test ho sakte hain.`,
        buildRiskExampleLine(),
      ];
    }
    return [
      `**Layer 5 — Scenarios & Risk Control**:`,
      `• If **${symbol}** holds above **₹${fmtInr(holdLevel)}**, the next upside levels to watch are **₹${fmtInr(r1Level)} → ₹${fmtInr(r2Level)}**.`,
      `• If it breaks below **₹${fmtInr(breakLevel)}**, the next downside support levels are **₹${fmtInr(s1Level)} → ₹${fmtInr(s2Level)}**.`,
      buildRiskExampleLine(),
    ];
  };

  switch (questionFocus) {
    case 'fundamentals': {
      lines.push(`**Fundamental Analysis — ${symbol}** (${fund?.companyName || label || exchange}) @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      if (fund) {
        lines.push(
          `• **Verdict**: **${fund.verdict}** (Score ${fund.score}) | Sector: ${fund.sector} | Mkt Cap: **${fund.marketCap || 'not available right now'}**`
        );
        lines.push(
          `• **Valuation & Ratios**: P/E **${fund.peRatio ?? 'not available right now'}** vs Ind P/E **${fund.industryPe ?? 'not available right now'}** | ROE **${fund.roePct != null ? `${fund.roePct}%` : 'not available right now'}** | ROCE: **${fund.rocePct != null ? `${fund.rocePct}%` : 'not available right now'}** | Debt/Eq **${fund.debtToEquity ?? 'not available right now'}** | Div Yield **${fund.dividendYieldPct != null ? `${fund.dividendYieldPct}%` : 'not available right now'}**`
        );
        lines.push(
          `• **52W Range & Earnings**: 52W ₹${fmtInr(fund.week52Low ?? quote?.week52Low)} – ₹${fmtInr(fund.week52High ?? quote?.week52High)} | Profit YoY **${fund.profitGrowth?.yoyPct != null ? `${fund.profitGrowth.yoyPct >= 0 ? '+' : ''}${fund.profitGrowth.yoyPct}%` : 'not available right now'}** (QoQ ${fund.profitGrowth?.qoqPct ?? '—'}%) | Revenue YoY **${fund.revenueGrowth?.yoyPct != null ? `${fund.revenueGrowth.yoyPct >= 0 ? '+' : ''}${fund.revenueGrowth.yoyPct}%` : 'not available right now'}** | Upcoming Results Date: **${fund.upcomingResultsDate || 'not available right now'}**`
        );
        lines.push(
          fund.shareholding
            ? `• **Ownership (${fund.shareholding.quarter})**: Promoters **${fund.shareholding.promoterPct}%** (Pledge %: **${fund.promoterPledgePct ?? 'not available right now'}**) | FII **${fund.shareholding.fiiPct}%** (${fund.shareholding.fiiChangePct >= 0 ? '+' : ''}${fund.shareholding.fiiChangePct}%) | DII/MF **${fund.shareholding.diiPct ?? fund.shareholding.mfPct}%** → **${fund.shareholding.institutionalTrend}**`
            : `• **Ownership & Pledge**: not available right now`
        );
      } else {
        lines.push(`• Fundamental ratios are not available right now for ${symbol} on the current public feed.`);
      }
      if (ne?.headlines?.length) {
        lines.push(`• **News & Catalysts (${ne.sentiment})**: "${ne.headlines[0].title}" (${ne.headlines[0].publishedAt || 'Recent'})`);
      }
      lines.push(...buildScenarioLines());
      break;
    }

    case 'news_events': {
      lines.push(`**Live News & Catalysts — ${symbol}** (${exchange}) @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      lines.push(`• **Sentiment**: **${ne?.sentiment || 'NEUTRAL'}** (${ne?.positiveCount ?? 0} Positive vs ${ne?.negativeCount ?? 0} Negative headlines).`);
      if (ne?.headlines?.length) {
        for (const h of ne.headlines.slice(0, 4)) {
          lines.push(`  - [${h.eventType} · ${h.sentiment}] ${h.title} (${h.source}${h.publishedAt ? ` · ${h.publishedAt}` : ''})`);
        }
      } else {
        lines.push(`• Verified news headlines for ${symbol} are not available right now.`);
      }
      if (fund?.profitGrowth) {
        lines.push(`• **Latest Earnings (${fund.profitGrowth.latestPeriod})**: Net Profit YoY ${fund.profitGrowth.yoyPct ?? '—'}% (${fund.verdict}) | Upcoming Results: ${fund.upcomingResultsDate || 'not available right now'}.`);
      }
      lines.push(...buildScenarioLines());
      break;
    }

    case 'hourly_1h':
    case 'mtf_patterns': {
      lines.push(`**Multi-Timeframe & 1H/Pattern Analysis — ${symbol}** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`);
      const mtfBullet = formatMtfBullet();
      if (mtfBullet) lines.push(mtfBullet);
      if (multiTimeframe?.timeframes?.hourly?.available) {
        const h1 = multiTimeframe.timeframes.hourly;
        lines.push(`• **1-Hour Chart Detail**: Bias **${h1.bias}** | RSI(14) **${h1.rsi14 ?? '—'}** | EMA20 ₹${fmtInr(h1.ema20)} | EMA50 ₹${fmtInr(h1.ema50)} | Supertrend ₹${fmtInr(h1.supertrend)} (${h1.supertrendTrend === 1 ? 'BUY' : 'SELL'}).`);
      }
      lines.push(...formatPatternsBullets());
      if (formatPatternsBullets().length === 0) {
        lines.push(`• Pattern Scan: Price consolidating between Swing Low ₹${fmtInr(intradayStructure.lastSwingLow)} and Swing High ₹${fmtInr(intradayStructure.lastSwingHigh)}.`);
      }
      lines.push(...buildScenarioLines());
      break;
    }

    case 'price_only':
      lines.push(
        `**${symbol}** (${exchange}) is at **₹${fmtInr(spotPrice)}** (${pctStr} today; Open ₹${fmtInr(quote?.ohlc?.open)}, High ₹${fmtInr(
          quote?.ohlc?.high
        )}, Low ₹${fmtInr(quote?.ohlc?.low)}, Prev Close ₹${fmtInr(quote?.ohlc?.close)}).`
      );
      lines.push(`• Technical Bias: **${entryPlan.bias}** (Daily: ${dailyStructure.trend} · 15m: ${intradayStructure.trend}).`);
      lines.push(...buildScenarioLines());
      break;

    case 'indicators_only':
      lines.push(
        `**Technical Indicators — ${symbol}** @ **₹${fmtInr(spotPrice)}** (${pctStr}):`
      );
      lines.push(
        `• **RSI(14)**: ${indicators.rsi14 ?? '—'} | **VWAP**: ₹${fmtInr(indicators.vwap)} (${
          indicators.vwap && spotPrice >= indicators.vwap ? 'Price Above VWAP' : 'Price Below VWAP'
        })`
      );
      lines.push(
        `• **Supertrend(10,3)**: ₹${fmtInr(indicators.supertrend)} (**${stLabel}**) | **15m EMA 30/100**: ₹${fmtInr(
          indicators.ema30
        )} / ₹${fmtInr(indicators.ema100)} | **MACD**: ${indicators.macd ?? '—'} (Signal ${indicators.macdSignal ?? '—'}) | **ATR(14)**: ₹${fmtInr(indicators.atr14)}`
      );
      if (formatMtfBullet()) lines.push(formatMtfBullet());
      lines.push(...formatPatternsBullets());
      lines.push(...buildScenarioLines());
      break;

    case 'why_bias':
      lines.push(
        `**${symbol}** @ **₹${fmtInr(spotPrice)}** (${pctStr}) shows a **${entryPlan.bias}** technical bias (Composite Score: **${entryPlan.score}**):`
      );
      lines.push(`• Structure: Daily is **${dailyStructure.trend}** and 15m intraday is **${intradayStructure.trend}** (${intradayStructure.bos}).`);
      if (formatMtfBullet()) lines.push(formatMtfBullet());
      lines.push(...formatPatternsBullets());
      lines.push(
        `• Technicals: Price vs VWAP (₹${fmtInr(indicators.vwap)}), Supertrend **${stLabel}** @ ₹${fmtInr(
          indicators.supertrend
        )}, RSI **${indicators.rsi14 ?? '—'}**${fund ? ` | Fundamentals: ${fund.verdict}` : ''}${
          ne ? ` | News: ${ne.sentiment}` : ''
        }.`
      );
      if (niftyBias) {
        lines.push(`• Index Context: Weighted NIFTY Bias is **${niftyBias.dominant}** (${niftyBias.sellPct}% Sell vs ${niftyBias.buyPct}% Buy).`);
      }
      lines.push(...buildScenarioLines());
      break;

    case 'levels_only':
      lines.push(`**Support, Resistance & Pivot Levels — ${symbol}** @ **₹${fmtInr(spotPrice)}**:`);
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
          )} (${pivots.cpr.regime}) | R1 ₹${fmtInr(pivots.classic.r1)}, S1 ₹${fmtInr(pivots.classic.s1)} | Camarilla H3 ₹${fmtInr(pivots.camarilla.h3)}, L3 ₹${fmtInr(pivots.camarilla.l3)}.`
        );
      }
      lines.push(...buildScenarioLines());
      break;

    default: {
      // Full 5-Layer Analysis (Quick Take -> Technicals -> Fundamentals -> News -> Scenarios)
      const mainReason = [
        intradayStructure.bos !== 'INSIDE SWING RANGE' ? intradayStructure.bos : `15m ${intradayStructure.trend}`,
        indicators.vwap ? (spotPrice >= indicators.vwap ? 'above VWAP' : 'below VWAP') : null,
        `Supertrend ${stLabel}`,
      ]
        .filter(Boolean)
        .join(', ');

      lines.push(`**Layer 1 — Quick Take (${symbol} · ${exchange}${label && label !== symbol ? ` · ${label}` : ''})**:`);
      lines.push(
        isHinglish
          ? `• **Price & Trend**: **₹${fmtInr(spotPrice)}** (${pctStr}) | Daily: **${dailyStructure.trend}** | 15m: **${intradayStructure.trend}**`
          : `• **Price & Trend**: **₹${fmtInr(spotPrice)}** (${pctStr}) | Daily: **${dailyStructure.trend}** | 15m: **${intradayStructure.trend}**`
      );
      lines.push(
        isHinglish
          ? `• **Bias & Reason**: **${entryPlan.bias}** bias (${mainReason}). Key levels: Support **₹${fmtInr(s1Level)}**, Resistance **₹${fmtInr(r1Level)}**.`
          : `• **Bias & Reason**: **${entryPlan.bias}** (${mainReason}). Key Support **₹${fmtInr(s1Level)}** · Key Resistance **₹${fmtInr(r1Level)}**.`
      );

      lines.push(`**Layer 2 — Technicals**:`);
      lines.push(
        `• RSI(14) **${indicators.rsi14 ?? '—'}** | EMA 30/100 **₹${fmtInr(indicators.ema30)} / ₹${fmtInr(indicators.ema100)}** | VWAP **₹${fmtInr(indicators.vwap)}** | Supertrend **₹${fmtInr(indicators.supertrend)}** (${stLabel}) | MACD **${indicators.macd ?? '—'}** | ATR **₹${fmtInr(indicators.atr14)}**${indicators.bollinger ? ` | BB ₹${fmtInr(indicators.bollinger.lower)}–₹${fmtInr(indicators.bollinger.upper)}` : ''}`
      );
      if (pivots) {
        lines.push(
          `• **Pivots (${pivots.referenceDate})**: P ₹${fmtInr(pivots.classic.pivot)} | CPR ₹${fmtInr(pivots.cpr.bc)}–₹${fmtInr(pivots.cpr.tc)} (${pivots.cpr.regime}) | R1 ₹${fmtInr(pivots.classic.r1)}, R2 ₹${fmtInr(pivots.classic.r2)} | S1 ₹${fmtInr(pivots.classic.s1)}, S2 ₹${fmtInr(pivots.classic.s2)}`
        );
      }
      lines.push(
        `• **Volume & Delivery**: Day Volume ${quote?.volume ? Number(quote.volume).toLocaleString('en-IN') : 'not available right now'} | NSE Delivery %: **not available right now** (Groww/Yahoo feeds do not expose delivery %)`
      );
      if (formatMtfBullet()) lines.push(formatMtfBullet());
      lines.push(...formatPatternsBullets());
      if (optionChain) {
        lines.push(
          `• **Option Chain (${optionChain.expiry}${fnoLotSize ? `, Lot ${fnoLotSize}` : ''})**: PCR **${optionChain.pcr}** (${optionChain.oiSentiment}) | Max Pain **₹${fmtInr(optionChain.levels?.maxPain)}** | Put Sup ${optionChain.levels?.support} / Call Res ${optionChain.levels?.resistance}`
        );
      }

      lines.push(`**Layer 3 — Fundamentals**:`);
      if (fund) {
        const w52L = fund.week52Low ?? quote?.week52Low;
        const w52H = fund.week52High ?? quote?.week52High;
        lines.push(
          `• **${fund.verdict}** (${fund.sector}) | Mkt Cap: **${fund.marketCap || 'not available right now'}** | P/E **${fund.peRatio ?? '—'}** vs Sector P/E **${fund.industryPe ?? '—'}** | ROE **${fund.roePct != null ? `${fund.roePct}%` : 'not available right now'}** | ROCE: **${fund.rocePct != null ? `${fund.rocePct}%` : 'not available right now'}** | Debt/Eq **${fund.debtToEquity ?? 'not available right now'}**`
        );
        lines.push(
          `• Growth: Revenue YoY **${fund.revenueGrowth?.yoyPct != null ? `${fund.revenueGrowth.yoyPct}%` : 'not available right now'}** (QoQ ${fund.revenueGrowth?.qoqPct ?? '—'}%), Profit YoY **${fund.profitGrowth?.yoyPct != null ? `${fund.profitGrowth.yoyPct}%` : 'not available right now'}** (QoQ ${fund.profitGrowth?.qoqPct ?? '—'}%) | Div Yield **${fund.dividendYieldPct != null ? `${fund.dividendYieldPct}%` : 'not available right now'}**`
        );
        lines.push(
          `• Holding (${fund.shareholding?.quarter || 'Latest'}): Promoters **${fund.shareholding?.promoterPct ?? '—'}%** (Pledge %: **${fund.promoterPledgePct ?? 'not available right now'}**) | FII/DII: **${fund.shareholding?.institutionalTrend || 'not available right now'}** | 52W Range: **₹${fmtInr(w52L)} – ₹${fmtInr(w52H)}** | Next Results: **${fund.upcomingResultsDate || 'not available right now'}**`
        );
      } else {
        lines.push(`• Fundamental metrics are not available right now for ${symbol} (52W Range: ${quote?.week52Low ? `₹${fmtInr(quote.week52Low)} – ₹${fmtInr(quote.week52High)}` : 'not available right now'}).`);
      }

      lines.push(`**Layer 4 — News & Catalysts**:`);
      if (ne?.headlines?.length) {
        lines.push(
          `• Sentiment **${ne.sentiment}**: ${ne.headlines
            .slice(0, 3)
            .map((h) => `[${h.eventType} · ${h.sentiment}] ${h.title}${h.publishedAt ? ` (${h.publishedAt})` : ''}`)
            .join(' | ')}`
        );
      } else {
        lines.push(`• No recent verified news headlines available right now.`);
      }

      lines.push(...buildScenarioLines());
      break;
    }
  }

  if (entryPlan.optionSetup && (requestedOption?.optionType || questionFocus === 'entry_targets')) {
    const o = entryPlan.optionSetup;
    lines.push(
      `• **Option Contract Context (${o.contractName})**: LTP ₹${fmtInr(o.ltp)} | Strike OI ${o.oi?.toLocaleString(
        'en-IN'
      )} | Scenario Trigger: ${o.spotTrigger} (Zone ${o.entryZone}, Reference SL ₹${fmtInr(o.stopLoss)}, Reference Zones ₹${fmtInr(o.target1)} / ₹${fmtInr(o.target2)}).`
    );
  }

  const jargonNote = pickFirstTimeJargonNote(lines.join('\n'), history);
  if (jargonNote) {
    lines.push(jargonNote);
  }
  lines.push(`_${SEBI_DISCLAIMER}_`);

  return lines.join('\n');
}

/**
 * Formats intelligent Buy / Sell / Intraday equity screening candidates from live market screening.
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
        `Heads up: Overall NIFTY Bias is currently **BEARISH / SELL** (${nb.sellPct}% Sell vs ${nb.buyPct}% Buy), so bullish setups carry counter-trend risk unless price holds VWAP & Supertrend support.`
      );
    } else {
      lines.push(
        `Top **Bullish Screen** candidates from live breadth & 15m technicals (NIFTY Bias: **${nb.dominant}**, ${nb.buyPct}% Buy vs ${nb.sellPct}% Sell):`
      );
    }

    if (candidates.length > 0) {
      lines.push('Strongest **BULLISH** setups observed right now (conditional scenarios):');
      for (const c of candidates) {
        lines.push(
          `• **${c.symbol}** @ **₹${fmtInr(c.ltp)}** (${c.pctChange >= 0 ? '+' : ''}${c.pctChange}% · ${c.badge}) | Watch Zone **${c.entryZone}**, Invalidation **₹${fmtInr(c.stopLoss)}**, Scenario Levels **₹${fmtInr(c.target1)} / ₹${fmtInr(c.target2)}**\n  Why: ${c.reason}`
        );
      }
    } else {
      lines.push(
        `Right now, **0 NIFTY 50 stocks** satisfy strong confirmed BUY technicals (` +
          `almost all stocks are trading below Prev Close / VWAP under ${nb.sellPct}% sell pressure). Consider waiting for a VWAP/Supertrend reclaim before forcing long setups.`
      );
    }

    if (gannMatches.length > 0) {
      lines.push(
        `• **Gann Sq 9 Support-Low Qualifiers (≤ 0.002%)**: ${gannMatches
          .map(
            (g) =>
              `${g.symbol} @ ₹${fmtInr(g.ltp)} (Matched ${g.matchedLevel?.name}, Level ₹${fmtInr(g.activeEntry)}, Invalidation ₹${fmtInr(g.activeStopLoss)}, L1 ₹${fmtInr(g.activeTargets?.[0])})`
          )
          .join(' · ')}`
      );
    }
  } else if (side === 'SELL') {
    if (marketIsBullish) {
      lines.push(
        `Heads up: Overall NIFTY Bias is **BULLISH / BUY** (${nb.buyPct}% Buy vs ${nb.sellPct}% Sell), so short setups carry counter-trend squeeze risk.`
      );
    } else {
      lines.push(
        `Top **Bearish Screen** candidates from live breadth & 15m technicals (NIFTY Bias: **${nb.dominant}**, ${nb.sellPct}% Sell vs ${nb.buyPct}% Buy):`
      );
    }

    if (candidates.length > 0) {
      for (const c of candidates) {
        lines.push(
          `• **${c.symbol}** @ **₹${fmtInr(c.ltp)}** (${c.pctChange >= 0 ? '+' : ''}${c.pctChange}% · ${c.badge}) | Watch Zone **${c.entryZone}**, Invalidation **₹${fmtInr(c.stopLoss)}**, Scenario Levels **₹${fmtInr(c.target1)} / ₹${fmtInr(c.target2)}**\n  Why: ${c.reason}`
        );
      }
    }
    if (gannMatches.length > 0) {
      lines.push(
        `• **Gann Sq 9 Resistance-High Qualifiers (≤ 0.002%)**: ${gannMatches
          .map(
            (g) =>
              `${g.symbol} @ ₹${fmtInr(g.ltp)} (Matched ${g.matchedLevel?.name}, Level ₹${fmtInr(g.activeEntry)}, Invalidation ₹${fmtInr(g.activeStopLoss)}, L1 ₹${fmtInr(g.activeTargets?.[0])})`
          )
          .join(' · ')}`
      );
    }
  } else {
    lines.push(
      `Live Stock Screen analysed across **Weekly, Daily, Hourly & Lower (15m/5m)** charts, **Candlestick/Chart Patterns**, **Fundamentals**, & **News/Events** (NIFTY Bias: **${nb.dominant}** ${nb.sellPct}% Sell vs ${nb.buyPct}% Buy):`
    );
    if (candidates.length > 0) {
      for (const c of candidates) {
        lines.push(
          `• **${c.symbol}** (**${c.direction}**) @ **₹${fmtInr(c.ltp)}** (${c.pctChange >= 0 ? '+' : ''}${c.pctChange}% · ${c.badge}) | Watch Zone **${c.entryZone}**, Invalidation **₹${fmtInr(c.stopLoss)}**, Scenario Levels **₹${fmtInr(c.target1)} / ₹${fmtInr(c.target2)}**\n  Analysis: ${c.reason}`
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
              `${g.symbol} (${g.direction} @ ₹${fmtInr(g.ltp)}, Level ₹${fmtInr(g.activeEntry)}, Invalidation ₹${fmtInr(g.activeStopLoss)})`
          )
          .join(' · ')}`
      );
    }
  }

  lines.push(`_${SEBI_DISCLAIMER}_`);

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
      replyText: `There's no earlier message to summarize yet — ask me about any stock, Top Buy/Sell picks, NIFTY 50 Supertrend Scanner, EOD report, or IST time!`,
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

