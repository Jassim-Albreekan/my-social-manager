import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSignInAll, mainLogins, signInSteps } from '../public/sign-in-all.js';
import { renderWorkspaces } from '../public/views.js';

const account = (id, platform, login, more) => ({ id, platform, identity: `@${id}`, login, sessionStatus: 'sign_in_needed', ...more });
const everyone = () => [
  account('second', 'TikTok', 'Own password', { ownBrowser: true }), account('x', 'X', 'Google'), account('tube', 'YouTube'),
  account('tok', 'TikTok', 'Google'), account('insta', 'Instagram', 'Facebook'),
];
const names = steps => steps.map(step => step.login ? `${step.login} for ${step.account.id}` : step.account.id);

test('main logins come first, then the accounts they open, then X, then own passwords', () => {
  assert.deepEqual(names(signInSteps(everyone(), {})), ['Google for tube', 'Facebook for insta', 'tube', 'tok', 'insta', 'x', 'second']);
});

test('only what is still missing is asked', () => {
  const accounts = everyone();
  accounts[2].sessionStatus = 'signed_in';
  assert.deepEqual(names(signInSteps(accounts, { tok: ['Google'], tube: ['Google'], insta: ['Google', 'Facebook'] })), ['tok', 'insta', 'x', 'second']);
  assert.deepEqual(signInSteps(accounts.map(item => ({ ...item, sessionStatus: 'signed_in' })), {}), []);
});

test('a second account asks for the main login of its own browser', () => {
  const accounts = [account('one', 'YouTube'), account('two', 'YouTube', undefined, { ownBrowser: true })];
  assert.deepEqual(names(signInSteps(accounts, { one: ['Google'] })), ['Google for two', 'one', 'two']);
});

test('skipping a main login skips the accounts that need it', () => {
  const [google] = signInSteps(everyone(), {});
  assert.deepEqual(names(signInSteps(everyone(), {}, new Set([google.id, 'second']))), ['Facebook for insta', 'insta', 'x']);
});

test('the row shows only the main logins that the workspace browser uses', () => {
  assert.deepEqual(mainLogins(everyone(), { insta: ['Facebook'] }).map(({ login, signedIn }) => [login, signedIn]), [['Google', false], ['Facebook', true]]);
  assert.deepEqual(mainLogins([account('x', 'X', 'Google'), account('a', 'TikTok', 'Own password')], {}), []);
});

test('Workspaces shows the main logins, the button and how each account signs in', () => {
  const state = accounts => ({ workspace: { id: 'w' }, workspaces: [{ id: 'w', name: 'W', accountCount: accounts.length }], accounts, signIns: {}, logins: { tube: ['Google'], tok: ['Google'] } });
  const html = renderWorkspaces(state(everyone()));
  assert.match(html, /data-action="sign-in-all"[^>]*>.*?Sign in to all.*?0 of 5 signed in/s);
  assert.match(html, /Google.*?signed in.*?value="Facebook"[^>]*data-action="main-login"/s);
  assert.match(html, /with Google</);
  assert.match(html, /own password, own browser</);
  const signedIn = everyone().map(item => ({ ...item, sessionStatus: 'signed_in' }));
  assert.match(renderWorkspaces(state(signedIn)), /pill-good">All signed in</);
  assert.doesNotMatch(renderWorkspaces(state(signedIn)), /sign-in-all/);
  signedIn[3].sessionStatus = 'sign_in_needed';
  assert.match(renderWorkspaces(state(signedIn)), /data-action="sign-in-all"[^>]*>(<svg.*?<\/svg>)?\s*Sign in to @tok/);
});

function round() {
  const now = { accounts: everyone().slice(2, 4), signIns: {}, logins: {} };
  const log = [];
  let guide;
  const all = createSignInAll({
    state: () => now, open: async step => { log.push(`open ${names([step])[0]}`); return true; }, close: async id => { log.push(`close ${id}`); },
    check: async id => { log.push(`check ${id}`); }, guide: next => { guide = next; }, finish: left => { log.push(`finished, ${left} left`); }, wait: { first: 5, between: 5 },
  });
  return { all, now, log, text: () => guide?.text, offers: () => guide?.again };
}

test('SMM moves on by itself when its check finds the sign-in', async () => {
  const { all, now, log, text, offers } = round();
  await all.start();
  assert.deepEqual(log, ['open Google for tube']);
  now.signIns = { tube: { phase: 'open' }, tok: { phase: 'open', shared: true } };
  await all.follow();
  assert.match(text(), /Sign in to Google in the Edge window, then close it/);
  now.signIns = { tube: { phase: 'checking' }, tok: { phase: 'checking' } };
  await all.follow();
  assert.match(text(), /Checking/);
  now.logins = { tube: ['Google'], tok: ['Google'] };
  await all.follow();
  assert.deepEqual(log, ['open Google for tube'], 'an account that is still being checked must not open');
  now.accounts[0].sessionStatus = 'signed_in';
  now.signIns = {};
  await all.follow();
  assert.deepEqual(log, ['open Google for tube', 'open tok']);
  now.signIns = { tok: { phase: 'open', inside: true, message: 'This window is signed in as @other.' } };
  await all.follow();
  assert.match(text(), /Continue with Google.*@other/);
  assert.equal(offers(), false);
  all.pageChanged('tok', 'https://www.tiktok.com/login?x=1');
  all.pageChanged('tok', 'https://www.tiktok.com/login?x=2');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(log.slice(2), ['check tok']);
  now.accounts[1].sessionStatus = 'signed_in';
  await all.follow();
  assert.deepEqual(log.slice(3), ['close tok', 'finished, 0 left']);
  assert.equal(all.active(), false);
  assert.equal(text(), undefined);
});

test('a step can be opened again or skipped, and stopping ends it', async () => {
  const { all, log, text, offers } = round();
  await all.start();
  await all.follow();
  assert.match(text(), /Google is not signed in yet/);
  assert.equal(offers(), true);
  await all.again();
  assert.deepEqual(log, ['open Google for tube', 'open Google for tube']);
  await all.skip();
  assert.deepEqual(log.slice(2), ['finished, 2 left']);
  await all.start();
  all.stop();
  await all.follow();
  assert.equal(all.active(), false);
  assert.equal(log.length, 4);
});

test('nothing goes on when the owner keeps the open pages', async () => {
  const all = createSignInAll({ state: () => ({ accounts: everyone(), signIns: {}, logins: {} }), open: async () => false, close: async () => {}, check: async () => {}, guide: () => {}, finish: () => assert.fail('finished') });
  await all.start();
  assert.equal(all.active(), false);
});
