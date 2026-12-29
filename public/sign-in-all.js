// "Sign in to all": works out which sign-ins are missing and leads the owner through them.
import { LOGINS, MAIN_LOGINS, PASSWORD, WINDOW_ONLY, accountLogin, hasOwnBrowser } from './platform-rules.js';

const browserOf = account => hasOwnBrowser(account) ? account.id : 'shared';

export const sameBrowser = (one, other) => browserOf(one) === browserOf(other);
export const isSignedIn = account => account.sessionStatus === 'signed_in';

/** The main login that opens this account. X has its own window, where the owner signs in to everything at once. */
export function mainLogin(account) {
  const login = accountLogin(account);
  return MAIN_LOGINS[login] && !WINDOW_ONLY.includes(account.platform) ? login : '';
}

const has = (account, logins) => (logins[account.id] ?? []).includes(mainLogin(account));

/** The main logins of the browser that a workspace shares. */
export function mainLogins(accounts, logins) {
  const found = new Map();
  for (const account of accounts) {
    const login = mainLogin(account);
    if (login && !hasOwnBrowser(account) && !found.has(login)) found.set(login, { login, account, signedIn: has(account, logins) });
  }
  return [...found.values()];
}

/** Main logins first, because one of them can open several accounts. */
function rank(account) {
  if (accountLogin(account) === PASSWORD) return 3;
  if (WINDOW_ONLY.includes(account.platform)) return 2;
  return mainLogin(account) ? 0 : 1;
}

/** What the owner still has to do, in order: main logins, the accounts they open, X, then own passwords. */
export function signInSteps(accounts, logins, skipped = new Set()) {
  const mains = new Map();
  const steps = [];
  for (const account of accounts.filter(item => !isSignedIn(item)).toSorted((a, b) => rank(a) - rank(b))) {
    const login = has(account, logins) ? '' : mainLogin(account);
    const id = `${login} ${browserOf(account)}`;
    if (login && skipped.has(id)) continue;
    if (login && !mains.has(id)) mains.set(id, { id, login, account });
    if (!skipped.has(account.id)) steps.push({ id: account.id, account });
  }
  return [...mains.values(), ...steps];
}

function instruction({ login, account }) {
  const { platform, identity } = account;
  if (login) return `Sign in to ${login} in the Edge window, then close it. SMM continues here.`;
  if (WINDOW_ONLY.includes(platform)) return `Sign in to ${identity} on ${platform} in the Edge window, then close it.`;
  if (LOGINS[platform].length === 1) return `Choose ${identity} on ${platform}.`;
  const way = accountLogin(account);
  return `Sign in to ${identity} on ${platform}${way === PASSWORD ? ' with its own password' : way ? `. Choose Continue with ${way}` : ''}.`;
}

/** Leads the owner through every sign-in that is missing. SMM's own checks decide when a step is done. */
export function createSignInAll({ state, open, close, check, guide, finish, wait = { first: 4000, between: 15_000 } }) {
  let round;
  let timer;

  /** Checks after a new page, but not so often that the platform has to load again and again. */
  function plan() {
    if (timer) return;
    const mine = round;
    const own = timer = setTimeout(async () => {
      mine.changed = false;
      mine.checked = true;
      await check(mine.step.id).catch(() => {});
      if (timer !== own) return;
      timer = undefined;
      if (mine.changed) plan();
    }, mine.checked ? wait.between : wait.first);
  }

  function forgetPage() {
    clearTimeout(timer);
    timer = undefined;
    if (round) Object.assign(round, { page: undefined, changed: false, checked: false });
  }

  function end() {
    forgetPage();
    round = undefined;
    guide();
  }

  function describe(step) {
    const { accounts, signIns } = state();
    const note = signIns[step.account.id];
    const checking = accounts.some(item => (step.login ? sameBrowser(item, step.account) : item.id === step.id) && signIns[item.id]?.phase === 'checking');
    const isOpen = note?.phase === 'open';
    const name = step.login || step.account.identity;
    const text = checking ? 'Checking the sign-in…'
      : isOpen ? [instruction(step), note.message].filter(Boolean).join(' ')
        : !step.login && note?.message || `${name} is not signed in yet.`;
    guide({ text, account: step.account, done: accounts.filter(isSignedIn).length, total: accounts.length, again: !checking && !isOpen, skip: !(step.login && isOpen) });
  }

  /** Runs after every refresh. */
  async function follow() {
    if (!round || round.busy) return;
    const mine = round;
    const { accounts, signIns, logins } = state();
    const [step] = signInSteps(accounts, logins, mine.skipped);
    const previous = mine.step;
    if (step && step.id === previous?.id) return describe(step);
    // Its own check may show that it needs nothing.
    if (step && signIns[step.account.id]?.phase === 'checking') return previous && describe(previous);
    mine.step = step;
    forgetPage();
    mine.busy = true;
    const leave = async () => { if (previous && !previous.login && state().signIns[previous.id]?.inside) await close(previous.id); };
    try {
      if (step) {
        describe(step);
        if (await open(step) === false) return void (round === mine && end());
        await leave();
      } else {
        end();
        await leave();
        finish(accounts.filter(item => !isSignedIn(item)).length);
      }
    } finally {
      mine.busy = false;
    }
    if (round === mine) describe(mine.step);
  }

  return {
    follow,
    active: () => Boolean(round),
    start() {
      round = { skipped: new Set() };
      return follow();
    },
    stop() { if (round) end(); },
    again() {
      if (round) round.step = undefined;
      return follow();
    },
    skip() {
      if (round?.step) round.skipped.add(round.step.id);
      return follow();
    },
    /** A new page may mean that the owner has signed in. */
    pageChanged(id, url) {
      if (!round?.step || round.step.id !== id) return;
      const page = url.split(/[?#]/)[0];
      if (page === round.page) return;
      Object.assign(round, { page, changed: true });
      plan();
    },
  };
}
