// Transfer one already verified Google-linked account from the existing SQLite
// to the definitive D1. Never create an OAuth link from an email match.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { parseEnv } from 'node:util';
import { spawn } from 'node:child_process';

const config = 'cloudflare/wrangler.toml';
const database = 'lop-planificador-db';
const expected = '22d2a6c2-290c-4db5-9675-c21d73691731';
const email = (process.argv[2] || '').toLowerCase().trim();
const apply = process.argv.includes('--apply');
const start = Date.now();
const elapsed = () => new Date(Date.now() - start).toISOString().slice(11,19);
let stage = 'Preparando traslado';
const timer = setInterval(() => console.log(stage + ' | Tiempo: ' + elapsed()), 1000);
let db, temporary;

function fail(message) { throw new Error(message); }
const sqlText = value => value === null ? 'NULL' : "CAST(X'" + Buffer.from(String(value), 'utf8').toString('hex') + "' AS TEXT)";
function wrangler(extra) {
  const windows = process.platform === 'win32';
  const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  if (windows && !fs.existsSync(cli)) fail('No se encuentra el npx de la instalacion existente de Node.js.');
  const args = ['--yes','wrangler@4.166.0','d1','execute',database,'--remote','--config',config,'--json',...extra];
  return new Promise((resolve,reject) => {
    const cp = spawn(windows ? process.execPath : 'npx', windows ? [cli,...args] : args, {
      shell:false, windowsHide:true, stdio:['ignore','pipe','pipe'],
      env:{...process.env, CI:'true', WRANGLER_SEND_METRICS:'false', WRANGLER_LOG:'error', NO_COLOR:'1'}
    });
    let out = '';
    cp.stdout.on('data', chunk => { out += chunk.toString('utf8'); });
    cp.stderr.on('data', () => {});
    cp.on('error', () => reject(Error('No se pudo iniciar Wrangler.')));
    cp.on('close', code => {
      if (code !== 0) return reject(Error('D1 rechazo la operacion o no hubo conexion. Codigo: ' + code));
      try { resolve(JSON.parse(out)); } catch { reject(Error('No se pudo confirmar la respuesta JSON de D1.')); }
    });
  });
}

async function findRemote() {
  // Query only the specific account; no hashes or OAuth tokens are returned.
  const response = await wrangler(['--command',
    'SELECT id, email, google_sub, email_verified FROM users WHERE email = ' + sqlText(email) + ' COLLATE NOCASE']);
  if (!Array.isArray(response) || response.length !== 1 || response[0].success !== true || !Array.isArray(response[0].results)) fail('No se pudo verificar el registro de D1.');
  return response[0].results;
}
function sameIdentity(rows, user) {
  return rows.length === 1 && rows[0].id === user.id && rows[0].email.toLowerCase() === email &&
    rows[0].google_sub === user.google_sub && Number(rows[0].email_verified) === 1;
}

try {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Indica el correo de la cuenta Google existente.');
  const toml = fs.readFileSync(config,'utf8');
  if (!/^name\s*=\s*"lop-planificador"\s*$/m.test(toml) || !toml.includes(expected)) fail('El destino no coincide con la infraestructura definitiva.');
  const local = fs.existsSync('.env') ? parseEnv(fs.readFileSync('.env','utf8')) : {};
  const file = path.resolve(process.env.LOP_DATABASE_PATH || local.LOP_DATABASE_PATH || 'data/lop.sqlite');
  if (!fs.existsSync(file)) fail('No se encontro la base SQLite original; no se modifico D1.');
  stage = 'Leyendo cuenta original sin modificar SQLite';
  db = new DatabaseSync(file,{readOnly:true});
  const rows = db.prepare('SELECT id, name, email, password_hash, email_verified, google_sub, google_picture, created_at FROM users WHERE email = ? COLLATE NOCASE').all(email);
  if (rows.length !== 1) fail('No se encontro exactamente una cuenta local con ese correo; no se modifico D1.');
  const user = rows[0];
  if (Number(user.email_verified) !== 1 || typeof user.google_sub !== 'string' || !user.google_sub.trim() ||
      !/^scrypt\$32768\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$/.test(user.password_hash) ||
      !user.id || !user.name || !user.created_at) fail('La cuenta local no tiene un vinculo Google verificado y formato de credenciales compatible; no se modifico D1.');
  console.log('SQLite: existe una cuenta con Google previamente vinculado y verificado.');
  stage = 'Revisando si la misma cuenta ya existe en D1';
  const remote = await findRemote();
  if (sameIdentity(remote,user)) {
    console.log('D1: la cuenta original y su vinculo Google ya existen. No se modifico la base.');
  } else {
    if (remote.length) fail('D1 contiene una cuenta con ese correo pero distinta identidad o vinculo. No se sobrescribio ni vinculo.');
    if (!apply) fail('La cuenta no existe en D1. Para importar su registro original se requiere --apply.');
    stage = 'Trasladando el registro original a D1';
    // A private temporary file under the user temp directory is removed in finally.
    // Values are not passed in command-line arguments, printed, or added to Git.
    temporary = fs.mkdtempSync(path.join(os.tmpdir(),'lop-google-'));
    fs.chmodSync(temporary,0o700);
    const filePath = path.join(temporary,'account.sql');
    const values = [user.id,user.name,user.email,user.password_hash,1,user.google_sub,user.google_picture ?? null,user.created_at];
    const literals = values.map((v,i)=>i===4 ? '1' : sqlText(v)).join(',');
    const insert = 'INSERT INTO users (id,name,email,password_hash,email_verified,google_sub,google_picture,created_at) VALUES (' + literals + ');\n';
    // Unique constraints on email, id and google_sub prevent conflicts or overwrite.
    fs.writeFileSync(filePath,insert,{encoding:'utf8',flag:'wx',mode:0o600});
    await wrangler(['--file',filePath,'--yes']);
    stage = 'Confirmando identidad conservada en D1';
    const check = await findRemote();
    if (!sameIdentity(check,user)) fail('No se pudo confirmar la cuenta en D1. No repitas la operacion sin revisar el estado.');
    console.log('D1: cuenta original trasladada, identidad y vinculo Google verificados.');
  }
  console.log('No se modificaron usuarios existentes, contrasenas locales, claves OAuth, correo ni sesiones.');
  console.log('Inicia sesion nuevamente con Google en LOP Planificador.');
} catch (error) {
  // Do not print raw database/provider errors (they may contain personal values).
  const safe = error instanceof Error && /^(Indica|El destino|No se encontro|La cuenta|No se encuentra|No se pudo|D1 rechazo|D1 contiene)/.test(error.message);
  console.error('OPERACION INCOMPLETA: ' + (safe ? error.message : 'Error durante el traslado; no se muestran datos sensibles.'));
  process.exitCode = 1;
} finally {
  if (db) db.close();
  if (temporary) fs.rmSync(temporary,{recursive:true,force:true});
  clearInterval(timer);
  console.log('Tiempo total: ' + elapsed());
}
