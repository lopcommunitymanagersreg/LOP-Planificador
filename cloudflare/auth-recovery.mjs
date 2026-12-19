import { createHmac, randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Buffer } from 'node:buffer';
import { persistence, sessionDurationMs } from './persistence.mjs';
import { cookie, readCookie } from './google-oidc.mjs';

const scrypt = promisify(scryptCallback);
const scryptOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const passwordFormat = /^scrypt\$32768\$8\$1\$([a-f0-9]{32})\$([a-f0-9]{128})$/;
const emailFormat = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/;
const emailAddress = value => typeof value === 'string' && value.length <= 254 && emailFormat.test(value) && !/[\r\n]/.test(value);
const normalized = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const genericRecovery = 'Si existe una cuenta verificada con ese correo, enviaremos un código.';
const invalidCode = 'El código no es válido, venció o superó el límite de intentos.';
const hasKey = env => typeof env.AUTH_CODE_KEY === 'string' && /^[a-f0-9]{64}$/i.test(env.AUTH_CODE_KEY);
const mac = (env, ...parts) => createHmac('sha256', Buffer.from(env.AUTH_CODE_KEY, 'hex')).update(JSON.stringify(parts)).digest('hex');

export function smtpConfig(env) {
  // The project's existing Gmail SMTP configuration uses implicit TLS on 465.
  // Do not downgrade TLS or accept arbitrary SMTP hosts from user input.
  if (String(env.SMTP_HOST || '').trim().toLowerCase() !== 'smtp.gmail.com' ||
      String(env.SMTP_PORT || '').trim() !== '465' ||
      !emailAddress(String(env.SMTP_USER || '').trim()) ||
      typeof env.SMTP_PASSWORD !== 'string' || !env.SMTP_PASSWORD.trim() ||
      typeof env.SMTP_FROM !== 'string' || /[\r\n]/.test(env.SMTP_FROM)) return null;
  const rawFrom = env.SMTP_FROM.trim();
  const match = /<([^<>]+)>$/.exec(rawFrom);
  const from = match ? match[1].trim() : rawFrom;
  if (!emailAddress(from) || from.toLowerCase() !== env.SMTP_USER.trim().toLowerCase()) return null;
  const compact = env.SMTP_PASSWORD.replace(/\s/g, '');
  const password = /^[A-Za-z]{16}$/.test(compact) ? compact : env.SMTP_PASSWORD;
  return { user: env.SMTP_USER.trim(), password, from };
}

async function authSchemaReady(env) {
  if (!env.DB || !hasKey(env)) return false;
  try {
    const result = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('auth_recovery_codes','auth_request_limits')").first();
    return Number(result?.n) === 2;
  } catch { return false; }
}

export async function authAvailability(env) {
  const ready = await authSchemaReady(env);
  return { passwordLogin: ready, emailDelivery: ready && Boolean(smtpConfig(env)), registration: false };
}

async function mailRecovery(config, to, code) {
  if (!emailAddress(to) || !/^\d{6}$/.test(code)) throw new Error('Invalid mail');
  const { connect } = await import('cloudflare:sockets');
  const socket = connect({ hostname: 'smtp.gmail.com', port: 465 }, { secureTransport: 'on' });
  socket.closed.catch(() => {});
  let reader, writer, deadline;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = '';
  async function line() {
    while (true) {
      const end = pending.indexOf('\r\n');
      if (end >= 0) {
        const out = pending.slice(0, end);
        pending = pending.slice(end + 2);
        return out;
      }
      if (pending.length > 16384) throw Error('SMTP reply too large');
      const item = await reader.read();
      if (item.done) throw Error('SMTP closed');
      pending += decoder.decode(item.value, { stream: true });
      if (pending.length > 16384) throw Error('SMTP reply too large');
    }
  }
  async function reply(expected) {
    let status = '';
    for (let i = 0; i < 40; i++) {
      const match = /^(\d{3})([ -])/.exec(await line());
      if (!match || (status && status !== match[1])) throw Error('Invalid SMTP reply');
      status = match[1];
      if (match[2] === ' ') {
        if (!expected.includes(Number(status))) throw Error('SMTP request rejected');
        return;
      }
    }
    throw Error('SMTP reply too large');
  }
  async function command(value, expected) {
    await writer.write(encoder.encode(value + '\r\n'));
    await reply(expected);
  }
  const send = async () => {
    await socket.opened;
    reader = socket.readable.getReader();
    writer = socket.writable.getWriter();
    await reply([220]);
    await command('EHLO lop-planificador.lopcm.workers.dev', [250]);
    await command('AUTH PLAIN ' + Buffer.from('\x00' + config.user + '\x00' + config.password, 'utf8').toString('base64'), [235]);
    await command('MAIL FROM:<' + config.from + '>', [250]);
    await command('RCPT TO:<' + to + '>', [250, 251]);
    await command('DATA', [354]);
    const message = [
      'From: LOP Planificador <' + config.from + '>',
      'To: <' + to + '>',
      'Subject: Codigo para recuperar tu contrasena de LOP Planificador',
      'Date: ' + new Date().toUTCString(),
      'Message-ID: <' + randomBytes(16).toString('hex') + '@lop-planificador.lopcm.workers.dev>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 7bit',
      '',
      'Tu codigo para cambiar tu contrasena es: ' + code,
      'Vence en 10 minutos.',
      'Si no solicitaste este codigo, ignora el mensaje.',
      '.',
    ].join('\r\n');
    await command(message, [250]);
    // Once Gmail accepts DATA, QUIT failure does not annul the accepted mail.
    try { await writer.write(encoder.encode('QUIT\r\n')); } catch {}
  };
  try {
    await Promise.race([send(), new Promise((_, reject) => {
      deadline = setTimeout(() => reject(Error('SMTP timeout')), 15000);
    })]);
  } finally {
    clearTimeout(deadline);
    try { reader?.releaseLock(); } catch {}
    try { writer?.releaseLock(); } catch {}
    try { await socket.close(); } catch {}
  }
}

