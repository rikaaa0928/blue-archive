export const SchemaType = Object.freeze({ OBJECT: 'object', ARRAY: 'array', STRING: 'string', INTEGER: 'integer', NUMBER: 'number', BOOLEAN: 'boolean' });

export function responsesConfig(env = process.env) {
  const baseURL = String(env.CPA_API_URL || '').trim().replace(/\/+$/u, '');
  const apiKey = String(env.CPA_API_KEY || '').trim();
  if (!baseURL || !apiKey) throw new Error('CPA_API_URL and CPA_API_KEY are required for LLM calls');
  const parsed = new URL(baseURL);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('CPA_API_URL must use HTTP or HTTPS');
  // CPA commonly exposes its host root in the environment; Responses is under /v1.
  const apiBaseURL = parsed.pathname === '/' ? `${baseURL}/v1` : baseURL;
  return { baseURL: apiBaseURL, apiKey, maxRetries: 0, timeout: 600_000 };
}

export async function createResponsesClient(options = {}) {
  const { default: OpenAI } = await import('openai');
  const { baseURL, apiKey, ...otherOptions } = options;
  return new OpenAI({ ...responsesConfig({ ...process.env, CPA_API_URL: baseURL || process.env.CPA_API_URL, CPA_API_KEY: apiKey || process.env.CPA_API_KEY }), ...otherOptions });
}

export function responseText(response) {
  if (response?.error || ['failed', 'incomplete', 'cancelled'].includes(response?.status)) {
    throw new Error(`LLM response ${response.status || 'failed'}: ${response.error?.message || response.incomplete_details?.reason || 'no complete result'}`);
  }
  const text = response?.output_text ?? (response?.output || [])
    .filter(item => item.type === 'message')
    .flatMap(item => item.content || [])
    .filter(item => item.type === 'output_text')
    .map(item => item.text || '').join('');
  if (!text) throw new Error('LLM response contains no output text');
  return text;
}

export function imageInput(mimeType, data) {
  return { type: 'input_image', image_url: `data:${mimeType};base64,${data}` };
}

export async function generateStructuredResponse(client, { model, prompt, schema, instructions, thinkingLevel, temperature, images = [] }) {
  return client.responses.create({
    model,
    input: images.length ? [{ role: 'user', content: [{ type: 'input_text', text: prompt }, ...images] }] : prompt,
    ...(instructions ? { instructions } : {}),
    ...(thinkingLevel ? { reasoning: { effort: thinkingLevel.toLowerCase() } } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    text: { format: { type: 'json_schema', name: 'result', schema, strict: false } },
    store: false,
  });
}
