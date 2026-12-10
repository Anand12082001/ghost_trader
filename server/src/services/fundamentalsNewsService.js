function round2(n) {
  return Number.isFinite(Number(n)) ? Number(Number(n).toFixed(2)) : 0;
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

const POSITIVE_NEWS_PATTERNS = [
  /\bSURGE[SD]?\b/, /\bRALL(?:Y|IES|IED)\b/, /\bJUMP[SD]?\b/, /\bGAIN[SD]?\b/, /\bHIGHER\b/,
  /\bPROFIT\b/, /\bBEAT[S]?\b/, /\bGROWTH\b/, /\bORDER\s*(?:WIN|BOOK|BAGS?)?\b/,
  /\bWIN[S]?\b/, /\bWON\b/, /\bBAG[S]?\b/, /\bCONTRACT[S]?\b/, /\bUPGRADE[SD]?\b/,
  /\bOUTPERFORM\b/, /\bBUY\b/, /\bAPPROVAL[S]?\b/, /\bAPPROVE[SD]?\b/, /\bNOD\b/,
  /\bRECORD\b/, /\bEXPAND[SD]?\b/, /\bEXPANSION\b/, /\bDIVIDEND\b/, /\bBONUS\b/,
  /\bSTRONG\b/, /\bROBUST\b/, /\bBULLISH\b/, /\bDEBUT\b/, /\bPARTNERSHIP\b/,
  /\bRIS(?:E|ES|ING)\b/, /\bBREAKOUT\b/, /\bLAUNCH(?:ES|ED)?\b/,
];

const NEGATIVE_NEWS_PATTERNS = [
  /\bDROP[S]?\b/, /\bFALL[S]?\b/, /\bFELL\b/, /\bPLUNGE[SD]?\b/, /\bCRASH(?:ES|ED)?\b/,
  /\bSLUMP[SD]?\b/, /\bDECLINE[SD]?\b/, /\bLOSS(?:ES)?\b/, /\bMISS(?:ES|ED)?\b/,
  /\bDOWNGRADE[SD]?\b/, /\bPENALT(?:Y|IES)\b/, /\bPROBE\b/, /\bNOTICE\b/, /\bFRAUD\b/,
  /\bDEBT\b/, /\bWEAK(?:ER|NESS)?\b/, /\bWARNING\b/, /\bBEARISH\b/, /\b52-WEEK\s+LOW\b/,
  /\b18-MONTH\s+LOW\b/, /\bCUT[S]?\b/, /\bSLIP[S]?\b/, /\bDIP[S]?\b/, /\bPRESSURE\b/,
  /\bSELL-?OFF\b/, /\bLAWSUIT\b/,
];

function classifyNewsHeadline(title) {
  const upper = String(title || '').toUpperCase();
  let posHits = 0;
  let negHits = 0;

  for (const re of POSITIVE_NEWS_PATTERNS) {
    if (re.test(upper)) posHits++;
  }
  for (const re of NEGATIVE_NEWS_PATTERNS) {
    if (re.test(upper)) negHits++;
  }

  let sentiment = 'NEUTRAL';
  if (posHits > negHits) sentiment = 'POSITIVE';
  else if (negHits > posHits) sentiment = 'NEGATIVE';

  let eventType = 'NEWS TREND';
  if (/\b(Q[1-4]|QUARTERLY|EARNINGS|RESULTS|PROFIT|REVENUE|PAT|EBITDA)\b/.test(upper)) {
    eventType = 'EARNINGS / RESULTS';
  } else if (/\b(DIVIDEND|BONUS|SPLIT|BUYBACK|RECORD DATE)\b/.test(upper)) {
    eventType = 'CORPORATE ACTION';
  } else if (/\b(ORDER|CONTRACT|PROJECT|DEAL|MOUS?|JOINT VENTURE|ACQUISITION|MERGER)\b/.test(upper)) {
    eventType = 'DEAL / ORDER EVENT';
  } else if (/\b(AGM|BOARD MEETING|RBI|SEBI|REGULATORY|APPROVAL|USFDA)\b/.test(upper)) {
    eventType = 'REGULATORY / BOARD';
  } else if (/\b(IPO|LISTING|DEBUT|DEMERGER|SPIN-OFF)\b/.test(upper)) {
    eventType = 'LISTING / RESTRUCTURING';
  }

  return { sentiment, eventType, score: posHits - negHits };
}

function parseGoogleNewsRss(xmlText, limit = 6) {
  const items = [];
  const regex = /<item>([\s\S]*?)<\/item>/g;
  let match;
  while ((match = regex.exec(String(xmlText || ''))) !== null && items.length < limit) {
    const block = match[1];
    const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '';
    const pubDate = decodeXmlEntities(block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '');
    const sourceRaw = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] || '';
    const title = decodeXmlEntities(titleRaw);
    if (!title) continue;

    const { sentiment, eventType, score } = classifyNewsHeadline(title);
    items.push({
      title,
      source: decodeXmlEntities(sourceRaw) || 'Financial News',
      publishedAt: pubDate,
      sentiment,
      eventType,
      score,
    });
  }
  return items;
}

