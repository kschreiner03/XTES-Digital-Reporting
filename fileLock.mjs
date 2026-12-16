// "Open on another laptop" lock for shared reports (IOGC audits), like Word's ~$ owner file.
//
// While a report is open for editing, a small hidden file "~$<name>.lock" sits next to it:
//   { user, machine, since, session }
// Someone else opening it is told who has it open and can open read-only or edit anyway.
// The owning session renews the marker (its modified time) every minute. Only a marker
// that stopped being renewed counts as ended — age alone, or the same laptop name, proves
// nothing (a session can run for days). Only the owning session removes its marker: when
// the report closes and when the app quits. If the marker can't be written (offline,
// permissions), editing still works — every server write still goes through the write
// lock and version check (serverLinks.mjs); "Edit anyway" never skips those.
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';

let MARKER_STALE_MS = 3 * 60 * 1000;   // not renewed for this long → session ended
const MARKER_RENEW_MS = 60 * 1000;
/** Tests only. */
export function _setMarkerStale(ms) { MARKER_STALE_MS = ms; }
const session = crypto.randomBytes(8).toString('hex');
const held = new Set(); // lock file paths this app instance created
const me = () => ({ user: os.userInfo().username, machine: os.hostname() });

export const lockPathFor = (filePath) => path.join(path.dirname(filePath), `~$${path.basename(filePath)}.lock`);

const readLock = async (lp) => {
  try {
    const [txt, st] = await Promise.all([fs.promises.readFile(lp, 'utf8'), fs.promises.stat(lp)]);
    return { ...JSON.parse(txt), renewedAt: st.mtimeMs };
  } catch { return null; }
};
// Renew our markers while their reports are open.
let renewTimer = null;
const renewAll = () => {
  for (const lp of held) {
    readLock(lp).then(l => { if (l && l.session === session) { const t = new Date(); return fs.promises.utimes(lp, t, t); } held.delete(lp); }).catch(() => {});
  }
};

/**
 * Try to lock `filePath`. Returns
 *  { acquired:true, replacedStale?: {user, machine, since} }
 *  { acquired:false, heldBy: {user, machine, since} }      — someone else has it open
 *  { acquired:false, offline:true } / { acquired:false, error } — couldn't lock; editing still allowed
 * `force` takes the lock even if someone else holds it ("Edit anyway").
 */
export async function acquireLock(filePath, force = false) {
  const lp = lockPathFor(filePath);
  try { await fs.promises.stat(path.dirname(filePath)); } catch { return { acquired: false, offline: true }; }
  const existing = await readLock(lp);
  const self = me();
  let replacedStale = null;
  if (existing && existing.session !== session) {
    const ended = Date.now() - existing.renewedAt > MARKER_STALE_MS;
    if (!ended && !force) return { acquired: false, heldBy: { user: existing.user, machine: existing.machine, since: existing.since } };
    if (ended) replacedStale = { user: existing.user, machine: existing.machine, since: existing.since };
  }
  try {
    // Windows won't overwrite a hidden file, so remove an old lock first.
    if (existing) await fs.promises.unlink(lp).catch(() => {});
    await fs.promises.writeFile(lp, JSON.stringify({ ...self, since: Date.now(), session }), { flag: 'wx' });
    held.add(lp);
    if (!renewTimer) { renewTimer = setInterval(renewAll, MARKER_RENEW_MS); renewTimer.unref?.(); }
    if (process.platform === 'win32') execFile('attrib', ['+h', lp], { windowsHide: true }, () => {});
    return { acquired: true, replacedStale };
  } catch (err) {
    return { acquired: false, error: err.code === 'EACCES' || err.code === 'EPERM' ? 'No permission to create a lock in that folder.' : err.message };
  }
}

/** Remove our lock on `filePath` (never someone else's). */
export async function releaseLock(filePath) {
  const lp = lockPathFor(filePath);
  const existing = await readLock(lp);
  if (existing && existing.session === session) await fs.promises.unlink(lp).catch(() => {});
  held.delete(lp);
}

/** On quit: remove every lock this app instance holds (synchronous, so it finishes before exit). */
export function releaseAllLocks() {
  for (const lp of held) {
    try {
      const existing = JSON.parse(fs.readFileSync(lp, 'utf8'));
      if (existing.session === session) fs.unlinkSync(lp);
    } catch { /* already gone */ }
  }
  held.clear();
}

