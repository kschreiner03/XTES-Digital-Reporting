// Safe project-file writes, shared by the main process (and unit tests).
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { Readable } from 'stream';
import { writeFile as atomicWriteFile } from 'atomically';

// ─── Safe file writes (local disk, OneDrive, network/server drives) ──────────
// The core write uses the open-source `atomically` library (MIT; the engine
// behind electron-store/conf): it writes a temp file next to the target,
// flushes it to disk, then renames it over the target in one step, retrying
// while OneDrive/antivirus/another app briefly has the file locked.
//
// Around it we add what it doesn't do:
//   - the data is passed as a stream, so Node keeps writing until every byte is down,
//   - an overall timeout, so a dead network share fails with a clear message
//     instead of hanging,
//   - the saved file's size is checked against what we meant to write,
//   - a refusal to silently create missing folders (a vanished server folder is an error),
//   - for exports only (PDF/zip, opt-in): a fallback for folders that allow editing files
//     but not creating new ones. Report files never use it: if the safe write can't be
//     done, the previous file is left untouched and the save fails with the reason,
//   - plain-English error messages,
//   - clean-up of temp files left behind by a crash,
//   - progress reports while writing (for the save status bar), and
//   - a read-back check: the saved file is read again and its SHA-256
//     checksum compared with what we meant to write.
// Writes to the same path are queued; if several pile up while one is running,
// only the newest is written (it contains all the edits).

let WRITE_TIMEOUT_MS = 45_000;       // whole save, including lock retries
let LOCK_RETRY_TIMEOUT_MS = 7_500;   // how long atomically keeps retrying a locked file
const STALE_TEMP_MS = 60 * 60 * 1000; // leftover .saving files older than this are removed
const CHUNK = 256 * 1024;              // write in pieces so progress can be reported

/** Tests only: shorten the timeouts/retries. */
function _setTestTimings({ timeoutMs, lockRetryMs } = {}) {
  if (timeoutMs) WRITE_TIMEOUT_MS = timeoutMs;
  if (lockRetryMs) LOCK_RETRY_TIMEOUT_MS = lockRetryMs;
}

const writeQueues = new Map(); // filePath -> { busy: boolean, next: { data, waiters: fn[] } | null }

class WriteTimeoutError extends Error {
  constructor(step) { super(`Timed out while ${step} — the drive or server isn't responding.`); this.code = 'ETIMEDOUT'; }
}

/** Big files take longer over a slow VPN: 45 s plus 2 s per MB. */
const timeoutFor = (bytes) => WRITE_TIMEOUT_MS + Math.ceil(bytes / 1_000_000) * 2_000 * (WRITE_TIMEOUT_MS / 45_000);

const withTimeout = (promise, step, controller, ms = WRITE_TIMEOUT_MS) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { controller?.abort(); reject(new WriteTimeoutError(step)); }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const friendlyWriteError = (err) => {
  switch (err && err.code) {
    case 'ETIMEDOUT': return err.message;
    case 'ENOENT': return 'The folder is not available — check the server/VPN connection or that the folder still exists.';
    case 'EACCES':
    case 'EPERM': return 'Permission denied, or the file is locked by another program (e.g. open on another computer).';
    case 'EBUSY': return 'The file is in use by another program.';
    case 'ENOSPC': return 'The drive is full.';
    case 'EROFS': return 'The drive is read-only.';
    case 'ENETUNREACH':
    case 'EHOSTUNREACH':
    case 'ECONNRESET':
    case 'EIO': return 'Lost connection to the drive or server while saving.';
    case 'EVERIFY': return err.message;
    case 'ENOCREATE': return err.message;
    default: return (err && err.message) || 'Unknown error while saving.';
  }
};

const exists = (p) => withTimeout(fs.promises.stat(p), 'checking the file').then(() => true, () => false);

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** Read the saved file back and compare it with what we meant to write. */
async function verifySaved(filePath, buf, expectedHash, ms) {
  const final = await withTimeout(fs.promises.stat(filePath), 'checking the saved file', null, ms);
  if (final.size !== buf.length) {
    throw Object.assign(new Error(`Saved file size doesn't match (${final.size} of ${buf.length} bytes).`), { code: 'EIO' });
  }
  const back = await withTimeout(fs.promises.readFile(filePath), 'checking the saved file', null, ms);
  if (sha256(back) !== expectedHash) {
    throw Object.assign(new Error("The saved file didn't match what was written (checksum mismatch). Your previous copy may still be there; save again."), { code: 'EVERIFY' });
  }
  return final;
}

