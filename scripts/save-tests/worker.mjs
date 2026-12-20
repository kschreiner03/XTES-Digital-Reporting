// One "computer" saving to a shared report (started by stress.mjs). Adds its own entry on each
// save and writes down every save the app code confirmed, so nothing confirmed can go missing.
import fs from 'fs';
import path from 'path';
import * as links from '../../serverLinks.mjs';
import * as versions from '../../versions.mjs';
import * as recovery from '../../recoveryStore.mjs';
import * as lock from '../../fileLock.mjs';
import { isNetworkPath } from '../../safeWrite.mjs';

const [share, appData, id, count, secs] = process.argv.slice(2);
const nap = (ms) => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(appData, { recursive: true });
links.initServerLinks(appData); versions.initVersions(appData); recovery.initRecoveryStore(appData);
lock._setWriteLockTimings({ lease: 2000, heartbeat: 300, wait: 8000 }); // short, so crashes are cleared quickly
const f = path.join(share, 'shared.dfr'), ack = path.join(path.dirname(appData), `ack-${id}.txt`);
if (!(await isNetworkPath(f))) throw new Error(`Not recognised as a server: ${f}`);
console.error = () => {};
const end = Date.now() + secs * 1000;
const st = { id, ok: 0, conflict: 0, other: {} };
const note = (k) => { st.other[k] = (st.other[k] || 0) + 1; };
const open = async () => {
  for (;;) {
    try { const t = await links.readReport(f); await links.noteFile(f, t); return JSON.parse(t.toString()); }
    catch (e) { note(`open:${e.code || e.name}`); if (Date.now() > end) { console.log(JSON.stringify(st)); process.exit(0); } await nap(250); }
  }
};
await links.repairInterrupted();
let doc = await open();
for (let i = 0; i < count && Date.now() < end;) {
  const tag = `${id}-${process.pid}-${i}`;
  const next = { ...doc, entries: [...doc.entries, tag] };
  const r = await links.checkedWrite(f, JSON.stringify(next));
  if (r.success) { fs.appendFileSync(ack, tag + '\n'); doc = next; st.ok++; i++; await nap(Math.random() * 30); }
  else if (r.code === 'ECONFLICT') { st.conflict++; doc = await open(); }
  else { note(r.code || r.error); await nap(100); doc = await open(); }
}
console.log(JSON.stringify(st));
process.exit(0);
