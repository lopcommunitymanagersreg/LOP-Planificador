# Worker nativo, fase 2

Worker sin dependencias Node ni Express. D1 almacena usuarios y sesiones;
ASSETS sirve el build React de ../dist. Las API desconocidas devuelven JSON 404.

## Google OpenID Connect

GET /api/auth/google inicia el login; GET /api/auth/google/callback lo completa.
Se conservan las rutas, variables GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET y
GOOGLE_REDIRECT_URI y scopes openid email profile del flujo original compatible.
No se reutilizan tokens, scopes, permisos ni configuraciones de YouTube.
No hay acceso offline ni almacenamiento de access tokens o refresh tokens.

La configuracion debe estar en bindings del Worker, con el secreto en un binding
secreto. No se leen ni copian secretos locales. GOOGLE_REDIRECT_URI debe ser HTTPS,
del mismo origen del sitio y terminar exactamente en /api/auth/google/callback,
sin query ni fragmento. /api/auth/methods anuncia Google solo con configuracion valida;
esto no comprueba que Google haya registrado las credenciales o el callback.

La migracion 0003 crea transacciones OIDC: state aleatorio hasheado, vinculacion al
navegador mediante cookie aleatoria hasheada, verifier PKCE y nonce. Caducan a los
10 minutos y se consumen atomicamente con DELETE RETURNING antes del intercambio.
El inicio elimina transacciones vencidas. La cookie temporal es Secure, HttpOnly,
SameSite=Lax y limitada al callback. El callback permite el GET de regreso entre
sitios; las otras API conservan su comprobacion de origen.

El intercambio usa PKCE S256. Web Crypto verifica RS256 con las claves del endpoint
JWKS fijo de Google, issuer, audience/azp, expiracion, iat, nbf si existe, nonce y
subject. No se siguen redirecciones del proveedor; sus peticiones tienen timeout.
Se consultan las claves en cada validacion, incluida su rotacion, sin cache local.
Referencia: https://developers.google.com/identity/openid-connect/openid-connect

Solo users.google_sub previamente vinculado de forma autorizada y email_verified=1
permite emitir una sesion. No hay vinculacion HTTP, registro ni coincidencia por email.
El propietario debe establecer y revisar esos vinculos en una intervencion autorizada
separada; la migracion no contiene usuarios ni asigna subjects. No se debe poblar
este campo deduciendo identidades por email. Si no hay vinculos, nadie entra con Google.

Se reutiliza persistence.mjs: token aleatorio de 32 bytes, solo SHA-256 en D1 y
caducidad de 14 dias. El login revoca la sesion anterior presentada y emite
lop_session con Path=/, Secure, HttpOnly y SameSite=Lax. POST /api/auth/logout exige
Origin del sitio, revoca la sesion presentada y borra su cookie. No cierra otras
sesiones ni la cuenta Google. Los fallos del callback borran la cookie temporal y
redirigen a /?auth=google-error sin exponer credenciales o detalles internos.

## Migraciones y pruebas locales

0001 y 0002 conservan el esquema de usuarios y sesiones. 0003 solo agrega estructura
OIDC. No se aplicaron migraciones a D1 real ni a la SQLite original.

Ejecutar sin instalar:

    node cloudflare/google-oidc.test.mjs
    node cloudflare/worker.test.mjs
    node cloudflare/persistence.test.mjs

Las pruebas usan SQLite aislada con adaptador D1, claves RSA efimeras y proveedor
simulado; no contactan Google ni leen usuarios o secretos reales. Cubren firma y
claims, PKCE, vinculacion al navegador, replay, vencimiento, errores del proveedor,
subject no autorizado aun con email coincidente, cookies, sesiones y logout.
La prueba de persistencia usa una base temporal que reabre y elimina, preservando
literalmente el hash scrypt sintetico. No certifican el runtime de Cloudflare.

Pendiente: verificar cuenta e historial remoto de la D1, revisar vinculos autorizados,
configurar credenciales y callback Google y validar con Workers/D1 y navegador reales.
D1 configurada segun los datos del propietario: lop-planificador-db,
UUID 22d2a6c2-290c-4db5-9675-c21d73691731; no crear otra base.

El login por password sigue sin implementarse en Workers: scrypt original
N=32768,r=8,p=1 no se cambia ni sustituye. La medicion local previa de CPU no
certifica su ajuste al presupuesto de Workers Free. Express, SQLite original,
usuarios y secretos permanecen intactos.

## GitHub a Cloudflare: configuracion preparada, sin ejecutar

En Workers & Pages abrir **el Worker existente lop-planificador**, Settings > Builds,
y conectar el repositorio GitHub correcto. No usar Create Worker, Pages, entornos
con sufijos ni auto-configuracion. Elegir la rama de produccion del repositorio,
directorio raiz `/`, Node 22 y los comandos siguientes (desde la raiz):

```sh
# Instalacion exclusiva del entorno CI futuro; no ejecutada durante esta fase.
npm ci
# Build command de Workers Builds:
npm run build:cloudflare
# Deploy command de Workers Builds:
npm run deploy:cloudflare
```

