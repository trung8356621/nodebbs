import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const KEY_ID_BYTES = 12;
const SECRET_BYTES = 32;

/**
 * SHA-256 hex digest of a string.
 * @param {string} value
 * @returns {string}
 */
export function hashSecret(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/**
 * Constant-time comparison of equal-length UTF-8 strings.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function constantTimeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * Generate a one-time plaintext Agent API token.
 * Format: pbn_agent_<keyId>.<secret>
 * @returns {{ keyId: string, token: string, secretHash: string }}
 */
export function generateAgentToken() {
  const keyId = randomBytes(KEY_ID_BYTES).toString('base64url');
  const secret = randomBytes(SECRET_BYTES).toString('base64url');
  const token = `pbn_agent_${keyId}.${secret}`;
  return {
    keyId,
    token,
    secretHash: hashSecret(token),
  };
}

/**
 * Parse Agent credential from Authorization Bearer header or X-Agent-Token header.
 * @param {string|null|undefined} authorization
 * @param {string|null|undefined} xAgentToken
 * @returns {{ keyId: string, token: string } | null}
 */
export function parseAgentBearer(authorization, xAgentToken) {
  let rawToken = null;
  if (authorization) {
    const match = /^Bearer\s+(\S+)$/i.exec(String(authorization).trim());
    if (match) rawToken = match[1];
  }
  if (!rawToken && xAgentToken) {
    rawToken = String(xAgentToken).trim();
  }
  if (!rawToken) return null;

  const parts = /^pbn_agent_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(rawToken);
  if (!parts) return null;
  return { keyId: parts[1], token: rawToken };
}

/**
 * Deterministic SHA-256 hash of a JSON-serializable payload for idempotency checks.
 * @param {unknown} payload
 * @returns {string}
 */
export function hashPayload(payload) {
  const canonical = stableStringify(payload ?? {});
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}
