const paths = ['/', '/about', '/topic/1', '/topic/2', '/categories/general', '/tags/seo', '/topic/1?p=2', '/?p=2'];
for (const p of paths) {
  const r = await fetch('http://127.0.0.1:3100' + p);
  const t = await r.text();
  const links = [...t.matchAll(/<link[^>]+rel=["']canonical["'][^>]*>/gi)].map((m) => m[0]);
  const hrefs = links.map((l) => (l.match(/href=["']([^"']+)["']/i) || [])[1]);
  const robots = (t.match(/name=["']robots["'][^>]*content=["']([^"']+)["']/i) ||
    t.match(/content=["']([^"']+)["'][^>]*name=["']robots["']/i) || [])[1];
  const og = (t.match(/property=["']og:url["'][^>]*content=["']([^"']+)["']/i) ||
    t.match(/content=["']([^"']+)["'][^>]*property=["']og:url["']/i) || [])[1];
  console.log(JSON.stringify({ status: r.status, p, canonicals: hrefs, og, robots: robots || null }));
}