/** Non-atomic fallback: write straight into the existing file, then verify it. */
async function writeInPlace(filePath, buf, started, hash, report, ms) {
  const controller = new AbortController();
  report(10, 'writing');
  await withTimeout(fs.promises.writeFile(filePath, buf, { signal: controller.signal, flush: true }), 'writing the file', controller, ms);
  report(88, 'verifying');
  const final = await verifySaved(filePath, buf, hash, ms);
  report(100, 'done');
  return { success: true, bytes: buf.length, mtimeMs: final.mtimeMs, ms: Date.now() - started, inPlace: true, verified: true, sha256: hash };
}

/** Remove temp files left behind by a crash mid-save (background, best effort). */
function cleanStaleTemps(filePath) {
  const dir = path.dirname(filePath);
  const prefix = path.basename(filePath) + '.';
  fs.promises.readdir(dir).then(names => Promise.all(names
    .filter(n => n.startsWith(prefix) && n.endsWith('.saving'))
    .map(async n => {
      const full = path.join(dir, n);
      const st = await fs.promises.stat(full);
      if (Date.now() - st.mtimeMs > STALE_TEMP_MS) await fs.promises.unlink(full);
    }))).catch(() => {});
}

const tempNameFor = (filePath) => path.join(path.dirname(filePath), `${path.basename(filePath)}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.saving`);

/**
 * @param {(p: { pct: number, phase: 'writing' | 'verifying' | 'done' }) => void} [onProgress]
 */
/**
 * @param {{ allowInPlace?: boolean }} [opts] allowInPlace: exports only (never reports).
 * A timed-out write may still finish later; the result then carries a non-enumerable
 * `settled` promise so callers (and the per-file queue) can wait for it to end before
 * starting a competing write.
 */
async function writeFileAtomic(filePath, data, onProgress, opts = {}) {
  const started = Date.now();
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  const hash = sha256(buf);
  const ms = timeoutFor(buf.length);
  const report = (pct, phase) => { try { onProgress?.({ pct, phase }); } catch { /* progress is best effort */ } };
  let tempCreated = false;
  let inFlight = null;
  try {
    // A missing folder means the server/VPN is down or the folder was moved: say so, don't recreate it.
    const dirOk = await withTimeout(fs.promises.stat(path.dirname(filePath)), 'reaching the folder').then(st => st.isDirectory(), () => false);
    if (!dirOk) throw Object.assign(new Error('Folder not found'), { code: 'ENOENT' });

    try {
      // Feed the data in chunks; each chunk pulled by the writer is reported
      // as progress (5–85%). Byte-mode stream so at most one chunk is read ahead.
      report(2, 'writing');
      function* chunks() {
        for (let i = 0; i < buf.length; i += CHUNK) {
          yield buf.subarray(i, i + CHUNK);
          report(5 + Math.round(80 * Math.min(1, (i + CHUNK) / Math.max(buf.length, 1))), 'writing');
        }
      }
      const stream = buf.length ? Readable.from(chunks(), { objectMode: false, highWaterMark: CHUNK }) : Readable.from([buf]);
      inFlight = atomicWriteFile(filePath, stream, {
        fsync: true,
        timeout: LOCK_RETRY_TIMEOUT_MS,
        tmpCreate: tempNameFor,
        tmpCreated: () => { tempCreated = true; },
      });
      await withTimeout(inFlight, 'saving the file', null, ms);
    } catch (err) {
      // Exports only: some server folders let people edit existing files but not create
      // new ones, so the temp file can't be made; write in place instead.
      if (opts.allowInPlace && !tempCreated && ['EACCES', 'EPERM'].includes(err.code) && await exists(filePath)) {
        return await writeInPlace(filePath, buf, started, hash, report, ms);
      }
      if (!tempCreated && ['EACCES', 'EPERM'].includes(err.code)) {
        err.message = 'This folder doesn’t allow creating files, so the report can’t be saved safely there. The previous file is unchanged. Save to another folder, or ask IT for permission to create files there.';
        err.code = 'ENOCREATE';
      }
      throw err;
    }
    report(88, 'verifying');
    const final = await verifySaved(filePath, buf, hash, ms);
    report(100, 'done');
    cleanStaleTemps(filePath);
    return { success: true, bytes: buf.length, mtimeMs: final.mtimeMs, ms: Date.now() - started, verified: true, sha256: hash };
  } catch (err) {
    // atomically removes its own temp file on failure; the existing file is left untouched.
    console.error(`Save to ${filePath} failed:`, err);
    const result = { success: false, error: friendlyWriteError(err), code: err && err.code };
    // Timed out: the write may still complete. Outcome unknown until it settles.
    if (err && err.code === 'ETIMEDOUT' && inFlight) {
      result.unknown = true;
      Object.defineProperty(result, 'settled', { value: inFlight.then(() => 'completed', () => 'failed'), enumerable: false });
    }
    return result;
  }
}

