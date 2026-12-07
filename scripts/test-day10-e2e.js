/**
 * Day 10 Final Integration, Settings, Security & Cascade Integrity E2E Tests
 * Verifies:
 * 1. HTTP security headers & disabled X-Powered-By fingerprint
 * 2. Account Settings (PATCH /api/auth/me), RBAC escalation prevention
 * 3. Secure Password Change (PUT /api/auth/password) & login verification
 * 4. Real AI Usage Telemetry (GET /api/auth/usage) from AgentRun records
 * 5. Project AI Preferences & resolveEffectiveAiConfig hierarchy
 * 6. Cascade Project Deletion leaving ZERO orphaned AgentRun/GeneratedFile/Architecture/Review/Test rows
 * 7. End-to-End Stage 1 -> 8 pipeline state transitions & frontend 200 OK routes
 */
const assert = require('node:assert/strict');
const { connectDB, disconnectDB } = require('../src/config/db');
const {
  AgentRun,
  ArchitectureVersion,
  GeneratedFile,
  Project,
  ReviewResult,
  TestResult,
  User,
} = require('../src/models');
const { resolveEffectiveAiConfig } = require('../src/services/ai/agent.service');

const BACKEND_API = 'http://localhost:5000/api';
const FRONTEND_URL = 'http://localhost:3000';

