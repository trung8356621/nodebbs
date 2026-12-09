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

/**
 * Strip markdown/HTML/URLs/newlines for meta description; word-boundary trim.
 * @param {string} content
 * @param {number} [maxLen=155]
 */
export function buildMetaDescription(content, maxLen = 155) {
  let text = String(content || '');
  text = text.replace(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, ' ');
  text = text.replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, '$1');
  text = text.replace(/https?:\/\/[^\s<>"'`]+/gi, ' ');
  text = text.replace(/www\.[^\s<>"'`]+/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/`[^`]*`/g, ' ');
  text = text.replace(/[#*_>~]+/g, ' ');
  text = text.replace(/\\n/gi, ' ');
  text = text.replace(/[\r\n\t\f\v]+/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();

  if (!text) return '';
  if (text.length <= maxLen) return text;

  const sliced = text.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:!?…\-–—|/]+$/u, '').trimEnd()}…`;
}

/**
 * Topic document title: "<title> | <site>" when short; absolute title only when long.
 * Avoids i18n suffix like " - Chi tiết chủ đề".
 * @param {string} topicTitle
 * @param {string} siteName
 * @param {number} [softMax=60]
 */
export function buildTopicDocumentTitle(topicTitle, siteName, softMax = 60) {
  const raw = String(topicTitle || '').trim() || 'Topic';
  const site = String(siteName || '').trim();
  if (!site) return { absolute: raw };
  const withSite = `${raw} | ${site}`;
  if (withSite.length <= softMax) {
    return { absolute: withSite };
  }
  return { absolute: raw };
}

/**
 * First image URL from markdown/HTML content, resolved against siteUrl when relative.
 * @param {string} content
 * @param {string} [siteUrl]
 * @returns {string|null}
 */
export function extractFirstImageUrl(content, siteUrl = '') {
  const raw = String(content || '');
  const md = raw.match(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/);
  const html = raw.match(/<img[^>]+src=["']([^"']+)["']/i);
  const candidate = (md?.[1] || html?.[1] || '').trim();
  if (!candidate) return null;
  if (/^https?:\/\//i.test(candidate)) return candidate;
  if (candidate.startsWith('//')) return `https:${candidate}`;
  const origin = String(siteUrl || '').replace(/\/+$/, '');
  if (!origin) return candidate.startsWith('/') ? candidate : null;
  if (candidate.startsWith('/')) return `${origin}${candidate}`;
  return `${origin}/${candidate.replace(/^\/+/, '')}`;
}

/**
 * Absolute default OG image (logo/banner).
 * @param {string} siteUrl
 * @param {string} [siteLogo]
 */
export function resolveDefaultOgImage(siteUrl, siteLogo = '/logo.svg') {
  const origin = String(siteUrl || '').replace(/\/+$/, '');
  const logo = String(siteLogo || '/logo.svg');
  if (/^https?:\/\//i.test(logo)) return logo;
  if (!origin) return logo.startsWith('/') ? logo : `/${logo}`;
  return `${origin}${logo.startsWith('/') ? logo : `/${logo}`}`;
}

/**
 * Attach openGraph/twitter images.
 * @param {object} metadata
 * @param {{ imageUrl?: string|null, siteUrl?: string, siteLogo?: string, alt?: string }} opts
 */
export function applyOgImage(metadata, opts = {}) {
  const siteUrl = opts.siteUrl || '';
  const imageUrl = opts.imageUrl || resolveDefaultOgImage(siteUrl, opts.siteLogo);
  if (!imageUrl) return metadata;
  const alt = opts.alt || '';
  metadata.openGraph = {
    ...(metadata.openGraph || {}),
    images: [{ url: imageUrl, alt }],
  };
  metadata.twitter = {
    ...(metadata.twitter || {}),
    card: 'summary_large_image',
    images: [imageUrl],
  };
  return metadata;
}

/**
 * Decode a path segment if it was already percent-encoded, then encode once.
 * Avoids lua-%25C4%2591ao when slug accidentally arrives pre-encoded.
 * @param {string} segment
 */
function encodePathSegment(segment) {
  const raw = String(segment || '').replace(/^\/+|\/+$/g, '');
  if (!raw) return '';
  let decoded = raw;
  try {
    // Only decode when it looks percent-encoded to keep literal "%" slugs stable.
    if (/%[0-9A-Fa-f]{2}/.test(raw)) {
      decoded = decodeURIComponent(raw);
    }
  } catch {
    decoded = raw;
  }
  return encodeURIComponent(decoded);
}

/**
 * Percent-encode each path segment for sitemap <loc> (ASCII-only).
 * @param {string} base
 * @param {...string} segments
 */
export function buildSitemapLoc(base, ...segments) {
  const origin = String(base || '').replace(/\/+$/, '');
  const path = segments
    .filter((s) => s !== undefined && s !== null && String(s).length > 0)
    .map((s) => encodePathSegment(s))
    .join('/');
  if (!path) return `${origin}/`;
  return `${origin}/${path}`;
}
