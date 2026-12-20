// Reports on the server, with a local copy kept on this laptop for offline work.
//
// Two records are kept in the app's data folder (never inside the report, so copying a
// report file never copies them):
//
//  links  — "Move to server": a local copy tied to its server file
//           { localPath, serverPath, serverSha, serverSize, serverMtimeMs, localSha, lastUploadAt }
//  known  — every file this laptop opened or saved, with the version it last saw
//           { sha, size, mtimeMs }. Before a save replaces a file, the file must still be
//           that version; if someone else changed it, the save stops and the user chooses.
//
// Every save of a linked report:
//   1. records the save on this computer first (PendingSaves = the journal), so a crash at any
//      later point is finished at the next start;
//   2. keeps the local file's current version in version history, and keeps both
//      versions if the local file was changed outside the app (e.g. a OneDrive restore);
//   3. writes the local copy (safe write + read-back check) — if that fails, stop;
//   4. under the server write lock (fileLock.mjs — shared by every computer, Windows and Mac): reads the
//      server version and applies the decision table:
//        server already has exactly this version  → success, nothing uploaded
//        server is the version we last saw         → publish (fenced), verify, record
//        server changed by someone else            → stop: conflict, never overwrite
//        folder reachable, file gone               → stop: missing, never recreate
//        unreachable / busy / outcome unknown      → stays recorded; retried later
//   5. clears the record only if it's still the same save (a newer one is never cleared).
//
// Saves to the same file in this app also queue (per-file lock), so the editor's own
// retry and the background catch-up can't interleave.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { safeWriteFile, readFresh, needsUncachedRead, finishInterruptedReplace, cleanStaleTemps, toUncPath, isNetworkPath, portablePathProblem, pathKey } from './safeWrite.mjs';
import { withServerWriteLock } from './fileLock.mjs';
import { checkProtocol } from './protocolGate.mjs';
import * as versions from './versions.mjs';
import * as recovery from './recoveryStore.mjs';

let linksFile = null, knownFile = null, replacingFile = null;
let replacing = {};      // keyOf(path) -> { path, at }: server files this computer is replacing right now
let links = {};          // keyOf(localPath) -> link
let known = {};          // keyOf(path) -> { sha, size, mtimeMs }
let REACH_TIMEOUT_MS = 8_000;
const FORMAT = 1;          // record format; a newer app may write a higher one
let newerFormat = false;   // records written by a newer app version: don't touch them
let paused = false;        // operational switch: pause every server write (local saves continue)

const keyOf = pathKey; // case- and Unicode-insensitive (see safeWrite.pathKey)
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** Call once at startup with app.getPath('userData') (or a test folder). */
export function initServerLinks(dir) {
  linksFile = path.join(dir, 'server-links.json');
  knownFile = path.join(dir, 'known-files.json');
  replacingFile = path.join(dir, 'replacing.json');
  try { replacing = JSON.parse(fs.readFileSync(replacingFile, 'utf8')) || {}; } catch { replacing = {}; }
  try {
    const raw = JSON.parse(fs.readFileSync(linksFile, 'utf8')) || {};
    if (raw.format && raw.format > FORMAT) { newerFormat = true; links = raw.links || {}; }
    else links = raw.format ? (raw.links || {}) : raw; // format 0: the links object itself
  } catch { links = {}; }
  try { known = JSON.parse(fs.readFileSync(knownFile, 'utf8')) || {}; } catch { known = {}; }
}
/** Tests only. */
export function _setReachTimeout(ms) { REACH_TIMEOUT_MS = ms; }

const persistLinks = () => (newerFormat
  ? Promise.resolve({ success: false, error: 'Records were written by a newer version of the app.' })
  : safeWriteFile(linksFile, JSON.stringify({ format: FORMAT, links }, null, 1)));
/** Pause / resume every server write (local saves and recovery copies continue). */
export function setServerWritesPaused(v) { paused = !!v; }
export const serverWritesPaused = () => paused;
const NEWER = 'These saved records were made by a newer version of the app. Update this app before saving to the server.';
// Written straight away (a crash right after opening must not lose the record of which
// version was opened). safeWriteFile coalesces back-to-back writes, so opening many files
// still writes the file only a few times.
const KNOWN_LIMIT = 5_000; // ~150 bytes each; past this the oldest go (their files then rely on version history)
const persistKnown = () => {
  const keys = Object.keys(known);
  if (keys.length > KNOWN_LIMIT) for (const k of keys.sort((a, b) => known[a].at - known[b].at).slice(0, keys.length - KNOWN_LIMIT)) delete known[k];
  return safeWriteFile(knownFile, JSON.stringify(known));
};

