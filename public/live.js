// The browser area inside SMM: account tabs, the page picture, and the mouse and keyboard.
import { WINDOW_ONLY } from './platform-rules.js';
import { isSignedIn } from './sign-in-all.js';
import { button, escapeHtml as e, icon, platformBadge } from './ui.js';

// Studio pages need room. A narrower panel shows them scaled down.
const MIN_WIDTH = 1100;
const PRINTABLE = /^.$/u;

/** The part of the browser window that fits the panel, at a size Studio pages work with. */
export function viewport(width, height) {
  const scale = Math.max(1, MIN_WIDTH / width);
  return { width: Math.round(Math.min(2560, width * scale)), height: Math.round(Math.min(2560, Math.max(240, height * scale))) };
}

/** Whether SMM must send the key itself. Typed characters arrive as text, so Arabic and other keyboards work. */
export function sendsKey({ key, ctrlKey, altKey, metaKey, isComposing }) {
  if (isComposing || key === 'Process' || key === 'Dead') return false;
  if (!PRINTABLE.test(key)) return true;
  // AltGr types characters and reports Ctrl and Alt together. Paste arrives as text.
  return Boolean((ctrlKey || metaKey) && !altKey && !['v', 'c'].includes(key.toLowerCase()));
}

/** The account that the Browser button opens. */
export function startAccount(accounts, signIns, lastId) {
  return accounts.find(({ id }) => id === lastId) ?? accounts.find(({ id }) => signIns[id]?.inside) ?? accounts[0];
}

/** Where an account's browser is: `inside` SMM, in a `window`, or `closed`. Some platforms allow a `window only`. */
export function place(account, note) {
  if (note?.phase === 'open') return note.inside ? 'inside' : 'window';
  return WINDOW_ONLY.includes(account.platform) ? 'window only' : 'closed';
}

/** The app's part of a split, in percent. */
export const appShare = value => Number.isFinite(value) ? Math.round(Math.min(70, Math.max(25, value))) : 40;

// DevTools numbers for Alt, Ctrl, Meta, and Shift, added together.
const modifiers = event => (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);

const STORED = 'smm-browser';

function savedLayout() {
  try { return JSON.parse(localStorage.getItem(STORED)) ?? {}; } catch { return {}; }
}

