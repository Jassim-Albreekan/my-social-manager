import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { Account, Delivery, Template } from '../src/contracts.ts';
import { createStore, DATABASE_FILE } from '../src/store.ts';

function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'smm-store-'));
  const store = createStore(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true });
  });
  store.mutate('workspace.save', { name: 'Second workspace' });
  const [workspace, other] = store.state().workspaces;
  const workspaceId = workspace.id;
  store.mutate('workspace.settings', { workspaceId, defaults: { times: { TikTok: '19:00', YouTube: '20:30' } } });
  const accounts = ['TikTok', 'YouTube'].map(platform => store.mutate('account.save', {
    workspaceId, platform, name: `Studio North ${platform}`, identity: '@studio_north',
  }) as Account);
  for (const { id, platform } of accounts) store.mutate('account.profile', {
    accountId: id, country: 'Saudi Arabia', language: 'Arabic',
    ...(platform === 'YouTube' ? { settings: { madeForKids: 'No', category: 'Howto & Style' } } : {}),
  });
  store.mutate('media.add', { workspaceId, id: 'video-1', filename: 'One video.mp4', mime: 'video/mp4', size: 10 });
  const save = (body: Record<string, unknown> = {}) => store.mutate('template.save', {
    workspaceId, mediaId: 'video-1', ready: true, publishDate: '2032-02-03', title: 'Oil-Free Mango Shake',
    caption: 'Shared caption', tags: ['mango'], coverSeconds: 4.2, aiContent: 'No', promotion: 'No',
    destinations: accounts.map(({ id }) => ({ accountId: id, mode: 'schedule' })), ...body,
  }) as Template;
  const approve = (...templates: Template[]) => store.mutate('review.approve', {
    workspaceId, templates: templates.map(({ id, revision }) => ({ id, revision })),
  }) as Delivery[];
  return { store, workspaceId, otherId: other.id, accounts, save, approve };
}

test('workspace-local platform times and media template resolve to immutable, independent deliveries', t => {
  const { store, workspaceId, otherId, accounts, save, approve } = setup(t);
  const template = save({
    destinations: [{ accountId: accounts[0].id, mode: 'schedule', visibility: 'everyone' },
      { accountId: accounts[1].id, mode: 'schedule', caption: '', tags: ['studio'] }],
  });
  assert.equal(store.state(otherId).templates.length, 0);
  assert.equal(store.state(otherId).calendar.length, 2);
  assert.throws(() => store.mutate('template.save', { ...template, workspaceId: otherId }), /media|workspace/i);
  const jobs = approve(template);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].approved.scheduledAt, '2032-02-03T16:00:00.000Z');
  assert.equal(jobs[1].approved.scheduledAt, '2032-02-03T17:30:00.000Z');
  assert.equal(jobs[0].approved.coverSeconds, 4.2);
  assert.equal(jobs[0].approved.visibility, 'Everyone');
  assert.equal(jobs[1].approved.visibility, 'Public');
  assert.equal(jobs[1].approved.caption, '');
  assert.deepEqual(jobs[1].approved.tags, ['studio']);
  assert.deepEqual(approve(template), jobs);
  assert.equal(store.state(workspaceId).reviews.length, 0);
  assert.equal(store.state(workspaceId).deliveries.length, 2);
});

test('switching from dedicated profiles clears old verifications only once', t => {
  const { store, accounts } = setup(t);
  const [account] = accounts;
  store.mutate('account.session', { accountId: account.id, sessionStatus: 'signed_in' });
  const database = new DatabaseSync(join(store.directory, DATABASE_FILE));
  try { database.exec('PRAGMA user_version = 0;'); }
  finally { database.close(); }

  const upgraded = createStore(store.directory);
  try {
    assert.equal(upgraded.getAccount(account.id)?.sessionStatus, 'unknown');
    upgraded.mutate('account.session', { accountId: account.id, sessionStatus: 'signed_in' });
  } finally { upgraded.close(); }
  const reopened = createStore(store.directory);
  try { assert.equal(reopened.getAccount(account.id)?.sessionStatus, 'signed_in'); }
  finally { reopened.close(); }
});

