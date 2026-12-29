// The local web server. It serves the pages in public/, answers the /api calls, and stores uploads and backups.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import { dirname, extname, join, resolve, win32 } from 'node:path';
import { homedir } from 'node:os';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createStore } from './store.ts';
import { discardRestore, exportBackup, mediaPath, unpackBackup } from './backup.ts';
import { createRunner } from './runner.ts';
import { createEdge } from './edge.ts';
import { createSignIns, type SignInBrowser } from './sign-in.ts';
import type { Account } from './contracts.ts';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));
// Largest video or cover (16 GB) and largest backup (256 GB) that SMM accepts.
const mediaLimit = 16 * 1024 ** 3;
const backupLimit = 256 * 1024 ** 3;
const mimeTypes: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mpeg': 'video/mpeg',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
};
const staticTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
};

class HttpError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

function json(response: ServerResponse, status: number, content: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(content));
}

/** Reads a JSON request of up to 16 MB. */
async function jsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'Expected JSON data.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16 * 1024 ** 2) throw new HttpError(413, 'The request is too large.');
    chunks.push(chunk);
  }
  let parsed;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400, 'The request contains invalid JSON.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'Expected an object.');
  return parsed;
}

/** Saves an upload to disk while it arrives, and stops when it passes the limit. */
async function writeUpload(request: IncomingMessage, target: string, limit: number) {
  if (Number(request.headers['content-length']) > limit) throw new HttpError(413, 'The file is too large.');
  let size = 0;
  const meter = new Transform({ transform(chunk, _encoding, done) {
    size += chunk.length;
    if (size > limit) return done(new HttpError(413, 'The file is too large.'));
    done(null, chunk);
  } });
  await pipeline(request, meter, createWriteStream(target, { flags: 'wx' }));
  if (!size) throw new HttpError(400, 'The selected file is empty.');
  return size;
}

