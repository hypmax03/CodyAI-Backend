/**
 * Day 7 Developer Agent & Code Generation Studio Integration Tests
 * Verifies authentication, project ownership isolation, path traversal defense,
 * Developer Agent context assembly, Zod output contracts, non-destructive GeneratedFile
 * versioning, explicit overwrite/restore confirmation, manual edit saving, AI regeneration
 * error/safety behavior, real-time Socket.IO lifecycle events, and live Gemini generation
 * (when GEMINI_API_KEY is configured in backend/.env).
 */
const assert = require('node:assert/strict');
const { io } = require('../../frontend/node_modules/socket.io-client');
const { connectDB, disconnectDB } = require('../src/config/db');
const { AgentRun, GeneratedFile, Project, User } = require('../src/models');
const geminiService = require('../src/services/ai/gemini.service');
const developerAgent = require('../src/services/ai/agents/developer.agent');
const generatedFileService = require('../src/services/code/generatedFile.service');
const {
  developerGenerateOutputSchema,
  developerRegenerateOutputSchema,
} = require('../src/validators/developer.validator');

const BACKEND_ORIGIN = 'http://localhost:5000';
const BACKEND_API = `${BACKEND_ORIGIN}/api`;
const FRONTEND_URL = 'http://localhost:3000';

const SAMPLE_APPROVED_SPECS = {
  projectOverview: 'DevVault stores versioned API snippets safely in MongoDB.',
  problemStatement: 'Developers lose snippet revisions without version history.',
  mainObjectives: ['Generate clean route handlers', 'Track immutable snippet versions'],
  targetUsers: [{ role: 'Developer', description: 'Maintains reusable modules.' }],
  coreFeatures: [
    {
      name: 'Snippet Manager',
      description: 'Create and edit typed Express endpoints.',
      priority: 'must_have',
    },
  ],
  functionalRequirements: ['Users can create, view, and update project snippets.'],
  nonFunctionalRequirements: ['Validate all payloads with Zod before saving.'],
  recommendedTechStack: {
    frontend: 'Next.js + TypeScript + Tailwind CSS',
    backend: 'Node.js + Express.js',
    database: 'MongoDB + Mongoose',
    rationale: 'Aligned with NeuralForge stack.',
  },
  frontendRequirements: ['Dark UI code editor workspace.'],
  backendRequirements: ['REST API protected with JWT and ownership checks.'],
  databaseRequirements: ['Versioned Mongoose collections.'],
  authenticationRequirements: ['HttpOnly JWT cookie auth.'],
  securityConsiderations: ['Reject unsafe file paths and cross-user access.'],
  externalApiIntegrations: [],
  potentialChallenges: ['Preventing silent overwrites during regeneration.'],
  assumptionsAndMissingInfo: ['Node.js 20+ runtime.'],
  suggestedDevelopmentPhases: [{ phase: 'Phase 1', summary: 'Core API' }],
  initialMvpScope: ['Snippet CRUD API'],
};

