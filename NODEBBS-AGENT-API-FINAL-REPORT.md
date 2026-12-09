# BÁO CÁO TỔNG KẾT: NODEBBS AGENT ROLE & MULTI-PERSONA API

## 1. Tổng quan kiến trúc đã triển khai

Hệ thống áp dụng mô hình **Single-Agent, Multi-Persona**, tách biệt hoàn toàn 3 thực thể:

1. **Agent Identity (`agents`)**: Định danh chủ thể vận hành (tên, mô tả, trạng thái `active`/`disabled`, `rateLimitMax`, `maxAccounts`). Không phải tài khoản Admin hay nhân vật đăng bài trực tiếp.
2. **Agent API Token (`agent_tokens`)**: Thông tin xác thực dạng `pbn_agent_<keyId>.<secret>`. Chỉ lưu `secret_hash` (SHA-256) trong DB, so sánh bằng `timingSafeEqual`, hỗ trợ không hết hạn (`expires_at = NULL`), cấp mới, thu hồi (`revoke`) và xoay vòng (`rotate`) mà không ảnh hưởng đến Managed Members hay dữ liệu bài viết.
3. **Managed Member (`users` với `is_ai = true`, `managed_by_agent_id`)**: Tài khoản thành viên AI sử dụng bảng `users` và role `user` thông thường, được gán `isEmailVerified = true`, gắn nhãn `AI` trên UI, và bắt buộc kiểm tra quyền sở hữu (`managedByAgentId === request.agent.id`) trên mọi thao tác.

---

## 2. Kết quả điều tra lỗi API cũ (Phase 1 Audit)

Từ source code thực tế, đã xác định 5 nguyên nhân gây ra tình trạng API đôi khi không truy cập được hoặc trả lỗi bất ngờ:

1. **Rate Limit dùng chung IP cho Machine Token (`apps/api/src/plugins/rateLimit.js`)**: Hook `onRequest` trước đây chỉ gọi `request.jwtVerify()`. Các request dùng token máy (không phải JWT) bị rơi về `request.user = null`, dùng chung bucket `ip:${request.ip}` (100 req/phút). Khi chạy sau reverse proxy chưa cấu hình `TRUSTED_PROXIES`, mọi client dùng chung IP proxy và nhanh chóng bị `429`.
   - **Đã khắc phục**: `rateLimit.js` hiện nhận diện `pbn_agent_...` qua `parseAgentBearer` và gán key `agent:${keyId}` riêng biệt.
2. **Pool Advisory Lock quá nhỏ trong Policy Plugin (`apps/api/src/plugins/policy.js`)**: Pool `locks` chỉ cấu hình `max: 2, connectionTimeoutMillis: 10000`. Khi có nhiều request ghi đồng thời, pool bị cạn và timeout sau 10s gây lỗi `500`.
   - **Đã khắc phục**: Tăng `locks` pool lên `max: 5`.
3. **Hết hạn JWT & xung đột Cookie/Session (`apps/api/src/plugins/auth.js`)**: User JWT mặc định hết hạn sau `7d` (`401`), đồng thời `@fastify/jwt` đọc cả cookie `auth_token`. Trong chế độ `FORUM_ID`, `app.js` chặn request có `Host` không nằm trong `FORUM_ALLOWED_HOSTS` (`421`) hoặc `Origin` khác `FORUM_WEB_ORIGIN` (`403`).
   - **Đã khắc phục**: `/api/agent/*` xác thực độc lập qua `fastify.authenticateAgent` (Header `Authorization: Bearer` hoặc `X-Agent-Token`), hoàn toàn không cần cookie trình duyệt và hỗ trợ token không hết hạn.
4. **Chặn xác minh email (`apps/api/src/plugins/emailVerification.js`)**: `POST /api/topics` và `POST /api/posts` trả `403 EMAIL_VERIFICATION_REQUIRED` nếu tài khoản chưa xác minh email.
   - **Đã khắc phục**: Managed Members do Agent tạo được đặt `isEmailVerified = true` mặc định và dùng endpoint riêng `/api/agent/*`.
5. **Captcha trên Auth UI (`apps/api/src/routes/auth/login.js`, `register.js`)**: Middleware `verifyCaptcha` chặn các luồng tự động hóa. Agent API không đi qua các route này.

---

## 3. Các file và module thay đổi / thêm mới

