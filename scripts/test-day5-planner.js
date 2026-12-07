/**
 * Day 5 AI Orchestrator & Planner Agent Integration Tests
 * Verifies authentication, ownership isolation, specification prerequisite check,
 * duplicate-run prevention, cancellation, Zod output schema, AgentRun lifecycle & history,
 * Project.developmentPlan retrieval, and live Gemini planning (when GEMINI_API_KEY is set).
 */
const assert = require('node:assert/strict');
const { connectDB, disconnectDB } = require('../src/config/db');
const { AgentRun, Project, User } = require('../src/models');
const geminiService = require('../src/services/ai/gemini.service');
const { plannerOutputSchema } = require('../src/validators/planner.validator');

const BACKEND_API = 'http://localhost:5000/api';
const FRONTEND_URL = 'http://localhost:3000';

const SAMPLE_APPROVED_SPECS = {
  projectOverview: 'TaskFlow is a team sprint and release checklist workspace.',
  problemStatement: 'Small engineering teams struggle to coordinate release tasks.',
  mainObjectives: ['Organize sprint tasks', 'Track deployment readiness'],
  targetUsers: [{ role: 'Developer', description: 'Manages sprint tasks and checklists.' }],
  coreFeatures: [
    {
      name: 'Sprint Board',
      description: 'Create and track tasks across phases.',
      priority: 'must_have',
    },
  ],
  functionalRequirements: ['Users can create projects and track phase tasks.'],
  nonFunctionalRequirements: ['API responds within 300ms for list queries.'],
  recommendedTechStack: {
    frontend: 'Next.js + TypeScript + Tailwind CSS',
    backend: 'Node.js + Express.js',
    database: 'MongoDB + Mongoose',
    rationale: 'Matches NeuralForge MERN conventions.',
  },
  frontendRequirements: ['Dark workspace dashboard with expandable task details.'],
  backendRequirements: ['Authenticated REST endpoints with Zod validation.'],
  databaseRequirements: ['Indexed MongoDB collections for projects and runs.'],
  authenticationRequirements: ['JWT HttpOnly cookie sessions with role control.'],
  securityConsiderations: ['Enforce project ownership and input validation.'],
  externalApiIntegrations: [],
  potentialChallenges: ['Handling duplicate plan runs cleanly.'],
  assumptionsAndMissingInfo: ['Team size under 50 users for MVP.'],
  suggestedDevelopmentPhases: [
    { phase: 'Phase 1', summary: 'Auth, projects, and core planner endpoints.' },
  ],
  initialMvpScope: ['Auth, projects, and sprint task board.'],
};

const VALID_SAMPLE_PLAN = {
  projectOverview: 'Phased engineering plan for TaskFlow.',
  overallSummary: 'Deliver auth and project CRUD first, followed by sprint board UI.',
  developmentPhases: [
    {
      phaseId: 'PHASE-1',
      phaseName: 'Foundation & Auth',
      goal: 'Establish secure authentication and project storage.',
      tasks: [
        {
          taskId: 'TASK-1.1',
          title: 'Configure User & Project schemas',
          description: 'Define Mongoose schemas with indexes and owner references.',
          priority: 'critical',
          complexity: 'medium',
          dependencies: [],
          acceptanceCriteria: ['Schemas validate required fields and index owner.'],
          estimatedEffort: '3 hours',
        },
      ],
    },
  ],
  recommendedImplementationOrder: ['TASK-1.1'],
  technicalRisks: ['Unindexed queries could slow down large project lists.'],
  assumptionsAndMissingInfo: ['Single-tenant deployment for MVP.'],
};

const setupUserWithProject = async (name, email, title) => {
  const regRes = await fetch(`${BACKEND_API}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password: 'StrongPassword1!' }),
  });
  assert.equal(regRes.status, 201);
  const cookie = regRes.headers.get('set-cookie').split(';')[0];
  const user = (await regRes.json()).data.user;

  const projRes = await fetch(`${BACKEND_API}/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      name: title,
      description: 'A sprint tracking and release management workspace for small dev teams.',
    }),
  });
  assert.equal(projRes.status, 201);
  const project = (await projRes.json()).data.project;

  return { user, cookie, project };
};

