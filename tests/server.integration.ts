import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { startServer } from '../src/server.ts';

test('local HTTP app preserves workspace identity, media ranges, and valid backups', async () => {
  const scratch = resolve(tmpdir());
  const root = await mkdtemp(join(scratch, 'smm-http-'));
  const server = await startServer({ root, port: 0 });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = (path: string) => fetch(url + path);
  const post = (path: string, body?: ArrayBuffer | string, type = 'application/json') => fetch(url + path, {
    method: 'POST', headers: { 'X-SMM': '1', 'Content-Type': type }, body,
  });
  const mutate = (action: string, payload: object) => post('/api/mutate', JSON.stringify({ action, payload }));
  const state = async (workspace: string) => (await get(`/api/state?workspace=${workspace}`)).json();
  try {
    assert.equal((await (await get('/api/health')).json()).name, 'SMM');
    const index = await get('/');
    assert.equal(index.status, 200);
    assert.match(await index.text(), /rel="icon"[^>]+href="\/smm\.ico"/);
    const icon = await get('/smm.ico');
    assert.equal(icon.headers.get('content-type'), 'image/x-icon');
    assert.deepEqual([...new Uint8Array(await icon.arrayBuffer()).slice(0, 4)], [0, 0, 1, 0]);
    assert.equal((await get('/app.js')).status, 200);
    assert.equal((await fetch(url + '/api/backup', { method: 'POST' })).status, 403);
    assert.equal((await fetch(url + '/api/state', { headers: { Origin: 'http://example.test' } })).status, 403);
    const workspace = (await (await mutate('workspace.save', { name: 'HTTP fixture' })).json()).result;
    assert.equal((await state(workspace.id)).workspace.name, 'HTTP fixture');
    const bytes = new Uint8Array([5, 4, 3, 2, 1]).buffer;
    const upload = await post(`/api/media?workspace=${workspace.id}&filename=fixture.mp4`, bytes, 'video/mp4');
    assert.equal(upload.status, 201);
    const asset = (await upload.json()).result;
    const media = await fetch(`${url}/media/${asset.id}`, { headers: { Range: 'bytes=1-3' } });
    assert.equal(media.status, 206);
    assert.equal(media.headers.get('content-range'), 'bytes 1-3/5');
    assert.deepEqual([...new Uint8Array(await media.arrayBuffer())], [4, 3, 2]);
    assert.equal((await state('my-workspace')).media.length, 0);
    const account = (await (await mutate('account.save', { workspaceId: workspace.id, platform: 'TikTok', name: 'HTTP review fixture', identity: '@smm_http' })).json()).result;
    const profile = await mutate('account.profile', { accountId: account.id, country: 'Saudi Arabia', language: 'Arabic' });
    assert.equal(profile.status, 200);
    const template = (await (await mutate('template.save', { workspaceId: workspace.id, mediaId: asset.id,
      ready: true, title: 'Backup pending job', aiContent: 'No', promotion: 'No', destinations: [{ accountId: account.id, mode: 'now' }] })).json()).result;
    assert.equal((await mutate('review.approve', { workspaceId: workspace.id, templates: [{ id: template.id, revision: template.revision }] })).status, 200);
    const download = await post('/api/backup');
    assert.equal(download.status, 200);
    const backup = await download.arrayBuffer();
    const corrupt = new Uint8Array(backup.slice(0));
    corrupt[corrupt.length - 1] ^= 255;
    assert.equal((await post('/api/restore', corrupt.buffer, 'application/octet-stream')).status, 400);
    assert.equal((await state(workspace.id)).media.length, 1);
    await mutate('workspace.save', { id: workspace.id, name: 'Changed after backup' });
    assert.equal((await state(workspace.id)).workspace.name, 'Changed after backup');
    assert.equal((await post('/api/restore', backup, 'application/octet-stream')).status, 200);
    assert.equal((await state(workspace.id)).workspace.name, 'HTTP fixture');
    assert.equal((await state(workspace.id)).deliveries[0].status, 'needs_attention');
    assert.equal((await state(workspace.id)).deliveries[0].uncertain, true);
    assert.deepEqual([...new Uint8Array(await (await get(`/media/${asset.id}`)).arrayBuffer())], [5, 4, 3, 2, 1]);
    assert.equal((await mutate('workspace.delete', { workspaceId: workspace.id })).status, 409);
    const expendable = (await (await mutate('workspace.save', { name: 'Deletion fixture' })).json()).result;
    const expendableAsset = (await (await post(`/api/media?workspace=${expendable.id}&filename=remove.mp4`, bytes, 'video/mp4')).json()).result;
    const removed = await mutate('workspace.delete', { workspaceId: expendable.id });
    assert.equal(removed.status, 200);
    assert.equal((await removed.json()).result.cleanupPending, false);
    assert.equal((await get(`/api/state?workspace=${expendable.id}`)).status, 404);
    assert.equal((await get(`/media/${expendableAsset.id}`)).status, 404);
    const activeFolder = await readFile(join(root, 'active.txt'), 'utf8');
    await assert.rejects(stat(join(root, activeFolder, 'media', expendableAsset.id)), { code: 'ENOENT' });
    assert.equal((await get(`/media/${asset.id}`)).status, 200);
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
    if (resolve(root) === scratch + sep + basename(root) && basename(root).startsWith('smm-http-')) {
      await rm(root, { recursive: true, force: true });
    }
  }
});
