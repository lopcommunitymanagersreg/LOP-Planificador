Banner de consumo — configuración pendiente, sin cambios remotos

GET /api/admin/consumption usa lop_session y valida el ID autenticado contra
CONSUMPTION_ADMIN_IDS (IDs separados por coma, vacío deniega todo). No crea roles,
usuarios ni sesiones. Configurar esta variable solo mediante el proceso administrativo existente.
CF_ACCOUNT_ID identifica la cuenta. CF_METRICS_TOKEN debe ser un secreto de runtime,
con permisos de lectura Account Analytics y D1 Read para esa cuenta; nunca VITE_*.
No se necesitan instalaciones, migraciones ni cambios de usuarios para este banner.

D1: 5 GB de cuenta, 5 millones de filas leídas/día, 100 mil escritas/día.
Workers: 100 mil solicitudes/día. Día UTC. R2 Standard: 10 GB-mes,
1 millón Clase A y 10 millones Clase B por mes, compartidos en la cuenta.
El token debe cubrir toda la cuenta para que los agregados representen sus cuotas.
Las métricas Analytics oficiales pueden tener retraso y muestreo; no son una factura.
R2 operaciones usa mes calendario UTC; contrastar con el ciclo real de facturación.
R2 GB-mes es una estimación interna de máximos diarios observados por bucket / 30,
incluye metadatos y todas las clases. Requiere observaciones todos los días transcurridos
por bucket observado; puede omitir buckets sin observaciones y no certifica cobertura.
No sustituye GB actuales por GB-mes ni proyecta el resto del mes. El nivel gratuito solo
aplica a Standard. Sin historial suficiente muestra Sin datos.
Fallback Clase A/B: contadores media_operations existentes, actualizados después de
cada operación R2 confirmada. El historial anterior puede incluir intentos; no se
reescribe. No es consumo oficial de cuenta. Sin fila no se supone cero.
Se muestran también al disponer de Analytics, sin sumarlos al total oficial.
Bytes actuales: payload registrado en archivos listos y fragmentos pendientes de
esta aplicación. Es estimación interna: excluye metadatos y otros buckets y puede
diferir tras fallos parciales. No se usa para calcular GB-mes facturables.
D1 registra filas leídas/escritas desde meta de operaciones confirmadas; first usa
all para conservar metadatos. Los contadores D1 y solicitudes son parciales por
isolate y día UTC: no son persistentes ni agregados entre instancias.
Sin secretos, permisos API, datos o esquema disponible, cada métrica afectada queda
Sin datos; un valor cero solo se muestra si está explícito en una respuesta válida.
Estado: máximo porcentaje conocido, parcial si falta cualquier cuota. No garantiza
NORMAL de toda la cuenta cuando hay datos faltantes. Banner cada 3 segundos durante
actividad (interacción o mutación API confirmada durante los últimos 60 segundos).
Analytics cada 45 segundos durante actividad y cada 12 minutos en reposo. Las
consultas locales usan analytics=0; la caché oficial deduplica solicitudes concurrentes
y limita Analytics a una tanda por 45 segundos por binding/isolate, no globalmente.
Al fallar Analytics se retiran sus valores anteriores. Sin sesión no se consulta.

Validación local 2026-11-21: 16 pruebas aprobadas en consumption-live,
consumption, media, worker y google-oidc, ejecutadas directamente con node para
evitar procesos hijos del runner. Las bases de pruebas son temporales/en memoria.
Se valida además sintaxis JSX con el parser existente; renderizado visual pendiente.
Único intento de npm run build: falló cargando vite.config.js por spawn EPERM de
esbuild. El binario existente responde 0.25.12 directamente, pero spawnSync desde
Node devuelve EPERM: evidencia de restricción de subprocesos, no binario ausente.
Node local 18.12.1 está por debajo de engines >=20. No se cambiaron permisos,
dependencias ni políticas. No se reintentó compilar.
No se encontró una referencia textual R98 en los documentos locales consultados;
la implementación sigue los intervalos y restricciones explícitos de esta solicitud.

Referencias oficiales verificadas:
https://developers.cloudflare.com/d1/platform/pricing/
https://developers.cloudflare.com/d1/observability/metrics-analytics/
https://developers.cloudflare.com/workers/platform/limits/
https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/
https://developers.cloudflare.com/r2/pricing/
https://developers.cloudflare.com/r2/platform/metrics-analytics/
