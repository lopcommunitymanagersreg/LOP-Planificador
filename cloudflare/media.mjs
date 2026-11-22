// Private R2 Standard API. Owner permissions are enforced before every object operation.
export const MAX_PART = 50_000_000;
const MIN_PART = 5 * 1024 * 1024;
const TTL = 24 * 60 * 60 * 1000;
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm', 'video/quicktime']);
const fail = (status, message) => Object.assign(new Error(message), { status });
const query = (db, sql, ...args) => db.prepare(sql).bind(...args);
async function bytes(request, limit) {
  const length = Number(request.headers.get('Content-Length'));
  if (!Number.isSafeInteger(length) || length < 1 || length > limit) throw fail(413, 'Content-Length required within limit');
  if (!request.body) throw fail(400, 'Body required');
  const reader = request.body.getReader();
  const chunks = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > length || size > limit) { await reader.cancel(); throw fail(413, 'Body exceeds limit'); }
    chunks.push(value);
  }
  if (size !== length) throw fail(400, 'Body size mismatch');
  const result = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
  return result;
}
async function input(request) {
  try { return JSON.parse(new TextDecoder().decode(await bytes(request, 4096))); }
  catch (error) { if (error.status) throw error; throw fail(400, 'Invalid JSON'); }
}
async function operation(db, kind, work) {
  const result = await work();
  // Only confirmed R2 operations enter the existing application counter.
  await query(db, `INSERT INTO media_operations(month, ${kind}) VALUES (?, 1)
    ON CONFLICT(month) DO UPDATE SET ${kind} = ${kind} + 1`, new Date().toISOString().slice(0, 7)).run();
  return result;
}
async function usage(db, owner) {
  const totals = await query(db, `SELECT COALESCE(SUM(size),0) AS reserved_bytes FROM media
    WHERE state NOT IN ('aborted','deleted')`).first();
  const own = await query(db, `SELECT COALESCE(SUM(size),0) AS own_bytes FROM media
    WHERE owner_id=? AND state NOT IN ('aborted','deleted')`, owner).first();
  const ops = await query(db, 'SELECT class_a, class_b FROM media_operations WHERE month=?', new Date().toISOString().slice(0, 7)).first();
  const limits = { reserved_bytes: 10_000_000_000, class_a: 1_000_000, class_b: 10_000_000 };
  const values = { ...totals, class_a: ops?.class_a || 0, class_b: ops?.class_b || 0 };
  return { ...own, ...values, limits, warnings: Object.keys(limits).filter(k => values[k] >= limits[k] * 0.8),
    automaticDeletion: false, estimateOnly: true,
    notice: 'Reserva conservadora, no GB-mes facturados. Cuotas compartidas con toda la cuenta; contrastar Cloudflare. No garantiza costo cero.' };
}
export async function mediaApi(request, env, user, json) {
  const db = env.DB, bucket = env.MEDIA, url = new URL(request.url);
  const segments = url.pathname.slice('/api/media'.length).split('/').filter(Boolean);
  const [id, action, part] = segments;
  const run = (sql, ...args) => query(db, sql, ...args).run();
  const all = async (sql, ...args) => (await query(db, sql, ...args).all()).results;
  const now = Date.now();
  try {
    if (!segments.length && request.method === 'GET') {
      const before = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
      if (!Number.isSafeInteger(before)) throw fail(400, 'Invalid cursor');
      return json({ files: await all(`SELECT id,name,mime,size,state,created_at,updated_at FROM media
        WHERE owner_id=? AND created_at < ? ORDER BY created_at DESC LIMIT 100`, user.id, before) });
    }
    if (id === 'usage' && segments.length === 1 && request.method === 'GET') return json(await usage(db, user.id));
    if (id === 'cleanup' && segments.length === 1 && request.method === 'POST') {
      // Session-scoped cleanup; never touches another owner's uploads or ready files.
      const stale = await all(`SELECT * FROM media WHERE owner_id=? AND state='uploading' AND updated_at < ? LIMIT 50`, user.id, now - TTL);
      let cleaned = 0;
      for (const row of stale) {
        const lock = await run(`UPDATE media SET state='busy' WHERE id=? AND state='uploading' AND updated_at < ?`, row.id, now - TTL);
        if (!lock.meta.changes) continue;
        try {
          await bucket.resumeMultipartUpload(row.object_key, row.upload_id).abort();
          await run("UPDATE media SET state='aborted',updated_at=? WHERE id=?", now, row.id); cleaned++;
        } catch { await run("UPDATE media SET state='uploading' WHERE id=?", row.id); }
      }
      return json({ cleaned });
    }
    if (!segments.length && request.method === 'POST') {
      const data = await input(request);
      if (!TYPES.has(data.mime) || typeof data.name !== 'string' || !data.name.trim() || data.name.length > 255
        || !Number.isSafeInteger(data.size) || data.size < 1 || data.size > MAX_PART * 10000) throw fail(400, 'Invalid media metadata');
      const partSize = data.partSize ?? MAX_PART;
      if (!Number.isSafeInteger(partSize) || partSize < MIN_PART || partSize > MAX_PART || Math.ceil(data.size / partSize) > 10000) throw fail(400, 'Invalid part size');
      const fileId = crypto.randomUUID(), key = `private/${user.id}/${fileId}`;
      await run(`INSERT INTO media(id,owner_id,object_key,name,mime,size,part_size,state,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,'initiating',?,?)`, fileId, user.id, key, data.name.trim(), data.mime, data.size, partSize, now, now);
      let upload;
      try {
        upload = await operation(db, 'class_a', () => bucket.createMultipartUpload(key, { storageClass: 'Standard', httpMetadata: { contentType: data.mime } }));
        await run("UPDATE media SET upload_id=?,state='uploading' WHERE id=?", upload.uploadId, fileId);
      } catch (error) {
        if (upload) await upload.abort().catch(() => {});
        await run("UPDATE media SET state='failed' WHERE id=?", fileId); throw error;
      }
      return json({ id: fileId, state: 'uploading', partSize, parts: Math.ceil(data.size / partSize), usage: await usage(db, user.id) }, 201);
    }
    if (!id || segments.length > 3) throw fail(404, 'Not found');
    const row = await query(db, 'SELECT * FROM media WHERE id=? AND owner_id=?', id, user.id).first();
    if (!row) throw fail(404, 'Not found');
    if (segments.length === 1 && request.method === 'GET') return json({ id, name: row.name, mime: row.mime, size: row.size, state: row.state,
      parts: await all('SELECT part_number,size FROM media_parts WHERE media_id=? ORDER BY part_number', id), automaticDeletion: false });
    const isPart = action === 'parts' && segments.length === 3 && request.method === 'PUT';
    const complete = action === 'complete' && segments.length === 2 && request.method === 'POST';
    const abort = segments.length === 1 && request.method === 'DELETE';
    if (!isPart && !complete && !abort) throw fail(405, 'Method or action not allowed');
    // Deliberately no ready-object deletion: publication confirmations do not exist yet.
    if (row.state !== 'uploading') throw fail(409, 'Upload is not available');
    const lock = await run("UPDATE media SET state='busy',updated_at=? WHERE id=? AND state='uploading'", now, id);
    if (!lock.meta.changes) throw fail(409, 'Upload busy');
    try {
      const upload = bucket.resumeMultipartUpload(row.object_key, row.upload_id);
      if (isPart) {
        const number = Number(part), count = Math.ceil(row.size / row.part_size);
        if (!/^\d+$/.test(part) || !Number.isInteger(number) || number < 1 || number > count) throw fail(400, 'Invalid part number');
        const expected = number === count ? row.size - (count - 1) * row.part_size : row.part_size;
        const body = await bytes(request, expected);
        if (body.length !== expected) throw fail(400, 'Unexpected part size');
        const uploaded = await operation(db, 'class_a', () => upload.uploadPart(number, body));
        await run(`INSERT INTO media_parts VALUES(?,?,?,?) ON CONFLICT(media_id,part_number)
          DO UPDATE SET etag=excluded.etag,size=excluded.size`, id, number, uploaded.etag, expected);
        await run("UPDATE media SET state='uploading',updated_at=? WHERE id=?", now, id);
        return json({ partNumber: number, size: expected });
      }
      if (complete) {
        const parts = await all('SELECT * FROM media_parts WHERE media_id=? ORDER BY part_number', id);
        if (parts.length !== Math.ceil(row.size / row.part_size) || parts.reduce((n,p) => n + p.size, 0) !== row.size) throw fail(409, 'Missing parts');
        await operation(db, 'class_a', () => upload.complete(parts.map(p => ({ partNumber: p.part_number, etag: p.etag }))));
        await run("UPDATE media SET state='ready',updated_at=? WHERE id=?", now, id);
        return json({ id, state: 'ready' });
      }
      await upload.abort();
      await run("UPDATE media SET state='aborted',updated_at=? WHERE id=?", now, id);
      return json({ id, state: 'aborted' });
    } catch (error) {
      // Completion may have succeeded in R2 before D1 failed: retain busy for manual reconciliation.
      if (!complete || error.status) await run("UPDATE media SET state='uploading' WHERE id=? AND state='busy'", id);
      throw error;
    }
  } catch (error) {
    if (error.status) return json({ error: error.message }, error.status);
    return json({ error: 'Media temporarily unavailable; retry or reconcile upload status' }, 503);
  }
}