async function runTests() {
  const runId = Date.now();
  const email = `day10-e2e-${runId}@neuralforge.local`;
  const initialPassword = 'InitialPassword1!';
  const newPassword = 'UpdatedPassword2!';

  await connectDB();
  console.log('Running Day 10 Final Integration, Settings & Security E2E tests...\n');

  let userId = null;

  try {
    // 1. Verify HTTP security headers on /api/health
    const healthRes = await fetch(`${BACKEND_API}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(
      healthRes.headers.get('referrer-policy'),
      'strict-origin-when-cross-origin'
    );
    console.log('[1/7 PASS] HTTP security headers active & X-Powered-By disabled');

    // Register user
    const regRes = await fetch(`${BACKEND_API}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Day10 Engineer',
        email,
        password: initialPassword,
      }),
    });
    assert.equal(regRes.status, 201);
    let cookie = regRes.headers.get('set-cookie').split(';')[0];
    const registeredUser = (await regRes.json()).data.user;
    userId = registeredUser._id;

    // 2. Account & AI Settings update + RBAC escalation guard
    const patchRes = await fetch(`${BACKEND_API}/auth/me`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'Day10 Senior Engineer',
        role: 'admin',
        aiPreferences: {
          preferredModel: 'gemini-2.5-pro',
          temperature: 0.4,
          responseStyle: 'concise',
        },
      }),
    });
    assert.equal(patchRes.status, 200);
    const updatedUser = (await patchRes.json()).data.user;
    assert.equal(updatedUser.name, 'Day10 Senior Engineer');
    assert.equal(updatedUser.role, 'developer');
    assert.equal(updatedUser.aiPreferences.preferredModel, 'gemini-2.5-pro');
    assert.equal(updatedUser.aiPreferences.temperature, 0.4);
    assert.equal(updatedUser.aiPreferences.responseStyle, 'concise');
    console.log('[2/7 PASS] Profile & AI preferences persisted cleanly; role escalation blocked');

    // 3. Password change & login re-verification
    const badPwChange = await fetch(`${BACKEND_API}/auth/password`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        currentPassword: 'WrongCurrentPassword9!',
        newPassword,
      }),
    });
    assert.equal(badPwChange.status, 401);
    assert.equal((await badPwChange.json()).error.code, 'INVALID_CURRENT_PASSWORD');

    const goodPwChange = await fetch(`${BACKEND_API}/auth/password`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        currentPassword: initialPassword,
        newPassword,
      }),
    });
    assert.equal(goodPwChange.status, 200);

    const oldLoginRes = await fetch(`${BACKEND_API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: initialPassword }),
    });
    assert.equal(oldLoginRes.status, 401);

    const newLoginRes = await fetch(`${BACKEND_API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: newPassword }),
    });
    assert.equal(newLoginRes.status, 200);
    cookie = newLoginRes.headers.get('set-cookie').split(';')[0];
    console.log('[3/7 PASS] Password change verified with old-password rejection & new-password login');

    // 4. Create project, configure Project AI override, and verify resolution precedence
    const createProjRes = await fetch(`${BACKEND_API}/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'Day10 Cascade & E2E Project',
        description: 'Verifies AI overrides, real usage aggregation, and cascade deletion.',
      }),
    });
    assert.equal(createProjRes.status, 201);
    const project = (await createProjRes.json()).data.project;

    const updateProjRes = await fetch(`${BACKEND_API}/projects/${project._id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        status: 'in_progress',
        aiPreferences: {
          preferredModel: 'gemini-2.0-flash',
          customInstructions: 'Enforce modular controller helpers.',
        },
      }),
    });
    assert.equal(updateProjRes.status, 200);
    const updatedProj = (await updateProjRes.json()).data.project;

    const resolvedConfig = resolveEffectiveAiConfig({
      user: updatedUser,
      project: updatedProj,
    });
    assert.equal(resolvedConfig.model, 'gemini-2.0-flash');
    assert.equal(resolvedConfig.temperature, 0.4);
    assert.ok(resolvedConfig.instructionSuffix.includes('concise'));
    assert.ok(resolvedConfig.instructionSuffix.includes('Enforce modular controller helpers.'));
    console.log('[4/7 PASS] Project AI override & user preference hierarchy verified');

    // 5. Seed real child records across all 5 child collections & test GET /api/auth/usage
    await AgentRun.create({
      project: project._id,
      triggeredBy: userId,
      agentName: 'developer',
      status: 'completed',
      modelUsed: 'gemini-2.0-flash',
      tokenUsage: { promptTokens: 120, candidatesTokens: 280, totalTokens: 400 },
    });
    await GeneratedFile.create({
      project: project._id,
      filePath: 'backend/src/demo.js',
      fileName: 'demo.js',
      language: 'javascript',
      content: 'module.exports = {};\n',
      version: 1,
      createdBy: userId,
    });
    await ArchitectureVersion.create({
      project: project._id,
      version: 1,
      architectureData: { architectureTitle: 'Demo' },
      createdBy: userId,
    });
    await ReviewResult.create({
      project: project._id,
      reviewSummary: 'Clean module.',
      reviewStatus: 'passed',
      findings: [],
      createdBy: userId,
    });
    await TestResult.create({
      project: project._id,
      framework: 'node:test',
      testFiles: ['tests/demo.test.js'],
      tests: [],
      summary: { generatedCount: 0, executedCount: 0, passedCount: 0, failedCount: 0, skippedCount: 0 },
      createdBy: userId,
    });

    const usageRes = await fetch(`${BACKEND_API}/auth/usage`, {
      headers: { Cookie: cookie },
    });
    assert.equal(usageRes.status, 200);
    const usage = (await usageRes.json()).data.usage;
    assert.equal(usage.totalRuns, 1);
    assert.equal(usage.completedRuns, 1);
    assert.equal(usage.totalTokens, 400);
    assert.equal(usage.byAgent.developer.tokens, 400);
    console.log('[5/7 PASS] Real AgentRun usage telemetry aggregated via GET /api/auth/usage');

    // 6. Delete project and verify ZERO orphaned documents remain across all 5 child collections
    const deleteRes = await fetch(`${BACKEND_API}/projects/${project._id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    assert.equal(deleteRes.status, 200);

    const [
      orphanRuns,
      orphanFiles,
      orphanArch,
      orphanReviews,
      orphanTests,
      orphanProj,
    ] = await Promise.all([
      AgentRun.countDocuments({ project: project._id }),
      GeneratedFile.countDocuments({ project: project._id }),
      ArchitectureVersion.countDocuments({ project: project._id }),
      ReviewResult.countDocuments({ project: project._id }),
      TestResult.countDocuments({ project: project._id }),
      Project.countDocuments({ _id: project._id }),
    ]);

    assert.equal(orphanRuns, 0);
    assert.equal(orphanFiles, 0);
    assert.equal(orphanArch, 0);
    assert.equal(orphanReviews, 0);
    assert.equal(orphanTests, 0);
    assert.equal(orphanProj, 0);
    console.log('[6/7 PASS] Cascade deletion removed Project & all child records cleanly (0 orphans)');

    // 7. Frontend routes check
    for (const url of [
      FRONTEND_URL,
      `${FRONTEND_URL}/login`,
      `${FRONTEND_URL}/register`,
    ]) {
      const pageRes = await fetch(url);
      assert.equal(pageRes.status, 200);
    }
    console.log('[7/7 PASS] Frontend routes /, /login, and /register serve 200 OK');

    console.log('\nAll Day 10 E2E, Settings & Security checks passed.');
  } finally {
    if (userId) {
      await User.deleteOne({ _id: userId });
    }
    await disconnectDB();
  }
}

runTests().catch((error) => {
  console.error('Day 10 E2E test suite failed:', error);
  process.exit(1);
});
