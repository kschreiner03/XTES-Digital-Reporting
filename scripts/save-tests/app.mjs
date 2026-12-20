// Drives the real app (development build) through saving to a shared folder, like a user would.
//   node scripts/save-tests/app.mjs <folder for screenshots>
// SHARE_A: the share. SERVER_DIR: the same folder on the server. On a Mac, FAKE_MOUNT=1 makes an
// ordinary folder (SHARE_A = SERVER_DIR) pass for a share. Uses its own temporary app profile.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const D = path.resolve(process.argv[2] || 'save-test-screens'); fs.mkdirSync(D, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xtes-app-')), profile = path.join(tmp, 'profile'), pc = path.join(tmp, 'pc');
fs.mkdirSync(profile); fs.mkdirSync(pc);
const sub = `app-${Date.now()}`, share = path.join(process.env.SHARE_A, sub), srv = path.join(process.env.SERVER_DIR, sub);
fs.mkdirSync(srv);
setTimeout(() => { console.log('FAIL  took longer than 8 minutes'); process.exit(1); }, 8 * 60_000).unref();
/** Rename on the server (Windows may hold a file open for a moment). */
const move = async (a, b) => { for (let i = 0; ; i++) { try { return fs.renameSync(a, b); } catch (e) { if (i > 60) throw e; await sleep(250); } } };

async function connect(url) {
  const ws = new WebSocket(url); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const w = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && w.has(m.id)) { w.get(m.id)(m); w.delete(m.id); } };
  ws.onclose = () => { for (const r of w.values()) r({ result: { exceptionDetails: 'page closed' } }); w.clear(); };
  const send = (method, params = {}) => new Promise(r => { w.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (expression) => { const m = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true, userGesture: true }); if (m.result?.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails).slice(0, 600)); return m.result?.result?.value; };
  return { send, ev, close: () => ws.close() };
}
async function app() {
  let page, main;
  for (let i = 0; i < 60 && !(page && main); i++) { try { page = (await (await fetch('http://localhost:9333/json/list')).json()).find(t => t.type === 'page' && t.url.includes('5173')); main = (await (await fetch('http://localhost:9444/json/list')).json())[0]; } catch {} if (!(page && main)) await sleep(1000); }
  const P = await connect(page.webSocketDebuggerUrl), M = await connect(main.webSocketDebuggerUrl);
  P.shot = async f => { const r = await P.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(f, Buffer.from(r.result.data, 'base64')); };
  P.text = () => P.ev('document.body.innerText');
  P.click = t => P.ev(`(()=>{const e=[...document.querySelectorAll('button,[role=button],a')].filter(x=>x.offsetParent!==null||getComputedStyle(x).position==='fixed').find(x=>x.innerText.trim().startsWith(${JSON.stringify(t)}));if(!e)return false;e.click();return true})()`);
  return { P, M };
}

let child;
const log = fs.createWriteStream(path.join(D, 'app.log'), { flags: 'a' });
/** Start the app and connect to its window and main process, once the start page has settled. */
async function launch() {
  child = spawn(process.execPath, ['node_modules/@electron-forge/cli/dist/electron-forge.js', 'start', '--', `--user-data-dir=${profile}`, '--remote-debugging-port=9333', '--inspect=9444'], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
  child.gone = new Promise(r => child.on('exit', r));
  let P, M;
  for (let quiet = 0; quiet < 8;) {
    if (!P) { quiet = 0; ({ P, M } = await app()); }
    try { if (await P.ev('window.__mark===1&&document.body.innerText.includes("Daily Field Report")')) quiet++; else { quiet = 0; await P.ev('window.__mark=1'); } } catch { P = null; }
    await sleep(500);
  }
  const used = await M.ev("require('electron').app.getPath('userData')");
  if (fs.realpathSync(used) !== fs.realpathSync(profile)) throw new Error('Not using the temporary profile: ' + used);
  if (process.env.FAKE_MOUNT) await M.ev(`(()=>{const c=require('child_process'),real=c.execFile;c.execFile=function(cmd,a,o,cb){if(cmd==='/sbin/mount'){const k=typeof o==='function'?o:cb;setImmediate(()=>k(null,'//me@fs01/Projects on ${process.env.SHARE_A} (smbfs, nodev)\\n',''));return}return real.apply(this,arguments)};return 1})()`);
  return { P, M };
}
const crash = async () => { const pid = await M.ev('process.pid'); try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } await child.gone; };

