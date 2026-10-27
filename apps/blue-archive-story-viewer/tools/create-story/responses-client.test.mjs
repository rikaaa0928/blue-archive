import assert from 'node:assert/strict';
import test from 'node:test';
import { createResponsesClient, responsesConfig, generateStructuredResponse, responseText, imageInput } from './responses-client.mjs';

test('requires CPA configuration and never falls back to Google or OpenAI credentials', () => {
  assert.throws(() => responsesConfig({ OPENAI_API_KEY: 'unused', GOOGLE_CLOUD_PROJECT: 'unused' }), /CPA_API_URL and CPA_API_KEY/);
  assert.equal(responsesConfig({ CPA_API_URL: 'http://cpa.test/v1/', CPA_API_KEY: 'test' }).baseURL, 'http://cpa.test/v1');
  assert.equal(responsesConfig({ CPA_API_URL: 'http://cpa.test', CPA_API_KEY: 'test' }).baseURL, 'http://cpa.test/v1');
});
test('uses the real OpenAI Responses SDK for JSON and image inputs with model names preserved', async () => {
  let seen;
  const client = await createResponsesClient({ baseURL: 'http://cpa.test/v1', apiKey: 'test-key', fetch: async (url, init) => {
    seen = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ id: 'resp_test', object: 'response', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{"ok":true}' }] }] }), { headers: { 'Content-Type': 'application/json' } });
  } });
  const response = await generateStructuredResponse(client, { model: 'gemini-4-argon', prompt: 'Test', instructions: 'Return JSON', thinkingLevel: 'MEDIUM', schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }, images: [imageInput('image/png','AA==')] });
  assert.equal(seen.url, 'http://cpa.test/v1/responses');
  assert.equal(seen.headers.get('authorization'), 'Bearer test-key');
  assert.equal(seen.body.model, 'gemini-4-argon');
  assert.equal(seen.body.text.format.type, 'json_schema');
  assert.equal(seen.body.reasoning.effort, 'medium');
  assert.equal(seen.body.input[0].content[1].image_url, 'data:image/png;base64,AA==');
  assert.equal(responseText(response), '{"ok":true}');
  assert.equal(seen.body.store, false);
});
test('refuses partial or empty responses and collects every output text message', () => {
  assert.throws(() => responseText({ status: 'incomplete', output_text: '{}' }), /incomplete/);
  assert.throws(() => responseText({ output: [] }), /no output text/);
  assert.equal(responseText({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'a' }, { type: 'output_text', text: 'b' }] }] }), 'ab');
});