Workers Builds gestiona la instalacion antes del build: no duplicar npm ci si ya
lo ejecuta. El deploy usa Wrangler 4 mediante npx (lo obtiene en ese CI futuro),
con --config explicito. El preflight local exige el nombre, rutas, binding DB,
UUID y dist/index.html antes de invocar Wrangler; no consulta recursos remotos.
No confirma que el UUID pertenezca a la cuenta correcta ni que el build sea reciente.
No conectar dos sistemas de despliegue simultaneos; no se necesita GitHub Actions.
Desactivar builds de ramas no productivas y previews para evitar acceso a la D1 real.
Conectar GitHub o habilitar builds puede disparar un despliegue: hacerlo solo tras
la revision final del propietario y la preparacion de bindings y esquema.

### D1 y variables de runtime

En la cuenta que contiene lop-planificador, consultar el binding DB y copiar el
UUID de **esa base existente** a database_id en wrangler.toml; comprobar tambien
database_name con su nombre real. El UUID no es un secreto y puede versionarse.
No usar d1 create, importar SQLite ni copiar usuarios para resolver el marcador.
El esquema de esa D1 debe ser compatible con persistence.mjs y las migraciones;
una base con otro esquema requiere una revision independiente antes de continuar.

En Settings > Variables and Secrets del Worker, configurar GOOGLE_CLIENT_ID y
GOOGLE_REDIRECT_URI como variables de runtime y GOOGLE_CLIENT_SECRET como secreto.
keep_vars=true conserva las variables del dashboard; Wrangler conserva los secretos.
No poner credenciales en [vars], VITE_*, GitHub, logs ni comandos con valores inline.
La URI es https://<dominio-real>/api/auth/google/callback y debe registrarse igual
en el cliente web OAuth de Google. No hacen falta secretos adicionales para sesiones:
se conserva lop_session y sus hashes D1. Las sesiones de SQLite local no se trasladan
automaticamente ni se regeneran usuarios. Se requieren google_sub autorizados ya
vinculados y email_verified=1; no vincular por coincidencia de email.

Las credenciales de build no son bindings del Worker. Usar la autorizacion de
Workers Builds limitada a esta cuenta/Worker; si se configura un token propio,
guardarlo solo como secreto CI con privilegios minimos. Nunca incluir .env ni
.dev.vars; ambos estan ignorados, al igual que el estado local .wrangler.

### Migraciones: operacion manual posterior, nunca parte del deploy

Antes de cualquier escritura, verificar cuenta, UUID, esquema y respaldo recuperable
mediante D1 Time Travel/export seguro. Revisar las tres migraciones y su historial:
0001 crea tablas de autenticacion, 0002 agrega indice y 0003 transacciones OIDC.
Si las tablas ya existen sin historial Wrangler, detenerse y conciliar el historial
y esquema; no reaplicar, borrar tablas ni marcar migraciones a ciegas.
Comandos preparados para una intervencion autorizada posterior, **no ejecutados**:

```sh
npx --yes wrangler@4 d1 migrations list DB --remote --config cloudflare/wrangler.toml
# Solo tras revision del historial, respaldo y autorizacion de escritura:
npx --yes wrangler@4 d1 migrations apply DB --remote --config cloudflare/wrangler.toml
```

