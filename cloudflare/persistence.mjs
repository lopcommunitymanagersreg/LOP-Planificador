// Internal persistence only. Callers must establish identity before issuing sessions.
// No password derivation or authentication is performed here.
export const sessionDurationMs = 14 * 24 * 60 * 60 * 1000;
const scryptFormat = /^scrypt\$32768\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/;
export const validToken = (token) => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);

export async function hashToken(token) {
  if (!validToken(token)) throw new TypeError('Invalid session token');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function persistence(db) {
  if (!db) throw new Error('D1 unavailable');
  return {
    async createUser({ id, name, email, passwordHash, emailVerified = false }) {
      if (typeof id !== 'string' || !id || typeof name !== 'string' || !name.trim()
        || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
        || !scryptFormat.test(passwordHash) || typeof emailVerified !== 'boolean') {
        throw new TypeError('Invalid user');
      }
      await db.prepare(`INSERT INTO users (id, name, email, password_hash, email_verified)
        VALUES (?, ?, ?, ?, ?)`).bind(id, name.trim(), email.trim().toLowerCase(), passwordHash, Number(emailVerified)).run();
    },
    async createSession(userId, now = Date.now()) {
      if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + sessionDurationMs)) throw new TypeError('Invalid time');
      const user = await db.prepare('SELECT id FROM users WHERE id = ? AND email_verified = 1').bind(userId).first();
      if (!user) throw new Error('Verified user required');
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const expiresAt = now + sessionDurationMs;
      await db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .bind(await hashToken(token), userId, expiresAt).run();
      return { token, expiresAt };
    },
    async sessionUser(token, now = Date.now()) {
      if (!validToken(token)) return null;
      return db.prepare(`SELECT users.id, users.name, users.email, users.google_picture AS image
        FROM sessions JOIN users ON users.id = sessions.user_id
        WHERE sessions.token_hash = ? AND sessions.expires_at > ?`)
        .bind(await hashToken(token), now).first();
    },
    async revokeSession(token) {
      await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hashToken(token)).run();
    },
    async revokeUserSessions(userId) {
      await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId).run();
    },
    async deleteExpiredSessions(now = Date.now()) {
      await db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now).run();
    },
  };
}
