// Isolated synthetic-data test server. Never run against a production data directory.
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createPasswordHash, createToken, type FarmProUser } from '../src/authStore';
import { requireAuth } from '../src/authMiddleware';
import { cattleRouter } from '../src/routes/cattle';
import { calvesRouter } from '../src/routes/calves';
import { animalUidMigrationRouter } from '../src/routes/animalUidMigration';
import { cloudSnapshotsRouter } from '../src/routes/cloudSnapshots';

const root = process.env.FARMPRO_DATA_DIR;
if (!root || process.env.NODE_ENV !== 'test' || !path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep) ||
    process.env.FARMPRO_AUTH_SECRET !== 'fixture-browser-sync-only') throw Error('Isolated fixture only');
if ((await fs.readdir(root)).length) throw Error('Fixture directory must be empty');
const farmId = 'browser-fixture-farm';
const credentials = createPasswordHash('synthetic-password-not-for-production');
const user: FarmProUser = { id:'fixture-owner', farmId, farmName:'Fixture', name:'Fixture', email:'fixture@example.invalid',
  role:'owner', plan:'standard', active:true, ...credentials };
const { passwordHash: _hash, passwordSalt: _salt, ...publicUser } = user;
const authUser = { ...publicUser, plan: 'standard' as const };
await fs.writeFile(path.join(root, 'users.json'), JSON.stringify([user]));
await fs.mkdir(path.join(root,'farms',farmId), {recursive:true});
for (const file of ['cattle-record-sync.json','calves-sync.json']) {
  await fs.writeFile(path.join(root,'farms',farmId,file), '[]');
}
const app = express();
app.use(express.json({limit:'20mb'}));
app.get('/api/fixture-ready', (_req,res)=>res.json({ok:true}));
app.get('/api/fixture-session', (_req,res)=>res.json({user:authUser,token:createToken(authUser)}));
app.use('/api/animal-uid-migration', animalUidMigrationRouter);
app.use('/api',requireAuth);
app.use('/api/cattle',cattleRouter);
app.use('/api/calves',calvesRouter);
app.use('/api/cloud-snapshots',cloudSnapshotsRouter);
app.listen(4000,'127.0.0.1',()=>console.log('Isolated fixture ready'));
