// Shows a hidden Edge page inside SMM: pictures go out, and clicks, typing, and files come in.
import type { HiddenUser } from './edge.ts';

/** What the page inside SMM needs to show and follow a hidden browser. */
export type LiveEvent =
  | { type: 'frame'; data: string; width: number; height: number }
  | { type: 'page'; url: string; title: string }
  | { type: 'files' }
  | { type: 'dialog'; kind: string; message: string }
  | { type: 'closed' };

type Input = Record<string, unknown>;

export interface LiveSession {
  closed: Promise<void>;
  open(url: string): Promise<void>;
  subscribe(listener: (event: LiveEvent) => void): () => void;
  input(event: Input): Promise<void>;
  files(paths: string[]): Promise<void>;
  close(): Promise<void>;
}

// Long enough to finish an upload while another account's tab is on screen.
const ABANDONED_MS = 60 * 60 * 1000;
const BUTTONS = ['none', 'left', 'middle', 'right'];
const MOUSE = ['mousePressed', 'mouseReleased', 'mouseMoved'];
const KEYS = ['keyDown', 'keyUp'];

function unsupported(): never {
  throw Object.assign(new Error('This browser input is not supported.'), { statusCode: 400 });
}

// Only plain, expected values reach the browser.
const number = (value: unknown, min = -10_000, max = 10_000) =>
  typeof value === 'number' && value >= min && value <= max ? value : unsupported();
const string = (value: unknown, max: number) => typeof value === 'string' && value.length <= max ? value : unsupported();
const one = (value: unknown, allowed: string[]) => allowed.includes(value as string) ? value as string : unsupported();