test('delete actions honor workspace ownership and keep referenced media and in-flight deliveries safe', t => {
  const { store, workspaceId, otherId, accounts, save, approve } = setup(t);
  store.mutate('media.add', { workspaceId, id: 'cover-1', filename: 'Cover.png', mime: 'image/png', size: 10 });
  const template = save({ destinations: [{ accountId: accounts[0].id, mode: 'now', coverMediaId: 'cover-1', coverSeconds: null }] });
  const [job] = approve(template);
  const remove = (action: string, id: string, scope = workspaceId) => store.mutate(action, { workspaceId: scope, id });
  assert.throws(() => remove('media.delete', 'video-1', otherId), /not found/);
  assert.throws(() => remove('media.delete', 'cover-1'), /used in a template/);
  assert.throws(() => remove('account.delete', accounts[0].id), /used in a template/);
  store.mutate('delivery.update', { deliveryId: job.id, status: 'running' });
  assert.throws(() => remove('workspace.delete', workspaceId), /in-progress/);
  assert.throws(() => remove('template.delete', template.id), /unresolved/);
  store.mutate('delivery.update', { deliveryId: job.id, status: 'needs_attention', uncertain: false });
  remove('delivery.cancel', job.id);
  assert.equal(store.getDelivery(job.id)?.status, 'superseded');
  remove('template.delete', template.id);
  remove('media.delete', 'cover-1');
  const snapshot = store.mutate('analytics.add', { accountId: accounts[1].id, snapshots: [{ videoId: 'vid', title: 'Measurement',
    capturedAt: '2026-11-10T10:00:00Z', metrics: { views: 18 } }] }) as { id: string }[];
  remove('analytics.delete', snapshot[0].id);
  assert.equal(store.state(workspaceId).snapshots.length, 0);
  assert.equal(store.getAccount(accounts[1].id)?.lastSynced, null);
  remove('account.delete', accounts[0].id);
  remove('workspace.delete', workspaceId);
  assert.equal(store.state().workspace.id, otherId);
  assert.throws(() => remove('workspace.delete', otherId, otherId), /last workspace/);
  assert.equal(store.getMedia('video-1'), undefined);
  assert.equal(store.getAccount(accounts[1].id), undefined);
  assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a separate template cannot queue the same media, account and instant twice', t => {
  const { store, workspaceId, save, approve } = setup(t);
  const first = save();
  const duplicate = save({ title: 'Created again in a second window' });
  assert.throws(() => approve(first, duplicate), /already queued|duplicate/i);
  assert.equal(store.state(workspaceId).deliveries.length, 0);
  approve(first);
  assert.match(store.state(workspaceId).reviews.find(item => item.template.id === duplicate.id)?.error ?? '', /already queued|duplicate/i);
  assert.throws(() => approve(duplicate), /already queued|duplicate/i);
  assert.equal(approve(save({ publishDate: '2032-02-04' })).length, 2);
});

test('reapproval records a changed payload and stale edits cannot overwrite newer reviews', t => {
  const { store, workspaceId, save, approve } = setup(t);
  const original = save();
  const jobs = approve(original);
  const updated = save({ id: original.id, revision: original.revision, caption: 'Revised caption' });
  assert.throws(() => approve(original), /changed|revision/i);
  assert.throws(() => save({ id: original.id, revision: original.revision }), /changed|revision/i);
  assert.equal(store.getDelivery(jobs[0].id)?.status, 'superseded');
  const [review] = store.state(workspaceId).reviews;
  assert.equal(review.destinations[0].previous?.caption, 'Shared caption');
  assert.equal(review.destinations[0].current.caption, 'Revised caption');
  assert.equal(approve(updated)[0].approved.caption, 'Revised caption');
  assert.equal(store.getDelivery(jobs[0].id)?.approved.caption, 'Shared caption');
});

test('an invalid template rolls back a multi-template approval and uncertain jobs cannot be retried', t => {
  const { store, save, approve, accounts, workspaceId } = setup(t);
  const valid = save();
  const incomplete = save({ destinations: [] });
  assert.throws(() => approve(valid, incomplete), /destination/i);
  assert.equal(store.state(workspaceId).deliveries.length, 0);
  const [first, second] = approve(valid);
  store.mutate('delivery.update', { deliveryId: first.id, expectedStatus: 'queued', status: 'running' });
  store.mutate('delivery.update', { deliveryId: first.id, expectedStatus: 'running', status: 'needs_attention', uncertain: true, issue: 'Studio timed out' });
  assert.throws(() => store.mutate('delivery.update', { deliveryId: first.id, status: 'queued' }), /verify|uncertain/i);
  assert.equal(store.getDelivery(second.id)?.status, 'queued');
  const revision = save({ id: valid.id, revision: valid.revision, caption: 'Try another caption' });
  assert.throws(() => approve(revision), /verify|uncertain/i);
  assert.throws(() => store.mutate('account.save', { ...accounts[0], identity: '@different' }), /delivery|history|identity/i);
});