async function jsonBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '') || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4096) { await reader.cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
  finally { try { reader.releaseLock(); } catch {} }
}

async function limited(db, key, minutes, max, now) {
  const expired = now - minutes * 60000;
  const result = await db.prepare(`
    INSERT INTO auth_request_limits (rate_key, window_start, hits) VALUES (?, ?, 1)
    ON CONFLICT(rate_key) DO UPDATE SET
      window_start=CASE WHEN window_start <= ? THEN excluded.window_start ELSE window_start END,
      hits=CASE WHEN window_start <= ? THEN 1 ELSE hits+1 END
    WHERE window_start <= ? OR hits < ?
    RETURNING hits
  `).bind(key, now, expired, expired, expired, max).first();
  return !result;
}

async function rateLimit(request, env, email, scope, rules) {
  const now = Date.now();
  // CF-Connecting-IP is set by the platform on inbound HTTP requests.
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  // Limit IP before email, so random addresses cannot create unbounded rows.
  const ipBlocked = await limited(env.DB, mac(env, scope, 'ip', ip), rules.ipMinutes, rules.ipMax, now);
  if (ipBlocked) return true;
  await env.DB.prepare('DELETE FROM auth_request_limits WHERE rate_key IN (SELECT rate_key FROM auth_request_limits WHERE window_start < ? LIMIT 30)')
    .bind(now - 86400000).run();
  return limited(env.DB, mac(env, scope, 'email', email), rules.emailMinutes, rules.emailMax, now);
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64, scryptOptions);
  return 'scrypt$32768$8$1$' + salt.toString('hex') + '$' + key.toString('hex');
}

async function verifyPassword(password, encoded) {
  const match = typeof encoded === 'string' && passwordFormat.exec(encoded);
  const salt = match ? Buffer.from(match[1], 'hex') : Buffer.alloc(16);
  const expected = match ? Buffer.from(match[2], 'hex') : Buffer.alloc(64);
  const actual = await scrypt(password, salt, 64, scryptOptions);
  return Boolean(match && timingSafeEqual(actual, expected));
}

const validPassword = value => typeof value === 'string' && value.length >= 12 && value.length <= 128;

