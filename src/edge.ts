// Starts Microsoft Edge with a separate profile for each workspace or account, and reads who is signed in.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Account, Platform } from './contracts.ts';
import { startLive } from './live.ts';
import type { Found, SignInBrowser } from './sign-in.ts';

type Seen = Omit<Found, 'logins'>;

export const findEdge = () => ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'].map(key => process.env[key]).filter(Boolean)
  .map(base => join(base!, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(existsSync);

type Page = { url: string; read: string };

/** `read` runs in the page and gives null until the page shows whether someone is signed in. */
const PAGES: Record<Exclude<Platform, 'X'>, Page> = {
  TikTok: {
    url: 'https://www.tiktok.com/explore',
    read: `(() => {
      const raw = document.querySelector('#__UNIVERSAL_DATA_FOR_REHYDRATION__')?.textContent;
      const app = raw && JSON.parse(raw).__DEFAULT_SCOPE__?.['webapp.app-context'];
      if (!app) return null;
      return { signedIn: Boolean(app.user), identity: app.user?.uniqueId ? '@' + app.user.uniqueId : null };
    })()`,
  },
  YouTube: {
    url: 'https://studio.youtube.com/',
    read: `(() => {
      if (location.host === 'accounts.google.com') return { signedIn: false, identity: null };
      const channel = /^\\/channel\\/(UC[\\w-]{22})/.exec(location.pathname)?.[1];
      return location.host === 'studio.youtube.com' && channel ? { signedIn: true, identity: channel } : null;
    })()`,
  },
  Instagram: {
    url: 'https://www.instagram.com/accounts/edit/',
    read: `(() => {
      if (document.readyState !== 'complete') return null;
      if (!/(^|; )ds_user_id=/.test(document.cookie)) return { signedIn: false, identity: null };
      const name = /"viewer":\\{[^{}]*"username":"([\\w.]+)"/.exec(document.documentElement.innerHTML)?.[1];
      return { signedIn: true, identity: name ? '@' + name : null };
    })()`,
  },
  // Facebook shows the person who signed in. The Page is chosen later in Studio.
  Facebook: {
    url: 'https://www.facebook.com/',
    read: `document.readyState !== 'complete' ? null : { signedIn: /(^|; )c_user=/.test(document.cookie), identity: null }`,
  },
};

const FLAGS = ['--no-first-run', '--no-default-browser-check', '--disable-background-mode'];

type Message = { method: string; params: any; sessionId?: string };

/** Talks to Edge through its DevTools connection. Each answer carries the number of its request. */
async function connect(url: string) {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('The hidden browser did not respond.'));
  });
  let last = 0;
  let listener: ((message: Message) => void) | undefined;
  const waiting = new Map<number, (result: any) => void>();
  socket.onmessage = event => {
    const message = JSON.parse(String(event.data));
    if (message.id === undefined) return listener?.(message);
    waiting.get(message.id)?.(message.result);
    waiting.delete(message.id);
  };
  socket.onclose = () => { for (const settle of waiting.values()) settle(undefined); waiting.clear(); };
  return {
    /** Gives undefined when the page refuses or the browser is gone. */
    send: (method: string, params = {}, sessionId?: string) => new Promise<any>(resolve => {
      if (socket.readyState !== WebSocket.OPEN) return resolve(undefined);
      waiting.set(++last, resolve);
      socket.send(JSON.stringify({ id: last, method, params, sessionId }));
    }),
    on(handler: (message: Message) => void) { listener = handler; },
    close: () => socket.close(),
  };
}

export type Connection = Awaited<ReturnType<typeof connect>>;

const exited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

const endpointFile = (profile: string) => join(profile, 'DevToolsActivePort');

/** Edge writes its port and address to this file when it is ready. */
async function endpointOf(profile: string) {
  const [port, path] = (await readFile(endpointFile(profile), 'utf8').catch(() => '')).trim().split('\n');
  return port && path ? { url: `ws://127.0.0.1:${port}${path.trim()}` } : undefined;
}

/** Closes a hidden browser that outlived SMM. Its address has a unique ID, so nothing else can answer. */
async function closeLeftover(profile: string) {
  const left = await endpointOf(profile);
  for (let attempt = 0; left && attempt < 25; attempt++) {
    const control = await connect(left.url).catch(() => undefined);
    if (!control) break;
    void control.send('Browser.close');
    await wait(200);
    control.close();
  }
  await rm(endpointFile(profile), { force: true });
}

