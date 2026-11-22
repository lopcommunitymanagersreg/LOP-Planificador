import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Local preflight only: never reads credentials or calls Cloudflare.
export function validateDeployment(config, hasBuild) {
  const required = [
    /^name\s*=\s*"lop-planificador"\s*$/m,
    /^main\s*=\s*"worker\.mjs"\s*$/m,
    /^keep_vars\s*=\s*true\s*$/m,
    /\[assets\][\s\S]*?directory\s*=\s*"\.\.\/dist"/,
    /binding\s*=\s*"ASSETS"/,
    /not_found_handling\s*=\s*"single-page-application"/,
    /run_worker_first\s*=\s*\["\/api",\s*"\/api\/\*"\]/,
    /\[\[d1_databases\]\][\s\S]*?binding\s*=\s*"DB"/,
    /^migrations_dir\s*=\s*"migrations"\s*$/m,
  ];
  if (!required.every(pattern => pattern.test(config))) throw new Error('Configuracion de despliegue inesperada; revisar Worker, assets y DB.');
  if (!/^database_id\s*=\s*"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"\s*$/im.test(config)) {
    throw new Error('Configura database_id con el UUID verificado de la D1 existente.');
  }
  if (!hasBuild) throw new Error('Falta dist/index.html; ejecutar npm run build:cloudflare.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    validateDeployment(readFileSync(new URL('./wrangler.toml', import.meta.url), 'utf8'),
      existsSync(new URL('../dist/index.html', import.meta.url)));
    console.log('Configuracion local lista; identidad remota y secretos requieren verificacion del propietario.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
