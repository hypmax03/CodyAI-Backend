/**
 * Day 1 Foundation Verification Suite
 * Exercises live backend HTTP routes, CORS enforcement, 404/error JSON responses,
 * Gemini service validation/missing-key guards, and frontend HTTP serving.
 */
const assert = require('node:assert/strict');
const geminiService = require('../src/services/ai/gemini.service');

const BACKEND_URL = 'http://localhost:5000';
const FRONTEND_URL = 'http://localhost:3000';

async function runTests() {
  console.log('Running NeuralForge AI Day 1 Foundation checks...\n');

  // 1. Live Health + CORS test
  const healthRes = await fetch(`${BACKEND_URL}/api/health`, {
    headers: { Origin: FRONTEND_URL },
  });
  assert.equal(healthRes.status, 200, 'Expected GET /api/health to return 200');
  assert.equal(
    healthRes.headers.get('access-control-allow-origin'),
    FRONTEND_URL,
    'Expected CORS header for allowed frontend origin'
  );
  const healthJson = await healthRes.json();
  assert.equal(healthJson.success, true);
  assert.equal(healthJson.database.status, 'connected');
  assert.equal(healthJson.agents.registeredCount, 8);
  console.log('[PASS] GET /api/health -> 200 OK, MongoDB connected, CORS allowed, 8 agents registered');

  // 2. Unknown route 404 JSON format test
  const notFoundRes = await fetch(`${BACKEND_URL}/api/does-not-exist`);
  assert.equal(notFoundRes.status, 404, 'Expected unknown route to return 404');
  const notFoundJson = await notFoundRes.json();
  assert.equal(notFoundJson.success, false);
  assert.equal(notFoundJson.error.code, 'ROUTE_NOT_FOUND');
  console.log('[PASS] GET /api/does-not-exist -> 404 ROUTE_NOT_FOUND JSON payload');

  // 3. Disallowed CORS origin test
  const badCorsRes = await fetch(`${BACKEND_URL}/api/health`, {
    headers: { Origin: 'http://unauthorized-origin.example' },
  });
  assert.equal(badCorsRes.status, 403, 'Expected unauthorized Origin to return 403');
  const badCorsJson = await badCorsRes.json();
  assert.equal(badCorsJson.error.code, 'CORS_ORIGIN_FORBIDDEN');
  console.log('[PASS] Disallowed Origin -> 403 CORS_ORIGIN_FORBIDDEN');

  // 4. Gemini service validation & missing-key guard
  await assert.rejects(
    () => geminiService.generateText({ prompt: '   ' }),
    (err) => err.statusCode === 400 && err.code === 'INVALID_AI_INPUT',
    'Expected empty prompt to fail Zod validation with 400 INVALID_AI_INPUT'
  );
  console.log('[PASS] Gemini service rejects empty prompts -> 400 INVALID_AI_INPUT');

  const geminiStatus = geminiService.getGeminiStatus();
  if (!geminiStatus.configured) {
    await assert.rejects(
      () => geminiService.generateText({ prompt: 'Ping' }),
      (err) => err.statusCode === 503 && err.code === 'GEMINI_NOT_CONFIGURED',
      'Expected missing GEMINI_API_KEY to return 503 GEMINI_NOT_CONFIGURED'
    );
    console.log('[PASS] Gemini service without API key -> 503 GEMINI_NOT_CONFIGURED (no crash)');
  } else {
    console.log('[INFO] GEMINI_API_KEY is configured; run scripts/verify-gemini.js for live AI test.');
  }

  // 5. Frontend server HTTP response check
  const frontendRes = await fetch(FRONTEND_URL);
  assert.equal(frontendRes.status, 200, 'Expected frontend / to return 200');
  const html = await frontendRes.text();
  assert.ok(html.includes('NeuralForge AI'), 'Expected rendered HTML to include NeuralForge AI');
  console.log('[PASS] GET http://localhost:3000 -> 200 OK (NeuralForge AI HTML rendered)');

  console.log('\nAll Day 1 automated checks passed.');
}

runTests().catch((error) => {
  console.error('\n[FAIL] Day 1 check failed:', error);
  process.exit(1);
});
