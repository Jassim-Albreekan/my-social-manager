import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { appShare, place, sendsKey, startAccount, viewport } from '../public/live.js';
import { shell } from '../public/views.js';

test('a narrow panel still gives Studio a desktop-size page with the same shape', () => {
  assert.deepEqual(viewport(550, 700), { width: 1100, height: 1400 });
  assert.deepEqual(viewport(1400, 800), { width: 1400, height: 800 });
});

test('typed characters and pasting go as text, and other keys go as keys', () => {
  const key = (name, extra) => sendsKey({ key: name, ...extra });
  for (const typed of ['a', 'م', ' ', '@']) assert.equal(key(typed), false);
  assert.equal(key('@', { ctrlKey: true, altKey: true }), false);
  assert.equal(key('v', { ctrlKey: true }), false);
  assert.equal(key('Process'), false);
  assert.equal(key('Enter', { isComposing: true }), false);
  for (const pressed of ['Enter', 'Backspace', 'ArrowLeft', 'Tab']) assert.equal(key(pressed), true);
  assert.equal(key('a', { ctrlKey: true }), true);
});

const accounts = [{ id: 'a', platform: 'TikTok', identity: '@a' }, { id: 'b', platform: 'YouTube', identity: '@b' }, { id: 'c', platform: 'X', identity: '@c' }];

test('Browser returns to the last account, then to one that is still open, then to the first', () => {
  const open = { b: { phase: 'open', inside: true } };
  assert.equal(startAccount(accounts, open, 'a').id, 'a');
  assert.equal(startAccount(accounts, open, 'account of another workspace').id, 'b');
  assert.equal(startAccount(accounts, {}, undefined).id, 'a');
  assert.equal(startAccount([], {}, 'a'), undefined);
});

test('a tab knows where its account can be shown', () => {
  assert.equal(place(accounts[0], { phase: 'open', inside: true }), 'inside');
  assert.equal(place(accounts[0], { phase: 'open' }), 'window');
  assert.equal(place(accounts[0], { phase: 'checking' }), 'closed');
  assert.equal(place(accounts[0]), 'closed');
  assert.equal(place(accounts[2]), 'window only');
  assert.equal(place(accounts[2], { phase: 'open' }), 'window');
});

test('the split always leaves room for both sides', () => {
  assert.equal(appShare(50), 50);
  assert.equal(appShare(5), 25);
  assert.equal(appShare(99), 70);
  assert.equal(appShare(NaN), 40);
});

test('the top bar has a Browser button that shows whether the browser is on screen', () => {
  const state = { workspace: { id: 'w' }, workspaces: [{ id: 'w', name: 'W' }], accounts, signIns: {} };
  assert.match(shell(state, 'dashboard', '', true), /aria-pressed="true"[^>]*>(?:<svg.*?<\/svg>)?\s*Browser/);
  assert.match(shell(state, 'dashboard', '', false), /aria-pressed="false"[^>]*>(?:<svg.*?<\/svg>)?\s*Browser/);
});