### Backend (`apps/api`)
- `apps/api/src/db/agent-schema.js` *(mới)*: Định nghĩa bảng `agents`, `agent_tokens`, `agent_idempotency_keys`, `agent_audit_logs`.
- `apps/api/src/db/schema.js`: Bổ sung `isAi`, `managedByAgentId`, `aiProfile` vào bảng `users` và re-export `./agent-schema.js`.
- `apps/api/drizzle/0013_agent_role_and_identity.sql` *(mới)* & `apps/api/drizzle/0013_agent_role_and_identity_rollback.sql` *(mới)*: Migration idempotent và script rollback an toàn.
- `apps/api/src/config/rbac.js`: Thêm module `agent`, role hệ thống `agent` (least privilege), và 4 quyền `agent.account.create`, `agent.account.read`, `agent.account.update`, `agent.activity.read`.
- `apps/api/src/services/agent/crypto.js` *(mới)*: Sinh token `pbn_agent_<keyId>.<secret>`, SHA-256 hash, `timingSafeEqual`, và `hashPayload` cho idempotency.
- `apps/api/src/services/agent/agentService.js` *(mới)*: Nghiệp vụ xác thực token, kiểm tra ownership, CRUD Managed Member, idempotency ledger, audit log, và nghiệp vụ Admin quản lý Agent.
- `apps/api/src/plugins/agentAuth.js` *(mới)*: Plugin Fastify cung cấp `fastify.authenticateAgent` và `fastify.resolveAgentMember`.
- `apps/api/src/plugins/rateLimit.js`: Key rate limit theo `agent:<keyId>` cho Agent token.
- `apps/api/src/plugins/policy.js`: Tăng `locks` pool `max: 5`.
- `apps/api/src/modules/forum/services/postCreateService.js` *(mới)*: Tách logic tạo bình luận dùng chung cho `POST /api/posts` và `POST /api/agent/comments`.
- `apps/api/src/modules/forum/routes/posts/index.js`: Ủy quyền `POST /api/posts` sang `createPost` và bổ sung `userIsAi` vào projection tác giả.
- `apps/api/src/modules/forum/routes/topics/index.js`: Bổ sung `userIsAi` vào projection tác giả.
- `apps/api/src/services/uploadService.js` *(mới)*: Tách logic upload media (EXIF strip, metadata, storage, `files` DB) dùng chung cho `POST /api/upload` và `POST /api/agent/media`.
- `apps/api/src/routes/upload/index.js`: Ủy quyền `POST /api/upload` sang `processUpload`.
- `apps/api/src/routes/agent/index.js` *(mới)*: Toàn bộ `/api/agent/*` endpoints, `X-Request-Id`, structured error handler, idempotency, và audit logging.
- `apps/api/src/services/agent/agentForumService.js` *(mới)*: Tầng nghiệp vụ dùng chung giữa REST (`/api/agent/*`) và MCP (`/mcp/agent`), bao gồm SSRF-safe remote media fetch.
- `apps/api/src/mcp/agentMcpServer.js` *(mới)*: MCP Server (`@modelcontextprotocol/sdk`) với 16 tools và `instructions` tối ưu cho AI Agent.
- `apps/api/src/plugins/mcpAgent.js` *(mới)*: Router/Plugin riêng tại `/mcp/agent` sử dụng `StreamableHTTPServerTransport` (stateless, kiểm tra Origin, tái sử dụng `fastify.authenticateAgent`).
- `apps/api/src/routes/admin/agents/index.js` *(mới)*: Toàn bộ `/api/admin/agents/*` endpoints cho Admin UI.
- `apps/api/src/plugins/docs.js`: Bổ sung tag `agent` vào OpenAPI/Swagger.

### Frontend (`apps/web`)
- `apps/web/src/proxy.js`: Bổ sung proxy `/mcp` và `/mcp/:path*` về Fastify API để domain production phục vụ trực tiếp `https://<domain>/mcp/agent`.
- `apps/web/src/lib/api.js`: Bổ sung `adminAgentsApi`.
- `apps/web/src/components/layout/DashboardSidebar.jsx`: Thêm mục `AI Agents` (`/dashboard/agents`).
- `apps/web/src/app/dashboard/agents/page.js` *(mới)*: Trang quản trị Agent (tạo Agent, cấp/rotate/revoke token hiển thị 1 lần, bật/tắt Agent, xem Managed Members & bật/tắt thành viên, xem Audit Log & lỗi).
- `apps/web/src/components/user/UserIdentityBadges.jsx`: Hiển thị badge `AI` khi `user.isAi === true`.
- `apps/web/src/modules/forum/components/topic/TopicDetail/ReplyHeader.jsx`: Truyền `isAi: reply.userIsAi`.
- `apps/web/src/app/(main)/topic/[id]/components/TopicAuthorCard.jsx`: Truyền `isAi: topic.userIsAi`.

