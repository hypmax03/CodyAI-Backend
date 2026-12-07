/**
 * Day 4 Gemini & Requirement Analyzer Integration Tests
 * Verifies auth, project ownership, input validation, missing-key handling,
 * Zod 18-section schema validation, AgentRun history, Project specification approval,
 * and live Gemini analysis (when GEMINI_API_KEY is configured).
 */
const assert = require('node:assert/strict');
const { connectDB, disconnectDB } = require('../src/config/db');
const { AgentRun, Project, User } = require('../src/models');
const geminiService = require('../src/services/ai/gemini.service');
const {
  requirementAnalysisOutputSchema,
} = require('../src/validators/requirement.validator');

const BACKEND_API = 'http://localhost:5000/api';

const registerAndCreateProject = async (name, email, projectTitle) => {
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
      name: projectTitle,
      description: 'An internal developer release checklist and sprint analytics platform.',
    }),
  });
  assert.equal(projRes.status, 201);
  const project = (await projRes.json()).data.project;

  return { user, cookie, project };
};

const VALID_SAMPLE_SPEC = {
  projectOverview: 'Internal release checklist and sprint analytics workspace.',
  problemStatement: 'Engineering teams lack unified release sign-off visibility.',
  mainObjectives: ['Standardize release checklists', 'Track sprint completion rates'],
  targetUsers: [
    { role: 'Engineering Lead', description: 'Approves releases and tracks velocity.' },
  ],
  coreFeatures: [
    {
      name: 'Release Checklist Builder',
      description: 'Create reusable pre-deployment verification lists.',
      priority: 'must_have',
    },
  ],
  functionalRequirements: ['Users can create and approve release checklists.'],
  nonFunctionalRequirements: ['API responses complete under 300ms for list views.'],
  recommendedTechStack: {
    frontend: 'Next.js + TypeScript + Tailwind CSS',
    backend: 'Node.js + Express.js',
    database: 'MongoDB + Mongoose',
    rationale: 'Matches existing NeuralForge MERN stack conventions.',
  },
  frontendRequirements: ['Accessible dark dashboard with filterable checklist tables.'],
  backendRequirements: ['REST endpoints for checklists, sprints, and audit history.'],
  databaseRequirements: ['Indexed MongoDB collections for releases and checklist items.'],
  authenticationRequirements: ['JWT HttpOnly cookie auth with role checks.'],
  securityConsiderations: ['Enforce workspace ownership and Zod validation on all routes.'],
  externalApiIntegrations: [],
  potentialChallenges: ['Handling concurrent checklist updates across team members.'],
  assumptionsAndMissingInfo: ['Clarify whether Slack notifications are needed in MVP.'],
  suggestedDevelopmentPhases: [
    { phase: 'Phase 1', summary: 'Auth, projects, and checklist CRUD.' },
  ],
  initialMvpScope: ['Authentication, checklist builder, and approval status tracking.'],
};

