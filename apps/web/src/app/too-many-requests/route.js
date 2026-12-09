/**
 * Explicit HTML 429 endpoint (Retry-After when provided).
 * App Router RSC error boundaries cannot set non-500 statuses; API/clients
 * and operators can hit this route directly. SSR over-limit still surfaces
 * RateLimitView via error.js — see root-cause report.
 */
export async function GET(request) {
  const reset = request.nextUrl.searchParams.get('reset');
  let retryAfter = 60;
  if (reset) {
    const ms = new Date(reset).getTime() - Date.now();
    if (Number.isFinite(ms)) retryAfter = Math.max(1, Math.ceil(ms / 1000));
  }

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="robots" content="noindex, nofollow" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Too Many Requests</title>
</head>
<body>
  <main>
    <h1>429 Too Many Requests</h1>
    <p>请求过于频繁，请稍后再试。</p>
    <p>Retry after ${retryAfter} seconds.</p>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: 429,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Retry-After': String(retryAfter),
      'Cache-Control': 'no-store',
    },
  });
}
