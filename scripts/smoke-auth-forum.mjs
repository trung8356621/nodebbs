/**
 * Smoke: register → login → create topic → reply → ACL denials.
 */
const API = process.env.API_BASE || 'http://127.0.0.1:7100';

function jarFrom(res) {
  const raw = res.headers.getSetCookie?.() || [];
  const map = new Map();
  for (const c of raw) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    if (i > 0) map.set(pair.slice(0, i), pair.slice(i + 1));
  }
  return map;
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function api(path, { method = 'GET', body, jar, headers = {} } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(jar?.size ? { Cookie: cookieHeader(jar) } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-json */ }
  const set = jarFrom(res);
  if (jar && set.size) for (const [k, v] of set) jar.set(k, v);
  return { status: res.status, json, text, jar };
}

const stamp = Date.now().toString(36);
const user = {
  username: `smok${stamp}`.slice(0, 20),
  email: `smoke-${stamp}@example.test`,
  password: 'SmokeTest123!',
  name: 'Smoke User',
};

const report = { user: user.username, steps: [] };

// Register
{
  const jar = new Map();
  const r = await api('/api/auth/register', { method: 'POST', body: user, jar });
  report.steps.push({
    step: 'register',
    status: r.status,
    ok: r.status === 200 && Boolean(r.json?.user?.id || r.json?.token),
    hasToken: Boolean(r.json?.token),
    cookie: [...jar.keys()],
  });
  report.registerJar = jar;
  report.token = r.json?.token;
}

// Login
{
  const jar = new Map();
  const r = await api('/api/auth/login', {
    method: 'POST',
    body: { identifier: user.email, password: user.password },
    jar,
  });
  report.steps.push({
    step: 'login',
    status: r.status,
    ok: r.status === 200 && Boolean(r.json?.token || jar.has('auth_token')),
    cookie: [...jar.keys()],
  });
  report.loginJar = jar;
  report.token = r.json?.token || report.token;
}

// Auth me
{
  const r = await api('/api/auth/me', { jar: report.loginJar });
  report.steps.push({
    step: 'auth-me',
    status: r.status,
    ok: r.status === 200 && Boolean(r.json?.id || r.json?.username),
  });
}

// Create topic
let topicId = null;
{
  const cats = await api('/api/categories');
  const categoryId = cats.json?.[0]?.id || cats.json?.items?.[0]?.id || 1;
  const r = await api('/api/topics', {
    method: 'POST',
    jar: report.loginJar,
    body: {
      title: `Smoke topic ${stamp}`,
      categoryId,
      content: `Smoke content ${stamp}`,
      tags: ['seo'],
    },
  });
  topicId = r.json?.id || r.json?.topic?.id;
  report.steps.push({
    step: 'create-topic',
    status: r.status,
    ok: r.status === 200 || r.status === 201,
    topicId,
    error: r.json?.error,
  });
}

// Reply
{
  const r = await api('/api/posts', {
    method: 'POST',
    jar: report.loginJar,
    body: { topicId, content: `Smoke reply ${stamp}` },
  });
  report.steps.push({
    step: 'reply',
    status: r.status,
    ok: r.status === 200 || r.status === 201,
    postId: r.json?.id,
    error: r.json?.error,
  });
}

// ACL: anonymous create should fail
{
  const r = await api('/api/topics', {
    method: 'POST',
    body: { title: 'anon', categoryId: 1, content: 'x' },
  });
  report.steps.push({
    step: 'acl-anon-create-denied',
    status: r.status,
    ok: r.status === 401 || r.status === 403,
  });
}

// ACL: SSR secret alone cannot create topic
{
  const env = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('../apps/api/.env', import.meta.url), 'utf8'),
  );
  const secret = (env.match(/^SSR_INTERNAL_SECRET=(.*)$/m) || [])[1]?.trim();
  const r = await api('/api/topics', {
    method: 'POST',
    headers: { 'x-nodebbs-ssr': secret },
    body: { title: 'ssr-secret-bypass', categoryId: 1, content: 'nope' },
  });
  report.steps.push({
    step: 'acl-ssr-secret-no-create',
    status: r.status,
    ok: r.status === 401 || r.status === 403,
  });
}

// Guest can read public topic
{
  const r = await api(`/api/topics/${topicId || 1}`);
  report.steps.push({
    step: 'guest-read-topic',
    status: r.status,
    ok: r.status === 200,
  });
}

report.pass = report.steps.every((s) => s.ok);
console.log(JSON.stringify(report, null, 2));
process.exit(report.pass ? 0 : 1);