test('workspace settings stale an open review without modifying an approved time', t => {
  const { store, workspaceId, save, approve } = setup(t);
  const [job] = approve(save());
  const draft = save();
  store.mutate('workspace.settings', { workspaceId, defaults: { times: { TikTok: '21:15' } }, calendarZones: ['America/New_York'] });
  assert.throws(() => approve(draft), /revision|changed/i);
  assert.equal(store.getDelivery(job.id)?.approved.scheduledAt, '2032-02-03T16:00:00.000Z');
  assert.equal(store.state(workspaceId).reviews[0].destinations[0].current.scheduledAt, '2032-02-03T18:15:00.000Z');
});

test('analytics stores composite snapshots without manufacturing missing metrics', t => {
  const { store, accounts, workspaceId } = setup(t);
  const values = [{ videoId: 'external-1', title: 'Post 1', capturedAt: '2026-10-05T19:00:00Z', publishedAt: null, metrics: { views: 5 } }];
  const recorded = store.mutate('analytics.add', { accountId: accounts[0].id, snapshots: values });
  assert.deepEqual(store.mutate('analytics.add', { accountId: accounts[0].id, snapshots: values }), recorded);
  const state = store.state(workspaceId);
  assert.equal(state.snapshots.length, 1);
  assert.deepEqual(state.snapshots[0].metrics, { views: 5 });
  assert.equal(state.accounts.find(account => account.id === accounts[0].id)?.lastSynced, '2026-10-05T19:00:00.000Z');
  assert.throws(() => store.mutate('analytics.add', { accountId: accounts[0].id, snapshots: [{ ...values[0], metrics: { views: -1 } }] }), /metric/i);
});

test('a ten-video batch applies workspace defaults and survives another window opening the store', t => {
  const { store, accounts, workspaceId, approve } = setup(t);
  store.mutate('workspace.settings', {
    workspaceId, defaults: { titlePrefix: 'SHAKE ', caption: 'New mix', hashtags: ['#mango'], aiContent: 'No', promotion: 'My own brand' },
  });
  const mediaIds = Array.from({ length: 10 }, (_, index) => {
    const id = `batch-${index + 1}`;
    store.mutate('media.add', { workspaceId, id, filename: `Mix ${index + 1}.mp4`, mime: 'video/mp4', size: 50 });
    return id;
  });
  const templates = store.mutate('template.batch', {
    workspaceId, mediaIds, accountIds: accounts.map(account => account.id), publishDate: '2032-02-03', ready: true,
  }) as Template[];
  assert.equal(templates.length, 10);
  assert.equal(templates[0].title, 'SHAKE Mix 1');
  assert.equal(templates[0].caption, 'New mix');
  assert.deepEqual(templates[0].hashtags, ['#mango']);
  assert.equal(templates[0].promotion, 'My own brand');
  const second = createStore(store.directory);
  try {
    assert.equal(second.state(workspaceId).reviews.length, 10);
    assert.equal(approve(...templates).length, 20);
    assert.equal(second.state(workspaceId).deliveries.length, 20);
  } finally {
    second.close();
  }
});

test('the approval view surfaces an ambiguous local time instead of silently picking an instant', t => {
  const { store, accounts, workspaceId, save, approve } = setup(t);
  store.mutate('workspace.settings', {
    workspaceId, timezone: 'America/New_York', defaults: { times: { TikTok: '01:30' } },
  });
  const template = save({ publishDate: '2032-11-07', destinations: [{ accountId: accounts[0].id, mode: 'schedule' }] });
  assert.throws(() => approve(template), /explicit publish time/i);
  assert.equal(store.state(workspaceId).deliveries.length, 0);
});

test('an account is named after its handle, which always starts with @', t => {
  const directory = mkdtempSync(join(tmpdir(), 'smm-names-'));
  let store = createStore(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true }); });
  const workspaceId = store.state().workspaces[0].id;
  const add = (body: Record<string, unknown>) => store.mutate('account.save', { workspaceId, ...body }) as Account;
  const account = add({ platform: 'TikTok', identity: ' first ' });
  assert.deepEqual([account.name, account.identity], ['@first', '@first']);
  assert.throws(() => add({ platform: 'TikTok', identity: '@First' }), /already connected/);
  assert.throws(() => add({ platform: 'TikTok', identity: '@' }), /handle/i);
  assert.equal(add({ ...account, name: 'Ignored', identity: '@@second' }).name, '@second');
  const page = add({ platform: 'Facebook', identity: 'Studio North' });
  assert.deepEqual([page.name, page.identity], ['Studio North', 'Studio North']);

  store.mutate('account.session', { accountId: account.id, sessionStatus: 'signed_in' });
  store.close();
  const db = new DatabaseSync(join(directory, DATABASE_FILE));
  db.prepare("UPDATE accounts SET identity_key = 'second', data = json_set(data, '$.name', 'Old display name', '$.identity', 'second') WHERE id = ?").run(account.id);
  db.close();
  store = createStore(directory);
  const saved = store.getAccount(account.id);
  assert.deepEqual([saved?.name, saved?.identity, saved?.sessionStatus], ['@second', '@second', 'signed_in']);
  assert.throws(() => add({ platform: 'TikTok', identity: 'SECOND' }), /already connected/);
  assert.equal(store.getAccount(page.id)?.identity, 'Studio North');
});