No hay migraciones automaticas en build/deploy. Verificar despues, en intervencion
autorizada, SPA, /api/* JSON, login Google, cookie, sesion y logout en el dominio real.
La API del Worker sigue limitada a autenticacion; las demas rutas Express no se
publican por esta integracion y responderan JSON 404.

Prueba nueva sin instalar ni compilar: `npm run test:cloudflare-deployment`.
Fuentes: [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/),
[comandos CI](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/),
[Wrangler](https://developers.cloudflare.com/workers/wrangler/configuration/).
# Fase 2: medios privados R2 Standard (preparacion local)

`MEDIA` apunta al futuro `lop-planificador-media`. Esta declaracion no crea el
bucket. No se han aplicado migraciones ni habilitado endpoints publicos R2.
La migracion nueva es `migrations/0004_media.sql`; conserva usuarios, hashes y
sesiones existentes. Todo acceso usa la cookie `lop_session` y valida su vigencia
en D1. Las mutaciones exigen `Origin` del mismo sitio. El permiso disponible es
propiedad del archivo: no hay acceso administrativo implicito ni acceso entre usuarios.

API (JSON sin cache; todos los ejemplos requieren sesion):

| Metodo y ruta | Uso |
| --- | --- |
| POST /api/media | Iniciar con `{name,mime,size,partSize?}`; devuelve id, cantidad y tamano de partes |
| PUT /api/media/:id/parts/:numero | Bytes de una parte, con Content-Length exacto |
| POST /api/media/:id/complete | Completar usando exclusivamente los ETags guardados en D1 |
| DELETE /api/media/:id | Cancelar una subida incompleta propia |
| GET /api/media | Hasta 100 archivos propios; cursor `?before=<created_at>` |
| GET /api/media/:id | Estado y partes persistidas para reanudar |
| POST /api/media/cleanup | Abortar hasta 50 subidas propias sin actividad durante 24 horas |
| GET /api/media/usage | Reservas globales, espacio propio, operaciones mensuales y advertencias |

Imagenes JPEG/PNG/WebP/GIF y videos MP4/WebM/QuickTime. El MIME declarado es
una validacion de metadatos, no una inspeccion antivirus ni del contenido.
Incluso archivos pequenos usan una sola parte multipart. Las partes intermedias
deben tener el mismo tamano (minimo 5 MiB); cada parte tiene maximo **50 MB
decimales (50.000.000 bytes)**. La ultima puede ser menor. Maximo 10.000 partes.
Los cuerpos se leen con limite real, aunque el cliente declare otra longitud.
Los objetos quedan en R2 Standard con claves generadas por el servidor.
No se entregan URLs publicas, credenciales R2, claves ni upload IDs.

Un cambio atomico de estado en D1 serializa operaciones sobre una subida.
Ante resultado ambiguo de finalizacion, queda `busy`: no reintentar borrando
el objeto. Pendiente implementar reconciliacion operativa de `busy`, `initiating`
y `failed` contra R2, con comprobacion de objeto y upload ID antes de cambiar
estados. Una caida entre R2 y D1 puede requerir intervencion manual. La limpieza
actual solo procesa `uploading`; es explicita, por usuario, sin cron remoto.
Al aprovisionar en el futuro, verificar/configurar una regla de ciclo de vida
para abortar multipart huerfanos (R2 normalmente los aborta tras 7 dias).

No hay eliminacion de objetos completos ni eliminacion automatica. Para habilitarla
en una fase posterior se necesitan confirmaciones reales, verificables y persistidas
de publicacion en **todas** las redes seleccionadas. Un estado enviado por el cliente
no constituye confirmacion. Actualmente no existe esa integracion en este Worker.

El contador reserva el tamano total de cada subida no abortada/borrada, incluso
incompletas y fallidas, y cuenta intentos de operaciones clase A antes de llamar
R2. Los listados/estados actuales consultan D1, no R2; por eso no generan clase B.
Se advierte desde el 80% de 10 GB, 1 millon A y 10 millones B mensuales.
Son estimaciones locales conservadoras, no facturacion GB-mes ni garantias:
otros buckets, operaciones externas, cargas incompletas y fallos de reconciliacion
pueden alterar el consumo. Contrastar con metricas de cuenta Cloudflare; no se
promete costo cero. Referencias verificadas:
[API Workers R2](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
y [precios Standard](https://developers.cloudflare.com/r2/pricing/).

Pruebas sin red, instalaciones ni recursos reales: `node cloudflare/media.test.mjs`.
Usan R2 simulado y un adaptador D1 sobre SQLite exclusivamente en memoria.
Pendientes: aprovisionamiento privado y aplicacion autorizada de la migracion,
pruebas de runtime real, interfaz de subida, metricas de cuenta y reconciliacion.

## Restauración de acceso en el Worker definitivo (18/12/2026)

El módulo `auth-recovery.mjs` traslada las rutas POST de contraseña (login, solicitud de código y cambio de contraseña), conserva scrypt N=32768/r=8/p=1 y exige origen HTTPS exacto. La migración 0005 añade únicamente tablas de recuperación y límites de solicitudes; no modifica usuarios existentes. Los códigos se autentican con HMAC (AUTH_CODE_KEY separado de las credenciales de proveedores), caducan y se consumen en una transacción D1 al cambiar la contraseña y revocar sesiones. Se usa Gmail SMTP con TLS implícito en 465, reutilizando las credenciales autorizadas existentes; no se envían correos por un proveedor simulado ni se debilita TLS.

El propietario ha autorizado recuperar la configuración vigente desde su PC. Desde la raíz y con la sesión Wrangler previamente autorizada: `node cloudflare/configure-auth.mjs`. El asistente local de configuración selecciona exclusivamente las variables GOOGLE_CLIENT_* y SMTP_* existentes, ingresa la URI de callback definitiva, conserva la clave de recuperación si ya existe, consulta el punto de recuperación de D1 y aplica únicamente la migración 0005 si está pendiente. Los secretos se entregan a Wrangler por stdin, sin valores en Git, logs ni argumentos. No se configura ningún proveedor con valores de ejemplo. La URI debe estar registrada en el cliente web de Google: `https://lop-planificador.lopcm.workers.dev/api/auth/google/callback`. No se crean clientes OAuth duplicados ni se transfieren usuarios con este comando.

La disponibilidad del correo requiere esquema y configuración SMTP real. La creación de cuentas nuevas continúa deshabilitada en el Worker mientras se preservan e incorporan los usuarios anteriores; no anunciar una ruta inexistente. El cliente sigue permitiendo el registro en el backend local compatible. La verificación de login, acceso a espacios, CPU real de scrypt y entrega SMTP todavía debe efectuarse con las cuentas y datos autorizados originales. La API de datos/espacios y la transferencia de registros existentes siguen pendientes; no equivale a certificar el acceso completo.
