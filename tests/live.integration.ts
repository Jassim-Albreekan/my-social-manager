// Runs a real, hidden Microsoft Edge against a local page: node --test tests/live.integration.ts
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { Account } from '../src/contracts.ts';
import { createEdge, findEdge, launchHidden } from '../src/edge.ts';
import type { LiveEvent } from '../src/live.ts';

const page = `<!doctype html><title>Fixture</title><style>body{margin:0}input,button,a{position:absolute;left:0;width:300px;height:40px}</style>
<input id="text" style="top:0"><input id="file" type="file" style="top:50px">
<button id="ask" style="top:100px" onclick="say('answer '+confirm('Sure?'))">Ask</button>
<a id="pop" style="top:150px" href="/popup" target="_blank" rel="opener">Popup</a>
<script>document.cookie='kept=yes; max-age=9999';
const say=what=>fetch('/said',{method:'POST',body:what});
text.oninput=()=>say('typed '+text.value);
text.onkeydown=e=>{if(e.key==='Enter')say('enter '+text.value)};
file.onchange=()=>say('file '+file.files[0].name);</script>`;

test('a hidden Edge can be seen, clicked, typed in and given a file', { skip: !findEdge(), timeout: 50_000 }, async t => {
  const began = performance.now();
  const folder = await mkdtemp(join(tmpdir(), 'smm-live-'));
  const cookies: string[] = [];
  const said: string[] = [];
  const server = createServer(async (request, response) => {
    if (request.url === '/said') {
      let text = '';
      for await (const chunk of request.setEncoding('utf8')) text += chunk;
      said.push(text);
      return response.end();
    }
    cookies.push(request.headers.cookie ?? '');
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(request.url === '/popup' ? '<title>Popup page</title><button style="width:300px;height:300px" onclick="window.close()">Close</button>' : page);
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const profile = join(folder, 'profile');
  const edge = createEdge();
  let session = await edge.live(profile, url);
  t.after(async () => {
    await session.close();
    server.close();
    server.closeAllConnections();
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const events: LiveEvent[] = [];
  session.subscribe(event => events.push(event));
  const poll = async (label: string, ready: () => boolean) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (ready()) return t.diagnostic(`${label}: ${Math.round(performance.now() - began)} ms`);
      await wait(50);
    }
    assert.fail(`${label} did not arrive. Heard: ${JSON.stringify(said)}. Last page: ${JSON.stringify(events.filter(event => event.type === 'page').at(-1))}`);
  };
  const until = (label: string, seen: (event: LiveEvent) => boolean) => poll(label, () => events.some(seen));
  const heard = (text: string) => poll(text, () => said.includes(text));
  const titled = (title: string) => until(title, event => event.type === 'page' && event.title === title);
  const click = async (y: number) => {
    for (const type of ['mousePressed', 'mouseReleased']) await session.input({ kind: 'mouse', type, x: 20, y, button: 'left', clickCount: 1 });
  };
  await until('A picture', event => event.type === 'frame' && event.data.length > 100);
  await titled('Fixture');

  await click(20);
  await session.input({ kind: 'text', text: 'مرحبا hi' });
  await heard('typed مرحبا hi');
  await session.input({ kind: 'key', type: 'keyDown', key: 'Enter', code: 'Enter', keyCode: 13, modifiers: 0 });
  await heard('enter مرحبا hi');
  for (const type of ['keyDown', 'keyUp']) await session.input({ kind: 'key', type, key: 'Backspace', code: 'Backspace', keyCode: 8, modifiers: 0 });
  await heard('typed مرحبا h');

  const video = join(folder, 'video.mp4');
  await writeFile(video, 'video');
  await click(70);
  await until('A file request', event => event.type === 'files');
  await session.input({ kind: 'resize', width: 1200, height: 700 });
  await session.files([video]);
  await heard('file video.mp4');

  await click(120);
  await until('A question', event => event.type === 'dialog' && event.message === 'Sure?');
  // The page is frozen until the question is answered, and SMM must not wait for it.
  const resized = await Promise.race([session.input({ kind: 'resize', width: 1100, height: 700 }).then(() => true), wait(1000, false)]);
  assert.equal(resized, true, 'resizing waited for the frozen page');
  await session.input({ kind: 'dialog', accept: true });
  await heard('answer true');

  events.length = 0;
  await click(170);
  await titled('Popup page');
  events.length = 0;
  await click(100);
  await titled('Fixture');

  await assert.rejects(session.input({ kind: 'mouse', type: 'evil', x: 1, y: 1 }), /not supported/);
  await session.close();
  await session.closed;
  t.diagnostic(`closed: ${Math.round(performance.now() - began)} ms`);
  cookies.length = 0;
  session = await edge.live(profile, url);
  await wait(800);
  assert.match(cookies[0], /kept=yes/);
});

test('a hidden browser left behind by a stopped SMM makes room for the next one', { skip: !findEdge(), timeout: 30_000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'smm-left-'));
  const profile = join(folder, 'profile');
  const left = await launchHidden(findEdge()!, profile);
  t.after(async () => {
    await left.stop();
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const next = await launchHidden(findEdge()!, profile);
  await left.gone;
  await next.stop();
});

test('two accounts share one browser, and each keeps its own page', { skip: !findEdge(), timeout: 40_000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'smm-shared-'));
  const cookies: Record<string, string> = {};
  const server = createServer((request, response) => {
    const name = request.url!.slice(1);
    cookies[name] = request.headers.cookie ?? '';
    response.writeHead(200, { 'Content-Type': 'text/html', ...(name === 'one' ? { 'Set-Cookie': 'main=login; Max-Age=999' } : {}) });
    response.end(`<title>${name} 0</title><h1></h1><script>let n=0;
      setInterval(()=>{document.querySelector('h1').textContent=++n},100);onclick=()=>{document.title='${name} clicked';open('/${name}-popup')}</script>`);
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const profile = join(folder, 'profile');
  const page = { url: `${url}check`, read: "performance.now() > 1500 ? { signedIn: true, identity: '@check' } : null" };
  const edge = createEdge(findEdge(), { TikTok: page, YouTube: page, Instagram: page, Facebook: page });
  const opened: { close(): Promise<void> }[] = [];
  t.after(async () => {
    await Promise.all(opened.map(session => session.close()));
    server.close();
    server.closeAllConnections();
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  const follow = async (path: string) => {
    const session = await edge.live(profile, url + path);
    opened.push(session);
    const seen = { session, frames: 0, titles: [] as string[], closed: false };
    session.subscribe(event => {
      if (event.type === 'frame') seen.frames++;
      if (event.type === 'page') seen.titles.push(event.title);
      if (event.type === 'closed') seen.closed = true;
    });
    return seen;
  };
  const poll = async (label: string, ready: () => boolean) => {
    for (let attempt = 0; attempt < 100 && !ready(); attempt++) await wait(50);
    assert.ok(ready(), label);
  };
  const moving = async (label: string, seen: { frames: number }) => {
    const before = seen.frames;
    await poll(`${label}: no new pictures`, () => seen.frames > before + 2);
  };
  const one = await follow('one');
  await poll('the first page', () => one.titles.includes('one 0'));
  const two = await follow('two');
  await poll('the second page', () => two.titles.includes('two 0'));
  assert.match(cookies.two, /main=login/);
  await moving('first with both open', one);
  await moving('second with both open', two);

  // A sign-in check loads its own page in the same browser. It must not cover the pages on screen.
  const check = edge.read(profile, { platform: 'TikTok', identity: '@check' } as Account);
  await poll('the check page', () => 'check' in cookies);
  await moving('first during a check', one);
  await moving('second during a check', two);
  assert.deepEqual(await check, { signedIn: true, identity: '@check', logins: [] });
  const x = { platform: 'X', identity: '@x' } as Account;
  assert.deepEqual(await edge.read(profile, x), { signedIn: false, identity: null, logins: [] });

  for (const type of ['mousePressed', 'mouseReleased']) await one.session.input({ kind: 'mouse', type, x: 20, y: 20, button: 'left', clickCount: 1 });
  await poll('the popup of the first page', () => one.titles.some(title => title.startsWith('one-popup')));
  assert.deepEqual(two.titles.filter(title => title.startsWith('one')), []);
  await moving('second after the popup', two);
  await one.session.close();
  assert.deepEqual([one.closed, two.closed], [true, false]);
  await moving('second after the first closed', two);
  // A new page can start while the last one is closing.
  const [, three] = await Promise.all([two.session.close(), wait(5).then(() => follow('three'))]);
  await poll('a page after everything closed', () => three.titles.includes('three 0'));
});