// ─── Replacing a server file ─────────────────────────────────────────────────
// On a share the old file can be gone for a moment before the new one is in place (see
// finishInterruptedReplace). This computer notes which file it is replacing, so that if it
// crashes or loses the connection right then, a missing file is known to be its own doing
// and is put back, instead of being reported as moved or deleted by someone.
const persistReplacing = () => safeWriteFile(replacingFile, JSON.stringify(replacing));
/** safeWriteFile for a server file (write lock held). */
async function replaceServerFile(p, data, onProgress, fence) {
  replacing[keyOf(p)] = { path: p, at: Date.now() };
  await persistReplacing();
  let r = await safeWriteFile(p, data, onProgress);
  // Read back from the server and it isn't what was sent (e.g. the connection dropped part way):
  // the lock is still ours, so write it again.
  for (let i = 0; i < 2 && r.code === 'EVERIFY'; i++) r = await safeWriteFile(p, data, onProgress);
  // What is there now was left by this save, whole or damaged (the lock is checked to be ours still).
  const noteLeftover = async () => {
    const now = await timeout(readFresh(p), REACH_TIMEOUT_MS * 4).catch(() => null);
    if (!now) return;
    try { await fence?.(); } catch { return; }
    const bad = sha256(now), was = known[keyOf(p)]?.sha ?? findLink(p)?.serverSha;
    if (bad === was) delete replacing[keyOf(p)]; else replacing[keyOf(p)] = { path: p, at: Date.now(), bad };
    await persistReplacing();
  };
  if (r.code === 'EVERIFY') { await noteLeftover(); return r; } // stays waiting on this computer, then goes up over the damaged file
  if (r.unknown && r.settled) {
    // Timed out: the caller keeps the lock until the write has really ended; look then.
    const settled = r.settled.then(async (how) => { await noteLeftover(); return how; });
    r = Object.defineProperty({ ...r }, 'settled', { value: settled, enumerable: false });
  }
  // With the lock held, any other temp file for this report was left by a crash and is now out of
  // date: remove it, so it can never be put back over something newer.
  if (r.success) await cleanStaleTemps(p, 0);
  // After a failure, only forget it once the file is seen to be there still.
  const settled = r.success || (!r.unknown && await timeout(fs.promises.stat(p), REACH_TIMEOUT_MS).then(() => true, () => false));
  if (settled) { delete replacing[keyOf(p)]; await persistReplacing(); }
  return r;
}
/**
 * `p` is missing from a reachable folder (write lock held). Returns
 * 'restored' (an interrupted save was put in place), 'ours' (this computer was replacing it, so
 * it may be written again), or null (someone moved or deleted it).
 */
async function explainMissing(p) {
  const mine = !!replacing[keyOf(p)];
  const buf = await finishInterruptedReplace(p);
  if (!buf) return mine ? 'ours' : null;
  if (mine) {
    // Our own save: record it as the version we last saved.
    const sha = sha256(buf);
    known[keyOf(p)] = { sha, size: buf.length, mtimeMs: UNKNOWN_TIME, at: Date.now() };
    const link = findLink(p);
    if (link) { Object.assign(link, { serverSha: sha, serverSize: buf.length, serverMtimeMs: UNKNOWN_TIME }); await persistLinks(); }
    delete replacing[keyOf(p)];
    await persistReplacing();
    await persistKnown();
  }
  return 'restored';
}
/** At startup and each catch-up pass: put back server files an interrupted save left missing. */
export async function repairInterrupted() {
  for (const { path: p } of Object.values(replacing)) {
    await withFileLock(p, () => withServerWriteLock(p, async () => {
      if (!replacing[keyOf(p)]) return {};
      const state = await fileState(p);
      if (state.reachable && state.exists) { if (replacing[keyOf(p)].bad) return {}; delete replacing[keyOf(p)]; await persistReplacing(); }
      else if (state.reachable) await explainMissing(p);
      return {};
    })).catch(() => {});
  }
}
/**
 * Read a report to open it. If the file isn't there, another computer may be replacing it this
 * moment, or a crash left it half replaced: wait for the write lock, put it back if needed,
 * and look again.
 */
export async function readReport(p) {
  try { return await readFresh(p); }
  catch (err) {
    if (err.code !== 'ENOENT' || !(await isNetworkPath(p).catch(() => false))) throw err;
    const r = await withFileLock(p, () => withServerWriteLock(p, async () => {
      if (!fs.existsSync(p)) await explainMissing(p);
      return { buf: await readFresh(p).catch(() => null) };
    }));
    if (!r.buf) throw err;
    return r.buf;
  }
}

// ─── Per-file lock ───────────────────────────────────────────────────────────
const chains = new Map();
/** Run fn while holding the lock for this server file. */
export function withFileLock(p, fn) {
  const k = keyOf(p);
  const prev = chains.get(k) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  chains.set(k, tail);
  tail.then(() => { if (chains.get(k) === tail) chains.delete(k); });
  return run;
}

// ─── Links ───────────────────────────────────────────────────────────────────
/** The link for a local copy or a server file, or null. */
export function findLink(p) {
  if (!p) return null;
  const k = keyOf(p);
  if (links[k]) return links[k];
  return Object.values(links).find(l => keyOf(l.serverPath) === k) || null;
}
/** All links (for the Recent Projects "on server" badge). */
export const allLinks = () => Object.values(links);

