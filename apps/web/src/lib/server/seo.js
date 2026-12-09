import { getSiteInfo } from './layout.js';

/**
 * Public SEO helpers.
 *
 * Canonical / Open Graph URLs must come from configured site_url only —
 * never from Host / X-Forwarded-* (those are attacker-controlled).
 * If site_url is unset, omit absolute URL fields rather than guessing.
 */

/**
 * @param {string} pathname e.g. '/topic/1' or 'topic/1'
 * @param {{ page?: number, pageParam?: string, query?: Record<string, string|number|undefined|null> }} [opts]
 * @returns {string} path starting with `/`, with pagination query when page > 1
 */
export function buildCanonicalPath(pathname, opts = {}) {
  const pageParam = opts.pageParam || 'p';
  const page = Number(opts.page) || 1;
  const base = `/${String(pathname || '').replace(/^\/+/, '')}`.replace(/\/$/, '') || '/';

  const query = { ...(opts.query || {}) };
  if (page > 1) {
    query[pageParam] = String(page);
  } else {
    delete query[pageParam];
  }

  const qs = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');

  if (!qs) return base === '' ? '/' : base;
  return `${base === '' ? '/' : base}?${qs}`;
}

/**
 * @param {string} siteUrl absolute origin without trailing slash
 * @param {string} canonicalPath path from buildCanonicalPath
 */
export function toAbsoluteUrl(siteUrl, canonicalPath) {
  if (!siteUrl) return undefined;
  const origin = siteUrl.replace(/\/+$/, '');
  if (!canonicalPath || canonicalPath === '/') return `${origin}/`;
  return `${origin}${canonicalPath.startsWith('/') ? canonicalPath : `/${canonicalPath}`}`;
}

/**
 * Attach alternates.canonical + openGraph.url when site_url is configured.
 * Leaves robots / private-page policy to the caller.
 *
 * @param {object} metadata existing metadata object (mutated and returned)
 * @param {{ path: string, page?: number, pageParam?: string, query?: Record<string, string|number|undefined|null>, siteUrl?: string }} opts
 */
export async function applyCanonical(metadata, opts) {
  const siteUrl = opts.siteUrl ?? (await getSiteInfo()).siteUrl;
  if (!siteUrl) return metadata;

  const canonicalPath = buildCanonicalPath(opts.path, {
    page: opts.page,
    pageParam: opts.pageParam,
    query: opts.query,
  });
  const absolute = toAbsoluteUrl(siteUrl, canonicalPath);

  metadata.alternates = {
    ...(metadata.alternates || {}),
    canonical: canonicalPath,
  };

  metadata.openGraph = {
    ...(metadata.openGraph || {}),
    url: absolute,
  };

  return metadata;
}
