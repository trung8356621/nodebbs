# P0 SEO Indexing Hotfix — Root Cause Report

Branch: `fix/seo-canonical-ssr-rate-limit`  
PR: https://github.com/trung8356621/nodebbs/pull/2  
Date: 2026-12-09 (updated follow-up)  
Production observed: https://cholinktonghop.com  

## Summary

Two independent P0 defects were fixed:

1. **Canonical inheritance** — root layout forced `canonical: '/'`, so public pages (about, topics, …) inherited the homepage canonical.
2. **SSR rate-limit collapse** — Next.js SSR called the API from a shared loopback IP under the guest 100/min bucket; ~7 API calls per HTML page exhausted the limit around crawl page ~9–14, surfacing as HTML 500 / rate-limit UI / noindex behavior.

Follow-up on PR #2 (this update):

- Hardened `SSR_INTERNAL_SECRET` (proxy strip, security evidence).
- Fixed missing-topic soft-200 → real **HTTP 404** on production build (layout check outside `loading.js`).
- Completed auth/forum smoke + Agent contract impact note.
- Expanded VPS `SSR_INTERNAL_SECRET` configuration steps.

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
4. Per topic HTML ≈ **7+** non-allowlisted API calls historically. Only `GET /api` + `GET /api/settings` were allowlisted.
5. Math: `100 / 7 ≈ 14` pages/min → failure near page 9–14 at 1 HTML/sec matches the 07–09/12/2026 production symptom.
6. On API 429, SSR throws into App Router `error.js` → **HTML 500** + rate-limit UI. Next.js RSC **cannot** set HTTP 429 from an error boundary (framework limitation).

**Not confirmed from VPS logs** (agent has no production SSH): exact `request.ip` values, nginx/`trustProxy` behavior, or multi-replica Redis counters.

### Fix

1. **Separate SSR quota** — shared secret `SSR_INTERNAL_SECRET` (web → API header `x-nodebbs-ssr`, timing-safe compare). Key `ssr:internal` with `SSR_RATE_LIMIT_MAX` (default **3000**/window).
2. **Proxy strip** — `apps/web/src/proxy.js` deletes `x-nodebbs-ssr` on browser→`/api` rewrites so clients cannot forge the SSR bucket. Real SSR calls `SERVER_API_URL` directly and never uses this rewrite.
3. **Dedup public SSR reads** — `getCachedSettings`, `getActiveCurrencies`, `getFeaturedCategories`, cached topic/category/tag getters.
4. **Critical resources use `request()`** — no false 404 on temporary 5xx via `fetchData` fallback.
5. **`GET /too-many-requests`** — explicit HTML **429** + `Retry-After` + `noindex`.

### Security review (`SSR_INTERNAL_SECRET`) — PASS locally

| Check | Result |
|-------|--------|
| Secret only in server env / `lib/server/*` (not `NEXT_PUBLIC_*`, not client `lib/api.js`) | PASS |
| Valid secret → rate limit **3000** (`ssr:internal`) | PASS |
| Wrong secret → guest limit **100** | PASS |
| Missing secret → guest limit **100** | PASS |
| Forged secret via Next `/api` proxy → still guest **100** (header stripped) | PASS |
| Secret alone cannot create topic (still **401**) | PASS |
| Secret does not alter RBAC / admin allowList | PASS (allowList unchanged: settings shell + admin role only) |

Script: `scripts/ssr-secret-security.mjs`.

---

## Missing topic HTTP status

### Root cause of soft-200

`apps/web/src/app/(main)/topic/[id]/loading.js` starts App Router streaming with **HTTP 200** before `page.js` can call `notFound()`. Next then streams the not-found UI + `noindex` (soft 404). Category had no `loading.js` → real 404. Live production previously returned **500** for missing topics (pre-existing; separate from canonical).

### Fix (minimal)

Added `topic/[id]/layout.js` existence check via `getTopicData` + `notFound()`. Segment **layout is outside** the `loading.js` Suspense boundary, so status is set before streaming starts.

### Evidence (after)

| Environment | `/topic/999999` | `/topic/1` |
|-------------|-----------------|------------|
| Turbopack dev | **404** + `noindex`, no canonical | 200 + correct canonical |
| `next build` + `next start` :3101 (Googlebot UA) | **404** + `noindex` | 200 + `https://example.test/topic/1` |

If a future change reintroduces a parent `loading.js`/`Suspense` above the check, soft-200 can return — keep existence checks in layout (or Proxy), not only in `page.js`.

---

## Smoke: login / register / create / reply / ACL

Script: `scripts/smoke-auth-forum.mjs` (local API, captcha disabled).

| Step | Result |
|------|--------|
| Register | 200 + `auth_token` |
| Login | 200 + `auth_token` |
| `GET /api/auth/me` | 200 |
| Create topic | 200 (topic id allocated) |
| Reply | 200 |
| Anonymous create | **401** |
| Create with SSR secret only (no auth) | **401** |
| Guest read public topic | 200 |

**PASS** overall.