/** The browser area of SMM: a tab for each account, over the page or beside it. Passes on clicks and typing. */
export function createLive(root, { call, notify, accounts, signIns, deliveries, connect, onDetails, onChange, onClosed, onPage }) {
  const narrow = matchMedia('(max-width: 735px)');
  const saved = savedLayout();
  let split = saved.split === true;
  let share = appShare(saved.share);
  let account;
  let stream;
  let connecting;
  let guided = false;
  let frame = { width: 1, height: 1 };
  let queue = [];
  let sending = false;
  const part = name => root.querySelector(`[data-live-${name}]`);

  const post = body => call('/api/live', { accountId: account.id, ...body });

  /** Sends input in order and in groups, so fast typing is not lost. */
  async function send(event) {
    if (!stream) return;
    // Only the latest pointer position matters while SMM is busy.
    if (event.type === 'mouseMoved' && queue.at(-1)?.type === 'mouseMoved') queue.pop();
    queue.push(event);
    if (sending) return;
    sending = true;
    try {
      while (queue.length) {
        const events = queue.splice(0, 400);
        await post({ events });
      }
    } catch (error) {
      queue = [];
      if (error.status !== 404) notify(error.message, 'error');
    } finally { sending = false; }
  }

  const prepared = () => deliveries().filter(job => job.accountId === account.id && job.status === 'running');

  function ask(html) {
    part('ask').innerHTML = html;
    part('ask').hidden = !html;
  }

  /** Offers the approved files when the page asks for one. */
  function askForFile() {
    const jobs = prepared();
    ask(jobs.length
      ? `<p>The page is asking for a file. Choose the approved one:</p><div class="h-stack">${jobs.map(job => `${button(`Video: ${job.approved.title}`, { kind: 'tiny', value: `file:${job.id}:video` })}${job.approved.coverMediaId ? button('Cover', { kind: 'tiny', value: `file:${job.id}:cover` }) : ''}`).join('')}${button('Cancel', { kind: 'tiny', value: 'dismiss' })}</div>`
      : `<p>The page is asking for a file. Choose <strong>Prepare in Studio</strong> in Planner first, so the approved video is ready here.</p>${button('OK', { kind: 'tiny', value: 'dismiss' })}`);
  }

  /** Handles what the hidden browser sends: pictures, address changes, questions, and closing. */
  function receive(event) {
    if (event.type === 'frame') {
      frame = event;
      part('picture').src = `data:image/jpeg;base64,${event.data}`;
      root.dataset.ready = '';
    }
    if (event.type === 'page') {
      part('address').textContent = event.url.startsWith('http') ? new URL(event.url).host : '';
      onPage(account.id, event.url);
    }
    if (event.type === 'files') askForFile();
    if (event.type === 'dialog') {
      ask(`<p dir="auto">${e(event.message || 'Leave this page?')}</p><div class="h-stack">${button('OK', { kind: 'primary', value: 'yes' })}${event.kind === 'alert' ? '' : button('Cancel', { value: 'no' })}</div>`);
    }
    if (event.type === 'closed') {
      detach();
      if (covers() && !guided) hide();
      else wait('Checking the sign-in…');
      onClosed();
    }
  }

  function resize() {
    const { clientWidth, clientHeight } = part('stage');
    if (clientWidth && clientHeight) send({ kind: 'resize', ...viewport(clientWidth, clientHeight) });
  }

  const covers = () => !split || narrow.matches;

  function arrange() {
    if (root.hidden) delete document.body.dataset.browser;
    else document.body.dataset.browser = covers() ? 'full' : 'split';
    document.body.style.setProperty('--app-share', share / 100);
    part('divider').setAttribute('aria-valuenow', share);
    for (const control of root.querySelectorAll('[data-live-layout] button')) control.setAttribute('aria-pressed', control.value === (split ? 'split' : 'full'));
  }

  function remember() {
    try { localStorage.setItem(STORED, JSON.stringify({ split, share })); } catch { /* The choice then lasts until SMM closes. */ }
    arrange();
  }

  function wait(text, controls = '') {
    part('wait').innerHTML = `<p>${e(text)}</p>${controls ? `<div class="h-stack">${controls}</div>` : ''}`;
  }

  function renderTabs() {
    const html = accounts().map(item => {
      const open = signIns()[item.id]?.phase === 'open';
      return `<button type="button" class="live-tab" value="tab:${e(item.id)}" aria-pressed="${item.id === account?.id}" title="${e(`${item.platform} · ${item.identity}`)}">${platformBadge(item.platform, { small: true })}<span class="line">${e(item.identity)}</span>${open ? '<span class="live-dot"></span><span class="visually-hidden">open</span>' : ''}</button>`;
    }).join('');
    const tabs = part('tabs');
    if (tabs.dataset.html === html) return;
    const focused = tabs.contains(document.activeElement) ? document.activeElement.value : undefined;
    tabs.innerHTML = html;
    tabs.dataset.html = html;
    if (focused) [...tabs.children].find(tab => tab.value === focused)?.focus();
  }

  /** Says why no page is shown, and offers the next step. */
  function explain() {
    if (!account) return wait(accounts().length ? 'Choose an account above to open its browser.' : 'Add an account in Workspaces first.');
    const note = signIns()[account.id];
    const separate = button('Separate window', { value: 'window', iconName: 'external' });
    if (note?.phase === 'checking') return wait('Checking the sign-in…');
    switch (place(account, note)) {
      case 'window': return wait(note?.shared ? 'Another window of this workspace is open. Close it first.' : inWindow(account));
      case 'window only': return wait(`${account.platform} works in a separate window only.`, separate);
      default: {
        const several = !guided && !isSignedIn(account) && accounts().filter(item => !isSignedIn(item)).length > 1;
        return wait(isSignedIn(account) ? `${account.identity} is signed in.` : `${account.identity} needs a sign-in.`,
          (several ? button('Sign in to all', { kind: 'primary', action: 'sign-in-all' }) : '')
          + button('Open browser', { kind: several ? '' : 'primary', value: `tab:${account.id}` }) + separate);
      }
    }
  }

  const inWindow = ({ identity }) => guided ? 'The Edge window is open.' : `${identity} is open in a separate window. Close that window when you are done.`;

  function detach() {
    stream?.close();
    stream = undefined;
    observer.disconnect();
    queue = [];
    ask('');
    part('bar').hidden = true;
    part('address').textContent = '';
    part('picture').removeAttribute('src');
    delete root.dataset.ready;
  }

  function reveal(next) {
    detach();
    account = next;
    connecting = undefined;
    root.hidden = false;
    arrange();
    renderTabs();
    onChange();
  }

  function hide() {
    if (root.hidden) return;
    detach();
    connecting = undefined;
    root.hidden = true;
    arrange();
    onChange();
  }

  /** Shows the browser that is already running for this account. `onMissing` runs when it has just closed. */
  function show(next, onMissing = () => receive({ type: 'closed' })) {
    reveal(next);
    wait(`Opening ${account.platform}…`);
    part('bar').hidden = false;
    part('details').hidden = !prepared().length;
    part('picture').alt = `${account.platform} page`;
    part('keys').setAttribute('aria-label', `Type into the ${account.platform} page`);
    stream = new EventSource(`/api/live?account=${encodeURIComponent(account.id)}`);
    stream.onmessage = message => receive(JSON.parse(message.data));
    stream.onerror = () => { if (stream?.readyState === EventSource.CLOSED) onMissing(); };
    observer.observe(part('stage'));
    part('keys').focus({ preventScroll: true });
  }

  /** Opens an account's tab, and starts its browser when it is closed. */
  async function select(next, window = false) {
    const where = next && place(next, signIns()[next.id]);
    if (where === 'inside' && !window) return show(next, () => start(next));
    reveal(next);
    if (!next || (where !== 'closed' && !window)) return explain();
    await start(next, window);
  }

  /** `login` opens that main login instead of the account's own page. */
  async function start(next, window = false, login = undefined) {
    reveal(next);
    const attempt = connecting = {};
    wait(`Opening ${next.platform}…`);
    const current = () => connecting === attempt && !root.hidden;
    try {
      const shown = await connect(next.id, window, login);
      if (!current()) return shown;
      connecting = undefined;
      if (shown === 'inside') show(next);
      else if (shown === 'window') wait(inWindow(next));
      // The owner kept the pages that were open.
      else if (place(next, signIns()[next.id]) === 'inside') show(next);
      else explain();
      return shown;
    } catch (error) {
      if (!current()) return;
      connecting = undefined;
      wait(error.message, button('Try again', { kind: 'primary', value: `tab:${next.id}` }));
    }
  }

  /** Shows what to do next above the page, while SMM leads the owner through the sign-ins. */
  function guide(next) {
    const strip = part('guide');
    guided = Boolean(next);
    strip.hidden = !next;
    if (!next) return void (strip.innerHTML = strip.dataset.html = '');
    const html = `${platformBadge(next.account.platform, { small: true })}<div class="live-step"><small class="muted">${next.done} of ${next.total} signed in</small><strong dir="auto">${e(next.text)}</strong></div>
      ${next.again ? button('Open again', { kind: 'primary', action: 'sign-in-again' }) : ''}${next.skip ? button('Skip', { action: 'sign-in-skip' }) : ''}${button('Stop', { action: 'sign-in-stop' })}`;
    // The same step may be described on every refresh. A button that has the focus must stay.
    if (strip.dataset.html === html) return;
    strip.innerHTML = html;
    strip.dataset.html = html;
  }

  /** Follows changes to the accounts. A page on screen stays as it is. */
  function update() {
    if (root.hidden) return;
    const latest = accounts().find(({ id }) => id === account?.id);
    if (account && !latest) {
      detach();
      connecting = undefined;
    }
    account = latest;
    renderTabs();
    if (!stream && !connecting) explain();
  }

  let settle;
  const observer = new ResizeObserver(() => { clearTimeout(settle); settle = setTimeout(() => { if (stream) resize(); }, 200); });

  function connectStage() {
    const stage = part('stage');
    const keys = part('keys');
    const buttons = ['left', 'middle', 'right'];
    // Convert a place on the picture to the same place on the real page.
    const point = event => {
      const box = part('picture').getBoundingClientRect();
      return { x: Math.round((event.clientX - box.left) * frame.width / box.width), y: Math.round((event.clientY - box.top) * frame.height / box.height) };
    };
    const mouse = (type, event) => send({ kind: 'mouse', type, ...point(event), modifiers: modifiers(event), buttons: event.buttons & 7,
      button: type === 'mouseMoved' ? (event.buttons & 1 ? 'left' : 'none') : buttons[event.button] ?? 'none', clickCount: type === 'mouseMoved' ? 0 : Math.min(3, event.detail || 1) });
    const control = event => event.target.closest('.live-ask, .live-wait');
    stage.addEventListener('mousedown', event => {
      if (control(event)) return;
      event.preventDefault();
      // The keyboard field follows the click, so suggestions for Arabic and other languages open nearby.
      const box = stage.getBoundingClientRect();
      keys.style.left = `${event.clientX - box.left}px`;
      keys.style.top = `${event.clientY - box.top}px`;
      keys.focus({ preventScroll: true });
      mouse('mousePressed', event);
      addEventListener('mouseup', up => mouse('mouseReleased', up), { once: true });
    });
    stage.addEventListener('mousemove', event => { if (!control(event)) mouse('mouseMoved', event); });
    stage.addEventListener('contextmenu', event => event.preventDefault());
    stage.addEventListener('wheel', event => {
      event.preventDefault();
      if (control(event)) return;
      const step = event.deltaMode ? 32 : 1;
      send({ kind: 'wheel', ...point(event), dx: event.deltaX * step, dy: event.deltaY * step, modifiers: modifiers(event) });
    }, { passive: false });
    for (const type of ['keydown', 'keyup']) keys.addEventListener(type, event => {
      if (!sendsKey(event)) return;
      event.preventDefault();
      send({ kind: 'key', type: type === 'keydown' ? 'keyDown' : 'keyUp', key: event.key, code: event.code, keyCode: event.keyCode, modifiers: modifiers(event) });
    });
    const typed = event => {
      if (event.isComposing) return;
      if (keys.value) send({ kind: 'text', text: keys.value });
      keys.value = '';
    };
    keys.addEventListener('input', typed);
    keys.addEventListener('compositionend', () => typed({}));
  }

  function connectDivider() {
    const divider = part('divider');
    divider.addEventListener('pointerdown', event => {
      event.preventDefault();
      divider.setPointerCapture(event.pointerId);
    });
    divider.addEventListener('pointermove', event => {
      if (!divider.hasPointerCapture(event.pointerId)) return;
      const { right, width } = root.getBoundingClientRect();
      const area = width / (1 - share / 100);
      share = appShare(100 - (right - event.clientX) / area * 100);
      arrange();
    });
    divider.addEventListener('lostpointercapture', remember);
    divider.addEventListener('keydown', event => {
      const step = { ArrowLeft: -5, ArrowRight: 5 }[event.key];
      if (!step) return;
      event.preventDefault();
      share = appShare(share + step);
      remember();
    });
  }

  async function press(value) {
    const [action, id, asset] = value.split(':');
    if (action === 'tab') return select(accounts().find(item => item.id === id));
    if (action === 'full' || action === 'split') {
      split = action === 'split';
      return remember();
    }
    if (action === 'back' || action === 'reload') return send({ kind: action });
    if (action === 'hide') return hide();
    if (action === 'done') return post({ action: 'close' });
    if (action === 'details') return onDetails(prepared()[0]);
    if (action === 'window') return select(account, true);
    ask('');
    if (action === 'yes' || action === 'no') await send({ kind: 'dialog', accept: action === 'yes' });
    if (action === 'file') await post({ action: 'file', deliveryId: id, asset });
    part('keys')?.focus();
  }

  root.addEventListener('click', event => {
    const control = event.target.closest('button');
    if (control && !control.dataset.action) press(control.value).catch(error => notify(error.message, 'error'));
  });

  root.innerHTML = `<div class="live-divider" data-live-divider role="separator" tabindex="0" aria-orientation="vertical" aria-label="Size of the app and the browser" aria-valuemin="25" aria-valuemax="70"></div>
    <header class="live-top"><div class="live-tabs" data-live-tabs role="group" aria-label="Account browsers"></div>
      <div class="segmented" data-live-layout role="group" aria-label="Browser size">${button('Full', { value: 'full', pressed: !split })}${button('Split', { value: 'split', pressed: split })}</div>
      <button type="button" class="icon-button" value="hide" aria-label="Hide the browser" title="Hide the browser">${icon('close')}</button></header>
    <div class="live-guide" data-live-guide role="status" hidden></div>
    <div class="live-bar" data-live-bar hidden>${button('Back', { kind: 'tiny', value: 'back' })}${button('Reload', { kind: 'tiny', value: 'reload' })}<small class="live-address muted line" data-live-address></small>
      <span data-live-details>${button('Post details', { kind: 'tiny', value: 'details' })}</span>${button('Separate window', { kind: 'tiny', value: 'window', iconName: 'external' })}${button('Done', { kind: 'primary', value: 'done' })}</div>
    <div class="live-stage" data-live-stage><div class="live-wait" data-live-wait></div><img data-live-picture alt="" draggable="false">
      <textarea data-live-keys autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>
      <div class="live-ask" data-live-ask role="alert" hidden></div></div>`;
  connectStage();
  connectDivider();
  arrange();
  narrow.addEventListener('change', arrange);

  return {
    show, hide, update, guide,
    /** Opens one step of the sign-ins. */
    open: (next, login) => !login && place(next, signIns()[next.id]) === 'inside' ? show(next, () => start(next)) : start(next, false, login),
    shown: () => !root.hidden,
    toggle: () => root.hidden ? select(startAccount(accounts(), signIns(), account?.id)) : hide(),
    /** Opening another SMM page. A browser that covers the page makes way for it. */
    makeWay: () => { if (covers()) hide(); },
  };
}
