import { quotas, validUsage } from '../src/consumption.js';
import { internalCounters } from './internal-consumption.mjs';

const snapshots = new WeakMap();
export async function consumptionSnapshot(env, analytics = true, now = new Date()) {
  const key = env.DB || env;
  let state = snapshots.get(key);
  if (!state) { state = {}; snapshots.set(key, state); }
  if (state.data?.checkedAt?.slice(0, 10) !== now.toISOString().slice(0, 10)) state.data = undefined;
  if (analytics && (!state.at || now.getTime() - state.at >= 45_000)) {
    if (!state.pending) {
      state.at = now.getTime();
      state.pending = collectConsumption({ ...env, DB: undefined }, fetch, now)
        .then(data => { state.data = data; }).finally(() => { state.pending = null; });
    }
    await state.pending;
  }
  const local = await collectConsumption({ DB: env.DB }, fetch, now);
  const data = structuredClone(state.data || local);
  for (const id of ['r2A', 'r2B']) if (data.metrics[id].value === null) data.metrics[id] = local.metrics[id];
  let r2CurrentBytes = { value: null, scope: 'application', source: 'internal' };
  try {
    const row = await env.DB.prepare(`SELECT SUM(bytes) AS current_bytes FROM (
      SELECT size AS bytes FROM media WHERE state='ready'
      UNION ALL SELECT p.size AS bytes FROM media_parts p JOIN media m ON m.id=p.media_id
      WHERE m.state IN ('uploading','busy'))`).bind().first();
    if (validUsage(row?.current_bytes)) r2CurrentBytes.value = row.current_bytes;
  } catch { /* Missing schema remains unavailable. */ }
  r2CurrentBytes.note = 'Bytes de payload confirmados en D1, incluidos fragmentos pendientes; no inventario oficial R2 ni metadatos. Puede diferir tras fallos parciales.';
  return { ...data, r2CurrentBytes, internal: env.DB ? { ...internalCounters(env.DB),
    r2A: local.metrics.r2A.value, r2B: local.metrics.r2B.value,
    note: 'Operaciones confirmadas en este isolate; D1 solo metadatos disponibles. No total persistente de cuenta ni sumable a Analytics.' } : null,
    checkedAt: now.toISOString() };
}