test('a posting profile is saved once, merged, and validated', t => {
  const { store, workspaceId, accounts: [tiktok] } = setup(t);
  const profile = (body: Record<string, unknown>) => store.mutate('account.profile', { accountId: tiktok.id, ...body }) as Account;
  profile({ country: 'Kuwait', notes: 'Friendly Gulf Arabic' });
  profile({ settings: { duet: 'Turn off' } });
  const expected = { country: 'Kuwait', language: 'Arabic', notes: 'Friendly Gulf Arabic', settings: { duet: 'Turn off' } };
  assert.deepEqual(store.getAccount(tiktok.id)?.profile, expected);
  assert.throws(() => profile({ settings: { duet: 'Maybe' } }), /Duet/);
  assert.throws(() => profile({ settings: { category: 'Music' } }), /TikTok/);
  store.mutate('account.save', { ...tiktok, workspaceId, name: 'Renamed' });
  assert.deepEqual(store.getAccount(tiktok.id)?.profile, expected);
  assert.deepEqual(profile({ settings: { duet: '' } }).profile?.settings, {});
});

test('approval waits for the one-time answers and keeps the planned time on Calendar', t => {
  const { store, workspaceId, save, approve } = setup(t);
  const account = store.mutate('account.save', { workspaceId, platform: 'Instagram', name: 'Studio IG', identity: '@studio_ig' }) as Account;
  const save2 = () => save({ destinations: [{ accountId: account.id, mode: 'schedule', scheduledAt: '2032-02-03T16:00:00.000Z' }] });
  const template = save2();
  const { reviews: [review], calendar } = store.state(workspaceId);
  assert.match(review.error ?? '', /@studio_ig.*posting profile.*Country, Language/);
  assert.equal(review.needsSetup, true);
  assert.throws(() => approve(template), /posting profile/);
  assert.equal(calendar.filter(item => item.accountId === account.id).length, 1);
  store.mutate('account.profile', { accountId: account.id, country: 'Saudi Arabia', language: 'Arabic' });
  const [ready] = store.state(workspaceId).reviews;
  assert.equal(ready.error, null);
  assert.equal(approve(ready.template).length, 1);
});

test('changing a profile makes an open review stale', t => {
  const { store, workspaceId, accounts, save, approve } = setup(t);
  const template = save();
  store.mutate('account.profile', { accountId: accounts[0].id, notes: 'Notes do not change a post' });
  assert.equal(store.state(workspaceId).templates[0].revision, template.revision);
  store.mutate('account.profile', { accountId: accounts[0].id, language: 'English' });
  assert.throws(() => approve(template), /changed|revision/i);
});

test('a private template never becomes public', t => {
  const { store, workspaceId, save } = setup(t);
  save({ visibility: 'Private' });
  const [tiktok, youtube] = store.state(workspaceId).reviews[0].destinations;
  assert.equal(youtube.current.visibility, 'Private');
  assert.deepEqual(youtube.checks.errors, []);
  assert.equal(tiktok.current.visibility, 'Private');
  assert.match(tiktok.checks.errors[0], /who can see/i);
});

test('platform settings and shared answers are frozen in the approval', t => {
  const { store, accounts, save, approve } = setup(t);
  assert.throws(() => save({ destinations: [{ accountId: accounts[0].id, mode: 'now', settings: { stitch: 'Never' } }] }), /Stitch/);
  const [job] = approve(save({ location: 'Riyadh', destinations: [{ accountId: accounts[0].id, mode: 'now', settings: { stitch: 'Turn off', duet: '' } }] }));
  store.mutate('account.profile', { accountId: accounts[0].id, country: 'Kuwait', settings: { stitch: 'Allow' } });
  const approved = store.getDelivery(job.id)!.approved;
  assert.equal(approved.settings?.stitch, 'Turn off');
  assert.equal(approved.location, 'Riyadh');
  assert.equal(approved.country, 'Saudi Arabia');
  assert.equal(approved.aiContent, 'No');
});

