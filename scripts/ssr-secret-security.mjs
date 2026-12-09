/**
 * SSR_INTERNAL_SECRET security checks (local API + web proxy).
 */
import fs from 'node:fs';

const API = process.env.API_BASE || 'http://127.0.0.1:7100';
const WEB = process.env.WEB_BASE || 'http://127.0.0.1:3100';
const envApi = fs.readFileSync(new URL('../apps/api/.env', import.meta.url), 'utf8');
const secret = (envApi.match(/^SSR_INTERNAL_SECRET=(.*)$/m) || [])[1]?.trim();

async function probe(label, url, headers = {}) {
  const res = await fetch(url, { headers });
  const limit = res.headers.get('x-ratelimit-limit');
  const remaining = res.headers.get('x-ratelimit-remaining');
  await res.text();
  return { label, status: res.status, limit: limit && Number(limit), remaining: remaining && Number(remaining) };
}

const results = [];

// 1) Correct secret → SSR bucket (~3000)
results.push(await probe('direct+valid-secret', `${API}/api/topics/1`, { 'x-nodebbs-ssr': secret }));

// 2) Wrong secret → guest bucket (100), not SSR
results.push(await probe('direct+wrong-secret', `${API}/api/topics/1`, {
  'x-nodebbs-ssr': 'definitely-not-the-secret',
  'x-forwarded-for': '203.0.113.200',
}));

// 3) No secret → guest
results.push(await probe('direct+no-secret', `${API}/api/topics/1`, {
  'x-forwarded-for': '203.0.113.201',
}));

// 4) Browser path via Next proxy with forged secret must NOT get SSR limit
results.push(await probe('proxy+forged-secret', `${WEB}/api/topics/1`, {
  'x-nodebbs-ssr': secret,
}));

// 5) RBAC: SSR secret alone must not grant admin (settings write / admin route)
const adminTry = await fetch(`${API}/api/settings`, {
  method: 'PATCH',
  headers: {
    'Content-Type': 'application/json',
    'x-nodebbs-ssr': secret,
  },
  body: JSON.stringify({ site_name: 'hacked' }),
});
const adminBody = await adminTry.text();
results.push({
  label: 'rbac-secret-no-admin',
  status: adminTry.status,
  ok: adminTry.status === 401 || adminTry.status === 403 || adminTry.status === 404 || adminTry.status === 405,
  snippet: adminBody.slice(0, 120),
});

const validIsSsr = results[0].limit >= 1000;
const wrongIsGuest = results[1].limit <= 200;
const noneIsGuest = results[2].limit <= 200;
const proxyStripped = results[3].limit <= 200;
const rbacOk = results[4].ok;

console.log(JSON.stringify({
  results,
  pass: validIsSsr && wrongIsGuest && noneIsGuest && proxyStripped && rbacOk,
  checks: { validIsSsr, wrongIsGuest, noneIsGuest, proxyStripped, rbacOk },
}, null, 2));
