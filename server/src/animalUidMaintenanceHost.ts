/**
 * Explicit alternate start command for a future, separately approved
 * maintenance window. This module deliberately does not import app.ts,
 * authentication, stores, routes or workers. It never reads or writes farm
 * data and exposes no operator command or migration endpoint.
 *
 * A successful health response identifies this process only. The operator
 * must independently prove that the former app and every other writer have
 * stopped, and retain the approved external backup before any migration.
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';

type Launch = { port: number; host: string };
export function maintenanceLaunchConfig(env: NodeJS.ProcessEnv): Launch {
  if (env.FARMPRO_UID_MAINTENANCE_HOST !== 'true' ||
      !/^[1-9][0-9]{0,4}$/.test(env.PORT ?? '') ||
      Number(env.PORT) > 65535) {
    throw new Error('UID_MAINTENANCE_EXPLICIT_START_REQUIRED');
  }
  return { port: Number(env.PORT), host: '0.0.0.0' };
}

export function createUidMaintenanceHost() {
  const respond: http.RequestListener = (req, res) => {
    // Exact path and methods only; health has no dependency on any data store.
    const health = req.url === '/api/health' && (req.method === 'GET' || req.method === 'HEAD');
    res.statusCode = health ? 200 : 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'close');
    if (!health) res.setHeader('Retry-After', '60');
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(health
      ? { status: 'ok', mode: 'uid-maintenance-host' }
      : { code: 'MAINTENANCE', message: 'ただいま保守作業中です。しばらくしてから再度お試しください。' }));
  };
  const server = http.createServer({ requestTimeout: 10000, headersTimeout: 5000, keepAliveTimeout: 1000 }, respond);
  // Do not route upgrades, tunnels or 100-continue requests to any normal app.
  server.on('upgrade', (_req, socket) => socket.destroy());
  server.on('connect', (_req, socket) => socket.destroy());
  server.on('checkContinue', respond);
  server.on('checkExpectation', respond);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { port, host } = maintenanceLaunchConfig(process.env);
    const server = createUidMaintenanceHost();
    server.on('error', () => { console.error('UID maintenance host failed'); process.exitCode = 1; });
    server.listen(port, host, () => console.log('UID maintenance host ready (no normal app or workers)'));
    const shutdown = () => { server.close(); server.closeAllConnections(); };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  } catch {
    // Never fall back to the normal app when the alternate command fails.
    console.error('UID maintenance host explicit start required');
    process.exitCode = 1;
  }
}
