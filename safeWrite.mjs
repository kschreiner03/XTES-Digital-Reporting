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
  const uncached = await needsUncachedRead(filePath);
  if (!uncached && final.size !== buf.length) {
    throw Object.assign(new Error(`Saved file size doesn't match (${final.size} of ${buf.length} bytes).`), { code: 'EIO' });
  }
  const back = await withTimeout(readFresh(filePath), 'checking the saved file', null, ms);
  if (sha256(back) !== expectedHash) {
    throw Object.assign(new Error("The saved file didn't match what was written (checksum mismatch). Your previous copy may still be there; save again."), { code: 'EVERIFY' });
  }
  return uncached ? { size: buf.length, mtimeMs: 0 } : final; // a cached time can't be relied on: compare contents next time
}

/**
 * macOS keeps its own copy of files on network shares in memory, and goes on using it after
 * another computer has changed the file, or when a write never fully reached the server. Both
 * were seen in testing: a colleague's save not noticed, and a damaged file "verified". So on a
 * Mac, anything that decides whether a server file is safe to replace, or was really saved, is
 * read from the server itself: dd with iflag=direct turns the cache off (F_NOCACHE), which
 * Node can't do. Elsewhere this is an ordinary read.
 */
const needsUncachedRead = async (filePath) => process.platform === 'darwin' && await isNetworkPath(filePath).catch(() => false);
async function readFresh(filePath) {
  if (!(await needsUncachedRead(filePath))) return fs.promises.readFile(filePath);
  return new Promise((resolve, reject) => {
    execFile('/bin/dd', [`if=${filePath}`, 'iflag=direct', 'bs=1m', 'status=none'], { encoding: 'buffer', maxBuffer: Infinity, env: { LC_ALL: 'C' } }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const why = String(stderr);
      if (/unknown (iflag|operand|status)/i.test(why)) return fs.promises.readFile(filePath).then(resolve, reject); // macOS too old for it
      const code = /No such file/i.test(why) ? 'ENOENT' : /Permission denied|not permitted/i.test(why) ? 'EACCES' : /timed out/i.test(why) ? 'ETIMEDOUT' : 'EIO';
      reject(Object.assign(new Error(why.trim() || err.message), { code }));
    });
  });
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
function cleanStaleTemps(filePath, olderThanMs = STALE_TEMP_MS) {
  const dir = path.dirname(filePath);
  const prefix = path.basename(filePath) + '.';
  return fs.promises.readdir(dir).then(names => Promise.all(names
    .filter(n => n.startsWith(prefix) && n.endsWith('.saving'))
    .map(async n => {
      const full = path.join(dir, n);
      const st = await fs.promises.stat(full);
      if (olderThanMs === 0 || Date.now() - st.mtimeMs > olderThanMs) await fs.promises.unlink(full);
    }))).catch(() => {});
}

// The name carries the start of the contents' checksum, so a temp file left by a crash can be
// told apart from a half-written one (see finishInterruptedReplace).
const tempNameFor = (filePath, hash) => path.join(path.dirname(filePath), `${path.basename(filePath)}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${hash.slice(0, 16)}.saving`);

/**
 * Replacing a file on a share isn't always one step: macOS deletes the old file, then renames
 * the new one into place. A crash or dropped connection in between leaves no file, only the
 * finished temp file. If `filePath` is missing and a complete temp file for it is there, put
 * it in place. Call with the server write lock held, so it can't be another computer's save
 * in progress. Returns the contents put in place, or null.
 */
async function finishInterruptedReplace(filePath) {
  const dir = path.dirname(filePath), prefix = path.basename(filePath) + '.';
  try {
    const found = [];
    const names = await fs.promises.readdir(dir);
    if (names.includes(path.basename(filePath))) return null; // it is there after all
    for (const n of names) {
      const m = n.startsWith(prefix) && /^\d+-(\d+)-[a-z0-9]+-([0-9a-f]{16})\.saving$/.exec(n.slice(prefix.length));
      if (m) found.push({ full: path.join(dir, n), at: Number(m[1]), hash: m[2] });
    }
    for (const t of found.sort((a, b) => b.at - a.at)) {
      const buf = await readFresh(t.full);
      if (sha256(buf).slice(0, 16) !== t.hash) continue; // half-written
      if (await exists(filePath)) return null;
      await fs.promises.rename(t.full, filePath);
      return buf;
    }
  } catch { /* folder not reachable: tried again at the next save */ }
  return null;
}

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
        tmpCreate: (p) => tempNameFor(p, hash),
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

/**
 * The key a path is recorded and looked up under. Windows and macOS file names ignore case,
 * and the same accented name can be spelled two ways in Unicode ("é" as one character, or
 * "e" + a combining accent; macOS often uses the second). Unicode NFC (UAX #15) makes them one.
 */
const pathKey = (p) => path.resolve(p).normalize('NFC').toLowerCase();