// ─── Known versions ──────────────────────────────────────────────────────────
// A file time is only recorded if it was read BEFORE the contents it's recorded with. Read
// afterwards, it could belong to a newer version someone saved in between, and the next save
// would take that version for the one opened here and replace it without a warning.
// UNKNOWN_TIME makes the next check compare the contents instead.
const UNKNOWN_TIME = 0;
/** Remember the version of a file this laptop just opened (`buf`: the contents that were read). */
export async function noteFile(p, buf) {
  try {
    known[keyOf(p)] = { sha: sha256(buf), size: buf.length, mtimeMs: UNKNOWN_TIME, at: Date.now() };
    await persistKnown();
  } catch { /* best effort */ }
}
const noteWritten = async (p, result) => { // result.mtimeMs: read before the read-back check
  known[keyOf(p)] = { sha: result.sha256, size: result.bytes, mtimeMs: result.mtimeMs ?? UNKNOWN_TIME, at: Date.now() };
  await persistKnown();
};

const timeout = (promise, ms) => {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), ms); })])
    .finally(() => clearTimeout(t));
};

/**
 * Is the folder reachable, does the file exist, and is it still `expect` ({sha,size,mtimeMs})?
 * With no `expect`, `changed` is false (nothing to compare against).
 */
async function fileState(p, expect) {
  try {
    const dir = await timeout(fs.promises.stat(path.dirname(p)), REACH_TIMEOUT_MS);
    if (!dir.isDirectory()) return { reachable: false };
  } catch { return { reachable: false }; }
  let st;
  try { st = await timeout(fs.promises.stat(p), REACH_TIMEOUT_MS); }
  catch (e) {
    if (e.code !== 'ENOENT') return { reachable: false };
    // Make sure: the folder's own list can be newer than a remembered "not there".
    const names = await timeout(fs.promises.readdir(path.dirname(p)), REACH_TIMEOUT_MS).catch(() => null);
    return !names || names.includes(path.basename(p)) ? { reachable: false } : { reachable: true, exists: false };
  }
  if (!expect || !expect.sha) return { reachable: true, exists: true, changed: false };
  if (!(await needsUncachedRead(p)) && st.size === expect.size && Math.abs(st.mtimeMs - expect.mtimeMs) < 2) return { reachable: true, exists: true, changed: false };
  // Size or time differ: compare contents (a copy tool may only have touched the time).
  try {
    const buf = await timeout(readFresh(p), REACH_TIMEOUT_MS * 4);
    const sha = sha256(buf);
    // Contents damaged by this computer's own failed save aren't someone else's change.
    const ownDamage = !!replacing[keyOf(p)]?.bad && replacing[keyOf(p)].bad === sha;
    return { reachable: true, exists: true, changed: sha !== expect.sha && !ownDamage, sha, buf };
  } catch (e) { return e.code === 'ENOENT' ? { reachable: true, exists: false } : { reachable: false }; }
}
/** Current contents' checksum (for "does the server already have exactly this version?"). */
async function shaOf(p) {
  try { return sha256(await timeout(readFresh(p), REACH_TIMEOUT_MS * 4)); } catch { return null; }
}
/**
 * The server version a save is based on, recorded with every waiting save: it may go up later
 * only if the server still has that version (If-Match travels with the request), whatever this
 * computer has opened or saved since. null: no version known.
 */
export const baseVersionOf = (p) => findLink(p)?.serverSha ?? known[keyOf(p)]?.sha ?? null;
/** A recorded base as an expected version (contents are always compared). */
const expectBase = (sha) => (sha ? { sha, size: -1, mtimeMs: UNKNOWN_TIME } : undefined);
const linkExpect = (link) => ({ sha: link.serverSha, size: link.serverSize, mtimeMs: link.serverMtimeMs });