/** Starts Edge without a window. It fails while an Edge window uses the same profile. */
export async function launchHidden(edge: string, profile: string) {
  await mkdir(profile, { recursive: true });
  await closeLeftover(profile);
  const child = spawn(edge, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, ...FLAGS, 'about:blank'],
    { stdio: 'ignore', windowsHide: true });
  const gone = new Promise<void>(resolve => { child.once('exit', () => resolve()); child.once('error', () => resolve()); });
  let control: Connection | undefined;
  async function stop() {
    // Closing normally lets Edge save the renewed cookies.
    void control?.send('Browser.close');
    await Promise.race([gone, wait(5000, undefined, { ref: false })]);
    if (!exited(child)) child.kill();
  }
  try {
    let endpoint: Awaited<ReturnType<typeof endpointOf>>;
    for (let attempt = 0; attempt < 60 && !endpoint && !exited(child); attempt++) {
      await wait(200);
      endpoint = await endpointOf(profile);
    }
    if (!endpoint) throw new Error('Close its browser window first, then check again.');
    control = await connect(endpoint.url);
    return { url: endpoint.url, control, gone, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Loads a page in its own hidden window, so it never covers a page that SMM is showing. */
async function readPage<T>(control: Connection, { url, read }: Page): Promise<T | null> {
  const { targetId } = await control.send('Target.createTarget', { url, newWindow: true, background: true }) ?? {};
  const { sessionId } = await control.send('Target.attachToTarget', { targetId, flatten: true }) ?? {};
  if (!sessionId) throw new Error('The hidden browser could not open a page.');
  try {
    for (const until = Date.now() + 20_000; Date.now() < until;) {
      await wait(400);
      const answer = await control.send('Runtime.evaluate', { expression: read, returnByValue: true }, sessionId);
      if (answer?.result?.value) return answer.result.value as T;
    }
    return null;
  } finally {
    await control.send('Target.closeTarget', { targetId });
  }
}

type Cookie = { name: string; domain: string; expires: number };

/** Whether the browser still holds each wanted cookie. */
async function savedCookies(control: Connection, ...wanted: [name: string, site: string][]) {
  const { cookies = [] } = await control.send('Storage.getCookies') ?? {};
  return wanted.map(([name, site]) => cookies.some((cookie: Cookie) => cookie.name === name && (cookie.domain === site || cookie.domain === `.${site}`)));
}

/** Google and Facebook keep these cookies until the person signs out. */
async function mainLogins(control: Connection) {
  const [google, facebook] = await savedCookies(control, ['SID', 'google.com'], ['c_user', 'facebook.com']);
  return [...google ? ['Google'] : [], ...facebook ? ['Facebook'] : []];
}

/** X refuses hidden browsers, so look for its saved sign-in instead of loading a page. */
async function savedXSignIn(control: Connection): Promise<Seen> {
  const [signedIn] = await savedCookies(control, ['auth_token', 'x.com']);
  return { signedIn, identity: null };
}

/** Studio shows a channel ID. Look up the ID behind the saved handle to compare them. */
async function channelId(control: Connection, handle: string) {
  return readPage<string>(control, {
    url: `https://www.youtube.com/${encodeURI(handle)}`,
    read: `window.ytInitialData?.metadata?.channelMetadataRenderer?.externalId ?? null`,
  });
}

/** Finds the signed-in account on one platform. */
async function readAccount(control: Connection, account: Account, pages: typeof PAGES): Promise<Seen> {
  if (account.platform === 'X') return savedXSignIn(control);
  const found = await readPage<Seen>(control, pages[account.platform]);
  if (!found) throw new Error(`${account.platform} did not answer in time.`);
  if (account.platform !== 'YouTube' || !found.signedIn || found.identity === account.identity) return found;
  const expected = await channelId(control, account.identity);
  if (!expected) throw new Error(`YouTube did not show the channel ${account.identity}.`);
  return { signedIn: true, identity: expected === found.identity ? account.identity : `another channel (${found.identity})` };
}

/** One user of a hidden browser. Each has its own connection, so its tabs and events stay apart. */
export type HiddenUser = { control: Connection; gone: Promise<void>; leave(): Promise<void> };

/** Edge allows one owner per profile, so the accounts and checks that need the same profile share its hidden browser. */
function createHiddenBrowsers() {
  type Entry = { users: number; browser: ReturnType<typeof launchHidden>; stopping?: Promise<void> };
  const running = new Map<string, Entry>();
  return async function join(edge: string, profile: string): Promise<HiddenUser> {
    let entry = running.get(profile);
    while (entry?.stopping) {
      await entry.stopping;
      entry = running.get(profile);
    }
    if (!entry) {
      const started: Entry = entry = { users: 0, browser: launchHidden(edge, profile) };
      running.set(profile, started);
      const forget = () => { if (running.get(profile) === started) running.delete(profile); };
      started.browser.then(({ gone }) => gone.then(forget), forget);
    }
    const mine = entry;
    mine.users++;
    const { url, gone, stop } = await mine.browser;
    async function leave() {
      if (--mine.users) return;
      mine.stopping = stop().finally(() => { if (running.get(profile) === mine) running.delete(profile); });
      await mine.stopping;
    }
    try {
      const control = await connect(url);
      return { control, gone, async leave() { control.close(); await leave(); } };
    } catch (error) {
      await leave();
      throw error;
    }
  };
}

function unavailable(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 503 });
}

/** Microsoft Edge with the profiles that SMM gives it. */
export function createEdge(edge = findEdge(), pages = PAGES): SignInBrowser {
  const join = createHiddenBrowsers();
  const installed = () => edge ?? unavailable('Install Microsoft Edge so SMM can open the account.');
  return {
    async open(profile, url) {
      const executable = installed();
      await mkdir(profile, { recursive: true });
      await closeLeftover(profile);
      const child = spawn(executable, [`--user-data-dir=${profile}`, ...FLAGS, '--new-window', url], { detached: true, stdio: 'ignore' });
      const closed = new Promise<void>(resolve => child.once('exit', () => resolve()));
      await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); })
        .catch(() => unavailable('SMM could not open Microsoft Edge.'));
      child.unref();
      return { closed };
    },
    live: async (profile, url) => startLive(await join(installed(), profile), url),
    async read(profile, account) {
      const { control, leave } = await join(installed(), profile);
      try { return { ...await readAccount(control, account, pages), logins: await mainLogins(control) }; }
      finally { await leave(); }
    },
  };
}