async function runTests() {
  const stamp = Date.now();
  const userIds = [];
  const projectIds = [];

  await connectDB();

  try {
    console.log('Running Day 4 Requirement Analyzer & Gemini checks...\n');

    // 1. Unauthenticated access rejection
    const unauthStatus = await fetch(`${BACKEND_API}/agents/status`);
    assert.equal(unauthStatus.status, 401);
    const unauthAnalyze = await fetch(`${BACKEND_API}/agents/requirement/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectIdea: 'Build a SaaS booking platform for clinics.' }),
    });
    assert.equal(unauthAnalyze.status, 401);
    console.log('[PASS] Unauthenticated /api/agents/* requests rejected -> 401');

    // Create Dev A and Dev B
    const devA = await registerAndCreateProject(
      'Req Dev A',
      `req_a_${stamp}@neuralforge.test`,
      'Release Tracker'
    );
    const devB = await registerAndCreateProject(
      'Req Dev B',
      `req_b_${stamp}@neuralforge.test`,
      'Other App'
    );
    userIds.push(devA.user._id, devB.user._id);
    projectIds.push(devA.project._id, devB.project._id);

    // 2. Authenticated status endpoint
    const statusRes = await fetch(`${BACKEND_API}/agents/status`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    const reqStage = statusJson.data.pipeline.stages.find((s) => s.id === 'requirement');
    assert.equal(reqStage.status, 'ready');
    console.log('[PASS] GET /api/agents/status reports Requirement Agent ready');

    // 3. Input validation (too short and oversized prompt)
    const shortRes = await fetch(`${BACKEND_API}/agents/requirement/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({ projectIdea: 'Too short' }),
    });
    assert.equal(shortRes.status, 400);
    const longRes = await fetch(`${BACKEND_API}/agents/requirement/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({ projectIdea: 'a'.repeat(4500) }),
    });
    assert.equal(longRes.status, 400);
    console.log('[PASS] Input validation rejects short and oversized prompts -> 400');

    // 4. Ownership enforcement (Dev B cannot analyze, read history, or approve Dev A's project)
    const forbiddenAnalyze = await fetch(`${BACKEND_API}/agents/requirement/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devB.cookie },
      body: JSON.stringify({
        projectId: devA.project._id,
        projectIdea: 'Attempt to attach analysis to another user project.',
      }),
    });
    assert.equal(forbiddenAnalyze.status, 403);

    const forbiddenHistory = await fetch(
      `${BACKEND_API}/agents/requirement/project/${devA.project._id}`,
      { headers: { Cookie: devB.cookie } }
    );
    assert.equal(forbiddenHistory.status, 403);

    const forbiddenApprove = await fetch(
      `${BACKEND_API}/agents/requirement/project/${devA.project._id}/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devB.cookie },
        body: JSON.stringify({ analysis: VALID_SAMPLE_SPEC }),
      }
    );
    assert.equal(forbiddenApprove.status, 403);
    console.log('[PASS] Project ownership blocks cross-user AI access -> 403 FORBIDDEN');

    // 5. Zod output schema rejects malformed AI JSON
    const malformedCheck = requirementAnalysisOutputSchema.safeParse({
      projectOverview: 'Only one field',
    });
    assert.equal(malformedCheck.success, false);
    const validCheck = requirementAnalysisOutputSchema.safeParse(VALID_SAMPLE_SPEC);
    assert.equal(validCheck.success, true);
    console.log('[PASS] Zod requirementAnalysisOutputSchema rejects incomplete structures & accepts 18 sections');

    // 6. Missing API key OR Live Gemini test
    const geminiConfigured = geminiService.getGeminiStatus().configured;
    const analyzeRes = await fetch(`${BACKEND_API}/agents/requirement/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({
        projectId: devA.project._id,
        projectIdea:
          'Build an internal release checklist and sprint analytics platform for software teams.',
        applicationType: 'SaaS Web App',
        targetPlatform: 'Web',
      }),
    });

    if (!geminiConfigured) {
      assert.equal(analyzeRes.status, 503);
      const errJson = await analyzeRes.json();
      assert.equal(errJson.error.code, 'GEMINI_NOT_CONFIGURED');
      console.log('[PASS] Missing GEMINI_API_KEY handled cleanly -> 503 GEMINI_NOT_CONFIGURED');
      console.log('[BLOCKED] Live Gemini API test skipped: GEMINI_API_KEY is empty in backend/.env');
    } else {
      assert.equal(analyzeRes.status, 200);
      const liveJson = await analyzeRes.json();
      assert.equal(
        requirementAnalysisOutputSchema.safeParse(liveJson.data.analysis).success,
        true
      );
      console.log('[PASS] Live Gemini Requirement Analyzer call succeeded & passed 18-section Zod schema');
    }

    // 7. Reject malformed approval payload -> 400
    const badApproveRes = await fetch(
      `${BACKEND_API}/agents/requirement/project/${devA.project._id}/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ analysis: { projectOverview: 'Incomplete' } }),
      }
    );
    assert.equal(badApproveRes.status, 400);

    // 8. Save approved specifications to MongoDB and verify history + persistence
    const approveRes = await fetch(
      `${BACKEND_API}/agents/requirement/project/${devA.project._id}/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ analysis: VALID_SAMPLE_SPEC }),
      }
    );
    assert.equal(approveRes.status, 200);
    const approvedProject = (await approveRes.json()).data.project;
    assert.equal(approvedProject.currentStage, 'requirements_approved');
    assert.ok(approvedProject.specificationsApprovedAt);

    const historyRes = await fetch(
      `${BACKEND_API}/agents/requirement/project/${devA.project._id}`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(historyRes.status, 200);
    const historyJson = await historyRes.json();
    assert.equal(
      historyJson.data.project.specifications.projectOverview,
      VALID_SAMPLE_SPEC.projectOverview
    );
    assert.ok(historyJson.data.runs.length >= 1, 'Expected AgentRun audit record in history');
    console.log('[PASS] Approved specifications & AgentRun history saved and loaded from MongoDB');

    console.log('\nAll Day 4 automated checks completed.');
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
  console.error('\n[FAIL] Day 4 test failed:', error);
  process.exit(1);
});
