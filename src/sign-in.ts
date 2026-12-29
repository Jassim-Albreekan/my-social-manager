// Knows which accounts are signed in, opens their browsers, and checks them again every 6 hours.
import { existsSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { WINDOW_ONLY, hasOwnBrowser } from '../public/platform-rules.js';
import type { Account, SessionStatus } from './contracts.ts';
import type { LiveSession } from './live.ts';
import type { createStore } from './store.ts';

type Store = ReturnType<typeof createStore>;

/** What the platform shows in the account's browser. `identity` is null when the page does not name the account. */
export type Found = { signedIn: boolean; identity: string | null; /** Main logins that this browser has. */ logins: string[] };

export interface SignInBrowser {
  /** Shows a page in a window. `closed` settles when the window is gone. */
  open(profile: string, url: string): Promise<{ closed: Promise<void> }>;
  /** Runs a hidden browser that SMM shows inside its own page. */
  live(profile: string, url: string): Promise<LiveSession>;
  /** Reads the signed-in account without showing a window. It works while pages of the same profile are shown inside SMM. */
  read(profile: string, account: Account): Promise<Found>;
}

/** `shared` means that a window opened for another account holds this account's browser. */
export type SignInNote = { phase?: 'open' | 'checking'; inside?: boolean; shared?: boolean; message?: string };

const RECHECK_MS = 6 * 60 * 60 * 1000;
/** A hidden page sometimes stays empty for a moment, for example just after a sign-in window closes. */
const RETRY_MS = [10_000, 60_000];

function conflict(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

/** Whether two handles are the same, ignoring capital letters. */
const same = (a: string, b: string) => a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase();

/** Turns what the page showed into a sign-in status. */
function verdict(account: Account, { signedIn, identity }: Found): { status: SessionStatus; message?: string } {
  if (!signedIn) return { status: 'sign_in_needed' };
  if (identity === null) return { status: 'signed_in', message: `Signed in, but SMM could not read the account name. Check that it is ${account.identity}.` };
  if (same(identity, account.identity)) return { status: 'signed_in' };
  return { status: 'sign_in_needed', message: `This window is signed in as ${identity}. Open sign-in and switch to ${account.identity}.` };
}

/** The browser profile of an account. Workspaces never share one. */
const browserOf = (account: Account) => hasOwnBrowser(account) ? account.id : `workspace-${account.workspaceId}`;

/** Keeps the browser profiles of the accounts and records by itself whether each account is signed in. */
export function createSignIns(getStore: () => Store, { root, browser, retry = RETRY_MS }: { root: string; browser: SignInBrowser; retry?: number[] }) {
  type Use = { id: string; key: string };
  const profiles = join(root, 'browser');
  /** Windows outside SMM. While one is open, nothing else can use its profile. */
  const windows = new Set<Use>();
  const starting = new Set<Use>();
  const checking = new Set<Use>();
  /** Every check that has been asked for and has not finished. */
  const asked = new Set<Use>();
  const lives = new Map<string, LiveSession & { key: string }>();
  const messages = new Map<string, string>();
  const found = new Map<string, string[]>();
  /** Accounts whose last check failed, with the number of repeats so far. */
  const failed = new Map<string, { tries: number; timer?: NodeJS.Timeout }>();
  const background = new Set<Promise<unknown>>();
  let queue: Promise<unknown> = Promise.resolve();
  let closed = false;

  const profile = (key: string) => join(profiles, key);
  const using = (uses: Iterable<Use>, key: string) => [...uses].find(use => use.key === key);
  const hasWindow = (account: Account) => Boolean(using(windows, browserOf(account)));

  function allAccounts() {
    const store = getStore();
    return store.state().workspaces.flatMap(({ id }) => store.state(id).accounts);
  }

  function track(work: Promise<unknown>) {
    const settled = work.catch(() => {}).finally(() => background.delete(settled));
    background.add(settled);
  }

  function record(account: Account, status: SessionStatus, message?: string) {
    const store = getStore();
    const current = store.getAccount(account.id);
    // The account may have been removed or changed while its page was loading.
    if (closed || !current || current.identity !== account.identity || current.platform !== account.platform) return;
    if (message) messages.set(account.id, message); else messages.delete(account.id);
    if (current.sessionStatus !== status) store.mutate('account.session', { accountId: account.id, sessionStatus: status });
  }

  /** Plans the next try after a failed check. False when SMM stops trying. */
  function tryAgain({ id }: Account) {
    const { tries } = failed.get(id) ?? { tries: 0 };
    if (closed || tries >= retry.length) {
      failed.delete(id);
      return false;
    }
    const timer = setTimeout(() => {
      const current = getStore().getAccount(id);
      if (current) track(check(current));
    }, retry[tries]).unref();
    failed.set(id, { tries: tries + 1, timer });
    return true;
  }

  /** Reads one account and records the result. */
  async function inspect(account: Account) {
    const key = browserOf(account);
    if (closed || using(windows, key)) return;
    if (!existsSync(profile(key))) return record(account, 'sign_in_needed');
    clearTimeout(failed.get(account.id)?.timer);
    const use = { id: account.id, key };
    checking.add(use);
    try {
      const seen = await browser.read(profile(key), account);
      failed.delete(account.id);
      found.set(key, seen.logins);
      const { status, message } = verdict(account, seen);
      record(account, status, message);
    } catch (error) {
      record(account, getStore().getAccount(account.id)?.sessionStatus ?? 'unknown',
        ['SMM could not check this account.', error instanceof Error && error.message, tryAgain(account) && 'SMM tries again by itself.'].filter(Boolean).join(' '));
    } finally {
      checking.delete(use);
    }
  }

  /** Checks run one at a time so SMM never loads several hidden pages together. */
  function check(account: Account): Promise<void> {
    const use = { id: account.id, key: browserOf(account) };
    asked.add(use);
    const next = queue.then(() => {
      const holder = using(windows, browserOf(account));
      if (holder) conflict(`Close the browser window for ${getStore().getAccount(holder.id)?.identity ?? account.identity} so SMM can check ${account.identity}.`);
      return inspect(account);
    }).finally(() => asked.delete(use));
    queue = next.catch(() => {});
    return next;
  }

  /** Opens a normal Edge window, and checks the accounts again when it closes. */
  async function openWindow(account: Account, url: string) {
    const use = { id: account.id, key: browserOf(account) };
    // From here on, no page or check starts in this profile.
    windows.add(use);
    try {
      while (using(checking, use.key) || using(starting, use.key)) await wait(50);
      await Promise.all([...lives.values()].filter(live => live.key === use.key).map(live => live.close()));
      const opened = await browser.open(profile(use.key), url);
      track(opened.closed.then(async () => {
        windows.delete(use);
        // One sign-in can change every account that shares the profile.
        if (!closed && !using(windows, use.key)) await Promise.allSettled(allAccounts().filter(other => browserOf(other) === use.key).map(check));
      }));
    } catch (error) {
      windows.delete(use);
      throw error;
    }
  }

  /** Opens the browser that SMM shows inside its own page. */
  async function openInside(account: Account, url: string) {
    const { id } = account;
    const live = lives.get(id);
    if (live) return live.open(url);
    const use = { id, key: browserOf(account) };
    starting.add(use);
    try {
      const session = await browser.live(profile(use.key), url);
      lives.set(id, Object.assign(session, { key: use.key }));
      track(session.closed.then(() => {
        lives.delete(id);
        const current = getStore().getAccount(id);
        if (!closed && current && !hasWindow(current)) return check(current);
      }));
    } finally {
      starting.delete(use);
    }
  }

  /** Shows a page inside SMM, or in a separate window when asked, when one is already open, or when the platform needs it. */
  async function open(account: Account, url: string, { window = false } = {}): Promise<'inside' | 'window'> {
    if (window || WINDOW_ONLY.includes(account.platform) || hasWindow(account)) {
      await openWindow(account, url);
      return 'window';
    }
    await openInside(account, url);
    return 'inside';
  }

  const checkAll = async () => void await Promise.allSettled(allAccounts().map(check));

  /** Deletes the saved sign-ins that no account uses. A profile that is still open is left for the next start. */
  async function prune() {
    await Promise.all([...lives].filter(([id]) => !getStore().getAccount(id)).map(([, live]) => live.close()));
    for (const id of messages.keys()) if (!getStore().getAccount(id)) messages.delete(id);
    const kept = new Set([...allAccounts().map(browserOf), ...[...windows, ...checking, ...starting].map(use => use.key)]);
    const names = await readdir(profiles).catch(() => [] as string[]);
    await Promise.all(names.filter(key => /^(workspace-.+|[0-9a-f-]{36})$/.test(key) && !kept.has(key)).map(async key => {
      found.delete(key);
      await rm(profile(key), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
    }));
  }

  /** What each account is doing now. A later line replaces an earlier one. */
  function notes(): Record<string, SignInNote> {
    const result: Record<string, SignInNote> = {};
    for (const [id, message] of messages) result[id] = { message };
    for (const { id } of asked) result[id] = { phase: 'checking' };
    for (const { id } of starting) result[id] = { phase: 'open' };
    for (const id of lives.keys()) result[id] = { ...messages.has(id) ? { message: messages.get(id) } : {}, phase: 'open', inside: true };
    if (windows.size) for (const account of allAccounts()) if (hasWindow(account)) result[account.id] = { phase: 'open', shared: true };
    for (const { id } of windows) result[id] = { phase: 'open' };
    return result;
  }

  /** Settles when the checks that started so far have finished. Open windows do not count. */
  async function idle() {
    await new Promise(resolve => setImmediate(resolve));
    await queue;
  }

  const timer = setInterval(() => track(checkAll()), RECHECK_MS);
  timer.unref();

  return {
    open, check, checkAll, prune, notes, idle,
    /** Starts a check without waiting for it. */
    checkSoon: (account?: Account) => track(account ? check(account) : checkAll()),
    hasWindow,
    live: (id: string) => lives.get(id),
    /** The main logins that each account's browser had at its last check. */
    logins: (accounts: Account[]) => Object.fromEntries(accounts.map(account => [account.id, found.get(browserOf(account)) ?? []])),
    close() {
      closed = true;
      clearInterval(timer);
      for (const { timer: next } of failed.values()) clearTimeout(next);
      for (const live of lives.values()) void live.close();
    },
  };
}

export type SignIns = ReturnType<typeof createSignIns>;
