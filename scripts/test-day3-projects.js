/**
 * Day 3 Project Management & Ownership Integration Tests
 * Verifies real MongoDB CRUD, search/filter/sort, stats aggregation, validation,
 * multi-user ownership isolation, admin access, and frontend routes.
 */
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { connectDB, disconnectDB } = require('../src/config/db');
const { User, Project } = require('../src/models');

const BACKEND_API = 'http://localhost:5000/api';
const FRONTEND_URL = 'http://localhost:3000';

const registerTestUser = async (name, email, password) => {
  const res = await fetch(`${BACKEND_API}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password }),
  });
  assert.equal(res.status, 201, `Expected test user ${email} registration to succeed`);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const json = await res.json();
  return { user: json.data.user, cookie };
};

async function runTests() {
  const stamp = Date.now();
  const createdUserIds = [];
  const createdProjectIds = [];

  await connectDB();

  try {
    console.log('Running Day 3 Project Management & Ownership tests...\n');

    // 1. Unauthenticated access must fail with 401
    const unauthListRes = await fetch(`${BACKEND_API}/projects`);
    assert.equal(unauthListRes.status, 401);
    const unauthStatsRes = await fetch(`${BACKEND_API}/projects/stats`);
    assert.equal(unauthStatsRes.status, 401);
    console.log('[1/12 PASS] Unauthenticated /api/projects and /api/projects/stats rejected -> 401');

    // Register Developer A and Developer B
    const devA = await registerTestUser('Dev Alpha', `dev_a_${stamp}@neuralforge.test`, 'StrongPass1!');
    const devB = await registerTestUser('Dev Beta', `dev_b_${stamp}@neuralforge.test`, 'StrongPass1!');
    createdUserIds.push(devA.user._id, devB.user._id);

    // 2. Invalid project payload & invalid ID rejection
    const badCreateRes = await fetch(`${BACKEND_API}/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({ name: 'ab', description: 'too short' }),
    });
    assert.equal(badCreateRes.status, 400);
    const badIdRes = await fetch(`${BACKEND_API}/projects/not-a-valid-objectid`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(badIdRes.status, 400);
    console.log('[2/12 PASS] Invalid project payload and malformed ObjectId rejected -> 400');

    // 3. Create two projects as Developer A (attempting owner spoofing to Dev B)
    const create1Res = await fetch(`${BACKEND_API}/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({
        owner: devB.user._id, // Must be ignored!
        name: 'Alpha Inventory SaaS',
        description: 'Multi-warehouse inventory platform with low-stock alerts and order tracking.',
        status: 'in_progress',
      }),
    });
    assert.equal(create1Res.status, 201);
    const project1 = (await create1Res.json()).data.project;
    assert.equal(project1.owner, devA.user._id, 'Owner must be forced to logged-in user');
    createdProjectIds.push(project1._id);

    const create2Res = await fetch(`${BACKEND_API}/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({
        name: 'Zeta Invoice Portal',
        description: 'Automated invoicing dashboard with PDF export and payment status tracking.',
        status: 'completed',
      }),
    });
    assert.equal(create2Res.status, 201);
    const project2 = (await create2Res.json()).data.project;
    createdProjectIds.push(project2._id);
    console.log('[3/12 PASS] Project creation -> 201, owner enforced from JWT (spoofing blocked)');

    // 4. List, Search, Status Filter, and Sort
    const allRes = await fetch(`${BACKEND_API}/projects`, { headers: { Cookie: devA.cookie } });
    assert.equal(allRes.status, 200);
    const allJson = await allRes.json();
    assert.equal(allJson.data.count, 2);

    const searchRes = await fetch(`${BACKEND_API}/projects?search=Inventory`, {
      headers: { Cookie: devA.cookie },
    });
    const searchJson = await searchRes.json();
    assert.equal(searchJson.data.count, 1);
    assert.equal(searchJson.data.projects[0]._id, project1._id);

    const filterRes = await fetch(`${BACKEND_API}/projects?status=completed`, {
      headers: { Cookie: devA.cookie },
    });
    const filterJson = await filterRes.json();
    assert.equal(filterJson.data.count, 1);
    assert.equal(filterJson.data.projects[0]._id, project2._id);

    const oldestRes = await fetch(`${BACKEND_API}/projects?sort=oldest`, {
      headers: { Cookie: devA.cookie },
    });
    const oldestJson = await oldestRes.json();
    assert.equal(oldestJson.data.projects[0]._id, project1._id);
    console.log('[4/12 PASS] Listing, search, status filter, and date sorting verified');

    // 5. Real database statistics endpoint
    const statsRes = await fetch(`${BACKEND_API}/projects/stats`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(statsRes.status, 200);
    const stats = (await statsRes.json()).data.stats;
    assert.equal(stats.totalProjects, 2);
    assert.equal(stats.inProgressProjects, 1);
    assert.equal(stats.completedProjects, 1);
    assert.equal(stats.recentActivity.length, 2);
    console.log('[5/12 PASS] GET /api/projects/stats returned accurate MongoDB counts');

    // 6. Get single project details
    const detailRes = await fetch(`${BACKEND_API}/projects/${project1._id}`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(detailRes.status, 200);
    const detailProject = (await detailRes.json()).data.project;
    assert.equal(detailProject.name, 'Alpha Inventory SaaS');
    console.log('[6/12 PASS] GET /api/projects/:id returned full project details');

    // 7. Update project
    const updateRes = await fetch(`${BACKEND_API}/projects/${project1._id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: devA.cookie },
      body: JSON.stringify({
        name: 'Alpha Inventory Pro',
        status: 'paused',
        currentStage: 'architecture_review',
      }),
    });
    assert.equal(updateRes.status, 200);
    const updatedProject = (await updateRes.json()).data.project;
    assert.equal(updatedProject.name, 'Alpha Inventory Pro');
    assert.equal(updatedProject.status, 'paused');
    console.log('[7/12 PASS] PUT /api/projects/:id updated MongoDB record cleanly');

    // 8. Multi-user isolation: Developer B cannot see, read, update, or delete Developer A's projects
    const devBList = await (
      await fetch(`${BACKEND_API}/projects`, { headers: { Cookie: devB.cookie } })
    ).json();
    assert.equal(devBList.data.count, 0, 'Developer B must not see Developer A projects');

    for (const method of ['GET', 'PUT', 'DELETE']) {
      const res = await fetch(`${BACKEND_API}/projects/${project1._id}`, {
        method,
        headers: { 'Content-Type': 'application/json', Cookie: devB.cookie },
        ...(method === 'PUT' ? { body: JSON.stringify({ name: 'Hijacked Name' }) } : {}),
      });
      assert.equal(res.status, 403, `Expected Developer B ${method} to fail with 403`);
    }
    console.log('[8/12 PASS] Multi-user ownership isolation enforced (Developer B blocked -> 403)');

    // 9. Admin authorization works per existing admin rules
    await User.findByIdAndUpdate(devB.user._id, { role: 'admin' });
    const adminDetailRes = await fetch(`${BACKEND_API}/projects/${project1._id}`, {
      headers: { Cookie: devB.cookie },
    });
    assert.equal(adminDetailRes.status, 200, 'Admin user should be able to inspect project');
    console.log('[9/12 PASS] Admin role authorized on GET /api/projects/:id -> 200 OK');

    // 10. Missing project handling (404)
    const missingId = new mongoose.Types.ObjectId().toString();
    const missingRes = await fetch(`${BACKEND_API}/projects/${missingId}`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(missingRes.status, 404);
    assert.equal((await missingRes.json()).error.code, 'PROJECT_NOT_FOUND');
    console.log('[10/12 PASS] Non-existent project ID returns 404 PROJECT_NOT_FOUND');

    // 11. Delete project and verify removal
    const deleteRes = await fetch(`${BACKEND_API}/projects/${project1._id}`, {
      method: 'DELETE',
      headers: { Cookie: devA.cookie },
    });
    assert.equal(deleteRes.status, 200);
    const afterDeleteRes = await fetch(`${BACKEND_API}/projects/${project1._id}`, {
      headers: { Cookie: devA.cookie },
    });
    assert.equal(afterDeleteRes.status, 404);
    console.log('[11/12 PASS] DELETE /api/projects/:id removes project permanently -> subsequent GET 404');

    // 12. Frontend routes check
    for (const route of ['/', `/projects/${project2._id}`]) {
      const pageRes = await fetch(`${FRONTEND_URL}${route}`);
      assert.equal(pageRes.status, 200, `Expected ${route} to serve HTTP 200`);
    }
    console.log('[12/12 PASS] Frontend dashboard and /projects/[id] routes serve 200 OK');

    console.log('\nAll 12 Day 3 project management & ownership checks passed.');
  } finally {
    if (createdProjectIds.length > 0) {
      await Project.deleteMany({ _id: { $in: createdProjectIds } });
    }
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
    }
    await disconnectDB();
  }
}

runTests().catch((error) => {
  console.error('\n[FAIL] Day 3 project test failed:', error);
  process.exit(1);
});
