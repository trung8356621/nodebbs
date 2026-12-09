/**
 * Independent E2E Test Suite for NodeBBS Agent Role & Multi-Persona API.
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:7100 ADMIN_TOKEN=<jwt> node scripts/e2e-agent-api.mjs
 *
 * Covers:
 *   - Functional: Agent creation, token issuance, /me, /health, >=3 Managed Members,
 *     profile updates, category discovery, topic creation across personas, comments,
 *     media upload, audit log verification.
 *   - Security: Invalid/revoked token rejection, disabled Agent rejection, cross-Agent
 *     ownership isolation, Admin/human user impersonation rejection, admin API rejection,
 *     no token leakage in responses.
 *   - Reliability: Idempotency key replay & 409 conflict, no cookie requirement,
 *     token rotation (old revoked, new works with existing Managed Members).
 *   - Regression: Normal user / public topic read still works.
 */

import assert from 'node:assert/strict';

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:7100').replace(/\/$/, '');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;
const HUMAN_USER_ID = process.env.HUMAN_USER_ID ? Number(process.env.HUMAN_USER_ID) : 1;

if (!ADMIN_TOKEN) {
  console.error('ERROR: ADMIN_TOKEN env var is required to run E2E tests.');
  process.exit(2);
}

const results = [];

async function test(name, fn) {
  const start = Date.now();
  try {
    await fn();
    const ms = Date.now() - start;
    results.push({ name, status: 'PASS', ms });
    console.log(`  PASS  ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Date.now() - start;
    results.push({ name, status: 'FAIL', ms, error: err.message });
    console.error(`  FAIL  ${name} (${ms}ms): ${err.message}`);
  }
}

async function api(path, { method = 'GET', token, body, headers = {} } = {}) {
  const opts = {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
  };
  const res = await fetch(`${BASE_URL}${path}`, opts);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json, raw: text };
}

async function main() {
  console.log(`\nRunning Agent API E2E suite against ${BASE_URL}\n`);

  let agentAId;
  let agentAToken;
  let agentATokenId;
  let agentBId;
  let agentBToken;
  const membersA = [];
  let memberBId;
  let categoryId;
  let createdTopicId;
  let rotatedToken;

  // 1. Health & Admin Agent Creation
  await test('GET /api/agent/health returns 200 without cookies', async () => {
    const res = await api('/api/agent/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'ok');
    assert.ok(res.headers.get('x-request-id'));
  });

  await test('Admin creates Agent A and receives one-time plaintext token', async () => {
    const res = await api('/api/admin/agents', {
      method: 'POST',
      token: ADMIN_TOKEN,
      body: { name: `E2E Agent A ${Date.now()}`, description: 'Primary E2E agent', rateLimitMax: 200 },
    });
    assert.equal(res.status, 201);
    assert.ok(res.json.agent?.id);
    assert.ok(res.json.token?.plaintextToken?.startsWith('pbn_agent_'));
    agentAId = res.json.agent.id;
    agentAToken = res.json.token.plaintextToken;
    agentATokenId = res.json.token.id;
  });

  await test('Admin creates Agent B for isolation tests', async () => {
    const res = await api('/api/admin/agents', {
      method: 'POST',
      token: ADMIN_TOKEN,
      body: { name: `E2E Agent B ${Date.now()}` },
    });
    assert.equal(res.status, 201);
    agentBId = res.json.agent.id;
    agentBToken = res.json.token.plaintextToken;
  });

  await test('GET /api/agent/me authenticates Agent A without cookies', async () => {
    const res = await api('/api/agent/me', { token: agentAToken });
    assert.equal(res.status, 200);
    assert.equal(res.json.agent.id, agentAId);
    assert.equal(res.json.role, 'agent');
    assert.ok(!res.raw.includes(agentAToken), 'Plaintext token must never appear in response');
  });

  // 2. Managed Members (>= 3 personas)
  await test('Agent A creates 3 Managed Members with single token', async () => {
    for (let i = 1; i <= 3; i++) {
      const uname = `ai_${String(Date.now()).slice(-7)}_${i}`;
      const res = await api('/api/agent/accounts', {
        method: 'POST',
        token: agentAToken,
        body: {
          username: uname,
          name: `Persona ${i} (AI)`,
          bio: `Automated persona #${i}`,
          interests: ['tech', `topic${i}`],
          idempotency_key: `e2e-acct-${uname}`,
        },
      });
      assert.equal(res.status, 201, `Expected 201, got ${res.status}: ${res.raw}`);
      assert.equal(res.json.account.isAi, true);
      assert.equal(res.json.account.role, 'user');
      assert.equal(res.json.account.managedByAgentId, agentAId);
      membersA.push(res.json.account);
    }
    assert.equal(membersA.length, 3);
  });

  await test('Agent A updates Managed Member profile', async () => {
    const target = membersA[0];
    const res = await api(`/api/agent/accounts/${target.id}`, {
      method: 'PATCH',
      token: agentAToken,
      body: { name: 'Persona 1 Updated (AI)', bio: 'Updated bio', interests: ['architecture'] },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.account.name, 'Persona 1 Updated (AI)');
  });

  await test('Agent B creates its own Managed Member', async () => {
    const res = await api('/api/agent/accounts', {
      method: 'POST',
      token: agentBToken,
      body: { username: `aib_${String(Date.now()).slice(-7)}`, name: 'Agent B Persona' },
    });
    assert.equal(res.status, 201);
    memberBId = res.json.account.id;
  });

  // 3. Forum Discovery & Content Operations
  await test('Agent A reads categories', async () => {
    const res = await api('/api/agent/categories', { token: agentAToken });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.items) && res.json.items.length > 0, 'Need at least 1 public category');
    categoryId = res.json.items[0].id;
  });

  await test('Agent A uploads media as Managed Member 1', async () => {
    // 1x1 transparent PNG
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const blob = new Blob([Buffer.from(pngBase64, 'base64')], { type: 'image/png' });
    const form = new FormData();
    form.append('file', blob, 'e2e-test.png');

    const res = await api(`/api/agent/media?account_id=${membersA[0].id}&category=topics`, {
      method: 'POST',
      token: agentAToken,
      body: form,
    });
    assert.equal(res.status, 200, `Upload failed: ${res.status} ${res.raw}`);
    assert.ok(res.json.url);
    assert.equal(res.json.accountId, membersA[0].id);
  });

  const topicIdemKey = `e2e-topic-${Date.now()}`;
  await test('Agent A creates topic as Managed Member 1 (with idempotency)', async () => {
    const payload = {
      account_id: membersA[0].id,
      category_id: categoryId,
      title: `E2E Agent Topic ${Date.now()}`,
      content: 'Content authored by Managed Member 1.',
      tags: ['E2E'],
      idempotency_key: topicIdemKey,
    };
    const res = await api('/api/agent/topics', { method: 'POST', token: agentAToken, body: payload });
    assert.equal(res.status, 201, `Topic create failed: ${res.status} ${res.raw}`);
    assert.equal(res.json.topic.userId, membersA[0].id);
    createdTopicId = res.json.topic.id;

    // Replay with same idempotency key -> no duplicate
    const replay = await api('/api/agent/topics', { method: 'POST', token: agentAToken, body: payload });
    assert.equal(replay.status, 201);
    assert.equal(replay.json.idempotent, true);
    assert.equal(replay.json.topic.id, createdTopicId);

    // Same key + different payload -> 409 Conflict
    const conflict = await api('/api/agent/topics', {
      method: 'POST',
      token: agentAToken,
      body: { ...payload, title: 'Different Title Conflict' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, 'IDEMPOTENCY_CONFLICT');
  });

  await test('Agent A comments on topic as Managed Member 2', async () => {
    const res = await api('/api/agent/comments', {
      method: 'POST',
      token: agentAToken,
      body: {
        account_id: membersA[1].id,
        topic_id: createdTopicId,
        content: 'Reply authored by Managed Member 2.',
        idempotency_key: `e2e-comment-${Date.now()}`,
      },
    });
    assert.equal(res.status, 201, `Comment failed: ${res.status} ${res.raw}`);
    assert.equal(res.json.post.userId, membersA[1].id);
  });

  // 4. Security Isolation Tests
  await test('Security: Invalid token is rejected with 401', async () => {
    const res = await api('/api/agent/me', { token: 'pbn_agent_fakekey.fakesecret' });
    assert.equal(res.status, 401);
    assert.equal(res.json.code, 'AGENT_AUTH_INVALID');
  });

  await test('Security: Agent A cannot use Agent B Managed Member (403)', async () => {
    const res = await api('/api/agent/topics', {
      method: 'POST',
      token: agentAToken,
      body: {
        account_id: memberBId,
        category_id: categoryId,
        title: 'Cross-agent hijacking attempt',
        content: 'Should be rejected.',
      },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.code, 'ACCOUNT_OWNERSHIP_FORBIDDEN');
  });

  await test('Security: Agent A cannot impersonate human/admin user (403)', async () => {
    const res = await api('/api/agent/topics', {
      method: 'POST',
      token: agentAToken,
      body: {
        account_id: HUMAN_USER_ID,
        category_id: categoryId,
        title: 'Human/Admin impersonation attempt',
        content: 'Should be rejected.',
      },
    });
    assert.equal(res.status, 403);
  });

  await test('Security: Agent token cannot access Admin API (401/403)', async () => {
    const res = await api('/api/admin/agents', { token: agentAToken });
    assert.ok([401, 403].includes(res.status), `Expected 401/403, got ${res.status}`);
  });

  // 5. Token Rotation & Revocation & Disable
  await test('Reliability: Token rotation revokes old token and preserves Managed Members', async () => {
    const rot = await api(`/api/admin/agents/${agentAId}/tokens/${agentATokenId}/rotate`, {
      method: 'POST',
      token: ADMIN_TOKEN,
      body: { label: 'rotated-e2e' },
    });
    assert.equal(rot.status, 200);
    rotatedToken = rot.json.token.plaintextToken;
    assert.ok(rotatedToken && rotatedToken !== agentAToken);

    // Old token rejected
    const oldRes = await api('/api/agent/me', { token: agentAToken });
    assert.equal(oldRes.status, 401);
    assert.equal(oldRes.json.code, 'AGENT_TOKEN_REVOKED');

    // New token works with existing Managed Members
    const newRes = await api('/api/agent/accounts', { token: rotatedToken });
    assert.equal(newRes.status, 200);
    assert.ok(newRes.json.total >= 3);
  });

  await test('Security: Disabled Agent cannot execute API calls (403)', async () => {
    await api(`/api/admin/agents/${agentAId}`, {
      method: 'PATCH',
      token: ADMIN_TOKEN,
      body: { status: 'disabled' },
    });
    const res = await api('/api/agent/me', { token: rotatedToken });
    assert.equal(res.status, 403);
    assert.equal(res.json.code, 'AGENT_DISABLED');

    // Re-enable for activity check
    await api(`/api/admin/agents/${agentAId}`, {
      method: 'PATCH',
      token: ADMIN_TOKEN,
      body: { status: 'active' },
    });
  });

  await test('Audit Log: /api/agent/activity records Agent actions', async () => {
    const res = await api('/api/agent/activity?limit=20', { token: rotatedToken });
    assert.equal(res.status, 200);
    assert.ok(res.json.items.length > 0);
  });

  await test('Regression: Public forum topics endpoint still works', async () => {
    const res = await api('/api/topics?limit=5');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.items));
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nSummary: ${passed} PASS, ${failed} FAIL (Total ${results.length})\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
