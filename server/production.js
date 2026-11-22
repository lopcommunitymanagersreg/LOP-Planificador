import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApp, listenOnFixedPort } from './index.js';

const defaultDist = fileURLToPath(new URL('../dist/', import.meta.url));

// Keep API requests out of the SPA fallback, including unknown API routes.
export function serveFrontend(app, directory = defaultDist) {
  const index = resolve(directory, 'index.html');
  if (!existsSync(index)) throw new Error('Falta dist/index.html. Compila el frontend antes del despliegue.');
  app.use('/api', (_request, response) => {
    response.status(404).json({ error: 'Ruta API no encontrada.' });
  });
  app.use(express.static(directory, { index: false }));
  app.get('*', (_request, response) => response.sendFile(index));
  return app;
}

export function validateProduction(environment = process.env) {
  if (environment.NODE_ENV !== 'production') throw new Error('Se requiere NODE_ENV=production.');
  if (!environment.LOP_DATABASE_PATH || !isAbsolute(environment.LOP_DATABASE_PATH)
    || !existsSync(environment.LOP_DATABASE_PATH)) {
    throw new Error('LOP_DATABASE_PATH debe apuntar a la copia SQLite existente en un volumen persistente.');
  }
  const origins = environment.LOP_ALLOWED_ORIGINS?.split(',').map((value) => value.trim());
  if (!origins?.length || origins.some((origin) => {
    try { const url = new URL(origin); return url.protocol !== 'https:' || url.origin !== origin; }
    catch { return true; }
  })) throw new Error('LOP_ALLOWED_ORIGINS debe enumerar los orígenes HTTPS exactos del despliegue.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let app;
  try {
    if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Se requiere Node.js 20 o superior.');
    validateProduction();
    // Validate the build before opening the migrated database.
    if (!existsSync(resolve(defaultDist, 'index.html'))) throw new Error('Falta dist/index.html.');
    app = serveFrontend(createApp());
    const server = await listenOnFixedPort(app, 3001);
    console.log('LOP producción disponible en 127.0.0.1:3001 detrás del proxy HTTPS.');
    let closing = false;
    const close = () => {
      if (closing) return;
      closing = true;
      server.close(() => app.locals.database.close());
    };
    process.on('SIGINT', close);
    process.on('SIGTERM', close);
  } catch (error) {
    app?.locals.database.close();
    console.error(error.message);
    process.exitCode = 1;
  }
}
