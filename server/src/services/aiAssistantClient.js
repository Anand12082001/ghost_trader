import { config } from '../config/env.js';

const DOMAIN_SAFE_INTEGERS = new Set([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 20, 21, 25, 26, 30, 45, 50, 52, 60, 100, 200, 500, 1000,
]);

function extractNumericTokens(text) {
  const matches = String(text || '').match(/-?\d{1,3}(?:,\d{2,3})*(?:\.\d+)?|-?\d+(?:\.\d+)?/g) || [];
  const nums = [];
  for (const m of matches) {
    const val = Number(m.replace(/,/g, ''));
    if (Number.isFinite(val)) nums.push(val);
  }
  return nums;
}

function collectGroundedNumbers(node, out = []) {
  if (node == null) return out;
  if (typeof node === 'number' && Number.isFinite(node)) {
    out.push(node);
    return out;
  }
  if (typeof node === 'string') {
    for (const n of extractNumericTokens(node)) out.push(n);
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectGroundedNumbers(item, out);
    return out;
  }
  if (typeof node === 'object') {
    for (const val of Object.values(node)) collectGroundedNumbers(val, out);
  }
  return out;
}

/**
 * Post-check comparing numbers in an LLM reply against verified grounded JSON + user input numbers.
 * Discards LLM output if any fabricated or altered number appears.
 */
export function verifyNumbersAgainstGroundedJson(llmText, groundedContext = {}, userMessage = '') {
  const llmNums = extractNumericTokens(llmText);
  if (llmNums.length === 0) return { valid: true, ungroundedNumbers: [] };

  const allowed = [
    ...collectGroundedNumbers(groundedContext),
    ...extractNumericTokens(userMessage),
  ];

  const ungrounded = [];
  for (const num of llmNums) {
    const absVal = Math.abs(num);
    if (DOMAIN_SAFE_INTEGERS.has(absVal)) continue;
    // Allow calendar years 2020-2035 and small ordinals (1..15 already covered)
    if (Number.isInteger(num) && num >= 2020 && num <= 2035) continue;

    const matched = allowed.some((g) => {
      if (Math.abs(g - num) <= Math.max(0.05, Math.abs(g) * 0.002)) return true;
      if (Math.abs(Math.abs(g) - absVal) <= Math.max(0.05, Math.abs(g) * 0.002)) return true;
      return false;
    });

    if (!matched) {
      ungrounded.push(num);
    }
  }

  return {
    valid: ungrounded.length === 0,
    ungroundedNumbers: ungrounded,
  };
}

/**
 * Validates LLM reply for numeric integrity and SEBI compliance phrasing.
 * Always falls back cleanly to deterministicText if any hallucination or non-compliant claim appears.
 */
export function sanitizeAndVerifyLlmReply({
  llmText,
  deterministicText,
  groundedContext = {},
  userMessage = '',
}) {
  const cleanLlm = String(llmText || '').trim();
  if (!cleanLlm) {
    return { text: deterministicText, usedFallback: true, reason: 'empty_llm_output' };
  }

  if (/\b(guaranteed\s+returns?|100%\s*accuracy|sure\s*shot|risk[-\s]*free\s+profit)\b/i.test(cleanLlm)) {
    return { text: deterministicText, usedFallback: true, reason: 'compliance_violation' };
  }

  const check = verifyNumbersAgainstGroundedJson(cleanLlm, groundedContext, userMessage);
  if (!check.valid) {
    return {
      text: deterministicText,
      usedFallback: true,
      reason: `ungrounded_numbers:${check.ungroundedNumbers.join(',')}`,
    };
  }

  const hasDisclaimer = /SEBI-registered|not investment advice/i.test(cleanLlm);
  const safeText = hasDisclaimer
    ? cleanLlm
    : `${cleanLlm}\n\n_Educational analysis, not investment advice. Consult a SEBI-registered adviser._`;

  return { text: safeText, usedFallback: false, reason: 'verified' };
}

/**
 * Cheap LLM entity-extraction pass: extracts ONLY mentioned symbol/company candidates and language.
 * Strictly forbidden from emitting prices or financial claims.
 */
