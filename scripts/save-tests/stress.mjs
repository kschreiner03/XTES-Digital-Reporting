// Four processes on two connections save to one report on a real share.
//   node scripts/save-tests/stress.mjs normal|kill|outage
// SHARE_A, SHARE_B: the share as seen by two "computers". SERVER_DIR: the same folder on the server.
// outage stops and starts the Windows file-sharing service (needs administrator; test machines only).
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const mode = process.argv[2] || 'normal';
const { SHARE_A, SHARE_B, SERVER_DIR } = process.env;
const nap = (ms) => new Promise(r => setTimeout(r, ms));
const root = fs.mkdtempSync(path.join(os.tmpdir(), `xtes-${mode}-`)), sub = `${mode}-${Date.now()}`;
const real = path.join(SERVER_DIR, sub, 'shared.dfr');
fs.mkdirSync(path.dirname(real));
fs.writeFileSync(real, JSON.stringify({ pad: 'x'.repeat(200000), entries: [] }));
let broken = 0, reads = 0, running = true, kills = 0, outages = 0;
const until = Date.now() + 30_000;
const reader = (async () => {
  while (running) {
    try { JSON.parse(await fs.promises.readFile(real, 'utf8')); reads++; } catch (e) { if (e instanceof SyntaxError) broken++; }
    await nap(40);
  }
})();
const outageLoop = (async () => {
  while (mode === 'outage' && Date.now() < until) {
    await nap(3000);
    const ps = (c) => execFileSync('powershell', ['-NoProfile', '-Command', c], { stdio: 'ignore' });
    ps('Stop-Service LanmanServer -Force; Start-Sleep 4; Start-Service LanmanServer'); outages++;
  }
})();
const start = (id, i) => new Promise((done) => {
  let failures = 0;
  const go = () => {
    const p = spawn(process.execPath, [fileURLToPath(new URL('./worker.mjs', import.meta.url)), path.join(i % 2 ? SHARE_B : SHARE_A, sub), path.join(root, `app-${id}`), id, '15', '120'], { stdio: ['ignore', 'inherit', 'pipe'] });
    let err = '', killed = false;
    p.stderr.on('data', d => { err += d; });
    const t = mode === 'kill' && Date.now() < until ? setTimeout(() => { killed = true; kills++; p.kill('SIGKILL'); }, 1200 + Math.random() * 3500) : null;
    p.on('exit', (code) => {
      clearTimeout(t);
      if (killed) return go();
      if (code && failures++ < 5) { console.log(id, 'stopped:', err.slice(0, 400)); return setTimeout(go, 500); }
      done(code);
    });
  };
  go();
});
const codes = await Promise.all(['A', 'B', 'C', 'D'].map(start));
running = false; await reader; await outageLoop;
const final = new Set(JSON.parse(fs.readFileSync(real, 'utf8')).entries);
const confirmed = fs.readdirSync(root).filter(n => n.startsWith('ack-')).flatMap(n => fs.readFileSync(path.join(root, n), 'utf8').trim().split('\n'));
const lost = confirmed.filter(t => !final.has(t));
const good = !lost.length && !broken && confirmed.length >= 60 && codes.every(c => c === 0);
console.log(JSON.stringify({ mode, result: good ? 'PASS' : 'FAIL', confirmed: confirmed.length, lost: lost.length, kills, outages, reads, broken, codes, left: fs.readdirSync(path.dirname(real)) }));
process.exit(good ? 0 : 1);