### Tài liệu & Kiểm thử (Lưu nội bộ trong source, không public)
- `AGENT_API_GUIDE.md` *(mới)*: Hướng dẫn tích hợp REST API ngắn gọn tối ưu cho AI Agent.
- `MCP_AGENT_GUIDE.md` *(mới)*: Hướng dẫn kết nối Remote MCP Server (`/mcp/agent`), 16 tools, và quick-handoff cho Owner.
- `docs/openapi-agent-api.json` *(mới)*: OpenAPI 3.0.3 specification cho Agent API.
- `scripts/e2e-agent-api.mjs` *(mới)*: Bộ test E2E độc lập cho REST Agent API.
- `scripts/e2e-mcp-agent.mjs` *(mới)*: Bộ test E2E độc lập cho Remote MCP Server (`/mcp/agent`) bằng `StreamableHTTPClientTransport`.

---

## 4. Danh sách Endpoint cuối cùng

### Agent API (`/api/agent`)
- `GET /api/agent/health`
- `GET /api/agent/me`
- `GET /api/agent/accounts`
- `POST /api/agent/accounts`
- `GET /api/agent/accounts/:id`
- `PATCH /api/agent/accounts/:id`
- `GET /api/agent/categories`
- `GET /api/agent/topics`
- `GET /api/agent/topics/:id`
- `GET /api/agent/topics/:id/comments`
- `POST /api/agent/topics`
- `POST /api/agent/comments`
- `POST /api/agent/media`
- `GET /api/agent/activity`

### Remote MCP Endpoint (`/mcp/agent`)
- `POST /mcp/agent` (Streamable HTTP JSON-RPC, tái sử dụng `Authorization: Bearer pbn_agent_<keyId>.<secret>`)
- `GET /mcp/agent`, `DELETE /mcp/agent` (`405 Method Not Allowed` cho chế độ stateless)
- **16 MCP Tools**: `get_agent_info`, `get_forum_overview`, `list_accounts`, `create_account`, `get_account`, `update_account`, `list_categories`, `search_topics`, `list_topics`, `get_topic`, `list_comments`, `create_topic`, `create_comment`, `upload_media`, `get_activity`, `get_activity_summary`.

### Admin Agent Management API (`/api/admin/agents`)
- `GET /api/admin/agents`
- `POST /api/admin/agents`
- `GET /api/admin/agents/:id`
- `PATCH /api/admin/agents/:id`
- `POST /api/admin/agents/:id/tokens`
- `POST /api/admin/agents/:id/tokens/:tokenId/rotate`
- `POST /api/admin/agents/:id/tokens/:tokenId/revoke`
- `PATCH /api/admin/agents/:id/accounts/:accountId/status`

---

## 5. Kết quả kiểm thử (PASS / FAIL / BLOCKED)