/** Sends a media file. A video player asks for parts of it with the Range header. */
async function streamMedia(request: IncomingMessage, response: ServerResponse, path: string, mime: string) {
  const { size } = await stat(path);
  const range = request.headers.range;
  const headers: Record<string, string | number> = { 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Content-Length': size };
  let start = 0;
  let end = size - 1;
  if (range) {
    // "bytes=100-200" is a part, "bytes=100-" runs to the end, and "bytes=-200" is the last 200 bytes.
    const matched = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (matched?.[1]) {
      start = Number(matched[1]);
      if (matched[2]) end = Math.min(end, Number(matched[2]));
    } else if (matched?.[2]) {
      start = Math.max(0, size - Number(matched[2]));
    }
    if (!matched || (!matched[1] && !matched[2]) || start > end) {
      response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    headers['Content-Length'] = end - start + 1;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  response.writeHead(range ? 206 : 200, headers);
  if (request.method === 'HEAD') return response.end();
  await pipeline(createReadStream(path, { start, end }), response);
}

/** Removes the folder and any characters that Windows does not allow, then checks the file type. */
function filenameFrom(input: string | null) {
  const name = win32.basename(input ?? '').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim();
  const mime = mimeTypes[extname(name).toLowerCase()];
  if (!mime || name.length > 240) throw new HttpError(415, 'Choose an MP4, MOV, WebM, MKV, MPEG, JPEG, PNG, or WebP file.');
  return { name, mime };
}

/** The data folder in use. After a restore, active.txt names the new one. */
async function activeDirectory(root: string) {
  let active;
  try { active = (await readFile(join(root, 'active.txt'), 'utf8')).trim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    active = 'data';
  }
  if (active !== 'data' && !/^data-[0-9a-f-]{36}$/.test(active)) throw new Error('Invalid SMM active database location.');
  const path = join(root, active);
  if (active !== 'data') await stat(join(path, 'smm.sqlite'));
  return path;
}

/** Starts SMM on 127.0.0.1, so only this PC can reach it. */
export async function startServer({ root, port, browser = createEdge() }: { root: string; port: number; browser?: SignInBrowser }) {
  root = resolve(root);
  const scratch = join(root, 'scratch');
  const data = await activeDirectory(root);
  await mkdir(scratch, { recursive: true });
  await mkdir(join(data, 'media'), { recursive: true });
  let store = createStore(data);
  let restoring = false;
  let pending = 0;
  const signIns = createSignIns(() => store, { root, browser });
  const runner = createRunner(() => store, { scratchDir: scratch, browser: signIns });

  function liveSession(accountId: unknown) {
    const session = typeof accountId === 'string' ? signIns.live(accountId) : undefined;
    if (!session) throw new HttpError(404, 'This browser is closed. Open it again.');
    return session;
  }

  /** Sends pictures and page events until the browser or the SMM page closes. */
  function streamLive(response: ServerResponse, accountId: string | null) {
    const session = liveSession(accountId);
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
    const stop = session.subscribe(event => {
      // A slow page skips pictures instead of falling behind.
      if (event.type === 'frame' && response.writableNeedDrain) return;
      response.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.type === 'closed') response.end();
    });
    response.on('close', stop);
  }

  /** Passes clicks, typing, and approved files to the browser shown inside SMM. */
  async function controlLive({ accountId, events, action, deliveryId, asset }: Record<string, unknown>) {
    const session = liveSession(accountId);
    if (action === 'close') return session.close();
    if (action === 'file') {
      const delivery = typeof deliveryId === 'string' ? store.getDelivery(deliveryId) : undefined;
      if (delivery?.accountId !== accountId) throw new HttpError(404, 'This account has no such approved delivery.');
      const staged = await runner.execute({ action: 'details', deliveryId }) as { videoPath: string; coverPath: string | null } | null;
      const path = asset === 'cover' ? staged?.coverPath : staged?.videoPath;
      if (!path) throw new HttpError(409, 'Prepare this delivery first, so its approved file is ready.');
      return session.files([path]);
    }
    if (!Array.isArray(events) || events.length > 500) throw new HttpError(400, 'Invalid browser input.');
    for (const event of events) await session.input(event);
  }

  /** Unpacks a backup into a new folder and switches to it. The old data stays in use if anything fails. */
  async function restore(request: IncomingMessage) {
    const id = randomUUID();
    const archive = join(scratch, `${id}.smm-backup`);
    const directory = join(root, `data-${id}`);
    const pointer = join(root, `active-${id}.tmp`);
    let replacement: ReturnType<typeof createStore> | undefined;
    try {
      await writeUpload(request, archive, backupLimit);
      await unpackBackup(archive, directory);
      replacement = createStore(directory);
      for (const workspace of replacement.state().workspaces) {
        const state = replacement.state(workspace.id);
        for (const asset of state.media) {
          if ((await stat(mediaPath(directory, asset.id))).size !== asset.size) throw new Error('The backup has an incomplete media file.');
        }
        // A backup cannot prove a sign-in or an unfinished delivery, so both must be checked again.
        for (const account of state.accounts) replacement.mutate('account.session', { accountId: account.id, sessionStatus: 'unknown' });
        for (const delivery of state.deliveries.filter(item => ['queued', 'running', 'needs_attention'].includes(item.status))) {
          replacement.mutate('delivery.update', { deliveryId: delivery.id, status: 'needs_attention', uncertain: true,
            issue: 'This backup has no confirmation for the delivery. Verify the result in Studio before retrying.' });
        }
      }
      // Write the new folder name to a temporary file and rename it, so active.txt is never half written.
      const handle = await open(pointer, 'wx');
      try { await handle.writeFile(`data-${id}`); await handle.sync(); }
      finally { await handle.close(); }
      await rename(pointer, join(root, 'active.txt'));
      const previous = store;
      store = replacement;
      replacement = undefined;
      previous.close();
      signIns.checkSoon();
      return { restored: true };
    } catch (error) {
      replacement?.close();
      if (store.directory !== directory) await discardRestore(root, directory).catch(() => {});
      throw new HttpError(400, error instanceof Error ? error.message : 'Restore failed.');
    } finally {
      await Promise.all([unlink(archive).catch(() => {}), unlink(pointer).catch(() => {})]);
    }
  }

  const server = createServer(async (request, response) => {
    const address = server.address();
    const host = `127.0.0.1:${typeof address === 'object' && address ? address.port : port}`;
    const origin = `http://${host}`;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      // Refuse requests that come from other websites.
      if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== origin) ||
          request.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'SMM accepts requests from its local window.');
      const url = new URL(request.url ?? '/', origin);
      if (url.origin !== origin) throw new HttpError(403, 'Invalid local request.');
      const { pathname } = url;
      if (request.method === 'GET' || request.method === 'HEAD') {
        if (pathname === '/api/health') return json(response, 200, { name: 'SMM', ready: true });
        if (pathname === '/api/state') {
          const state = store.state(url.searchParams.get('workspace') ?? undefined);
          return json(response, 200, { ...state, signIns: signIns.notes(), logins: signIns.logins(state.accounts) });
        }
        if (pathname === '/api/live') return streamLive(response, url.searchParams.get('account'));
        const match = /^\/(media|thumb)\/([0-9a-f-]+)$/.exec(pathname);
        if (match) {
          const asset = store.getMedia(match[2]);
          if (!asset || (match[1] === 'thumb' && !asset.mime.startsWith('image/'))) throw new HttpError(404, 'Media unavailable.');
          return await streamMedia(request, response, mediaPath(store.directory, asset.id), asset.mime);
        }
        const name = pathname === '/' ? 'index.html' : pathname.slice(1);
        const mime = staticTypes[extname(name)];
        if (!mime || !/^[a-zA-Z0-9_-]+\.(html|js|css|svg|ico)$/.test(name)) throw new HttpError(404, 'Page not found.');
        const contents = await readFile(join(publicDir, name));
        response.writeHead(200, { 'Content-Type': mime, 'Content-Length': contents.length });
        return response.end(request.method === 'HEAD' ? null : contents);
      }
      if (request.method !== 'POST') throw new HttpError(405, 'Method not supported.');
      // Other websites cannot send this header without permission.
      if (request.headers['x-smm'] !== '1') throw new HttpError(403, 'Send this request from the SMM window.');
      if (pathname === '/api/live') {
        await controlLive(await jsonBody(request));
        return json(response, 200, { result: true });
      }
      if (restoring) throw new HttpError(409, 'SMM is restoring a backup. Try again when it finishes.');
      if (pathname === '/api/restore') {
        if (pending || runner.busy()) throw new HttpError(409, 'Wait for the active upload or publishing operation before restoring.');
        restoring = true;
        try { return json(response, 200, { result: await restore(request) }); }
        finally { restoring = false; }
      }
      pending++;
      try {
        if (pathname === '/api/mutate') {
          const { action, payload } = await jsonBody(request);
          if (typeof action !== 'string' || !payload || typeof payload !== 'object' || Array.isArray(payload)) throw new HttpError(400, 'Invalid action.');
          // SMM makes these changes itself, never the page.
          if (['delivery.update', 'media.add', 'account.session'].includes(action)) throw new HttpError(403, 'Use the corresponding SMM action.');
          // Remove the record first, then the files that belonged to it.
          if (action.endsWith('.delete') || action === 'delivery.cancel') {
            if (pending !== 1 || runner.busy()) throw new HttpError(409, 'Wait for the active operation to finish before removing this item.');
            const result = store.mutate(action, payload as Record<string, unknown>) as { removedMedia: string[]; removedDeliveries: string[] };
            const dispatch = resolve(scratch, 'dispatch');
            const cleanup = await Promise.allSettled([
              ...result.removedMedia.map(async id => {
                try { await unlink(mediaPath(store.directory, id)); }
                catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
              }),
              ...result.removedDeliveries.map(async id => {
                const directory = resolve(dispatch, id);
                if (dirname(directory) !== dispatch || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid dispatch directory.');
                await rm(directory, { recursive: true, force: true });
              }),
            ]);
            await signIns.prune();
            return json(response, 200, { result: { cleanupPending: cleanup.some(item => item.status === 'rejected') } });
          }
          const result = store.mutate(action, payload as Record<string, unknown>);
          if (action === 'account.save') signIns.checkSoon(result as Account);
          return json(response, 200, { result });
        }
        if (pathname === '/api/runner') return json(response, 200, { result: await runner.execute(await jsonBody(request)) });
        if (pathname === '/api/media') {
          const workspaceId = url.searchParams.get('workspace') ?? '';
          if (!store.getWorkspace(workspaceId)) throw new HttpError(404, 'Workspace not found.');
          const { name: filename, mime } = filenameFrom(url.searchParams.get('filename'));
          const id = randomUUID();
          const target = mediaPath(store.directory, id);
          try {
            const size = await writeUpload(request, target, mediaLimit);
            return json(response, 201, { result: store.mutate('media.add', { id, workspaceId, filename, mime, size }) });
          } catch (error) {
            await unlink(target).catch(() => {});
            throw error;
          }
        }
        if (pathname === '/api/backup') {
          const archive = exportBackup(store, scratch);
          const first = await archive.next();
          response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="SMM.smm-backup"' });
          if (!first.done) response.write(first.value);
          return await pipeline(Readable.from(archive), response);
        }
        throw new HttpError(404, 'Action not found.');
      } finally {
        pending--;
      }
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) return response.destroy();
      const code = (error as { statusCode?: number; code?: string }).statusCode ?? ((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 500);
      if (code >= 500) console.error(error);
      return json(response, code, { error: code >= 500 ? 'SMM could not finish the operation. See the local log.' : (error as Error).message });
    }
  });
  server.on('close', () => { signIns.close(); runner.close(); store.close(); });
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolveListen(); });
  }).catch(error => { signIns.close(); runner.close(); store.close(); throw error; });
  await signIns.prune();
  signIns.checkSoon();
  return server;
}

if (import.meta.main) {
  const root = process.env.SMM_DATA_DIR ?? join(process.env.LOCALAPPDATA ?? homedir(), 'SMM');
  const port = Number(process.env.SMM_PORT ?? 43961);
  const server = await startServer({ root, port });
  // Close the accounts' browsers with SMM instead of leaving them running unseen.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => {
    server.close(() => setTimeout(() => process.exit(), 800));
    server.closeAllConnections();
    setTimeout(() => process.exit(), 4000).unref();
  });
  console.log(`SMM listening at http://127.0.0.1:${(server.address() as { port: number }).port}`);
}
