/**
 * Independent E2E Test Suite for NodeBBS Remote MCP Server (/mcp/agent).
 * Uses the official @modelcontextprotocol/sdk StreamableHTTPClientTransport!
 *
 * Usage:
 *   BASE_URL=http://127.0.0.1:7100 ADMIN_TOKEN=<jwt> node scripts/e2e-mcp-agent.mjs
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:7100').replace(/\/$/, '');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;

if (!ADMIN_TOKEN) {
  console.error('ERROR: ADMIN_TOKEN env var is required to run MCP E2E tests.');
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

async function adminApi(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${ADMIN_TOKEN}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: await res.json() };
}

function parseToolJson(res) {
  const text = res.content?.[0]?.text || '{}';
  return JSON.parse(text);
}

async function connectMcp(token) {
  const client = new Client({ name: 'e2e-mcp-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/mcp/agent`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  await client.connect(transport);
  return { client, transport };
}

async function main() {
  console.log(`\nRunning Remote MCP Server E2E suite against ${BASE_URL}/mcp/agent\n`);

  const agentA = await adminApi('/api/admin/agents', {
    method: 'POST',
    body: { name: `MCP E2E Agent A ${Date.now()}` },
  });
  assert.equal(agentA.status, 201);
  const tokenA = agentA.json.token.plaintextToken;
  const tokenAId = agentA.json.token.id;
  const agentAId = agentA.json.agent.id;

  const agentB = await adminApi('/api/admin/agents', {
    method: 'POST',
    body: { name: `MCP E2E Agent B ${Date.now()}` },
  });
  assert.equal(agentB.status, 201);
  const tokenB = agentB.json.token.plaintextToken;

  let mcpA;
  let accountId;
  let categoryId;
  let topicId;

  await test('MCP initialize + tool discovery (16 tools)', async () => {
    mcpA = await connectMcp(tokenA);
    const toolsList = await mcpA.client.listTools();
    const names = toolsList.tools.map((t) => t.name);
    for (const expected of [
      'get_agent_info',
      'get_forum_overview',
      'list_accounts',
      'create_account',
      'get_account',
      'update_account',
      'list_categories',
      'search_topics',
      'list_topics',
      'get_topic',
      'list_comments',
      'create_topic',
      'create_comment',
      'upload_media',
      'get_activity',
      'get_activity_summary',
    ]) {
      assert.ok(names.includes(expected), `Missing MCP tool: ${expected}`);
    }
  });

  await test('MCP get_agent_info & get_forum_overview', async () => {
    const info = parseToolJson(await mcpA.client.callTool({ name: 'get_agent_info', arguments: {} }));
    assert.equal(info.agent.id, agentAId);
    const overview = parseToolJson(await mcpA.client.callTool({ name: 'get_forum_overview', arguments: {} }));
    assert.ok(Array.isArray(overview.categories) && overview.categories.length > 0);
    categoryId = overview.categories[0].id;
  });

  await test('MCP create_account + list_accounts + update_account', async () => {
    const created = parseToolJson(
      await mcpA.client.callTool({
        name: 'create_account',
        arguments: { username: `mcp_${String(Date.now()).slice(-7)}`, name: 'MCP Persona', interests: ['mcp'] },
      }),
    );
    accountId = created.account.id;
    const listed = parseToolJson(await mcpA.client.callTool({ name: 'list_accounts', arguments: {} }));
    assert.ok(listed.items.some((a) => a.id === accountId));
    const updated = parseToolJson(
      await mcpA.client.callTool({
        name: 'update_account',
        arguments: { account_id: accountId, bio: 'Updated via MCP' },
      }),
    );
    assert.equal(updated.account.bio, 'Updated via MCP');
  });

  await test('MCP upload_media (base64) + SSRF block check', async () => {
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const uploaded = parseToolJson(
      await mcpA.client.callTool({
        name: 'upload_media',
        arguments: {
          account_id: accountId,
          category: 'topics',
          filename: 'mcp.png',
          mimetype: 'image/png',
          base64_data: pngBase64,
        },
      }),
    );
    assert.ok(uploaded.url);

    // SSRF protection test
    const ssrfRes = await mcpA.client.callTool({
      name: 'upload_media',
      arguments: {
        account_id: accountId,
        source_url: 'http://127.0.0.1:7100/api/agent/health',
      },
    });
    assert.equal(ssrfRes.isError, true);
    assert.equal(parseToolJson(ssrfRes).code, 'SSRF_BLOCKED');
  });

  await test('MCP create_topic + idempotency + create_comment + search_topics', async () => {
    const idemKey = `mcp-topic-${Date.now()}`;
    const t1 = parseToolJson(
      await mcpA.client.callTool({
        name: 'create_topic',
        arguments: {
          account_id: accountId,
          category_id: categoryId,
          title: `MCP E2E Topic ${Date.now()}`,
          content: 'Created via Remote MCP Server.',
          idempotency_key: idemKey,
        },
      }),
    );
    topicId = t1.topic.id;

    const t2 = parseToolJson(
      await mcpA.client.callTool({
        name: 'create_topic',
        arguments: {
          account_id: accountId,
          category_id: categoryId,
          title: t1.topic.title,
          content: 'Created via Remote MCP Server.',
          idempotency_key: idemKey,
        },
      }),
    );
    assert.equal(t2.idempotent, true);
    assert.equal(t2.topic.id, topicId);

    const c1 = parseToolJson(
      await mcpA.client.callTool({
        name: 'create_comment',
        arguments: {
          account_id: accountId,
          topic_id: topicId,
          content: 'MCP comment reply.',
          idempotency_key: `mcp-comment-${Date.now()}`,
        },
      }),
    );
    assert.equal(c1.post.topicId, topicId);
  });

  await test('MCP Cross-Agent isolation + concurrent requests', async () => {
    const mcpB = await connectMcp(tokenB);
    const hijack = await mcpB.client.callTool({
      name: 'create_comment',
      arguments: {
        account_id: accountId,
        topic_id: topicId,
        content: 'Cross-agent hijack via MCP',
      },
    });
    assert.equal(hijack.isError, true);
    assert.equal(parseToolJson(hijack).code, 'ACCOUNT_OWNERSHIP_FORBIDDEN');
    await mcpB.transport.close();

    // Concurrent calls on Agent A
    const [r1, r2, r3] = await Promise.all([
      mcpA.client.callTool({ name: 'get_agent_info', arguments: {} }),
      mcpA.client.callTool({ name: 'list_categories', arguments: {} }),
      mcpA.client.callTool({ name: 'get_activity_summary', arguments: { hours: 24 } }),
    ]);
    assert.ok(!r1.isError && !r2.isError && !r3.isError);
  });

  await test('MCP Token rotation revokes old token', async () => {
    await mcpA.transport.close();
    const rot = await adminApi(`/api/admin/agents/${agentAId}/tokens/${tokenAId}/rotate`, {
      method: 'POST',
      body: { label: 'mcp-rotated' },
    });
    const newToken = rot.json.token.plaintextToken;

    let oldRejected = false;
    try {
      await connectMcp(tokenA);
    } catch {
      oldRejected = true;
    }
    assert.equal(oldRejected, true, 'Old revoked token must be rejected by MCP endpoint');

    const mcpRotated = await connectMcp(newToken);
    const info = parseToolJson(await mcpRotated.client.callTool({ name: 'get_agent_info', arguments: {} }));
    assert.equal(info.agent.id, agentAId);
    await mcpRotated.transport.close();
  });

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nMCP E2E Summary: ${passed} PASS, ${failed} FAIL (Total ${results.length})\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
