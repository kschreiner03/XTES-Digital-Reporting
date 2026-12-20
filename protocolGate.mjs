// Save-protocol version gate for shared server folders.
//
// Every computer writing to the same share must follow the same save protocol (write lock,
// conflict check, version history). An app that follows an older protocol would skip steps
// the others rely on. Like SQLite's file-format version numbers, the share carries the lowest
// protocol number allowed to write to it, in a small file at the top of the share:
//
//   \\server\Share\.xtes-save-protocol.json   (S:\ on a mapped drive, /Volumes/Share on a Mac)
//   { "minimumProtocol": 2, "setBy": "1.1.7-beta", "note": "…" }
//
//  - No file yet: the first app that writes stamps its own protocol number (best effort: if
//    the top of the share is read-only, nothing is stamped and saving continues).
//  - The file's number is higher than this app's: every server write stops and the user is
//    told to update. Saves are kept on this computer (the normal "waiting for the server" path).
//  - The file's number is lower than this app's: this app raises it. SAVE_PROTOCOL is only
//    raised for a change older apps would break, so compatible older apps keep working,
//    and an incompatible newer app shuts the older ones out the first time it writes.
//
// Limit: an app older than this gate (1.1.6 and earlier) doesn't read the file. Those are
// retired by updating every computer; see docs/saving/.
import fs from 'fs';
import path from 'path';
import { shareRootOf, safeWriteFile } from './safeWrite.mjs';

/** This app's save protocol. Raise only for a change older apps can't safely work alongside. */
export const SAVE_PROTOCOL = 2;
export const GATE_FILE = '.xtes-save-protocol.json';
const CACHE_MS = 5 * 60_000;
const cache = new Map(); // share root -> { at, result: Promise<{ ok, required? }> }
let appVersion = 'unknown';

/** Call once at startup with app.getVersion(). */
export function initProtocolGate(version) { appVersion = version || 'unknown'; }
/** Tests only. */
export function _clearGateCache() { cache.clear(); }

const stampBody = () => JSON.stringify({ minimumProtocol: SAVE_PROTOCOL, setBy: appVersion, setAt: new Date().toISOString(),
  note: 'X-TES Digital Reporting: the lowest save-protocol version allowed to save reports in this shared folder. Do not delete or edit.' }, null, 1);

async function checkRoot(root) {
  const file = path.join(root, GATE_FILE);
  let raw = null;
  try { raw = await fs.promises.readFile(file, 'utf8'); }
  catch (e) {
    if (e.code !== 'ENOENT') return { ok: true, unreadable: true }; // can't tell: the other checks still apply
  }
  if (raw == null) {
    // Stamp the share with this protocol (exclusive create: two first writers can't clash).
    await fs.promises.writeFile(file, stampBody(), { flag: 'wx' }).catch(() => {});
    return { ok: true };
  }
  let required;
  try { required = Number(JSON.parse(raw).minimumProtocol); } catch { return { ok: true, unreadable: true }; }
  if (!Number.isFinite(required)) return { ok: true, unreadable: true };
  if (required > SAVE_PROTOCOL) return { ok: false, required };
  if (required < SAVE_PROTOCOL) await safeWriteFile(file, stampBody()).catch(() => {});
  return { ok: true };
}

/**
 * May this app write to `filePath`? Files not on a recognised share always may.
 * Returns { ok: true } or { ok: false, error } (the user must update the app).
 */
export async function checkProtocol(filePath) {
  const root = await shareRootOf(filePath).catch(() => null);
  if (!root) return { ok: true };
  const hit = cache.get(root);
  let result;
  if (hit && Date.now() - hit.at < CACHE_MS) result = await hit.result;
  else {
    const p = checkRoot(root);
    cache.set(root, { at: Date.now(), result: p });
    result = await p;
  }
  if (result.ok) return { ok: true };
  return { ok: false, error: 'This shared folder needs a newer version of X-TES Digital Reporting. Restart the app to install the update, or ask for the latest version (the beta doesn’t update itself). Your changes are kept on this computer and go to the server once the app is updated.' };
}
