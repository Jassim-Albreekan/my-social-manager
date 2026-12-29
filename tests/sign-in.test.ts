import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { Account } from '../src/contracts.ts';
import { createSignIns, type Found, type SignInBrowser } from '../src/sign-in.ts';
import type { LiveSession } from '../src/live.ts';
import { createStore } from '../src/store.ts';

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'smm-signin-'));
  const store = createStore(join(root, 'data'));
  const workspaceId = store.state().workspaces[0].id;
  const add = (platform: string, identity: string) => store.mutate('account.save', { workspaceId, platform, identity }) as Account;
  const windows: { url: string; profile: string; close: () => void }[] = [];
  const reads: string[] = [];
  const lives: { pages: string[]; close: () => Promise<void> }[] = [];
  let found: Found | Error = { signedIn: true, identity: '@one', logins: [] };
  const browser: SignInBrowser = {
    async open(profile, url) {
      mkdirSync(profile, { recursive: true });
      const { promise: closed, resolve } = Promise.withResolvers<void>();
      windows.push({ url, profile: basename(profile), close: resolve });
      return { closed };
    },
    async live(profile, url) {
      mkdirSync(profile, { recursive: true });
      const { promise: closed, resolve } = Promise.withResolvers<void>();
      const session = { closed, pages: [url], open: async (next: string) => { session.pages.push(next); }, close: async () => { resolve(); await closed; } };
      lives.push(session);
      return session as unknown as LiveSession;
    },
    async read(_profile, account) {
      reads.push(account.identity);
      await wait(10);
      if (found instanceof Error) throw found;
      return found;
    },
  };
  const signIns = createSignIns(() => store, { root, browser, retry: [30, 30] });
  t.after(() => { signIns.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const status = (account: Account) => store.getAccount(account.id)?.sessionStatus;
  return { root, store, add, lives, windows, reads, signIns, status, workspaceId, answer: (next: Found | Error) => { found = next; } };
}

test('an account that never had a sign-in window needs a sign-in, without opening a browser', async t => {
  const { add, signIns, status, reads } = setup(t);
  const one = add('TikTok', '@one');
  await signIns.checkAll();
  assert.equal(status(one), 'sign_in_needed');
  assert.deepEqual(reads, []);
});

test('closing the sign-in window checks the account without anyone asking', async t => {
  const { add, signIns, status, windows, reads } = setup(t);
  const one = add('TikTok', '@one');
  await signIns.open(one, 'https://www.tiktok.com/login', { window: true });
  assert.equal(signIns.notes()[one.id].phase, 'open');
  await assert.rejects(signIns.check(one), /Close the .*@one/);
  assert.deepEqual(reads, []);
  windows[0].close();
  await signIns.idle();
  assert.equal(status(one), 'signed_in');
  assert.equal(signIns.notes()[one.id], undefined);
});

test('a second page for the same account keeps it open until the first window closes', async t => {
  const { add, signIns, windows } = setup(t);
  const one = add('TikTok', '@one');
  await signIns.open(one, 'https://a.test/', { window: true });
  await signIns.open(one, 'https://b.test/', { window: true });
  windows[1].close();
  await signIns.idle();
  assert.equal(signIns.notes()[one.id].phase, 'open');
});

test('only the exact account counts as signed in', async t => {
  const { add, signIns, status, windows, answer } = setup(t);
  const one = add('TikTok', '@one');
  await signIns.open(one, 'https://a.test/', { window: true });
  answer({ signedIn: true, identity: '@someone_else', logins: [] });
  windows[0].close();
  await signIns.idle();
  assert.equal(status(one), 'sign_in_needed');
  assert.match(signIns.notes()[one.id].message ?? '', /@someone_else.*@one/);
  answer({ signedIn: true, identity: '@ONE', logins: [] });
  await signIns.check(one);
  assert.equal(status(one), 'signed_in');
  answer({ signedIn: true, identity: null, logins: [] });
  await signIns.check(one);
  assert.equal(status(one), 'signed_in');
  assert.match(signIns.notes()[one.id].message ?? '', /could not read/);
  answer({ signedIn: false, identity: null, logins: [] });
  await signIns.check(one);
  assert.equal(status(one), 'sign_in_needed');
});

test('a failed check keeps the last status and says why', async t => {
  const { add, signIns, status, windows, answer } = setup(t);
  const one = add('TikTok', '@one');
  await signIns.open(one, 'https://a.test/', { window: true });
  windows[0].close();
  await signIns.idle();
  answer(new Error('TikTok did not answer in time.'));
  await signIns.checkAll();
  assert.equal(status(one), 'signed_in');
  assert.match(signIns.notes()[one.id].message ?? '', /did not answer/);
});

test('removing an account removes its saved sign-in, and other profiles stay', async t => {
  const { root, store, add, signIns, windows, workspaceId } = setup(t);
  const [shared, one, two] = [add('TikTok', '@shared'), add('TikTok', '@one'), add('TikTok', '@two')];
  for (const account of [shared, one, two]) await signIns.open(account, 'https://a.test/', { window: true });
  windows.forEach(window => window.close());
  await signIns.idle();
  store.mutate('account.delete', { workspaceId, id: one.id });
  await signIns.prune();
  assert.equal(existsSync(join(root, 'browser', one.id)), false);
  assert.equal(existsSync(join(root, 'browser', two.id)), true);
  assert.equal(existsSync(join(root, 'browser', `workspace-${workspaceId}`)), true);
  store.mutate('account.delete', { workspaceId, id: shared.id });
  await signIns.prune();
  assert.equal(existsSync(join(root, 'browser', `workspace-${workspaceId}`)), false);
});

test('the browser inside SMM can be checked while open, and again when it closes', async t => {
  const { add, signIns, status, lives, reads, answer } = setup(t);
  const one = add('TikTok', '@one');
  assert.equal(await signIns.open(one, 'https://a.test/'), 'inside');
  assert.equal(await signIns.open(one, 'https://b.test/'), 'inside');
  assert.deepEqual(lives.map(live => live.pages), [['https://a.test/', 'https://b.test/']]);
  assert.deepEqual(signIns.notes()[one.id], { phase: 'open', inside: true });
  assert.ok(signIns.live(one.id));
  await signIns.check(one);
  assert.equal(status(one), 'signed_in');
  answer({ signedIn: false, identity: null, logins: [] });
  await lives[0].close();
  await signIns.idle();
  assert.deepEqual([status(one), signIns.live(one.id), reads], ['sign_in_needed', undefined, ['@one', '@one']]);
});

test('a separate window takes over from the browser inside SMM, and X always uses one', async t => {
  const { add, signIns, lives, windows } = setup(t);
  const [one, x] = [add('TikTok', '@one'), add('X', '@two')];
  await signIns.open(one, 'https://a.test/');
  assert.equal(await signIns.open(one, 'https://a.test/', { window: true }), 'window');
  assert.equal(signIns.live(one.id), undefined);
  assert.equal(signIns.hasWindow(one), true);
  assert.equal(await signIns.open(one, 'https://b.test/'), 'window');
  assert.equal(await signIns.open(x, 'https://x.com/'), 'window');
  assert.deepEqual([lives.length, windows.map(window => window.url)], [1, ['https://a.test/', 'https://b.test/', 'https://x.com/']]);
});

test('accounts of a workspace share a browser, and a second account on a platform and X get their own', async t => {
  const { store, add, signIns, windows, workspaceId } = setup(t);
  const [tiktok, second, youtube, x] = [add('TikTok', '@one'), add('TikTok', '@two'), add('YouTube', '@three'), add('X', '@four')];
  for (const account of [tiktok, second, youtube, x]) await signIns.open(account, 'https://a.test/', { window: true });
  const shared = `workspace-${workspaceId}`;
  assert.deepEqual(windows.map(window => window.profile), [shared, second.id, shared, x.id]);
  store.mutate('account.delete', { workspaceId, id: tiktok.id });
  assert.equal(store.getAccount(second.id)?.ownBrowser, true);
});

test('one main login updates every account that shares the browser', async t => {
  const { add, signIns, status, windows, reads, answer } = setup(t);
  const [tiktok, youtube, second] = [add('TikTok', '@one'), add('YouTube', '@one'), add('TikTok', '@two')];
  assert.deepEqual(signIns.logins([tiktok]), { [tiktok.id]: [] });
  await signIns.open(youtube, 'https://accounts.google.com/', { window: true });
  const notes = signIns.notes();
  assert.deepEqual([notes[youtube.id], notes[tiktok.id], notes[second.id]], [{ phase: 'open' }, { phase: 'open', shared: true }, undefined]);
  answer({ signedIn: true, identity: '@one', logins: ['Google'] });
  windows[0].close();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([tiktok, youtube].map(({ id }) => signIns.notes()[id]?.phase), ['checking', 'checking'], 'every account waits for its check');
  await signIns.idle();
  assert.deepEqual([status(tiktok), status(youtube), status(second)], ['signed_in', 'signed_in', 'unknown']);
  assert.deepEqual(signIns.logins([tiktok, second]), { [tiktok.id]: ['Google'], [second.id]: [] });
  assert.deepEqual(reads.toSorted(), ['@one', '@one']);
});

test('a window closes every page of its browser inside SMM first, and leaves other browsers alone', async t => {
  const { add, signIns, lives, windows } = setup(t);
  const [tiktok, youtube, second] = [add('TikTok', '@one'), add('YouTube', '@one'), add('TikTok', '@two')];
  for (const account of [tiktok, youtube, second]) assert.equal(await signIns.open(account, 'https://a.test/'), 'inside');
  assert.equal(lives.length, 3);
  await signIns.open(youtube, 'https://accounts.google.com/', { window: true });
  assert.deepEqual([tiktok, youtube, second].map(account => Boolean(signIns.live(account.id))), [false, false, true]);
  assert.equal(await signIns.open(tiktok, 'https://b.test/'), 'window');
  assert.equal(windows.length, 2);
});

test('a failed check is repeated by itself, but not forever', async t => {
  const { add, signIns, status, windows, reads, answer } = setup(t);
  const one = add('TikTok', '@one');
  await signIns.open(one, 'https://a.test/', { window: true });
  answer(new Error('TikTok did not answer in time.'));
  windows[0].close();
  await signIns.idle();
  assert.match(signIns.notes()[one.id].message ?? '', /did not answer.*tries again/);
  answer({ signedIn: true, identity: '@one', logins: [] });
  await wait(120);
  assert.deepEqual([status(one), signIns.notes()[one.id], reads.length], ['signed_in', undefined, 2]);
  answer(new Error('TikTok did not answer in time.'));
  await signIns.check(one);
  await wait(250);
  assert.equal(reads.length, 5);
  assert.doesNotMatch(signIns.notes()[one.id].message ?? '', /tries again/);
});
