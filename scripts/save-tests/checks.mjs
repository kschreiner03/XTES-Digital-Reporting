// On a real share: is a colleague's very recent save noticed, and does a large report survive
// the server going away mid-save?  SHARE_A, SHARE_B, SERVER_DIR as in stress.mjs.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import * as links from '../../serverLinks.mjs';
import * as versions from '../../versions.mjs';
import * as recovery from '../../recoveryStore.mjs';
import { catchUpNow } from '../../catchUp.mjs';

const { SHARE_A, SHARE_B, SERVER_DIR } = process.env;
const nap = (ms) => new Promise(r => setTimeout(r, ms));
const d = fs.mkdtempSync(path.join(os.tmpdir(), 'xtes-checks-')), sub = `checks-${Date.now()}`;
links.initServerLinks(d); versions.initVersions(d); recovery.initRecoveryStore(d);
fs.mkdirSync(path.join(SERVER_DIR, sub));
let failed = false;
const ok = (name, good, extra = '') => { if (!good) failed = true; console.log(`${good ? 'PASS' : 'FAIL'}  ${name} ${extra}`); };

let missed = 0;
for (let i = 0; i < 25; i++) {
  const n = path.join(sub, `c${i}.dfr`), mine = path.join(SHARE_A, n);
  await links.checkedWrite(mine, `{"v":"mine-${i}"}`);
  await nap(i * 40);
  fs.writeFileSync(path.join(SHARE_B, n), `{"v":"thrs-${i}"}`); // same size, from the other computer
  if ((await links.checkedWrite(mine, `{"v":"next-${i}"}`)).code !== 'ECONFLICT') missed++;
}
ok('a colleague’s save just before mine is noticed', missed === 0, `(${missed} of 25 missed)`);

const big = path.join(SHARE_A, sub, 'big.dfr'), doc = (t) => JSON.stringify({ t, p: 'y'.repeat(60e6) });
const onServer = () => { try { return JSON.parse(fs.readFileSync(path.join(SERVER_DIR, sub, 'big.dfr'), 'utf8')).t; } catch (e) { return e.code || 'DAMAGED'; } };
let t = Date.now(), r = await links.checkedWrite(big, doc('one'));
ok('60 MB report saved', r.success && onServer() === 'one', `(${Date.now() - t} ms) ${r.error || ''}`);
if (process.platform === 'win32') {
  // Stop file sharing while a 200 MB report is being written. PowerShell is started beforehand.
  const go = path.join(d, 'go'), stopped = path.join(d, 'stopped');
  const huge = (t) => JSON.stringify({ t, p: 'y'.repeat(200e6) }), two = huge('two');
  spawn('powershell', ['-NoProfile', '-Command', `Set-Content '${d}\\ready' 1; while (!(Test-Path '${go}')) { Start-Sleep -Milliseconds 20 }; Stop-Service LanmanServer -Force; Set-Content '${stopped}' 1; Start-Sleep 30; Start-Service LanmanServer`], { stdio: 'ignore' });
  while (!fs.existsSync(path.join(d, 'ready'))) await nap(50);
  t = Date.now();
  const saving = links.checkedWrite(big, two, { onProgress: ({ pct }) => { if (pct > 10 && !fs.existsSync(go)) fs.writeFileSync(go, '1'); } });
  let during = false;
  const watch = setInterval(() => { if (fs.existsSync(stopped)) during = true; }, 50);
  r = await saving; clearInterval(watch);
  console.log(`      server went away during the save: ${during ? 'yes' : 'no'}`);
  console.log(`      server stopped for 30 s: save ${r.success ? 'completed' : `stopped with ${r.code}`} after ${Date.now() - t} ms`);
  if (r.success) ok('a confirmed save really is on the server', onServer() === 'two', onServer());
  else await recovery.savePending(big, { title: 'big', filePath: big, baseSha: links.baseVersionOf(big) }, two);
  for (let i = 0; i < 60 && onServer() !== 'two'; i++) { await catchUpNow(() => {}, { force: true }); await nap(2000); }
  ok('the report arrives once the server is back', onServer() === 'two', onServer());
}
process.exit(failed ? 1 : 0);
