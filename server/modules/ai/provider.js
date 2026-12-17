import { HttpError } from '../../lib/http.js';
import { basePrisma } from '../../db.js';

/**
 * Minimal LLM provider boundary. One place to change vendor/model.
 * Configure with AI_PROVIDER=openai|anthropic, the matching API key, and AI_MODEL.
 * Returns parsed JSON validated by the caller's zod schema. Never invents data on failure.
 */
export class AiUnavailableError extends HttpError {
  constructor(message, code = 'AI_UNAVAILABLE') { super(503, message, code); }
}

export function aiConfig() {
  const provider = (process.env.AI_PROVIDER || (process.env.OPENAI_API_KEY ? 'openai' : process.env.ANTHROPIC_API_KEY ? 'anthropic' : '')).toLowerCase();
  const model = process.env.AI_MODEL || '';
  const key = provider === 'openai' ? process.env.OPENAI_API_KEY : provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : '';
  return { provider, model, configured: Boolean(provider && model && key), key };
}

async function callOpenAI({ key, model, system, user, maxTokens, signal }) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      response_format: { type: 'json_object' },
      max_completion_tokens: maxTokens,
    }),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new AiUnavailableError(`AI provider error (${res.status})`, 'AI_PROVIDER_ERROR');
  return {
    text: data.choices?.[0]?.message?.content || '',
    inputTokens: data.usage?.prompt_tokens || 0,
    outputTokens: data.usage?.completion_tokens || 0,
  };
}

async function callAnthropic({ key, model, system, user, maxTokens, signal }) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, system, max_tokens: maxTokens, messages: [{ role: 'user', content: user }] }),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new AiUnavailableError(`AI provider error (${res.status})`, 'AI_PROVIDER_ERROR');
  return {
    text: (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(''),
    inputTokens: data.usage?.input_tokens || 0,
    outputTokens: data.usage?.output_tokens || 0,
  };
}

function extractJson(text) {
  const t = String(text || '').trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const m = t.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* invalid */ } }
  return null;
}

const period = () => new Date().toISOString().slice(0, 7);

export async function recordAiUsage(workspaceId, { inputTokens, outputTokens, feature }) {
  await basePrisma.usageRecord.createMany({
    data: [
      { workspaceId, metric: 'AI_REQUEST', quantity: 1, period: period(), metadata: { feature } },
      { workspaceId, metric: 'AI_INPUT_TOKENS', quantity: inputTokens, period: period(), metadata: { feature } },
      { workspaceId, metric: 'AI_OUTPUT_TOKENS', quantity: outputTokens, period: period(), metadata: { feature } },
    ],
  });
}

/**
 * Generate structured JSON. `schema` is a zod schema; invalid output throws AI_INVALID_OUTPUT.
 * Usage is recorded even when validation fails (the tokens were spent).
 * `transport` is injectable for tests.
 */
export async function generateJson({ workspaceId, feature, system, user, schema, maxTokens = 800, timeoutMs = 25000, transport }) {
  const cfg = aiConfig();
  if (!transport && !cfg.configured) throw new AiUnavailableError('AI is not configured for this workspace yet', 'AI_NOT_CONFIGURED');
  const call = transport || (cfg.provider === 'anthropic' ? callAnthropic : callOpenAI);
  let result;
  try {
    result = await call({ key: cfg.key, model: cfg.model, system, user, maxTokens, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw new AiUnavailableError('AI took too long to respond. Try again.', 'AI_TIMEOUT');
    if (err instanceof AiUnavailableError) throw err;
    throw new AiUnavailableError('AI service is unreachable right now', 'AI_PROVIDER_ERROR');
  }
  if (workspaceId) await recordAiUsage(workspaceId, { inputTokens: result.inputTokens, outputTokens: result.outputTokens, feature });
  const json = extractJson(result.text);
  const parsed = json ? schema.safeParse(json) : { success: false };
  if (!parsed.success) throw new AiUnavailableError('AI returned an unexpected answer. Try again.', 'AI_INVALID_OUTPUT');
  return { data: parsed.data, usage: { inputTokens: result.inputTokens, outputTokens: result.outputTokens } };
}