export async function accountAccess(request, env, json) {
  const origin = new URL(request.url).origin;
  const route = new URL(request.url).pathname;
  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405, { Allow: 'POST' });
  if (request.headers.get('Origin') !== origin) return json({ error: 'Origen no permitido.' }, 403);
  if (!(await authSchemaReady(env))) return json({ error: 'El servicio de acceso todavía no está disponible.' }, 503);
  const body = await jsonBody(request);
  const email = normalized(body?.email);
  if (!body || !emailAddress(email)) return json({ error: 'Ingresa un correo válido.' }, 400);
  const db = env.DB;

  if (route === '/api/auth/login') {
    if (typeof body.password !== 'string' || !body.password || body.password.length > 128) return json({ error: 'Correo o contraseña incorrectos.' }, 400);
    if (await rateLimit(request, env, email, 'login', { ipMinutes: 15, ipMax: 20, emailMinutes: 15, emailMax: 10 })) {
      return json({ error: 'Demasiados intentos. Espera unos minutos.' }, 429);
    }
    const user = await db.prepare('SELECT id, name, email, password_hash, email_verified, google_picture AS image FROM users WHERE email = ? COLLATE NOCASE').bind(email).first();
    if (!(await verifyPassword(body.password, user?.password_hash)) || Number(user?.email_verified) !== 1) {
      return json({ error: 'Correo o contraseña incorrectos, o correo sin verificar.' }, 401);
    }
    const store = persistence(db);
    const old = readCookie(request, 'lop_session');
    if (old) await store.revokeSession(old);
    const session = await store.createSession(user.id);
    return json({ user: { id: user.id, name: user.name, email: user.email, image: user.image } }, 200, { 'Set-Cookie': cookie('lop_session', session.token, sessionDurationMs / 1000) });
  }

  const smtp = smtpConfig(env);
  if (!smtp) return json({ error: 'La recuperación requiere un servicio de correo real configurado.' }, 503);
  if (route === '/api/auth/password/recovery') {
    const done = () => json({ message: genericRecovery });
    if (await rateLimit(request, env, email, 'recovery', { ipMinutes: 60, ipMax: 10, emailMinutes: 60, emailMax: 5 })) return done();
    const now = Date.now();
    if (await limited(db, mac(env, 'smtp-global'), 60, 100, now)) return done();
    const user = await db.prepare('SELECT id, email FROM users WHERE email = ? COLLATE NOCASE AND email_verified = 1').bind(email).first();
    if (!user) return done();
    const code = String(randomInt(0, 1000000)).padStart(6, '0');
    const codeId = randomBytes(16).toString('hex');
    const codeHash = mac(env, 'password_reset', user.id, codeId, code);
    const inserted = await db.prepare(`
      INSERT INTO auth_recovery_codes (user_id, code_id, code_hash, requested_at, expires_at, attempts)
      VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT(user_id) DO UPDATE SET
        code_id=excluded.code_id, code_hash=excluded.code_hash, requested_at=excluded.requested_at,
        expires_at=excluded.expires_at, attempts=0
      WHERE requested_at <= ? RETURNING code_id
    `).bind(user.id, codeId, codeHash, now, now + 600000, now - 60000).first();
    if (!inserted) return done();
    try { await mailRecovery(smtp, user.email, code); }
    catch {
      await db.prepare('DELETE FROM auth_recovery_codes WHERE user_id=? AND code_id=?').bind(user.id, codeId).run();
      console.warn('LOP: SMTP recovery delivery failed');
    }
    return done();
  }

  if (route === '/api/auth/password/reset') {
    if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code) || !validPassword(body.password)) return json({ error: 'Ingresa el código de seis dígitos y una contraseña de 12 a 128 caracteres.' }, 400);
    if (await rateLimit(request, env, email, 'reset', { ipMinutes: 15, ipMax: 20, emailMinutes: 15, emailMax: 10 })) return json({ error: invalidCode }, 400);
    const user = await db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND email_verified = 1').bind(email).first();
    if (!user) return json({ error: invalidCode }, 400);
    const row = await db.prepare(`
      UPDATE auth_recovery_codes SET attempts=attempts+1
      WHERE user_id=? AND expires_at>? AND attempts<5
      RETURNING code_id, code_hash
    `).bind(user.id, Date.now()).first();
    if (!row || !/^[a-f0-9]{64}$/.test(row.code_hash) ||
      !timingSafeEqual(Buffer.from(row.code_hash, 'hex'), Buffer.from(mac(env, 'password_reset', user.id, row.code_id, body.code), 'hex'))) {
      return json({ error: invalidCode }, 400);
    }
    const newHash = await hashPassword(body.password);
    const now = Date.now();
    // Same transaction: change password, revoke all sessions, consume the exact
    // one-time code. A concurrent recovery/reset or expired code cannot win.
    const results = await db.batch([
      db.prepare(`UPDATE users SET password_hash=? WHERE id=? AND email_verified=1
        AND EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id=? AND code_id=? AND code_hash=? AND expires_at>?) RETURNING id`)
        .bind(newHash, user.id, user.id, row.code_id, row.code_hash, now),
      db.prepare(`DELETE FROM sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM users WHERE id=? AND password_hash=?)
        AND EXISTS (SELECT 1 FROM auth_recovery_codes WHERE user_id=? AND code_id=? AND code_hash=? AND expires_at>?)`)
        .bind(user.id, user.id, newHash, user.id, row.code_id, row.code_hash, now),
      db.prepare(`DELETE FROM auth_recovery_codes WHERE user_id=? AND code_id=? AND code_hash=?
        AND EXISTS (SELECT 1 FROM users WHERE id=? AND password_hash=?)`)
        .bind(user.id, row.code_id, row.code_hash, user.id, newHash),
    ]);
    if (!results[0]?.results?.length) return json({ error: invalidCode }, 400);
    return json({ message: 'La contraseña se actualizó. Inicia sesión con la nueva contraseña.' }, 200, { 'Set-Cookie': cookie('lop_session', '', 0) });
  }
  return json({ error: 'Ruta API no encontrada.' }, 404);
}
