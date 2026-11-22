# Fase 2: diagnóstico y corrección preparada

Fecha: 21 de noviembre de 2026. Estado: preparado localmente; no desplegado.

## Causa comprobada

Las solicitudes GET a `/`, `/api`, `/api/auth/methods` y `/api/session`
en `https://lop-planificador.lopcm.workers.dev` devolvieron 200,
`Content-Type: text/html`, servidor Cloudflare y el mismo HTML de React.
`/api/session` fue una sonda; la ruta real de sesión es `/api/auth/session`.
También se probó esta última: 200 HTML idéntico al de `/`, igual que
`/api/auth/methods`.
El HTML público referencia `index-D28_ukgd.js` e `index-BGLp55PY.css`,
los mismos nombres del `dist/index.html` local existente al iniciar la revisión.
El bundle JavaScript público y local resultó idéntico por SHA-256:
`4c560e02684a96d1a4e280f57084baf2d5b48a24c10be5c00e964e0919e1657f`.

`src/api.js` envía solicitudes relativas a `/api` y ejecuta `response.json()`.
Recibir HTML activa exactamente «El servidor devolvió una respuesta no válida».
La aplicación consulta `/api/auth/session` al arrancar. El proxy a
`127.0.0.1:3001` de `vite.config.js` solo existe durante desarrollo;
`vite build` no despliega ni inicia `server/index.js`.

Esto confirma que las rutas API probadas están siendo atendidas como frontend.
Es compatible con un fallback SPA, pero no prueba el valor interno de
`assets.not_found_handling` ni descarta un Worker personalizado mal enrutado.

## Configuración realmente verificable

El repositorio no contiene Wrangler, entrada Worker ni configuración de despliegue
Cloudflare. No hay Wrangler instalado, variables de entorno con nombres
Cloudflare/CF/WRANGLER ni configuración en las ubicaciones Wrangler consultadas.
No se consultaron valores de secretos. Sin acceso autenticado al despliegue no
se pudieron comprobar versión activa, código Worker, bindings, secretos, reglas
de assets ni existencia de un backend cloud. No se presenta una configuración
propuesta como si fuera la configuración de producción.

## Corrección mínima preparada conservando Express y SQLite

`npm start` ejecuta `server/production.js`: API existente y `dist` en el mismo
servidor. Las API desconocidas terminan en JSON y nunca en el fallback React.
Se conserva la escucha en loopback: requiere un proxy HTTPS en ese servidor.
La entrada exige Node >=20, `NODE_ENV=production`, ruta absoluta de una base
existente y orígenes HTTPS explícitos. No carga `.env` local automáticamente.
El equipo actual tiene Node 18.12.1: no se instaló ni actualizó nada.

Esta opción necesita un servidor Node independiente del PC con disco persistente
y proxy HTTPS. Es una alternativa a implementar el backend propuesto en Workers/D1;
no se ha contratado ni seleccionado alojamiento. El dominio workers.dev actual
necesitará un Worker que enrute al origen HTTPS cloud, conservando rutas, métodos,
cuerpo, cookies, Set-Cookie y redirecciones, sin caché en `/api`. No basta cambiar
la URL del frontend ni activar compatibilidad Node para trasladar SQLite nativa.
Si se exige Workers/D1 exclusivamente, hace falta portar persistencia y revisar
autenticación/OAuth; eso excede una corrección mínima de despliegue.

## Plan de traslado y reversión, pendiente de ejecutar

1. Inspeccionar en Cloudflare la versión activa, entrada, assets/fallback,
   bindings y rutas; identificar si ya existe un backend cloud aprovechable.
   No sobrescribir esa configuración sin compararla con la propuesta.
2. Seleccionar alojamiento Node >=20 con volumen persistente y HTTPS. Preparar
   dependencias desde el lockfile en el entorno de despliegue; aquí no se instalaron.
   Servir la aplicación con `npm start` detrás del proxy local, una sola instancia.
   No abrir directamente el puerto 3001 ni habilitar confianza global en proxies.
3. Antes de abrir la base en el nuevo servidor, detener escrituras y cerrar la
   instancia local; hacer copia consistente de SQLite (no copiar solo el archivo
   principal mientras haya WAL activo). Conservar respaldo inmutable y restaurar
   una copia en el volumen. `createApp` ejecuta inicializaciones/migraciones al
   abrir: probarlas primero sobre una copia y comparar integridad, usuarios,
   espacios, marcas, conexiones y borradores. No probar contra la base original.
4. Transferir secretos por el mecanismo privado del alojamiento: conservar la
   clave de cifrado y credenciales existentes, sin regenerar tokens ni usuarios.
   No copiar `.env` al bundle. Configurar `LOP_DATABASE_PATH` y el origen público
   exacto en `LOP_ALLOWED_ORIGINS`, sin comodines. Revisar callbacks HTTPS de
   OAuth y atributos existentes de cookie; registrar cualquier cambio necesario
   por separado antes de aplicarlo. No se modificaron en esta intervención.
5. Configurar el Worker para enrutar al origen cloud verificado; separar API de
   assets/fallback y desactivar caché para API. Conservar copia de la versión
   anterior antes del cambio. El origen y sus controles de acceso deben estar
   definidos antes de preparar una configuración Worker ejecutable.
6. Validar desde fuera del PC: métodos de acceso JSON 200, sesión sin cookie JSON
   401, origen no permitido 403, acceso real, persistencia tras reiniciar y OAuth
   con cuenta autorizada. Confirmar funcionamiento con el PC apagado.
7. Ante un fallo, detener escrituras cloud y volver a la versión anterior con
   su respaldo compatible; no mantener dos bases aceptando cambios ni restaurar
   encima de nuevos datos sin conciliarlos.

No se modificaron usuarios, tokens, claves, cookies, autorización ni la base real.
No se desplegó ni se activó un servicio. La corrección preparada requiere completar
el traslado y el enrutamiento; la aplicación pública todavía no está corregida.

## Validación

Pruebas HTTP públicas de solo lectura y comparación SHA-256 del bundle.
`node --test tests/production.test.js tests/backend.test.js`: pasó (ambos archivos).
La prueba nueva usa SQLite `:memory:` (frontend, JSON, sesión 401, origen rechazado,
API inexistente y precondiciones de arranque); la regresión existente usa bases
temporales. `npm run build`: pasó con dependencias preexistentes.
`git diff --check`: sin errores de espacios; avisos de conversión LF/CRLF.
No se certificó ejecución en Node >=20, despliegue ni flujos OAuth reales.

Referencias: [enrutamiento de assets](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/)
y [compatibilidad Node](https://developers.cloudflare.com/workers/runtime-apis/nodejs/).