const classes = {
  A: new Set('ListBuckets PutBucket ListObjects PutObject CopyObject CompleteMultipartUpload CreateMultipartUpload LifecycleStorageTierTransition ListMultipartUploads UploadPart UploadPartCopy ListParts PutBucketEncryption PutBucketCors PutBucketLifecycleConfiguration'.split(' ')),
  B: new Set('HeadBucket HeadObject GetObject UsageSummary GetBucketEncryption GetBucketLocation GetBucketCors GetBucketLifecycleConfiguration'.split(' ')),
  free: new Set(['DeleteObject', 'DeleteBucket', 'AbortMultipartUpload']),
};
function sum(rows, field) {
  if (!Array.isArray(rows) || !rows.length || rows.length >= 10000 || rows.some(r => !validUsage(r.sum?.[field]))) throw Error('Missing data');
  return rows.reduce((total, row) => total + row.sum[field], 0);
}
export async function collectConsumption(env, fetcher = fetch, now = new Date()) {
  const metrics = Object.fromEntries(quotas.map(q => [q.id, { value: null, source: 'unavailable', updatedAt: null, scope: 'account' }]));
  const updatedAt = now.toISOString();
  const day = updatedAt.slice(0, 10);
  const month = `${updatedAt.slice(0, 7)}-01T00:00:00.000Z`;
  const set = (id, value, source = 'official', note = '') => {
    if (validUsage(value)) metrics[id] = { value, source, note, updatedAt, scope: 'account' };
  };
  const attempt = async work => { try { await work(); } catch { /* Keep unavailable; never substitute zero. */ } };
  if (env.CF_METRICS_TOKEN && /^[a-f0-9]{32}$/i.test(env.CF_ACCOUNT_ID || '')) {
    const api = async (path, body) => {
      const response = await fetcher(`https://api.cloudflare.com/client/v4/${path}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${env.CF_METRICS_TOKEN}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) throw Error('Unavailable');
      const data = await response.json();
      if (data.success === false || data.errors?.length) throw Error('Unavailable');
      return data;
    };
    const graph = async selection => {
      const data = await api('graphql', { query: `query { viewer { accounts(filter: {accountTag: "${env.CF_ACCOUNT_ID}"}) { ${selection} } } }` });
      const accounts = data.data?.viewer?.accounts;
      if (!Array.isArray(accounts) || accounts.length !== 1) throw Error('Missing account');
      return accounts[0];
    };
    await Promise.all([
      attempt(async () => {
        let total = 0;
        for (let page = 1; page <= 100; page++) {
          const data = await api(`accounts/${env.CF_ACCOUNT_ID}/d1/database?per_page=100&page=${page}`);
          if (!Array.isArray(data.result) || data.result.some(r => !validUsage(r.file_size))) throw Error('Missing size');
          total += data.result.reduce((n, r) => n + r.file_size, 0);
          if (data.result.length < 100) { set('d1Storage', total / 1e9); return; }
        }
        throw Error('Truncated');
      }),
      attempt(async () => {
        const data = await graph(`d1AnalyticsAdaptiveGroups(limit:10000, filter:{date_geq:"${day}",date_leq:"${day}"}) { sum { rowsRead rowsWritten } }`);
        set('d1Read', sum(data.d1AnalyticsAdaptiveGroups, 'rowsRead'));
        set('d1Write', sum(data.d1AnalyticsAdaptiveGroups, 'rowsWritten'));
      }),
      attempt(async () => {
        const data = await graph(`workersInvocationsAdaptive(limit:10000,filter:{datetime_geq:"${day}T00:00:00.000Z",datetime_leq:"${updatedAt}"}) { sum { requests } }`);
        set('workers', sum(data.workersInvocationsAdaptive, 'requests'));
      }),
      attempt(async () => {
        const data = await graph(`r2OperationsAdaptiveGroups(limit:10000,filter:{datetime_geq:"${month}",datetime_leq:"${updatedAt}"}) { sum { requests } dimensions { actionType } }`);
        const rows = data.r2OperationsAdaptiveGroups;
        sum(rows, 'requests');
        if (rows.some(r => !Object.values(classes).some(c => c.has(r.dimensions?.actionType)))) throw Error('Unknown operation');
        for (const type of ['A', 'B']) set(`r2${type}`, rows.filter(r => classes[type].has(r.dimensions.actionType)).reduce((n, r) => n + r.sum.requests, 0), 'official', 'Mes calendario UTC; incluye todas las clases de almacenamiento; contrastar ciclo de facturación.');
      }),
      attempt(async () => {
        const data = await graph(`r2StorageAdaptiveGroups(limit:10000,filter:{datetime_geq:"${month}",datetime_leq:"${updatedAt}"}) { max { payloadSize metadataSize } dimensions { datetime bucketName } }`);
        const rows = data.r2StorageAdaptiveGroups;
        if (!Array.isArray(rows) || !rows.length || rows.length >= 10000) throw Error('Missing history');
        const buckets = new Map();
        for (const row of rows) {
          const { datetime, bucketName } = row.dimensions || {};
          if (!bucketName || !Number.isFinite(Date.parse(datetime)) || !validUsage(row.max?.payloadSize) || !validUsage(row.max?.metadataSize)) throw Error('Invalid storage');
          const date = datetime.slice(0, 10);
          if (date < month.slice(0, 10) || date > day) throw Error('Invalid date');
          if (!buckets.has(bucketName)) buckets.set(bucketName, new Map());
          const days = buckets.get(bucketName);
          days.set(date, Math.max(days.get(date) ?? 0, row.max.payloadSize + row.max.metadataSize));
        }
        // Require an observation every elapsed UTC day for every observed bucket.
        // Observed peaks remain an estimate: sampling cannot prove billing peaks.
        if ([...buckets.values()].some(days => days.size !== now.getUTCDate())) throw Error('Incomplete history');
        const bytesDays = [...buckets.values()].reduce((n, days) => n + [...days.values()].reduce((a, b) => a + b, 0), 0);
        set('r2Storage', bytesDays / 1e9 / 30, 'internal', 'Estimación desde máximos diarios observados en API oficial, divisor 30; mes calendario UTC acumulado, día actual parcial. Puede omitir buckets sin observaciones; incluye todas las clases. No es factura ni proyección mensual.');
      }),
    ]);
  }
  // Existing application counters: legacy rows may include attempts.
  await attempt(async () => {
    if (!env.DB || (metrics.r2A.value !== null && metrics.r2B.value !== null)) return;
    const row = await env.DB.prepare('SELECT class_a, class_b FROM media_operations WHERE month=?').bind(updatedAt.slice(0, 7)).first();
    for (const type of ['A', 'B']) if (metrics[`r2${type}`].value === null && validUsage(row?.[`class_${type.toLowerCase()}`])) {
      set(`r2${type}`, row[`class_${type.toLowerCase()}`], 'internal', 'Operaciones confirmadas de esta aplicación; historial previo puede incluir intentos. No cubre la cuenta.');
      metrics[`r2${type}`].scope = 'application';
    }
  });
  return { metrics, checkedAt: updatedAt, updatedAt: Object.values(metrics).some(m => m.updatedAt) ? updatedAt : null,
    notice: 'Cuotas gratuitas compartidas por cuenta. Día UTC; R2 mes calendario UTC; nivel gratuito solo Standard. GB-mes estimado desde historial diario observado; Sin datos si incompleto. Analytics puede tener retraso o muestreo. Contrastar ciclo de facturación.' };
}
