/**
 * Day 2 Authentication & Authorization Integration Tests
 * Verifies all 12 Day 2 requirements against the live Express server, MongoDB, and Next.js frontend.
 */
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const env = require('../src/config/env');
const { connectDB, disconnectDB } = require('../src/config/db');
const { User } = require('../src/models');
const { createRateLimiter } = require('../src/middleware/rateLimit.middleware');

const BACKEND_API = 'http://localhost:5000/api';
const FRONTEND_URL = 'http://localhost:3000';

const extractCookieDetails = (response) => {
  const setCookieHeader = response.headers.get('set-cookie');
  assert.ok(setCookieHeader, 'Expected Set-Cookie header in response');
  const lower = setCookieHeader.toLowerCase();
  assert.ok(lower.includes('httponly'), 'Expected HttpOnly cookie attribute');
  assert.ok(lower.includes('samesite=lax'), 'Expected SameSite=Lax cookie attribute in local dev');
  assert.ok(lower.includes('path=/'), 'Expected Path=/ cookie attribute');
  assert.equal(lower.includes('; secure'), false, 'Local HTTP dev cookie must not force Secure');
  return setCookieHeader.split(';')[0];
};

async function runTests() {
  const testEmail = `day2_test_${Date.now()}@neuralforge.test`;
  const testPassword = 'SecurePass123!';
  let createdUserId = null;

  await connectDB();

  try {
    console.log('Running Day 2 Authentication & Role Authorization tests...\n');

    // 0. Backend Zod input validation check (invalid email + weak password)
    const invalidRegRes = await fetch(`${BACKEND_API}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'A', email: 'not-an-email', password: 'weak' }),
    });
    assert.equal(invalidRegRes.status, 400, 'Expected invalid registration input to return 400');
    const invalidRegJson = await invalidRegRes.json();
    assert.equal(invalidRegJson.error.code, 'VALIDATION_ERROR');
    console.log('[PASS] Backend Zod validation rejects malformed registration input -> 400 VALIDATION_ERROR');

    // 1. Successful registration (including privilege escalation attempt role: 'admin')
    const regRes = await fetch(`${BACKEND_API}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: FRONTEND_URL },
      body: JSON.stringify({
        name: 'Test Developer',
        email: testEmail,
        password: testPassword,
        role: 'admin', // Must be ignored by backend!
      }),
    });
    assert.equal(regRes.status, 201, 'Expected registration to return 201');
    const regCookie = extractCookieDetails(regRes);
    const regJson = await regRes.json();
    assert.equal(regJson.success, true);
    assert.equal(regJson.data.user.role, 'developer', 'New user must default to developer');
    assert.equal('passwordHash' in regJson.data.user, false, 'passwordHash must never be returned');
    createdUserId = regJson.data.user._id;
    console.log('[1/12 PASS] Registration -> 201, role forced to developer, HttpOnly cookie set');

    // 2. Duplicate email rejection
    const dupRes = await fetch(`${BACKEND_API}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Duplicate User',
        email: testEmail,
        password: testPassword,
      }),
    });
    assert.equal(dupRes.status, 409, 'Expected duplicate email to return 409');
    const dupJson = await dupRes.json();
    assert.equal(dupJson.error.code, 'EMAIL_ALREADY_EXISTS');
    console.log('[2/12 PASS] Duplicate email rejected -> 409 EMAIL_ALREADY_EXISTS');

    // 3. Password hashing in MongoDB
    const dbUser = await User.findById(createdUserId).select('+passwordHash');
    assert.ok(dbUser && dbUser.passwordHash, 'Expected passwordHash in MongoDB');
    assert.notEqual(dbUser.passwordHash, testPassword, 'Password must not be stored in plaintext');
    assert.ok(dbUser.passwordHash.startsWith('$2'), 'Expected bcrypt hash prefix');
    console.log('[3/12 PASS] Password stored as bcrypt hash in MongoDB');

    // 4. Incorrect password rejection
    const badLoginRes = await fetch(`${BACKEND_API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: 'WrongPassword999' }),
    });
    assert.equal(badLoginRes.status, 401, 'Expected wrong password to return 401');
    const badLoginJson = await badLoginRes.json();
    assert.equal(badLoginJson.error.code, 'INVALID_CREDENTIALS');
    console.log('[4/12 PASS] Incorrect password rejected -> 401 INVALID_CREDENTIALS');

    // 5. Successful login
    const loginRes = await fetch(`${BACKEND_API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: FRONTEND_URL },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    assert.equal(loginRes.status, 200, 'Expected valid login to return 200');
    const loginCookie = extractCookieDetails(loginRes);
    const loginJson = await loginRes.json();
    assert.equal(loginJson.data.user.email, testEmail);
    assert.equal('passwordHash' in loginJson.data.user, false);
    console.log('[5/12 PASS] Valid login -> 200 OK, HttpOnly cookie issued');

    // 6. Current-user endpoint & 7. Protected route access & 10. Session persistence with stored cookie
    const meRes = await fetch(`${BACKEND_API}/auth/me`, {
      headers: { Cookie: loginCookie, Origin: FRONTEND_URL },
    });
    assert.equal(meRes.status, 200, 'Expected GET /api/auth/me with cookie to return 200');
    const meJson = await meRes.json();
    assert.equal(meJson.data.user._id, createdUserId);
    assert.equal(meJson.data.user.role, 'developer');
    console.log('[6/12 PASS] GET /api/auth/me returns authenticated user profile');
    console.log('[7/12 PASS] Protected route access succeeded with HttpOnly cookie');

    // 8. Unauthorized & expired token rejection
    const unauthRes = await fetch(`${BACKEND_API}/auth/me`);
    assert.equal(unauthRes.status, 401, 'Expected unauthenticated request to return 401');
    const expiredToken = jwt.sign(
      { sub: createdUserId, role: 'developer' },
      env.jwtSecret,
      { expiresIn: -10 }
    );
    const expiredRes = await fetch(`${BACKEND_API}/auth/me`, {
      headers: { Cookie: `nf_access_token=${expiredToken}` },
    });
    assert.equal(expiredRes.status, 401, 'Expected expired token to return 401');
    const expiredJson = await expiredRes.json();
    assert.equal(expiredJson.error.code, 'TOKEN_EXPIRED');
    console.log('[8/12 PASS] Missing & expired tokens rejected -> 401');

    // 11. Developer cannot access Admin-only route
    const devAdminRes = await fetch(`${BACKEND_API}/users`, {
      headers: { Cookie: regCookie },
    });
    assert.equal(devAdminRes.status, 403, 'Expected developer on admin route to return 403');
    const devAdminJson = await devAdminRes.json();
    assert.equal(devAdminJson.error.code, 'FORBIDDEN');
    console.log('[9/12 PASS] Developer blocked from admin route -> 403 FORBIDDEN');

    // 12. Admin authorization works correctly (promote via backend DB only)
    await User.findByIdAndUpdate(createdUserId, { role: 'admin' });
    const adminLoginRes = await fetch(`${BACKEND_API}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    const adminCookie = extractCookieDetails(adminLoginRes);
    const adminUsersRes = await fetch(`${BACKEND_API}/users`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(adminUsersRes.status, 200, 'Expected admin on /api/users to return 200');
    const adminUsersJson = await adminUsersRes.json();
    assert.ok(adminUsersJson.data.count >= 1);
    assert.equal('passwordHash' in adminUsersJson.data.users[0], false);
    console.log('[10/12 PASS] Admin authorized on GET /api/users -> 200 OK');

    // 9. Logout behavior
    const logoutRes = await fetch(`${BACKEND_API}/auth/logout`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    assert.equal(logoutRes.status, 200, 'Expected logout to return 200');
    const clearCookie = logoutRes.headers.get('set-cookie') || '';
    assert.ok(clearCookie.includes('nf_access_token=;'), 'Expected logout to clear cookie');
    console.log('[11/12 PASS] POST /api/auth/logout clears session cookie -> 200 OK');

    // 10. Frontend routes serving cleanly (/login, /register, /)
    for (const route of ['/login', '/register', '/']) {
      const pageRes = await fetch(`${FRONTEND_URL}${route}`);
      assert.equal(pageRes.status, 200, `Expected ${route} to return 200`);
    }
    console.log('[12/12 PASS] Frontend routes /login, /register, and / return 200 OK');

    // 13. Rate limiter middleware behavior check
    const limiter = createRateLimiter({ windowMs: 60000, maxRequests: 2 });
    const mockRes = { headers: {}, setHeader(k, v) { this.headers[k] = v; } };
    const mockReq = { ip: '127.0.0.1' };
    let limiterResults = [];
    for (let i = 0; i < 3; i += 1) {
      limiter(mockReq, mockRes, (err) => limiterResults.push(err || null));
    }
    assert.equal(limiterResults[0], null);
    assert.equal(limiterResults[1], null);
    assert.equal(limiterResults[2].statusCode, 429);
    assert.equal(limiterResults[2].code, 'RATE_LIMIT_EXCEEDED');
    console.log('[13/13 PASS] Auth rate limiter blocks excessive attempts -> 429 RATE_LIMIT_EXCEEDED');

    console.log('\nAll Day 2 authentication, cookie, rate-limit & authorization checks passed.');
  } finally {
    if (createdUserId) {
      await User.findByIdAndDelete(createdUserId);
    }
    await disconnectDB();
  }
}

runTests().catch((error) => {
  console.error('\n[FAIL] Day 2 auth test failed:', error);
  process.exit(1);
});
