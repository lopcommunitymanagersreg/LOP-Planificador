import { hashToken, validToken, persistence, sessionDurationMs } from './persistence.mjs';

const callbackPath = '/api/auth/google/callback';
const browserCookie = '__Secure-lop_oidc';
const encode = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));
export const cookie = (name, value, age, path = '/') => `${name}=${value}; Path=${path}; Max-Age=${age}; Secure; HttpOnly; SameSite=Lax`;
export function readCookie(request, name) {
  const parts = (request.headers.get('Cookie') || '').split(';').map(x => x.trim()).filter(x => x.startsWith(`${name}=`));
  const value = parts.length === 1 ? parts[0].slice(name.length + 1) : '';
  return validToken(value) ? value : null;
}
export function googleConfig(env, origin) {
  try {
    const redirect = new URL(env.GOOGLE_REDIRECT_URI);
    return Boolean(env.DB && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      && redirect.protocol === 'https:' && redirect.origin === origin && redirect.pathname === callbackPath
      && !redirect.search && !redirect.hash && !redirect.username && !redirect.password);
  } catch { return false; }
}
const redirect = (location, cookies = []) => {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 302, headers });
};
const decode = (value) => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid JWT');
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
};
class GoogleFlowError extends Error {
  constructor(code) { super(code); this.code = code; }
}
async function providerJson(url, options = {}) {
  const tokenRequest = url === 'https://oauth2.googleapis.com/token';
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 20000);
  try {
    let response;
    try {
      response = await fetch(url, { ...options, redirect: 'manual', signal: controller.signal });
    } catch {
      throw new GoogleFlowError(tokenRequest
        ? (timedOut ? 'google-token-timeout' : 'google-token-transport')
        : 'google-keys-error');
    }
    if (!response.ok) {
      if (tokenRequest) {
        let providerError;
        try { providerError = (await response.json()).error; } catch {}
        if (['invalid_client','unauthorized_client','deleted_client'].includes(providerError)) throw new GoogleFlowError('google-config-error');
        if (providerError === 'invalid_grant') throw new GoogleFlowError('google-grant-error');
        if (['invalid_request','unsupported_grant_type','invalid_scope','redirect_uri_mismatch'].includes(providerError)) throw new GoogleFlowError('google-request-error');
        const status = response.status;
        throw new GoogleFlowError(Number.isInteger(status) && status >= 300 && status <= 599
          ? 'google-token-http-' + status : 'google-token-error');
      }
      throw new GoogleFlowError('google-keys-error');
    }
    try {
      const result = await response.json();
      if (!result || typeof result !== 'object' || (tokenRequest && typeof result.id_token !== 'string')) {
        throw new GoogleFlowError(tokenRequest ? 'google-token-format' : 'google-keys-error');
      }
      return result;
    } catch (error) {
      if (error instanceof GoogleFlowError) throw error;
      throw new GoogleFlowError(tokenRequest
        ? (timedOut ? 'google-token-timeout' : 'google-token-format') : 'google-keys-error');
    }
  } finally {
    clearTimeout(timeout);
  }
}
export async function verifyIdToken(token, audience, nonce, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 20000) throw new Error('Invalid JWT');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Invalid JWT');
  const header = JSON.parse(new TextDecoder().decode(decode(parts[0])));
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.crit) throw new Error('Invalid JWT header');
  let jwks;
  try { jwks = await providerJson('https://www.googleapis.com/oauth2/v3/certs'); }
  catch { throw new GoogleFlowError('google-keys-error'); }
  const keys = jwks.keys?.filter(key => key.kid === header.kid && key.kty === 'RSA'
    && (!key.use || key.use === 'sig') && (!key.alg || key.alg === 'RS256'));
  if (keys?.length !== 1) throw new GoogleFlowError('google-keys-error');
  const key = await crypto.subtle.importKey('jwk', keys[0], { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`))) throw new Error('Invalid signature');
  const claims = JSON.parse(new TextDecoder().decode(decode(parts[1])));
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss)
    || !audiences.length || !audiences.every(a => typeof a === 'string') || !audiences.includes(audience)
    || (audiences.length > 1 && claims.azp !== audience) || (claims.azp !== undefined && claims.azp !== audience)
    || !Number.isFinite(claims.exp) || claims.exp <= now / 1000
    || !Number.isFinite(claims.iat) || claims.iat > now / 1000 + 60 || claims.iat >= claims.exp
    || (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now / 1000))
    || typeof claims.sub !== 'string' || !claims.sub.trim() || claims.sub.length > 255
    || claims.nonce !== nonce || !validToken(nonce)) throw new Error('Invalid claims');
  return claims;
}
export async function beginGoogle(request, env) {
  const state = random(), browser = random(), verifier = random(), nonce = random();
  const now = Date.now();
  await env.DB.prepare('DELETE FROM google_oidc_transactions WHERE expires_at <= ?').bind(now).run();
  await env.DB.prepare('INSERT INTO google_oidc_transactions (state_hash, browser_hash, verifier, nonce, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await hashToken(state), await hashToken(browser), verifier, nonce, now + 600000).run();
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: 'code', scope: 'openid email profile', access_type: 'online', prompt: 'select_account',
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
  return redirect(url.href, [cookie(browserCookie, browser, 600, callbackPath)]);
}
export async function googleCallback(request, env) {
  const clear = cookie(browserCookie, '', 0, callbackPath);
  let step = 'google-state-error';
  try {
    const params = new URL(request.url).searchParams;
    const state = params.get('state'), browser = readCookie(request, browserCookie);
    if (!validToken(state) || !browser || params.getAll('state').length !== 1) throw new Error('Invalid state');
    step = 'google-transaction-error';
    // DELETE RETURNING makes consumption atomic, including concurrent callbacks.
    const transaction = await env.DB.prepare(`DELETE FROM google_oidc_transactions
      WHERE state_hash = ? AND browser_hash = ? AND expires_at > ? RETURNING verifier, nonce`)
      .bind(await hashToken(state), await hashToken(browser), Date.now()).first();
    if (!transaction) throw new GoogleFlowError('google-state-error');
    if (params.get('error') === 'access_denied') throw new GoogleFlowError('google-cancelled');
    if (params.has('error') || params.getAll('code').length !== 1 || !params.get('code') || params.get('code').length > 4096) throw new GoogleFlowError('google-request-error');
    if (!validToken(transaction.verifier) || !validToken(transaction.nonce)) throw new GoogleFlowError('google-transaction-error');
    step = 'google-token-error';
    // A serialized form body, not an object, is sent to Google's HTTPS endpoint.
    const form = new URLSearchParams({ code: params.get('code'), client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: env.GOOGLE_REDIRECT_URI,
      grant_type: 'authorization_code', code_verifier: transaction.verifier }).toString();
    const tokens = await providerJson('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
      body: form,
    });
    step = 'google-identity-error';
    const claims = await verifyIdToken(tokens.id_token, env.GOOGLE_CLIENT_ID, transaction.nonce);
    // Restore the original Express sign-in/registration behavior, but trust
    // only Google's verified, cryptographically authenticated identity.
    if (claims.email_verified !== true || typeof claims.email !== 'string' ||
        claims.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)) {
      return redirect('/?auth=google-unverified', [clear]);
    }
    step = 'google-account-error';
    const email = claims.email.toLowerCase();
    const linked = () => env.DB.prepare('SELECT id, email_verified FROM users WHERE google_sub = ?').bind(claims.sub).first();
    let user = await linked();
    if (!user) {
      // Never attach Google to an existing account based on email alone.
      const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').bind(email).first();
      if (existing) return redirect('/?auth=google-link-required', [clear]);
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      const name = typeof claims.name === 'string' && claims.name.trim()
        ? claims.name.trim().slice(0, 80) : email;
      let picture = null;
      if (typeof claims.picture === 'string' && claims.picture.length <= 2048) {
        try {
          const url = new URL(claims.picture);
          if (url.protocol === 'https:' && !url.username && !url.password &&
              (url.hostname === 'googleusercontent.com' || url.hostname.endsWith('.googleusercontent.com'))) picture = url.href;
        } catch {}
      }
      // Google-only accounts have no chosen password. auth-recovery rejects
      // the explicit marker as a password hash; it may only be replaced by a
      // separately completed, verified password recovery. Do not run scrypt
      // to manufacture a password the user never requested.
      await env.DB.prepare(`INSERT INTO users
        (id, name, email, password_hash, email_verified, google_sub, google_picture)
        VALUES (?, ?, ?, ?, 1, ?, ?) ON CONFLICT DO NOTHING`)
        .bind(id, name, email, 'google-only:v1', claims.sub, picture).run();
      // Unique email/id/google_sub constraints prevent duplicate or conflicting
      // accounts even if two Google callbacks run at the same time.
      user = await linked();
      if (!user) return redirect('/?auth=google-link-required', [clear]);
    }
    if (Number(user.email_verified) !== 1) return redirect('/?auth=google-conflict', [clear]);
    step = 'google-session-error';
    const store = persistence(env.DB);
    const oldToken = readCookie(request, 'lop_session');
    if (oldToken) await store.revokeSession(oldToken);
    const session = await store.createSession(user.id);
    return redirect('/', [clear, cookie('lop_session', session.token, sessionDurationMs / 1000)]);
  } catch (error) {
    // Report only fixed diagnostic identifiers, never provider text, tokens, or identifiers.
    const reason = error instanceof GoogleFlowError ? error.code : step;
    console.warn('LOP OIDC:', reason);
    return redirect('/?auth=' + reason, [clear]);
  }
}
