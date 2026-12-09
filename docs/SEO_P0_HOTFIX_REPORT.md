# P0 SEO Indexing Hotfix — Root Cause Report

Branch: `fix/seo-canonical-ssr-rate-limit`  
Date: 2026-12-09  
Production observed: https://cholinktonghop.com  

## Summary

Two independent P0 defects were fixed:

1. **Canonical inheritance** — root layout forced `canonical: '/'`, so public pages (about, topics, …) inherited the homepage canonical.
2. **SSR rate-limit collapse** — Next.js SSR called the API from a shared loopback IP under the guest 100/min bucket; ~7 API calls per HTML page exhausted the limit around crawl page ~9–14, surfacing as HTML 500 / rate-limit UI / noindex behavior.

---

## Bug 1 — Canonical inheritance

### Root cause (confirmed in source + production HTML)

- `apps/web/src/lib/server/layout.js` set `metadata.alternates.canonical = '/'` whenever `site_url` was configured.
- Next.js metadata **merges/inherits** root `alternates.canonical` into child routes that do not override it.
- Topic pages set `openGraph.url` correctly but **did not** set `alternates.canonical`.
- About / category / tag list+detail pages likewise omitted per-URL canonicals.

### Production evidence (before)

| URL | HTTP | canonical | og:url |
|-----|------|-----------|--------|
| `/` | 200 | `https://cholinktonghop.com` | (site) |
| `/about` | 200 | `https://cholinktonghop.com` (**wrong**) | homepage |
| `/topic/21` | 200 | `https://cholinktonghop.com` (**wrong**) | `…/topic/21` (correct) |

### Fix

- Removed root canonical (and root `openGraph.url`) from shared layout metadata; keep `metadataBase` + default OG image only.
- Added `apps/web/src/lib/server/seo.js` (`applyCanonical` / `buildCanonicalPath`) using **configured `site_url` only** (never Host / X-Forwarded-* for canonical).
- Declared canonical + matching `og:url` on: home, about, categories, category, tags, tag, topic, users, rank, custom `page-render`.
- Pagination: page 1 → clean path; page ≥2 → self-canonical with `?p=N` (not forced to page 1). Non-default `sort` is included in the query when present.
- Private layouts (`/dashboard`, `/profile`) keep `robots: noindex,nofollow`; they no longer inherit homepage canonical.

### Local evidence (after)

```
/          → https://example.test
/about     → https://example.test/about
/topic/1   → https://example.test/topic/1
/topic/1?p=2 → https://example.test/topic/1?p=2
/?p=2      → https://example.test/?p=2
/categories/general → …/categories/general
/tags/seo  → …/tags/seo
```

One canonical tag per page; no homepage leak on child routes.

---

## Bug 2 — SSR rate limiting → crawl failures

### Root cause (confirmed locally with logs/headers; production logs not available on this agent)

1. Fastify global rate limit default **100 req / 60s** per guest key `ip:${request.ip}`.
2. Web SSR uses `SERVER_API_URL` → API on loopback; `lib/server/api.js` did **not** forward client IP and did **not** identify SSR.
3. Therefore every crawler HTML hit consumed the **same** `ip:127.0.0.1` (or shared egress) guest bucket.
4. Per topic HTML ≈ **7+** non-allowlisted API calls historically (settings may be duplicated; topic; posts; featured categories; ledger currencies ×2; optional rewards POST). Only `GET /api` + `GET /api/settings` were allowlisted.
5. Math: `100 / 7 ≈ 14` pages/min → failure near page 9–14 at 1 HTML/sec matches the 07–09/12/2026 production symptom.
6. On API 429, SSR throws into App Router `error.js` → **HTML 500** + rate-limit UI (crawlers treat as error / noindex). Next.js RSC **cannot** set HTTP 429 from an error boundary (framework limitation).

**Not confirmed from VPS logs** (agent has no production SSH): exact `request.ip` values, `TRUSTED_PROXIES` / `trustProxy: true` behavior behind nginx, or whether multiple Node workers shared one counter. Local reproduction + code path are sufficient for the shared-SSR-IP mechanism.

### Local reproduction (before-style)

- Direct API without SSR secret: **101st** request → HTTP **429** + `Retry-After` (guest max 100).
- Model: ~7 calls/page → limit around page 14.

### Fix

1. **Separate SSR quota** — shared secret `SSR_INTERNAL_SECRET` (web → API header `x-nodebbs-ssr`, timing-safe compare). Verified SSR traffic uses key `ssr:internal` with `SSR_RATE_LIMIT_MAX` (default **3000**/window). Browser `/api` proxy traffic has **no** secret → remains on guest/user buckets. Not UA-based; not client-spoofable IP trust.
2. **Dedup public SSR reads** — `getCachedSettings`, `getActiveCurrencies` (React `cache`), `getFeaturedCategories`, cached `getTopicData` / `getCategoryBySlug` / `getTagData`.
3. **Critical resources use `request()`** — topic/category/tag detail no longer use `fetchData` fallback null on 5xx (avoids false 404 on temporary API errors). 429 still surfaces to `RateLimitView`.
4. **Explicit HTML 429 route** — `GET /too-many-requests` returns **429** + `Retry-After` + `noindex` (for operators/clients). RSC error-boundary path remains framework-limited to 500 when SSR bucket is truly exhausted.