/** Queue writes per path; a write that arrives while another is waiting replaces it. */
function safeWriteFile(filePath, data, onProgress, opts = {}) {
  const key = pathKey(filePath);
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
// Which files are on the server, on every platform. Safety does NOT depend on this:
// every save runs the conflict check and the cross-computer write lock wherever the
// file is (serverLinks.checkedWrite). Recognising the server only adds the server-only
// behaviour: the "Saved to server" badges, the pause switch, missing-file protection
// and Move to server.
//
//  Windows: UNC paths (\\server\share) are network paths. For drive letters, Windows is
//           asked which are mapped network drives (DriveType 4) and what share each
//           points to, so a report moved to S:\Projects is remembered as
//           \\server\share\Projects and still works on a laptop that maps it to P:.
//  macOS:   shares are mounted under /Volumes; `mount` lists them with their type
//           (smbfs, afpfs, nfs, webdav) and source (//user@server/Share).
//  Linux:   /proc/mounts (cifs, smb3, nfs, nfs4).
// Shares get connected and disconnected while the app runs, so the list is refreshed
// once it is a minute old.
const NETWORK_FS = new Set(['smbfs', 'afpfs', 'nfs', 'nfs4', 'webdav', 'cifs', 'smb3']);
const DRIVES_TTL_MS = 60_000;
let networkDrives = null;  // Promise<Map<'S:' | '/Volumes/Projects', '\\server\share'>>
let drivesAt = 0;
let drivesFixed = false;   // tests: never refresh

/** `//user@server/Share` or `server:/export` → `\\server\Share` (the share's Windows name). */
function shareToUnc(source) {
  let m = /^\/\/(?:[^@/]*@)?([^/]+)\/(.+)$/.exec(source);           // smbfs / afpfs / cifs / webdav-style
  if (m) return `\\\\${m[1]}\\${decodeURIComponent(m[2]).replace(/\//g, '\\')}`;
  m = /^([^:/]+):\/?(.*)$/.exec(source);                              // nfs  server:/export
  if (m) return `\\\\${m[1]}\\${m[2].replace(/\//g, '\\')}`;
  return source;
}
/** Parse `mount` (macOS) output: "//kole@fs01/Projects on /Volumes/Projects (smbfs, nodev, …)". */
function parseMacMounts(text) {
  const map = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^(.+?) on (\/.+?) \(([^,)]+)/.exec(line.trim());
    if (m && NETWORK_FS.has(m[3].trim().toLowerCase())) map.set(m[2], shareToUnc(m[1]));
  }
  return map;
}
/** Parse /proc/mounts (Linux): "//fs01/Projects /mnt/projects cifs rw,… 0 0". Spaces are \040. */
function parseLinuxMounts(text) {
  const map = new Map();
  const un = (s) => s.replace(/\\040/g, ' ');
  for (const line of String(text).split(/\r?\n/)) {
    const [src, mnt, type] = line.trim().split(/\s+/);
    if (src && mnt && NETWORK_FS.has((type || '').toLowerCase())) map.set(un(mnt), shareToUnc(un(src)));
  }
  return map;
}
function listNetworkDrives() {
  if (networkDrives && (drivesFixed || Date.now() - drivesAt < DRIVES_TTL_MS)) return networkDrives;
  drivesAt = Date.now();
  const previous = networkDrives;
  const latest = new Promise((resolve) => {
    if (process.platform === 'win32') {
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
    } else if (process.platform === 'darwin') {
      execFile('/sbin/mount', [], { timeout: 8000 }, (err, stdout) => resolve(err ? new Map() : parseMacMounts(stdout)));
    } else {
      fs.promises.readFile('/proc/mounts', 'utf8').then(parseLinuxMounts, () => new Map()).then(resolve);
    }
  });
  // Starting PowerShell can take seconds: once there is a list, go on using it while the new one
  // is fetched, so a save never waits for it.
  if (process.platform === 'win32' && previous) {
    latest.then((map) => { if (!drivesFixed) networkDrives = Promise.resolve(map); });
    return previous;
  }
  networkDrives = latest;
  return networkDrives;
}
/** Tests only: pretend these drive letters / mount points are network shares. */
function _setNetworkDrives(entries) { networkDrives = Promise.resolve(new Map(Object.entries(entries))); drivesFixed = true; }

/** The network mount a POSIX path is on: { mount, unc } for the longest matching mount point, or null. */
function mountOf(filePath, drives) {
  let best = null;
  for (const [mnt, unc] of drives) {
    if (!mnt.startsWith('/')) continue;
    const root = mnt.replace(/\/+$/, '');
    if ((filePath === root || filePath.startsWith(root + '/')) && (!best || root.length > best.mount.length)) best = { mount: root, unc };
  }
  return best;
}

