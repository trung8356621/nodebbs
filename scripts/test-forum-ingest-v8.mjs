/**
 * Local full-stack smoke test. Requires disposable PG 16 + Redis,
 * a seeded v7 probe with its fixture admin, and an empty v7-verify DB.
 * See docs/audit/PBN-FORUM-INGEST-V8.md. Never point at a real forum.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, config, connect, local, migrate, processEnv, readJson, sha } from './forum.mjs';
import { publicCatalog } from './forum-catalog.mjs';

const upgrade = config('forums/forum-v7-probe.json');
const fresh = config('forums/forum-v7-verify.json');
const oldCatalog = readJson(path.join(api, 'baseline', 'catalog-v7.json'));
const newCatalog = readJson(path.join(api, 'baseline', 'catalog-v8.json'));
const versions = readJson(path.join(api, 'baseline', 'manifest.json')).migrations;
const expected = versions.map((row) => ({version: row.version, checksum: sha(JSON.stringify(row))}));
const alpha = processEnv(upgrade);
const beta = processEnv(fresh);
for (const [c, env, name] of [[upgrade, alpha, 'pbn_baseline_v7_probe'], [fresh, beta, 'pbn_forum_v7_verify']]) {
  assert.equal(c.database, name);
  assert.equal(c.hostname, '127.0.0.1');
  assert.equal(new URL(env.DATABASE_URL).hostname, '127.0.0.1');
  assert.equal(new URL(env.REDIS_URL).hostname, '127.0.0.1');
}
const base = 'http://127.0.0.1:' + upgrade.apiPort;
const adminRoute = '/api/integrations/admin';
const ingestRoute = '/api/integrations/topics';
function passed(name) { console.log('PASS ' + name); }
async function request(pathname, method = 'GET', body, token) {
  const res = await fetch(base + pathname, {
    method, headers: {...(body && {'content-type':'application/json'}), ...(token && {authorization:'Bearer ' + token})},
    body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000),
  });
  return {status: res.status, data: await res.json()};
}
function expect(res, status, code) {
  assert.equal(res.status, status, 'HTTP status, code=' + (res.data.code || 'none'));
  if (code) assert.equal(res.data.code, code);
  return res.data;
}
async function ledger(pg) { return (await pg.query('SELECT version, checksum FROM pbn_meta.schema_versions ORDER BY version')).rows; }
const pg = await connect(upgrade);
const clean = await connect(fresh);
let proc;
try {
  assert.match((await pg.query('SHOW server_version')).rows[0].server_version, /^16\./);
  assert.equal((await clean.query("SELECT to_regclass('pbn_meta.schema_versions') AS t")).rows[0].t, null);
  assert.deepEqual(await ledger(pg), expected.slice(0, 7));
  assert.deepEqual(await publicCatalog(pg), oldCatalog);
  const oldDbHash = async () => sha(JSON.stringify((await pg.query('SELECT row_to_json(users) FROM users ORDER BY id')).rows));
  const before = await oldDbHash();
  const fixture = readJson(path.join(local(upgrade), 'admin.json'));
  proc = spawn(process.execPath, ['src/app.js'], {cwd: api, env: alpha, stdio: 'ignore'});
  for (let i = 0; ; i++) {
    try { const result = await request('/api'); if (result.status === 200) break; } catch { /* wait */ }
    if (proc.exitCode !== null || i >= 45) throw new Error('Fixture API did not boot');
    await sleep(500);
  }
  expect(await request(adminRoute), 503, 'INGEST_SCHEMA_MISSING');
  passed('unchanged API on v7 returns 503');

  await migrate(upgrade);
  assert.equal(await oldDbHash(), before);
  assert.deepEqual(await ledger(pg), expected);
  assert.deepEqual(await publicCatalog(pg), newCatalog);
  const appliedAt = (await pg.query('SELECT applied_at FROM pbn_meta.schema_versions WHERE version=8')).rows[0].applied_at;
  await migrate(upgrade);
  assert.deepEqual((await pg.query('SELECT applied_at FROM pbn_meta.schema_versions WHERE version=8')).rows[0].applied_at, appliedAt);
  passed('v7 -> v8, seeded user rows preserved, rerun no-op');
  await migrate(fresh);
  assert.deepEqual(await ledger(clean), expected);
  assert.deepEqual(await publicCatalog(clean), newCatalog);
  passed('fresh v1 -> v8 matches upgrade catalog & ledger');

  const fk = (await pg.query(`SELECT conname, confdeltype FROM pg_constraint
    WHERE conrelid IN ('forum_ingest_integrations'::regclass,'forum_ingest_topic_refs'::regclass)
    AND contype='f' ORDER BY conname`)).rows.map(r => r.confdeltype);
  assert.deepEqual(fk, ['r','n','c']);
  passed('FK actions: author RESTRICT, issuer SET NULL, integration ref CASCADE');

  expect(await request(adminRoute), 401);
  const login = expect(await request('/api/auth/login', 'POST', {identifier: fixture.username, password: fixture.password}), 200);
  assert.ok(login.token || login.data?.token);
  const operator = login.token || login.data.token;
  const owner = (await pg.query('SELECT id FROM users WHERE username=$1', [fixture.username])).rows[0].id;
  const author = (await pg.query("INSERT INTO users(username,email,is_email_verified) VALUES ('fixture_ingest_member','ingest-fixture@example.test',true) RETURNING id")).rows[0].id;
  await pg.query("INSERT INTO user_roles (user_id,role_id) SELECT $1,id FROM roles WHERE slug='user'", [author]);
  const category = (await pg.query("SELECT id FROM categories WHERE NOT is_private ORDER BY id LIMIT 1")).rows[0].id;
  const privateId = (await pg.query("INSERT INTO categories(name,slug,is_private) VALUES ('Fixture private','fixture-private',true) RETURNING id")).rows[0].id;
  const content = {externalRef:'fixture-ref',title:'Fixture post about silk screen',categoryId:category,content:'Synthetic **Markdown** content for a local test.'};
  expect(await request(ingestRoute,'POST',content),401,'INGEST_AUTH_INVALID');
  expect(await request(ingestRoute,'POST',content,operator),401,'INGEST_AUTH_INVALID');
  expect(await request(adminRoute,'POST',{name:'Fixture admin denied',authorUserId:owner},operator),400,'INGEST_AUTHOR_ADMIN_FORBIDDEN');
  const listing = expect(await request(adminRoute+'/authors?q=fixture_ingest', 'GET', undefined, operator),200);
  assert.ok(listing.items.some((u) => u.id === author));
  const issued = expect(await request(adminRoute,'POST',{name:'Fixture member only',authorUserId:author},operator),200);
  assert.ok(issued.token);
  const id = issued.integration.id;
  const auth = issued.token;
  const hash = (await pg.query('SELECT secret_hash FROM forum_ingest_integrations WHERE id=$1',[id])).rows[0].secret_hash;
  assert.ok(hash === sha(auth), 'DB stores hash only');
  const entries = expect(await request(adminRoute,'GET',undefined,operator),200);
  assert.ok(!JSON.stringify(entries).includes(auth) && !JSON.stringify(entries).includes(hash), 'list does not expose credential material');
  expect(await request(adminRoute,'GET',undefined,auth),401);
  expect(await request(ingestRoute,'POST',content,(auth.endsWith('a') ? auth.slice(0,-1)+'b' : auth.slice(0,-1)+'a')),401,'INGEST_AUTH_INVALID');
  expect(await request(ingestRoute,'POST',{...content,externalRef:'private',categoryId:privateId},auth),403,'PRIVATE_CATEGORY_FORBIDDEN');
  passed('author search/RBAC, member-scoped credential, hash only, no admin/private-category access');

  const both = await Promise.all([1,2].map(() => request(ingestRoute,'POST',content,auth)));
  const results = both.map(r=>expect(r,200));
  assert.equal(results[0].topicId, results[1].topicId);
  assert.deepEqual(results.map(r=>r.idempotent).sort(),[false,true]);
  const topicId = results[0].topicId;
  const retry = expect(await request(ingestRoute,'POST',content,auth),200);
  assert.equal(retry.topicId, topicId);
  assert.equal(retry.idempotent,true);
  expect(await request(ingestRoute,'POST',{...content,content:'Different Markdown body'},auth),409,'INGEST_IDEMPOTENCY_CONFLICT');
  const saved = (await pg.query(`
    SELECT t.user_id AS author, p.user_id AS post_author, p.raw_content,
      (SELECT count(*)::int FROM topics WHERE title=$3) AS topic_count,
      (SELECT count(*)::int FROM forum_ingest_topic_refs WHERE integration_id=$4 AND external_ref=$5) AS ref_count
    FROM topics t JOIN posts p ON p.topic_id=t.id AND p.post_number=1 WHERE t.id=$1 AND t.category_id=$2`,
    [topicId, category, content.title, id, content.externalRef])).rows;
  assert.deepEqual(saved,[{author,post_author:author,raw_content:content.content,topic_count:1,ref_count:1}]);
  assert.match(retry.canonicalUrl, new RegExp('/topic/'+topicId+'$'));
  passed('concurrent duplicate and retry return one topic/ref, changed payload 409, confirmed member authorship');

  expect(await request(adminRoute+'/'+id+'/revoke','POST',undefined,operator),200);
  expect(await request(ingestRoute,'POST',content,auth),401,'INGEST_AUTH_REVOKED');
  passed('revocation enforced on real ingest endpoint');
} finally {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const exit = once(proc, 'exit');
    proc.kill('SIGTERM');
    await exit;
  }
  await Promise.all([pg.end(), clean.end()]);
}
