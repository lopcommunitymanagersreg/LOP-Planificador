import { persistence } from './persistence.mjs';
import { consumptionSnapshot } from './consumption.mjs';
import { internalCounters, measuredDB } from './internal-consumption.mjs';
import { mediaApi } from './media.mjs';
import { beginGoogle, googleCallback, googleConfig, readCookie, cookie } from './google-oidc.mjs';
import { accountAccess, authAvailability } from './auth-recovery.mjs';

const json = (payload, status = 200, headers = {}) => new Response(JSON.stringify(payload), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  },
});

function sessionToken(request) {
  const cookies = (request.headers.get('Cookie') || '').split(';')
    .map((part) => part.trim()).filter((part) => part.split('=', 1)[0] === 'lop_session');
  // Rechazar duplicados y tokens malformados; nunca autenticar por presencia.
  if (cookies.length !== 1) return null;
  const token = cookies[0].slice('lop_session='.length);
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
}

async function session(request, env) {
  const token = sessionToken(request);
  if (!token) return json({ error: 'Inicia sesión para continuar.' }, 401);
  if (!env.DB) return json({ error: 'Base de datos no disponible.' }, 503);
  const user = await persistence(env.DB).sessionUser(token);
  if (!user) return json({ error: 'La sesión venció. Inicia sesión nuevamente.' }, 401);
  return json({ user: { id: user.id, name: user.name, email: user.email, image: user.image } });
}

export default {
  async fetch(request, env) {
    const originalDB = env.DB;
    if (originalDB) {
      internalCounters(originalDB).requests++;
      env = { ...env, DB: measuredDB(originalDB) };
    }
    const url = new URL(request.url);
    if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }
    try {
      const origin = request.headers.get('Origin');
      // Google returns through a cross-site top-level GET; state and browser
      // binding authenticate this exception, never other API requests.
      if (url.pathname === '/api/auth/google/callback') {
        if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405, { Allow: 'GET' });
        if (!googleConfig(env, url.origin)) return json({ error: 'Google unavailable' }, 503);
        return await googleCallback(request, env);
      }
      if ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
        return json({ error: 'Origen no permitido.' }, 403);
      }
      if (url.pathname === '/api/admin/consumption') {
        if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405, { Allow: 'GET' });
        const token = sessionToken(request);
        if (!token) return json({ error: 'Session required' }, 401);
        if (!env.DB) return json({ error: 'Service unavailable' }, 503);
        const user = await persistence(env.DB).sessionUser(token);
        if (!user) return json({ error: 'Session expired' }, 401);
        const admins = (env.CONSUMPTION_ADMIN_IDS || '').split(',').map(id => id.trim()).filter(Boolean);
        if (!admins.includes(user.id)) return json({ error: 'Administrator required' }, 403);
        return json(await consumptionSnapshot({ ...env, DB: originalDB }, url.searchParams.get('analytics') !== '0'));
      }
      if (url.pathname === '/api/media' || url.pathname.startsWith('/api/media/')) {
        const token = sessionToken(request);
        if (!token) return json({ error: 'Session required' }, 401);
        if (!env.DB || !env.MEDIA) return json({ error: 'Media unavailable' }, 503);
        const user = await persistence(env.DB).sessionUser(token);
        if (!user) return json({ error: 'Session expired' }, 401);
        if (!['GET', 'HEAD'].includes(request.method) && origin !== url.origin) return json({ error: 'Origin required' }, 403);
        return await mediaApi(request, env, user, json);
      }
      if (url.pathname === '/api/auth/google') {
        if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405, { Allow: 'GET' });
        if (!googleConfig(env, url.origin)) return json({ error: 'Google unavailable' }, 503);
        return await beginGoogle(request, env);
      }
      if (['/api/auth/login', '/api/auth/password/recovery', '/api/auth/password/reset'].includes(url.pathname)) {
        return await accountAccess(request, env, json);
      }
      if (url.pathname === '/api/auth/logout') {
        if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, { Allow: 'POST' });
        if (origin !== url.origin) return json({ error: 'Origin required' }, 403);
        const token = readCookie(request, 'lop_session');
        if (token) await persistence(env.DB).revokeSession(token);
        return json({ message: 'Sesión cerrada.' }, 200, { 'Set-Cookie': cookie('lop_session', '', 0) });
      }
      if (['/api/auth/methods', '/api/auth/session'].includes(url.pathname)) {
        if (request.method !== 'GET') return json({ error: 'Método no permitido.' }, 405, { Allow: 'GET' });
        if (url.pathname === '/api/auth/methods') {
          const availability = await authAvailability(env);
          // Registration remains disabled until the original user data and its verification flow are migrated.
          return json({ emailDelivery: availability.emailDelivery, google: googleConfig(env, url.origin),
            ...(availability.emailDelivery ? { registration: false } : {}) });
        }
        return await session(request, env);
      }
      return json({ error: 'Ruta API no encontrada.' }, 404);
    } catch {
      // No filtrar SQL, credenciales ni tokens al cliente.
      return json({ error: 'Servicio temporalmente no disponible.' }, 503);
    }
  },
};
