import React, { useEffect, useRef, useState } from 'react';
import { apiRequest } from './api.js';
import { quotas, percentage, consumptionState } from './consumption.js';
import './consumption.css';
import { consumptionTiming } from './consumption-polling.js';

const number = value => new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2, notation: value >= 10000 ? 'compact' : 'standard' }).format(value);
function Disks() {
  return <svg className="consumption-disks" viewBox="0 0 40 44" aria-hidden="true"><ellipse cx="20" cy="8" rx="17" ry="6" /><path d="M3 8v27c0 8 34 8 34 0V8M3 17c0 8 34 8 34 0M3 26c0 8 34 8 34 0" /></svg>;
}
export function ConsumptionBannerView({ data, message = '' }) {
  const metrics = data?.metrics || {};
  const state = consumptionState(metrics);
  const [expanded, setExpanded] = useState(false);
  const bannerRef = useRef(null);
  useEffect(() => {
    const banner = bannerRef.current;
    if (!banner) return;
    const syncHeight = () => document.documentElement.style.setProperty('--consumption-banner-height', `${Math.ceil(banner.getBoundingClientRect().height)}px`);
    syncHeight();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(syncHeight) : null;
    observer?.observe(banner);
    window.addEventListener('resize', syncHeight);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', syncHeight);
      document.documentElement.style.removeProperty('--consumption-banner-height');
    };
  }, []);
  const groupSummary = group => {
    const groupQuotas = quotas.filter(q => q.group === group);
    const values = groupQuotas.map(q => percentage(metrics[q.id]?.value, q.limit)).filter(value => value !== null);
    if (!values.length) return 'Sin datos';
    return `${number(Math.max(...values))}%${values.length < groupQuotas.length ? ' parcial' : ''}`;
  };
  const updated = data?.updatedAt && Number.isFinite(Date.parse(data.updatedAt)) ? new Date(data.updatedAt).toLocaleString('es-CO') : 'Sin datos';
  return <section className="consumption-banner" aria-label="Consumo Cloudflare" ref={bannerRef} data-expanded={expanded}>
    <button type="button" className={`consumption-summary consumption-${state.level}`} aria-controls="consumption-detail" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <span><strong>D1</strong> {groupSummary('D1')}</span>
      <span><strong>R2</strong> {groupSummary('R2')}</span>
      <strong>{expanded ? 'Ocultar' : 'Consumo'} <span aria-hidden="true">{expanded ? '▴' : '▾'}</span></strong>
    </button>
    <div className="consumption-strip" id="consumption-detail">
      {['D1', 'R2'].map(group => <div className="consumption-half" data-group={group} key={group}>
        <strong className="consumption-name"><Disks /><span>{group}</span></strong>
        {quotas.filter(q => q.group === group).map(q => {
          const metric = metrics[q.id];
          const percent = percentage(metric?.value, q.limit);
          const source = metric?.source === 'official' ? 'Oficial' : metric?.source === 'internal' ? 'Estimación interna' : 'Sin datos';
          const label = `${q.label}: ${percent === null ? 'Sin datos' : number(metric.value)} / ${number(q.limit)} ${q.unit}${percent === null ? '' : ` · ${source}`}`;
          return <div className="consumption-metric" key={q.id} title={`${label}. ${metric?.note || ''} Ámbito: ${metric?.scope === 'application' ? 'aplicación' : 'cuenta'}.`}>
            <span className="consumption-label">{q.label}</span>
            <span className="consumption-value">{percent === null ? 'Sin datos' : number(metric.value)} / {number(q.limit)}{q.unit ? ` ${q.unit}` : ''}</span>
            {percent !== null && <small className="consumption-source">{source}</small>}
            {q.id === 'r2Storage' && <small title={data?.r2CurrentBytes?.note}>Actual: {typeof data?.r2CurrentBytes?.value === 'number' ? `${number(data.r2CurrentBytes.value)} bytes (app)` : 'Sin datos'} · estimación</small>}
            {['r2A', 'r2B'].includes(q.id) && <small title="Confirmadas desde este cambio; historial previo puede incluir intentos. Solo esta aplicación.">Local (histórico mixto): {typeof data?.internal?.[q.id] === 'number' ? number(data.internal[q.id]) : 'Sin datos'}</small>}
            <span className="consumption-track" role="meter" aria-label={q.label} aria-valuemin={0} aria-valuemax={100} {...(percent === null ? { 'aria-valuetext': 'Sin datos' } : { 'aria-valuenow': Math.min(100, percent), 'aria-valuetext': `${number(percent)}% · ${source}` })}>
              <i style={{ width: `${percent === null ? 0 : Math.min(100, percent)}%` }} />
            </span>
          </div>;
        })}
      </div>)}
      <div className={`consumption-status consumption-${state.level}`} role="status" title={data?.notice || message}>
        <strong>{state.label}{state.max === null ? '' : ` · ${number(state.max)}%`}</strong>
        <small>{state.partial && state.max !== null ? 'Parcial · ' : ''}Cuotas de cuenta compartidas</small>
        <small>Actualización: {updated}</small>
        {data?.internal && <small title={data.internal.note}>Local parcial D1: {number(data.internal.rowsRead)} leídas · {number(data.internal.rowsWritten)} escritas · {number(data.internal.requests)} solicitudes</small>}
        {message && <small>{message}</small>}
      </div>
    </div>
  </section>;
}
export default function ConsumptionBanner({ sessionKey }) {
  const [result, setResult] = useState({});
  useEffect(() => {
    let active = true;
    setResult({ sessionKey });
    if (!sessionKey) return;
    let lastActivity = Date.now(), lastAnalytics = -Infinity, timer, pending = false;
    const activity = () => {
      const wasActive = consumptionTiming(lastActivity).active;
      lastActivity = Date.now();
      if (!wasActive) schedule();
    };
    const schedule = () => {
      window.clearTimeout(timer);
      if (active) timer = window.setTimeout(refresh, consumptionTiming(lastActivity).banner);
    };
    const refresh = async () => {
      if (pending || !active) return;
      pending = true;
      try {
        const analytics = Date.now() - lastAnalytics >= consumptionTiming(lastActivity).analytics;
        if (analytics) lastAnalytics = Date.now();
        const data = await apiRequest(`/admin/consumption${analytics ? '' : '?analytics=0'}`);
        if (active) setResult({ sessionKey, data });
      } catch (error) {
        if (active) setResult({ sessionKey, message: error.status === 403 ? 'Solo administradores' : 'Sin datos · servicio no disponible' });
      } finally {
        pending = false;
        schedule();
      }
    };
    const events = ['pointerdown', 'keydown', 'scroll', 'lop:operation'];
    events.forEach(event => window.addEventListener(event, activity));
    refresh();
    return () => { active = false; window.clearTimeout(timer); events.forEach(event => window.removeEventListener(event, activity)); };
  }, [sessionKey]);
  if (!sessionKey) return null;
  return <ConsumptionBannerView key={sessionKey} {...(result.sessionKey === sessionKey ? result : {})} />;
}
