// Local safety copies kept in the app's data folder (never next to the user's files):
//
//  AutoRecover/   snapshots of unsaved edits, taken every minute while a report has
//                 unsaved changes. Removed when the report is saved or the user
//                 chooses Don't Save. Any left at startup mean the app crashed or
//                 the computer shut down, so the app offers to recover them.
//
//  PendingSaves/  a save meant for a server file that couldn't reach the server
//                 (offline). The report's latest contents wait here until the save
//                 reaches the server; then the copy is removed.
//
// Each entry is two files: <key>.json (small description) and <key>.data (the report
// file contents). All writes go through safeWriteFile (atomic + checked).
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { safeWriteFile } from './safeWrite.mjs';

let baseDir = null;
/** Call once at startup with app.getPath('userData'). */
export function initRecoveryStore(userDataDir) { baseDir = userDataDir; }

const dirOf = (kind) => {
  if (!baseDir) throw new Error('Recovery store not initialised');
  const d = path.join(baseDir, kind === 'recover' ? 'AutoRecover' : 'PendingSaves');
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const safeKey = (k) => String(k).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
/** Pending saves are keyed by the server file they belong to. */
export const pendingKey = (targetPath) => crypto.createHash('sha1').update(path.resolve(targetPath).toLowerCase()).digest('hex');

async function put(kind, key, meta, payload) {
  let d;
  try { d = dirOf(kind); } catch (err) { return { success: false, error: `Can’t use the app’s data folder on this PC (${err.code || err.message}).` }; }
  const k = safeKey(key);
  const data = await safeWriteFile(path.join(d, `${k}.data`), payload);
  if (!data.success) return data;
  const savedAt = Date.now();
  const r = await safeWriteFile(path.join(d, `${k}.json`), JSON.stringify({ ...meta, format: 1, key: k, savedAt, bytes: Buffer.byteLength(payload) }));
  return { ...r, savedAt };
}
async function remove(kind, key) {
  const d = dirOf(kind);
  const k = safeKey(key);
  await Promise.all(['json', 'data'].map(ext => fs.promises.unlink(path.join(d, `${k}.${ext}`)).catch(() => {})));
  return { success: true };
}
let damagedCount = 0;
/** How many damaged records were moved aside (PendingSaves/Damaged, AutoRecover/Damaged) this session. */
export const damagedRecords = () => damagedCount;
async function list(kind) {
  const d = dirOf(kind);
  const names = (await fs.promises.readdir(d)).filter(n => n.endsWith('.json'));
  const out = [];
  for (const n of names) {
    try {
      const meta = JSON.parse(await fs.promises.readFile(path.join(d, n), 'utf8'));
      if (fs.existsSync(path.join(d, n.replace(/\.json$/, '.data')))) out.push(meta);
    } catch {
      // Damaged record: move it (and its contents) aside for recovery instead of losing or reusing it.
      const q = path.join(d, 'Damaged');
      fs.mkdirSync(q, { recursive: true });
      for (const f of [n, n.replace(/\.json$/, '.data')]) {
        await fs.promises.rename(path.join(d, f), path.join(q, `${Date.now()}-${f}`)).catch(() => {});
      }
      damagedCount += 1;
    }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt);
}
async function get(kind, key) {
  const d = dirOf(kind);
  const k = safeKey(key);
  try {
    const meta = JSON.parse(await fs.promises.readFile(path.join(d, `${k}.json`), 'utf8'));
    const payload = await fs.promises.readFile(path.join(d, `${k}.data`), 'utf8');
    return { meta, payload };
  } catch { return null; }
}

// AutoRecover
export const saveRecovery = (id, meta, payload) => put('recover', id, meta, payload);
export const clearRecovery = (id) => remove('recover', id);
export const listRecovery = () => list('recover');
export const readRecovery = (id) => get('recover', id);

// Saves waiting for the server
export const savePending = (targetPath, meta, payload) => put('pending', pendingKey(targetPath), { ...meta, targetPath }, payload);
export const clearPending = (targetPath) => remove('pending', pendingKey(targetPath));
export const listPending = () => list('pending');
export const readPending = (targetPath) => get('pending', pendingKey(targetPath));
/** Mark a waiting save (e.g. status 'conflict' / 'missing' until the user chooses). */
export async function markPending(targetPath, patch) {
  const d = dirOf('pending');
  const f = path.join(d, `${safeKey(pendingKey(targetPath))}.json`);
  try {
    const meta = JSON.parse(await fs.promises.readFile(f, 'utf8'));
    await safeWriteFile(f, JSON.stringify({ ...meta, ...patch }));
  } catch { /* gone meanwhile */ }
}
/** Remove a waiting save only if it is still the one that was uploaded (not replaced by a newer save). */
export async function clearPendingIf(targetPath, savedAt) {
  const r = await get('pending', pendingKey(targetPath));
  if (r && r.meta.savedAt === savedAt) await remove('pending', pendingKey(targetPath));
}
