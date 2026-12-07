/**
 * Day 6 Socket.IO Real-Time Agent Activity Center Integration Tests
 * Verifies socket JWT authentication, unauthenticated rejection, cross-user room blocking,
 * genuine Orchestrator event emission, cancellation events, reconnection safety (no duplicate listeners),
 * and persisted MongoDB recovery.
 */
const assert = require('node:assert/strict');
const { io } = require('../../frontend/node_modules/socket.io-client');
const { connectDB, disconnectDB } = require('../src/config/db');
const { AgentRun, Project, User } = require('../src/models');

const BACKEND_ORIGIN = 'http://localhost:5000';
const BACKEND_API = `${BACKEND_ORIGIN}/api`;

const SAMPLE_APPROVED_SPECS = {
  projectOverview: 'Realtime SocketTest project overview.',
  problemStatement: 'Teams need live visibility into agent workflows.',
  mainObjectives: ['Stream real backend events'],
  targetUsers: [{ role: 'Developer', description: 'Monitors real-time agent activity.' }],
  coreFeatures: [
    { name: 'Live Activity', description: 'Socket.IO room updates.', priority: 'must_have' },
  ],
  functionalRequirements: ['Emit agent lifecycle updates over WebSockets.'],
  nonFunctionalRequirements: ['Enforce room authorization on every connection.'],
  recommendedTechStack: {
    frontend: 'Next.js + Socket.IO Client',
    backend: 'Express + Socket.IO',
    database: 'MongoDB + Mongoose',
    rationale: 'Matches existing NeuralForge stack.',
  },
  frontendRequirements: ['Live connection indicator and event timeline.'],
  backendRequirements: ['Room-scoped Socket.IO emission from Orchestrator.'],
  databaseRequirements: ['Persist AgentRun status for reconnect recovery.'],
  authenticationRequirements: ['HttpOnly JWT cookie handshake verification.'],
  securityConsiderations: ['Block cross-user room subscriptions.'],
  externalApiIntegrations: [],
  potentialChallenges: ['Avoid duplicate listeners on reconnect.'],
  assumptionsAndMissingInfo: ['Single-node Socket.IO adapter for local dev.'],
  suggestedDevelopmentPhases: [{ phase: 'Phase 1', summary: 'Socket server & client hook.' }],
  initialMvpScope: ['Authenticated room subscription and run recovery.'],
};

const setupUserAndProject = async (name, email, title) => {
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
      description: 'Real-time agent workflow verification project with Socket.IO.',
    }),
  });
  assert.equal(projRes.status, 201);
  const project = (await projRes.json()).data.project;

  return { user, cookie, project };
};

const connectSocket = (cookie) =>
  new Promise((resolve, reject) => {
    const client = io(BACKEND_ORIGIN, {
      extraHeaders: cookie ? { Cookie: cookie } : {},
      transports: ['websocket', 'polling'],
      reconnection: false,
      timeout: 5000,
    });

    const onConnectedEvent = (payload) => {
      cleanup();
      resolve({ client, connectedPayload: payload });
    };

    const onConnectError = (err) => {
      cleanup();
      client.close();
      reject(err);
    };

    const cleanup = () => {
      client.off('agent:connected', onConnectedEvent);
      client.off('connect_error', onConnectError);
    };

    client.on('agent:connected', onConnectedEvent);
    client.on('connect_error', onConnectError);
  });

const emitWithAck = (client, eventName, payload) =>
  new Promise((resolve) => {
    client.emit(eventName, payload, (ack) => resolve(ack));
  });

