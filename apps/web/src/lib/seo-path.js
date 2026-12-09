/**
 * Client/server-safe path encoding helpers for SEO hrefs and sitemap locs.
 * Keep this module free of next/headers and other server-only imports.
 */

/**
 * Decode a path/query segment if it was already percent-encoded.
 * @param {string} segment
 */
export function decodePathSegment(segment) {
  const raw = String(segment ?? '');
  if (!raw) return '';
  try {
    if (/%[0-9A-Fa-f]{2}/.test(raw)) {
      return decodeURIComponent(raw);
    }
  } catch {
    return raw;
  }
  return raw;
}

/**
 * Decode once (if needed), then encodeURIComponent.
 * @param {string} segment
 */
export function encodePathSegment(segment) {
  const decoded = decodePathSegment(String(segment || '').replace(/^\/+|\/+$/g, ''));
  if (!decoded) return '';
  return encodeURIComponent(decoded);
}

/**
 * Build an internal path with each segment percent-encoded.
 * @param {...string} segments
 */
export function buildEncodedPath(...segments) {
  const path = segments
    .filter((s) => s !== undefined && s !== null && String(s).length > 0)
    .map((s) => encodePathSegment(s))
    .join('/');
  return path ? `/${path}` : '/';
}

/**
 * Percent-encode each path segment for absolute sitemap <loc> URLs.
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