function parseFundamentalsArray(list = []) {
  const byName = new Map();
  for (const row of list || []) {
    if (row?.name && row?.value != null) {
      byName.set(String(row.name).trim(), String(row.value).trim());
    }
  }
  const toNum = (label) => {
    const raw = byName.get(label);
    if (!raw) return null;
    const cleaned = raw.replace(/[₹,%Cr\s]/gi, '');
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  };

  return {
    marketCap: byName.get('Market Cap') || null,
    roePct: toNum('ROE'),
    rocePct: toNum('ROCE') ?? null,
    peRatio: toNum('P/E Ratio(TTM)'),
    industryPe: toNum('Industry P/E'),
    eps: toNum('EPS(TTM)'),
    pbRatio: toNum('P/B Ratio'),
    dividendYieldPct: toNum('Dividend Yield'),
    bookValue: toNum('Book Value'),
    debtToEquity: toNum('Debt to Equity'),
  };
}

function extractGrowthFromFinancials(financialStatementV2 = {}) {
  const blocks = Array.isArray(financialStatementV2?.CONSOLIDATED)
    ? financialStatementV2.CONSOLIDATED
    : Array.isArray(financialStatementV2?.STANDALONE)
      ? financialStatementV2.STANDALONE
      : [];

  const revRow = blocks.find((b) => String(b.title || '').toLowerCase().includes('revenue'));
  const profitRow = blocks.find((b) => String(b.title || '').toLowerCase().includes('profit'));

  const computeQuarterGrowth = (quarterlyObj = {}) => {
    const entries = Object.entries(quarterlyObj).filter(([, v]) => Number.isFinite(Number(v)));
    if (entries.length < 2) return null;
    const [latestLabel, latestVal] = entries[entries.length - 1];
    const [prevLabel, prevVal] = entries[entries.length - 2];
    const qoqPct = prevVal !== 0 ? round2(((latestVal - prevVal) / Math.abs(prevVal)) * 100) : null;
    let yoyPct = null;
    if (entries.length >= 5) {
      const [, yoyBase] = entries[entries.length - 5];
      if (yoyBase !== 0) yoyPct = round2(((latestVal - yoyBase) / Math.abs(yoyBase)) * 100);
    }
    return {
      latestPeriod: latestLabel,
      latestValue: Number(latestVal),
      prevPeriod: prevLabel,
      qoqPct,
      yoyPct,
    };
  };

  return {
    revenueGrowth: revRow ? computeQuarterGrowth(revRow.quarterly) : null,
    profitGrowth: profitRow ? computeQuarterGrowth(profitRow.quarterly) : null,
  };
}

