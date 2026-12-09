/**
 * Measure how many API calls one HTML topic request consumes (via remaining counter),
 * and demonstrate guest IP exhaustion vs SSR bucket.
 */
import fs from 'node:fs';

const API = 'http://127.0.0.1:7100';
const WEB = 'http://127.0.0.1:3100';
const envWeb = fs.readFileSync(new URL('../apps/web/.env', import.meta.url), 'utf8');
const envApi = fs.readFileSync(new URL('../apps/api/.env', import.meta.url), 'utf8');
const secret = (envWeb.match(/^SSR_INTERNAL_SECRET=(.*)$/m) || [])[1]?.trim();
const apiSecret = (envApi.match(/^SSR_INTERNAL_SECRET=(.*)$/m) || [])[1]?.trim();
console.log('secret configured', Boolean(secret), 'match', secret === apiSecret);

async function remaining(headers = {}) {
  const res = await fetch(`${API}/api/topics/1`, { headers });
  const rem = res.headers.get('x-ratelimit-remaining');
  const lim = res.headers.get('x-ratelimit-limit');
  const keyHint = headers['x-nodebbs-ssr'] ? 'ssr' : headers['x-forwarded-for'] || 'direct';
  await res.text();
  return { rem: rem == null ? null : Number(rem), lim: lim == null ? null : Number(lim), keyHint, status: res.status };
}

// Guest IP baseline
const guestIp = '203.0.113.77';
const g0 = await remaining({ 'x-forwarded-for': guestIp });
const g1 = await remaining({ 'x-forwarded-for': guestIp });
console.log('guest delta for 1 API call', { g0, g1, delta: g0.rem - g1.rem });

// SSR secret baseline
const s0 = await remaining(secret ? { 'x-nodebbs-ssr': secret } : {});
const s1 = await remaining(secret ? { 'x-nodebbs-ssr': secret } : {});
console.log('ssr delta for 1 API call', { s0, s1, delta: s0.rem - s1.rem });

// One HTML page — measure SSR remaining drop
const before = await remaining(secret ? { 'x-nodebbs-ssr': secret } : {});
const html = await fetch(`${WEB}/topic/3`);
const htmlStatus = html.status;
const htmlText = await html.text();
const after = await remaining(secret ? { 'x-nodebbs-ssr': secret } : {});
const guestAfterHtml = await remaining({ 'x-forwarded-for': guestIp });

console.log(JSON.stringify({
  htmlStatus,
  htmlHasWrongHomeCanonical: /rel=["']canonical["'][^>]*href=["']https:\/\/example\.test\/["']/.test(htmlText)
    || /href=["']https:\/\/example\.test\/["'][^>]*rel=["']canonical["']/.test(htmlText),
  htmlCanonical: (htmlText.match(/rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) ||
    htmlText.match(/href=["']([^"']+)["'][^>]*rel=["']canonical["']/i) || [])[1],
  ssrBefore: before,
  ssrAfter: after,
  approxApiCallsFromHtml: before.rem != null && after.rem != null ? (before.rem - after.rem) : null,
  // +1 because the "after" probe itself consumes one
  note: 'approxApiCallsFromHtml includes the HTML SSR burst; subtract 1 if counting only HTML (after probe).',
  guestUnaffected: guestAfterHtml,
}, null, 2));
