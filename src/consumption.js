export const quotas = [
  { id: 'd1Storage', group: 'D1', label: 'Almacenamiento', limit: 5, unit: 'GB' },
  { id: 'd1Read', group: 'D1', label: 'Leídas/día', limit: 5_000_000, unit: '' },
  { id: 'd1Write', group: 'D1', label: 'Escritas/día', limit: 100_000, unit: '' },
  { id: 'workers', group: 'D1', label: 'Workers/día', limit: 100_000, unit: '' },
  { id: 'r2Storage', group: 'R2', label: 'Almacenamiento/mes', limit: 10, unit: 'GB-mes' },
  { id: 'r2A', group: 'R2', label: 'Clase A/mes', limit: 1_000_000, unit: '' },
  { id: 'r2B', group: 'R2', label: 'Clase B/mes', limit: 10_000_000, unit: '' },
];
export const validUsage = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
export function percentage(value, limit) {
  return validUsage(value) && validUsage(limit) && limit > 0 ? value / limit * 100 : null;
}
export function consumptionState(metrics = {}) {
  const values = quotas.map(q => percentage(metrics[q.id]?.value, q.limit)).filter(v => v !== null);
  const max = values.length ? Math.max(...values) : null;
  const level = max === null ? 'unknown' : max >= 95 ? 'critical' : max >= 90 ? 'danger' : max >= 80 ? 'warning' : 'normal';
  return { max, level, partial: values.length < quotas.length,
    label: max === null ? 'Sin datos' : max >= 95 ? '95%+' : max >= 90 ? '90%+' : max >= 80 ? '80%+' : 'NORMAL' };
}
