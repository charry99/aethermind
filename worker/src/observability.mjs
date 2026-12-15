// Phase 14 observability: correlation IDs + structured logs + real request metrics.
// Metrics count only requests this isolate actually served. No invented uptime/volume.
// Logs never include query strings, bodies, tokens, or passwords.
const startedAt = Date.now();
const counters = { requests: 0, errors: 0, byStatus: {}, byRoute: {}, durationMsTotal: 0, durationMsMax: 0 };
export function correlationId(req) {
  const given = req.headers.get('x-request-id') || '';
  if (/^[A-Za-z0-9_-]{8,64}$/.test(given)) return given;
  return 'req_' + [...crypto.getRandomValues(new Uint8Array(12))].map(x => x.toString(16).padStart(2,'0')).join('');
}
const routeKey = p => p.replace(/\/[A-Za-z0-9_-]{6,}(?=\/|$)/g, '/:id');
export function observe({ requestId, method, path, status, durationMs }) {
  counters.requests++;
  if (status >= 500) counters.errors++;
  counters.byStatus[status] = (counters.byStatus[status] || 0) + 1;
  const k = method + ' ' + routeKey(path);
  counters.byRoute[k] = (counters.byRoute[k] || 0) + 1;
  counters.durationMsTotal += durationMs;
  counters.durationMsMax = Math.max(counters.durationMsMax, durationMs);
  if (status >= 500 || durationMs > 1000)
    console.log(JSON.stringify({ level: status >= 500 ? 'error' : 'warn', event: 'http.request',
      requestId, method, path: routeKey(path), status, durationMs: Math.round(durationMs) }));
}
export function metricsSnapshot() {
  return { scope: 'this worker isolate since start; resets on redeploy/isolate recycle',
    isolateStartedAt: new Date(startedAt).toISOString(),
    isolateUptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    requests: counters.requests, serverErrors: counters.errors,
    byStatus: { ...counters.byStatus }, byRoute: { ...counters.byRoute },
    avgDurationMs: counters.requests ? +(counters.durationMsTotal / counters.requests).toFixed(2) : 0,
    maxDurationMs: Math.round(counters.durationMsMax) };
}
export const _resetMetrics = () => { counters.requests = 0; counters.errors = 0; counters.byStatus = {}; counters.byRoute = {}; counters.durationMsTotal = 0; counters.durationMsMax = 0; };