test('text over a platform limit can be saved but not approved', t => {
  const { store, workspaceId, accounts, save, approve } = setup(t);
  const template = save({ destinations: [{ accountId: accounts[1].id, mode: 'now', title: 'a'.repeat(101) }] });
  assert.equal(store.state(workspaceId).templates.length, 1);
  assert.throws(() => approve(template), /101/);
});

test('an X Premium answer belongs to the account, not to one post', t => {
  const { store, workspaceId, save } = setup(t);
  const x = store.mutate('account.save', { workspaceId, platform: 'X', name: 'Studio X', identity: '@studio_x' }) as Account;
  assert.throws(() => save({ destinations: [{ accountId: x.id, mode: 'now', settings: { premium: 'Yes' } }] }), /posting profile/);
});

test('records from before this change still load', t => {
  const { store, workspaceId, save, approve } = setup(t);
  const template = save();
  const [job] = approve(save({ publishDate: '2032-02-09' }));
  store.db.exec(`
    UPDATE accounts SET data = json_remove(data, '$.profile');
    UPDATE templates SET data = json_remove(data, '$.location', '$.aiContent', '$.promotion');
    UPDATE workspaces SET data = json_remove(data, '$.defaults.aiContent', '$.defaults.promotion');
    UPDATE deliveries SET data = json_remove(data, '$.approved.settings', '$.approved.country', '$.approved.language',
      '$.approved.location', '$.approved.aiContent', '$.approved.promotion');
  `);
  const state = store.state(workspaceId);
  assert.equal(state.reviews.find(item => item.template.id === template.id)?.needsSetup, true);
  assert.equal(state.deliveries.find(item => item.id === job.id)?.status, 'queued');
  const added = store.mutate('template.save', { workspaceId, mediaId: 'video-1' }) as Template;
  assert.equal(added.aiContent, '');
});

test('an account remembers how it signs in, and only the first account on a platform shares the browser', t => {
  const directory = mkdtempSync(join(tmpdir(), 'smm-logins-'));
  let store = createStore(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true }); });
  store.mutate('workspace.save', { name: 'Second workspace' });
  const [workspaceId, other] = store.state().workspaces.map(({ id }) => id);
  const add = (body: Record<string, unknown>) => store.mutate('account.save', { workspaceId, ...body }) as Account;
  const first = add({ platform: 'TikTok', identity: '@first', login: 'Google' });
  const second = add({ platform: 'TikTok', identity: '@second' });
  assert.deepEqual([first.login, first.ownBrowser, second.login, second.ownBrowser], ['Google', undefined, undefined, true]);
  assert.equal(add({ platform: 'TikTok', identity: '@first', workspaceId: other }).ownBrowser, undefined);
  assert.throws(() => add({ platform: 'YouTube', identity: '@first', login: 'Facebook' }), /way to sign in/);
  assert.equal(add({ id: first.id, platform: 'TikTok', identity: '@first' }).login, 'Google');
  assert.equal(add({ id: first.id, platform: 'TikTok', identity: '@first', login: '' }).login, undefined);
  const moved = add({ id: second.id, platform: 'Instagram', identity: '@second' });
  assert.equal(moved.ownBrowser, undefined);
  const third = add({ platform: 'TikTok', identity: '@third' });
  store.close();
  const db = new DatabaseSync(join(directory, DATABASE_FILE));
  db.exec("UPDATE accounts SET data = json_remove(data, '$.ownBrowser')");
  db.close();
  store = createStore(directory);
  assert.deepEqual([first, moved, third].map(({ id }) => store.getAccount(id)?.ownBrowser), [undefined, undefined, true]);
});

test('a new install starts with one empty workspace, and existing workspaces stay', t => {
  const directory = mkdtempSync(join(tmpdir(), 'smm-store-'));
  let store = createStore(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true }); });
  const names = () => store.state().workspaces.map(({ id, name }) => [id, name]);
  assert.deepEqual(names(), [['my-workspace', 'My workspace']]);
  const added = store.mutate('workspace.save', { name: 'Studio North' }) as { id: string };
  store.mutate('workspace.delete', { workspaceId: 'my-workspace', id: 'my-workspace' });
  store.close();
  store = createStore(directory);
  assert.deepEqual(names(), [[added.id, 'Studio North']]);
});

test('a new workspace starts in the time zone of the PC', t => {
  const directory = mkdtempSync(join(tmpdir(), 'smm-store-'));
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/London';
  const store = createStore(directory);
  t.after(() => {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    store.close();
    rmSync(directory, { recursive: true });
  });
  store.mutate('workspace.save', { name: 'Studio North' });
  assert.deepEqual(store.state().workspaces.map(({ id }) => store.state(id).workspace.timezone), ['Europe/London', 'Europe/London']);
});