// ─── Server write lock (every server write, all report types) ────────────────
// Separate from the IOGC "open on another laptop" notice above. Held only while one
// write runs: from reading the server version, through any backup, the replacement and
// the read-back check, to recording the result. Created with exclusive-create on the
// share itself, so two computers can't hold it at once (an in-process queue can't
// coordinate two laptops). The holder renews it every few seconds; a lock not renewed
// for WRITE_LEASE_MS is abandoned (crashed or disconnected writer) and may be taken over.
// Before publishing, the writer checks it still owns the lock (fencing).
// Cooperative: other apps, Explorer and sync tools don't take part.
let WRITE_LEASE_MS = 60_000;
let HEARTBEAT_MS = 10_000;
let ACQUIRE_WAIT_MS = 20_000;
/** Tests only. */
export function _setWriteLockTimings(t) { ({ lease: WRITE_LEASE_MS = WRITE_LEASE_MS, heartbeat: HEARTBEAT_MS = HEARTBEAT_MS, wait: ACQUIRE_WAIT_MS = ACQUIRE_WAIT_MS } = t); }

export const writeLockPathFor = (filePath) => path.join(path.dirname(filePath), `~$${path.basename(filePath)}.writing`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Run fn(fence) holding the server write lock for `filePath`.
 * fence() throws { code: 'ELOCKLOST' } if another writer took the lock over.
 * fn may return { ...result, holdUntil: Promise } to keep the lock (renewed) until a
 * write whose outcome is still unknown has ended.
 * Returns { busy: true, holder } if someone else is writing, { offline: true } if the folder
 * can't be reached, or { unavailable: true, error } if a lock can't be created there.
 */
export async function withServerWriteLock(filePath, fn) {
  const lp = writeLockPathFor(filePath);
  const token = crypto.randomBytes(12).toString('hex');
  const deadline = Date.now() + ACQUIRE_WAIT_MS;
  for (;;) {
    try {
      await fs.promises.writeFile(lp, JSON.stringify({ token, session, ...me(), at: Date.now() }), { flag: 'wx' });
      break;
    } catch (err) {
      if (['ENOENT', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET', 'EIO'].includes(err.code)) return { offline: true };
      if (err.code !== 'EEXIST') return { unavailable: true, error: err.code === 'EACCES' || err.code === 'EPERM' ? 'No permission to create files in that server folder.' : (err.message || 'Could not lock the server file.') };
      let st = null, holder = null;
      try { st = await fs.promises.stat(lp); holder = JSON.parse(await fs.promises.readFile(lp, 'utf8')); } catch { /* released meanwhile */ }
      if (st && Date.now() - st.mtimeMs > WRITE_LEASE_MS) {
        // Abandoned: remove it only if it's still the same abandoned lock.
        try { const again = JSON.parse(await fs.promises.readFile(lp, 'utf8')); if (again.token === holder?.token) await fs.promises.unlink(lp); } catch { /* gone */ }
        continue;
      }
      if (Date.now() > deadline) return { busy: true, holder: holder ? { user: holder.user, machine: holder.machine } : null };
      await sleep(250 + Math.random() * 250);
    }
  }
  const ours = async () => { try { return JSON.parse(await fs.promises.readFile(lp, 'utf8')).token === token; } catch { return false; } };
  const beat = setInterval(async () => {
    if (await ours()) { const t = new Date(); fs.promises.utimes(lp, t, t).catch(() => {}); }
  }, HEARTBEAT_MS);
  const release = async () => { clearInterval(beat); if (await ours()) await fs.promises.unlink(lp).catch(() => {}); };
  const fence = async () => { if (!(await ours())) throw Object.assign(new Error('Another writer took over the server file.'), { code: 'ELOCKLOST' }); };
  let result;
  try {
    result = await fn(fence);
  } catch (err) {
    await release();
    throw err;
  }
  if (result && result.holdUntil) {
    const hold = result.holdUntil;
    delete result.holdUntil;
    Promise.race([hold, sleep(10 * 60_000)]).finally(release);
  } else {
    await release();
  }
  return result;
}
