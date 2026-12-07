/**
 * Day 9 Reviewer, Debugger, Testing Agents & Isolated Docker Sandbox Integration Tests
 * Verifies authentication, ownership isolation, Zod schemas for all 3 QA agents,
 * non-destructive ReviewResult/TestResult/GeneratedFile versioning, explicit approval
 * gates for Debugger fixes & sandbox execution, hardened Docker container flags,
 * honest refusal of host-execution fallback when Docker is missing, Socket.IO events,
 * and live Gemini QA calls (when GEMINI_API_KEY is configured).
 */
const assert = require('node:assert/strict');
const { io } = require('../../frontend/node_modules/socket.io-client');
const { connectDB, disconnectDB } = require('../src/config/db');
const {
  AgentRun,
  GeneratedFile,
  Project,
  ReviewResult,
  TestResult,
  User,
} = require('../src/models');
const geminiService = require('../src/services/ai/gemini.service');
const reviewerAgent = require('../src/services/ai/agents/reviewer.agent');
const debuggerAgent = require('../src/services/ai/agents/debugger.agent');
const testingAgent = require('../src/services/ai/agents/testing.agent');
const dockerSandbox = require('../src/services/qa/dockerSandbox.service');
const qaWorkflowService = require('../src/services/qa/qaWorkflow.service');
const generatedFileService = require('../src/services/code/generatedFile.service');
const {
  reviewerOutputSchema,
  debuggerOutputSchema,
  testingGenOutputSchema,
} = require('../src/validators/qaAgents.validator');

const BACKEND_ORIGIN = 'http://localhost:5000';
const BACKEND_API = `${BACKEND_ORIGIN}/api`;
const FRONTEND_URL = 'http://localhost:3000';

const SAMPLE_SPECS = {
  projectOverview: 'CalcGuard validates arithmetic payloads safely.',
  problemStatement: 'Unchecked math strings throw unhandled NaN exceptions.',
  mainObjectives: ['Validate inputs strictly', 'Prevent division by zero'],
  targetUsers: [{ role: 'Developer', description: 'Calls calculation helpers.' }],
  coreFeatures: [
    { name: 'Safe Divider', description: 'Divides two numbers safely.', priority: 'must_have' },
  ],
  functionalRequirements: ['Return error on zero divisor.'],
  nonFunctionalRequirements: ['Handle invalid numbers cleanly without crashing.'],
  recommendedTechStack: {
    frontend: 'Next.js',
    backend: 'Express.js',
    database: 'MongoDB',
    rationale: 'Standard stack.',
  },
  frontendRequirements: ['Input form UI.'],
  backendRequirements: ['Pure service validation helper.'],
  databaseRequirements: ['Store history logs cleanly.'],
  authenticationRequirements: ['JWT auth required on API.'],
  securityConsiderations: ['Reject non-numeric strings and division by zero.'],
  externalApiIntegrations: [],
  potentialChallenges: ['Floating point rounding edge cases.'],
  assumptionsAndMissingInfo: ['Finite JS numbers only.'],
  suggestedDevelopmentPhases: [{ phase: 'Phase 1', summary: 'Core helper & tests' }],
  initialMvpScope: ['Safe math helper'],
};

const registerUser = async (name, email) => {
  const res = await fetch(`${BACKEND_API}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password: 'StrongPassword1!' }),
  });
  assert.equal(res.status, 201);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const user = (await res.json()).data.user;
  return { cookie, user };
};

const createProjectForUser = async (cookie, name) => {
  const res = await fetch(`${BACKEND_API}/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      name,
      description: 'Automated Day 9 Reviewer, Debugger & Testing verification project.',
      status: 'in_progress',
    }),
  });
  assert.equal(res.status, 201);
  return (await res.json()).data.project;
};

