/**
 * Day 8 AI Architecture Visualizer Integration Tests
 * Verifies authentication, project ownership isolation, Architect Agent context assembly,
 * Zod referential-integrity validation, immutable draft/approved ArchitectureVersion persistence,
 * overwrite confirmation for active approvals, version comparison, confirmed version restoration,
 * Socket.IO lifecycle telemetry, and live Gemini generation (when GEMINI_API_KEY is set).
 */
const assert = require('node:assert/strict');
const { io } = require('../../frontend/node_modules/socket.io-client');
const { connectDB, disconnectDB } = require('../src/config/db');
const {
  AgentRun,
  ArchitectureVersion,
  Project,
  User,
} = require('../src/models');
const geminiService = require('../src/services/ai/gemini.service');
const architectAgent = require('../src/services/ai/agents/architect.agent');
const architectureService = require('../src/services/architecture/architecture.service');
const { architectureOutputSchema } = require('../src/validators/architecture.validator');

const BACKEND_ORIGIN = 'http://localhost:5000';
const BACKEND_API = `${BACKEND_ORIGIN}/api`;
const FRONTEND_URL = 'http://localhost:3000';

const SAMPLE_SPECS = {
  projectOverview: 'MetricPulse monitors API uptime and webhook delivery.',
  problemStatement: 'Teams miss silent background webhook failures.',
  mainObjectives: ['Monitor endpoints', 'Alert on latency spikes'],
  targetUsers: [{ role: 'DevOps', description: 'Monitors production health.' }],
  coreFeatures: [
    { name: 'Probe Runner', description: 'Schedules endpoint checks.', priority: 'must_have' },
  ],
  functionalRequirements: ['Users manage monitors and view alert timelines.'],
  nonFunctionalRequirements: ['Persist check metrics reliably in MongoDB.'],
  recommendedTechStack: {
    frontend: 'Next.js + TypeScript + Tailwind CSS',
    backend: 'Node.js + Express.js',
    database: 'MongoDB + Mongoose',
    rationale: 'Consistent MERN architecture.',
  },
  frontendRequirements: ['Interactive dashboard and alert charts.'],
  backendRequirements: ['Authenticated monitor REST APIs and worker scheduler.'],
  databaseRequirements: ['Indexed monitor & incident collections.'],
  authenticationRequirements: ['JWT HttpOnly cookies with developer/admin RBAC.'],
  securityConsiderations: ['Enforce monitor ownership and encrypt webhook secrets.'],
  externalApiIntegrations: ['Slack Webhook API'],
  potentialChallenges: ['Handling webhook retry storms safely.'],
  assumptionsAndMissingInfo: ['HTTPS targets only.'],
  suggestedDevelopmentPhases: [{ phase: 'Phase 1', summary: 'Auth + Monitors' }],
  initialMvpScope: ['Monitor CRUD + Slack alerts'],
};

const SAMPLE_PLAN = {
  projectOverview: 'Engineering plan for MetricPulse.',
  overallSummary: 'Build auth, monitor CRUD, and probe worker.',
  developmentPhases: [
    {
      phaseId: 'PHASE-1',
      phaseName: 'Foundation & Monitors',
      goal: 'Deliver core monitor storage and REST routes.',
      tasks: [
        {
          taskId: 'TASK-1.1',
          title: 'Build Monitor CRUD API',
          description: 'Express routes and Mongoose schema for uptime monitors.',
          priority: 'high',
          complexity: 'medium',
          dependencies: [],
          acceptanceCriteria: ['Authenticated users manage only their own monitors.'],
          estimatedEffort: '4 hours',
        },
      ],
    },
  ],
  recommendedImplementationOrder: ['TASK-1.1'],
  technicalRisks: ['External Slack timeouts blocking probe loop.'],
  assumptionsAndMissingInfo: ['Single-region probes initially.'],
};