async function runTests() {
  const stamp = Date.now();
  const userIds = [];
  const projectIds = [];
  const socketsToClose = [];

  await connectDB();

  try {
    console.log('Running Day 6 Socket.IO Real-Time Agent Activity tests...\n');

    // 1. Unauthenticated connection must be rejected
    await assert.rejects(
      () => connectSocket(null),
      (err) => Boolean(err && err.message),
      'Expected unauthenticated Socket.IO connection to be rejected'
    );
    await assert.rejects(
      () => connectSocket('nf_access_token=invalid.jwt.token'),
      (err) => Boolean(err && err.message),
      'Expected invalid JWT Socket.IO connection to be rejected'
    );
    console.log('[1/8 PASS] Unauthenticated and invalid-JWT socket connections rejected');

    // Setup Dev A (with approved specs) and Dev B
    const devA = await setupUserAndProject('Socket Dev A', `sock_a_${stamp}@neuralforge.test`, 'SocketApp');
    const devB = await setupUserAndProject('Socket Dev B', `sock_b_${stamp}@neuralforge.test`, 'OtherSocketApp');
    userIds.push(devA.user._id, devB.user._id);
    projectIds.push(devA.project._id, devB.project._id);

    const approveRes = await fetch(`${BACKEND_API}/agents/requirement/project/${devA.project._id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({ analysis: SAMPLE_APPROVED_SPECS }),
    });
    assert.equal(approveRes.status, 200);

    // 2. Authenticated Socket.IO connection succeeds and receives agent:connected
    const connA = await connectSocket(devA.cookie);
    socketsToClose.push(connA.client);
    assert.equal(connA.connectedPayload.userId, devA.user._id);

    const connB = await connectSocket(devB.cookie);
    socketsToClose.push(connB.client);
    assert.equal(connB.connectedPayload.userId, devB.user._id);
    console.log('[2/8 PASS] Authenticated Socket.IO connections receive agent:connected');

    // 3. Room authorization: Dev A joins own room, Dev B blocked from Dev A's room
    const joinAckA = await emitWithAck(connA.client, 'project:join', {
      projectId: devA.project._id,
    });
    assert.equal(joinAckA.success, true);
    assert.equal(joinAckA.room, `project:${devA.project._id}`);

    const joinAckB = await emitWithAck(connB.client, 'project:join', {
      projectId: devA.project._id,
    });
    assert.equal(joinAckB.success, false);
    assert.equal(joinAckB.error.code, 'FORBIDDEN');
    console.log('[3/8 PASS] Authorized user joined room; unauthorized user blocked -> FORBIDDEN');

    // 4. Collect events on both Dev A and Dev B sockets during a real Orchestrator run
    const devAEvents = [];
    const devBEvents = [];
    const watchedEvents = [
      'agent:run:started',
      'agent:status:changed',
      'agent:progress',
      'agent:completed',
      'agent:failed',
      'agent:cancelled',
    ];

    for (const evName of watchedEvents) {
      connA.client.on(evName, (payload) => devAEvents.push({ evName, payload }));
      connB.client.on(evName, (payload) => devBEvents.push({ evName, payload }));
    }

    // Trigger real Planner Orchestrator run
    await fetch(`${BACKEND_API}/agents/orchestrator/project/${devA.project._id}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({ planningNotes: 'Emit real Socket.IO events' }),
    });

    // Give Socket.IO a brief moment to deliver queued frames
    await new Promise((r) => setTimeout(r, 250));

    const eventNamesA = devAEvents.map((e) => e.evName);
    assert.ok(eventNamesA.includes('agent:run:started'), 'Expected agent:run:started');
    assert.ok(eventNamesA.includes('agent:status:changed'), 'Expected agent:status:changed');
    assert.ok(eventNamesA.includes('agent:progress'), 'Expected agent:progress');
    assert.ok(
      eventNamesA.includes('agent:completed') || eventNamesA.includes('agent:failed'),
      'Expected terminal agent:completed or agent:failed event'
    );
    assert.equal(devBEvents.length, 0, 'Developer B must receive zero events for Developer A project');
    console.log(
      `[4/8 PASS] Orchestrator emitted real events (${eventNamesA.join(', ')}) exclusively to Dev A`
    );

    // 5. Verify cancellation emits agent:cancelled
    const pendingRun = await AgentRun.create({
      project: devA.project._id,
      triggeredBy: devA.user._id,
      agentName: 'planner',
      status: 'running',
      startedAt: new Date(),
    });
    const cancelCountBefore = devAEvents.filter((e) => e.evName === 'agent:cancelled').length;
    const cancelRes = await fetch(`${BACKEND_API}/agents/runs/${pendingRun._id}/cancel`, {
      method: 'POST',
      headers: { Cookie: devA.cookie },
    });
    assert.equal(cancelRes.status, 200);
    await new Promise((r) => setTimeout(r, 150));
    const cancelCountAfter = devAEvents.filter((e) => e.evName === 'agent:cancelled').length;
    assert.equal(cancelCountAfter, cancelCountBefore + 1, 'Expected exactly one agent:cancelled event');
    console.log('[5/8 PASS] Run cancellation emits agent:cancelled exactly once');

    // 6. Reconnect & persisted state recovery check (disconnect, reconnect, rejoin, verify single delivery)
    connA.client.disconnect();
    const connAReconnected = await connectSocket(devA.cookie);
    socketsToClose.push(connAReconnected.client);
    const rejoinAck = await emitWithAck(connAReconnected.client, 'project:join', {
      projectId: devA.project._id,
    });
    assert.equal(rejoinAck.success, true);

    let reconnectCancelCount = 0;
    connAReconnected.client.on('agent:cancelled', () => {
      reconnectCancelCount += 1;
    });

    const pendingRun2 = await AgentRun.create({
      project: devA.project._id,
      triggeredBy: devA.user._id,
      agentName: 'planner',
      status: 'running',
      startedAt: new Date(),
    });
    await fetch(`${BACKEND_API}/agents/runs/${pendingRun2._id}/cancel`, {
      method: 'POST',
      headers: { Cookie: devA.cookie },
    });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(reconnectCancelCount, 1, 'Reconnected socket must not duplicate listeners');

    // Recover persisted runs via REST (simulating page refresh / reconnect recovery)
    const runsRes = await fetch(`${BACKEND_API}/agents/runs/project/${devA.project._id}`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(runsRes.status, 200);
    const runsJson = await runsRes.json();
    assert.ok(runsJson.data.count >= 3, 'Expected persisted runs recovered from MongoDB');
    console.log('[6/8 PASS] Reconnection avoids duplicate listeners & recovers persisted MongoDB runs');

    // 7. Leave room works cleanly
    const leaveAck = await emitWithAck(connAReconnected.client, 'project:leave', {
      projectId: devA.project._id,
    });
    assert.equal(leaveAck.success, true);
    console.log('[7/8 PASS] project:leave cleanly leaves room');

    // 8. Frontend serves cleanly
    const pageRes = await fetch('http://localhost:3000/');
    assert.equal(pageRes.status, 200);
    console.log('[8/8 PASS] Frontend serves 200 OK');

    console.log('\nAll 8 Day 6 Socket.IO real-time checks passed.');
  } finally {
    for (const s of socketsToClose) {
      if (s && s.connected) s.disconnect();
    }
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
  console.error('\n[FAIL] Day 6 Socket.IO test failed:', error);
  process.exit(1);
});