function extractShareholdingTrend(shareHoldingPattern = {}) {
  const quarters = Object.keys(shareHoldingPattern || {});
  if (quarters.length === 0) return null;

  const getTotals = (qObj = {}) => ({
    promoterPct: round2(
      Number(qObj?.promoters?.individual?.percent ?? 0) +
        Number(qObj?.promoters?.government?.percent ?? 0) +
        Number(qObj?.promoters?.corporation?.percent ?? 0)
    ),
    fiiPct: round2(qObj?.foreignInstitutions?.percent ?? 0),
    mfPct: round2(qObj?.mutualFunds?.percent ?? 0),
    diiOtherPct: round2(
      Number(qObj?.otherDomesticInstitutions?.insurance?.percent ?? 0) +
        Number(qObj?.otherDomesticInstitutions?.otherFirms?.percent ?? 0)
    ),
    retailPct: round2(qObj?.retailAndOthers?.percent ?? 0),
  });

  // Groww keys are newest first (e.g. ["Sep '26", "Jun '26", ...])
    const latestQ = quarters[0];
    const prevQ = quarters[1] || null;
    const latest = getTotals(shareHoldingPattern[latestQ]);
    const prev = prevQ ? getTotals(shareHoldingPattern[prevQ]) : null;

    const fiiChangePct = prev ? round2(latest.fiiPct - prev.fiiPct) : 0;
    const mfChangePct = prev ? round2(latest.mfPct - prev.mfPct) : 0;
    const diiTotalPct = round2(latest.mfPct + latest.diiOtherPct);
    const prevDiiTotal = prev ? round2(prev.mfPct + prev.diiOtherPct) : diiTotalPct;
    const diiChangePct = round2(diiTotalPct - prevDiiTotal);
    const instNetChange = round2(fiiChangePct + diiChangePct);

    return {
      quarter: latestQ,
      ...latest,
      diiPct: diiTotalPct,
      diiChangePct,
      fiiChangePct,
      mfChangePct,
      promoterPledgePct: null,
      institutionalTrend:
        instNetChange > 0.15
          ? 'INSTITUTIONAL ACCUMULATION'
          : instNetChange < -0.15
            ? 'INSTITUTIONAL TRIMMING'
            : 'STEADY INSTITUTIONAL HOLD',
    };
  }

function extractShareholdingV2Fallback(shpV2 = {}, existingShp = null) {
  const data = shpV2?.data;
  if (!data || typeof data !== 'object') return existingShp;
  const quarters = Object.keys(data);
  if (quarters.length === 0) return existingShp;
  const latestQ = quarters[0];
  const prevQ = quarters[1] || null;
  const cur = data[latestQ] || {};
  const prev = prevQ ? data[prevQ] || {} : null;

  const promoterPct = existingShp?.promoterPct ?? round2(cur.promoters ?? 0);
  const fiiPct = round2(cur.fii ?? existingShp?.fiiPct ?? 0);
  const diiPct = round2(cur.dii ?? existingShp?.diiPct ?? 0);
  const publicPct = round2(cur.public ?? existingShp?.retailPct ?? 0);
  const fiiChangePct = prev ? round2(fiiPct - Number(prev.fii ?? fiiPct)) : existingShp?.fiiChangePct ?? 0;
  const diiChangePct = prev ? round2(diiPct - Number(prev.dii ?? diiPct)) : existingShp?.diiChangePct ?? 0;
  const net = round2(fiiChangePct + diiChangePct);

  return {
    quarter: latestQ,
    promoterPct,
    fiiPct,
    mfPct: existingShp?.mfPct ?? diiPct,
    diiPct,
    diiOtherPct: existingShp?.diiOtherPct ?? 0,
    retailPct: publicPct,
    fiiChangePct,
    mfChangePct: existingShp?.mfChangePct ?? diiChangePct,
    diiChangePct,
    promoterPledgePct: existingShp?.promoterPledgePct ?? null,
    institutionalTrend:
      net > 0.15
        ? 'INSTITUTIONAL ACCUMULATION'
        : net < -0.15
          ? 'INSTITUTIONAL TRIMMING'
          : 'STEADY INSTITUTIONAL HOLD',
  };
}

/**
 * Fetches & scores real fundamentals, quarterly earnings growth, shareholding flow,
 * current news trends, and financial events for any NSE/BSE equity.
 */