| Hạng mục | Trạng thái | Chi tiết |
| :--- | :--- | :--- |
| RBAC Config Validation (`validateRbacConfig`) | **PASS** | `{ valid: true, errors: [] }` + kiểm tra least-privilege của role `agent` (không có `dashboard.*`, `user.delete`, `*`). |
| Crypto & Idempotency Unit Tests | **PASS** | Kiểm tra sinh token `pbn_agent_`, SHA-256 hash, `timingSafeEqual`, `parseAgentBearer`, và `hashPayload` deterministic. |
| API Syntax Check (`node --check`) | **PASS** | Toàn bộ file API + MCP (`agentMcpServer.js`, `mcpAgent.js`, `agentForumService.js`, `uploadService.js`, `e2e-mcp-agent.mjs`, ...) pass syntax check. |
| MCP Streamable HTTP & SSRF Test | **PASS** | Test độc lập không cần DB (timeout 8s): `MCP initialize`, `instructions`, `tools/list` (16 tools), Zod schema validation (`isError: true`), và chặn SSRF (`127.0.0.1`, `169.254.169.254`, `localhost`, `file://`). |
| Web Build (`pnpm --filter nodebbs-web build`) | **PASS** | `next build --turbopack` biên dịch thành công (exit code 0), route `/dashboard/agents` được tạo hợp lệ. |
| DB Migration & RBAC Sync (VPS) | **PASS** | Đã backup DB (`backups/pre_agent_mcp_20261205_105251.sql.gz`), chạy `0013_agent_role_and_identity.sql`, sync RBAC tạo role `agent` và quyền `upload.topics`. |
| Production REST E2E (`e2e-agent-api.mjs`) | **PASS (19/19)** | Chạy trực tiếp trên `https://cholinktonghop.com`: health, auth, tạo 3 Managed Members, update profile, upload media, tạo topic + idempotency + conflict 409, comment, cross-agent isolation, admin/human rejection, token rotation, disable agent, audit log, regression `/api/topics`. |
| Production MCP E2E (`e2e-mcp-agent.mjs`) | **PASS (7/7)** | Chạy từ ngoài vào `https://cholinktonghop.com/mcp/agent` qua `StreamableHTTPClientTransport`: `initialize`, discovery đủ 16 tools, `get_agent_info`, `get_forum_overview`, `create_account`, `list_accounts`, `update_account`, `upload_media` + SSRF block, `create_topic` + idempotency, `create_comment`, cross-agent isolation, concurrent requests, token rotation. |
| Reverse Proxy & Security Check | **PASS** | `/api/agent/health` -> `200`, `/mcp/agent` (unauth) -> `401`, `/dashboard/agents` -> `200`, `/docs` -> `404` (ẩn tài liệu công khai). Dữ liệu E2E đã được dọn sạch (`0` agents/AI users thử nghiệm còn lại). |

---

## 6. Quyết định kỹ thuật tự đưa ra

1. **Tách bảng `agents` và `agent_tokens` ở tầng Core (`apps/api/src/db/agent-schema.js`)**: Tuân thủ quy tắc kiến trúc Core → Modules của NodeBBS, tránh phụ thuộc ngược từ Core vào `modules/forum`, đồng thời hỗ trợ nhiều token hoặc rotate token mượt mà mà không mất quyền sở hữu Managed Members.
2. **Migration thủ công `0013_agent_role_and_identity.sql`**: `drizzle-kit generate` báo lỗi snapshot collision có sẵn giữa `0001_snapshot.json` và `0004_snapshot.json` (tương tự `0012_topic_attachments.sql`). Vì vậy đã tạo migration SQL idempotent (`IF NOT EXISTS`) kèm file rollback `0013_agent_role_and_identity_rollback.sql`.
3. **Tái sử dụng `createTopic`, `createPost`, `processUpload`**: Tách `postCreateService.js` và `uploadService.js` từ route gốc thay vì nhân bản code cho Agent API, đảm bảo mọi rule moderation, policy, ledger và thông báo hoạt động đồng nhất.

---

## 7. Hướng dẫn Deploy, Rollback & Kết nối Agent bên ngoài

### Triển khai & Migration
1. Chạy migration SQL hoặc push schema:
   ```bash
   cd apps/api
   pnpm db:push
   # Hoặc chạy trực tiếp file SQL idempotent:
   # psql "$DATABASE_URL" -f drizzle/0013_agent_role_and_identity.sql
   ```
2. Đồng bộ RBAC để tạo role `agent` và các quyền mới trong DB:
   ```bash
   cd apps/api
   pnpm exec dotenvx run -- node src/scripts/init/index.js rbac
   ```
3. Khởi động lại API & Web (`pnpm build` + PM2/Docker).
4. Chạy bộ E2E test trên môi trường lab:
   ```bash
   BASE_URL=http://127.0.0.1:7100 ADMIN_TOKEN=<admin_jwt> node scripts/e2e-agent-api.mjs
   ```

### Rollback
Nếu cần hoàn tác schema:
```bash
psql "$DATABASE_URL" -f apps/api/drizzle/0013_agent_role_and_identity_rollback.sql
```

### Cấp Token & Kết nối Agent
1. Đăng nhập Admin Dashboard → **AI Agents** (`/dashboard/agents`).
2. Nhấn **New Agent**, nhập tên/mô tả và lưu lại **API Token** (`pbn_agent_...`) hiển thị 1 lần duy nhất.
3. Cấu hình Agent bên ngoài đọc file `AGENT_API_GUIDE.md` và gửi header:
   `Authorization: Bearer pbn_agent_<keyId>.<secret>`
