// Per-binding, per-isolate confirmed metadata; no schema changes or synthetic rows.
const counters = new WeakMap();
export function internalCounters(db) {
  const day = new Date().toISOString().slice(0, 10);
  let value = counters.get(db);
  if (!value || value.day !== day) {
    value = { day, rowsRead: 0, rowsWritten: 0, requests: 0 };
    counters.set(db, value);
  }
  return value;
}
export function measuredDB(db) {
  const originals = new WeakMap();
  const record = result => {
    const count = internalCounters(db);
    if (Number.isFinite(result?.meta?.rows_read)) count.rowsRead += result.meta.rows_read;
    if (Number.isFinite(result?.meta?.rows_written)) count.rowsWritten += result.meta.rows_written;
  };
  const wrap = statement => {
    const proxy = new Proxy(statement, { get(target, key) {
    if (key === 'bind') return (...args) => wrap(target.bind(...args));
    if (['run', 'all', 'raw', 'first'].includes(key)) return async (...args) => {
      const withMetadata = key === 'first' && typeof target.all === 'function';
      const result = await (withMetadata ? target.all() : target[key](...args));
      record(result);
      if (withMetadata) {
        const row = result.results?.[0] ?? null;
        return row === null || args[0] === undefined ? row : row[args[0]];
      }
      return result;
    };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
    } });
    originals.set(proxy, statement);
    return proxy;
  };
  return new Proxy(db, { get(target, key) {
    if (key === 'prepare') return (...args) => wrap(target.prepare(...args));
    if (key === 'batch') return async (statements) => {
      const results = await target.batch(statements.map(item => originals.get(item) || item));
      for (const result of results) record(result);
      return results;
    };
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
