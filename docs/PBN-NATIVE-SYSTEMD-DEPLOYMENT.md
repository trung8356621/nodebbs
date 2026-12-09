# NodeBBS / PBN — Native systemd Deployment (Current)

**Status:** Canonical path for production (`cholinktonghop.com`) as of 2026-12-09  
**VPS:** `221.132.16.15` · hostname `seo-ops-test-yoeb` · Ubuntu 24.04  
**SSH profile (PC):** `seo-ops` → `root@221.132.16.15:22` with `%USERPROFILE%\.ssh\id_ed25519_seo_ops_pc`  
**Host key:** `SHA256:xy3kGfZWIPMlY1ga7h0iJ9c8qFcSwZ++eTFj6MDr4qo`

> **Do not use** aaPanel-era docs, Docker Compose image swap, or old password auth for this host.  
> Historical report `docs/audit/PBN-VPS-DEPLOYMENT-REPORT.md` describes the **previous** Docker+aaPanel layout and is **obsolete** for deploy operations.

---

## Architecture (current)

```
Internet → Cloudflare → Nginx (:443) → 127.0.0.1:3100 (pbn-cholink-web)
                                         └─ SSR → 127.0.0.1:7100 (pbn-cholink-api)
PostgreSQL + Redis: native on host (127.0.0.1)
```

| Unit | Role | Working directory / start |
|---|---|---|
| `pbn-cholink-api.service` | Fastify API | `/www/wwwroot/cholinktonghop.com/repo/apps/api` · `node src/app.js` |
| `pbn-cholink-web.service` | Next.js standalone | `node .../apps/web/.next/standalone/apps/web/server.js` |

Env files (secrets, mode `600`):

- `/etc/seo-ops/pbn-api.env`
- `/etc/seo-ops/pbn-web.env`

Source tree: `/www/wwwroot/cholinktonghop.com/repo` (no `.git` required).

Uploads / site meta: `/www/wwwroot/cholinktonghop.com/data`, `.env`, `secrets/`, `backups/`.

`UPLOAD_ROOT` in `/etc/seo-ops/pbn-api.env` must be the host path  
`/www/wwwroot/cholinktonghop.com/data/uploads` (not a Docker `/app/...` path).

---

## SSH (operator PC)

1. Private key at `%USERPROFILE%\.ssh\id_ed25519_seo_ops_pc` (never only via USB/RDP/1Password — never Drive).
2. `~/.ssh/config` host `seo-ops` (see handoff `ssh_config.seo-ops.pc`).
3. Test: `ssh -o BatchMode=yes seo-ops "hostname"` → `seo-ops-test-yoeb`.
4. Fail2ban is active — do **not** spray passwords.

---

## Deploy procedure (SEO / app code)

### 1. Backup

```bash
STAMP=$(date +%Y%m%d-%H%M%S)
B=/www/wwwroot/cholinktonghop.com/backups/seo-p0-$STAMP
mkdir -p "$B"/{env,nginx,build-meta}
cp -a /etc/systemd/system/pbn-cholink-*.service "$B/"
cp -a /etc/seo-ops/pbn-api.env /etc/seo-ops/pbn-web.env "$B/env/"
tar -C /www/wwwroot/cholinktonghop.com/repo --exclude=node_modules --exclude='apps/web/.next/cache' \
  -czf "$B/repo-src.tgz" apps/api/src apps/web/src
tar -C /www/wwwroot/cholinktonghop.com/repo/apps/web/.next -czf "$B/web-standalone.tgz" standalone
tar -C /www/wwwroot/cholinktonghop.com/repo/apps/web/.next -czf "$B/web-static.tgz" static
```

### 2. Sync source

Copy only the changed files into `/www/wwwroot/cholinktonghop.com/repo/...` (preserve Agent REST/MCP).

Required SEO P0 markers:

- API `rateLimit.js`: `parseAgentBearer` **and** `ssr:internal`
- Web `proxy.js`: strip `x-nodebbs-ssr`; MCP/OPS rewrites kept
- Web `lib/server/seo.js` + `applyCanonical` on public pages
- Root layout must **not** force `canonical: '/'`

Also ensure `apps/web/src/lib/auth-cookie.js` exists (build dependency).

### 3. `SSR_INTERNAL_SECRET`

Same value in **both** env files:

```bash
# generate once, append to both; never print
SECRET=$(openssl rand -hex 32)
# SSR_INTERNAL_SECRET=... in pbn-api.env and pbn-web.env
# optional: SSR_RATE_LIMIT_MAX=3000 on api only
```

### 4. Build web (on VPS)

```bash
set -a; source /etc/seo-ops/pbn-web.env; set +a
cd /www/wwwroot/cholinktonghop.com/repo/apps/web
NODE_ENV=production NODE_OPTIONS=--max-old-space-size=2048 ./node_modules/.bin/next build --turbopack
mkdir -p .next/standalone/apps/web/.next
ln -sfn "$(pwd)/.next/static" .next/standalone/apps/web/.next/static
cp -a public .next/standalone/apps/web/public
```

API is plain Node — no compile step beyond source sync.

### 5. Restart

```bash
systemctl restart pbn-cholink-api pbn-cholink-web
systemctl is-active pbn-cholink-api pbn-cholink-web
```

### 6. Acceptance checklist

| Check | Expect |
|---|---|
| `/about` canonical | `https://cholinktonghop.com/about` |
| `/topic/:id` canonical | `https://cholinktonghop.com/topic/:id` |
| Missing topic (public) | **HTTP 404** (not 500) |
| Crawl ~60 topics | HTTP 200, correct canonical, no noindex storm |
| `/too-many-requests` | HTTP 429 |
| Login/register | 200 + `/api/auth/me` 200 |
| `/api/agent/health` | 200 |
| `/api/agent/me` / `/mcp/agent` unauth | 401 |
| Agent with bearer | `/api/agent/me` 200; MCP initialize not 401 |

### 7. Rollback

```bash
B=/www/wwwroot/cholinktonghop.com/backups/<stamp>
systemctl stop pbn-cholink-web
tar -C /www/wwwroot/cholinktonghop.com/repo/apps/web/.next -xzf "$B/web-standalone.tgz"
tar -C /www/wwwroot/cholinktonghop.com/repo/apps/web/.next -xzf "$B/web-static.tgz"
# restore src + env from $B if needed
systemctl restart pbn-cholink-api pbn-cholink-web
```

---

## Proxy note (missing topic 404)

Behind Nginx, `request.nextUrl` can become `https://localhost:3100/...`. Rewriting that URL with TLS to an HTTP listener yields **public HTTP 500**. Internal rewrite must use plain HTTP loopback, e.g. `http://127.0.0.1:$PORT/not-found-render`.

---

## What not to do

- Do not `docker compose` / load `pbn-*:tag` images on this host for PBN.
- Do not flush Redis or migrate/reset the database for SEO hotfixes.
- Do not reuse aaPanel paths or old SSH passwords from pre-reinstall notes.
