// Starts SMM. It runs the server if needed, then opens SMM in an Edge window or in the default browser.
import { spawn } from 'node:child_process';
import { existsSync, closeSync, openSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(process.env.SMM_DATA_DIR ?? join(process.env.LOCALAPPDATA ?? homedir(), 'SMM'));
const port = Number(process.env.SMM_PORT ?? 43961);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SMM port.');
const url = `http://127.0.0.1:${port}`;

/** Whether SMM already answers on its port. */
async function ready() {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) });
    const status = await response.json();
    return response.ok && status.name === 'SMM' && status.ready === true;
  } catch { return false; }
}

/** Starts a program that keeps running after this one ends. */
async function spawnDetached(executable: string, args: string[], output: number | 'ignore', hideWindow: boolean) {
  const child = spawn(executable, args, { detached: true, stdio: ['ignore', output, output], windowsHide: hideWindow });
  await new Promise<void>((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
  child.unref();
}

if (!(await ready())) {
  await mkdir(root, { recursive: true });
  const logfile = openSync(join(root, 'smm.log'), 'a');
  try {
    await spawnDetached(process.execPath, [fileURLToPath(new URL('./server.ts', import.meta.url))], logfile, true);
  } finally { closeSync(logfile); }
  // Give the server about 11 seconds to start.
  for (let attempt = 0; attempt < 45; attempt++) {
    await setTimeout(250);
    if (await ready()) break;
  }
  if (!(await ready())) throw new Error(`SMM could not start. See ${join(root, 'smm.log')}.`);
}

const edge = ['ProgramFiles(x86)', 'ProgramFiles', 'LOCALAPPDATA'].map(key => process.env[key]).filter(Boolean)
  .map(base => join(base!, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(existsSync);
if (process.env.SMM_NO_WINDOW === '1') {
  console.log(url);
} else if (edge) {
  await spawnDetached(edge, [`--app=${url}`, '--new-window'], 'ignore', false);
} else {
  await spawnDetached('rundll32.exe', ['url.dll,FileProtocolHandler', url], 'ignore', false);
}
