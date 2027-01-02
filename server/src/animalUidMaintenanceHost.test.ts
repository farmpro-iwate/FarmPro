import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createUidMaintenanceHost, maintenanceLaunchConfig } from './animalUidMaintenanceHost';

test('alternate maintenance command requires explicit activation and a valid port', () => {
  for (const env of [{}, { PORT: '10000' }, { FARMPRO_UID_MAINTENANCE_HOST: 'false', PORT: '10000' },
    ...['0','-1','65536','001','1.5','abc',''].map(PORT => ({ FARMPRO_UID_MAINTENANCE_HOST: 'true', PORT }))]) {
    assert.throws(() => maintenanceLaunchConfig(env), /EXPLICIT_START_REQUIRED/);
  }
  assert.deepEqual(maintenanceLaunchConfig({ FARMPRO_UID_MAINTENANCE_HOST: 'true', PORT: '10000' }), { port: 10000, host: '0.0.0.0' });
});

async function fixture(run: (port: number, root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'farmpro-maintenance-host-'));
  const previous = process.env.FARMPRO_DATA_DIR;
  process.env.FARMPRO_DATA_DIR = root;
  const server = createUidMaintenanceHost();
  try {
    const sentinel = path.join(root, 'ordinary-record.json');
    await fs.writeFile(sentinel, '[{"fixture":"protected"}]');
    const before = await fs.stat(sentinel);
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address(); assert(address && typeof address !== 'string');
    await run(address.port, root);
    assert.deepEqual(await fs.readdir(root), ['ordinary-record.json']);
    assert.equal(await fs.readFile(sentinel, 'utf8'), '[{"fixture":"protected"}]');
    assert.equal((await fs.stat(sentinel)).mtimeMs, before.mtimeMs);
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    if (previous === undefined) delete process.env.FARMPRO_DATA_DIR; else process.env.FARMPRO_DATA_DIR = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function request(port: number, method: string, url: string, headers: Record<string,string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = http.request({host:'127.0.0.1', port, method, path:url, headers, agent:false}, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', c => body += c);
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', reject); req.setTimeout(2000, () => req.destroy(Error('timeout'))); req.end();
  });
}

test('maintenance host serves only health; API reads, writes, hooks and authorization paths all return 503 without touching data', async () => fixture(async port => {
  const health = await request(port,'GET','/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), {status:'ok',mode:'uid-maintenance-host'});
  assert.equal(health.headers['cache-control'], 'no-store');
  assert.equal((await request(port,'HEAD','/api/health')).status, 200);
  for (const [method,url] of [
    ['GET','/'], ['GET','/api/cattle'], ['GET','/api/expenses'], ['GET','/api/feed-inventory'],
    ['GET','/api/auth/line/callback'], ['GET','/api/animal-uid-migration/history'],
    ['GET','/api/health?anything'], ['POST','/api/health'], ['POST','/api/stripe/webhook'],
    ['POST','/api/stripe/qr-live-webhook'], ['POST','/api/push-delivery-receipt'],
    ['POST','/api/usage-analytics'], ['POST','/api/account-withdrawals'],
    ['PUT','/api/calves'], ['PATCH','/api/sales'], ['DELETE','/api/expenses'],
    ['OPTIONS','/api/masters'], ['POST','/api/animal-uid-migration/execute']
  ]) {
    const r = await request(port,method,url,{authorization:'Bearer synthetic'});
    assert.equal(r.status,503,method+' '+url);
    assert.equal(r.headers['cache-control'],'no-store');
    assert.equal(r.headers['retry-after'],'60');
    assert.equal(JSON.parse(r.body).code,'MAINTENANCE');
  }
}));

test('maintenance host refuses tunnel and websocket upgrades and cannot expose a business handler through Expect', async () => fixture(async port => {
  for (const raw of [
    'CONNECT example.invalid:443 HTTP/1.1\r\nHost: example.invalid\r\n\r\n',
    'GET /api/cattle HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
  ]) {
    const result = await new Promise<string>((resolve,reject) => {
      const socket=net.connect(port,'127.0.0.1',()=>socket.write(raw)); let data='';
      socket.setTimeout(2000,()=>socket.destroy(Error('timeout')));
      socket.on('data', b=>data+=b.toString());socket.on('error',reject);socket.on('close',()=>resolve(data));
    });
    assert.equal(result,'');
  }
  assert.equal((await request(port,'POST','/api/stripe/webhook',{'Expect':'100-continue'})).status,503);
}));
