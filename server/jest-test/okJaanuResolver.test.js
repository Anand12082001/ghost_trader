import { jest } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseInstrumentCsv,
  resolveUniversalQuery,
} from '../src/services/symbolResolverService.js';
import {
  analyzeChatQuery,
  parseUserPrompt,
} from '../src/services/marketChatbotService.js';
import { sanitizeAndVerifyLlmReply } from '../src/services/aiAssistantClient.js';

const MOCK_INSTRUMENT_CSV = [
  'exchange,exchange_token,trading_symbol,groww_symbol,name,instrument_type,segment,series,isin,underlying_symbol,underlying_exchange_token,expiry_date,strike_price,lot_size,tick_size,freeze_quantity,is_reserved,buy_allowed,sell_allowed,internal_trading_symbol,is_intraday',
  'NSE,3718,VOLTAS-EQ,NSE-VOLTAS,Voltas Ltd,EQ,CASH,EQ,INE226A01021,,,,,,,1,0.05,,0,1,1,VOLTAS-EQ,1',
  'NSE,3045,SBIN-EQ,NSE-SBIN,State Bank of India,EQ,CASH,EQ,INE062A01020,,,,,,,1,0.05,,0,1,1,SBIN-EQ,1',
  'NSE,2885,RELIANCE-EQ,NSE-RELIANCE,Reliance Industries Ltd,EQ,CASH,EQ,INE002A01018,,,,,,,1,0.05,,0,1,1,RELIANCE-EQ,1',
  'NSE,383,BLUESTARCO-EQ,NSE-BLUESTARCO,Blue Star Ltd,EQ,CASH,EQ,INE472A01039,,,,,,,1,0.05,,0,1,1,BLUESTARCO-EQ,1',
  'NSE,9819,HAVELLS-EQ,NSE-HAVELLS,Havells India Ltd,EQ,CASH,EQ,INE176B01034,,,,,,,1,0.05,,0,1,1,HAVELLS-EQ,1',
  'NSE,3456,TMPV-EQ,NSE-TMPV,Tata Motors Passenger Vehicles Ltd,EQ,CASH,EQ,INE155A01022,,,,,,,1,0.05,,0,1,1,TMPV-EQ,1',
  'NSE,11536,TCS-EQ,NSE-TCS,Tata Consultancy Services Ltd,EQ,CASH,EQ,INE467B01029,,,,,,,1,0.05,,0,1,1,TCS-EQ,1',
  'NSE,3499,TATASTEEL-EQ,NSE-TATASTEEL,Tata Steel Ltd,EQ,CASH,EQ,INE081A01020,,,,,,,1,0.05,,0,1,1,TATASTEEL-EQ,1',
  'NSE,3426,TATAPOWER-EQ,NSE-TATAPOWER,Tata Power Company Ltd,EQ,CASH,EQ,INE245A01021,,,,,,,1,0.05,,0,1,1,TATAPOWER-EQ,1',
  'NSE,3432,TATACONSUM-EQ,NSE-TATACONSUM,Tata Consumer Products Ltd,EQ,CASH,EQ,INE192A01025,,,,,,,1,0.05,,0,1,1,TATACONSUM-EQ,1',
  'NSE,3718,VOLTAS26DECFUT,NSE-VOLTAS-29Dec26-FUT,,FUT,FNO,,,VOLTAS,3718,2026-12-29,0,475,0.05,19001,0,1,1,VOLTAS26DECFUT,0',
  'MCX,559933,GOLD05FEB27FUT,MCX-GOLD-05Feb27-FUT,Gold Standard Fut,FUT,COMMODITY,,,GOLD,,2027-02-05,0,100,100.0,1000,,1,1,GOLD05FEB27FUT,0',
  'MCX,560001,SILVERM27FEB27FUT,MCX-SILVERM-27Feb27-FUT,Silver Mini Fut,FUT,COMMODITY,,,SILVERM,,2027-02-27,0,5,5.0,100,,1,1,SILVERM27FEB27FUT,0',
  'MCX,560010,CRUDEOIL19DEC26FUT,MCX-CRUDEOIL-19Dec26-FUT,Crude Oil Fut,FUT,COMMODITY,,,CRUDEOIL,,2026-12-19,0,100,1.0,1000,,1,1,CRUDEOIL19DEC26FUT,0',
  'MCX,560020,NATURALGAS24DEC26FUT,MCX-NATURALGAS-24Dec26-FUT,Natural Gas Fut,FUT,COMMODITY,,,NATURALGAS,,2026-12-24,0,1250,0.1,1000,,1,1,NATURALGAS24DEC26FUT,0',
].join('\n');

