import crypto from 'node:crypto';

const COOKIE_NAME = 'cc_session';

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function isLoopbackHost(hostHeader) {
  const host = String(hostHeader || '').toLowerCase().split(':')[0];
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
}

/**
 * Unified request authorization:
 *   - Supports Bearer token (`COMPANION_API_TOKEN`) for API/CLI clients
 *   - Supports same-origin localhost browser handshake (`/v1/local-auth` -> `/v1/local-auth/exchange`)
 *     issuing an HttpOnly SameSite=Strict session cookie
 *   - Every protected `/v1/*` route must call `authorizeRequest(req)`
 */
export function createAuthManager({ apiToken = '' } = {}) {
  const nonces = new Map();
  const sessions = new Map();

  function issueNonce(req) {
    if (!isLoopbackHost(req.headers.host)) {
      return { ok: false, status: 403, error: 'local-auth is restricted to loopback hosts' };
    }
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      return { ok: false, status: 403, error: 'cross-site handshake rejected' };
    }
    const nonce = crypto.randomBytes(24).toString('hex');
    nonces.set(nonce, Date.now() + 60_000);
    return { ok: true, nonce };
  }

  function exchangeNonce(req, nonce) {
    if (!isLoopbackHost(req.headers.host)) {
      return { ok: false, status: 403, error: 'local-auth is restricted to loopback hosts' };
    }
    const exp = nonces.get(String(nonce || ''));
    nonces.delete(String(nonce || ''));
    if (!exp || exp < Date.now()) {
      return { ok: false, status: 401, error: 'invalid or expired nonce' };
    }
    const sid = crypto.randomBytes(32).toString('hex');
    sessions.set(sid, Date.now() + 24 * 3600_000);
    return {
      ok: true,
      cookie: `${COOKIE_NAME}=${sid}; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400`,
    };
  }

  function authorizeRequest(req) {
    const authHeader = String(req.headers.authorization || '');
    if (apiToken && authHeader.startsWith('Bearer ')) {
      const provided = authHeader.slice(7).trim();
      const a = Buffer.from(provided);
      const b = Buffer.from(apiToken);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return { ok: true, method: 'bearer' };
      }
    }

    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies[COOKIE_NAME];
    if (sid) {
      const exp = sessions.get(sid);
      if (exp && exp > Date.now()) {
        return { ok: true, method: 'session' };
      }
      sessions.delete(sid);
    }

    return { ok: false, status: 401, error: 'unauthorized' };
  }

  return { issueNonce, exchangeNonce, authorizeRequest };
}
