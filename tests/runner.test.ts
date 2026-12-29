import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { mediaPath } from '../src/backup.ts';
import type { Account, Delivery, SessionStatus, Template } from '../src/contracts.ts';
import { createRunner, type PublishingAdapter } from '../src/runner.ts';
import { createStore } from '../src/store.ts';

function setup(t: TestContext, adapter?: PublishingAdapter) {
  const directory = mkdtempSync(join(tmpdir(), 'smm-runner-'));
  const store = createStore(directory);
  const workspaceId = store.state().workspace.id;
  const scratchDir = join(directory, 'scratch');
  const opened: string[] = [];
  const checks: string[] = [];
  const windows = new Set<string>();
  let found: SessionStatus | undefined;
  const runner = createRunner(() => store, {
    scratchDir, adapters: adapter ? { TikTok: adapter } : {},
    browser: {
      open: async (_account, url) => { opened.push(url); return 'inside'; },
      check: async account => { checks.push(account.id); if (found) store.mutate('account.session', { accountId: account.id, sessionStatus: found }); },
      hasWindow: account => windows.has(account.id),
    },
  });
  t.after(() => {
    runner.close();
    store.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.match(basename(directory), /^smm-runner-/);
    rmSync(directory, { recursive: true, force: true });
  });

  const accounts = ['TikTok', 'YouTube'].map(platform => store.mutate('account.save', {
    workspaceId, platform, name: `Studio North ${platform}`, identity: `@studio_${platform.toLowerCase()}`,
  }) as Account);
  for (const { id, platform } of accounts) store.mutate('account.profile', {
    accountId: id, country: 'Saudi Arabia', language: 'Arabic',
    ...(platform === 'YouTube' ? { settings: { madeForKids: 'No', category: 'Howto & Style' } } : {}),
  });
  const approvedTime = '2032-02-03T16:00:00.000Z';
  const mediaId = randomUUID();
  const bytes = Buffer.from('local test video');
  mkdirSync(join(directory, 'media'), { recursive: true });
  writeFileSync(mediaPath(directory, mediaId), bytes);
  store.mutate('media.add', { workspaceId, id: mediaId, filename: 'Studio North.mp4', mime: 'video/mp4', size: bytes.length });
  const template = store.mutate('template.save', {
    workspaceId, mediaId, title: 'Mango Shake', caption: 'Recipe', coverSeconds: 4.2, tags: ['mango'], ready: true, aiContent: 'No', promotion: 'No',
    destinations: accounts.map(({ id }) => ({ accountId: id, mode: 'schedule', scheduledAt: approvedTime })),
  }) as Template;
  const [tiktok, youtube] = store.mutate('review.approve', {
    workspaceId, templates: [{ id: template.id, revision: template.revision }],
  }) as Delivery[];
  const receipt = (account: Account) => ({
    identity: account.identity, status: 'scheduled' as const, confirmedAt: '2032-02-03T19:00:00+03:00',
    platformUrl: account.platform === 'TikTok' ? 'https://www.tiktok.com/tiktokstudio' : 'https://studio.youtube.com/',
    tagsVerified: true,
  });
  const signedIn = (account: Account) => store.mutate('account.session', { accountId: account.id, sessionStatus: 'signed_in' });
  return { runner, store, workspaceId, accounts, checks, windows, signedIn, find: (status: SessionStatus) => { found = status; }, opened, tiktok, youtube, bytes, receipt, approvedTime };
}