function createMockFetch() {
  const makeJson = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  return async (url) => {
    const u = String(url);
    if (u.includes('instrument.csv')) {
      return new Response(MOCK_INSTRUMENT_CSV, { status: 200, headers: { 'content-type': 'text/csv' } });
    }
    if (u.includes('st_p_query')) {
      if (/voltas/i.test(u)) {
        return makeJson({
          data: {
            content: [
              { entity_type: 'Stocks', nse_scrip_code: 'VOLTAS', title: 'Voltas', search_id: 'voltas-ltd' },
              { entity_type: 'OPTION_CHAIN', title: 'VOLTAS option chain', search_id: 'voltas-ltd' },
            ],
          },
        });
      }
      if (/blue/i.test(u)) {
        return makeJson({
          data: {
            content: [{ entity_type: 'Stocks', nse_scrip_code: 'BLUESTARCO', title: 'Blue Star', search_id: 'blue-star-ltd' }],
          },
        });
      }
      return makeJson({ data: { content: [] } });
    }
    if (u.includes('finance.yahoo.com/v1/finance/search')) {
      return makeJson({ quotes: [] });
    }
    if (u.includes('/company/search_id/voltas-ltd')) {
      return makeJson({
        header: { displayName: 'Voltas Ltd', industryName: 'Electrical Appliances', isNseFnoEnabled: true },
        priceData: { nse: { yearLowPrice: 930.5, yearHighPrice: 1582.5 } },
        fundamentals: [
          { name: 'Market Cap', value: '₹40,874Cr' },
          { name: 'ROE', value: '12.4%' },
          { name: 'P/E Ratio(TTM)', value: '62.5' },
          { name: 'Industry P/E', value: '47.5' },
          { name: 'Debt to Equity', value: '0.23' },
        ],
        similarAssets: {
          peerList: [{ companyHeader: { nseScriptCode: 'BLUESTARCO', displayName: 'Blue Star' }, peRatio: 68.2 }],
        },
        shareholdingPatternV2: {
          data: { "Sep '26": { promoters: 30.3, fii: 16.9, dii: 31.4, public: 21.4 } },
        },
      });
    }
    if (u.includes('/commodities/mcx_gold05feb27fut')) {
      const nextPayload = {
        props: {
          pageProps: {
            staticData: {
              commodityContractDetails: {
                contractId: 'MCX_GOLD05FEB27FUT',
                displayName: 'Gold 5 Feb Fut',
                expiryDate: '2027-02-05',
                lotSize: 100,
                tickSize: 100,
              },
              livePriceDetails: {
                ltp: 130082,
                open: 128958,
                high: 131106,
                low: 128766,
                close: 129757,
                dayChange: 325,
                volume: 687900,
                openInterest: 12324,
                prevOpenInterest: 12300,
                oiDayChange: 24,
              },
            },
          },
        },
      };
      return new Response(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextPayload)}</script>`, { status: 200 });
    }
    if (u.includes('news.google.com/rss')) {
      return new Response('<rss><channel></channel></rss>', { status: 200 });
    }
    if (u.includes('/option_chain/')) {
      return makeJson({
        optionChain: {
          expiryDetailsDto: { currentExpiry: '2026-12-29', expiryLotSize: 475 },
          optionChains: [{ strikePrice: 125000, callOption: { openInterest: 8000, prevOpenInterest: 7500, ltp: 42 }, putOption: { openInterest: 9000, prevOpenInterest: 8100, ltp: 31 } }],
        },
      });
    }

    const base = u.includes('VOLTAS') ? 1245 : u.includes('BLUESTARCO') ? 1780 : u.includes('SBIN') ? 810 : 1410;
    const ts = Array.from({ length: 45 }, (_, i) => 1764000000 + i * 900);
    const closes = ts.map((_, i) =>
      Number((base + i * 1.1 + (u.includes('SBIN') ? Math.sin(i / 2.5) * 18 : 0)).toFixed(2)),
    );
    return makeJson({
      chart: {
        result: [
          {
            meta: { regularMarketPrice: closes.at(-1), previousClose: base - 5, currency: 'INR', exchangeName: 'NSE' },
            timestamp: ts,
            indicators: {
              quote: [
                {
                  open: closes.map((p) => p - 1),
                  high: closes.map((p) => p + 3),
                  low: closes.map((p) => p - 3),
                  close: closes,
                  volume: closes.map(() => 15000),
                },
              ],
            },
          },
        ],
      },
    });
  };
}

describe('OK JAANU Universal Symbol Resolver & Parser (Tasks 1-7)', () => {
  const masterIndex = parseInstrumentCsv(MOCK_INSTRUMENT_CSV, '2026-12-10');
  const fakeFetch = createMockFetch();

  test('1. "how about voltas stock ?" overrides stale context RELIANCE and resolves VOLTAS', async () => {
    const parsed = parseUserPrompt('how about voltas stock ?', 'RELIANCE');
    expect(parsed.mode).toBe('instrument');
    expect(parsed.querySymbol).toBe('VOLTAS');
    expect(parsed.overridesContext).toBe(true);

    const res = await resolveUniversalQuery('how about voltas stock ?', 'RELIANCE', {
      masterIndex,
      fetchImpl: fakeFetch,
    });
    expect(res.status).toBe('resolved');
    expect(res.confidence).toBeGreaterThanOrEqual(0.85);
    expect(res.resolved[0].symbol).toBe('VOLTAS');
    expect(res.resolved[0].fnoLotSize).toBe(475);
  });

  test('2. Bare "voltas" and "VOLTAS share price" resolve to VOLTAS accurately', async () => {
    const bare = await resolveUniversalQuery('voltas', '', { masterIndex, fetchImpl: fakeFetch });
    expect(bare.status).toBe('resolved');
    expect(bare.resolved[0].symbol).toBe('VOLTAS');

    const parsedPrice = parseUserPrompt('VOLTAS share price');
    expect(parsedPrice.mode).toBe('instrument');
    expect(parsedPrice.querySymbol).toBe('VOLTAS');
    expect(parsedPrice.questionFocus).toBe('price_only');
  });

  test('3. Typo "tell me about voltaas" fuzzy-resolves to VOLTAS above 0.85 threshold', async () => {
    const res = await resolveUniversalQuery('tell me about voltaas', 'TCS', {
      masterIndex,
      fetchImpl: fakeFetch,
    });
    expect(res.status).toBe('resolved');
    expect(res.confidence).toBeGreaterThanOrEqual(0.85);
    expect(res.resolved[0].symbol).toBe('VOLTAS');
  });

  test('4. "tata motors vs tmpv" resolves cleanly as comparison targeting TMPV', async () => {
    const parsed = parseUserPrompt('tata motors vs tmpv');
    expect(parsed.mode).toBe('compare');
    expect(parsed.symbols).toEqual(['TMPV', 'TMPV']);

    const res = await resolveUniversalQuery('tata motors vs tmpv', '', {
      masterIndex,
      fetchImpl: fakeFetch,
    });
    expect(res.status).toBe('resolved');
    expect(res.resolved[0].symbol).toBe('TMPV');
    expect(res.resolved[1].symbol).toBe('TMPV');
  });

  test('5. Multi-word company "blue star" resolves dynamically to BLUESTARCO', async () => {
    const res = await resolveUniversalQuery('blue star', '', {
      masterIndex,
      fetchImpl: fakeFetch,
    });
    expect(res.status).toBe('resolved');
    expect(res.resolved[0].symbol).toBe('BLUESTARCO');
  });

  test('6. MCX commodities resolve near-month contracts & dynamic lot sizes (no hardcoding)', async () => {
    const gold = await resolveUniversalQuery('gold mcx', '', { masterIndex, fetchImpl: fakeFetch });
    expect(gold.status).toBe('resolved');
    expect(gold.resolved[0].exchange).toBe('MCX');
    expect(gold.resolved[0].contractSymbol).toBe('GOLD05FEB27FUT');
    expect(gold.resolved[0].lotSize).toBe(100);

    const crude = await resolveUniversalQuery('crude oil future', '', { masterIndex, fetchImpl: fakeFetch });
    expect(crude.status).toBe('resolved');
    expect(crude.resolved[0].contractSymbol).toBe('CRUDEOIL19DEC26FUT');
    expect(crude.resolved[0].lotSize).toBe(100);

    const natgas = await resolveUniversalQuery('natural gas', '', { masterIndex, fetchImpl: fakeFetch });
    expect(natgas.status).toBe('resolved');
    expect(natgas.resolved[0].contractSymbol).toBe('NATURALGAS24DEC26FUT');
    expect(natgas.resolved[0].lotSize).toBe(1250);

    const silverMini = await resolveUniversalQuery('silver mini lot size', '', { masterIndex, fetchImpl: fakeFetch });
    expect(silverMini.status).toBe('resolved');
    expect(silverMini.resolved[0].contractSymbol).toBe('SILVERM27FEB27FUT');
    expect(silverMini.resolved[0].lotSize).toBe(5);
  });

  test('7. Pronoun follow-up "what about its fundamentals?" inherits active contextSymbol', async () => {
    const parsed = parseUserPrompt('what about its fundamentals?', 'RELIANCE');
    expect(parsed.mode).toBe('instrument');
    expect(parsed.querySymbol).toBe('RELIANCE');
    expect(parsed.questionFocus).toBe('fundamentals');
    expect(parsed.inheritedFromContext).toBe(true);

    const res = await resolveUniversalQuery('what about its fundamentals?', 'RELIANCE', {
      masterIndex,
      fetchImpl: fakeFetch,
    });
    expect(res.status).toBe('resolved');
    expect(res.resolved[0].symbol).toBe('RELIANCE');
    expect(res.extraction.inheritedFromContext).toBe(true);
  });

  test('8. Unknown "xyzabc stock" returns not_found (never invents ticker or shows generic help)', async () => {
    const res = await resolveUniversalQuery('xyzabc stock', 'RELIANCE', {
      masterIndex,
      fetchImpl: fakeFetch,
    });
    expect(res.status).toBe('not_found');

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jest-jaanu-nf-'));
    try {
      const chatRes = await analyzeChatQuery({
        message: 'xyzabc stock',
        contextSymbol: 'RELIANCE',
        fetchImpl: fakeFetch,
        sheetOptions: { dataFile: path.join(tmpDir, 'sheet.json'), masterIndex },
      });
      expect(chatRes.structured.mode).toBe('not_found');
      expect(chatRes.replyText).toMatch(/couldn't find/i);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('9. Context switch flow: "reliance" then "how about voltas" switches context cleanly', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jest-jaanu-ctx-'));
    try {
      const r1 = await analyzeChatQuery({
        message: 'reliance',
        contextSymbol: '',
        fetchImpl: fakeFetch,
        sheetOptions: { dataFile: path.join(tmpDir, 'sheet.json'), masterIndex },
      });
      expect(r1.resolvedSymbol).toBe('RELIANCE');

      const r2 = await analyzeChatQuery({
        message: 'how about voltas stock ?',
        contextSymbol: r1.resolvedSymbol,
        fetchImpl: fakeFetch,
        sheetOptions: { dataFile: path.join(tmpDir, 'sheet.json'), masterIndex },
      });
      expect(r2.resolvedSymbol).toBe('VOLTAS');
      expect(r2.replyText).toContain('Layer 1 — Quick Take');
      expect(r2.replyText).toContain('Layer 5 — Scenarios & Risk Control');
      expect(r2.replyText).toContain('not available right now');
      expect(r2.replyText).toContain('Consult a SEBI-registered adviser');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('10. Ambiguous "tata" asks clarification options & MCX gold reports honest hours without fake candles', async () => {
    const ambig = await resolveUniversalQuery('tata', '', { masterIndex, fetchImpl: fakeFetch });
    expect(ambig.status).toBe('ambiguous');
    expect(ambig.clarificationOptions.length).toBeGreaterThanOrEqual(3);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jest-jaanu-mcx-'));
    try {
      const goldChat = await analyzeChatQuery({
        message: 'gold mcx',
        fetchImpl: fakeFetch,
        sheetOptions: { dataFile: path.join(tmpDir, 'sheet.json'), masterIndex },
      });
      expect(goldChat.structured.mode).toBe('commodity');
      expect(goldChat.structured.contractSymbol).toBe('GOLD05FEB27FUT');
      expect(goldChat.structured.lotSize).toBe(100);
      expect(goldChat.structured.candlesAvailable).toBe(false);
      expect(goldChat.replyText).toContain('09:00 AM');
      expect(goldChat.replyText).toContain('LONG BUILDUP');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('11. Hinglish & Multi-stock watchlist & LLM Anti-Hallucination numeric post-check work safely', async () => {
    const hinglish = parseUserPrompt('voltas kaisa hai', 'RELIANCE');
    expect(hinglish.language).toBe('hinglish');
    expect(hinglish.querySymbol).toBe('VOLTAS');

    const multi = await resolveUniversalQuery('analyse VOLTAS, BLUESTAR, HAVELLS', '', {
      masterIndex,
      fetchImpl: fakeFetch,
    });
    expect(multi.status).toBe('resolved');
    expect(multi.resolved.map((x) => x.symbol)).toEqual(['VOLTAS', 'BLUESTARCO', 'HAVELLS']);

    const safeCheck = sanitizeAndVerifyLlmReply({
      llmText: 'Voltas LTP is ₹1,293.40 and ROCE is 99.8% guaranteed profit!',
      deterministicText: 'Verified deterministic reply.',
      groundedContext: { spotPrice: 1293.4 },
      userMessage: 'voltas',
    });
    expect(safeCheck.usedFallback).toBe(true);
    expect(safeCheck.text).toBe('Verified deterministic reply.');
  });

  test('12. "sbi smc setup" overrides VOLTAS context to SBIN and returns focused single-indicator answers', async () => {
    const parsedSmc = parseUserPrompt('sbi smc setup', 'VOLTAS');
    expect(parsedSmc.mode).toBe('instrument');
    expect(parsedSmc.querySymbol).toBe('SBIN');
    expect(parsedSmc.specificIndicator).toBe('SMC');
    expect(parsedSmc.overridesContext).toBe(true);

    const followupSmc = parseUserPrompt('show smc setup', 'VOLTAS');
    expect(followupSmc.mode).toBe('instrument');
    expect(followupSmc.querySymbol).toBe('VOLTAS');
    expect(followupSmc.specificIndicator).toBe('SMC');
    expect(followupSmc.inheritedFromContext).toBe(true);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jest-jaanu-ind-'));
    try {
      const sbiSmc = await analyzeChatQuery({
        message: 'sbi smc setup',
        contextSymbol: 'VOLTAS',
        fetchImpl: fakeFetch,
        sheetOptions: { dataFile: path.join(tmpDir, 'sheet.json'), masterIndex },
      });
      expect(sbiSmc.resolvedSymbol).toBe('SBIN');
      expect(sbiSmc.structured.mode).toBe('instrument');
      expect(sbiSmc.structured.specificIndicator).toBe('SMC');
      expect(sbiSmc.structured.smc).toBeTruthy();
      expect(sbiSmc.structured.smc.available).toBe(true);
      expect(sbiSmc.replyText).toContain('SBIN');
      expect(sbiSmc.replyText).toMatch(/SMC|Smart Money/i);
      expect(sbiSmc.replyText).toMatch(/Order Block/i);
      expect(sbiSmc.replyText).toMatch(/Fair Value Gap|FVG/i);
      expect(sbiSmc.replyText).toMatch(/Liquidity/i);
      expect(sbiSmc.replyText).toContain('Consult a SEBI-registered adviser');
      expect(sbiSmc.replyText).not.toContain('Layer 3 — Fundamentals');
      expect(sbiSmc.replyText).not.toContain('Debt/Eq');
      expect(sbiSmc.replyText).not.toContain('Delivery %');

      const voltasVwap = await analyzeChatQuery({
        message: 'voltas vwap',
        contextSymbol: 'SBIN',
        fetchImpl: fakeFetch,
        sheetOptions: { dataFile: path.join(tmpDir, 'sheet.json'), masterIndex },
      });
      expect(voltasVwap.resolvedSymbol).toBe('VOLTAS');
      expect(voltasVwap.structured.specificIndicator).toBe('VWAP');
      expect(voltasVwap.replyText).toMatch(/VWAP/i);
      expect(voltasVwap.replyText).toContain('Consult a SEBI-registered adviser');
      expect(voltasVwap.replyText).not.toContain('Layer 3 — Fundamentals');
      expect(voltasVwap.replyText).not.toContain('MACD');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

