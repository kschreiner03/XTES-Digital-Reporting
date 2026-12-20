// Version history: earlier saved versions of each report, kept in the app's data folder
// (Versions/<id>/), so any save, conflict choice or restore can be undone.
//
//  - Before a report file is replaced, its current version must already be in history
//    (the first time, the existing file is read and stored). If that backup can't be
//    made, the save stops — it never replaces the only copy of a version.
//  - After each verified save, the new version is added.
//  - Kept: the newest 10, plus the newest of each day for 30 days. Never pruned: the
//    newest version, and anything while the report has a waiting upload or unresolved
//    conflict (`protect`).
//  - Restoring opens a version as unsaved changes; saving it makes a new version.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { safeWriteFile, readFresh, pathKey } from './safeWrite.mjs';

let baseDir = null;
let KEEP_RECENT = 10;
let KEEP_DAYS = 30;
/** Call once at startup with app.getPath('userData') (or a test folder). */
export function initVersions(dir) { baseDir = path.join(dir, 'Versions'); }
/** Tests only. */
export function _setRetention(recent, days) { KEEP_RECENT = recent; KEEP_DAYS = days; }

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const idFor = (filePath) => crypto.createHash('sha1').update(pathKey(filePath)).digest('hex').slice(0, 20);
const dirFor = (filePath) => path.join(baseDir, idFor(filePath));
const indexFile = (filePath) => path.join(dirFor(filePath), 'index.json');

async function readIndex(filePath) {
  try { return JSON.parse(await fs.promises.readFile(indexFile(filePath), 'utf8')); }
  catch { return { path: path.resolve(filePath), entries: [] }; }
}
const writeIndex = (filePath, idx) => safeWriteFile(indexFile(filePath), JSON.stringify(idx));

/** Add a version (skipped if identical to the newest). Returns { success } . */
export async function addVersion(filePath, data, reason = 'save') {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const sha = sha256(buf);
  try { await fs.promises.mkdir(dirFor(filePath), { recursive: true }); }
  catch (err) { return { success: false, error: `Can’t use the version history folder on this computer (${err.code || err.message}).` }; }
  const idx = await readIndex(filePath);
  if (idx.entries[0]?.sha === sha) return { success: true, unchanged: true };
  const name = `${Date.now()}-${sha.slice(0, 10)}.data`;
  const w = await safeWriteFile(path.join(dirFor(filePath), name), buf);
  if (!w.success) return { success: false, error: w.error };
  idx.entries.unshift({ file: name, savedAt: Date.now(), sha, bytes: buf.length, reason });
  const r = await writeIndex(filePath, idx);
  return r.success ? { success: true } : { success: false, error: r.error };
}

/**
 * Before replacing `filePath`: make sure its current contents are in history.
 * Returns { success:true } if the file doesn't exist yet or is already kept.
 */
export async function keepCurrentBeforeReplace(filePath, knownSha) {
  const idx = await readIndex(filePath);
  if (knownSha && idx.entries.some(e => e.sha === knownSha)) return { success: true };
  let current;
  try { current = await readFresh(filePath); }
  catch (e) { return e.code === 'ENOENT' ? { success: true } : { success: false, error: 'Couldn’t read the current file to keep a copy of it before replacing it.' }; }
  if (idx.entries.some(e => e.sha === sha256(current))) return { success: true };
  return addVersion(filePath, current, 'before replace');
}

/**
 * Did this computer itself save exactly these contents to `filePath`? (A "save" entry in its
 * history, not a copy of someone else's version kept before replacing it.) Used as proof of
 * which version a report was opened from when no other record survives.
 */
export async function savedHere(filePath, sha) {
  return (await readIndex(filePath)).entries.some(e => e.sha === sha && e.reason === 'save');
}

/** Versions of a report, newest first. */
export async function listVersions(filePath) {
  return (await readIndex(filePath)).entries.map(e => ({ id: e.file, savedAt: e.savedAt, bytes: e.bytes, reason: e.reason }));
}
export async function readVersion(filePath, id) {
  if (!/^[\w.-]+\.data$/.test(id)) return null;
  try { return await fs.promises.readFile(path.join(dirFor(filePath), id), 'utf8'); } catch { return null; }
}

/** Apply the retention rule. `protect`: keep everything (pending upload / unresolved conflict). */
export async function prune(filePath, protect = false) {
  if (protect) return { removed: 0 };
  const idx = await readIndex(filePath);
  const keep = new Set(idx.entries.slice(0, KEEP_RECENT).map(e => e.file));
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  const days = new Set();
  for (const e of idx.entries) {
    if (e.savedAt < cutoff) continue;
    const day = new Date(e.savedAt).toDateString();
    if (!days.has(day)) { days.add(day); keep.add(e.file); }
  }
  if (idx.entries[0]) keep.add(idx.entries[0].file); // never the newest
  const removed = idx.entries.filter(e => !keep.has(e.file));
  if (!removed.length) return { removed: 0 };
  idx.entries = idx.entries.filter(e => keep.has(e.file));
  const w = await writeIndex(filePath, idx);
  if (!w.success) return { removed: 0 };
  await Promise.all(removed.map(e => fs.promises.unlink(path.join(dirFor(filePath), e.file)).catch(() => {})));
  return { removed: removed.length };
}

/** Total size of all kept versions (shown in Settings / for measuring storage use). */
export async function storageUsed() {
  let total = 0;
  try {
    for (const d of await fs.promises.readdir(baseDir)) {
      for (const f of await fs.promises.readdir(path.join(baseDir, d))) {
        total += (await fs.promises.stat(path.join(baseDir, d, f))).size;
      }
    }
  } catch { /* none yet */ }
  return total;
}
