import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requiresGate, verifyReleaseGate } from './verify-release-gate.mjs';

const sha = 'a'.repeat(40), branch = 'release/updates-only-from-live-20261215';
const env = { RENDER_GIT_COMMIT: sha, RENDER_GIT_BRANCH: branch };
const good = { id: 1, head_sha: sha, head_branch: branch, event: 'push', status: 'completed', conclusion: 'success' };
const reply = rows => async url => {
  assert.equal(url.origin, 'https://api.github.com');
  assert.equal(url.searchParams.get('head_sha'), sha);
  assert.equal(url.searchParams.get('event'), 'push');
  return new Response(JSON.stringify({ total_count: rows.length, workflow_runs: rows }));
};

test('only render production builds require this external CI gate; exact green commit is accepted', async () => {
  assert.equal(requiresGate({}), false);
  assert.equal(requiresGate({ RENDER_GIT_BRANCH: 'preview' }), false);
  assert.equal(requiresGate({ FARMPRO_RELEASE_GATE_REQUIRED: 'true' }), true);
  assert.equal(await verifyReleaseGate({}, '', () => { throw Error('must not request'); }), false);
  assert.equal(await verifyReleaseGate(env, sha, reply([good])), true);
});
test('reject missing SHA, wrong checkout or wrong production branch before network request', async () => {
  for (const [input, actual] of [[{ ...env, RENDER_GIT_COMMIT: '' }, sha], [env, 'b'.repeat(40)],
    [{ ...env, FARMPRO_RELEASE_GATE_REQUIRED: 'true', RENDER_GIT_BRANCH: 'preview' }, sha]]) {
    await assert.rejects(verifyReleaseGate(input, actual, () => { throw new Error('unexpected network request'); }), /exact checked-out/);
  }
});
test('missing, stale, PR-only, incomplete, failed, cancelled and newer failed run all block deployment', async () => {
  for (const rows of [[], [{ ...good, head_sha: 'b'.repeat(40) }], [{ ...good, event: 'pull_request' }],
    [{ ...good, status: 'queued', conclusion: null }], [{ ...good, conclusion: 'failure' }],
    [{ ...good, conclusion: 'cancelled' }], [good, { ...good, id: 2, conclusion: 'failure' }]]) {
    await assert.rejects(verifyReleaseGate(env, sha, reply(rows)), /no successful current/);
  }
});
test('API failure or incomplete results cannot silently allow a deployment', async () => {
  await assert.rejects(verifyReleaseGate(env, sha, async () => new Response('', { status: 403 })), /unavailable/);
  await assert.rejects(verifyReleaseGate(env, sha, async () => new Response('{"total_count":2,"workflow_runs":[]}')), /incomplete/);
  await assert.rejects(verifyReleaseGate(env, sha, async () => { throw new Error('network offline'); }), /network offline/);
});
