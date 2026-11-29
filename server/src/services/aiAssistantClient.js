import { config } from '../config/env.js';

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
  fetchImpl = fetch,
}) {
  const geminiKey = config.ai?.geminiApiKey;
  const openaiKey = config.ai?.openaiApiKey;
  if (!geminiKey && !openaiKey) {
    return null;
  }

  const systemInstruction = [
    'You are OK JAANU, the intelligent AI Trading Assistant inside Ghost Trader (Indian NSE/BSE markets).',
    `Current IST Clock: ${istNowLabel}.`,
    'Rules:',
    '1. Answer the EXACT question the user asked clearly, conversationally, and directly in the first sentence.',
    '2. If live Ghost Trader JSON context is provided below, rely strictly on those verified numbers (LTP, Bias, PCR, Pivots, Entries, EOD stats) without inventing prices.',
    '3. Keep responses concise (3-6 clear sentences or tight bullets), helpful, and human-like.',
    '4. For general non-stock questions (time, math, trading education, greetings, follow-ups), answer naturally without dumping stock analysis.',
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
          generationConfig: { temperature: 0.35, maxOutputTokens: 450 },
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
        body: JSON.stringify({ model, messages, temperature: 0.35, max_tokens: 450 }),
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