async function isNetworkPath(filePath) {
  if (!filePath) return false;
  if (/^[\\/]{2}[^\\/]/.test(filePath)) return true;
  const drives = await listNetworkDrives();
  const m = /^([a-z]:)/i.exec(filePath);
  if (m) return drives.has(m[1].toUpperCase());
  return filePath.startsWith('/') && !!mountOf(filePath, drives);
}
/**
 * S:\Projects\a.dfr → \\server\share\Projects\a.dfr when S: is a mapped drive; otherwise unchanged.
 * Only drive letters are converted: a UNC path can be opened on Windows, but not on a Mac,
 * so a Mac keeps its /Volumes path (use windowsPathOf for the share's Windows name).
 */
async function toUncPath(filePath) {
  const m = /^([a-z]:)(.*)$/i.exec(filePath || '');
  if (!m) return filePath;
  const provider = (await listNetworkDrives()).get(m[1].toUpperCase());
  return provider ? provider.replace(/[\\/]+$/, '') + m[2] : filePath;
}
/**
 * The top folder of the share `filePath` is on: \\server\Share, S:\ (mapped drive) or the
 * mount point (/Volumes/Share). null if the file isn't on a recognised share.
 */
async function shareRootOf(filePath) {
  if (!filePath) return null;
  const unc = /^([\\/]{2}[^\\/]+[\\/][^\\/]+)/.exec(filePath);
  if (unc) return unc[1];
  const drives = await listNetworkDrives();
  const m = /^([a-z]:)/i.exec(filePath);
  if (m) return drives.has(m[1].toUpperCase()) ? m[1].toUpperCase() + path.sep : null;
  return filePath.startsWith('/') ? (mountOf(filePath, drives)?.mount ?? null) : null;
}
/**
 * How Windows computers see this path: /Volumes/Projects/Site A/a.dfr → \\fs01\Projects\Site A\a.dfr.
 * Used to check names and path lengths against Windows' limits from a Mac. A local Mac path
 * (not on a share) has no Windows equivalent and is returned unchanged.
 */
async function windowsPathOf(filePath) {
  if (!filePath) return filePath;
  if (/^[a-z]:/i.test(filePath)) return toUncPath(filePath);
  if (/^[\\/]{2}[^\\/]/.test(filePath)) return filePath.replace(/\//g, '\\');
  const hit = mountOf(filePath, await listNetworkDrives());
  if (!hit) return filePath;
  return hit.unc.replace(/[\\/]+$/, '') + filePath.slice(hit.mount.length).replace(/\//g, '\\');
}

// ─── Names every computer can open ───────────────────────────────────────────
// A Mac (and Linux) can save names Windows can't open or even list properly. New report
// files are checked against Windows' rules on every platform, so a report saved on any
// computer opens on all of them.
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$)/i;
const MAX_WINDOWS_PATH = 259; // MAX_PATH (260) minus the terminating NUL
/**
 * Why `name` (a file name, not a path) can't be used on Windows, or null if it can.
 */
function windowsNameProblem(name) {
  if (!name || !name.trim()) return 'The file name is empty.';
  if (/[<>:"/\\|?*]/.test(name)) return 'The file name has characters Windows doesn’t allow (< > : " / \\ | ? *). Rename it and save again.';
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(name)) return 'The file name has hidden control characters. Rename it and save again.';
  if (/[ .]$/.test(name)) return 'Windows can’t open a file whose name ends in a space or a full stop. Rename it and save again.';
  if (WINDOWS_RESERVED.test(name)) return `“${name}” is a name Windows reserves. Pick another name.`;
  if (name.length > 255) return 'The file name is too long. Shorten it and save again.';
  return null;
}
/**
 * For a new report file: why it couldn't be opened on a Windows computer, or null.
 * Checks the file name, and for files on a share the full path as Windows sees it.
 */
async function portablePathProblem(filePath) {
  const nameProblem = windowsNameProblem(path.basename(filePath || ''));
  if (nameProblem) return nameProblem;
  if (await isNetworkPath(filePath).catch(() => false)) {
    const win = await windowsPathOf(filePath);
    if (win.length > MAX_WINDOWS_PATH) return 'That folder path is too long for Windows computers to open. Pick a folder nearer the top of the share, or shorten the file name.';
  }
  return null;
}
/** A macOS AppleDouble helper ("._name"), left next to files on shares: never a report. */
const isMacHelperFile = (filePath) => /(^|[\\/])\._[^\\/]*$/.test(filePath || '');

export {
  safeWriteFile, writeFileAtomic, readFresh, needsUncachedRead, finishInterruptedReplace, cleanStaleTemps, friendlyWriteError, isNetworkPath, toUncPath, windowsPathOf, pathKey, shareRootOf,
  windowsNameProblem, portablePathProblem, isMacHelperFile, parseMacMounts, parseLinuxMounts,
  _setNetworkDrives, _setTestTimings,
};
