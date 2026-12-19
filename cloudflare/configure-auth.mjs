// Run from the repository root. No credential values are printed, saved in
// Git, or supplied as command-line arguments. Reuses the existing .env.
import fs from 'node:fs';
import { parseEnv } from 'node:util';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const callback = 'https://lop-planificador.lopcm.workers.dev/api/auth/google/callback';
const configPath = 'cloudflare/wrangler.toml';
const googleOnly = process.argv.includes('--google-only');
const database = 'lop-planificador-db';
const start = Date.now();
let stage = 'Preparando credenciales';
const time = () => new Date(Date.now() - start).toISOString().slice(11,19);
const timer = setInterval(() => console.log(stage + ' | Tiempo: ' + time()), 1000);
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

function wrangler(args, stdin, quiet = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(npx, ['--yes','wrangler@4.166.0',...args,'--config',configPath], {
      cwd: process.cwd(), shell: process.platform === 'win32', windowsHide: true,
      env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' },
      stdio: ['pipe','pipe','pipe'],
    });
    let out='', err='';
    child.stdout.on('data', v => { out += v.toString('utf8'); });
    child.stderr.on('data', v => { err += v.toString('utf8'); });
    child.on('error', () => reject(Error('No se pudo iniciar Wrangler.')));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin || '');
    child.on('close', code => {
      if (code !== 0) {
        if (!quiet) console.log((out + '\n' + err).trim());
        reject(Error('Wrangler devolvió código ' + code + '.'));
        return;
      }
      resolve(out);
    });
  });
}