### Local evidence (after)

| Check | Result |
|-------|--------|
| SSR bucket limit | 3000; guest bucket 100 (separate) |
| Approx API calls / topic HTML | ~4 (SSR remaining delta) |
| Guest IP unaffected by HTML SSR | yes |
| Crawl 60 topics @ 1 HTML/s | **0 failures**; status 200; correct canonical; no rate-limit UI / noindex |
| True API over-limit | 429 after ~101 req; `Retry-After` present |
| `/too-many-requests` | HTTP 429 |
| Concurrent 10 anonymous topic fetches | all 200 |

---

## Acceptance matrix

| Requirement | Result |
|-------------|--------|
| Canonical on home/about/category/tag/≥10 topics | PASS (local) |
| No homepage canonical leak | PASS |
| Pagination self-canonical | PASS |
| Sitemap URLs use `site_url` when set | PASS (unchanged source; base helper documented) |
| Crawl 60 @ 1/s no false 500/noindex | PASS |
| Multi anonymous concurrent | PASS |
| True rate limit → 429 | PASS (API + `/too-many-requests`) |
| Missing topic UX | Renders not-found + `noindex`; **HTTP status quirk** — local turbopack returns **200** for topic `notFound()` while category `notFound()` returns **404**. Production currently returns **500** for missing topic (pre-existing; not introduced here). Needs VPS follow-up. |
| Private pages stay noindex | PASS (`/dashboard`, `/profile`) |
| Production build | PASS (`pnpm build` web) |
| Login/register/create/reply | Not fully E2E’d in this pass (seed admin created; no UI regression intended). Recommend smoke on staging. |

---

## Files changed

### Web
- `apps/web/src/lib/server/seo.js` **(new)**
- `apps/web/src/lib/server/layout.js`
- `apps/web/src/lib/server/api.js`
- `apps/web/src/lib/server/sitemap.js`
- `apps/web/src/extensions/ledger/server.js`
- `apps/web/src/modules/forum/server.js`
- `apps/web/src/modules/forum/ui/layouts/PageLayout.jsx`
- `apps/web/src/app/(main)/page.js`
- `apps/web/src/app/(main)/topic/[id]/page.js`
- `apps/web/src/app/(main)/topic/[id]/not-found.js`
- `apps/web/src/app/(main)/categories/page.js`
- `apps/web/src/app/(main)/categories/[id]/page.js`
- `apps/web/src/app/(main)/tags/page.js`
- `apps/web/src/app/(main)/tags/[slug]/page.js`
- `apps/web/src/app/(main)/users/[id]/page.js`
- `apps/web/src/app/(main)/rank/page.js`
- `apps/web/src/app/(static)/about/page.js`
- `apps/web/src/app/page-render/[...slug]/page.js`
- `apps/web/src/app/too-many-requests/route.js` **(new)**
- `apps/web/.env.example`

### API
- `apps/api/src/plugins/rateLimit.js`
- `apps/api/.env.example`

### Docs / scripts (dev evidence; optional to keep)
- `docs/SEO_P0_HOTFIX_REPORT.md`
- `scripts/seo-acceptance.mjs`, `measure-ssr-api.mjs`, `quick-canonical-check.mjs`, …

---

## Production configuration to verify on VPS

1. Set **identical** `SSR_INTERNAL_SECRET` on **api** and **web** (long random; never `NEXT_PUBLIC_*`).
2. Optional: `SSR_RATE_LIMIT_MAX=3000` (or tuned to crawl budget).
3. Confirm `site_url` = `https://cholinktonghop.com` (no trailing slash).
4. Review `trustProxy: true` in `apps/api/src/app.js` — currently trusts all `X-Forwarded-For`. Prefer allowlisting nginx/docker IPs via a future `TRUSTED_PROXIES` hardening (out of minimal hotfix scope but recommended).
5. After deploy: re-fetch raw HTML for `/`, `/about`, 10 sitemap topics; run a gentle 60-URL crawl; confirm API 429 still works for abusive guest IPs **without** the SSR secret.
6. Investigate missing-topic **HTTP status** (prod 500 vs expected 404) separately.

---

## Rollback

1. Revert the PR / deploy previous web+api images.
2. Remove `SSR_INTERNAL_SECRET` / `SSR_RATE_LIMIT_MAX` from env if added (optional; unused secret is harmless).
3. No DB migrations were involved — no schema rollback.

---

## Unconfirmed without production logs

- Exact production `request.ip` key under nginx + Cloudflare/tunnel.
- Whether Redis-backed rate-limit store was shared across API replicas.
- Precise HTML status/noindex bytes at failure time (inferred from architecture + local 429→error boundary behavior).
