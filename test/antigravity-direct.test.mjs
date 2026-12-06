import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildCloudCodeEnvelope,
  parseCloudCodeSseText,
  callAntigravityDirect,
  stripAntigravityPrefix,
  isNonThinkingFlashLite
} from '../src/core/antigravity-direct.mjs';

test('buildCloudCodeEnvelope strips prefix and omits thinkingConfig for gemini-3.5-flash-lite', () => {
  assert.equal(stripAntigravityPrefix('antigravity/gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
  assert.equal(isNonThinkingFlashLite('gemini-3.5-flash-lite'), true);
  assert.equal(isNonThinkingFlashLite('gemini-3.8-flash-low'), false);

  const env = buildCloudCodeEnvelope({
    model: 'antigravity/gemini-3.5-flash-lite',
    projectId: 'aicode-consumers',
    systemPrompt: 'Translate to en',
    userPayload: '{"targetLanguage":"en","parts":["Привет"]}'
  });

  assert.equal(env.model, 'gemini-3.5-flash-lite');
  assert.equal(env.project, 'aicode-consumers');
  assert.equal(env.userAgent, 'antigravity');
  assert.equal(env.requestType, 'agent');
  assert.equal(env.request.generationConfig.thinkingConfig, undefined);
  assert.match(env.request.contents[0].parts[0].text, /Translate to en/);
});

test('parseCloudCodeSseText concatenates non-thought parts across SSE events', () => {
  const sse = [
    'data: {"response":{"candidates":[{"content":{"parts":[{"thought":true,"text":"hidden"},{"text":"{\\"sourceLanguage\\":\\"ru\\","}]}}]}}',
    '',
    'data: {"response":{"candidates":[{"content":{"parts":[{"text":"\\"parts\\":[\\"Hello\\"]}"}]}}]}}',
    '',
    'data: [DONE]',
    ''
  ].join('\n');

  const out = parseCloudCodeSseText(sse);
  assert.equal(out, '{"sourceLanguage":"ru","parts":["Hello"]}');
});

test('callAntigravityDirect refreshes expired token and returns translated text from Cloud Code SSE', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tra-direct-test-'));
  let refreshed = false;
  let sawModel = '';

  const mockFetch = async (url, init) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      refreshed = true;
      return new Response(
        JSON.stringify({ access_token: 'fresh-access-tok', expires_in: 3600 }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (String(url).includes('v1internal:streamGenerateContent')) {
      const body = JSON.parse(init.body);
      sawModel = body.model;
      assert.equal(init.headers.Authorization, 'Bearer fresh-access-tok');
      assert.equal(body.request.generationConfig.thinkingConfig, undefined);
      const sse =
        'data: {"response":{"candidates":[{"content":{"parts":[{"text":"{\\"sourceLanguage\\":\\"ru\\",\\"parts\\":[\\"Disk OK\\"]}"}]}}]}}\n\n';
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response('Not found', { status: 404 });
  };

  try {
    fs.writeFileSync(
      path.join(tmp, 'antigravity-auth.json'),
      JSON.stringify({
        email: 'user@example.com',
        projectId: 'aicode-consumers',
        accessToken: 'expired-tok',
        refreshToken: 'refresh-tok-123',
        expiresAt: Date.now() - 10_000
      })
    );

    const text = await callAntigravityDirect({
      dataDir: tmp,
      model: 'gemini-3.5-flash-lite',
      systemPrompt: 'Translate',
      userPayload: '{"targetLanguage":"en","parts":["Диск ок"]}',
      fetchImpl: mockFetch
    });

    assert.equal(refreshed, true);
    assert.equal(sawModel, 'gemini-3.5-flash-lite');
    assert.equal(text, '{"sourceLanguage":"ru","parts":["Disk OK"]}');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