try {
  const config = fs.readFileSync(configPath,'utf8');
  if (!/^name\s*=\s*"lop-planificador"\s*$/m.test(config) || !config.includes('22d2a6c2-290c-4db5-9675-c21d73691731')) {
    throw Error('El destino no coincide con el Worker y D1 autorizados.');
  }
  const local = fs.existsSync('.env') ? parseEnv(fs.readFileSync('.env','utf8')) : {};
  const env = { ...local };
  const names = googleOnly ? ['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET'] : ['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','GOOGLE_REDIRECT_URI','SMTP_HOST','SMTP_PORT','SMTP_USER','SMTP_PASSWORD','SMTP_FROM'];
  for (const name of names) {
    if (!env[name] && process.env[name]) env[name] = process.env[name];
  }
  const present = name => typeof env[name] === 'string' && !!env[name].trim() && !/^(your[-_]|example|changeme|replace[-_]|tu[-_])/i.test(env[name].trim());
  const googleKeys = ['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET'];
  const smtpKeys = ['SMTP_HOST','SMTP_PORT','SMTP_USER','SMTP_PASSWORD','SMTP_FROM'];
  const googleMissing = googleKeys.filter(k => !present(k));
  const mailMissing = smtpKeys.filter(k => !present(k));
  const values = {};
  if (!googleMissing.length && /\.apps\.googleusercontent\.com$/.test(env.GOOGLE_CLIENT_ID.trim())) {
    // Keep the client ID and secret from the same existing OAuth client.
    values.GOOGLE_CLIENT_ID = env.GOOGLE_CLIENT_ID.trim();
    values.GOOGLE_CLIENT_SECRET = env.GOOGLE_CLIENT_SECRET.trim();
    values.GOOGLE_REDIRECT_URI = callback;
    console.log('Google: credenciales existentes listas para el destino definitivo.');
  } else console.log('Google: falta un cliente OAuth web válido: ' + (googleMissing.join(', ') || 'GOOGLE_CLIENT_ID'));

  if (googleOnly) {
    if (!values.GOOGLE_CLIENT_ID) throw Error('No se encontraron las credenciales de Google en .env ni en el entorno. No se modificó Cloudflare.');
    stage = 'Activando exclusivamente Google en el Worker real';
    await wrangler(['secret','bulk'], JSON.stringify(values), true);
    console.log('Google: configuración aplicada sin mostrar valores secretos.');
    stage = 'Consultando disponibilidad publicada';
    const response = await fetch('https://lop-planificador.lopcm.workers.dev/api/auth/methods', { cache:'no-store', signal:AbortSignal.timeout(10000) });
    if (!response.ok) throw Error('No se pudo confirmar la disponibilidad del Worker.');
    const result = await response.json();
    console.log('Botón Google: ' + (result.google === true ? 'HABILITADO POR EL SERVIDOR' : 'AÚN NO HABILITADO'));
    console.log('Callback HTTPS que debe estar autorizado en el cliente web de Google: ' + callback);
    console.log('No se modificaron D1, usuarios, contraseñas ni configuración de correo.');
    if (result.google !== true) throw Error('El servidor aún no reconoce la configuración Google.');
  } else {
  if (!mailMissing.length && env.SMTP_HOST.trim().toLowerCase() === 'smtp.gmail.com' && ['465','587'].includes(env.SMTP_PORT.trim())) {
    const sender = /<([^<>]+)>$/.exec(env.SMTP_FROM.trim())?.[1] || env.SMTP_FROM.trim();
    if (sender.trim().toLowerCase() === env.SMTP_USER.trim().toLowerCase() && !/[\r\n]/.test(env.SMTP_FROM)) {
      for (const name of smtpKeys) values[name] = env[name].trim();
      // Gmail supports implicit TLS on 465. Do not transmit the password in cleartext.
      values.SMTP_PORT = '465';
      console.log('Correo: configuración SMTP existente lista para TLS.');
    } else console.log('Correo: SMTP_FROM no coincide con la cuenta remitente autorizada.');
  } else console.log('Correo: falta configurar Gmail SMTP: ' + (mailMissing.join(', ') || 'SMTP_HOST/SMTP_PORT'));

  if (!Object.keys(values).length) throw Error('No hay credenciales completas para trasladar; no se hicieron cambios.');

  stage = 'Registrando punto de recuperación existente de D1';
  const point = await wrangler(['d1','time-travel','info',database,'--json']);
  const pointData = JSON.parse(point);
  console.log('Punto de recuperación remoto: ' + JSON.stringify(pointData));

  stage = 'Revisando migración de autenticación';
  const pending = await wrangler(['d1','migrations','list',database,'--remote']);
  const names = [...new Set(pending.match(/\b\d{4}_[A-Za-z0-9_-]+\.sql\b/g) || [])];
  if (names.some(name => name !== '0005_auth_recovery.sql')) throw Error('Hay migraciones distintas de 0005 pendientes. No se aplicaron.');
  if (names.includes('0005_auth_recovery.sql')) {
    stage = 'Aplicando esquema no destructivo de recuperación';
    console.log(await wrangler(['d1','migrations','apply',database,'--remote']));
  }

  stage = 'Conservando secretos existentes';
  const secretList = JSON.parse(await wrangler(['secret','list','--format','json'], undefined, true));
  if (!Array.isArray(secretList)) throw Error('No se pudo leer la lista de secretos.');
  const existing = new Set(secretList.map(s => s.name));
  // Never rotate a previously configured recovery key.
  if (!existing.has('AUTH_CODE_KEY')) values.AUTH_CODE_KEY = randomBytes(32).toString('hex');

  stage = 'Configurando credenciales en el Worker real';
  // The JSON is sent exclusively to Wrangler's stdin. No temporary plaintext file.
  await wrangler(['secret','bulk'], JSON.stringify(values), true);
  console.log('Cloudflare: configuración aplicada sin mostrar valores secretos.');
  for (const name of Object.keys(values)) console.log('Configurada: ' + name);
  if (values.GOOGLE_CLIENT_ID) console.log('Callback que debe estar autorizado en el cliente web de Google: ' + callback);
  console.log('No se importaron ni modificaron usuarios de la base de datos.');
  stage = 'Consultando disponibilidad publicada';
  const response = await fetch('https://lop-planificador.lopcm.workers.dev/api/auth/methods', { cache:'no-store', signal:AbortSignal.timeout(10000) });
  const result = await response.json();
  console.log('Disponibilidad publicada: ' + JSON.stringify({ google: result.google === true, emailDelivery: result.emailDelivery === true }));
  if (!response.ok) throw Error('La consulta al Worker no fue correcta.');
  }
} catch (error) {
  console.error('CONFIGURACIÓN INCOMPLETA: ' + error.message);
  process.exitCode = 1;
} finally {
  clearInterval(timer);
  console.log('Tiempo total: ' + time());
}
