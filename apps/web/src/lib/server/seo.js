import { getSiteInfo } from './layout.js';
export {
  buildEncodedPath,
  buildSitemapLoc,
  decodePathSegment,
  encodePathSegment,
} from '../seo-path.js';
import { encodePathSegment } from '../seo-path.js';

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
  const raw = String(pathname || '').replace(/^\/+/, '');
  const parts = raw ? raw.split('/').filter(Boolean).map((p) => encodePathSegment(p)) : [];
  const base = parts.length ? `/${parts.join('/')}` : '/';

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
  // Encode each path segment; keep query as-is if already built by buildCanonicalPath.
  const [pathPart, queryPart] = String(canonicalPath).split('?');
  const segments = pathPart.replace(/^\/+/, '').split('/').filter(Boolean);
  const encodedPath = segments.length
    ? `/${segments.map((s) => encodePathSegment(s)).join('/')}`
    : '/';
  const abs = `${origin}${encodedPath}`;
  return queryPart ? `${abs}?${queryPart}` : abs;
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
  // Drop markdown/list markers like "- " or "* " at line/item starts.
  text = text.replace(/(^|[\n\r]|[\s])[-*•]+\s+/g, '$1');
  text = text.replace(/\\n/gi, ' ');
  text = text.replace(/[\r\n\t\f\v]+/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  // Remove space before common punctuation.
  text = text.replace(/\s+([,.:;!?…])/g, '$1');
  text = text.replace(/\s+/g, ' ').trim();

  if (!text) return '';
  if (text.length <= maxLen) return text;

  const sliced = text.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:!?…\-–—|/]+$/u, '').trimEnd()}…`;
}

/**
 * Append " | site" only when short and title does not already end with the site name.
 * @param {string} title
 * @param {string} siteName
 * @param {number} [softMax=60]
 */
export function withSiteTitle(title, siteName, softMax = 60) {
  const raw = String(title || '').trim() || 'Untitled';
  const site = String(siteName || '').trim();
  if (!site) return raw;
  const siteSuffix = ` | ${site}`;
  if (raw === site || raw.endsWith(siteSuffix) || raw.endsWith(`| ${site}`)) {
    return raw;
  }
  const withSite = `${raw}${siteSuffix}`;
  if (withSite.length <= softMax) return withSite;
  return raw;
}

/**
 * Topic document title: "<title> | <site>" when short; absolute title only when long.
 * Avoids i18n suffix like " - Chi tiết chủ đề".
 * @param {string} topicTitle
 * @param {string} siteName
 * @param {number} [softMax=60]
 */
export function buildTopicDocumentTitle(topicTitle, siteName, softMax = 60) {
  const absolute = withSiteTitle(topicTitle, siteName, softMax);
  return { absolute };
}

/**
 * First image URL from markdown/HTML content, resolved against siteUrl when relative.
 * Prefer original /uploads/... over IPX transform URLs for OG.
 * @param {string} content
 * @param {string} [siteUrl]
 * @returns {string|null}
 */
export function extractFirstImageUrl(content, siteUrl = '') {
  const raw = String(content || '');
  const md = raw.match(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/);
  const html = raw.match(/<img[^>]+src=["']([^"']+)["']/i);
  let candidate = (md?.[1] || html?.[1] || '').trim();
  if (!candidate) return null;

  // Collapse IPX-style /uploads/<modifiers>/topics/... → /uploads/topics/...
  candidate = candidate.replace(
    /^(\/uploads\/)[^/]+\/((?:assets|avatars|topics|badges|items|frames|emojis)\/)/i,
    '$1$2',
  );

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
 * HEAD-check an image URL; treat non-2xx / network errors as missing.
 * @param {string} imageUrl
 * @param {number} [timeoutMs=2500]
 */
export async function imageUrlExists(imageUrl, timeoutMs = 2500) {
  if (!imageUrl) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(imageUrl, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal,
      cache: 'no-store',
    });
    if (res.ok) return true;
    // Some static servers reject HEAD — fall back to ranged GET.
    if (res.status === 405 || res.status === 501) {
      const getRes = await fetch(imageUrl, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        redirect: 'follow',
        signal: controller.signal,
        cache: 'no-store',
      });
      return getRes.ok || getRes.status === 206;
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Attach openGraph/twitter images.
 * When imageUrl is set but unreachable, fall back to site logo.
 * @param {object} metadata
 * @param {{ imageUrl?: string|null, siteUrl?: string, siteLogo?: string, alt?: string, verifyImage?: boolean }} opts
 */
export async function applyOgImage(metadata, opts = {}) {
  const siteUrl = opts.siteUrl || '';
  const fallback = resolveDefaultOgImage(siteUrl, opts.siteLogo);
  let imageUrl = opts.imageUrl || fallback;
  if (opts.verifyImage && opts.imageUrl) {
    const ok = await imageUrlExists(opts.imageUrl);
    if (!ok) imageUrl = fallback;
  }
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
