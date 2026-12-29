// Backup and restore. A backup is one file: "SMM1", the length of the file list, the list, the database, then the media.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rm, stat, unlink } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import type { createStore } from './store.ts';

type Store = ReturnType<typeof createStore>;
type Entry = { name: string; size: number; sha256: string };
const magic = Buffer.from('SMM1');
/** Only these names are allowed inside a backup, so it cannot write anywhere else. */
const mediaName = /^media\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const sqliteName = 'smm.sqlite';
const maxManifest = 8 * 1024 * 1024;

/** SHA-256 of a file. */
async function fingerprint(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** Where a media file is stored. */
export function mediaPath(directory: string, id: string) {
  const name = `media/${id}`;
  if (!mediaName.test(name)) throw new Error('Invalid media identifier.');
  return join(directory, name);
}

/** Produces the backup piece by piece, so large videos never fill the memory. */
export async function* exportBackup(store: Store, scratch: string) {
  const snapshot = join(scratch, `${randomUUID()}.sqlite`);
  const sources = new Map([[sqliteName, snapshot]]);
  // Uploads are registered synchronously after the file is complete and are immutable.
  const all = store.state();
  for (const workspace of all.workspaces) {
    for (const asset of store.state(workspace.id).media) {
      sources.set(`media/${asset.id}`, mediaPath(store.directory, asset.id));
    }
  }
  try {
    // Take the database snapshot before yielding to other requests.
    store.db.exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`);
    const entries: Entry[] = [];
    for (const [name, source] of sources) {
      entries.push({ name, size: (await stat(source)).size, sha256: await fingerprint(source) });
    }
    const manifest = Buffer.from(JSON.stringify(entries));
    if (manifest.length > maxManifest) throw new Error('This backup has too many entries.');
    const prefix = Buffer.alloc(8);
    magic.copy(prefix);
    prefix.writeUInt32BE(manifest.length, 4);
    yield prefix;
    yield manifest;
    for (const source of sources.values()) yield* createReadStream(source);
  } finally {
    await unlink(snapshot).catch(() => {});
  }
}

/** Checks the file list before anything is unpacked. */
function parseManifest(value: unknown): Entry[] {
  if (!Array.isArray(value) || !value.length) throw new Error('The backup contains no files.');
  const names = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry.name !== 'string' ||
        (entry.name !== sqliteName && !mediaName.test(entry.name)) || names.has(entry.name) ||
        !Number.isSafeInteger(entry.size) || entry.size < 1 || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      throw new Error('The backup manifest contains an invalid file.');
    }
    names.add(entry.name);
  }
  if (!names.has(sqliteName)) throw new Error('The backup is missing its database.');
  return value as Entry[];
}

/** Checks that the database opens and belongs to SMM. */
function validateDatabase(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
        !db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='workspaces'").get()) {
      throw new Error('The backup does not contain a valid SMM database.');
    }
  } finally {
    db.close();
  }
}

/** Unpacks into a new folder and compares every file with its fingerprint. */
export async function unpackBackup(source: string, directory: string) {
  const file = await open(source, 'r');
  let position = 0;
  let entries: Entry[];
  try {
    const prefix = Buffer.alloc(8);
    if ((await file.read(prefix, 0, 8, 0)).bytesRead !== 8 || !prefix.subarray(0, 4).equals(magic)) {
      throw new Error('Select an SMM backup file.');
    }
    const length = prefix.readUInt32BE(4);
    if (!length || length > maxManifest) throw new Error('The backup manifest is invalid.');
    const manifest = Buffer.alloc(length);
    if ((await file.read(manifest, 0, length, 8)).bytesRead !== length) throw new Error('The backup is incomplete.');
    entries = parseManifest(JSON.parse(manifest.toString('utf8')));
    position = 8 + length;
    const fileSize = (await file.stat()).size;
    if (entries.reduce((total, entry) => total + entry.size, position) !== fileSize) {
      throw new Error('The backup size does not match its manifest.');
    }
  } finally {
    await file.close();
  }

  await mkdir(join(directory, 'media'), { recursive: true });
  for (const entry of entries) {
    const target = join(directory, entry.name);
    const end = position + entry.size - 1;
    await pipeline(createReadStream(source, { start: position, end }), createWriteStream(target, { flags: 'wx' }));
    if (await fingerprint(target) !== entry.sha256) throw new Error(`The backup file ${entry.name} failed its integrity check.`);
    position = end + 1;
  }
  validateDatabase(join(directory, sqliteName));
}

/** Deletes the folder of a failed restore, and refuses any other folder. */
export async function discardRestore(root: string, directory: string) {
  const target = resolve(directory);
  if (target !== resolve(root) + sep + basename(target) || !/^data-[0-9a-f-]{36}$/.test(basename(target))) {
    throw new Error('Unexpected restore directory.');
  }
  await rm(target, { recursive: true, force: true });
}