const f = path.join(share, 'day1.dfr'); const J = p => JSON.parse(fs.readFileSync(p, 'utf8')); const loc = p => { try { return J(p).headerData.location; } catch (e) { return 'ERR ' + e.code; } };
let { P, M } = await launch();
await P.ev(`window.__net=()=>window.electronAPI.isNetworkPath(${JSON.stringify(f)})`);
let failed = 0; const ok = (name, c, extra = '') => { if (!c) failed++; console.log(`${c ? 'PASS' : 'FAIL'}  ${name} ${c ? '' : extra}`); };
const until = async (fn, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(150); } return false; };
const has = t => P.ev(`document.body.innerText.includes(${JSON.stringify(t)})`); const shot = x => P.shot(path.join(D, `${x}.png`));
const set = (from, to) => P.ev(`(()=>{const e=[...document.querySelectorAll('input,textarea')].find(x=>x.value===${JSON.stringify(from)});if(!e)return false;const s=Object.getOwnPropertyDescriptor(e.tagName==='INPUT'?HTMLInputElement.prototype:HTMLTextAreaElement.prototype,'value').set;e.focus();s.call(e,${JSON.stringify(to)});e.dispatchEvent(new Event('input',{bubbles:true}));e.blur();return true})()`);
const byLabel = (l, v) => P.ev(`(()=>{const L=[...document.querySelectorAll('label')].filter(x=>x.innerText.trim()===${JSON.stringify(l)}).pop();const e=L&&L.parentElement.querySelector('input');if(!e)return false;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(v)});e.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
const exact = t => P.ev(`(()=>{const e=[...document.querySelectorAll('button')].filter(x=>x.innerText.trim()===${JSON.stringify(t)}).pop();if(!e)return false;e.click();return true})()`);
const save = () => M.ev(`require('electron').BrowserWindow.getAllWindows()[0].webContents.send('quick-save-shortcut')`);
const saveTo = p => M.ev(`require('electron').dialog.showSaveDialog=async()=>({canceled:false,filePath:${JSON.stringify(p)}});1`);
ok('test folder is treated as the server', await until(() => P.ev('window.__net()'), 65000));
await P.ev(`(()=>{const e=[...document.querySelectorAll('*')].filter(x=>x.innerText&&x.innerText.trim().startsWith('Daily Field Report')).pop();e.click();return 1})()`);
await until(async () => (await P.ev(`document.querySelectorAll('input,textarea').length`)) > 4); await sleep(1500); await shot('10-editor');
await saveTo(f); await save(); ok('first save asks for project details', await until(() => has('Project Name')) && await byLabel('Project Name', 'PROJ-ALPHA')); await byLabel('Location', 'LOC-1'); await byLabel('Date', 'December 19, 2026'); await byLabel('Project #', '99001'); await sleep(300); await shot('11-first'); await exact('Save');
ok('first save writes the file', await until(() => loc(f) === 'LOC-1'), loc(f)); await sleep(800); await shot('12-saved');
ok('share stamped with protocol file', fs.existsSync(path.join(share, '..', '.xtes-save-protocol.json')));
ok('edit', await set('LOC-1', 'LOC-2')); await save(); ok('second save updates the file, no question asked', await until(() => loc(f) === 'LOC-2'), loc(f)); await sleep(700);
const colleague = v => { const d = J(f); d.headerData.location = v; fs.writeFileSync(path.join(srv, path.basename(f)), JSON.stringify(d)); };
colleague('COLLEAGUE-1'); await set('LOC-2', 'LOC-3'); await save();
ok('warns that someone else changed it', await until(() => has('Someone else changed'))); await shot('13-conflict'); ok('their file not touched while asking', loc(f) === 'COLLEAGUE-1', loc(f));
await exact('Keep mine'); ok('Keep mine: mine saved', await until(() => loc(f) === 'LOC-3'), loc(f)); ok('Keep mine: theirs kept beside it', fs.readdirSync(share).some(x => /copy/.test(x) && loc(path.join(share, x)) === 'COLLEAGUE-1'), fs.readdirSync(share).join()); await sleep(1000);
colleague('COLLEAGUE-2'); await set('LOC-3', 'LOC-4'); await save(); await until(() => has('Someone else changed')); await exact('Use theirs'); await sleep(2500); await shot('14-theirs');
ok('Use theirs: editor shows theirs', await P.ev(`[...document.querySelectorAll('input,textarea')].some(x=>x.value==='COLLEAGUE-2')`)); ok('Use theirs: mine kept as a copy', fs.readdirSync(share).some(x => /my copy/.test(x) && loc(path.join(share, x)) === 'LOC-4'), fs.readdirSync(share).join());
ok('Use theirs: no leftover "newer copy" box', !(await has('newer copy is waiting')));
await P.ev('window.electronAPI.catchUpNow()'); await sleep(500); ok('Use theirs: background upload leaves theirs alone', loc(f) === 'COLLEAGUE-2', loc(f));
await move(srv, srv + '-off'); await set('COLLEAGUE-2', 'LOC-5'); await save(); await sleep(6000); await shot('15-offline'); ok('offline: nothing lost, marked as kept on this computer', fs.readdirSync(path.join(profile, 'PendingSaves')).length > 0); console.log('  status text:', (await P.text()).split('\n').filter(x => /wait|server|offline|kept|saved/i.test(x)).slice(0, 4).join(' | '));
await move(srv + '-off', srv); ok('back online: save finishes by itself', await until(() => loc(f) === 'LOC-5', 100000), loc(f)); await sleep(1000); await shot('16-online');
await move(path.join(srv, 'day1.dfr'), path.join(srv, 'renamed.dfr')); await set('LOC-5', 'LOC-6'); await save(); ok('missing file: asks instead of recreating', await until(() => has('isn’t there any more')) && !fs.existsSync(f)); await shot('17-missing');
const f2 = path.join(share, 'day1-new.dfr'); await saveTo(f2); await P.click('Choose new server location'); ok('new location: saved there', await until(() => loc(f2) === 'LOC-6'), loc(f2)); await sleep(1000); await shot('18-relocated');
const l = path.join(pc, 'local.dfr'); await saveTo(l); await M.ev(`require('electron').BrowserWindow.getAllWindows()[0].webContents.send('save-project-shortcut')`); ok('Save As to this computer', await until(() => loc(l) === 'LOC-6'), loc(l)); await sleep(1000);
const moved = path.join(share, 'moved.dfr'); await saveTo(moved); await exact('File'); await sleep(400); ok('Move to server: menu item', await P.click('Move to server')); ok('Move to server: on the server', await until(() => loc(moved) === 'LOC-6'), loc(moved)); await sleep(1500); await shot('20-moved');
await set('LOC-6', 'LOC-7'); await save(); ok('moved report: save updates both copies', await until(() => loc(moved) === 'LOC-7' && loc(l) === 'LOC-7'), loc(moved) + '/' + loc(l)); await sleep(800);
await saveTo(path.join(share, 'Site: 4.dfr')); await M.ev(`require('electron').BrowserWindow.getAllWindows()[0].webContents.send('save-project-shortcut')`); ok('bad Windows name refused', await until(() => has('characters Windows')) && !fs.existsSync(path.join(share, 'Site: 4.dfr'))); await shot('19-badname');
await exact('Close'); await exact('OK'); await exact('Dismiss');
await P.ev(`(()=>{const l=[...document.querySelectorAll('*')].filter(x=>x.children.length<4&&x.innerText&&x.innerText.trim()==='Autosave').pop();const b=(l.parentElement.querySelector('[role=switch],button,input[type=checkbox]'));window.__auto=b?b.outerHTML.slice(0,200):'none';window.__autob=b;return 1})()`);
const on = await P.ev(`window.__autob&&(window.__autob.getAttribute('aria-checked')==='true'||window.__autob.checked===true||/bg-\\[#007D8C\\]/.test(window.__autob.className))`); if (on) await P.ev('window.__autob.click()'); await sleep(500);
await set('LOC-7', 'LOC-UNSAVED'); const ar = path.join(profile, 'AutoRecover'); const t0 = Date.now();
const snap = await until(() => fs.existsSync(ar) && fs.readdirSync(ar).some(x => { try { return fs.readFileSync(path.join(ar, x), 'utf8').includes('LOC-UNSAVED'); } catch { return false; } }), 70000);
ok('AutoRecover snapshot of unsaved typing', snap, 'on disk: ' + loc(l)); console.log('  after', Math.round((Date.now() - t0) / 1000), 's; file itself still', loc(l)); await shot('21-unsaved');

// Crash, start again, and get the unsaved typing back.
await crash();
({ P, M } = await launch());
ok('after a crash: offers to recover', await until(() => has('Recover unsaved changes'), 30000)); await shot('22-after-crash');
await exact('Recover');
ok('unsaved typing is back', await until(() => P.ev("[...document.querySelectorAll('input,textarea')].some(x=>x.value==='LOC-UNSAVED')"), 15000)); await shot('23-recovered');
await crash();
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
