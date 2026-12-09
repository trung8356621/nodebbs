/**
 * SEO hotfix acceptance checks against local web (3100) + API (7100).
 */
import fs from 'node:fs';

const WEB = process.env.WEB_BASE || 'http://127.0.0.1:3100';
const API = process.env.API_BASE || 'http://127.0.0.1:7100';
const SITE = 'https://example.test';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function extract(html, re) {
  const out = [];
  let m;
  const r = new RegExp(re, 'gi');
  while ((m = r.exec(html))) out.push(m[0]);
  return out;
}

function one(html, re) {
  const m = html.match(re);
  return m ? m[1] || m[0] : null;
}

async function fetchText(url, opts = {}) {
  const res = await fetch(url, {
    redirect: 'manual',
    headers: { 'User-Agent': 'seo-acceptance/1.0', ...(opts.headers || {}) },
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, url };
}

async function checkCanonical(path, expectedCanonical) {
  const { status, text } = await fetchText(`${WEB}${path}`);
  const canonicals = extract(text, String.raw`<link[^>]+rel=["']canonical["'][^>]*>`);
  const hrefs = canonicals
    .map((t) => one(t, /href=["']([^"']+)["']/i))
    .filter(Boolean);
  const robots = one(text, /<meta[^>]+name=["']robots["'][^>]*content=["']([^"']+)["'][^>]*>/i)
    || one(text, /<meta[^>]+content=["']([^"']+)["'][^>]*name=["']robots["'][^>]*>/i);
  const ogUrl = one(text, /property=["']og:url["'][^>]*content=["']([^"']+)["']/i)
    || one(text, /content=["']([^"']+)["'][^>]*property=["']og:url["']/i);

  const norm = (u) => String(u || '').replace(/\/$/, '');
  const okCount = hrefs.length === 1;
  const okHref = norm(hrefs[0]) === norm(expectedCanonical);
  const expectedIsHome = norm(expectedCanonical) === norm(SITE);
  const homeLeak = hrefs.some((h) => norm(h) === norm(SITE)) && !expectedIsHome;
  return {
    path,
    status,
    canonicalCount: hrefs.length,
    canonical: hrefs[0] || null,
    expectedCanonical,
    ogUrl,
    robots,
    ok: status === 200 && okCount && okHref && !homeLeak,
    homeLeak,
  };
}

async function countApiCallsForTopic(topicId) {
  // Instrument via API access log is hard; approximate by probing remaining header
  // before/after one HTML fetch using a dedicated guest key without SSR secret.
  const before = await fetch(`${API}/api/topics/${topicId}`, {
    headers: { 'x-forwarded-for': '203.0.113.50' },
  });
  const remBefore = before.headers.get('x-ratelimit-remaining');
  await before.text();

  const html = await fetchText(`${WEB}/topic/${topicId}`);
  // After SSR, check remaining for SSR bucket indirectly by calling with SSR secret
  const env = fs.readFileSync(new URL('../apps/web/.env', import.meta.url), 'utf8');
  const secret = (env.match(/^SSR_INTERNAL_SECRET=(.*)$/m) || [])[1]?.trim();
  const probe = await fetch(`${API}/api/topics/${topicId}`, {
    headers: secret ? { 'x-nodebbs-ssr': secret } : {},
  });
  const remAfter = probe.headers.get('x-ratelimit-remaining');
  const limit = probe.headers.get('x-ratelimit-limit');
  await probe.text();

  return {
    htmlStatus: html.status,
    remBefore,
    remAfter,
    limit,
    hasSecret: Boolean(secret),
  };
}

async function crawlTopics(ids, delayMs = 1000) {
  const results = [];
  for (const id of ids) {
    const started = Date.now();
    const { status, text } = await fetchText(`${WEB}/topic/${id}`);
    const canonicals = extract(text, String.raw`<link[^>]+rel=["']canonical["'][^>]*>`);
    const href = canonicals.map((t) => one(t, /href=["']([^"']+)["']/i))[0] || null;
    const robots = one(text, /name=["']robots["'][^>]*content=["']([^"']+)["']/i)
      || one(text, /content=["']([^"']+)["'][^>]*name=["']robots["']/i);
    const rateLimitedUi = /已触发访问限制|Too Many Requests|请求过于频繁/i.test(text);
    const norm = (u) => String(u || '').replace(/\/$/, '');
    results.push({
      id,
      status,
      canonical: href,
      robots,
      rateLimitedUi,
      ok:
        status === 200 &&
        norm(href) === norm(`${SITE}/topic/${id}`) &&
        !rateLimitedUi &&
        !(robots && /noindex/i.test(robots)),
      ms: Date.now() - started,
    });
    const wait = delayMs - (Date.now() - started);
    if (wait > 0) await sleep(wait);
  }
  return results;
}

async function testApiRateLimit() {
  const env = fs.readFileSync(new URL('../apps/api/.env', import.meta.url), 'utf8');
  // Temporarily hammer guest IP without SSR secret
  const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  let hit = null;
  for (let i = 0; i < 120; i++) {
    const res = await fetch(`${API}/api/topics?page=1&limit=1`, {
      headers: { 'x-forwarded-for': ip },
    });
    if (res.status === 429) {
      hit = {
        after: i + 1,
        status: res.status,
        retryAfter: res.headers.get('retry-after'),
        body: await res.json().catch(() => null),
      };
      break;
    }
    await res.text();
  }
  return hit;
}

async function testMissingTopic() {
  const { status, text } = await fetchText(`${WEB}/topic/999999`);
  return {
    status,
    looks404: status === 404 || /404|不存在|Not Found/i.test(text),
  };
}

async function main() {
  const report = { at: new Date().toISOString(), web: WEB, api: API, site: SITE };

  // Warm / settings
  const settings = await fetchText(`${API}/api/settings`);
  report.settingsStatus = settings.status;
  report.siteUrlSetting = (() => {
    try {
      const j = JSON.parse(settings.text);
      return j?.site_url || j?.data?.site_url || null;
    } catch {
      return null;
    }
  })();

  const catSlug = 'general';
  const checks = [];
  checks.push(await checkCanonical('/', `${SITE}/`));
  checks.push(await checkCanonical('/about', `${SITE}/about`));
  checks.push(await checkCanonical(`/categories/${catSlug}`, `${SITE}/categories/${catSlug}`));
  checks.push(await checkCanonical('/tags/seo', `${SITE}/tags/seo`));
  checks.push(await checkCanonical('/categories', `${SITE}/categories`));
  checks.push(await checkCanonical('/tags', `${SITE}/tags`));

  for (let id = 1; id <= 10; id++) {
    checks.push(await checkCanonical(`/topic/${id}`, `${SITE}/topic/${id}`));
  }

  // Pagination self-canonical (page 2)
  checks.push(await checkCanonical('/?p=2', `${SITE}/?p=2`));
  checks.push(await checkCanonical('/topic/1?p=2', `${SITE}/topic/1?p=2`));

  report.canonicalChecks = checks;
  report.canonicalPass = checks.every((c) => c.ok);

  report.apiCallProbe = await countApiCallsForTopic(1);

  const topicIds = Array.from({ length: 60 }, (_, i) => i + 1);
  console.log('Crawling 60 topics at 1 req/s...');
  report.crawl60 = await crawlTopics(topicIds, 1000);
  report.crawl60Pass = report.crawl60.every((r) => r.ok);
  report.crawl60Fail = report.crawl60.filter((r) => !r.ok);

  console.log('Testing true API rate limit...');
  report.api429 = await testApiRateLimit();
  report.missingTopic = await testMissingTopic();
  report.tooManyRequestsRoute = await fetchText(`${WEB}/too-many-requests?reset=${encodeURIComponent(new Date(Date.now() + 30000).toISOString())}`);

  report.pass =
    report.canonicalPass &&
    report.crawl60Pass &&
    report.api429?.status === 429 &&
    report.missingTopic.looks404 &&
    report.tooManyRequestsRoute.status === 429;

  const out = new URL('./seo-acceptance-report.json', import.meta.url);
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    pass: report.pass,
    canonicalPass: report.canonicalPass,
    crawl60Pass: report.crawl60Pass,
    crawlFails: report.crawl60Fail?.length || 0,
    api429After: report.api429?.after,
    missingTopic: report.missingTopic,
    tooManyStatus: report.tooManyRequestsRoute.status,
    out: out.pathname,
  }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