/** "name (label).ext", "name (label 2).ext", … — the first that doesn't exist. */
function besideName(p, label) {
  const ext = path.extname(p), base = p.slice(0, p.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    const cand = `${base} (${label}${i > 1 ? ' ' + i : ''})${ext}`;
    if (!fs.existsSync(cand)) return cand;
  }
  return `${base} (${label} ${Date.now()})${ext}`;
}
/** "name (2).ext", "name (3).ext", … — the first that doesn't exist. */
function numberedName(p) {
  const ext = path.extname(p), base = p.slice(0, p.length - ext.length);
  for (let i = 2; i < 1000; i++) { const cand = `${base} (${i})${ext}`; if (!fs.existsSync(cand)) return cand; }
  return `${base} (${Date.now()})${ext}`;
}
const stamp = () => {
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}${z(d.getMinutes())}`;
};
const OFFLINE_CODES = ['ENOENT', 'ETIMEDOUT', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET', 'EIO'];

async function remember(link, serverResult, localSha = undefined) {
  link.serverSha = serverResult.sha256;
  link.serverSize = serverResult.bytes;
  link.serverMtimeMs = serverResult.mtimeMs ?? UNKNOWN_TIME; // never read here: see noteFile
  if (localSha) link.localSha = localSha;
  link.lastUploadAt = Date.now();
  links[keyOf(link.localPath)] = link;
  known[keyOf(link.serverPath)] = { sha: link.serverSha, size: link.serverSize, mtimeMs: link.serverMtimeMs, at: Date.now() };
  persistKnown();
  await persistLinks();
}

/**
 * Publish to the server file of a link (step 4 above), under the in-app queue and the
 * server write lock. Used by saves, the background catch-up and conflict choices.
 * Returns { server: 'saved'|'unreachable'|'conflict'|'missing'|'error', ... }.
 */
async function writeServer(link, data, { force, onProgress, base } = {}) {
  if (paused) return { server: 'unreachable', paused: true };
  if (newerFormat) return { server: 'error', error: NEWER };
  const gate = await checkProtocol(link.serverPath);
  if (!gate.ok) return { server: 'error', code: 'EPROTOCOL', error: gate.error };
  const dataSha = sha256(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
  return withFileLock(link.serverPath, async () => {
    const locked = await withServerWriteLock(link.serverPath, async (fence) => {
      let state = await fileState(link.serverPath, base ? expectBase(base) : linkExpect(link));
      if (!state.reachable) return { server: 'unreachable' };
      if (!state.exists) {
        const why = await explainMissing(link.serverPath);
        if (!why) return { server: 'missing' };
        if (why === 'restored') state = await fileState(link.serverPath, linkExpect(link));
      }
      let theirsKeptAs = null;
      if (state.changed) {
        // Server already has exactly this version (e.g. an earlier upload whose reply was lost).
        if (state.sha === dataSha) {
          await remember(link, { sha256: dataSha, bytes: state.buf.length });
          return { server: 'saved', verified: true, alreadyThere: true };
        }
        if (!force) return { server: 'conflict' };
        // Keep mine: their version is kept beside it and in version history first.
        theirsKeptAs = besideName(link.serverPath, `server copy ${stamp()}`);
        const kept = await safeWriteFile(theirsKeptAs, state.buf);
        if (!kept.success) return { server: 'error', error: `Couldn’t keep a copy of their version first: ${kept.error}` };
        await versions.addVersion(link.serverPath, state.buf, 'their version (conflict)');
      }
      try { await fence(); } catch { return { server: 'unreachable', lockLost: true }; }
      const server = await replaceServerFile(link.serverPath, data, onProgress, fence);
      if (!server.success) {
        // Outcome unknown (timed out): keep the lock until the write has really ended.
        if (server.unknown) return { server: 'unreachable', unknown: true, holdUntil: server.settled };
        return { server: OFFLINE_CODES.includes(server.code) ? 'unreachable' : 'error', error: server.error };
      }
      await remember(link, server);
      return { server: 'saved', verified: !!server.verified, theirsKeptAs };
    });
    if (locked.busy) return { server: 'unreachable', busy: true, holder: locked.holder };
    if (locked.offline) return { server: 'unreachable' };
    if (locked.unavailable) return { server: 'error', error: locked.error };
    return locked;
  });
}

/** Local copy: keep both versions if it was changed outside the app, keep history, then write. */
async function writeLocal(link, data) {
  const dataSha = sha256(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
  let current = null;
  try { current = await fs.promises.readFile(link.localPath); } catch { /* new or deleted */ }
  let changedOutsideKeptAs = null;
  if (current) {
    const curSha = sha256(current);
    if (link.localSha && curSha !== link.localSha && curSha !== dataSha) {
      changedOutsideKeptAs = besideName(link.localPath, `changed outside the app ${stamp()}`);
      const k = await safeWriteFile(changedOutsideKeptAs, current);
      if (!k.success) return { success: false, error: `The local copy was changed outside the app and a copy of that version couldn’t be kept: ${k.error}` };
    }
    if (curSha !== dataSha) {
      const v = await versions.addVersion(link.localPath, current, 'before replace');
      if (!v.success) return { success: false, error: `Couldn’t keep the previous version first, so nothing was replaced: ${v.error}` };
    }
  }
  const local = await safeWriteFile(link.localPath, data);
  if (!local.success) return local;
  await versions.addVersion(link.localPath, data, 'save');
  link.localSha = local.sha256;
  links[keyOf(link.localPath)] = link;
  await persistLinks();
  return { ...local, changedOutsideKeptAs };
}

/**
 * Save a linked report (see top of file). `options.force` publishes over a server copy
 * someone else changed, after keeping theirs as a copy beside it. `options.meta`
 * describes the report for the waiting-saves list.
 * Returns { linked:false } for a report with no link, otherwise
 * { linked:true, local, server: 'saved'|'unreachable'|'conflict'|'missing'|'error'|'skipped', ... }.
 */
export async function linkedSave(filePath, data, options = {}) {
  const link = findLink(filePath);
  if (!link) return { linked: false };
  const base = { linked: true, serverPath: link.serverPath, localPath: link.localPath };
  // 1. Record the save first (journal). If that fails, nothing is replaced.
  const staged = await recovery.savePending(link.serverPath, { ...(options.meta || {}), baseSha: link.serverSha ?? null, filePath: link.localPath, revision: sha256(Buffer.from(data, 'utf8')).slice(0, 16) }, data);
  if (!staged?.success) return { ...base, local: { success: false, error: `Couldn’t record the save on this computer, so nothing was replaced: ${staged?.error || 'unknown error'}` }, server: 'skipped' };
  // 2–3. Local copy.
  const local = await writeLocal(link, data);
  if (!local.success) return { ...base, local, server: 'skipped' };
  // 4. Server.
  const r = await writeServer(link, data, options);
  // 5. Clear the record only if it's still this save.
  if (r.server === 'saved') await recovery.clearPendingIf(link.serverPath, staged.savedAt);
  else if (r.server === 'conflict' || r.server === 'missing') await recovery.markPending(link.serverPath, { status: r.server });
  return { ...base, local, ...r, holdUntil: undefined };
}

/**
 * Save straight to a file that has no link (opened from, or saved to, the server directly).
 * Stops with code 'ECONFLICT' if the file changed since this laptop last opened or saved it,
 * unless `force` (then their version is kept as a copy beside it).
 *
 * Optimistic concurrency, like HTTP If-Match (RFC 9110 §13.1.1): a save replaces the file
 * only if it is still the version this computer opened or last saved. With no record of that
 * version the save is not let through blind ("precondition required", RFC 6585 §3): it goes
 * ahead only if the file is a version this computer itself saved (its version history);
 * otherwise it stops with ECONFLICT + unknownBase and the user chooses.
 */
export async function checkedWrite(filePath, data, { force, onProgress, base } = {}) { // base: see baseVersionOf (waiting saves only)
  const network = await isNetworkPath(filePath).catch(() => false);
  if (network && paused) return { success: false, code: 'EPAUSED', error: 'Saving to the server is paused (Settings). Your save is kept on this computer.' };
  if (network) {
    const gate = await checkProtocol(filePath);
    if (!gate.ok) return { success: false, code: 'EPROTOCOL', error: gate.error };
  }
  const dataSha = sha256(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
  const work = async (fence) => {
    let expect = base === undefined ? known[keyOf(filePath)] : expectBase(base);
    let theirsKeptAs = null;
    let state = await fileState(filePath, expect);
    let ownGap = false;
    if (network && state.reachable && !state.exists) {
      const why = await explainMissing(filePath);
      if (why === 'restored') { expect = known[keyOf(filePath)] ?? expect; state = await fileState(filePath, expect); }
      ownGap = why === 'ours';
    }
    // A server file this laptop knew about is gone: never recreate it silently.
    if (network && state.reachable && !state.exists && expect && !ownGap) return { success: false, code: 'EMISSING', error: 'The file is no longer in that server folder (moved, renamed or deleted).' };
    if (state.reachable && state.exists && !expect) {
      // No record of the version this report was opened from.
      let buf;
      try { buf = await timeout(readFresh(filePath), REACH_TIMEOUT_MS * 4); }
      catch { return { success: false, code: 'ETIMEDOUT', error: 'The file can’t be read right now, so it isn’t safe to replace it. It will be retried.' }; }
      const sha = sha256(buf);
      if (sha === dataSha) { await noteFile(filePath, buf); return { success: true, verified: true, alreadyThere: true, sha256: dataSha }; }
      const ownDamage = replacing[keyOf(filePath)]?.bad === sha; // left by this computer's own failed save
      if (!ownDamage && !(await versions.savedHere(filePath, sha))) {
        if (!force) return { success: false, code: 'ECONFLICT', unknownBase: true, error: 'This computer has no record of which version of this file you opened, so it can’t tell whether someone else changed it.' };
        theirsKeptAs = besideName(filePath, `other copy ${stamp()}`);
        const kept = await safeWriteFile(theirsKeptAs, buf);
        if (!kept.success) return { success: false, error: `Couldn’t keep a copy of the other version first: ${kept.error}` };
        await versions.addVersion(filePath, buf, 'their version (conflict)');
      }
    }
    if (state.reachable && state.exists && state.changed) {
      if (state.sha === dataSha) { await noteFile(filePath, state.buf); return { success: true, verified: true, alreadyThere: true, sha256: dataSha }; }
      if (!force) return { success: false, code: 'ECONFLICT', error: 'Someone else changed this file since you opened it.' };
      theirsKeptAs = besideName(filePath, `server copy ${stamp()}`);
      const kept = await safeWriteFile(theirsKeptAs, state.buf);
      if (!kept.success) return { success: false, error: `Couldn’t keep a copy of their version first: ${kept.error}` };
      await versions.addVersion(filePath, state.buf, 'their version (conflict)');
    }
    // Keep the version being replaced (first time for this file: read it).
    const kept = await versions.keepCurrentBeforeReplace(filePath, expect?.sha);
    if (!kept.success) return { success: false, error: `${kept.error} Nothing was replaced.` };
    if (fence) { try { await fence(); } catch { return { success: false, code: 'ETIMEDOUT', error: 'Another computer took over the server file during the save. Try again.' }; } }
    const r = network ? await replaceServerFile(filePath, data, onProgress, fence) : await safeWriteFile(filePath, data, onProgress);
    if (r.success) {
      await noteWritten(filePath, r);
      if (base === undefined) await retireWaiting(filePath, dataSha);
      await versions.addVersion(filePath, data, 'save');
    }
    else if (r.unknown) Object.defineProperty(r, 'holdUntil', { value: r.settled, enumerable: true, configurable: true });
    return { ...r, theirsKeptAs };
  };
  // The write lock runs for every save, not only ones recognised as on the server: a share
  // this computer doesn't recognise (or a synced folder) is protected the same way.
  return withFileLock(filePath, async () => {
    const locked = await withServerWriteLock(filePath, work);
    if (locked.offline) return { success: false, code: 'ENOENT', error: network ? 'The folder is not available — check the server/VPN connection or that the folder still exists.' : 'That folder no longer exists or can’t be reached. Save to another folder.' };
    if (locked.busy) return { success: false, code: 'EBUSY', error: `${locked.holder?.user ? locked.holder.user + ' is' : 'Someone else is'} saving this file right now. It will be retried.` };
    if (locked.unavailable) return { success: false, code: 'EACCES', error: locked.error };
    const { holdUntil, ...rest } = locked;
    return rest;
  });
}

/**
 * The user's newer choice or save replaces an older save still waiting for this file: keep the
 * waiting one in version history, then take it off the queue so it can't go up later. If it
 * can't be kept it stays queued (its recorded base stops it from overwriting anything).
 */
async function retireWaiting(serverPath, keptSha = null) {
  const waiting = await recovery.readPending(serverPath);
  if (!waiting) return;
  if (sha256(Buffer.from(waiting.payload, 'utf8')) !== keptSha) {
    const v = await versions.addVersion(serverPath, waiting.payload, 'waiting copy');
    if (!v.success) return;
  }
  await recovery.clearPendingIf(serverPath, waiting.meta.savedAt);
}

/** "Use theirs" for a file without a link: keep mine as a copy beside it, return theirs. */
export async function adoptDirect(filePath, myData) {
  let mineKeptAs = null;
  if (myData != null) {
    mineKeptAs = besideName(filePath, `my copy ${stamp()}`);
    const r = await safeWriteFile(mineKeptAs, myData);
    if (!r.success) {
      // The server folder may not accept it; keep mine on this computer instead.
      const local = path.join(path.dirname(knownFile), 'Kept copies', path.basename(mineKeptAs));
      fs.mkdirSync(path.dirname(local), { recursive: true });
      const r2 = await safeWriteFile(local, myData);
      if (!r2.success) return { success: false, error: r2.error };
      mineKeptAs = local;
    }
  }
  let theirs;
  try { theirs = await timeout(readFresh(filePath), REACH_TIMEOUT_MS * 4); }
  catch { return { success: false, error: 'The server copy can’t be read right now.' }; }
  if (myData != null) await retireWaiting(filePath, sha256(Buffer.from(myData, 'utf8')));
  await noteFile(filePath, theirs);
  return { success: true, data: theirs.toString('utf8'), mineKeptAs, localPath: filePath };
}

/**
 * Move to server: write the report to `targetPath` (on the server) and link the local copy to it.
 * `mode`: undefined (stop if a file is already there), 'replace', or 'keepBoth' (pick a free name).
 */
export async function moveToServer(localPath, targetPath, data, mode, onProgress) {
  if (paused) return { success: false, error: 'Saving to the server is paused (Settings). Turn it back on to move reports to the server.' };
  if (newerFormat) return { success: false, error: NEWER };
  const serverPath = await toUncPath(targetPath);
  if (keyOf(serverPath) === keyOf(localPath) || keyOf(targetPath) === keyOf(localPath)) {
    return { success: false, error: 'That is the same file as the local copy. Pick a folder on the server.' };
  }
  try {
    const dir = await timeout(fs.promises.stat(path.dirname(targetPath)), REACH_TIMEOUT_MS);
    if (!dir.isDirectory()) throw new Error();
  } catch { return { success: false, unreachable: true, error: 'The server folder can’t be reached. Connect to the network and try again.' }; }
  if (serverPath.length > 250) return { success: false, error: 'That folder path is too long for Windows. Pick a folder nearer the top of the share, or shorten the file name.' };
  // Every computer must be able to open it, whichever one saves it (names and the path as Windows sees it).
  const portable = await portablePathProblem(targetPath);
  if (portable) return { success: false, error: portable };
  const gate = await checkProtocol(targetPath);
  if (!gate.ok) return { success: false, error: gate.error };

  let finalTarget = serverPath;
  if (fs.existsSync(targetPath)) {
    if (!mode) return { success: false, exists: true, serverPath };
    if (mode === 'keepBoth') finalTarget = numberedName(serverPath);
  }
  const buf = Buffer.from(data, 'utf8');
  const dataSha = sha256(buf);
  // Local copy first (it's the report's own file), then record the move before publishing.
  const local = await safeWriteFile(localPath, data);
  if (!local.success) return { success: false, error: local.error };
  await versions.addVersion(localPath, data, 'save');
  const staged = await recovery.savePending(finalTarget, { move: true, localPath: path.resolve(localPath), filePath: path.resolve(localPath), title: path.basename(localPath), revision: dataSha.slice(0, 16) }, data);
  if (!staged?.success) return { success: false, error: `Couldn’t record the move on this computer first: ${staged?.error}` };

  const published = await withFileLock(finalTarget, async () => {
    const locked = await withServerWriteLock(finalTarget, async (fence) => {
      if (fs.existsSync(finalTarget)) {
        if (mode !== 'replace') {
          // Created meanwhile (or by an earlier attempt that crashed before linking).
          if ((await shaOf(finalTarget)) === dataSha) return { success: true, alreadyThere: true };
          return { success: false, exists: true };
        }
        const kept = await versions.keepCurrentBeforeReplace(finalTarget);
        if (!kept.success) return { success: false, error: `${kept.error} Nothing was replaced.` };
      }
      try { await fence(); } catch { return { success: false, unreachable: true, error: 'Another computer took over the server file. Try again.' }; }
      const server = await safeWriteFile(finalTarget, data, onProgress);
      if (!server.success) return { success: false, error: server.error, unreachable: OFFLINE_CODES.includes(server.code) || server.unknown, holdUntil: server.settled };
      return { success: true, verified: !!server.verified };
    });
    if (locked.busy) return { success: false, unreachable: true, error: 'Someone else is saving to that server file right now. Try again in a moment.' };
    if (locked.offline) return { success: false, unreachable: true, error: 'The server folder can’t be reached. Connect to the network and try again.' };
    if (locked.unavailable) return { success: false, error: locked.error };
    return locked;
  });
  if (!published.success) {
    if (published.exists) { await recovery.clearPendingIf(finalTarget, staged.savedAt); return { success: false, exists: true, serverPath: finalTarget }; }
    if (!published.unreachable) await recovery.clearPendingIf(finalTarget, staged.savedAt);
    return { success: false, error: published.error, unreachable: !!published.unreachable };
  }
  await activateLink(localPath, finalTarget, local.sha256);
  await recovery.clearPendingIf(finalTarget, staged.savedAt);
  return { success: true, serverPath: finalTarget, verified: true };
}

/** Link a local copy to its (already published and verified) server file. */
async function activateLink(localPath, serverPath, localSha) {
  const st = await fs.promises.stat(serverPath);
  const buf = await readFresh(serverPath);
  const link = { id: crypto.randomUUID(), localPath: path.resolve(localPath), serverPath, gen: 1 };
  await remember(link, { sha256: sha256(buf), bytes: st.size, mtimeMs: st.mtimeMs }, localSha);
}

/**
 * "Keep a copy on this computer": for a report saved straight to the server, write a local copy
 * and link it, so it can be opened and edited offline. The server file stays the main copy.
 */
export async function createLocalCopy(serverPath, localPath, data) {
  if (newerFormat) return { success: false, error: NEWER };
  if (keyOf(serverPath) === keyOf(localPath)) return { success: false, error: 'Pick a folder on this computer, not the server.' };
  const local = await safeWriteFile(localPath, data);
  if (!local.success) return { success: false, error: local.error };
  await versions.addVersion(localPath, data, 'save');
  try { await activateLink(localPath, await toUncPath(serverPath), local.sha256); }
  catch { return { success: false, error: 'The server copy can’t be read right now, so the local copy isn’t linked yet. Try again when connected.' }; }
  return { success: true, localPath: path.resolve(localPath) };
}

/** "Keep on this computer only": forget the link (both files stay as they are). */
export async function unlink(filePath) {
  const link = findLink(filePath);
  if (!link) return { success: true };
  delete links[keyOf(link.localPath)];
  await persistLinks();
  await recovery.clearPending(link.serverPath).catch(() => {}); // no upload to the old destination later
  return { success: true };
}

/** Point an existing link at a new server file (after the old one was moved or deleted). */
export async function relink(filePath, newTargetPath, data, onProgress) {
  const link = findLink(filePath);
  if (!link) return { success: false, error: 'This report isn’t linked to a server file.' };
  const before = { ...link };
  delete links[keyOf(link.localPath)];
  const r = await moveToServer(link.localPath, newTargetPath, data, 'keepBoth', onProgress);
  if (!r.success) { links[keyOf(before.localPath)] = before; await persistLinks(); }
  else await recovery.clearPending(before.serverPath).catch(() => {}); // stale job for the old destination
  return r;
}

/** "Use theirs": keep my version as a copy beside the local file, then make the local copy match the server. */
export async function adoptServerVersion(filePath, myData) {
  const link = findLink(filePath);
  if (!link) return adoptDirect(filePath, myData);
  let mineKeptAs = null;
  if (myData != null) {
    mineKeptAs = besideName(link.localPath, `my copy ${stamp()}`);
    const r = await safeWriteFile(mineKeptAs, myData);
    if (!r.success) return { success: false, error: r.error };
  }
  let theirs;
  try { theirs = await timeout(readFresh(link.serverPath), REACH_TIMEOUT_MS * 4); }
  catch { return { success: false, error: 'The server copy can’t be read right now.' }; }
  if (myData != null) await retireWaiting(link.serverPath, sha256(Buffer.from(myData, 'utf8')));
  const local = await writeLocal(link, theirs);
  if (!local.success) return { success: false, error: local.error };
  await remember(link, { sha256: sha256(theirs), bytes: theirs.length }, local.sha256);
  return { success: true, data: theirs.toString('utf8'), mineKeptAs, localPath: link.localPath };
}

/** On open: is the server copy newer than this laptop's? */
export async function linkStatus(filePath) {
  const link = findLink(filePath);
  if (!link) return { linked: false };
  const state = await fileState(link.serverPath, linkExpect(link));
  let localChanged = false;
  try { localChanged = !!link.localSha && sha256(await fs.promises.readFile(link.localPath)) !== link.localSha; } catch { /* local missing */ }
  return {
    linked: true, serverPath: link.serverPath, localPath: link.localPath, lastUploadAt: link.lastUploadAt,
    reachable: !!state.reachable, exists: state.exists !== false, serverChanged: !!state.changed, localChanged,
    localExists: fs.existsSync(link.localPath),
  };
}

/**
 * A file opened with no link: is it a local copy that was renamed or moved in File Explorer?
 * (Its contents match a link whose local file no longer exists.)
 */
export async function findMovedLocalCopy(filePath) {
  if (findLink(filePath)) return null;
  let sha;
  try { sha = sha256(await fs.promises.readFile(filePath)); } catch { return null; }
  return Object.values(links).find(l => l.localSha === sha && !fs.existsSync(l.localPath)) || null;
}
/** Reconnect a renamed or moved local copy to its server file. */
export async function reconnectLocalCopy(oldLocalPath, newLocalPath) {
  const link = links[keyOf(oldLocalPath)];
  if (!link) return { success: false };
  delete links[keyOf(oldLocalPath)];
  link.localPath = path.resolve(newLocalPath);
  links[keyOf(newLocalPath)] = link;
  await persistLinks();
  return { success: true, serverPath: link.serverPath };
}

/**
 * Finish a save that was waiting for the server (background catch-up, startup recovery).
 * `meta` is the waiting entry's description. Returns 'saved' | 'unreachable' | 'conflict' |
 * 'missing' | 'error'.
 */
export async function finishWaitingSave(targetPath, payload, meta = {}) {
  const link = findLink(targetPath);
  if (link && keyOf(link.serverPath) === keyOf(targetPath)) {
    // The link has moved on since this save was made ("Use theirs", or a newer save): not ours to apply.
    if (meta.baseSha && link.serverSha !== meta.baseSha && link.serverSha !== sha256(Buffer.from(payload, 'utf8'))) return 'conflict';
    // An interrupted save may not have reached the local copy: bring it up to date first.
    const localSha = await shaOf(link.localPath);
    if (localSha !== sha256(Buffer.from(payload, 'utf8'))) {
      const w = await writeLocal(link, payload);
      if (!w.success) return 'error';
    }
    return (await writeServer(link, payload, { base: meta.baseSha })).server;
  }
  if (meta.move) {
    // A move that crashed before its link was made: publish if needed, then link (no duplicate).
    const existing = await shaOf(targetPath);
    if (existing && existing === sha256(Buffer.from(payload, 'utf8'))) {
      await activateLink(meta.localPath, targetPath, await shaOf(meta.localPath));
      return 'saved';
    }
    if (existing) return 'conflict';
    const r = await moveToServer(meta.localPath, targetPath, payload);
    return r.success ? 'saved' : r.unreachable ? 'unreachable' : 'error';
  }
  // No link: a file saved straight to the server.
  const r = await checkedWrite(targetPath, payload, { base: meta.baseSha });
  if (r.success) return 'saved';
  if (r.code === 'ECONFLICT') return 'conflict';
  if (r.code === 'EBUSY' || r.unknown || OFFLINE_CODES.includes(r.code)) return 'unreachable';
  if (r.code === 'EMISSING') return 'missing';
  return 'error';
}