export async function analyzeStockFundamentalsAndNews({
  symbol,
  label = '',
  publicSlug = null,
  isIndex = false,
  fetchImpl = fetch,
}) {
  if (isIndex) {
    return {
      isIndex: true,
      fundamentals: null,
      newsAndEvents: {
        sentiment: 'NEUTRAL',
        summary: 'Broad market index — evaluate via NIFTY Bias, VIX & Option Chain OI.',
        headlines: [],
        events: [],
      },
    };
  }

  let resolvedSlug = publicSlug;
  let companyName = label || symbol;

  if (!resolvedSlug) {
    try {
      const sRes = await fetchImpl(
        `https://groww.in/v1/api/search/v3/query/global/st_p_query?page=0&query=${encodeURIComponent(
          symbol
        )}&size=5&web=true`,
        {
          headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        }
      );
      if (sRes.ok) {
        const sJson = await sRes.json();
        const match = (sJson?.data?.content || []).find(
          (x) =>
            x.entity_type === 'Stocks' &&
            String(x.nse_scrip_code || '').toUpperCase() === String(symbol).toUpperCase()
        );
        if (match) {
          resolvedSlug = match.search_id;
          companyName = match.title || companyName;
        }
      }
    } catch {
      resolvedSlug = null;
    }
  }

  const newsQuery = encodeURIComponent(`${companyName !== symbol ? companyName : symbol} NSE stock`);
  const eventsQuery = encodeURIComponent(
    `${companyName !== symbol ? companyName : symbol} quarterly results OR dividend OR split OR order OR board meeting`
  );

  const [compSettled, newsSettled, eventsSettled] = await Promise.allSettled([
    resolvedSlug
      ? fetchImpl(
          `https://groww.in/v1/api/stocks_data/v1/company/search_id/${encodeURIComponent(
            resolvedSlug
          )}?page=0&size=10`,
          {
            headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
            signal: AbortSignal.timeout(8000),
          }
        ).then((r) => (r.ok ? r.json() : null))
      : Promise.resolve(null),
    fetchImpl(
      `https://news.google.com/rss/search?q=${newsQuery}&hl=en-IN&gl=IN&ceid=IN:en`,
      { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(7500) }
    ).then((r) => (r.ok ? r.text() : '')),
    fetchImpl(
      `https://news.google.com/rss/search?q=${eventsQuery}&hl=en-IN&gl=IN&ceid=IN:en`,
      { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(7500) }
    ).then((r) => (r.ok ? r.text() : '')),
  ]);

  let fundamentals = null;
  const comp = compSettled.status === 'fulfilled' ? compSettled.value : null;

  if (comp && (Array.isArray(comp.fundamentals) || comp.financialStatementV2)) {
    const metrics = parseFundamentalsArray(comp.fundamentals);
    const growth = extractGrowthFromFinancials(comp.financialStatementV2);
    const rawShp = extractShareholdingTrend(comp.shareHoldingPattern);
    const shareholding = extractShareholdingV2Fallback(comp.shareholdingPatternV2, rawShp);

    const peers = Array.isArray(comp.similarAssets?.peerList)
      ? comp.similarAssets.peerList
          .slice(0, 4)
          .map((p) => ({
            symbol: String(p?.companyHeader?.nseScriptCode || p?.companyHeader?.bseScriptCode || '').toUpperCase(),
            name: p?.companyHeader?.displayName || p?.companyHeader?.shortName || '',
            peRatio: p?.peRatio ?? null,
            marketCap: p?.marketCap ?? null,
          }))
          .filter((p) => p.symbol && p.symbol !== String(symbol).toUpperCase())
      : [];

    const week52High = comp.priceData?.nse?.yearHighPrice ?? comp.priceData?.bse?.yearHighPrice ?? null;
    const week52Low = comp.priceData?.nse?.yearLowPrice ?? comp.priceData?.bse?.yearLowPrice ?? null;

    let fundScore = 0;
    const reasons = [];

    if (metrics.roePct != null) {
      if (metrics.roePct >= 15) {
        fundScore += 2;
        reasons.push(`Strong ROE ${metrics.roePct}%`);
      } else if (metrics.roePct >= 10) {
        fundScore += 1;
        reasons.push(`Healthy ROE ${metrics.roePct}%`);
      } else {
        fundScore -= 0.5;
        reasons.push(`Modest ROE ${metrics.roePct}%`);
      }
    }

    if (metrics.peRatio != null && metrics.industryPe != null && metrics.industryPe > 0) {
      if (metrics.peRatio <= metrics.industryPe * 0.95) {
        fundScore += 1.5;
        reasons.push(`Valuation P/E ${metrics.peRatio} at discount vs Ind P/E ${metrics.industryPe}`);
      } else if (metrics.peRatio > metrics.industryPe * 1.35) {
        fundScore -= 1;
        reasons.push(`Premium P/E ${metrics.peRatio} vs Ind P/E ${metrics.industryPe}`);
      } else {
        reasons.push(`Fairly valued P/E ${metrics.peRatio} vs Ind ${metrics.industryPe}`);
      }
    }

    if (metrics.debtToEquity != null) {
      if (metrics.debtToEquity <= 0.5) {
        fundScore += 1;
        reasons.push(`Low leverage (D/E ${metrics.debtToEquity})`);
      } else if (metrics.debtToEquity >= 1.5) {
        fundScore -= 1.5;
        reasons.push(`Elevated debt (D/E ${metrics.debtToEquity})`);
      }
    }

    if (growth.profitGrowth?.yoyPct != null) {
      if (growth.profitGrowth.yoyPct >= 12) {
        fundScore += 2;
        reasons.push(`Net Profit YoY +${growth.profitGrowth.yoyPct}% (${growth.profitGrowth.latestPeriod})`);
      } else if (growth.profitGrowth.yoyPct < -5) {
        fundScore -= 1.5;
        reasons.push(`Net Profit YoY ${growth.profitGrowth.yoyPct}% (${growth.profitGrowth.latestPeriod})`);
      }
    } else if (growth.profitGrowth?.qoqPct != null) {
      if (growth.profitGrowth.qoqPct >= 8) {
        fundScore += 1;
        reasons.push(`Profit QoQ +${growth.profitGrowth.qoqPct}%`);
      }
    }

    if (shareholding?.institutionalTrend === 'INSTITUTIONAL ACCUMULATION') {
      fundScore += 1;
      reasons.push(
        `Institutional buying (FII ${shareholding.fiiChangePct >= 0 ? '+' : ''}${shareholding.fiiChangePct}%, DII/MF ${
          shareholding.diiChangePct >= 0 ? '+' : ''
        }${shareholding.diiChangePct}%)`
      );
    } else if (shareholding?.institutionalTrend === 'INSTITUTIONAL TRIMMING') {
      fundScore -= 1;
      reasons.push(
        `Institutional trimming (FII ${shareholding.fiiChangePct >= 0 ? '+' : ''}${shareholding.fiiChangePct}%, DII/MF ${
          shareholding.diiChangePct >= 0 ? '+' : ''
        }${shareholding.diiChangePct}%)`
      );
    }

    const fundamentalVerdict =
      fundScore >= 3
        ? 'FUNDAMENTALLY STRONG'
        : fundScore <= -1
          ? 'FUNDAMENTALLY CAUTIOUS / EXPENSIVE'
          : 'BALANCED FUNDAMENTALS';

    fundamentals = {
      companyName: comp.header?.displayName || companyName,
      sector: comp.header?.industryName || 'NSE Equity',
      ceo: comp.details?.ceo || null,
      isFnoEnabled: Boolean(comp.header?.isFnoEnabled || comp.header?.isNseFnoEnabled),
      week52High,
      week52Low,
      upcomingResultsDate: comp.upcomingEvents?.[0]?.date || null,
      promoterPledgePct: shareholding?.promoterPledgePct ?? null,
      peers,
      ...metrics,
      ...growth,
      shareholding,
      score: round2(fundScore),
      verdict: fundamentalVerdict,
      highlights: reasons,
    };
  }

  // Merge and deduplicate News + Financial Event headlines
  const rawNews = newsSettled.status === 'fulfilled' ? parseGoogleNewsRss(newsSettled.value, 6) : [];
  const rawEvents = eventsSettled.status === 'fulfilled' ? parseGoogleNewsRss(eventsSettled.value, 5) : [];

  const seenTitles = new Set();
  const combined = [];
  for (const item of [...rawNews, ...rawEvents]) {
    const key = item.title.toLowerCase().slice(0, 60);
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    combined.push(item);
  }

  const headlines = combined.slice(0, 5);
  const events = combined
    .filter((i) => i.eventType !== 'NEWS TREND')
    .slice(0, 4);

  const posCount = combined.filter((i) => i.sentiment === 'POSITIVE').length;
  const negCount = combined.filter((i) => i.sentiment === 'NEGATIVE').length;
  let newsSentiment = 'NEUTRAL';
  if (posCount > negCount) newsSentiment = 'POSITIVE TREND';
  else if (negCount > posCount) newsSentiment = 'NEGATIVE / CAUTIOUS';
  else if (posCount > 0 && posCount === negCount) newsSentiment = 'MIXED';

  return {
    isIndex: false,
    fundamentals,
    newsAndEvents: {
      sentiment: newsSentiment,
      positiveCount: posCount,
      negativeCount: negCount,
      headlines,
      events,
    },
  };
}
