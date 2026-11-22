import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto, createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import worker from './worker.mjs';
import { MAX_PART } from './media.mjs';
globalThis.crypto ??= webcrypto;

function fixture() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys=ON');
  for (const name of ['0001_auth','0004_media']) sqlite.exec(readFileSync(new URL(`./migrations/${name}.sql`, import.meta.url), 'utf8'));
  const DB = { prepare(sql) { return { bind(...args) { return {
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: sqlite.prepare(sql).run(...args).changes } }),
  }; } }; } };
  for (const [id, token] of [['u1','a'.repeat(43)],['u2','b'.repeat(43)]]) {
    sqlite.prepare('INSERT INTO users(id,name,email,password_hash) VALUES(?,?,?,?)').run(id,id,`${id}@test.invalid`,'unchanged-scrypt');
    sqlite.prepare('INSERT INTO sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'),id,Date.now()+60000);
  }
  const calls = [], uploads = new Map();
  const MEDIA = {
    async createMultipartUpload(key, options) {
      assert.equal(options.storageClass, 'Standard');
      calls.push('create');
      const value = { uploadId: crypto.randomUUID(), async uploadPart(n, body) { calls.push('part'); assert.ok(body.length <= MAX_PART); return { partNumber:n,etag:`etag-${n}` }; },
        async complete(parts) { calls.push('complete'); assert.ok(parts.every(p=>p.etag)); }, async abort() { calls.push('abort'); } };
      uploads.set(key,value); return value;
    },
    resumeMultipartUpload(key, id) { const upload=uploads.get(key); assert.equal(upload.uploadId,id); return upload; },
  };
  const env = { DB, MEDIA };
  const api = (path='', method='GET', body, owner='a', extra={}) => {
    const headers = { Cookie:`lop_session=${owner.repeat(43)}`, Origin:'https://lop.test', ...extra };
    if (body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(body));
    return worker.fetch(new Request(`https://lop.test/api/media${path}`, {method,headers,body}),env);
  };
  const start = async (size=3) => { const response=await api('','POST',JSON.stringify({name:'video.mp4',mime:'video/mp4',size})); assert.equal(response.status,201); return (await response.json()).id; };
  return {sqlite,env,calls,api,start};
}

test('session, origin, ownership and methods protect every media operation', async () => {
  const f=fixture(); try {
    const id=await f.start();
    assert.equal((await f.api(`/${id}`,'GET',undefined,'b')).status,404);
    for (const [suffix,method] of [['','DELETE'],['/parts/1','PUT'],['/complete','POST']]) assert.equal((await f.api(`/${id}${suffix}`,method,undefined,'b')).status,404);
    assert.equal((await f.api('','POST','{}','a',{Origin:'https://evil.test'})).status,403);
    assert.equal((await f.api('','GET',undefined,'a',{Cookie:'lop_session=bad'})).status,401);
    assert.equal((await f.api(`/${id}/complete`,'PUT')).status,405);
    assert.equal((await f.api('','POST',JSON.stringify({name:'x',mime:'text/html',size:1}))).status,400);
    assert.deepEqual(f.calls,['create']);
  } finally {f.sqlite.close();}
});

test('multipart persists trusted parts, refuses incomplete completion and protects ready objects',async()=>{
  const f=fixture(); try {
    const id=await f.start();
    assert.equal((await f.api(`/${id}/complete`,'POST')).status,409);
    assert.equal((await f.api(`/${id}/parts/2`,'PUT','abc')).status,400);
    assert.equal((await f.api(`/${id}/parts/1`,'PUT','ab')).status,400);
    assert.equal((await f.api(`/${id}/parts/1`,'PUT','abc')).status,200);
    assert.equal((await f.api(`/${id}/complete`,'POST')).status,200);
    assert.equal((await f.api(`/${id}`,'DELETE')).status,409);
    const list=await (await f.api()).json(); assert.equal(list.files[0].state,'ready');
    assert.equal((await (await f.api(`/${id}`)).json()).automaticDeletion,false);
    const usage=await (await f.api('/usage')).json(); assert.equal(usage.class_a,3); assert.equal(usage.reserved_bytes,3);
    assert.deepEqual(f.calls,['create','part','complete']);
    assert.equal(f.sqlite.prepare('SELECT password_hash FROM users LIMIT 1').get().password_hash,'unchanged-scrypt');
  } finally { f.sqlite.close(); }
});

test('50 MB ceiling, owner cleanup, cancellation and quota warnings',async()=>{
  const f=fixture(); try {
    const id=await f.start(MAX_PART+1);
    assert.equal((await f.api(`/${id}/parts/1`,'PUT',undefined,'a',{'Content-Length':String(MAX_PART+1)})).status,413);
    assert.equal((await f.api(`/${id}/parts/1`,'PUT','tiny')).status,400);
    f.sqlite.prepare('UPDATE media SET updated_at=0').run();
    assert.equal((await (await f.api('/cleanup','POST',undefined,'b')).json()).cleaned,0);
    assert.equal((await (await f.api('/cleanup','POST')).json()).cleaned,1);
    const other=await f.start();
    assert.equal((await f.api(`/${other}`,'DELETE')).status,200);
    f.sqlite.prepare("INSERT INTO media_operations VALUES(?,800000,0) ON CONFLICT(month) DO UPDATE SET class_a=800000").run(new Date().toISOString().slice(0,7));
    assert.ok((await (await f.api('/usage')).json()).warnings.includes('class_a'));
    assert.equal(f.calls.filter(c=>c==='abort').length,2);
  } finally {f.sqlite.close();}
});

test('failed completion stays locked for reconciliation; R2 errors never leak',async()=>{
  const f=fixture(); try {
    const id=await f.start();
    await f.api(`/${id}/parts/1`,'PUT','abc');
    const original=f.env.MEDIA.resumeMultipartUpload;
    f.env.MEDIA.resumeMultipartUpload=(...args)=>({...original(...args),complete:async()=>{throw new Error('secret R2 details');}});
    const response=await f.api(`/${id}/complete`,'POST');
    assert.equal(response.status,503); assert.doesNotMatch(await response.text(),/secret/);
    assert.equal((await (await f.api(`/${id}`)).json()).state,'busy');
    assert.equal((await f.api(`/${id}`,'DELETE')).status,409);
    assert.equal(f.sqlite.prepare('SELECT class_a FROM media_operations').get().class_a, 2);
  } finally {f.sqlite.close();}
});

test('multiple equal-sized parts and last remainder complete with server etags',async()=>{
  const f=fixture(); try {
    const partSize=5*1024*1024;
    const response=await f.api('','POST',JSON.stringify({name:'image.png',mime:'image/png',size:partSize+1,partSize}));
    assert.equal(response.status,201); const {id}=await response.json();
    assert.equal((await f.api(`/${id}/parts/1`,'PUT','x'.repeat(partSize))).status,200);
    assert.equal((await f.api(`/${id}/complete`,'POST')).status,409);
    assert.equal((await f.api(`/${id}/parts/2`,'PUT','z')).status,200);
    assert.equal((await f.api(`/${id}/parts/2`,'PUT','z')).status,200);
    assert.equal((await f.api(`/${id}/complete`,'POST')).status,200);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM media_parts').get().n,2);
  } finally {f.sqlite.close();}
});