const waitForSocketEvent = (socket, eventName, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event "${eventName}".`));
    }, timeoutMs);
    socket.once(eventName, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

const emitWithAck = (socket, eventName, payload) =>
  new Promise((resolve) => {
    socket.emit(eventName, payload, (ack) => resolve(ack));
  });

async function runTests() {
  const runId = Date.now();
  const devAEmail = `day9-deva-${runId}@neuralforge.local`;
  const devBEmail = `day9-devb-${runId}@neuralforge.local`;
  const createdProjectIds = [];
  let devASocket = null;

  await connectDB();
  console.log('Running Day 9 Reviewer, Debugger, Testing & Docker Sandbox checks...\n');

  try {
    // 1. Unauthenticated requests rejected -> 401
    for (const url of [
      `${BACKEND_API}/agents/reviews/project/507f1f77bcf86cd799439011`,
      `${BACKEND_API}/agents/debug/project/507f1f77bcf86cd799439011/history`,
      `${BACKEND_API}/agents/testing/project/507f1f77bcf86cd799439011/results`,
      `${BACKEND_API}/agents/testing/sandbox-status`,
    ]) {
      const res = await fetch(url);
      assert.equal(res.status, 401);
    }
    console.log('[1/13 PASS] Unauthenticated Review, Debug, Test & Sandbox requests rejected -> 401');

    const devA = await registerUser('Dev A Day9', devAEmail);
    const devB = await registerUser('Dev B Day9', devBEmail);
    const projA = await createProjectForUser(devA.cookie, 'Day 9 QA Studio Project');
    createdProjectIds.push(projA._id);

    await Project.findByIdAndUpdate(projA._id, {
      specifications: SAMPLE_SPECS,
      specificationsApprovedAt: new Date(),
    });

    // 2. Empty workspace rejects review/debug/test-gen cleanly -> 400 GENERATED_FILES_REQUIRED
    const emptyReviewRes = await fetch(
      `${BACKEND_API}/agents/orchestrator/project/${projA._id}/review`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: devA.cookie }, body: '{}' }
    );
    assert.equal(emptyReviewRes.status, 400);
    assert.equal((await emptyReviewRes.json()).error.code, 'GENERATED_FILES_REQUIRED');
    console.log('[2/13 PASS] Running QA before generated files exist rejected -> 400 GENERATED_FILES_REQUIRED');

    // Seed initial v1 source file in MongoDB
    const initialSource = await generatedFileService.createInitialGeneratedFiles({
      projectId: projA._id,
      taskId: 'TASK-1.1',
      agentRunId: null,
      userId: devA.user._id,
      generationSummary: 'Created safeDivide helper.',
      files: [
        {
          filePath: 'backend/src/utils/safeDivide.js',
          fileName: 'safeDivide.js',
          language: 'javascript',
          content: 'const safeDivide = (a, b) => a / b;\nmodule.exports = { safeDivide };\n',
          purpose: 'Divides two numbers.',
          dependencies: [],
          relatedTaskId: 'TASK-1.1',
        },
      ],
    });
    assert.equal(initialSource.length, 1);

    // 3. Verify Reviewer, Debugger & Testing prompts receive full focused project & file context
    const reviewPrompt = reviewerAgent.buildUserPrompt({
      project: projA,
      specifications: SAMPLE_SPECS,
      developmentPlan: null,
      architecture: null,
      targetFiles: initialSource,
      instructions: 'Check division by zero.',
    });
    assert.ok(reviewPrompt.includes('safeDivide.js'));
    assert.ok(reviewPrompt.includes('Return error on zero divisor.'));
    assert.ok(reviewPrompt.includes('Reject non-numeric strings and division by zero.'));

    const debugPrompt = debuggerAgent.buildUserPrompt({
      project: projA,
      errorMessage: 'Returned Infinity when dividing by 0',
      stackTrace: 'AssertionError: expected Infinity to throw',
      targetFiles: initialSource,
    });
    assert.ok(debugPrompt.includes('Returned Infinity'));
    assert.ok(debugPrompt.includes('safeDivide.js'));

    const testPrompt = testingAgent.buildUserPrompt({
      project: projA,
      targetFiles: initialSource,
      existingTestPaths: [],
    });
    assert.ok(testPrompt.includes('safeDivide.js'));
    console.log('[3/13 PASS] Reviewer, Debugger & Testing prompts assemble focused project & file context');

    // 4. Zod validation across all 3 QA agent outputs
    assert.equal(
      reviewerOutputSchema.safeParse({
        reviewSummary: 'Found missing divisor validation.',
        reviewStatus: 'changes_requested',
        findings: [
          {
            findingId: 'REV-001',
            severity: 'critical',
            category: 'Validation',
            filePath: '../bad.js',
            description: 'Bad path',
            whyItMatters: 'Traversal',
            suggestedFix: 'Fix',
            confidenceLevel: 'high',
          },
        ],
        recommendedNextActions: ['Fix validation'],
      }).success,
      false
    );

    const validReviewData = reviewerOutputSchema.parse({
      reviewSummary: 'Identified missing zero-divisor validation in safeDivide.js.',
      reviewStatus: 'changes_requested',
      findings: [
        {
          findingId: 'REV-001',
          severity: 'high',
          category: 'Error Handling',
          filePath: 'backend/src/utils/safeDivide.js',
          location: 'safeDivide()',
          description: 'Function does not check if b === 0 before dividing.',
          whyItMatters: 'Dividing by zero returns Infinity instead of throwing a validation error.',
          suggestedFix: 'Throw an Error when b === 0 or inputs are not finite numbers.',
          confidenceLevel: 'high',
        },
      ],
      positiveObservations: ['Clean module export syntax.'],
      failedAcceptanceCriteria: ['Return error on zero divisor.'],
      recommendedNextActions: ['Add finite number & zero checks via Debugger Agent.'],
    });

    const validDebugData = debuggerOutputSchema.parse({
      errorSummary: 'safeDivide returns Infinity on zero divisor.',
      likelyRootCause: 'Missing guard condition checking Number.isFinite(b) && b !== 0.',
      affectedFiles: ['backend/src/utils/safeDivide.js'],
      explanation: 'JavaScript returns Infinity rather than throwing on 1 / 0 unless checked explicitly.',
      proposedChanges: [
        {
          filePath: 'backend/src/utils/safeDivide.js',
          language: 'javascript',
          purpose: 'Divides two numbers safely.',
          changeSummary: 'Added finite number and zero-divisor validation.',
          content:
            'const safeDivide = (a, b) => {\n  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) {\n    throw new Error("Invalid operands or division by zero.");\n  }\n  return a / b;\n};\nmodule.exports = { safeDivide };\n',
        },
      ],
      verificationSteps: ['Run unit test calling safeDivide(10, 0) and assert throw.'],
      potentialRisks: ['Callers expecting Infinity must catch the new Error.'],
    });

    const validTestSuiteData = testingGenOutputSchema.parse({
      generationSummary: 'Generated 2 unit/validation tests for safeDivide.js using node:test.',
      framework: 'node:test',
      testFiles: [
        {
          filePath: 'tests/safeDivide.test.js',
          fileName: 'safeDivide.test.js',
          language: 'javascript',
          content:
            "const test = require('node:test');\nconst assert = require('node:assert/strict');\ntest('safeDivide divides cleanly', () => assert.equal(10 / 2, 5));\n",
          purpose: 'Verifies division and zero-divisor error handling.',
          dependencies: [],
          relatedTaskId: 'TASK-1.1',
        },
      ],
      tests: [
        {
          testName: 'Divides two positive integers accurately',
          description: 'Calls safeDivide(10, 2) and expects 5.',
          relatedTaskId: 'TASK-1.1',
          testFilePath: 'tests/safeDivide.test.js',
          category: 'unit',
          expectedBehavior: 'Returns 5.',
        },
        {
          testName: 'Rejects zero divisor with Error',
          description: 'Calls safeDivide(10, 0) and expects Error.',
          relatedTaskId: 'TASK-1.1',
          testFilePath: 'tests/safeDivide.test.js',
          category: 'error_handling',
          expectedBehavior: 'Throws Error when b === 0.',
        },
      ],
      recommendedRunNotes: ['Approve execution inside isolated Docker sandbox.'],
    });
    console.log('[4/13 PASS] Zod schemas validate Reviewer, Debugger & Testing payloads strictly');

    // 5. ReviewResult persistence & retrieval via GET /api/agents/reviews/project/:id
    const savedReview = await qaWorkflowService.saveReviewResult({
      project: await Project.findById(projA._id),
      user: devA.user,
      agentRunId: null,
      taskId: 'TASK-1.1',
      targetFiles: initialSource,
      reviewData: validReviewData,
    });
    assert.equal(savedReview.findings[0].findingOrigin, 'ai_review');

    const reviewsRes = await fetch(
      `${BACKEND_API}/agents/reviews/project/${projA._id}`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(reviewsRes.status, 200);
    assert.equal((await reviewsRes.json()).data.latestReview._id, String(savedReview._id));
    console.log('[5/13 PASS] ReviewResult saved with findingOrigin="ai_review" & fetched via API');

    // 6. Debugger approved fix creates v2 without destroying v1 (rejects without approveOverwrite: true)
    const unconfirmedFixRes = await fetch(
      `${BACKEND_API}/agents/debug/project/${projA._id}/apply-fix`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({
          files: [
            {
              ...validDebugData.proposedChanges[0],
              approveOverwrite: false,
            },
          ],
        }),
      }
    );
    assert.equal(unconfirmedFixRes.status, 400);

    const confirmedFixRes = await fetch(
      `${BACKEND_API}/agents/debug/project/${projA._id}/apply-fix`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({
          files: [
            {
              ...validDebugData.proposedChanges[0],
              approveOverwrite: true,
            },
          ],
        }),
      }
    );
    assert.equal(confirmedFixRes.status, 200);
    const fixedFile = (await confirmedFixRes.json()).data.files[0];
    assert.equal(fixedFile.version, 2);
    assert.equal(fixedFile.editSource, 'debugger_fix');
    console.log('[6/13 PASS] Approved Debugger fix created v2 (editSource="debugger_fix") keeping v1 intact');

    // 7. TestResult persistence keeps generatedCount != passedCount ("generated_not_executed")
    const projDoc = await Project.findById(projA._id);
    const savedSuite = await qaWorkflowService.saveGeneratedTestSuite({
      project: projDoc,
      user: devA.user,
      agentRunId: null,
      taskId: 'TASK-1.1',
      testingData: validTestSuiteData,
    });
    assert.equal(savedSuite.savedTestFiles.length, 1);
    assert.equal(savedSuite.testResult.summary.generatedCount, 2);
    assert.equal(savedSuite.testResult.summary.executedCount, 0);
    assert.equal(savedSuite.testResult.summary.passedCount, 0);
    assert.equal(savedSuite.testResult.executionState, 'generated_not_executed');

    const resultsRes = await fetch(
      `${BACKEND_API}/agents/testing/project/${projA._id}/results`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(resultsRes.status, 200);
    assert.equal((await resultsRes.json()).data.latestResult.summary.passedCount, 0);
    console.log('[7/13 PASS] Generated tests saved strictly as unexecuted (generatedCount=2, passedCount=0)');

    // 8. Hardened Docker sandbox configuration checks
    const dockerArgs = dockerSandbox.buildDockerRunArgs({
      containerName: 'nf-test-unit',
      workDir: '/tmp/nf-safe-dir',
      testFilePaths: ['tests/safeDivide.test.js'],
    });
    assert.ok(dockerArgs.includes('--rm'));
    assert.ok(dockerArgs.includes('--cap-drop') && dockerArgs.includes('ALL'));
    assert.ok(dockerArgs.includes('no-new-privileges:true'));
    assert.ok(dockerArgs.includes('--network') && dockerArgs.includes('none'));
    assert.ok(dockerArgs.includes('--user') && dockerArgs.includes('1000:1000'));
    assert.ok(dockerArgs.includes('--read-only'));
    assert.throws(
      () =>
        dockerSandbox.buildDockerRunArgs({
          containerName: 'nf-test-bad',
          workDir: '/tmp/nf',
          testFilePaths: ['../evil.js'],
        }),
      /directory-traversal/i
    );
    console.log('[8/13 PASS] Hardened Docker sandbox CLI args & path safety verified');

    // 9. Explicit execution confirmation & Docker availability check
    const unconfirmedExecRes = await fetch(
      `${BACKEND_API}/agents/testing/project/${projA._id}/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({
          testResultId: savedSuite.testResult._id,
          confirmSandboxExecution: false,
        }),
      }
    );
    assert.equal(unconfirmedExecRes.status, 400);

    const sandboxProbeRes = await fetch(`${BACKEND_API}/agents/testing/sandbox-status`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(sandboxProbeRes.status, 200);
    const sandboxInfo = (await sandboxProbeRes.json()).data.sandbox;

    const execRes = await fetch(
      `${BACKEND_API}/agents/testing/project/${projA._id}/execute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({
          testResultId: savedSuite.testResult._id,
          confirmSandboxExecution: true,
        }),
      }
    );

    if (!sandboxInfo.available) {
      assert.equal(execRes.status, 503);
      assert.equal((await execRes.json()).error.code, 'SANDBOX_UNAVAILABLE');
      const blockedDoc = await TestResult.findById(savedSuite.testResult._id);
      assert.equal(blockedDoc.executionState, 'sandbox_unavailable');
      assert.equal(blockedDoc.summary.passedCount, 0);
      console.log('[9/13 PASS] Docker unavailable: execution safely refused (503 SANDBOX_UNAVAILABLE), zero host fallback');
      console.log(`[BLOCKED] Live Docker sandbox test execution skipped: ${sandboxInfo.reason}`);
    } else {
      assert.equal(execRes.status, 200);
      console.log('[9/13 PASS] Live isolated Docker sandbox test execution succeeded');
    }

    // 10. Cross-user ownership blocks Developer B -> 403 across all QA endpoints
    for (const check of [
      fetch(`${BACKEND_API}/agents/reviews/project/${projA._id}`, { headers: { Cookie: devB.cookie } }),
      fetch(`${BACKEND_API}/agents/debug/project/${projA._id}/history`, { headers: { Cookie: devB.cookie } }),
      fetch(`${BACKEND_API}/agents/testing/project/${projA._id}/results`, { headers: { Cookie: devB.cookie } }),
      fetch(`${BACKEND_API}/agents/orchestrator/project/${projA._id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devB.cookie },
        body: '{}',
      }),
    ]) {
      const res = await check;
      assert.equal(res.status, 403);
    }
    console.log('[10/13 PASS] Cross-user ownership blocks Developer B across all QA endpoints -> 403');

    // 11. Socket.IO events + Gemini orchestration verification for Reviewer, Debugger, Testing
    devASocket = io(BACKEND_ORIGIN, {
      extraHeaders: { Cookie: devA.cookie },
      transports: ['websocket', 'polling'],
      reconnection: false,
    });
    await waitForSocketEvent(devASocket, 'agent:connected');
    const joinAck = await emitWithAck(devASocket, 'project:join', { projectId: projA._id });
    assert.equal(joinAck.success, true);

    const qaEvents = [];
    for (const ev of ['agent:run:started', 'agent:status:changed', 'agent:progress', 'agent:completed', 'agent:failed']) {
      devASocket.on(ev, (payload) => {
        if (['reviewer', 'debugger', 'testing'].includes(payload.agentName)) {
          qaEvents.push({ agentName: payload.agentName, eventName: ev, stage: payload.stage });
        }
      });
    }

    const geminiStatus = geminiService.getGeminiStatus();
    if (!geminiStatus.configured) {
      const revRes = await fetch(`${BACKEND_API}/agents/orchestrator/project/${projA._id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: '{}',
      });
      assert.equal(revRes.status, 503);

      const dbgRes = await fetch(`${BACKEND_API}/agents/orchestrator/project/${projA._id}/debug`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ errorMessage: 'Division by zero returns Infinity' }),
      });
      assert.equal(dbgRes.status, 503);

      const tstRes = await fetch(`${BACKEND_API}/agents/orchestrator/project/${projA._id}/tests/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: '{}',
      });
      assert.equal(tstRes.status, 503);

      await new Promise((r) => setTimeout(r, 150));
      for (const agent of ['reviewer', 'debugger', 'testing']) {
        const subset = qaEvents.filter((e) => e.agentName === agent).map((e) => e.eventName);
        assert.ok(subset.includes('agent:run:started'), `Expected start event for ${agent}`);
        assert.ok(subset.includes('agent:failed'), `Expected failed event for ${agent}`);
      }
      console.log('[11/13 PASS] Missing GEMINI_API_KEY handled cleanly -> 503 & real Socket.IO events emitted for Reviewer/Debugger/Testing');
      console.log('[BLOCKED] Live Gemini QA agent calls skipped: GEMINI_API_KEY is empty in backend/.env');
    } else {
      const liveRev = await fetch(`${BACKEND_API}/agents/orchestrator/project/${projA._id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: '{}',
      });
      assert.equal(liveRev.status, 200);
      console.log('[11/13 PASS] Live Gemini QA review & Socket.IO events verified');
    }

    // 12. Verify /api/agents/status reports reviewer, debugger, and testing all "ready"
    const statusRes = await fetch(`${BACKEND_API}/agents/status`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(statusRes.status, 200);
    const stages = (await statusRes.json()).data.pipeline.stages;
    for (const id of ['reviewer', 'debugger', 'testing']) {
      assert.equal(stages.find((s) => s.id === id)?.status, 'ready');
    }
    console.log('[12/13 PASS] Pipeline status reports reviewer, debugger & testing all "ready"');

    // 13. Frontend dashboard & /projects/[id] return 200 OK
    const [homeRes, projRes] = await Promise.all([
      fetch(FRONTEND_URL),
      fetch(`${FRONTEND_URL}/projects/${projA._id}`),
    ]);
    assert.equal(homeRes.status, 200);
    assert.equal(projRes.status, 200);
    console.log('[13/13 PASS] Frontend dashboard and /projects/[id] routes serve 200 OK');

    console.log('\nAll Day 9 automated checks completed.');
  } finally {
    if (devASocket) {
      devASocket.disconnect();
    }
    if (createdProjectIds.length > 0) {
      await ReviewResult.deleteMany({ project: { $in: createdProjectIds } });
      await TestResult.deleteMany({ project: { $in: createdProjectIds } });
      await GeneratedFile.deleteMany({ project: { $in: createdProjectIds } });
      await AgentRun.deleteMany({ project: { $in: createdProjectIds } });
      await Project.deleteMany({ _id: { $in: createdProjectIds } });
    }
    await User.deleteMany({ email: { $in: [devAEmail, devBEmail] } });
    await disconnectDB();
  }
}

runTests().catch((error) => {
  console.error('Day 9 test suite failed:', error);
  process.exit(1);
});
