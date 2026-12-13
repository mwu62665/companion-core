/**
 * Zero-dependency OpenAI-compatible Chat Completions client.
 * Supports separate N1 (primary brain) and N2 (cerebellum) model routing,
 * tool calling, timeout cancellation, and injectable transport for testing.
 */

export function createLlmClient(config, { fetchImpl = globalThis.fetch } = {}) {
  async function chat({
    tier = 'n1',
    messages = [],
    tools = null,
    temperature = 0.7,
    maxTokens = 1200,
    modelOverride = null,
    timeoutMs = 45000,
  }) {
    const profile = tier === 'n2' ? config.n2 : config.n1;
    const baseUrl = (modelOverride?.baseUrl || profile.baseUrl || '').replace(/\/+$/, '');
    const apiKey = modelOverride?.apiKey || profile.apiKey || '';
    const model = modelOverride?.model || profile.model || 'gpt-4o-mini';

    if (!apiKey) {
      throw new Error(
        `LLM API key not configured for ${tier.toUpperCase()}. Set COMPANION_N1_API_KEY in .env or environment.`,
      );
    }

    const body = {
      model,
      messages,
      temperature,
      max_tokens: maxTokens,
    };
    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }

    const res = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`LLM ${tier.toUpperCase()} HTTP ${res.status}: ${errText.slice(0, 240)}`);
    }

    const data = await res.json();
    const msg = data?.choices?.[0]?.message || {};
    const toolCalls = Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map((tc) => ({
          id: tc.id || `call_${Date.now()}`,
          name: tc.function?.name || '',
          arguments: parseToolArgs(tc.function?.arguments),
        }))
      : [];

    return {
      content: typeof msg.content === 'string' ? msg.content : '',
      toolCalls,
      usage: data?.usage || null,
      model: data?.model || model,
    };
  }

  return { chat };
}

function parseToolArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
