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
import { readFresh } from './safeWrite.mjs';

let MARKER_STALE_MS = 3 * 60 * 1000;   // not renewed for this long → session ended
const MARKER_RENEW_MS = 60 * 1000;
/** Tests only. */
export function _setMarkerStale(ms) { MARKER_STALE_MS = ms; }

// ─── Clocks differ between computers ─────────────────────────────────────────
// A lock file's time is set by its holder's clock (it renews by touching the file), and a
// Mac and a Windows PC can be minutes apart. Comparing that time with this computer's
// clock could take over a lock that is still in use. So a lock counts as abandoned only
// once this computer has itself watched it go unrenewed for the full period (measured on
// its own clock), or once its time is older than any plausible clock difference.
let SKEW_ALLOWANCE_MS = 10 * 60_000;
/** Tests only. */
export function _setSkewAllowance(ms) { SKEW_ALLOWANCE_MS = ms; }
const watched = new Map(); // lock path -> { sig, since } (since: this computer's clock)
/** Has the lock at `lp` (identity `sig`, file time `mtimeMs`) gone unrenewed for `periodMs`? */
function unrenewedFor(lp, sig, mtimeMs, periodMs) {
  const now = Date.now();
  const w = watched.get(lp);
  if (!w || w.sig !== sig) watched.set(lp, { sig, since: now });
  if (watched.size > 500) watched.delete(watched.keys().next().value);
  if (now - watched.get(lp).since >= periodMs) return true;
  return now - mtimeMs > periodMs + SKEW_ALLOWANCE_MS;
}
const session = crypto.randomBytes(8).toString('hex');
const held = new Set(); // lock file paths this app instance created
const me = () => ({ user: os.userInfo().username, machine: os.hostname() });

export const lockPathFor = (filePath) => path.join(path.dirname(filePath), `~$${path.basename(filePath)}.lock`);

const readLock = async (lp) => {
  try {
    const [txt, st] = await Promise.all([readFresh(lp).then(String), fs.promises.stat(lp)]);
    // Empty or cut short: its computer crashed while creating it. It names nobody, so it holds nothing.
    try { return { ...JSON.parse(txt), renewedAt: st.mtimeMs }; } catch { return { broken: true, renewedAt: st.mtimeMs }; }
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
  if (existing && !existing.broken && existing.session !== session) {
    const ended = unrenewedFor(lp, `${existing.session}:${existing.renewedAt}`, existing.renewedAt, MARKER_STALE_MS);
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
    else if (process.platform === 'darwin') execFile('/usr/bin/chflags', ['hidden', lp], () => {}); // hidden in Finder too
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
// for WRITE_LEASE_MS is abandoned (crashed or disconnected writer) and may be taken over
// (judged without trusting the other computer's clock: see unrenewedFor above).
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
      await fs.promises.writeFile(lp, JSON.stringify({ at: Date.now(), token, session, ...me() }), { flag: 'wx' });
      break;
    } catch (err) {
      if (['ENOENT', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET', 'EIO'].includes(err.code)) return { offline: true };
      if (err.code !== 'EEXIST') return { unavailable: true, error: err.code === 'EACCES' || err.code === 'EPERM' ? 'No permission to create files in that server folder.' : (err.message || 'Could not lock the server file.') };
      // `raw` can be empty: a computer that crashed while creating its lock. That expires like any other.
      let st = null, raw = null, holder = null;
      try { st = await fs.promises.stat(lp); raw = String(await readFresh(lp)); } catch { /* released meanwhile */ }
      try { holder = JSON.parse(raw); } catch { /* broken lock: nobody to name */ }
      if (st && raw != null && unrenewedFor(lp, `${holder?.token}:${holder?.at}:${st.mtimeMs}`, st.mtimeMs, WRITE_LEASE_MS)) {
        // Abandoned: remove it only if it's still the same abandoned lock.
        let removed = false;
        try { if (String(await readFresh(lp)) === raw) { await fs.promises.unlink(lp); removed = true; } } catch (e) { removed = e.code === 'ENOENT'; }
        if (removed && Date.now() <= deadline) continue;
      }
      if (Date.now() > deadline) return { busy: true, holder: holder ? { user: holder.user, machine: holder.machine } : null };
      await sleep(250 + Math.random() * 250);
    }
  }
  const ours = async () => { try { return JSON.parse(String(await readFresh(lp))).token === token; } catch { return false; } };
  const beat = setInterval(async () => {
    // Renewed in the contents as well as the file time: a Mac can go on seeing an old file time.
    // Only the 13 digits of "at" are overwritten ({"at":…), so the file is never seen half-written.
    if (await ours()) {
      const t = new Date();
      await fs.promises.open(lp, 'r+').then(async h => { try { await h.write(String(t.getTime()), 6); } finally { await h.close(); } }).catch(() => {});
      fs.promises.utimes(lp, t, t).catch(() => {});
    }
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