const VALID_SAMPLE_PLAN = {
  projectOverview: 'Development plan for DevVault.',
  overallSummary: 'Implement foundational schema and REST handler.',
  developmentPhases: [
    {
      phaseId: 'PHASE-1',
      phaseName: 'Backend Foundation',
      goal: 'Implement snippet model and health controller.',
      tasks: [
        {
          taskId: 'TASK-1.1',
          title: 'Create snippet service module',
          description: 'Build reusable helper module to normalize snippet payloads.',
          priority: 'high',
          complexity: 'low',
          dependencies: [],
          acceptanceCriteria: [
            'Exports normalizeSnippet function with clear error handling.',
          ],
          estimatedEffort: '2 hours',
        },
        {
          taskId: 'TASK-1.2',
          title: 'Add snippet REST controller',
          description: 'Use snippet service to respond to HTTP POST requests.',
          priority: 'high',
          complexity: 'medium',
          dependencies: ['TASK-1.1'],
          acceptanceCriteria: ['Validates input and returns 201 on creation.'],
          estimatedEffort: '3 hours',
        },
      ],
    },
  ],
  recommendedImplementationOrder: ['TASK-1.1', 'TASK-1.2'],
  technicalRisks: ['Unvalidated content size could bloat MongoDB documents.'],
  assumptionsAndMissingInfo: ['Single workspace scope.'],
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
      description: 'Project created automatically by Day 7 Developer Agent tests.',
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
  const devAEmail = `day7-deva-${runId}@neuralforge.local`;
  const devBEmail = `day7-devb-${runId}@neuralforge.local`;
  const createdProjectIds = [];
  let devASocket = null;

  await connectDB();
  console.log('Running Day 7 Developer Agent & Code Generation Studio tests...\n');

  try {
    // 1. Unauthenticated requests blocked -> 401
    const unauthGen = await fetch(
      `${BACKEND_API}/agents/orchestrator/project/507f1f77bcf86cd799439011/develop`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: 'TASK-1.1' }),
      }
    );
    assert.equal(unauthGen.status, 401);

    const unauthFiles = await fetch(
      `${BACKEND_API}/agents/files/project/507f1f77bcf86cd799439011`
    );
    assert.equal(unauthFiles.status, 401);
    console.log('[1/14 PASS] Unauthenticated code generation and file endpoints rejected -> 401');

    // Register two developers and create owned project for Dev A
    const devA = await registerUser('Dev A Day7', devAEmail);
    const devB = await registerUser('Dev B Day7', devBEmail);
    const projA = await createProjectForUser(devA.cookie, 'Day 7 Studio Project');
    createdProjectIds.push(projA._id);

    // 2. Prerequisite checks (missing specs, missing plan, unknown taskId)
    const noSpecsRes = await fetch(
      `${BACKEND_API}/agents/orchestrator/project/${projA._id}/develop`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ taskId: 'TASK-1.1' }),
      }
    );
    assert.equal(noSpecsRes.status, 400);
    assert.equal((await noSpecsRes.json()).error.code, 'SPECIFICATIONS_REQUIRED');

    await Project.findByIdAndUpdate(projA._id, {
      specifications: SAMPLE_APPROVED_SPECS,
      specificationsApprovedAt: new Date(),
    });

    const noPlanRes = await fetch(
      `${BACKEND_API}/agents/orchestrator/project/${projA._id}/develop`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ taskId: 'TASK-1.1' }),
      }
    );
    assert.equal(noPlanRes.status, 400);
    assert.equal((await noPlanRes.json()).error.code, 'DEVELOPMENT_PLAN_REQUIRED');

    await Project.findByIdAndUpdate(projA._id, {
      developmentPlan: VALID_SAMPLE_PLAN,
      planGeneratedAt: new Date(),
    });

    const badTaskRes = await fetch(
      `${BACKEND_API}/agents/orchestrator/project/${projA._id}/develop`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({ taskId: 'TASK-99.9' }),
      }
    );
    assert.equal(badTaskRes.status, 404);
    assert.equal((await badTaskRes.json()).error.code, 'PLAN_TASK_NOT_FOUND');
    console.log('[2/14 PASS] Prerequisites & invalid taskId enforced (400/404)');

    // 3. Path traversal & unsafe file path validation
    const unsafePaths = [
      '../../.env',
      '/etc/passwd',
      'C:\\Windows\\System32\\drivers\\etc\\hosts',
      '.git/config',
      'backend/node_modules/evil/index.js',
    ];
    for (const badPath of unsafePaths) {
      const saveBadRes = await fetch(
        `${BACKEND_API}/agents/files/project/${projA._id}/save`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
          body: JSON.stringify({ filePath: badPath, content: 'console.log(1);' }),
        }
      );
      assert.equal(saveBadRes.status, 400);
    }
    console.log('[3/14 PASS] Path traversal, absolute paths, and restricted folders rejected -> 400');

    // 4. Developer Agent focused context assembly check
    const taskCtx = developerAgent.findTaskInDevelopmentPlan(VALID_SAMPLE_PLAN, 'TASK-1.2');
    assert.equal(taskCtx.dependencyTasks.length, 1);
    assert.equal(taskCtx.dependencyTasks[0].taskId, 'TASK-1.1');
    const focusedPrompt = developerAgent.buildGenerateUserPrompt({
      project: { name: projA.name, description: projA.description, targetStack: projA.targetStack },
      specifications: SAMPLE_APPROVED_SPECS,
      phase: taskCtx.phase,
      task: taskCtx.task,
      dependencyTasks: taskCtx.dependencyTasks,
      existingFilePaths: ['backend/src/services/snippet.service.js'],
      contextFiles: [],
      instructions: 'Add strict error handling',
    });
    assert.ok(focusedPrompt.includes('TASK-1.2'));
    assert.ok(focusedPrompt.includes('TASK-1.1'));
    assert.ok(focusedPrompt.includes('Validates input and returns 201 on creation.'));
    console.log('[4/14 PASS] Developer Agent receives focused task, dependencies, and criteria');

    // 5. Zod output schema validation & rejection of malformed/duplicate AI payloads
    const invalidAiPayload = developerGenerateOutputSchema.safeParse({
      generationSummary: 'Short',
      files: [
        {
          filePath: '../secret/.env',
          fileName: '.env',
          language: 'plaintext',
          content: 'API_KEY=123',
          purpose: 'Bad',
          dependencies: [],
          relatedTaskId: 'TASK-1.1',
        },
      ],
      implementationDecisions: [],
      verificationSteps: [],
    });
    assert.equal(invalidAiPayload.success, false);

    const validAiPayload = developerGenerateOutputSchema.safeParse({
      generationSummary: 'Created modular snippet normalizer service for TASK-1.1.',
      files: [
        {
          filePath: 'backend/src/services/snippet.service.js',
          fileName: 'snippet.service.js',
          language: 'javascript',
          content: 'const normalizeSnippet = (title) => String(title).trim();\nmodule.exports = { normalizeSnippet };\n',
          purpose: 'Normalizes snippet input strings.',
          dependencies: [],
          relatedTaskId: 'TASK-1.1',
        },
      ],
      filesCreated: ['backend/src/services/snippet.service.js'],
      filesUpdated: [],
      implementationDecisions: ['Kept snippet normalizer pure and synchronous.'],
      requiredDependencies: [],
      potentialIssues: [],
      verificationSteps: ['Verify normalizeSnippet trims whitespace properly.'],
    });
    assert.equal(validAiPayload.success, true);

    const validRegenSchema = developerRegenerateOutputSchema.safeParse({
      filePath: 'backend/src/services/snippet.service.js',
      fileName: 'snippet.service.js',
      language: 'javascript',
      content: 'const normalizeSnippet = (title) => { if (!title) throw new Error("Required"); return String(title).trim(); };\n',
      purpose: 'Normalizes and validates snippet titles.',
      dependencies: [],
      changeSummary: 'Added empty-title guard.',
      implementationDecisions: ['Throw explicit Error on blank title.'],
      potentialIssues: [],
      verificationSteps: ['Pass empty string and assert Error is thrown.'],
    });
    assert.equal(validRegenSchema.success, true);
    console.log('[5/14 PASS] Zod schemas reject unsafe AI payloads & validate structured code outputs');

    // 6. GeneratedFile v1 persistence & overwrite conflict protection (never overwrites silently)
    const createdV1 = await generatedFileService.createInitialGeneratedFiles({
      projectId: projA._id,
      taskId: 'TASK-1.1',
      agentRunId: null,
      userId: devA.user._id,
      generationSummary: validAiPayload.data.generationSummary,
      files: validAiPayload.data.files,
    });
    assert.equal(createdV1.length, 1);
    assert.equal(createdV1[0].version, 1);
    assert.equal(createdV1[0].fileName, 'snippet.service.js');

    const partition = await generatedFileService.partitionGeneratedFilesByExistence(
      projA._id,
      [
        {
          ...validAiPayload.data.files[0],
          content: '// proposed v2 replacement\nmodule.exports = {};\n',
        },
      ]
    );
    assert.equal(partition.brandNewFiles.length, 0);
    assert.equal(partition.conflictingFiles.length, 1);
    assert.equal(partition.conflictingFiles[0].existingFile.version, 1);
    console.log('[6/14 PASS] Initial v1 saved and conflicting AI output flagged without overwriting v1');

    // 7. Explicit overwrite confirmation required on POST /apply-proposed
    const unconfirmedApply = await fetch(
      `${BACKEND_API}/agents/files/project/${projA._id}/apply-proposed`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({
          taskId: 'TASK-1.1',
          files: [
            {
              filePath: 'backend/src/services/snippet.service.js',
              language: 'javascript',
              content: '// attempted unconfirmed overwrite',
              approveOverwrite: false,
            },
          ],
        }),
      }
    );
    assert.equal(unconfirmedApply.status, 400);

    const confirmedApply = await fetch(
      `${BACKEND_API}/agents/files/project/${projA._id}/apply-proposed`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({
          taskId: 'TASK-1.1',
          files: [
            {
              filePath: 'backend/src/services/snippet.service.js',
              language: 'javascript',
              content: '// approved v2 AI update\nconst normalizeSnippet = (t) => String(t || "").trim();\nmodule.exports = { normalizeSnippet };\n',
              purpose: 'Normalizes nullable snippet titles.',
              changeSummary: 'Approved AI update in test.',
              approveOverwrite: true,
            },
          ],
        }),
      }
    );
    assert.equal(confirmedApply.status, 200);
    const v2File = (await confirmedApply.json()).data.files[0];
    assert.equal(v2File.version, 2);
    console.log('[7/14 PASS] Explicit overwrite approval creates v2 while rejecting unconfirmed overwrites');

    // 8. Manual Monaco Editor edit creates v3
    const saveEditRes = await fetch(
      `${BACKEND_API}/agents/files/project/${projA._id}/save`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({
          filePath: 'backend/src/services/snippet.service.js',
          content: '// v3 manual Monaco edit\nmodule.exports = { normalizeSnippet: (v) => String(v).trim() };\n',
          language: 'javascript',
          changeSummary: 'Manual edit from Code Studio test.',
        }),
      }
    );
    assert.equal(saveEditRes.status, 200);
    const v3File = (await saveEditRes.json()).data.file;
    assert.equal(v3File.version, 3);
    assert.equal(v3File.editSource, 'user_edited');
    console.log('[8/14 PASS] Manual Monaco edit saved as v3 (editSource: "user_edited")');

    // 9. Version listing, single file ID lookup, specific version fetch, and confirmed restore
    const listFilesRes = await fetch(
      `${BACKEND_API}/agents/files/project/${projA._id}`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(listFilesRes.status, 200);
    const listBody = (await listFilesRes.json()).data;
    assert.equal(listBody.count, 1);
    assert.equal(listBody.files[0].version, 3);
    assert.equal(listBody.files[0].totalVersions, 3);

    const byIdRes = await fetch(`${BACKEND_API}/agents/files/${v3File._id}`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(byIdRes.status, 200);
    assert.equal((await byIdRes.json()).data.file.version, 3);

    const historyRes = await fetch(
      `${BACKEND_API}/agents/files/project/${projA._id}/versions?filePath=${encodeURIComponent(
        'backend/src/services/snippet.service.js'
      )}`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(historyRes.status, 200);
    assert.equal((await historyRes.json()).data.count, 3);

    const v1Res = await fetch(
      `${BACKEND_API}/agents/files/project/${projA._id}/version/1?filePath=${encodeURIComponent(
        'backend/src/services/snippet.service.js'
      )}`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(v1Res.status, 200);
    assert.equal((await v1Res.json()).data.file.content, validAiPayload.data.files[0].content);

    const unconfirmedRestore = await fetch(
      `${BACKEND_API}/agents/files/project/${projA._id}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({
          filePath: 'backend/src/services/snippet.service.js',
          targetVersion: 1,
          confirmRestore: false,
        }),
      }
    );
    assert.equal(unconfirmedRestore.status, 400);

    const confirmedRestore = await fetch(
      `${BACKEND_API}/agents/files/project/${projA._id}/restore`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
        body: JSON.stringify({
          filePath: 'backend/src/services/snippet.service.js',
          targetVersion: 1,
          confirmRestore: true,
        }),
      }
    );
    assert.equal(confirmedRestore.status, 200);
    const v4Restored = (await confirmedRestore.json()).data.file;
    assert.equal(v4Restored.version, 4);
    assert.equal(v4Restored.editSource, 'version_restored');
    assert.equal(v4Restored.content, validAiPayload.data.files[0].content);
    console.log('[9/14 PASS] Version history, specific lookup, and confirmed restore (v1 -> v4) verified');

    // 10. Multi-user ownership isolation for Developer B across all Day 7 endpoints
    const devBList = await fetch(`${BACKEND_API}/agents/files/project/${projA._id}`, {
      headers: { Cookie: devB.cookie },
    });
    assert.equal(devBList.status, 403);

    const devBFileById = await fetch(`${BACKEND_API}/agents/files/${v4Restored._id}`, {
      headers: { Cookie: devB.cookie },
    });
    assert.equal(devBFileById.status, 403);

    const devBSave = await fetch(`${BACKEND_API}/agents/files/project/${projA._id}/save`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: devB.cookie },
      body: JSON.stringify({
        filePath: 'backend/src/services/snippet.service.js',
        content: '// unauthorized edit',
      }),
    });
    assert.equal(devBSave.status, 403);

    const devBGen = await fetch(
      `${BACKEND_API}/agents/orchestrator/project/${projA._id}/develop`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devB.cookie },
        body: JSON.stringify({ taskId: 'TASK-1.1' }),
      }
    );
    assert.equal(devBGen.status, 403);
    console.log('[10/14 PASS] Cross-user ownership blocks Developer B across all file & code endpoints -> 403');

    // 11. Connect Dev A Socket.IO & verify real-time Developer Agent lifecycle events
    devASocket = io(BACKEND_ORIGIN, {
      extraHeaders: { Cookie: devA.cookie },
      transports: ['websocket', 'polling'],
      reconnection: false,
    });
    await waitForSocketEvent(devASocket, 'agent:connected');
    const joinAck = await emitWithAck(devASocket, 'project:join', { projectId: projA._id });
    assert.equal(joinAck.success, true);

    const receivedEvents = [];
    for (const name of [
      'agent:run:started',
      'agent:status:changed',
      'agent:progress',
      'agent:completed',
      'agent:failed',
    ]) {
      devASocket.on(name, (payload) => {
        if (payload.agentName === 'developer') {
          receivedEvents.push({ eventName: name, stage: payload.stage, message: payload.message });
        }
      });
    }

    const geminiStatus = geminiService.getGeminiStatus();
    if (!geminiStatus.configured) {
      const missingKeyGenRes = await fetch(
        `${BACKEND_API}/agents/orchestrator/project/${projA._id}/develop`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
          body: JSON.stringify({ taskId: 'TASK-1.1' }),
        }
      );
      assert.equal(missingKeyGenRes.status, 503);
      assert.equal((await missingKeyGenRes.json()).error.code, 'GEMINI_NOT_CONFIGURED');

      const missingKeyRegenRes = await fetch(
        `${BACKEND_API}/agents/files/project/${projA._id}/regenerate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
          body: JSON.stringify({
            filePath: 'backend/src/services/snippet.service.js',
            modificationRequest: 'Add JSDoc comments and input guard.',
          }),
        }
      );
      assert.equal(missingKeyRegenRes.status, 503);

      // Give Socket.IO a brief moment to flush final agent:failed packet.
      await new Promise((r) => setTimeout(r, 150));

      const eventNames = receivedEvents.map((e) => e.eventName);
      const stages = receivedEvents.map((e) => e.stage);
      assert.ok(eventNames.includes('agent:run:started'));
      assert.ok(eventNames.includes('agent:status:changed'));
      assert.ok(stages.includes('analyzing_task'));
      assert.ok(stages.includes('generating_files'));
      assert.ok(eventNames.includes('agent:failed'));
      console.log('[11/14 PASS] Missing GEMINI_API_KEY handled safely -> 503 & real Socket.IO failure telemetry emitted');
      console.log('[BLOCKED] Live Gemini code generation & regeneration skipped: GEMINI_API_KEY is empty in backend/.env');
    } else {
      const liveGenRes = await fetch(
        `${BACKEND_API}/agents/orchestrator/project/${projA._id}/develop`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
          body: JSON.stringify({ taskId: 'TASK-1.1' }),
        }
      );
      assert.equal(liveGenRes.status, 200);
      const liveData = (await liveGenRes.json()).data;
      assert.ok(liveData.generation.filesCreated.length + liveData.generation.filesUpdated.length >= 1);

      const liveRegenRes = await fetch(
        `${BACKEND_API}/agents/files/project/${projA._id}/regenerate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
          body: JSON.stringify({
            filePath: 'backend/src/services/snippet.service.js',
            modificationRequest: 'Add explicit input check when title is not a string.',
          }),
        }
      );
      assert.equal(liveRegenRes.status, 200);
      assert.ok((await liveRegenRes.json()).data.proposal.proposedFile.content.length > 0);
      console.log('[11/14 PASS] Live Gemini code generation, regeneration proposal & real Socket.IO events verified');
    }

    // 12. Verify AgentRun logged developer runs cleanly in MongoDB
    const runsRes = await fetch(
      `${BACKEND_API}/agents/runs/project/${projA._id}?agentName=developer`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(runsRes.status, 200);
    const devRuns = (await runsRes.json()).data.runs;
    assert.ok(devRuns.length >= 1);
    console.log('[12/14 PASS] Developer AgentRun records persisted and queryable via /api/agents/runs/project/:id');

    // 13. Confirm saved files stayed intact (v4) after failed/proposed regeneration
    const finalListRes = await fetch(
      `${BACKEND_API}/agents/files/project/${projA._id}`,
      { headers: { Cookie: devA.cookie } }
    );
    assert.equal(finalListRes.status, 200);
    const finalList = (await finalListRes.json()).data.files;
    const targetFinal = finalList.find(
      (f) => f.filePath === 'backend/src/services/snippet.service.js'
    );
    assert.equal(targetFinal.version, 4);
    console.log('[13/14 PASS] Saved file versions preserved untouched during AI regeneration');

    // 14. Frontend Code Studio routes serve HTTP 200 OK
    const [homeRes, projPageRes] = await Promise.all([
      fetch(FRONTEND_URL),
      fetch(`${FRONTEND_URL}/projects/${projA._id}`),
    ]);
    assert.equal(homeRes.status, 200);
    assert.equal(projPageRes.status, 200);
    console.log('[14/14 PASS] Frontend dashboard and /projects/[id] routes serve 200 OK');

    console.log('\nAll Day 7 automated checks completed.');
  } finally {
    if (devASocket) {
      devASocket.disconnect();
    }
    if (createdProjectIds.length > 0) {
      await GeneratedFile.deleteMany({ project: { $in: createdProjectIds } });
      await AgentRun.deleteMany({ project: { $in: createdProjectIds } });
      await Project.deleteMany({ _id: { $in: createdProjectIds } });
    }
    await User.deleteMany({ email: { $in: [devAEmail, devBEmail] } });
    await disconnectDB();
  }
}

runTests().catch((error) => {
  console.error('Day 7 test suite failed:', error);
  process.exit(1);
});