test('the manual runner opens Studio and preserves approved fields and timestamps', async t => {
  const { runner, store, accounts, opened, signedIn, tiktok, youtube, bytes, receipt, approvedTime } = setup(t);
  await assert.rejects(runner.execute({ action: 'prepare', deliveryId: 'unapproved' }), /Delivery not found/);
  await assert.rejects(runner.execute({ action: 'prepare', deliveryId: tiktok.id }), /Sign in/);
  assert.equal(store.getDelivery(tiktok.id)?.status, 'needs_attention');
  assert.equal(store.getDelivery(youtube.id)?.status, 'queued');
  assert.equal(opened.length, 0);
  await assert.rejects(runner.execute({ action: 'verify', accountId: accounts[0].id, identity: accounts[0].identity, sessionStatus: 'signed_in' }), /approved delivery/);
  signedIn(accounts[0]);
  await runner.execute({ action: 'retry', jobId: tiktok.id });
  const staged = await runner.execute({ action: 'prepare', deliveryId: tiktok.id }) as {
    mode: string; packagePath: string; videoPath: string; instructions: string[];
  };
  assert.equal(staged.mode, 'assisted');
  assert.deepEqual(readFileSync(staged.videoPath), bytes);
  assert.match(staged.videoPath, /video\.mp4$/);
  const saved = JSON.parse(readFileSync(staged.packagePath, 'utf8'));
  assert.equal(saved.approved.coverSeconds, 4.2);
  assert.equal(saved.approved.identity, accounts[0].identity);
  assert.equal(saved.approved.scheduledAt, approvedTime);
  assert.equal(saved.text, 'Recipe');
  assert.deepEqual(saved.checklist.slice(0, 2), [['Who can see it', 'Everyone'], ['AI-generated content label', 'Off']]);
  assert.match(staged.instructions.join(' '), /4\.2 seconds/);
  const resumed = await runner.execute({ action: 'details', deliveryId: tiktok.id }) as { videoPath: string; packagePath: string };
  assert.equal(resumed.videoPath, staged.videoPath);
  assert.equal(resumed.packagePath, staged.packagePath);
  assert.equal(opened.length, 1);
  assert.equal(opened[0], 'https://www.tiktok.com/tiktokstudio/upload');
  assert.equal(store.getDelivery(tiktok.id)?.uncertain, true);
  await assert.rejects(runner.execute({ action: 'prepare', deliveryId: tiktok.id }), /no longer ready/);
  await assert.rejects(runner.execute({ action: 'confirm', deliveryId: tiktok.id, ...receipt(accounts[0]), confirmedAt: '2032-02-03T16:15:00Z' }), /different schedule/);
  await assert.rejects(runner.execute({ action: 'confirm', deliveryId: tiktok.id, ...receipt(accounts[0]), platformUrl: 'https://www.tiktok.com.example.test/' }), /approved platform/);
  const confirmed = await runner.execute({ action: 'confirm', deliveryId: tiktok.id, ...receipt(accounts[0]) }) as Delivery;
  assert.equal(confirmed.confirmedAt, approvedTime);
  assert.equal(confirmed.status, 'scheduled');
  assert.equal(confirmed.uncertain, false);
  assert.deepEqual(await runner.execute({ action: 'confirm', deliveryId: tiktok.id, ...receipt(accounts[0]) }), confirmed);

  signedIn(accounts[1]);
  await runner.execute({ action: 'prepare', deliveryId: youtube.id });
  assert.equal(opened[1], 'https://studio.youtube.com/');
  await assert.rejects(runner.execute({ action: 'confirm', deliveryId: youtube.id, ...receipt(accounts[1]), tagsVerified: false }), /saved the approved YouTube tags/);
});

test('all social sign-in links use the same browser launcher', async t => {
  const { runner, store, opened } = setup(t);
  const workspaceId = store.state().workspace.id;
  const signIn = {
    TikTok: 'https://www.tiktok.com/tiktokstudio', YouTube: 'https://studio.youtube.com/',
    Instagram: 'https://www.instagram.com/', Facebook: 'https://business.facebook.com/', X: 'https://x.com/',
  };
  for (const platform of Object.keys(signIn)) {
    const account = store.mutate('account.save', { workspaceId, platform, name: 'Sign-in fixture', identity: '@sign_in' }) as Account;
    await runner.execute({ action: 'connect', accountId: account.id });
  }
  assert.deepEqual(opened, Object.values(signIn));
});

