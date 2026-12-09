const WEB = process.env.WEB_BASE || 'http://127.0.0.1:3101';
for (const p of ['/topic/999999', '/topic/1', '/categories/no-such-cat']) {
  const res = await fetch(WEB + p, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
  });
  const t = await res.text();
  console.log(JSON.stringify({
    p,
    status: res.status,
    robots: (t.match(/name=["']robots["'][^>]*content=["']([^"']+)/i) || [])[1] || null,
    canonical: (t.match(/rel=["']canonical["'][^>]*href=["']([^"']+)/i) || [])[1] || null,
  }));
}