const makeSampleArchitecture = (title, includeSlackNode = true) => {
  const components = [
    {
      id: 'nextjs-ui',
      name: 'MetricPulse Dashboard',
      type: 'frontend',
      description: 'Interactive monitor and architecture web dashboard.',
      technology: 'Next.js 16 + React',
      responsibilities: ['Display monitor status', 'Authenticate users cleanly'],
    },
    {
      id: 'jwt-auth',
      name: 'JWT Cookie Auth Guard',
      type: 'authentication',
      description: 'Verifies HttpOnly access tokens and project ownership.',
      technology: 'JWT + bcrypt',
      responsibilities: ['Verify session cookies', 'Enforce RBAC'],
    },
    {
      id: 'express-api',
      name: 'Monitor REST API',
      type: 'backend',
      description: 'Core Express services managing monitors and check history.',
      technology: 'Node.js + Express.js',
      responsibilities: ['Validate requests with Zod', 'Serve REST endpoints'],
    },
    {
      id: 'mongodb-store',
      name: 'MongoDB Database',
      type: 'database',
      description: 'Stores users, monitors, incidents, and architecture versions.',
      technology: 'MongoDB + Mongoose',
      responsibilities: ['Indexed persistence', 'Version history storage'],
    },
  ];

  const relationships = [
    {
      id: 'rel-ui-auth',
      sourceComponentId: 'nextjs-ui',
      targetComponentId: 'jwt-auth',
      relationshipType: 'authenticates_via',
      description: 'Browser submits credentials and receives HttpOnly JWT cookie.',
      communicationMethod: 'HTTPS + Cookies',
    },
    {
      id: 'rel-auth-api',
      sourceComponentId: 'jwt-auth',
      targetComponentId: 'express-api',
      relationshipType: 'authorizes',
      description: 'Validated user context attaches to protected Express routes.',
      communicationMethod: 'Express Middleware',
    },
    {
      id: 'rel-api-db',
      sourceComponentId: 'express-api',
      targetComponentId: 'mongodb-store',
      relationshipType: 'persists_to',
      description: 'Reads and writes monitor state using indexed Mongoose queries.',
      communicationMethod: 'Mongoose ODM',
    },
  ];

  if (includeSlackNode) {
    components.push({
      id: 'slack-webhook',
      name: 'Slack Webhook Alerts',
      type: 'external-service',
      description: 'Delivers outage notifications to team Slack channels.',
      technology: 'HTTPS Webhook',
      responsibilities: ['Receive incident JSON alerts'],
    });
    relationships.push({
      id: 'rel-api-slack',
      sourceComponentId: 'express-api',
      targetComponentId: 'slack-webhook',
      relationshipType: 'notifies',
      description: 'Dispatches incident payloads when endpoint probe fails.',
      communicationMethod: 'Outbound HTTPS POST',
    });
  }

  return {
    architectureTitle: title,
    architectureDescription: 'Layered modular full-stack web architecture for MetricPulse monitoring.',
    architectureStyle: includeSlackNode ? 'Modular Event-Ready Monolith' : 'Core Three-Tier Web App',
    generationSummary: `Generated architecture "${title}" with ${components.length} components.`,
    technologyStack: {
      frontend: 'Next.js 16 + TypeScript',
      backend: 'Node.js + Express.js',
      database: 'MongoDB + Mongoose',
      infrastructure: 'Docker / Node Runtime',
    },
    designDecisions: [
      'Separate JWT verification middleware from business controllers.',
      'Persist monitor state and version snapshots in indexed MongoDB collections.',
    ],
    components,
    relationships,
    dataFlows: [
      {
        fromComponentId: 'nextjs-ui',
        toComponentId: 'express-api',
        dataTransferred: 'Authenticated monitor CRUD JSON payloads',
        communicationMethod: 'HTTPS REST',
        explanation: 'Users inspect and update uptime monitor definitions securely.',
      },
    ],
    securityConsiderations: ['Never store unhashed secrets; enforce owner checks on every query.'],
    scalabilityConsiderations: ['Stateless JWT API servers can scale behind a load balancer.'],
    potentialBottlenecks: ['Synchronous outbound webhook retries during multi-target outages.'],
    technicalRisks: ['Unbounded historical check logs without TTL/archival policy.'],
    architectureRecommendations: ['Add TTL index on raw probe check logs before production load.'],
  };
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
      description: 'Automated Day 8 Architecture Visualizer verification project.',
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
  const devAEmail = `day8-deva-${runId}@neuralforge.local`;
  const devBEmail = `day8-devb-${runId}@neuralforge.local`;
  const createdProjectIds = [];
  let devASocket = null;

  await connectDB();
  console.log('Running Day 8 AI Architecture Visualizer checks...\n');

  try {
    // 1. Unauthenticated access rejected -> 401
    const unauthGet = await fetch(
      `${BACKEND_API}/agents/architecture/project/507f1f77bcf86cd799439011`
    );
    assert.equal(unauthGet.status, 401);

    const unauthPost = await fetch(
      `${BACKEND_API}/agents/orchestrator/project/507f1f77bcf86cd799439011/architecture`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
    );
    assert.equal(unauthPost.status, 401);
    console.log('[1/13 PASS] Unauthenticated architecture endpoints rejected -> 401');

    const devA = await registerUser('Dev A Day8', devAEmail);
    const devB = await registerUser('Dev B Day8', devBEmail);
    const projA = await createProjectForUser(devA.cookie, 'Day 8 Architecture Project');
    createdProjectIds.push(projA._id);

    // 2. Prerequisite checks (missing specs & missing development plan)
    const noSpecsRes = await fetch(
      `${BACKEND_API}/agents/orchestrator/project/${projA._id}/architecture`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: devA.cookie }, body: '{}' }
    );
    assert.equal(noSpecsRes.status, 400);
    assert.equal((await noSpecsRes.json()).error.code, 'SPECIFICATIONS_REQUIRED');

    await Project.findByIdAndUpdate(projA._id, {
      specifications: SAMPLE_SPECS,
      specificationsApprovedAt: new Date(),
    });

    const noPlanRes = await fetch(
      `${BACKEND_API}/agents/orchestrator/project/${projA._id}/architecture`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: devA.cookie }, body: '{}' }
    );
    assert.equal(noPlanRes.status, 400);
    assert.equal((await noPlanRes.json()).error.code, 'DEVELOPMENT_PLAN_REQUIRED');

    await Project.findByIdAndUpdate(projA._id, {
      developmentPlan: SAMPLE_PLAN,
      planGeneratedAt: new Date(),
    });
    console.log('[2/13 PASS] Approved requirements & development plan prerequisites enforced -> 400');

    // 3. Architect Agent context prompt assembly check
    const promptText = architectAgent.buildUserPrompt({
      project: { name: projA.name, description: projA.description, targetStack: projA.targetStack },
      specifications: SAMPLE_SPECS,
      developmentPlan: SAMPLE_PLAN,
      existingFilesSummary: [{ filePath: 'backend/src/routes/monitor.routes.js', language: 'javascript', purpose: 'Monitor routes' }],
      architectureNotes: 'Emphasize webhook reliability.',
    });
    assert.ok(promptText.includes('MetricPulse'));
    assert.ok(promptText.includes('Slack Webhook API'));
    assert.ok(promptText.includes('TASK-1.1'));
    assert.ok(promptText.includes('backend/src/routes/monitor.routes.js'));
    console.log('[3/13 PASS] Architect Agent receives focused requirements, stack, plan, and file context');

    // 4. Zod referential integrity check (rejects broken edges/flows & accepts valid graph)
    const validSampleV1 = makeSampleArchitecture('MetricPulse Core v1', false);
    const brokenArch = structuredClone(validSampleV1);
    brokenArch.relationships[0].targetComponentId = 'nonexistent-service';
    assert.equal(architectureOutputSchema.safeParse(brokenArch).success, false);

    const brokenFlow = structuredClone(validSampleV1);
    brokenFlow.dataFlows[0].toComponentId = 'unknown-node';
    assert.equal(architectureOutputSchema.safeParse(brokenFlow).success, false);

    assert.equal(architectureOutputSchema.safeParse(validSampleV1).success, true);
    const validSampleV2 = makeSampleArchitecture('MetricPulse Full v2', true);
    assert.equal(architectureOutputSchema.safeParse(validSampleV2).success, true);
    console.log('[4/13 PASS] Zod architectureOutputSchema rejects broken component references & accepts valid graphs');

    // 5. Draft persistence, retrieval, and approval protection
    const projDoc = await Project.findById(projA._id);
    const v1Draft = await architectureService.createDraftArchitectureVersion({
      project: projDoc,
      user: devA.user,
      agentRunId: null,
      architectureData: validSampleV1,
    });
    assert.equal(v1Draft.version, 1);
    assert.equal(v1Draft.approvalStatus, 'draft');

    const latestRes = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(latestRes.status, 200);
    const latestJson = (await latestRes.json()).data;
    assert.equal(latestJson.latestArchitecture.version, 1);
    assert.equal(latestJson.approvedArchitecture, null);

    // Approve v1
    const approveV1Res = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ version: 1 }),
      }
    );
    assert.equal(approveV1Res.status, 200);
    assert.equal((await approveV1Res.json()).data.approvedRecord.approvalStatus, 'approved');
    console.log('[5/13 PASS] Draft v1 saved, retrieved cleanly, and approved via API');

    // 6. Generating/saving v2 draft never overwrites approved v1 silently
    const v2Draft = await architectureService.createDraftArchitectureVersion({
      project: await Project.findById(projA._id),
      user: devA.user,
      agentRunId: null,
      architectureData: validSampleV2,
    });
    assert.equal(v2Draft.version, 2);
    assert.equal(v2Draft.approvalStatus, 'draft');

    const projAfterV2 = await Project.findById(projA._id);
    assert.equal(projAfterV2.architectureVersion, 1);

    const unconfirmedReplaceRes = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ version: 2, confirmReplaceApproved: false }),
      }
    );
    assert.equal(unconfirmedReplaceRes.status, 409);
    assert.equal((await unconfirmedReplaceRes.json()).error.code, 'APPROVAL_CONFIRMATION_REQUIRED');

    const confirmedReplaceRes = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}/approve`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ version: 2, confirmReplaceApproved: true }),
      }
    );
    assert.equal(confirmedReplaceRes.status, 200);
    assert.equal((await Project.findById(projA._id)).architectureVersion, 2);
    console.log('[6/13 PASS] Approved architecture protected from silent overwrite (409 until confirmed)');

    // 7. History, version inspection, version comparison & safe version restoration
    const historyRes = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}/history`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(historyRes.status, 200);
    assert.equal((await historyRes.json()).data.count, 2);

    const singleVerRes = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}/version/1`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(singleVerRes.status, 200);
    assert.equal((await singleVerRes.json()).data.architectureVersion.architectureData.components.length, 4);

    const compareRes = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}/compare?baseVersion=1&targetVersion=2`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(compareRes.status, 200);
    const diff = (await compareRes.json()).data.comparison;
    assert.equal(diff.addedComponents.length, 1);
    assert.equal(diff.addedComponents[0].id, 'slack-webhook');

    const unconfirmedRestore = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ targetVersion: 1, confirmRestore: false }),
      }
    );
    assert.equal(unconfirmedRestore.status, 400);

    const restoreRes = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ targetVersion: 1, confirmRestore: true }),
      }
    );
    assert.equal(restoreRes.status, 200);
    const v3Restored = (await restoreRes.json()).data.architectureVersion;
    assert.equal(v3Restored.version, 3);
    assert.equal(v3Restored.restoredFromVersion, 1);
    assert.equal(v3Restored.approvalStatus, 'draft');
    console.log('[7/13 PASS] Version history, version diff compare, and non-destructive restore (v1 -> v3) passed');

    // 8. Multi-user ownership isolation for Developer B -> 403
    for (const check of [
      fetch(`${BACKEND_API}/agents/architecture/project/${projA._id}`, { headers: { Cookie: devB.cookie } }),
      fetch(`${BACKEND_API}/agents/architecture/project/${projA._id}/history`, { headers: { Cookie: devB.cookie } }),
      fetch(`${BACKEND_API}/agents/architecture/project/${projA._id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devB.cookie },
        body: JSON.stringify({ version: 1 }),
      }),
      fetch(`${BACKEND_API}/agents/orchestrator/project/${projA._id}/architecture`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devB.cookie },
        body: '{}',
      }),
    ]) {
      const res = await check;
      assert.equal(res.status, 403);
    }
    console.log('[8/13 PASS] Cross-user ownership blocks Developer B across all architecture endpoints -> 403');

    // 9. Socket.IO real-time lifecycle events for Architect Agent
    devASocket = io(BACKEND_ORIGIN, {
      extraHeaders: { Cookie: devA.cookie },
      transports: ['websocket', 'polling'],
      reconnection: false,
    });
    await waitForSocketEvent(devASocket, 'agent:connected');
    const joinAck = await emitWithAck(devASocket, 'project:join', { projectId: projA._id });
    assert.equal(joinAck.success, true);

    const archEvents = [];
    for (const ev of [
      'agent:run:started',
      'agent:status:changed',
      'agent:progress',
      'agent:completed',
      'agent:failed',
    ]) {
      devASocket.on(ev, (payload) => {
        if (payload.agentName === 'architect') {
          archEvents.push({ eventName: ev, stage: payload.stage });
        }
      });
    }

    const geminiStatus = geminiService.getGeminiStatus();
    if (!geminiStatus.configured) {
      const genRes = await fetch(
        `${BACKEND_API}/agents/orchestrator/project/${projA._id}/architecture`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
          body: JSON.stringify({ architectureNotes: 'Include Redis caching layer' }),
        }
      );
      assert.equal(genRes.status, 503);
      assert.equal((await genRes.json()).error.code, 'GEMINI_NOT_CONFIGURED');

      await new Promise((r) => setTimeout(r, 150));
      const names = archEvents.map((e) => e.eventName);
      const stages = archEvents.map((e) => e.stage);
      assert.ok(names.includes('agent:run:started'));
      assert.ok(names.includes('agent:status:changed'));
      assert.ok(stages.includes('analyzing_architecture'));
      assert.ok(names.includes('agent:failed'));
      console.log('[9/13 PASS] Missing GEMINI_API_KEY returns 503 & emits real Architect Socket.IO lifecycle events');
      console.log('[BLOCKED] Live Gemini architecture generation skipped: GEMINI_API_KEY is empty in backend/.env');
    } else {
      const liveGenRes = await fetch(
        `${BACKEND_API}/agents/orchestrator/project/${projA._id}/architecture`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
          body: JSON.stringify({ architectureNotes: 'Include webhook retry worker' }),
        }
      );
      assert.equal(liveGenRes.status, 200);
      const liveBody = (await liveGenRes.json()).data;
      assert.ok(liveBody.architectureVersion.architectureData.components.length >= 2);
      await new Promise((r) => setTimeout(r, 150));
      assert.ok(archEvents.map((e) => e.stage).includes('architecture_saved'));
      console.log('[9/13 PASS] Live Gemini architecture generation & real Socket.IO events verified');
    }

    // 10. Architect AgentRun history persisted
    const runsRes = await fetch(
      `${BACKEND_API}/agents/runs/project/${projA._id}?agentName=architect`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(runsRes.status, 200);
    assert.ok((await runsRes.json()).data.runs.length >= 1);
    console.log('[10/13 PASS] Architect AgentRun history persisted and queryable');

    // 11. /api/agents/status confirms architect stage status === "ready"
    const statusRes = await fetch(`${BACKEND_API}/agents/status`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(statusRes.status, 200);
    const stages = (await statusRes.json()).data.pipeline.stages;
    assert.equal(stages.find((s) => s.id === 'architect')?.status, 'ready');
    console.log('[11/13 PASS] GET /api/agents/status reports Architect Agent status="ready"');

    // 12. Total ArchitectureVersion records remain intact (3 versions preserved)
    const finalHistory = await fetch(
      `${BACKEND_API}/agents/architecture/project/${projA._id}/history`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal((await finalHistory.json()).data.count, 3);
    console.log('[12/13 PASS] Immutable ArchitectureVersion history intact (v1, v2, v3)');

    // 13. Frontend dashboard & /projects/[id] routes serve 200 OK
    const [homeRes, projRes] = await Promise.all([
      fetch(FRONTEND_URL),
      fetch(`${FRONTEND_URL}/projects/${projA._id}`),
    ]);
    assert.equal(homeRes.status, 200);
    assert.equal(projRes.status, 200);
    console.log('[13/13 PASS] Frontend dashboard and /projects/[id] routes serve 200 OK');

    console.log('\nAll Day 8 automated checks completed.');
  } finally {
    if (devASocket) {
      devASocket.disconnect();
    }
    if (createdProjectIds.length > 0) {
      await ArchitectureVersion.deleteMany({ project: { $in: createdProjectIds } });
      await AgentRun.deleteMany({ project: { $in: createdProjectIds } });
      await Project.deleteMany({ _id: { $in: createdProjectIds } });
    }
    await User.deleteMany({ email: { $in: [devAEmail, devBEmail] } });
    await disconnectDB();
  }
}

runTests().catch((error) => {
  console.error('Day 8 test suite failed:', error);
  process.exit(1);
});