/** Queue writes per path; a write that arrives while another is waiting replaces it. */
function safeWriteFile(filePath, data, onProgress, opts = {}) {
  const key = path.resolve(filePath).toLowerCase();
  let q = writeQueues.get(key);
  if (!q) { q = { busy: false, next: null }; writeQueues.set(key, q); }
  return new Promise((resolve) => {
    if (q.next) { q.next.data = data; q.next.onProgress = onProgress; q.next.opts = opts; q.next.waiters.push(resolve); }
    else q.next = { data, onProgress, opts, waiters: [resolve] };
    const pump = async () => {
      if (q.busy || !q.next) return;
      q.busy = true;
      const job = q.next; q.next = null;
      const result = await writeFileAtomic(filePath, job.data, job.onProgress, job.opts);
      job.waiters.forEach(w => w(result));
      // A timed-out write may still land: don't start another write to this file until it has ended.
      if (result.settled) await Promise.race([result.settled, new Promise(r => setTimeout(r, 10 * 60_000))]);
      q.busy = false;
      if (q.next) pump(); else writeQueues.delete(key);
    };
    pump();
  });
}


// ─── Network drives (for "Saved to server" and for storing server paths) ─────
// UNC paths (\\server\share) are network paths. For drive letters, Windows is asked
// once which are mapped network drives (DriveType 4) and what share each points to,
// so a report moved to S:\Projects is remembered as \\server\share\Projects and
// still works on a laptop that maps the share to P:.
let networkDrives = null; // Promise<Map<'S:', '\\server\share'>>
function listNetworkDrives() {
  if (networkDrives) return networkDrives;
  networkDrives = new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(new Map());
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=4' | ForEach-Object { $_.DeviceID + '|' + $_.ProviderName }"],
      { timeout: 8000, windowsHide: true },
      (err, stdout) => {
        const map = new Map();
        if (!err) for (const line of String(stdout).split(/\r?\n/)) {
          const [dev, provider] = line.trim().split('|');
          if (dev) map.set(dev.toUpperCase(), (provider || '').trim());
        }
        resolve(map);
      });
  });
  return networkDrives;
}
/** Tests only: pretend these drive letters are mapped. */
function _setNetworkDrives(entries) { networkDrives = Promise.resolve(new Map(Object.entries(entries))); }
async function isNetworkPath(filePath) {
  if (!filePath) return false;
  if (/^[\\/]{2}[^\\/]/.test(filePath)) return true;
  const m = /^([a-z]:)/i.exec(filePath);
  if (!m) return false;
  return (await listNetworkDrives()).has(m[1].toUpperCase());
}
/** S:\Projects\a.dfr → \\server\share\Projects\a.dfr when S: is a mapped drive; otherwise unchanged. */
async function toUncPath(filePath) {
  const m = /^([a-z]:)(.*)$/i.exec(filePath || '');
  if (!m) return filePath;
  const provider = (await listNetworkDrives()).get(m[1].toUpperCase());
  return provider ? provider.replace(/[\\/]+$/, '') + m[2] : filePath;
}

export { safeWriteFile, writeFileAtomic, friendlyWriteError, isNetworkPath, toUncPath, _setNetworkDrives, _setTestTimings };