test('preparing a post checks the sign-in again, unless its window is already open', async t => {
  const { runner, store, accounts: [account], checks, windows, signedIn, find, opened, tiktok } = setup(t);
  signedIn(account);
  find('sign_in_needed');
  await assert.rejects(runner.execute({ action: 'prepare', deliveryId: tiktok.id }), /Sign in as @studio_tiktok/);
  assert.deepEqual([checks, opened], [[account.id], []]);
  signedIn(account);
  windows.add(account.id);
  await runner.execute({ action: 'retry', jobId: tiktok.id });
  await runner.execute({ action: 'prepare', deliveryId: tiktok.id });
  assert.deepEqual([checks.length, opened.length], [1, 1]);
  await runner.execute({ action: 'check', accountId: account.id });
  assert.equal(store.getAccount(account.id)?.sessionStatus, 'sign_in_needed');
});

test('an uncertain submission survives a timeout and can only be retried after an explicit check', async t => {
  let submissions = 0;
  let outcome: 'not_found' | null = null;
  const adapter: PublishingAdapter = {
    checkIdentity: async account => account.identity,
    submit: async () => { submissions++; return null; },
    reconcile: async () => outcome,
    readAnalytics: async () => [{ videoId: 'studio-video-1', title: 'Mango Shake', capturedAt: '2026-11-18T08:00:00Z', publishedAt: null, metrics: { views: 18 } }],
  };
  const { runner, store, accounts, tiktok, youtube, opened } = setup(t, adapter);
  await assert.rejects(runner.execute({ action: 'prepare', deliveryId: tiktok.id }), /has not confirmed/);
  assert.equal(store.getDelivery(tiktok.id)?.status, 'needs_attention');
  assert.equal(store.getDelivery(tiktok.id)?.uncertain, true);
  await assert.rejects(runner.execute({ action: 'retry', deliveryId: tiktok.id }), /Verify/);
  const unresolved = await runner.execute({ action: 'verify', deliveryId: tiktok.id }) as Delivery;
  assert.equal(unresolved.uncertain, true);
  assert.equal(submissions, 1);
  assert.equal(store.getDelivery(youtube.id)?.status, 'queued');
  outcome = 'not_found';
  await runner.execute({ action: 'verify', deliveryId: tiktok.id });
  await runner.execute({ action: 'retry', deliveryId: tiktok.id });
  assert.equal(store.getDelivery(tiktok.id)?.status, 'queued');
  assert.equal(submissions, 1);

  const refreshed = await runner.execute({ action: 'refresh', accountId: accounts[0].id }) as { mode: string };
  assert.equal(refreshed.mode, 'automatic');
  assert.equal(store.state().snapshots[0].metrics.views, 18);
  assert.equal(store.state().snapshots[0].metrics.likes, undefined);
  assert.equal(opened.length, 0);
});

test('a user reconciliation requires the approved identity and checked Studio record', async t => {
  const { runner, store, accounts, signedIn, tiktok } = setup(t);
  signedIn(accounts[0]);
  await runner.execute({ action: 'prepare', deliveryId: tiktok.id });
  const evidence = { action: 'verify', deliveryId: tiktok.id, outcome: 'not_found', identity: accounts[0].identity };
  await assert.rejects(runner.execute(evidence), /what you checked/);
  await assert.rejects(runner.execute({ ...evidence, identity: 'wrong account', reason: 'Checked scheduled list.' }), /exact account/);
  await runner.execute({ ...evidence, reason: 'Checked the scheduled and published lists.' });
  assert.equal(store.getDelivery(tiktok.id)?.uncertain, false);
  await runner.execute({ action: 'retry', deliveryId: tiktok.id });
  assert.equal(store.getDelivery(tiktok.id)?.status, 'queued');
});

test('a main login opens in a window, only when the account uses it', async t => {
  const { runner, store, workspaceId, opened } = setup(t);
  const account = store.mutate('account.save', { workspaceId, platform: 'TikTok', identity: '@main', login: 'Google' }) as Account;
  await runner.execute({ action: 'connect', accountId: account.id, login: 'Google' });
  assert.deepEqual(opened, ['https://accounts.google.com/']);
  await assert.rejects(runner.execute({ action: 'connect', accountId: account.id, login: 'Facebook' }), /does not sign in with Facebook/);
});
