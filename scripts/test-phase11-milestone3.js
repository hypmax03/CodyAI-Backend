/**
 * Phase 11 — Milestone 3 Integration & Regression Tests
 * Verifies Gemini migration into the unified provider architecture:
 * - geminiProvider registered and compliant with aiProvider.interface.js
 * - aiProviderService routing, capability enforcement, error preservation (400 / 503)
 * - testProviderConnection safety when GEMINI_API_KEY is empty (or live test when set)
 * - Normalized usage conversion inside agent.service.extractTokenUsage()
 * - All 7 active agents migrated off direct gemini.service.js imports
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { z } = require('zod');

const {
  hasProvider,
  getProvider,
} = require('../src/services/ai/providers/providerFactory');
const {
  assertValidProviderAdapter,
  providerConnectionResultSchema,
} = require('../src/services/ai/providers/aiProvider.interface');
const geminiService = require('../src/services/ai/gemini.service');
const aiProviderService = require('../src/services/ai/aiProvider.service');
const { extractTokenUsage } = require('../src/services/ai/agent.service');
const requirementAgent = require('../src/services/ai/agents/requirement.agent');

async function runTests() {
  console.log('Running Phase 11 Milestone 3 Gemini Migration tests...\n');

  // 1. Gemini provider adapter registered cleanly in providerFactory
  assert.equal(hasProvider('gemini'), true);
  const geminiAdapter = getProvider('gemini');
  assertValidProviderAdapter(geminiAdapter);

  const summary = aiProviderService.getProvidersSummary();
  assert.equal(summary.find((p) => p.id === 'gemini')?.adapterReady, true);
  assert.equal(summary.find((p) => p.id === 'openai')?.adapterReady, false);
  assert.equal(summary.find((p) => p.id === 'anthropic')?.adapterReady, false);
  console.log('[1/7 PASS] Gemini adapter registered & interface-validated in providerFactory');

  // 2. Empty prompt input validation preserved through unified service
  await assert.rejects(
    () =>
      aiProviderService.generateText({
        provider: 'gemini',
        prompt: '   ',
      }),
    (err) => err.statusCode === 400 && err.code === 'INVALID_AI_INPUT'
  );
  console.log('[2/7 PASS] Invalid prompt input rejected cleanly -> 400 INVALID_AI_INPUT');

  // 3. Connection test & missing-key handling (or live Gemini check when key configured)
  const geminiStatus = geminiService.getGeminiStatus();
  const connRes = await aiProviderService.testProviderConnection({
    provider: 'gemini',
  });
  providerConnectionResultSchema.parse(connRes);

  if (!geminiStatus.configured) {
    assert.equal(connRes.available, false);
    assert.equal(connRes.configured, false);

    await assert.rejects(
      () =>
        aiProviderService.generateStructured({
          provider: 'gemini',
          prompt: 'Hello Gemini',
          schema: z.object({ ok: z.boolean() }),
        }),
      (err) => err.statusCode === 503 && err.code === 'GEMINI_NOT_CONFIGURED'
    );
    console.log('[3/7 PASS] Missing GEMINI_API_KEY handled cleanly (503 + safe connection test)');
    console.log('[BLOCKED] Live Gemini provider ping skipped: GEMINI_API_KEY is empty in backend/.env');
  } else {
    assert.equal(connRes.available, true);
    assert.equal(connRes.configured, true);
    console.log('[3/7 PASS] Live Gemini connection verified via unified aiProviderService');
  }

  // 4. Controlled unit stub confirms unified normalized usage flows into extractTokenUsage
  const originalStructured = geminiService.generateStructured;
  try {
    geminiService.generateStructured = async ({ schema }) => {
      const sample = schema.parse({ summary: 'Normalized test', ready: true });
      return {
        data: sample,
        rawText: JSON.stringify(sample),
        model: 'gemini-2.5-flash',
        usageMetadata: {
          promptTokenCount: 45,
          candidatesTokenCount: 15,
          totalTokenCount: 60,
        },
        finishReason: 'stop',
      };
    };

    const unifiedRes = await aiProviderService.generateStructured({
      provider: 'gemini',
      prompt: 'Test unified structured response',
      schema: z.object({ summary: z.string(), ready: z.boolean() }),
    });

    assert.equal(unifiedRes.provider, 'gemini');
    assert.equal(unifiedRes.model, 'gemini-2.5-flash');
    assert.deepEqual(unifiedRes.usage, {
      inputTokens: 45,
      outputTokens: 15,
      totalTokens: 60,
      available: true,
    });

    const mappedForDb = extractTokenUsage(unifiedRes.usage);
    assert.deepEqual(mappedForDb, {
      promptTokens: 45,
      candidatesTokens: 15,
      totalTokens: 60,
    });
    console.log('[4/7 PASS] Normalized provider output & extractTokenUsage mapping verified');
  } finally {
    geminiService.generateStructured = originalStructured;
  }

  // 5. Verify requirementAgent delegates through aiProviderService (zero direct geminiService dependency)
  const originalUnified = aiProviderService.generateStructured;
  try {
    let calledViaUnified = false;
    aiProviderService.generateStructured = async (opts) => {
      calledViaUnified = true;
      const sample = opts.schema.parse({
        projectOverview: 'Demo overview',
        problemStatement: 'Demo problem',
        mainObjectives: ['Goal 1'],
        targetUsers: [{ role: 'Developer', description: 'User' }],
        coreFeatures: [{ name: 'Auth', description: 'Login', priority: 'must_have' }],
        functionalRequirements: ['Req 1'],
        nonFunctionalRequirements: ['Fast'],
        recommendedTechStack: {
          frontend: 'Next.js',
          backend: 'Express',
          database: 'MongoDB',
          rationale: 'MERN',
        },
        frontendRequirements: ['UI'],
        backendRequirements: ['API'],
        databaseRequirements: ['DB'],
        authenticationRequirements: ['JWT'],
        securityConsiderations: ['Validation'],
        externalApiIntegrations: [],
        potentialChallenges: ['Scale'],
        assumptionsAndMissingInfo: ['None'],
        suggestedDevelopmentPhases: [{ phase: 'P1', summary: 'Init' }],
        initialMvpScope: ['MVP'],
      });
      return {
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        content: JSON.stringify(sample),
        data: sample,
        usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, available: true },
        finishReason: 'stop',
        durationMs: 12,
      };
    };

    const reqRes = await requirementAgent.run({
      projectIdea: 'Build a real-time markdown collaboration workspace for engineering teams.',
    });
    assert.equal(calledViaUnified, true);
    assert.equal(reqRes.provider, 'gemini');
    assert.equal(reqRes.usageMetadata.totalTokens, 30);
    console.log('[5/7 PASS] Migrated Requirement Agent invokes unified aiProviderService cleanly');
  } finally {
    aiProviderService.generateStructured = originalUnified;
  }

  // 6. Confirm zero active agent files directly import gemini.service.js anymore
  const agentsDir = path.resolve(__dirname, '../src/services/ai/agents');
  for (const fileName of [
    'requirement.agent.js',
    'planner.agent.js',
    'architect.agent.js',
    'developer.agent.js',
    'reviewer.agent.js',
    'debugger.agent.js',
    'testing.agent.js',
  ]) {
    const source = fs.readFileSync(path.join(agentsDir, fileName), 'utf8');
    assert.equal(
      source.includes('gemini.service'),
      false,
      `${fileName} should use aiProvider.service.js instead of importing gemini.service.js directly.`
    );
    assert.equal(
      source.includes('aiProvider.service'),
      true,
      `${fileName} should import aiProvider.service.js.`
    );
  }
  console.log('[6/7 PASS] All 7 active agents decoupled from direct gemini.service imports');

  // 7. Unsupported provider still fails safely through aiProviderService
  await assert.rejects(
    () =>
      aiProviderService.generateText({
        provider: 'openai',
        prompt: 'Test unimplemented OpenAI before Milestone 4',
      }),
    (err) => err.statusCode === 501 && err.code === 'PROVIDER_NOT_IMPLEMENTED'
  );
  console.log('[7/7 PASS] Unimplemented providers fail cleanly with 501 PROVIDER_NOT_IMPLEMENTED');

  console.log('\nAll Phase 11 Milestone 3 tests completed.');
}

runTests().catch((error) => {
  console.error('Milestone 3 test suite failed:', error);
  process.exit(1);
});