async function runTests() {
  const stamp = Date.now();
  const userIds = [];
  const projectIds = [];

  await connectDB();

  try {
    console.log('Running Day 5 AI Orchestrator & Planner Agent tests...\n');

    const devA = await setupUserWithProject('Planner Dev A', `plan_a_${stamp}@neuralforge.test`, 'TaskFlow');
    const devB = await setupUserWithProject('Planner Dev B', `plan_b_${stamp}@neuralforge.test`, 'OtherApp');
    userIds.push(devA.user._id, devB.user._id);
    projectIds.push(devA.project._id, devB.project._id);

    // 1. Unauthenticated rejection
    const unauthPlanRes = await fetch(`${BACKEND_API}/agents/orchestrator/project/${devA.project._id}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthPlanRes.status, 401);
    console.log('[1/12 PASS] Unauthenticated planning request rejected -> 401');

    // 2. Requires approved specifications before planning
    const noSpecsRes = await fetch(`${BACKEND_API}/agents/orchestrator/project/${devA.project._id}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({}),
    });
    assert.equal(noSpecsRes.status, 400);
    assert.equal((await noSpecsRes.json()).error.code, 'SPECIFICATIONS_REQUIRED');
    console.log('[2/12 PASS] Planning blocked before requirements are approved -> 400 SPECIFICATIONS_REQUIRED');

    // Approve requirements for Dev A's project
    const approveRes = await fetch(`${BACKEND_API}/agents/requirement/project/${devA.project._id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({ analysis: SAMPLE_APPROVED_SPECS }),
    });
    assert.equal(approveRes.status, 200);

    // 3. Cross-user ownership enforcement (Dev B blocked on plan, runs, and project plan)
    const devBPlan = await fetch(`${BACKEND_API}/agents/orchestrator/project/${devA.project._id}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devB.cookie },
      body: JSON.stringify({}),
    });
    assert.equal(devBPlan.status, 403);

    const devBRuns = await fetch(`${BACKEND_API}/agents/runs/project/${devA.project._id}`, {
      headers: { Cookie: devB.cookie },
    });
    assert.equal(devBRuns.status, 403);

    const devBGetPlan = await fetch(`${BACKEND_API}/agents/plan/project/${devA.project._id}`, {
      headers: { Cookie: devB.cookie },
    });
    assert.equal(devBGetPlan.status, 403);
    console.log('[3/12 PASS] Project ownership blocks Developer B across plan/run endpoints -> 403');

    // 4. Zod plannerOutputSchema validation (rejects invalid, accepts valid)
    assert.equal(plannerOutputSchema.safeParse({ projectOverview: 'Missing fields' }).success, false);
    assert.equal(plannerOutputSchema.safeParse(VALID_SAMPLE_PLAN).success, true);
    console.log('[4/12 PASS] Zod plannerOutputSchema rejects malformed output & validates full plan');

    // 5. Duplicate active run prevention (simulate an active running AgentRun in MongoDB)
    const activeRunDoc = await AgentRun.create({
      project: devA.project._id,
      triggeredBy: devA.user._id,
      agentName: 'planner',
      status: 'running',
      startedAt: new Date(),
    });
    const dupRes = await fetch(`${BACKEND_API}/agents/orchestrator/project/${devA.project._id}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({}),
    });
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).error.code, 'RUN_ALREADY_IN_PROGRESS');
    console.log('[5/12 PASS] Duplicate concurrent planning run blocked -> 409 RUN_ALREADY_IN_PROGRESS');

    // 6. Cross-user cancel blocked (Dev B -> 403), then Owner cancels active run (200 -> cancelled)
    const devBCancel = await fetch(`${BACKEND_API}/agents/runs/${activeRunDoc._id}/cancel`, {
      method: 'POST',
      headers: { Cookie: devB.cookie },
    });
    assert.equal(devBCancel.status, 403);

    const cancelRes = await fetch(`${BACKEND_API}/agents/runs/${activeRunDoc._id}/cancel`, {
      method: 'POST',
      headers: { Cookie: devA.cookie },
    });
    assert.equal(cancelRes.status, 200);
    const cancelledRun = (await cancelRes.json()).data.run;
    assert.equal(cancelledRun.status, 'cancelled');

    // Re-cancelling an already cancelled run fails cleanly with 400
    const recancelRes = await fetch(`${BACKEND_API}/agents/runs/${activeRunDoc._id}/cancel`, {
      method: 'POST',
      headers: { Cookie: devA.cookie },
    });
    assert.equal(recancelRes.status, 400);
    assert.equal((await recancelRes.json()).error.code, 'RUN_NOT_CANCELLABLE');
    console.log('[6/12 PASS] Cancellation transitions active run -> cancelled & rejects invalid re-cancel');

    // 7. Start planning run (live Gemini if configured, or clean 503 GEMINI_NOT_CONFIGURED if empty)
    const geminiConfigured = geminiService.getGeminiStatus().configured;
    const startPlanRes = await fetch(`${BACKEND_API}/agents/orchestrator/project/${devA.project._id}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({ planningNotes: 'Prioritize MVP auth and sprint task board.' }),
    });

    if (!geminiConfigured) {
      assert.equal(startPlanRes.status, 503);
      assert.equal((await startPlanRes.json()).error.code, 'GEMINI_NOT_CONFIGURED');
      console.log('[7/12 PASS] Missing GEMINI_API_KEY handled cleanly -> 503 GEMINI_NOT_CONFIGURED (failed run logged)');
      console.log('[BLOCKED] Live Gemini Planner generation skipped: GEMINI_API_KEY is empty in backend/.env');
    } else {
      assert.equal(startPlanRes.status, 200);
      const startJson = await startPlanRes.json();
      assert.equal(plannerOutputSchema.safeParse(startJson.data.plan).success, true);
      assert.equal(startJson.data.run.status, 'completed');
      console.log('[7/12 PASS] Live Gemini Planner Agent generated valid development plan -> 200 OK');
    }

    // 8. Verify run history & single-run lookup endpoints
    const runsRes = await fetch(`${BACKEND_API}/agents/runs/project/${devA.project._id}?agentName=planner`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(runsRes.status, 200);
    const runsJson = await runsRes.json();
    assert.ok(runsJson.data.count >= 2, 'Expected cancelled + latest planner run in history');

    const singleRunRes = await fetch(`${BACKEND_API}/agents/runs/${runsJson.data.runs[0]._id}`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(singleRunRes.status, 200);
    console.log('[8/12 PASS] Run history and single-run lookup verified');

    // 9. Verify GET /api/agents/plan/project/:id and blueprint status
    const getPlanRes = await fetch(`${BACKEND_API}/agents/plan/project/${devA.project._id}`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(getPlanRes.status, 200);

    const statusRes = await fetch(`${BACKEND_API}/agents/status`, {
      headers: { Cookie: devA.cookie },
    });
    const statusJson = await statusRes.json();
    const plannerStage = statusJson.data.pipeline.stages.find((s) => s.id === 'planner');
    assert.equal(plannerStage.status, 'ready');
    console.log('[9/12 PASS] GET /api/agents/plan/project/:id & Planner status="ready" verified');

    // 10. Frontend routes still serve cleanly
    const homeRes = await fetch(FRONTEND_URL);
    assert.equal(homeRes.status, 200);
    console.log('[10/12 PASS] Frontend dashboard serves 200 OK');

    console.log('\nAll Day 5 automated checks completed.');
  } finally {
    if (projectIds.length > 0) {
      await AgentRun.deleteMany({ project: { $in: projectIds } });
      await Project.deleteMany({ _id: { $in: projectIds } });
    }
    if (userIds.length > 0) {
      await User.deleteMany({ _id: { $in: userIds } });
    }
    await disconnectDB();
  }
}

runTests().catch((error) => {
  console.error('\n[FAIL] Day 5 test failed:', error);
  process.exit(1);
});
