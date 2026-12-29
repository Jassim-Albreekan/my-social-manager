// SMM with a stand-in for the social platforms, for browser QA.
// The browser inside SMM is a real hidden Edge on a local page. What that page received is at /said, one port above SMM.
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import type { Account } from '../src/contracts.ts';
import { createEdge } from '../src/edge.ts';
import { startServer } from '../src/server.ts';

// The browser scripts expect Riyadh time on every PC.
process.env.TZ = 'Asia/Riyadh';
const root = process.env.SMM_DATA_DIR;
if (!root) throw new Error('Set SMM_DATA_DIR to a disposable folder.');
const port = Number(process.env.SMM_PORT ?? 43970);
const said: string[] = [];
const platform = createServer(async (request, response) => {
  if (request.url === '/said') {
    if (request.method === 'GET') return response.end(JSON.stringify(said));
    let text = '';
    for await (const chunk of request.setEncoding('utf8')) text += chunk;
    said.push(text);
    return response.end();
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><title>Fixture</title><style>body{margin:0;font:24px system-ui}input,button{position:absolute;left:40px;width:700px;height:60px;font:inherit}</style>
    <input id="name" style="top:40px" placeholder="Write here"><button style="top:140px" onclick="out.textContent=confirm('Publish this?')?'Published '+document.getElementById('name').value:'Kept'">Publish</button>
    <input type="file" style="top:240px" onchange="out.textContent='Got '+this.files[0].name"><p id="out" style="position:absolute;top:340px;left:40px"></p>
    <script>new MutationObserver(()=>fetch('/said',{method:'POST',body:out.textContent})).observe(out,{childList:true})</script>`);
}).listen(port + 1, '127.0.0.1');
await new Promise(resolve => platform.once('listening', resolve));
const local = `http://127.0.0.1:${port + 1}/`;
const edge = createEdge();
const google = new Set<string>();
const answer = (profile: string, account: Account) => ({ signedIn: true, identity: account.identity, logins: google.has(profile) ? ['Google'] : [] });
await startServer({ root, port, browser: {
  async open(profile, url) {
    await mkdir(profile, { recursive: true });
    if (url.includes('accounts.google.com')) google.add(profile);
    return { closed: wait(600) };
  },
  live: (profile, url) => edge.live(profile, url.includes('tiktok') || url.includes('youtube') ? local : url),
  async read(profile, account) { await wait(200); return answer(profile, account); },
} });