UI browser walkthrough of `/auth/login` forms was not repeated beyond API-level smoke; cookies/RBAC paths above cover the same backends used by the UI.

---

## Agent REST / MCP

- This PR targets **`main`**. Agent REST/MCP code is **not present** on this branch (it lives on other worktrees such as `chore/pbn-phase1-5-i18n`).
- Diff does **not** add/remove/change Agent routes, MCP tools, or OpenAPI agent contracts.
- `rateLimit.js` on `main` historically had **no** `agent:` key path; this PR also does not add one.
- **Follow-up when Agent lands on main:** re-merge `agent:${keyId}` into `keyGenerator` (and optional auth hook) so Agent tokens are not collapsed into guest IP buckets. That is an Agent-branch merge concern, not a regression from this hotfix.

---

## Acceptance matrix

| Requirement | Result |
|-------------|--------|
| Canonical on home/about/category/tag/≥10 topics | PASS (local) |
| No homepage canonical leak | PASS |
| Pagination self-canonical | PASS |
| Crawl 60 topics @ 1/s no false 500/noindex | PASS |
| Multi anonymous concurrent | PASS |
| True rate limit → 429 | PASS (API + `/too-many-requests`) |
| Missing topic → real HTTP 404 | PASS (dev + production build) |
| Private pages stay noindex | PASS |
| Production web build | PASS |
| Login/register/create/reply/ACL | PASS (API smoke) |
| SSR secret security | PASS |
| Agent REST/MCP contracts | N/A on this base; unchanged by diff |

---

## Files changed

### Web
- `apps/web/src/lib/server/seo.js` **(new)**
- `apps/web/src/lib/server/layout.js`
- `apps/web/src/lib/server/api.js`
- `apps/web/src/lib/server/sitemap.js`
- `apps/web/src/proxy.js` — strip `x-nodebbs-ssr` on `/api` rewrite
- `apps/web/src/extensions/ledger/server.js`
- `apps/web/src/modules/forum/server.js`
- `apps/web/src/modules/forum/ui/layouts/PageLayout.jsx`
- `apps/web/src/app/(main)/page.js`
- `apps/web/src/app/(main)/topic/[id]/page.js`
- `apps/web/src/app/(main)/topic/[id]/layout.js` **(new)** — 404 before stream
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

### Docs / scripts
- `docs/SEO_P0_HOTFIX_REPORT.md`
- `scripts/seo-acceptance.mjs`, `measure-ssr-api.mjs`, `ssr-secret-security.mjs`, `smoke-auth-forum.mjs`, …

---

## Production / VPS configuration (`SSR_INTERNAL_SECRET`)

Cholinktonghop VPS runs API + Web (PM2 via `ecosystem.config.cjs` + `dotenvx`, and/or Docker images). Secret must be available at **runtime** on **both** processes.

### Generate

```bash
openssl rand -hex 32
```

### Set (identical value on both apps)

**PM2 / dotenvx (typical for this repo):**

1. `apps/api/.env` (or the VPS env file dotenvx loads for API):
   ```
   SSR_INTERNAL_SECRET=<same>
   SSR_RATE_LIMIT_MAX=3000
   ```
2. `apps/web/.env` (or web runtime env):
   ```
   SSR_INTERNAL_SECRET=<same>
   SERVER_API_URL=http://127.0.0.1:7100   # or internal docker DNS
   ```
3. Restart **both** `*-api` and `*-dash` PM2 apps after editing env.
4. Never use `NEXT_PUBLIC_SSR_INTERNAL_SECRET` (would leak to the browser bundle).

**Docker:** inject the same env into both containers (compose `environment:` / secrets). Web must reach API over the internal network (`SERVER_API_URL`), not only via public `/api` proxy, for SSR secret headers to apply.

### Verify on VPS after deploy

```bash
# SSR bucket (limit should be ~3000)
curl -sI -H "x-nodebbs-ssr: $SSR_INTERNAL_SECRET" http://127.0.0.1:7100/api/topics/1 | grep -i ratelimit

# Guest / forged via public site proxy (limit should stay ~100)
curl -sI -H "x-nodebbs-ssr: $SSR_INTERNAL_SECRET" https://cholinktonghop.com/api/topics/1 | grep -i ratelimit

# Missing topic must be 404
curl -sI https://cholinktonghop.com/topic/999999999 | head -n1
```

Also confirm `site_url=https://cholinktonghop.com` in admin settings.

### Still recommended (out of this hotfix)

- Harden `trustProxy: true` in `apps/api/src/app.js` to an allowlist of nginx/docker IPs.

---

## Rollback

1. Revert the PR / deploy previous web+api images.
2. Remove `SSR_INTERNAL_SECRET` / `SSR_RATE_LIMIT_MAX` from env if added (optional; unused secret is harmless).
3. No DB migrations — no schema rollback.

---

## Unconfirmed without production logs

- Exact production `request.ip` key under nginx + Cloudflare/tunnel.
- Whether Redis-backed rate-limit store was shared across API replicas.
- Precise HTML status/noindex bytes at failure time (inferred from architecture + local 429→error boundary behavior).