/** Opens a page in a hidden Edge and streams its current tab. The person looking at SMM does the clicking and typing. */
export async function startLive({ control, gone, leave }: HiddenUser, url: string): Promise<LiveSession> {
  const listeners = new Set<(event: LiveEvent) => void>();
  const latest = new Map<LiveEvent['type'], LiveEvent>();
  /** Open tabs, oldest first. The last one is on screen. */
  const tabs: { target: string; session: string }[] = [];
  let size = { width: 1280, height: 800 };
  let chooser: number | undefined;
  let abandoned: NodeJS.Timeout | undefined;
  let ending: Promise<void> | undefined;
  const { promise: closed, resolve: settle } = Promise.withResolvers<void>();

  const current = () => tabs.at(-1);
  const send = (method: string, params = {}, session = current()?.session) =>
    session ? control.send(method, params, session) : Promise.resolve(undefined);

  function emit(event: LiveEvent) {
    if (event.type === 'frame' || event.type === 'page' || event.type === 'dialog') latest.set(event.type, event);
    for (const listener of listeners) listener(event);
  }

  /** Brings a tab to the front and starts sending its pictures. */
  async function show(session: string) {
    await send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false }, session);
    await send('Page.bringToFront', {}, session);
    await send('Page.startScreencast', { format: 'jpeg', quality: 75, maxWidth: size.width, maxHeight: size.height }, session);
  }

  /** Closes this page and its popups. Other accounts may still use the same browser. */
  function end() {
    return ending ??= (async () => {
      clearTimeout(abandoned);
      await Promise.all(tabs.splice(0).map(({ target }) => control.send('Target.closeTarget', { targetId: target })));
      await leave();
      emit({ type: 'closed' });
      listeners.clear();
      settle();
    })();
  }

  async function announce(target: string) {
    const info = await control.send('Target.getTargetInfo', { targetId: target });
    if (info && current()?.target === target) emit({ type: 'page', url: info.targetInfo.url, title: info.targetInfo.title });
  }

  /** A question or file request belongs to the tab that asked. */
  function forget() {
    chooser = undefined;
    latest.delete('dialog');
  }

  /** Shows a new tab, such as a sign-in popup. */
  async function adopt(target: string) {
    const { sessionId: session } = await control.send('Target.attachToTarget', { targetId: target, flatten: true }) ?? {};
    if (!session) return;
    const previous = current();
    tabs.push({ target, session });
    forget();
    if (previous) await send('Page.stopScreencast', {}, previous.session);
    await send('Page.enable', {}, session);
    await send('Page.setInterceptFileChooserDialog', { enabled: true }, session);
    await show(session);
    await announce(target);
  }

  /** A tab was closed. Shows the one before it, or ends when none is left. */
  function drop(target: string) {
    const index = tabs.findIndex(tab => tab.target === target);
    if (index < 0) return;
    const wasShown = index === tabs.length - 1;
    tabs.splice(index, 1);
    const next = current();
    if (!next) return void end();
    if (!wasShown) return;
    forget();
    void show(next.session).then(() => announce(next.target));
  }

  control.on(({ method, params, sessionId }) => {
    // Only pages that this page opened itself. Sign-in checks and other accounts use the same browser.
    if (method === 'Target.targetCreated' && params.targetInfo.type === 'page' && tabs.some(tab => tab.target === params.targetInfo.openerId)) {
      void adopt(params.targetInfo.targetId);
    }
    if (method === 'Target.targetDestroyed') drop(params.targetId);
    if (method === 'Target.targetInfoChanged' && params.targetInfo.targetId === current()?.target) {
      emit({ type: 'page', url: params.targetInfo.url, title: params.targetInfo.title });
    }
    // Edge sends the next picture after this answer.
    if (method === 'Page.screencastFrame') void send('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId);
    if (!sessionId || sessionId !== current()?.session) return;
    if (method === 'Page.screencastFrame') emit({ type: 'frame', data: params.data, width: params.metadata.deviceWidth, height: params.metadata.deviceHeight });
    if (['Page.frameNavigated', 'Page.navigatedWithinDocument', 'Page.loadEventFired'].includes(method)) void announce(current()!.target);
    if (method === 'Page.fileChooserOpened') {
      chooser = params.backendNodeId;
      emit({ type: 'files' });
    }
    if (method === 'Page.javascriptDialogOpening') {
      if (params.type === 'beforeunload') void send('Page.handleJavaScriptDialog', { accept: true });
      else emit({ type: 'dialog', kind: params.type, message: params.message });
    }
  });

  async function open(address: string) {
    const { targetId } = await control.send('Target.createTarget', { url: 'about:blank', newWindow: true }) ?? {};
    if (!targetId) throw new Error('The browser could not open a page.');
    await adopt(targetId);
    await send('Page.navigate', { url: address });
  }

  /** Closes the browser when nobody has watched it for an hour. */
  function watchForNobody() {
    clearTimeout(abandoned);
    if (!listeners.size) abandoned = setTimeout(() => void end(), ABANDONED_MS).unref();
  }

  async function back() {
    if (tabs.length > 1) return void await control.send('Target.closeTarget', { targetId: current()!.target });
    const history = await send('Page.getNavigationHistory');
    const entry = history?.entries[history.currentIndex - 1];
    if (entry && entry.url !== 'about:blank') await send('Page.navigateToHistoryEntry', { entryId: entry.id });
  }

  // Nothing here waits for the page. While it asks a question it is frozen, and the answer comes in through here too.
  async function input(event: Input) {
    const modifiers = event.modifiers === undefined ? 0 : number(event.modifiers, 0, 15);
    switch (event.kind) {
      case 'mouse':
        void send('Input.dispatchMouseEvent', {
          type: one(event.type, MOUSE), x: number(event.x), y: number(event.y), modifiers,
          button: event.button === undefined ? 'none' : one(event.button, BUTTONS),
          buttons: event.buttons === undefined ? 0 : number(event.buttons, 0, 7),
          clickCount: event.clickCount === undefined ? 0 : number(event.clickCount, 0, 3),
        });
        return;
      case 'wheel':
        void send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: number(event.x), y: number(event.y), deltaX: number(event.dx), deltaY: number(event.dy), modifiers });
        return;
      case 'key': {
        const type = one(event.type, KEYS);
        const key = string(event.key, 40);
        // Enter needs a character with it, or the page ignores it.
        const text = type === 'keyDown' && key === 'Enter' ? '\r' : undefined;
        void send('Input.dispatchKeyEvent', {
          type: type === 'keyDown' && !text ? 'rawKeyDown' : type, key, code: string(event.code, 40), modifiers, text,
          windowsVirtualKeyCode: number(event.keyCode, 0, 255),
          // 2 means Ctrl, so this is Ctrl+A.
          commands: type === 'keyDown' && modifiers === 2 && key.toLowerCase() === 'a' ? ['selectAll'] : undefined,
        });
        return;
      }
      case 'text': void send('Input.insertText', { text: string(event.text, 20_000) }); return;
      case 'dialog':
        latest.delete('dialog');
        void send('Page.handleJavaScriptDialog', { accept: event.accept === true });
        return;
      case 'resize':
        size = { width: Math.round(number(event.width, 320, 2560)), height: Math.round(number(event.height, 240, 2560)) };
        if (current()) void show(current()!.session);
        return;
      case 'reload': void send('Page.reload'); return;
      case 'back': void back(); return;
      default: unsupported();
    }
  }

  void gone.then(end);
  try {
    await control.send('Target.setDiscoverTargets', { discover: true });
    await open(url);
  } catch (error) {
    await end();
    throw error;
  }
  watchForNobody();

  return {
    closed, open, input,
    subscribe(listener) {
      listeners.add(listener);
      watchForNobody();
      for (const event of latest.values()) listener(event);
      return () => { listeners.delete(listener); watchForNobody(); };
    },
    async files(paths) {
      if (chooser === undefined) throw Object.assign(new Error('The page is not asking for a file.'), { statusCode: 409 });
      const backendNodeId = chooser;
      chooser = undefined;
      await send('DOM.setFileInputFiles', { files: paths, backendNodeId });
    },
    close: end,
  };
}
