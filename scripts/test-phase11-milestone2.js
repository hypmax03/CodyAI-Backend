/**
 * Phase 11 — Milestone 2 Unit Tests
 * Verifies the Unified AI Provider Registry, Zod Normalization Interface,
 * Adapter Contract Validation, Capability Detection, and Provider Factory.
 * Note: Uses clean mock adapters strictly for unit testing the Milestone 2 abstraction;
 * no live provider API calls are simulated as real connections.
 */
const assert = require('node:assert/strict');
const { z } = require('zod');
const {
  PROVIDER_IDS,
  listSupportedProviders,
  getProviderDefinition,
  isModelSupportedByProvider,
  getModelMetadata,
  assertProviderCapabilities,
} = require('../src/services/ai/providers/providerRegistry');
const {
  normalizeUsage,
  assertValidProviderAdapter,
  validateNormalizedResponse,
  providerConnectionResultSchema,
} = require('../src/services/ai/providers/aiProvider.interface');
const {
  registerProvider,
  hasProvider,
  getProvider,
  listRegisteredProviders,
  unregisterProvider,
} = require('../src/services/ai/providers/providerFactory');

async function runTests() {
  console.log('Running Phase 11 Milestone 2 Provider Interface & Factory unit tests...\n');

  // 1. Provider registry lists Gemini, OpenAI, and Anthropic with curated models
  const providers = listSupportedProviders();
  assert.deepEqual(
    providers.map((p) => p.id),
    ['gemini', 'openai', 'anthropic']
  );
  assert.equal(getProviderDefinition('GEMINI').id, 'gemini');
  assert.equal(isModelSupportedByProvider('openai', 'gpt-4o-mini'), true);
  assert.equal(isModelSupportedByProvider('openai', 'nonexistent-model'), false);
  console.log('[1/6 PASS] Provider registry exposes Gemini, OpenAI, and Anthropic catalogs');

  // 2. Unknown providers & unsupported models throw clean AppErrors
  assert.throws(
    () => getProviderDefinition('unknown-llm'),
    (err) => err.statusCode === 400 && err.code === 'UNSUPPORTED_PROVIDER'
  );
  assert.throws(
    () => getModelMetadata('anthropic', 'gpt-4o'),
    (err) => err.statusCode === 400 && err.code === 'UNSUPPORTED_MODEL'
  );
  const geminiCap = assertProviderCapabilities('gemini', 'gemini-2.5-flash', {
    structuredOutput: true,
    streaming: true,
  });
  assert.equal(geminiCap.contextWindow, 1048576);
  console.log('[2/6 PASS] Provider registry rejects unsupported providers/models & validates capabilities');

  // 3. Usage normalization never fabricates numbers when counts are unavailable
  const emptyUsage = normalizeUsage(null);
  assert.deepEqual(emptyUsage, {
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    available: false,
  });
  const realUsage = normalizeUsage({ inputTokens: 120, outputTokens: 80 });
  assert.deepEqual(realUsage, {
    inputTokens: 120,
    outputTokens: 80,
    totalTokens: 200,
    available: true,
  });
  console.log('[3/6 PASS] Token usage normalization computes totals & marks missing usage unavailable');

  // 4. Adapter contract validator rejects incomplete adapters
  assert.throws(
    () =>
      assertValidProviderAdapter({
        providerId: 'openai',
        generateText: async () => ({}),
      }),
    (err) => err.code === 'INVALID_PROVIDER_ADAPTER'
  );
  assert.throws(
    () =>
      assertValidProviderAdapter({
        providerId: 'invalid-provider',
        getCapabilities: () => ({}),
        generateText: async () => ({}),
        generateStructured: async () => ({}),
        streamText: async () => ({}),
        testConnection: async () => ({}),
      }),
    (err) => err.code === 'INVALID_PROVIDER_ADAPTER'
  );
  console.log('[4/6 PASS] Adapter validator blocks incomplete or unrecognized provider modules');

  // 5. Response schema normalization validates text, structured, and connection test responses
  const validatedText = validateNormalizedResponse({
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    content: 'Hello from unit test',
    usage: realUsage,
    finishReason: 'stop',
    durationMs: 42,
  });
  assert.equal(validatedText.provider, 'gemini');

  const validatedStructured = validateNormalizedResponse(
    {
      provider: 'anthropic',
      model: 'claude-3-7-sonnet-latest',
      content: '{"ok":true}',
      data: { ok: true },
      usage: emptyUsage,
      finishReason: 'end_turn',
      durationMs: 115,
    },
    { structured: true }
  );
  assert.deepEqual(validatedStructured.data, { ok: true });

  const connTest = providerConnectionResultSchema.parse({
    provider: 'openai',
    available: false,
    configured: false,
    model: 'gpt-4o-mini',
    latencyMs: null,
    message: 'API key not configured.',
  });
  assert.equal(connTest.configured, false);
  console.log('[5/6 PASS] Normalized response & connection Zod schemas validate outputs');

  // 6. Provider factory registration, retrieval, 501 unimplemented guard & cleanup
  assert.throws(
    () => getProvider('openai'),
    (err) => err.statusCode === 501 && err.code === 'PROVIDER_NOT_IMPLEMENTED'
  );

  const mockOpenAiAdapter = {
    providerId: 'openai',
    getCapabilities: () => ({ structuredOutput: true, streaming: true }),
    generateText: async ({ model }) =>
      validateNormalizedResponse({
        provider: 'openai',
        model: model || 'gpt-4o-mini',
        content: 'Mock unit-test output',
        usage: realUsage,
        finishReason: 'stop',
        durationMs: 5,
      }),
    generateStructured: async ({ model, schema }) => {
      const sample = schema.parse({ message: 'Mock structured' });
      return validateNormalizedResponse(
        {
          provider: 'openai',
          model: model || 'gpt-4o-mini',
          content: JSON.stringify(sample),
          data: sample,
          usage: realUsage,
          finishReason: 'stop',
          durationMs: 6,
        },
        { structured: true }
      );
    },
    streamText: async () => 'stream-ok',
    testConnection: async () => connTest,
  };

  try {
    registerProvider(mockOpenAiAdapter);
    assert.equal(hasProvider('openai'), true);
    assert.ok(listRegisteredProviders().includes('openai'));

    const resolved = getProvider('openai');
    const structuredRes = await resolved.generateStructured({
      prompt: 'test',
      schema: z.object({ message: z.string() }),
    });
    assert.equal(structuredRes.data.message, 'Mock structured');
    assert.ok(PROVIDER_IDS.includes(resolved.providerId));
  } finally {
    unregisterProvider('openai');
  }

  assert.equal(hasProvider('openai'), false);
  console.log('[6/6 PASS] Provider factory registration, execution & cleanup verified');

  console.log('\nAll Phase 11 Milestone 2 unit tests passed.');
}

runTests().catch((error) => {
  console.error('Milestone 2 unit test suite failed:', error);
  process.exit(1);
});