export async function extractEntitiesViaLlm({
  userMessage,
  contextSymbol = '',
  history = [],
  fetchImpl = fetch,
}) {
  const geminiKey = config.ai?.geminiApiKey;
  const openaiKey = config.ai?.openaiApiKey;
  if (!geminiKey && !openaiKey) {
    return null;
  }

  const systemPrompt = [
    'Extract Indian market trading entities (equities, NSE/BSE companies, indices, futures, options, MCX commodities) from the user message.',
    'NEVER invent tickers, NEVER output prices or targets.',
    `Active conversation symbol: ${contextSymbol || 'NONE'}.`,
    'Respond strictly as compact JSON matching:',
    '{"candidates":[{"text":"string","type":"equity|index|option|future|commodity"}],"language":"en|hinglish","isPronounFollowup":boolean}',
    'Example: "how about voltas stock ?" -> {"candidates":[{"text":"voltas","type":"equity"}],"language":"en","isPronounFollowup":false}',
    'Example: "what about its fundamentals?" -> {"candidates":[],"language":"en","isPronounFollowup":true}',
    'Example: "gold ka trend kaisa hai" -> {"candidates":[{"text":"gold","type":"commodity"}],"language":"hinglish","isPronounFollowup":false}',
  ].join('\n');

  const lastTurn = (Array.isArray(history) ? history : []).slice(-2).map((h) => `${h.role}: ${String(h.text || '').slice(0, 140)}`).join(' | ');
  const prompt = lastTurn ? `Recent context: ${lastTurn}\nMessage: ${userMessage}` : userMessage;

  const parseEntityJson = (rawText) => {
    try {
      const cleaned = String(rawText || '')
        .replace(/^```json\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return null;
      const obj = JSON.parse(jsonMatch[0]);
      if (!obj || typeof obj !== 'object') return null;
      const allowedTypes = new Set(['equity', 'index', 'option', 'future', 'commodity']);
      const candidates = Array.isArray(obj.candidates)
        ? obj.candidates
            .filter((c) => c && typeof c.text === 'string' && c.text.trim().length >= 2)
            .slice(0, 6)
            .map((c) => ({
              text: c.text.trim(),
              type: allowedTypes.has(String(c.type || '').toLowerCase())
                ? String(c.type).toLowerCase()
                : 'equity',
            }))
        : [];
      return {
        candidates,
        language: obj.language === 'hinglish' ? 'hinglish' : 'en',
        isPronounFollowup: Boolean(obj.isPronounFollowup),
      };
    } catch {
      return null;
    }
  };

  if (geminiKey) {
    try {
      const model = config.ai?.model || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.0,
            maxOutputTokens: 180,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const json = await res.json();
        const parsed = parseEntityJson(json?.candidates?.[0]?.content?.parts?.[0]?.text);
        if (parsed) return { provider: 'gemini', ...parsed };
      }
    } catch {
      // Fall back to OpenAI or rule extractor
    }
  }

  if (openaiKey) {
    try {
      const model = config.ai?.model || 'gpt-4o-mini';
      const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          temperature: 0.0,
          max_tokens: 180,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const json = await res.json();
        const parsed = parseEntityJson(json?.choices?.[0]?.message?.content);
        if (parsed) return { provider: 'openai', ...parsed };
      }
    } catch {
      // Fall back to deterministic rule extractor
    }
  }

  return null;
}

/**
 * Invokes an external LLM (Gemini or OpenAI) if configured in environment variables,
 * grounding the response in live Ghost Trader market context and conversation history.
 * Returns null immediately when no LLM API key is configured.
 */
export async function generateGroundedAiReply({
  userMessage,
  history = [],
  groundedContext = {},
  istNowLabel = '',
  language = 'en',
  fetchImpl = fetch,
}) {
  const geminiKey = config.ai?.geminiApiKey;
  const openaiKey = config.ai?.openaiApiKey;
  if (!geminiKey && !openaiKey) {
    return null;
  }

  const systemInstruction = [
    'You are OK JAANU, the intelligent AI Market Analyst inside Ghost Trader (Indian NSE/BSE & MCX markets).',
    `Current IST Clock: ${istNowLabel}.`,
    language === 'hinglish'
      ? 'Language Style: User spoke in Hinglish/Hindi-English. Reply naturally in clear Hinglish (e.g. mix crisp English trading terms with easy conversational Hinglish) while keeping every metric accurate.'
      : 'Language Style: Reply clearly in concise English.',
    'Strict Safety & Anti-Hallucination Rules:',
    '1. Answer the EXACT question the user asked clearly and directly.',
    '2. EVERY number you write MUST come verbatim from the Verified Live Ghost Trader JSON below or the user message. NEVER invent, round differently, or guess prices, PE, ROCE, delivery %, or profit numbers.',
    '3. Frame trade levels purely as conditional SCENARIOS ("If it holds above X..., if it breaks below Y..."), NEVER give personalized "Buy/Sell this now" imperatives.',
    '4. NEVER state or imply guaranteed returns or uncalibrated accuracy %.',
    '5. Keep missing fields explicitly stated as "not available right now" if asked.',
    '6. End analysis replies with: "Educational analysis, not investment advice. Consult a SEBI-registered adviser."',
  ].join('\n');

  const trimmedHistory = (Array.isArray(history) ? history : [])
    .slice(-8)
    .filter((h) => h && typeof h.text === 'string' && h.text.trim())
    .map((h) => ({
      role: h.role === 'user' ? 'user' : 'assistant',
      text: h.text.slice(0, 700),
    }));

  const contextPayload = JSON.stringify(groundedContext);
  const promptWithContext =
    groundedContext && Object.keys(groundedContext).length > 0
      ? `Verified Live Ghost Trader Data:\n${contextPayload}\n\nUser Question: ${userMessage}`
      : userMessage;

  if (geminiKey) {
    try {
      const model = config.ai?.model || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent?key=${encodeURIComponent(geminiKey)}`;

      const contents = [
        ...trimmedHistory.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.text }],
        })),
        { role: 'user', parts: [{ text: promptWithContext }] },
      ];

      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents,
          generationConfig: { temperature: 0.25, maxOutputTokens: 550 },
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const json = await res.json();
        const text = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) return { provider: 'gemini', model, text };
      }
    } catch {
      // Fall through cleanly to local intelligent synthesizer
    }
  }

  if (openaiKey) {
    try {
      const model = config.ai?.model || 'gpt-4o-mini';
      const messages = [
        { role: 'system', content: systemInstruction },
        ...trimmedHistory.map((m) => ({ role: m.role, content: m.text })),
        { role: 'user', content: promptWithContext },
      ];
      const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({ model, messages, temperature: 0.25, max_tokens: 550 }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const json = await res.json();
        const text = json?.choices?.[0]?.message?.content?.trim();
        if (text) return { provider: 'openai', model, text };
      }
    } catch {
      // Fall through cleanly to local intelligent synthesizer
    }
  }

  return null;
}

