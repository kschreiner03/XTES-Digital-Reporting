"use strict";
const fs$2 = require("fs");
const path$2 = require("path");
const crypto = require("crypto");
const child_process = require("child_process");
const stream = require("stream");
const node_events = require("node:events");
const fs$1 = require("node:fs");
const path$1 = require("node:path");
const node_stream = require("node:stream");
const node_util = require("node:util");
const process$1 = require("node:process");
const os$1 = require("os");
const attemptifyAsync = (fn, options) => {
  const { onError } = options;
  return function attemptified(...args) {
    return fn.apply(void 0, args).catch(onError);
  };
};
const attemptifySync = (fn, options) => {
  const { onError } = options;
  return function attemptified(...args) {
    try {
      return fn.apply(void 0, args);
    } catch (error) {
      return onError(error);
    }
  };
};
const RETRY_INTERVAL = 250;
const retryifyAsync = (fn, options) => {
  const { isRetriable } = options;
  return function retryified(options2) {
    const { timeout: timeout2 } = options2;
    const interval = options2.interval ?? RETRY_INTERVAL;
    const timestamp = Date.now() + timeout2;
    return function attempt(...args) {
      return fn.apply(void 0, args).catch((error) => {
        if (!isRetriable(error))
          throw error;
        if (Date.now() >= timestamp)
          throw error;
        const delay = Math.round(interval * Math.random());
        if (delay > 0) {
          const delayPromise = new Promise((resolve) => setTimeout(resolve, delay));
          return delayPromise.then(() => attempt.apply(void 0, args));
        } else {
          return attempt.apply(void 0, args);
        }
      });
    };
  };
};
const retryifySync = (fn, options) => {
  const { isRetriable } = options;
  return function retryified(options2) {
    const { timeout: timeout2 } = options2;
    const timestamp = Date.now() + timeout2;
    return function attempt(...args) {
      while (true) {
        try {
          return fn.apply(void 0, args);
        } catch (error) {
          if (!isRetriable(error))
            throw error;
          if (Date.now() >= timestamp)
            throw error;
          continue;
        }
      }
    };
  };
};
const Handlers = {
  /* API */
  isChangeErrorOk: (error) => {
    if (!Handlers.isNodeError(error))
      return false;
    const { code } = error;
    if (code === "ENOSYS")
      return true;
    if (!IS_USER_ROOT && (code === "EINVAL" || code === "EPERM"))
      return true;
    return false;
  },
  isNodeError: (error) => {
    return error instanceof Error;
  },
  isRetriableError: (error) => {
    if (!Handlers.isNodeError(error))
      return false;
    const { code } = error;
    if (code === "EMFILE" || code === "ENFILE" || code === "EAGAIN" || code === "EBUSY" || code === "EACCESS" || code === "EACCES" || code === "EACCS" || code === "EPERM")
      return true;
    return false;
  },
  onChangeError: (error) => {
    if (!Handlers.isNodeError(error))
      throw error;
    if (Handlers.isChangeErrorOk(error))
      return;
    throw error;
  }
};
const ATTEMPTIFY_CHANGE_ERROR_OPTIONS = {
  onError: Handlers.onChangeError
};
const ATTEMPTIFY_NOOP_OPTIONS = {
  onError: () => void 0
};
const IS_USER_ROOT = process$1.getuid ? !process$1.getuid() : false;
const RETRYIFY_OPTIONS = {
  isRetriable: Handlers.isRetriableError
};
const FS = {
  attempt: {
    /* ASYNC */
    chmod: attemptifyAsync(node_util.promisify(fs$1.chmod), ATTEMPTIFY_CHANGE_ERROR_OPTIONS),
    chown: attemptifyAsync(node_util.promisify(fs$1.chown), ATTEMPTIFY_CHANGE_ERROR_OPTIONS),
    close: attemptifyAsync(node_util.promisify(fs$1.close), ATTEMPTIFY_NOOP_OPTIONS),
    fsync: attemptifyAsync(node_util.promisify(fs$1.fsync), ATTEMPTIFY_NOOP_OPTIONS),
    mkdir: attemptifyAsync(node_util.promisify(fs$1.mkdir), ATTEMPTIFY_NOOP_OPTIONS),
    realpath: attemptifyAsync(node_util.promisify(fs$1.realpath), ATTEMPTIFY_NOOP_OPTIONS),
    stat: attemptifyAsync(node_util.promisify(fs$1.stat), ATTEMPTIFY_NOOP_OPTIONS),
    unlink: attemptifyAsync(node_util.promisify(fs$1.unlink), ATTEMPTIFY_NOOP_OPTIONS),
    /* SYNC */
    chmodSync: attemptifySync(fs$1.chmodSync, ATTEMPTIFY_CHANGE_ERROR_OPTIONS),
    chownSync: attemptifySync(fs$1.chownSync, ATTEMPTIFY_CHANGE_ERROR_OPTIONS),
    closeSync: attemptifySync(fs$1.closeSync, ATTEMPTIFY_NOOP_OPTIONS),
    existsSync: attemptifySync(fs$1.existsSync, ATTEMPTIFY_NOOP_OPTIONS),
    fsyncSync: attemptifySync(fs$1.fsync, ATTEMPTIFY_NOOP_OPTIONS),
    mkdirSync: attemptifySync(fs$1.mkdirSync, ATTEMPTIFY_NOOP_OPTIONS),
    realpathSync: attemptifySync(fs$1.realpathSync, ATTEMPTIFY_NOOP_OPTIONS),
    statSync: attemptifySync(fs$1.statSync, ATTEMPTIFY_NOOP_OPTIONS),
    unlinkSync: attemptifySync(fs$1.unlinkSync, ATTEMPTIFY_NOOP_OPTIONS)
  },
  retry: {
    /* ASYNC */
    close: retryifyAsync(node_util.promisify(fs$1.close), RETRYIFY_OPTIONS),
    fsync: retryifyAsync(node_util.promisify(fs$1.fsync), RETRYIFY_OPTIONS),
    open: retryifyAsync(node_util.promisify(fs$1.open), RETRYIFY_OPTIONS),
    readFile: retryifyAsync(node_util.promisify(fs$1.readFile), RETRYIFY_OPTIONS),
    rename: retryifyAsync(node_util.promisify(fs$1.rename), RETRYIFY_OPTIONS),
    stat: retryifyAsync(node_util.promisify(fs$1.stat), RETRYIFY_OPTIONS),
    write: retryifyAsync(node_util.promisify(fs$1.write), RETRYIFY_OPTIONS),
    writeFile: retryifyAsync(node_util.promisify(fs$1.writeFile), RETRYIFY_OPTIONS),
    /* SYNC */
    closeSync: retryifySync(fs$1.closeSync, RETRYIFY_OPTIONS),
    fsyncSync: retryifySync(fs$1.fsyncSync, RETRYIFY_OPTIONS),
    openSync: retryifySync(fs$1.openSync, RETRYIFY_OPTIONS),
    readFileSync: retryifySync(fs$1.readFileSync, RETRYIFY_OPTIONS),
    renameSync: retryifySync(fs$1.renameSync, RETRYIFY_OPTIONS),
    statSync: retryifySync(fs$1.statSync, RETRYIFY_OPTIONS),
    writeSync: retryifySync(fs$1.writeSync, RETRYIFY_OPTIONS),
    writeFileSync: retryifySync(fs$1.writeFileSync, RETRYIFY_OPTIONS)
  }
};
const DEFAULT_ENCODING = "utf8";
const DEFAULT_FILE_MODE = 438;
const DEFAULT_FOLDER_MODE = 511;
const DEFAULT_WRITE_OPTIONS = {};
const DEFAULT_USER_UID = process$1.geteuid ? process$1.geteuid() : -1;
const DEFAULT_USER_GID = process$1.getegid ? process$1.getegid() : -1;
const DEFAULT_INTERVAL_ASYNC = 200;
const DEFAULT_TIMEOUT_ASYNC = 7500;
const IS_POSIX = !!process$1.getuid;
process$1.getuid ? !process$1.getuid() : false;
const LIMIT_BASENAME_LENGTH = 128;
const isException = (value) => {
  return value instanceof Error && "code" in value;
};
const isFunction = (value) => {
  return typeof value === "function";
};
const isString = (value) => {
  return typeof value === "string";
};
const isUndefined = (value) => {
  return value === void 0;
};
const Queues = {};
const Scheduler = {
  /* API */
  next: (id) => {
    const queue = Queues[id];
    if (!queue)
      return;
    queue.shift();
    const job = queue[0];
    if (job) {
      job(() => Scheduler.next(id));
    } else {
      delete Queues[id];
    }
  },
  schedule: (id) => {
    return new Promise((resolve) => {
      let queue = Queues[id];
      if (!queue)
        queue = Queues[id] = [];
      queue.push(resolve);
      if (queue.length > 1)
        return;
      resolve(() => Scheduler.next(id));
    });
  }
};
const IS_LINUX = process$1.platform === "linux";
const IS_WINDOWS = process$1.platform === "win32";
const Signals = ["SIGHUP", "SIGINT", "SIGTERM"];
if (!IS_WINDOWS) {
  Signals.push("SIGALRM", "SIGABRT", "SIGVTALRM", "SIGXCPU", "SIGXFSZ", "SIGUSR2", "SIGTRAP", "SIGSYS", "SIGQUIT", "SIGIOT");
}
if (IS_LINUX) {
  Signals.push("SIGIO", "SIGPOLL", "SIGPWR", "SIGSTKFLT");
}
let Interceptor$1 = class Interceptor {
  /* CONSTRUCTOR */
  constructor() {
    this.callbacks = /* @__PURE__ */ new Set();
    this.exited = false;
    this.exit = (signal) => {
      if (this.exited)
        return;
      this.exited = true;
      for (const callback of this.callbacks) {
        callback();
      }
      if (signal) {
        if (IS_WINDOWS && (signal !== "SIGINT" && signal !== "SIGTERM" && signal !== "SIGKILL")) {
          process$1.kill(process$1.pid, "SIGTERM");
        } else {
          process$1.kill(process$1.pid, signal);
        }
      }
    };
    this.hook = () => {
      process$1.once("exit", () => this.exit());
      for (const signal of Signals) {
        try {
          process$1.once(signal, () => this.exit(signal));
        } catch {
        }
      }
    };
    this.register = (callback) => {
      this.callbacks.add(callback);
      return () => {
        this.callbacks.delete(callback);
      };
    };
    this.hook();
  }
};
const Interceptor2 = new Interceptor$1();
const whenExit = Interceptor2.register;
const Temp = {
  /* VARIABLES */
  store: {},
  // filePath => purge
  /* API */
  create: (filePath) => {
    const randomness = `000000${Math.floor(Math.random() * 16777215).toString(16)}`.slice(-6);
    const timestamp = Date.now().toString().slice(-10);
    const prefix = "tmp-";
    const suffix = `.${prefix}${timestamp}${randomness}`;
    const tempPath = `${filePath}${suffix}`;
    return tempPath;
  },
  get: (filePath, creator, purge = true) => {
    const tempPath = Temp.truncate(creator(filePath));
    if (tempPath in Temp.store)
      return Temp.get(filePath, creator, purge);
    Temp.store[tempPath] = purge;
    const disposer = () => delete Temp.store[tempPath];
    return [tempPath, disposer];
  },
  purge: (filePath) => {
    if (!Temp.store[filePath])
      return;
    delete Temp.store[filePath];
    FS.attempt.unlink(filePath);
  },
  purgeSync: (filePath) => {
    if (!Temp.store[filePath])
      return;
    delete Temp.store[filePath];
    FS.attempt.unlinkSync(filePath);
  },
  purgeSyncAll: () => {
    for (const filePath in Temp.store) {
      Temp.purgeSync(filePath);
    }
  },
  truncate: (filePath) => {
    const basename = path$1.basename(filePath);
    if (basename.length <= LIMIT_BASENAME_LENGTH)
      return filePath;
    const truncable = /^(\.?)(.*?)((?:\.[^.]+)?(?:\.tmp-\d{10}[a-f0-9]{6})?)$/.exec(basename);
    if (!truncable)
      return filePath;
    const truncationLength = basename.length - LIMIT_BASENAME_LENGTH;
    return `${filePath.slice(0, -basename.length)}${truncable[1]}${truncable[2].slice(0, -truncationLength)}${truncable[3]}`;
  }
};
whenExit(Temp.purgeSyncAll);
function writeFile(filePath, data, options, callback) {
  if (isFunction(options))
    return writeFile(filePath, data, DEFAULT_WRITE_OPTIONS, options);
  const promise = writeFileAsync(filePath, data, options);
  if (callback)
    promise.then(callback, callback);
  return promise;
}
async function writeFileAsync(filePath, data, options = DEFAULT_WRITE_OPTIONS) {
  if (isString(options))
    return writeFileAsync(filePath, data, { encoding: options });
  const timeout2 = options.timeout ?? DEFAULT_TIMEOUT_ASYNC;
  const retryOptions = { timeout: timeout2, interval: DEFAULT_INTERVAL_ASYNC };
  let schedulerCustomDisposer = null;
  let schedulerDisposer = null;
  let tempDisposer = null;
  let tempPath = null;
  let fd = null;
  try {
    if (options.schedule)
      schedulerCustomDisposer = await options.schedule(filePath);
    schedulerDisposer = await Scheduler.schedule(filePath);
    const filePathReal = await FS.attempt.realpath(filePath);
    const filePathExists = !!filePathReal;
    filePath = filePathReal || filePath;
    [tempPath, tempDisposer] = Temp.get(filePath, options.tmpCreate || Temp.create, !(options.tmpPurge === false));
    const useStatChown = IS_POSIX && isUndefined(options.chown);
    const useStatMode = isUndefined(options.mode);
    if (filePathExists && (useStatChown || useStatMode)) {
      const stats = await FS.attempt.stat(filePath);
      if (stats) {
        options = { ...options };
        if (useStatChown) {
          options.chown = { uid: stats.uid, gid: stats.gid };
        }
        if (useStatMode) {
          options.mode = stats.mode;
        }
      }
    }
    if (!filePathExists) {
      const parentPath = path$1.dirname(filePath);
      await FS.attempt.mkdir(parentPath, {
        mode: DEFAULT_FOLDER_MODE,
        recursive: true
      });
    }
    fd = await FS.retry.open(retryOptions)(tempPath, "w", options.mode || DEFAULT_FILE_MODE);
    if (options.tmpCreated) {
      options.tmpCreated(tempPath);
    }
    if (isString(data)) {
      await FS.retry.write(retryOptions)(fd, data, 0, options.encoding || DEFAULT_ENCODING);
    } else if (data instanceof node_stream.Readable) {
      const writeStream = fs$1.createWriteStream(tempPath, { fd, autoClose: false });
      const finishPromise = node_events.once(writeStream, "finish");
      data.pipe(writeStream);
      await finishPromise;
    } else if (!isUndefined(data)) {
      await FS.retry.write(retryOptions)(fd, data, 0, data.length, 0);
    }
    if (options.fsync !== false) {
      if (options.fsyncWait !== false) {
        await FS.retry.fsync(retryOptions)(fd);
      } else {
        FS.attempt.fsync(fd);
      }
    }
    await FS.retry.close(retryOptions)(fd);
    fd = null;
    if (options.chown && (options.chown.uid !== DEFAULT_USER_UID || options.chown.gid !== DEFAULT_USER_GID)) {
      await FS.attempt.chown(tempPath, options.chown.uid, options.chown.gid);
    }
    if (options.mode && options.mode !== DEFAULT_FILE_MODE) {
      await FS.attempt.chmod(tempPath, options.mode);
    }
    try {
      await FS.retry.rename(retryOptions)(tempPath, filePath);
    } catch (error) {
      if (!isException(error))
        throw error;
      if (error.code !== "ENAMETOOLONG")
        throw error;
      await FS.retry.rename(retryOptions)(tempPath, Temp.truncate(filePath));
    }
    tempDisposer();
    tempPath = null;
  } finally {
    if (fd)
      await FS.attempt.close(fd);
    if (tempPath)
      Temp.purge(tempPath);
    if (schedulerCustomDisposer)
      schedulerCustomDisposer();
    if (schedulerDisposer)
      schedulerDisposer();
  }
}
let WRITE_TIMEOUT_MS = 45e3;
let LOCK_RETRY_TIMEOUT_MS = 7500;
const STALE_TEMP_MS = 60 * 60 * 1e3;
const CHUNK = 256 * 1024;
const writeQueues = /* @__PURE__ */ new Map();
class WriteTimeoutError extends Error {
  constructor(step) {
    super(`Timed out while ${step} — the drive or server isn't responding.`);
    this.code = "ETIMEDOUT";
  }
}
const timeoutFor = (bytes) => WRITE_TIMEOUT_MS + Math.ceil(bytes / 1e6) * 2e3 * (WRITE_TIMEOUT_MS / 45e3);
const withTimeout = (promise, step, controller, ms = WRITE_TIMEOUT_MS) => {
  let timer2;
  const timeout2 = new Promise((_, reject) => {
    timer2 = setTimeout(() => {
      controller?.abort();
      reject(new WriteTimeoutError(step));
    }, ms);
  });
  return Promise.race([promise, timeout2]).finally(() => clearTimeout(timer2));
};
const friendlyWriteError = (err) => {
  switch (err && err.code) {
    case "ETIMEDOUT":
      return err.message;
    case "ENOENT":
      return "The folder is not available — check the server/VPN connection or that the folder still exists.";
    case "EACCES":
    case "EPERM":
      return "Permission denied, or the file is locked by another program (e.g. open on another computer).";
    case "EBUSY":
      return "The file is in use by another program.";
    case "ENOSPC":
      return "The drive is full.";
    case "EROFS":
      return "The drive is read-only.";
    case "ENETUNREACH":
    case "EHOSTUNREACH":
    case "ECONNRESET":
    case "EIO":
      return "Lost connection to the drive or server while saving.";
    case "EVERIFY":
      return err.message;
    case "ENOCREATE":
      return err.message;
    default:
      return err && err.message || "Unknown error while saving.";
  }
};
const exists = (p) => withTimeout(fs$2.promises.stat(p), "checking the file").then(() => true, () => false);
const sha256$2 = (b) => crypto.createHash("sha256").update(b).digest("hex");
async function verifySaved(filePath, buf, expectedHash, ms) {
  const final = await withTimeout(fs$2.promises.stat(filePath), "checking the saved file", null, ms);
  if (final.size !== buf.length) {
    throw Object.assign(new Error(`Saved file size doesn't match (${final.size} of ${buf.length} bytes).`), { code: "EIO" });
  }
  const back = await withTimeout(fs$2.promises.readFile(filePath), "checking the saved file", null, ms);
  if (sha256$2(back) !== expectedHash) {
    throw Object.assign(new Error("The saved file didn't match what was written (checksum mismatch). Your previous copy may still be there; save again."), { code: "EVERIFY" });
  }
  return final;
}
async function writeInPlace(filePath, buf, started, hash, report, ms) {
  const controller = new AbortController();
  report(10, "writing");
  await withTimeout(fs$2.promises.writeFile(filePath, buf, { signal: controller.signal, flush: true }), "writing the file", controller, ms);
  report(88, "verifying");
  const final = await verifySaved(filePath, buf, hash, ms);
  report(100, "done");
  return { success: true, bytes: buf.length, mtimeMs: final.mtimeMs, ms: Date.now() - started, inPlace: true, verified: true, sha256: hash };
}
function cleanStaleTemps(filePath) {
  const dir = path$2.dirname(filePath);
  const prefix = path$2.basename(filePath) + ".";
  fs$2.promises.readdir(dir).then((names) => Promise.all(names.filter((n) => n.startsWith(prefix) && n.endsWith(".saving")).map(async (n) => {
    const full = path$2.join(dir, n);
    const st = await fs$2.promises.stat(full);
    if (Date.now() - st.mtimeMs > STALE_TEMP_MS) await fs$2.promises.unlink(full);
  }))).catch(() => {
  });
}
const tempNameFor = (filePath) => path$2.join(path$2.dirname(filePath), `${path$2.basename(filePath)}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.saving`);
async function writeFileAtomic(filePath, data, onProgress, opts = {}) {
  const started = Date.now();
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  const hash = sha256$2(buf);
  const ms = timeoutFor(buf.length);
  const report = (pct, phase) => {
    try {
      onProgress?.({ pct, phase });
    } catch {
    }
  };
  let tempCreated = false;
  let inFlight = null;
  try {
    const dirOk = await withTimeout(fs$2.promises.stat(path$2.dirname(filePath)), "reaching the folder").then((st) => st.isDirectory(), () => false);
    if (!dirOk) throw Object.assign(new Error("Folder not found"), { code: "ENOENT" });
    try {
      report(2, "writing");
      function* chunks() {
        for (let i = 0; i < buf.length; i += CHUNK) {
          yield buf.subarray(i, i + CHUNK);
          report(5 + Math.round(80 * Math.min(1, (i + CHUNK) / Math.max(buf.length, 1))), "writing");
        }
      }
      const stream$1 = buf.length ? stream.Readable.from(chunks(), { objectMode: false, highWaterMark: CHUNK }) : stream.Readable.from([buf]);
      inFlight = writeFile(filePath, stream$1, {
        fsync: true,
        timeout: LOCK_RETRY_TIMEOUT_MS,
        tmpCreate: tempNameFor,
        tmpCreated: () => {
          tempCreated = true;
        }
      });
      await withTimeout(inFlight, "saving the file", null, ms);
    } catch (err) {
      if (opts.allowInPlace && !tempCreated && ["EACCES", "EPERM"].includes(err.code) && await exists(filePath)) {
        return await writeInPlace(filePath, buf, started, hash, report, ms);
      }
      if (!tempCreated && ["EACCES", "EPERM"].includes(err.code)) {
        err.message = "This folder doesn’t allow creating files, so the report can’t be saved safely there. The previous file is unchanged. Save to another folder, or ask IT for permission to create files there.";
        err.code = "ENOCREATE";
      }
      throw err;
    }
    report(88, "verifying");
    const final = await verifySaved(filePath, buf, hash, ms);
    report(100, "done");
    cleanStaleTemps(filePath);
    return { success: true, bytes: buf.length, mtimeMs: final.mtimeMs, ms: Date.now() - started, verified: true, sha256: hash };
  } catch (err) {
    console.error(`Save to ${filePath} failed:`, err);
    const result = { success: false, error: friendlyWriteError(err), code: err && err.code };
    if (err && err.code === "ETIMEDOUT" && inFlight) {
      result.unknown = true;
      Object.defineProperty(result, "settled", { value: inFlight.then(() => "completed", () => "failed"), enumerable: false });
    }
    return result;
  }
}
function safeWriteFile(filePath, data, onProgress, opts = {}) {
  const key = path$2.resolve(filePath).toLowerCase();
  let q = writeQueues.get(key);
  if (!q) {
    q = { busy: false, next: null };
    writeQueues.set(key, q);
  }
  return new Promise((resolve) => {
    if (q.next) {
      q.next.data = data;
      q.next.onProgress = onProgress;
      q.next.opts = opts;
      q.next.waiters.push(resolve);
    } else q.next = { data, onProgress, opts, waiters: [resolve] };
    const pump = async () => {
      if (q.busy || !q.next) return;
      q.busy = true;
      const job = q.next;
      q.next = null;
      const result = await writeFileAtomic(filePath, job.data, job.onProgress, job.opts);
      job.waiters.forEach((w) => w(result));
      if (result.settled) await Promise.race([result.settled, new Promise((r) => setTimeout(r, 10 * 6e4))]);
      q.busy = false;
      if (q.next) pump();
      else writeQueues.delete(key);
    };
    pump();
  });
}
let networkDrives = null;
function listNetworkDrives() {
  if (networkDrives) return networkDrives;
  networkDrives = new Promise((resolve) => {
    if (process.platform !== "win32") return resolve(/* @__PURE__ */ new Map());
    child_process.execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=4' | ForEach-Object { $_.DeviceID + '|' + $_.ProviderName }"
      ],
      { timeout: 8e3, windowsHide: true },
      (err, stdout) => {
        const map = /* @__PURE__ */ new Map();
        if (!err) for (const line of String(stdout).split(/\r?\n/)) {
          const [dev, provider] = line.trim().split("|");
          if (dev) map.set(dev.toUpperCase(), (provider || "").trim());
        }
        resolve(map);
      }
    );
  });
  return networkDrives;
}
async function isNetworkPath(filePath) {
  if (!filePath) return false;
  if (/^[\\/]{2}[^\\/]/.test(filePath)) return true;
  const m = /^([a-z]:)/i.exec(filePath);
  if (!m) return false;
  return (await listNetworkDrives()).has(m[1].toUpperCase());
}
async function toUncPath(filePath) {
  const m = /^([a-z]:)(.*)$/i.exec(filePath || "");
  if (!m) return filePath;
  const provider = (await listNetworkDrives()).get(m[1].toUpperCase());
  return provider ? provider.replace(/[\\/]+$/, "") + m[2] : filePath;
}
let baseDir$1 = null;
function initRecoveryStore(userDataDir) {
  baseDir$1 = userDataDir;
}
const dirOf = (kind) => {
  if (!baseDir$1) throw new Error("Recovery store not initialised");
  const d = path$2.join(baseDir$1, kind === "recover" ? "AutoRecover" : "PendingSaves");
  fs$2.mkdirSync(d, { recursive: true });
  return d;
};
const safeKey = (k) => String(k).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
const pendingKey = (targetPath) => crypto.createHash("sha1").update(path$2.resolve(targetPath).toLowerCase()).digest("hex");
async function put(kind, key, meta, payload) {
  let d;
  try {
    d = dirOf(kind);
  } catch (err) {
    return { success: false, error: `Can’t use the app’s data folder on this PC (${err.code || err.message}).` };
  }
  const k = safeKey(key);
  const data = await safeWriteFile(path$2.join(d, `${k}.data`), payload);
  if (!data.success) return data;
  const savedAt = Date.now();
  const r = await safeWriteFile(path$2.join(d, `${k}.json`), JSON.stringify({ ...meta, format: 1, key: k, savedAt, bytes: Buffer.byteLength(payload) }));
  return { ...r, savedAt };
}
async function remove(kind, key) {
  const d = dirOf(kind);
  const k = safeKey(key);
  await Promise.all(["json", "data"].map((ext) => fs$2.promises.unlink(path$2.join(d, `${k}.${ext}`)).catch(() => {
  })));
  return { success: true };
}
let damagedCount = 0;
const damagedRecords = () => damagedCount;
async function list(kind) {
  const d = dirOf(kind);
  const names = (await fs$2.promises.readdir(d)).filter((n) => n.endsWith(".json"));
  const out = [];
  for (const n of names) {
    try {
      const meta = JSON.parse(await fs$2.promises.readFile(path$2.join(d, n), "utf8"));
      if (fs$2.existsSync(path$2.join(d, n.replace(/\.json$/, ".data")))) out.push(meta);
    } catch {
      const q = path$2.join(d, "Damaged");
      fs$2.mkdirSync(q, { recursive: true });
      for (const f of [n, n.replace(/\.json$/, ".data")]) {
        await fs$2.promises.rename(path$2.join(d, f), path$2.join(q, `${Date.now()}-${f}`)).catch(() => {
        });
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
    const meta = JSON.parse(await fs$2.promises.readFile(path$2.join(d, `${k}.json`), "utf8"));
    const payload = await fs$2.promises.readFile(path$2.join(d, `${k}.data`), "utf8");
    return { meta, payload };
  } catch {
    return null;
  }
}
const saveRecovery = (id, meta, payload) => put("recover", id, meta, payload);
const clearRecovery = (id) => remove("recover", id);
const listRecovery = () => list("recover");
const readRecovery = (id) => get("recover", id);
const savePending = (targetPath, meta, payload) => put("pending", pendingKey(targetPath), { ...meta, targetPath }, payload);
const clearPending = (targetPath) => remove("pending", pendingKey(targetPath));
const listPending = () => list("pending");
const readPending = (targetPath) => get("pending", pendingKey(targetPath));
async function markPending(targetPath, patch) {
  const d = dirOf("pending");
  const f = path$2.join(d, `${safeKey(pendingKey(targetPath))}.json`);
  try {
    const meta = JSON.parse(await fs$2.promises.readFile(f, "utf8"));
    await safeWriteFile(f, JSON.stringify({ ...meta, ...patch }));
  } catch {
  }
}
async function clearPendingIf(targetPath, savedAt) {
  const r = await get("pending", pendingKey(targetPath));
  if (r && r.meta.savedAt === savedAt) await remove("pending", pendingKey(targetPath));
}
let MARKER_STALE_MS = 3 * 60 * 1e3;
const MARKER_RENEW_MS = 60 * 1e3;
const session$1 = crypto.randomBytes(8).toString("hex");
const held = /* @__PURE__ */ new Set();
const me = () => ({ user: os$1.userInfo().username, machine: os$1.hostname() });
const lockPathFor = (filePath) => path$2.join(path$2.dirname(filePath), `~$${path$2.basename(filePath)}.lock`);
const readLock = async (lp) => {
  try {
    const [txt, st] = await Promise.all([fs$2.promises.readFile(lp, "utf8"), fs$2.promises.stat(lp)]);
    return { ...JSON.parse(txt), renewedAt: st.mtimeMs };
  } catch {
    return null;
  }
};
let renewTimer = null;
const renewAll = () => {
  for (const lp of held) {
    readLock(lp).then((l) => {
      if (l && l.session === session$1) {
        const t = /* @__PURE__ */ new Date();
        return fs$2.promises.utimes(lp, t, t);
      }
      held.delete(lp);
    }).catch(() => {
    });
  }
};
async function acquireLock(filePath, force = false) {
  const lp = lockPathFor(filePath);
  try {
    await fs$2.promises.stat(path$2.dirname(filePath));
  } catch {
    return { acquired: false, offline: true };
  }
  const existing = await readLock(lp);
  const self = me();
  let replacedStale = null;
  if (existing && existing.session !== session$1) {
    const ended = Date.now() - existing.renewedAt > MARKER_STALE_MS;
    if (!ended && !force) return { acquired: false, heldBy: { user: existing.user, machine: existing.machine, since: existing.since } };
    if (ended) replacedStale = { user: existing.user, machine: existing.machine, since: existing.since };
  }
  try {
    if (existing) await fs$2.promises.unlink(lp).catch(() => {
    });
    await fs$2.promises.writeFile(lp, JSON.stringify({ ...self, since: Date.now(), session: session$1 }), { flag: "wx" });
    held.add(lp);
    if (!renewTimer) {
      renewTimer = setInterval(renewAll, MARKER_RENEW_MS);
      renewTimer.unref?.();
    }
    if (process.platform === "win32") child_process.execFile("attrib", ["+h", lp], { windowsHide: true }, () => {
    });
    return { acquired: true, replacedStale };
  } catch (err) {
    return { acquired: false, error: err.code === "EACCES" || err.code === "EPERM" ? "No permission to create a lock in that folder." : err.message };
  }
}
async function releaseLock(filePath) {
  const lp = lockPathFor(filePath);
  const existing = await readLock(lp);
  if (existing && existing.session === session$1) await fs$2.promises.unlink(lp).catch(() => {
  });
  held.delete(lp);
}
function releaseAllLocks() {
  for (const lp of held) {
    try {
      const existing = JSON.parse(fs$2.readFileSync(lp, "utf8"));
      if (existing.session === session$1) fs$2.unlinkSync(lp);
    } catch {
    }
  }
  held.clear();
}
let WRITE_LEASE_MS = 6e4;
let HEARTBEAT_MS = 1e4;
let ACQUIRE_WAIT_MS = 2e4;
const writeLockPathFor = (filePath) => path$2.join(path$2.dirname(filePath), `~$${path$2.basename(filePath)}.writing`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withServerWriteLock(filePath, fn) {
  const lp = writeLockPathFor(filePath);
  const token = crypto.randomBytes(12).toString("hex");
  const deadline = Date.now() + ACQUIRE_WAIT_MS;
  for (; ; ) {
    try {
      await fs$2.promises.writeFile(lp, JSON.stringify({ token, session: session$1, ...me(), at: Date.now() }), { flag: "wx" });
      break;
    } catch (err) {
      if (["ENOENT", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "ECONNRESET", "EIO"].includes(err.code)) return { offline: true };
      if (err.code !== "EEXIST") return { unavailable: true, error: err.code === "EACCES" || err.code === "EPERM" ? "No permission to create files in that server folder." : err.message || "Could not lock the server file." };
      let st = null, holder = null;
      try {
        st = await fs$2.promises.stat(lp);
        holder = JSON.parse(await fs$2.promises.readFile(lp, "utf8"));
      } catch {
      }
      if (st && Date.now() - st.mtimeMs > WRITE_LEASE_MS) {
        try {
          const again = JSON.parse(await fs$2.promises.readFile(lp, "utf8"));
          if (again.token === holder?.token) await fs$2.promises.unlink(lp);
        } catch {
        }
        continue;
      }
      if (Date.now() > deadline) return { busy: true, holder: holder ? { user: holder.user, machine: holder.machine } : null };
      await sleep(250 + Math.random() * 250);
    }
  }
  const ours = async () => {
    try {
      return JSON.parse(await fs$2.promises.readFile(lp, "utf8")).token === token;
    } catch {
      return false;
    }
  };
  const beat = setInterval(async () => {
    if (await ours()) {
      const t = /* @__PURE__ */ new Date();
      fs$2.promises.utimes(lp, t, t).catch(() => {
      });
    }
  }, HEARTBEAT_MS);
  const release = async () => {
    clearInterval(beat);
    if (await ours()) await fs$2.promises.unlink(lp).catch(() => {
    });
  };
  const fence = async () => {
    if (!await ours()) throw Object.assign(new Error("Another writer took over the server file."), { code: "ELOCKLOST" });
  };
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
    Promise.race([hold, sleep(10 * 6e4)]).finally(release);
  } else {
    await release();
  }
  return result;
}
let baseDir = null;
let KEEP_RECENT = 10;
let KEEP_DAYS = 30;
function initVersions(dir) {
  baseDir = path$2.join(dir, "Versions");
}
const sha256$1 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const idFor = (filePath) => crypto.createHash("sha1").update(path$2.resolve(filePath).toLowerCase()).digest("hex").slice(0, 20);
const dirFor = (filePath) => path$2.join(baseDir, idFor(filePath));
const indexFile = (filePath) => path$2.join(dirFor(filePath), "index.json");
async function readIndex(filePath) {
  try {
    return JSON.parse(await fs$2.promises.readFile(indexFile(filePath), "utf8"));
  } catch {
    return { path: path$2.resolve(filePath), entries: [] };
  }
}
const writeIndex = (filePath, idx) => safeWriteFile(indexFile(filePath), JSON.stringify(idx));
async function addVersion(filePath, data, reason = "save") {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  const sha = sha256$1(buf);
  try {
    await fs$2.promises.mkdir(dirFor(filePath), { recursive: true });
  } catch (err) {
    return { success: false, error: `Can’t use the version history folder on this PC (${err.code || err.message}).` };
  }
  const idx = await readIndex(filePath);
  if (idx.entries[0]?.sha === sha) return { success: true, unchanged: true };
  const name = `${Date.now()}-${sha.slice(0, 10)}.data`;
  const w = await safeWriteFile(path$2.join(dirFor(filePath), name), buf);
  if (!w.success) return { success: false, error: w.error };
  idx.entries.unshift({ file: name, savedAt: Date.now(), sha, bytes: buf.length, reason });
  const r = await writeIndex(filePath, idx);
  return r.success ? { success: true } : { success: false, error: r.error };
}
async function keepCurrentBeforeReplace(filePath, knownSha) {
  const idx = await readIndex(filePath);
  if (knownSha && idx.entries.some((e) => e.sha === knownSha)) return { success: true };
  let current;
  try {
    current = await fs$2.promises.readFile(filePath);
  } catch (e) {
    return e.code === "ENOENT" ? { success: true } : { success: false, error: "Couldn’t read the current file to keep a copy of it before replacing it." };
  }
  if (idx.entries.some((e) => e.sha === sha256$1(current))) return { success: true };
  return addVersion(filePath, current, "before replace");
}
async function listVersions(filePath) {
  return (await readIndex(filePath)).entries.map((e) => ({ id: e.file, savedAt: e.savedAt, bytes: e.bytes, reason: e.reason }));
}
async function readVersion(filePath, id) {
  if (!/^[\w.-]+\.data$/.test(id)) return null;
  try {
    return await fs$2.promises.readFile(path$2.join(dirFor(filePath), id), "utf8");
  } catch {
    return null;
  }
}
async function prune(filePath, protect = false) {
  if (protect) return { removed: 0 };
  const idx = await readIndex(filePath);
  const keep = new Set(idx.entries.slice(0, KEEP_RECENT).map((e) => e.file));
  const cutoff = Date.now() - KEEP_DAYS * 864e5;
  const days = /* @__PURE__ */ new Set();
  for (const e of idx.entries) {
    if (e.savedAt < cutoff) continue;
    const day = new Date(e.savedAt).toDateString();
    if (!days.has(day)) {
      days.add(day);
      keep.add(e.file);
    }
  }
  if (idx.entries[0]) keep.add(idx.entries[0].file);
  const removed = idx.entries.filter((e) => !keep.has(e.file));
  if (!removed.length) return { removed: 0 };
  idx.entries = idx.entries.filter((e) => keep.has(e.file));
  const w = await writeIndex(filePath, idx);
  if (!w.success) return { removed: 0 };
  await Promise.all(removed.map((e) => fs$2.promises.unlink(path$2.join(dirFor(filePath), e.file)).catch(() => {
  })));
  return { removed: removed.length };
}
async function storageUsed() {
  let total = 0;
  try {
    for (const d of await fs$2.promises.readdir(baseDir)) {
      for (const f of await fs$2.promises.readdir(path$2.join(baseDir, d))) {
        total += (await fs$2.promises.stat(path$2.join(baseDir, d, f))).size;
      }
    }
  } catch {
  }
  return total;
}
let linksFile = null, knownFile = null;
let links = {};
let known = {};
let REACH_TIMEOUT_MS = 8e3;
const FORMAT = 1;
let newerFormat = false;
let paused = false;
const keyOf = (p) => path$2.resolve(p).toLowerCase();
const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
function initServerLinks(dir) {
  linksFile = path$2.join(dir, "server-links.json");
  knownFile = path$2.join(dir, "known-files.json");
  try {
    const raw = JSON.parse(fs$2.readFileSync(linksFile, "utf8")) || {};
    if (raw.format && raw.format > FORMAT) {
      newerFormat = true;
      links = raw.links || {};
    } else links = raw.format ? raw.links || {} : raw;
  } catch {
    links = {};
  }
  try {
    known = JSON.parse(fs$2.readFileSync(knownFile, "utf8")) || {};
  } catch {
    known = {};
  }
}
const persistLinks = () => newerFormat ? Promise.resolve({ success: false, error: "Records were written by a newer version of the app." }) : safeWriteFile(linksFile, JSON.stringify({ format: FORMAT, links }, null, 1));
function setServerWritesPaused(v) {
  paused = !!v;
}
const serverWritesPaused = () => paused;
const NEWER = "These saved records were made by a newer version of the app. Update this app before saving to the server.";
let knownTimer = null;
const persistKnown = () => {
  clearTimeout(knownTimer);
  knownTimer = setTimeout(() => {
    const keys = Object.keys(known);
    if (keys.length > 2e3) for (const k of keys.sort((a, b) => known[a].at - known[b].at).slice(0, keys.length - 2e3)) delete known[k];
    safeWriteFile(knownFile, JSON.stringify(known));
  }, 500);
};
const chains = /* @__PURE__ */ new Map();
function withFileLock(p, fn) {
  const k = keyOf(p);
  const prev = chains.get(k) || Promise.resolve();
  const run = prev.catch(() => {
  }).then(fn);
  const tail = run.catch(() => {
  });
  chains.set(k, tail);
  tail.then(() => {
    if (chains.get(k) === tail) chains.delete(k);
  });
  return run;
}
function findLink(p) {
  if (!p) return null;
  const k = keyOf(p);
  if (links[k]) return links[k];
  return Object.values(links).find((l) => keyOf(l.serverPath) === k) || null;
}
const allLinks = () => Object.values(links);
async function noteFile(p, buf, stat) {
  try {
    const st = stat || await fs$2.promises.stat(p);
    known[keyOf(p)] = { sha: sha256(buf), size: st.size, mtimeMs: st.mtimeMs, at: Date.now() };
    persistKnown();
  } catch {
  }
}
const noteWritten = async (p, result) => {
  const st = await fs$2.promises.stat(p).catch(() => null);
  known[keyOf(p)] = { sha: result.sha256, size: result.bytes, mtimeMs: st ? st.mtimeMs : result.mtimeMs, at: Date.now() };
  persistKnown();
};
const timeout = (promise, ms) => {
  let t;
  return Promise.race([promise, new Promise((_, rej) => {
    t = setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })), ms);
  })]).finally(() => clearTimeout(t));
};
async function fileState(p, expect) {
  try {
    const dir = await timeout(fs$2.promises.stat(path$2.dirname(p)), REACH_TIMEOUT_MS);
    if (!dir.isDirectory()) return { reachable: false };
  } catch {
    return { reachable: false };
  }
  let st;
  try {
    st = await timeout(fs$2.promises.stat(p), REACH_TIMEOUT_MS);
  } catch (e) {
    return e.code === "ENOENT" ? { reachable: true, exists: false } : { reachable: false };
  }
  if (!expect || !expect.sha) return { reachable: true, exists: true, changed: false };
  if (st.size === expect.size && Math.abs(st.mtimeMs - expect.mtimeMs) < 2) return { reachable: true, exists: true, changed: false };
  try {
    const buf = await timeout(fs$2.promises.readFile(p), REACH_TIMEOUT_MS * 4);
    const sha = sha256(buf);
    return { reachable: true, exists: true, changed: sha !== expect.sha, sha, buf };
  } catch {
    return { reachable: false };
  }
}
async function shaOf(p) {
  try {
    return sha256(await timeout(fs$2.promises.readFile(p), REACH_TIMEOUT_MS * 4));
  } catch {
    return null;
  }
}
const linkExpect = (link) => ({ sha: link.serverSha, size: link.serverSize, mtimeMs: link.serverMtimeMs });
function besideName(p, label) {
  const ext = path$2.extname(p), base = p.slice(0, p.length - ext.length);
  for (let i = 1; i < 1e3; i++) {
    const cand = `${base} (${label}${i > 1 ? " " + i : ""})${ext}`;
    if (!fs$2.existsSync(cand)) return cand;
  }
  return `${base} (${label} ${Date.now()})${ext}`;
}
function numberedName(p) {
  const ext = path$2.extname(p), base = p.slice(0, p.length - ext.length);
  for (let i = 2; i < 1e3; i++) {
    const cand = `${base} (${i})${ext}`;
    if (!fs$2.existsSync(cand)) return cand;
  }
  return `${base} (${Date.now()})${ext}`;
}
const stamp = () => {
  const d = /* @__PURE__ */ new Date(), z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}${z(d.getMinutes())}`;
};
const OFFLINE_CODES = ["ENOENT", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "ECONNRESET", "EIO"];
async function remember(link, serverResult, localSha = void 0) {
  const st = await fs$2.promises.stat(link.serverPath).catch(() => null);
  link.serverSha = serverResult.sha256;
  link.serverSize = serverResult.bytes;
  link.serverMtimeMs = st ? st.mtimeMs : serverResult.mtimeMs;
  if (localSha) link.localSha = localSha;
  link.lastUploadAt = Date.now();
  links[keyOf(link.localPath)] = link;
  known[keyOf(link.serverPath)] = { sha: link.serverSha, size: link.serverSize, mtimeMs: link.serverMtimeMs, at: Date.now() };
  persistKnown();
  await persistLinks();
}
async function writeServer(link, data, { force, onProgress } = {}) {
  if (paused) return { server: "unreachable", paused: true };
  if (newerFormat) return { server: "error", error: NEWER };
  const dataSha = sha256(Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8"));
  return withFileLock(link.serverPath, async () => {
    const locked = await withServerWriteLock(link.serverPath, async (fence) => {
      const state = await fileState(link.serverPath, linkExpect(link));
      if (!state.reachable) return { server: "unreachable" };
      if (!state.exists) return { server: "missing" };
      let theirsKeptAs = null;
      if (state.changed) {
        if (state.sha === dataSha) {
          const st = await fs$2.promises.stat(link.serverPath);
          await remember(link, { sha256: dataSha, bytes: st.size, mtimeMs: st.mtimeMs });
          return { server: "saved", verified: true, alreadyThere: true };
        }
        if (!force) return { server: "conflict" };
        theirsKeptAs = besideName(link.serverPath, `server copy ${stamp()}`);
        const kept = await safeWriteFile(theirsKeptAs, state.buf);
        if (!kept.success) return { server: "error", error: `Couldn’t keep a copy of their version first: ${kept.error}` };
        await addVersion(link.serverPath, state.buf, "their version (conflict)");
      }
      try {
        await fence();
      } catch {
        return { server: "unreachable", lockLost: true };
      }
      const server = await safeWriteFile(link.serverPath, data, onProgress);
      if (!server.success) {
        if (server.unknown) return { server: "unreachable", unknown: true, holdUntil: server.settled };
        return { server: OFFLINE_CODES.includes(server.code) ? "unreachable" : "error", error: server.error };
      }
      await remember(link, server);
      return { server: "saved", verified: !!server.verified, theirsKeptAs };
    });
    if (locked.busy) return { server: "unreachable", busy: true, holder: locked.holder };
    if (locked.offline) return { server: "unreachable" };
    if (locked.unavailable) return { server: "error", error: locked.error };
    return locked;
  });
}
async function writeLocal(link, data) {
  const dataSha = sha256(Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8"));
  let current = null;
  try {
    current = await fs$2.promises.readFile(link.localPath);
  } catch {
  }
  let changedOutsideKeptAs = null;
  if (current) {
    const curSha = sha256(current);
    if (link.localSha && curSha !== link.localSha && curSha !== dataSha) {
      changedOutsideKeptAs = besideName(link.localPath, `changed outside the app ${stamp()}`);
      const k = await safeWriteFile(changedOutsideKeptAs, current);
      if (!k.success) return { success: false, error: `The local copy was changed outside the app and a copy of that version couldn’t be kept: ${k.error}` };
    }
    if (curSha !== dataSha) {
      const v = await addVersion(link.localPath, current, "before replace");
      if (!v.success) return { success: false, error: `Couldn’t keep the previous version first, so nothing was replaced: ${v.error}` };
    }
  }
  const local = await safeWriteFile(link.localPath, data);
  if (!local.success) return local;
  await addVersion(link.localPath, data, "save");
  link.localSha = local.sha256;
  links[keyOf(link.localPath)] = link;
  await persistLinks();
  return { ...local, changedOutsideKeptAs };
}
async function linkedSave(filePath, data, options = {}) {
  const link = findLink(filePath);
  if (!link) return { linked: false };
  const base = { linked: true, serverPath: link.serverPath, localPath: link.localPath };
  const staged = await savePending(link.serverPath, { ...options.meta || {}, filePath: link.localPath, revision: sha256(Buffer.from(data, "utf8")).slice(0, 16) }, data);
  if (!staged?.success) return { ...base, local: { success: false, error: `Couldn’t record the save on this PC, so nothing was replaced: ${staged?.error || "unknown error"}` }, server: "skipped" };
  const local = await writeLocal(link, data);
  if (!local.success) return { ...base, local, server: "skipped" };
  const r = await writeServer(link, data, options);
  if (r.server === "saved") await clearPendingIf(link.serverPath, staged.savedAt);
  else if (r.server === "conflict" || r.server === "missing") await markPending(link.serverPath, { status: r.server });
  return { ...base, local, ...r, holdUntil: void 0 };
}
async function checkedWrite(filePath, data, { force, onProgress } = {}) {
  const network = await isNetworkPath(filePath).catch(() => false);
  if (network && paused) return { success: false, code: "EPAUSED", error: "Saving to the server is paused (Settings). Your save is kept on this PC." };
  const dataSha = sha256(Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8"));
  const work = async (fence) => {
    const expect = known[keyOf(filePath)];
    let theirsKeptAs = null;
    const state = await fileState(filePath, expect);
    if (network && state.reachable && !state.exists && expect) return { success: false, code: "EMISSING", error: "The file is no longer in that server folder (moved, renamed or deleted)." };
    if (state.reachable && state.exists && state.changed) {
      if (state.sha === dataSha) {
        await noteFile(filePath, state.buf);
        return { success: true, verified: true, alreadyThere: true, sha256: dataSha };
      }
      if (!force) return { success: false, code: "ECONFLICT", error: "Someone else changed this file since you opened it." };
      theirsKeptAs = besideName(filePath, `server copy ${stamp()}`);
      const kept2 = await safeWriteFile(theirsKeptAs, state.buf);
      if (!kept2.success) return { success: false, error: `Couldn’t keep a copy of their version first: ${kept2.error}` };
      await addVersion(filePath, state.buf, "their version (conflict)");
    }
    const kept = await keepCurrentBeforeReplace(filePath, expect?.sha);
    if (!kept.success) return { success: false, error: `${kept.error} Nothing was replaced.` };
    if (fence) {
      try {
        await fence();
      } catch {
        return { success: false, code: "ETIMEDOUT", error: "Another computer took over the server file during the save. Try again." };
      }
    }
    const r = await safeWriteFile(filePath, data, onProgress);
    if (r.success) {
      await noteWritten(filePath, r);
      await addVersion(filePath, data, "save");
    } else if (r.unknown) Object.defineProperty(r, "holdUntil", { value: r.settled, enumerable: true, configurable: true });
    return { ...r, theirsKeptAs };
  };
  return withFileLock(filePath, async () => {
    if (!network) return work(null);
    const locked = await withServerWriteLock(filePath, work);
    if (locked.offline) return { success: false, code: "ENOENT", error: "The folder is not available — check the server/VPN connection or that the folder still exists." };
    if (locked.busy) return { success: false, code: "EBUSY", error: `${locked.holder?.user ? locked.holder.user + " is" : "Someone else is"} saving this file right now. It will be retried.` };
    if (locked.unavailable) return { success: false, code: "EACCES", error: locked.error };
    const { holdUntil, ...rest } = locked;
    return rest;
  });
}
async function adoptDirect(filePath, myData) {
  let mineKeptAs = null;
  if (myData != null) {
    mineKeptAs = besideName(filePath, `my copy ${stamp()}`);
    const r = await safeWriteFile(mineKeptAs, myData);
    if (!r.success) {
      const local = path$2.join(path$2.dirname(knownFile), "Kept copies", path$2.basename(mineKeptAs));
      fs$2.mkdirSync(path$2.dirname(local), { recursive: true });
      const r2 = await safeWriteFile(local, myData);
      if (!r2.success) return { success: false, error: r2.error };
      mineKeptAs = local;
    }
  }
  let theirs;
  try {
    theirs = await timeout(fs$2.promises.readFile(filePath), REACH_TIMEOUT_MS * 4);
  } catch {
    return { success: false, error: "The server copy can’t be read right now." };
  }
  await noteFile(filePath, theirs);
  return { success: true, data: theirs.toString("utf8"), mineKeptAs, localPath: filePath };
}
async function moveToServer(localPath, targetPath, data, mode, onProgress) {
  if (paused) return { success: false, error: "Saving to the server is paused (Settings). Turn it back on to move reports to the server." };
  if (newerFormat) return { success: false, error: NEWER };
  const serverPath = await toUncPath(targetPath);
  if (keyOf(serverPath) === keyOf(localPath) || keyOf(targetPath) === keyOf(localPath)) {
    return { success: false, error: "That is the same file as the local copy. Pick a folder on the server." };
  }
  try {
    const dir = await timeout(fs$2.promises.stat(path$2.dirname(targetPath)), REACH_TIMEOUT_MS);
    if (!dir.isDirectory()) throw new Error();
  } catch {
    return { success: false, unreachable: true, error: "The server folder can’t be reached. Connect to the network and try again." };
  }
  if (serverPath.length > 250) return { success: false, error: "That folder path is too long for Windows. Pick a folder nearer the top of the share, or shorten the file name." };
  if (/[<>:"|?*]/.test(path$2.basename(serverPath))) return { success: false, error: 'The file name has characters Windows doesn’t allow (< > : " | ? *).' };
  let finalTarget = serverPath;
  if (fs$2.existsSync(targetPath)) {
    if (!mode) return { success: false, exists: true, serverPath };
    if (mode === "keepBoth") finalTarget = numberedName(serverPath);
  }
  const buf = Buffer.from(data, "utf8");
  const dataSha = sha256(buf);
  const local = await safeWriteFile(localPath, data);
  if (!local.success) return { success: false, error: local.error };
  await addVersion(localPath, data, "save");
  const staged = await savePending(finalTarget, { move: true, localPath: path$2.resolve(localPath), filePath: path$2.resolve(localPath), title: path$2.basename(localPath), revision: dataSha.slice(0, 16) }, data);
  if (!staged?.success) return { success: false, error: `Couldn’t record the move on this PC first: ${staged?.error}` };
  const published = await withFileLock(finalTarget, async () => {
    const locked = await withServerWriteLock(finalTarget, async (fence) => {
      if (fs$2.existsSync(finalTarget)) {
        if (mode !== "replace") {
          if (await shaOf(finalTarget) === dataSha) return { success: true, alreadyThere: true };
          return { success: false, exists: true };
        }
        const kept = await keepCurrentBeforeReplace(finalTarget);
        if (!kept.success) return { success: false, error: `${kept.error} Nothing was replaced.` };
      }
      try {
        await fence();
      } catch {
        return { success: false, unreachable: true, error: "Another computer took over the server file. Try again." };
      }
      const server = await safeWriteFile(finalTarget, data, onProgress);
      if (!server.success) return { success: false, error: server.error, unreachable: OFFLINE_CODES.includes(server.code) || server.unknown, holdUntil: server.settled };
      return { success: true, verified: !!server.verified };
    });
    if (locked.busy) return { success: false, unreachable: true, error: "Someone else is saving to that server file right now. Try again in a moment." };
    if (locked.offline) return { success: false, unreachable: true, error: "The server folder can’t be reached. Connect to the network and try again." };
    if (locked.unavailable) return { success: false, error: locked.error };
    return locked;
  });
  if (!published.success) {
    if (published.exists) {
      await clearPendingIf(finalTarget, staged.savedAt);
      return { success: false, exists: true, serverPath: finalTarget };
    }
    if (!published.unreachable) await clearPendingIf(finalTarget, staged.savedAt);
    return { success: false, error: published.error, unreachable: !!published.unreachable };
  }
  await activateLink(localPath, finalTarget, local.sha256);
  await clearPendingIf(finalTarget, staged.savedAt);
  return { success: true, serverPath: finalTarget, verified: true };
}
async function activateLink(localPath, serverPath, localSha) {
  const st = await fs$2.promises.stat(serverPath);
  const buf = await fs$2.promises.readFile(serverPath);
  const link = { id: crypto.randomUUID(), localPath: path$2.resolve(localPath), serverPath, gen: 1 };
  await remember(link, { sha256: sha256(buf), bytes: st.size, mtimeMs: st.mtimeMs }, localSha);
}
async function createLocalCopy(serverPath, localPath, data) {
  if (newerFormat) return { success: false, error: NEWER };
  if (keyOf(serverPath) === keyOf(localPath)) return { success: false, error: "Pick a folder on this PC, not the server." };
  const local = await safeWriteFile(localPath, data);
  if (!local.success) return { success: false, error: local.error };
  await addVersion(localPath, data, "save");
  try {
    await activateLink(localPath, await toUncPath(serverPath), local.sha256);
  } catch {
    return { success: false, error: "The server copy can’t be read right now, so the local copy isn’t linked yet. Try again when connected." };
  }
  return { success: true, localPath: path$2.resolve(localPath) };
}
async function unlink(filePath) {
  const link = findLink(filePath);
  if (!link) return { success: true };
  delete links[keyOf(link.localPath)];
  await persistLinks();
  await clearPending(link.serverPath).catch(() => {
  });
  return { success: true };
}
async function relink(filePath, newTargetPath, data, onProgress) {
  const link = findLink(filePath);
  if (!link) return { success: false, error: "This report isn’t linked to a server file." };
  const before = { ...link };
  delete links[keyOf(link.localPath)];
  const r = await moveToServer(link.localPath, newTargetPath, data, "keepBoth", onProgress);
  if (!r.success) {
    links[keyOf(before.localPath)] = before;
    await persistLinks();
  } else await clearPending(before.serverPath).catch(() => {
  });
  return r;
}
async function adoptServerVersion(filePath, myData) {
  const link = findLink(filePath);
  if (!link) return adoptDirect(filePath, myData);
  let mineKeptAs = null;
  if (myData != null) {
    mineKeptAs = besideName(link.localPath, `my copy ${stamp()}`);
    const r = await safeWriteFile(mineKeptAs, myData);
    if (!r.success) return { success: false, error: r.error };
  }
  let theirs;
  try {
    theirs = await timeout(fs$2.promises.readFile(link.serverPath), REACH_TIMEOUT_MS * 4);
  } catch {
    return { success: false, error: "The server copy can’t be read right now." };
  }
  const local = await writeLocal(link, theirs);
  if (!local.success) return { success: false, error: local.error };
  const st = await fs$2.promises.stat(link.serverPath);
  await remember(link, { sha256: sha256(theirs), bytes: theirs.length, mtimeMs: st.mtimeMs }, local.sha256);
  return { success: true, data: theirs.toString("utf8"), mineKeptAs, localPath: link.localPath };
}
async function linkStatus(filePath) {
  const link = findLink(filePath);
  if (!link) return { linked: false };
  const state = await fileState(link.serverPath, linkExpect(link));
  let localChanged = false;
  try {
    localChanged = !!link.localSha && sha256(await fs$2.promises.readFile(link.localPath)) !== link.localSha;
  } catch {
  }
  return {
    linked: true,
    serverPath: link.serverPath,
    localPath: link.localPath,
    lastUploadAt: link.lastUploadAt,
    reachable: !!state.reachable,
    exists: state.exists !== false,
    serverChanged: !!state.changed,
    localChanged,
    localExists: fs$2.existsSync(link.localPath)
  };
}
async function findMovedLocalCopy(filePath) {
  if (findLink(filePath)) return null;
  let sha;
  try {
    sha = sha256(await fs$2.promises.readFile(filePath));
  } catch {
    return null;
  }
  return Object.values(links).find((l) => l.localSha === sha && !fs$2.existsSync(l.localPath)) || null;
}
async function reconnectLocalCopy(oldLocalPath, newLocalPath) {
  const link = links[keyOf(oldLocalPath)];
  if (!link) return { success: false };
  delete links[keyOf(oldLocalPath)];
  link.localPath = path$2.resolve(newLocalPath);
  links[keyOf(newLocalPath)] = link;
  await persistLinks();
  return { success: true, serverPath: link.serverPath };
}
async function finishWaitingSave(targetPath, payload, meta = {}) {
  const link = findLink(targetPath);
  if (link && keyOf(link.serverPath) === keyOf(targetPath)) {
    const localSha = await shaOf(link.localPath);
    if (localSha !== sha256(Buffer.from(payload, "utf8"))) {
      const w = await writeLocal(link, payload);
      if (!w.success) return "error";
    }
    return (await writeServer(link, payload)).server;
  }
  if (meta.move) {
    const existing = await shaOf(targetPath);
    if (existing && existing === sha256(Buffer.from(payload, "utf8"))) {
      await activateLink(meta.localPath, targetPath, await shaOf(meta.localPath));
      return "saved";
    }
    if (existing) return "conflict";
    const r2 = await moveToServer(meta.localPath, targetPath, payload);
    return r2.success ? "saved" : r2.unreachable ? "unreachable" : "error";
  }
  const r = await checkedWrite(targetPath, payload);
  if (r.success) return "saved";
  if (r.code === "ECONFLICT") return "conflict";
  if (r.code === "EBUSY" || r.unknown || OFFLINE_CODES.includes(r.code)) return "unreachable";
  if (r.code === "EMISSING") return "missing";
  return "error";
}
const logId = (p) => crypto.createHash("sha1").update(String(p).toLowerCase()).digest("hex").slice(0, 8);
const BACKOFF_MS = [3e4, 6e4, 12e4, 3e5, 6e5];
const attempts = /* @__PURE__ */ new Map();
let running = false;
let timer = null;
async function catchUpNow(notify, { force = false, log } = {}) {
  if (running) return { busy: true };
  running = true;
  const results = [];
  try {
    const entries = await listPending() || [];
    for (const meta of entries) {
      const target = meta.targetPath;
      if (!target) continue;
      if (!force && (meta.status === "conflict" || meta.status === "missing")) continue;
      if (meta.format && meta.format > 1) continue;
      if (serverWritesPaused()) break;
      const a = attempts.get(target);
      if (!force && a && Date.now() < a.nextAt) continue;
      const entry = await readPending(target);
      if (!entry) continue;
      const outcome = await finishWaitingSave(target, entry.payload, entry.meta).catch(() => "error");
      results.push({ targetPath: target, outcome });
      log?.(`catch-up report=${logId(target)} rev=${meta.revision || "-"} outcome=${outcome} waited=${Math.round((Date.now() - meta.savedAt) / 1e3)}s`);
      if (outcome === "saved") {
        attempts.delete(target);
        await clearPendingIf(target, entry.meta.savedAt);
        notify?.({ type: "uploaded", targetPath: target, filePath: meta.filePath, title: meta.title, waitingSince: meta.savedAt });
      } else if (outcome === "conflict" || outcome === "missing") {
        attempts.delete(target);
        await markPending(target, { status: outcome });
        notify?.({ type: outcome, targetPath: target, filePath: meta.filePath, title: meta.title });
      } else {
        const failures = (a?.failures || 0) + 1;
        attempts.set(target, { failures, nextAt: Date.now() + BACKOFF_MS[Math.min(failures - 1, BACKOFF_MS.length - 1)] });
      }
    }
  } finally {
    running = false;
  }
  notify?.({ type: "pass", results });
  return { results };
}
function startCatchUp(notify, log) {
  stopCatchUp();
  setTimeout(() => catchUpNow(notify, { log }), 5e3);
  timer = setInterval(() => catchUpNow(notify, { log }), 6e4);
}
function stopCatchUp() {
  if (timer) clearInterval(timer);
  timer = null;
}
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, autoUpdater, nativeTheme, session } = require("electron");
const { spawn, execFile, exec } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
if (!app.isPackaged) process.env["ELECTRON_DISABLE_SECURITY_WARNINGS"] = "true";
const IS_BETA = app.isPackaged && path.basename(process.execPath).includes("(BETA)");
if (IS_BETA) {
  app.setName("X-TES Digital Reporting (BETA)");
  app.setPath("userData", path.join(app.getPath("appData"), "X-TES Digital Reporting (BETA)"));
}
const generatorPath = app.isPackaged ? path.join(process.resourcesPath, "IogcPdfGeneratorNode.bundle.js") : path.resolve(__dirname, "..", "..", "IogcPdfGeneratorNode.js");
let generateIogcPdf = null;
try {
  ({ generateIogcPdf } = require(generatorPath));
} catch {
}
let mainWindow;
let helpWindow;
let forceClose = false;
let pendingUpdate = false;
let closeTimeout = null;
const REPO_URL = process.env.GITHUB_REPOSITORY || "kschreiner03/XTES-Digital-Reporting";
const REPORT_ISSUE_URL = process.env.REPORT_ISSUE_URL || "https://forms.office.com/r/A0jqm6vHb6";
const ALLOWED_EXTENSIONS = [".dfr", ".spdfr", ".plog", ".clog", ".iogc", ".json"];
function saveLog(line) {
  try {
    const dir = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, "save-log.txt");
    try {
      if (fs.statSync(f).size > 1e6) fs.renameSync(f, f + ".old");
    } catch {
    }
    fs.appendFileSync(f, `${(/* @__PURE__ */ new Date()).toISOString()} ${line}
`);
  } catch {
  }
}
function notifyCatchUp(event) {
  for (const w of BrowserWindow.getAllWindows()) {
    try {
      if (!w.isDestroyed()) w.webContents.send("catch-up-event", event);
    } catch {
    }
  }
}
function saveProgressTo(event, filePath) {
  let last = 0;
  return ({ pct, phase }) => {
    const now = Date.now();
    if (phase === "writing" && now - last < 80) return;
    last = now;
    try {
      if (!event.sender.isDestroyed()) event.sender.send("save-progress", { path: filePath, pct, phase });
    } catch {
    }
  };
}
async function withNetworkFlag(result, filePath) {
  if (!result || !result.success) return result;
  return { ...result, network: await isNetworkPath(filePath).catch(() => false) };
}
const isSquirrelEvent = process.platform === "win32" && process.argv.slice(1).some((a) => a.startsWith("--squirrel-"));
if (!isSquirrelEvent) {
  const gotTheLock = app.requestSingleInstanceLock();
  if (!gotTheLock) {
    app.quit();
  } else {
    app.on("second-instance", (event, commandLine, workingDirectory) => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        const filePath = commandLine.find(
          (arg) => ALLOWED_EXTENSIONS.some((ext) => arg.endsWith(ext))
        );
        if (filePath) {
          mainWindow.webContents.send("open-file-path", filePath);
        }
      }
    });
  }
}
const updateExe = path.resolve(path.dirname(process.execPath), "..", "Update.exe");
const exeName = path.basename(process.execPath);
if (isSquirrelEvent) {
  const squirrelArg = process.argv.find((a) => a.startsWith("--squirrel-"));
  if (squirrelArg === "--squirrel-install" || squirrelArg === "--squirrel-updated") {
    spawn(updateExe, ["--createShortcut", exeName], { detached: true, stdio: "ignore" }).unref();
    const appExe = path.resolve(path.dirname(process.execPath), exeName);
    spawn(appExe, ["--squirrel-firstrun"], { detached: true, stdio: "ignore" }).unref();
    process.exit(0);
  } else if (squirrelArg === "--squirrel-uninstall") {
    spawn(updateExe, ["--removeShortcut", exeName], { detached: true, stdio: "ignore" }).unref();
    setTimeout(() => process.exit(0), 500);
  } else {
    process.exit(0);
  }
}
app.once("ready", () => {
  if (isSquirrelEvent || process.platform !== "win32") return;
  try {
    const desktopShortcut = path.join(app.getPath("desktop"), "X-TES Digital Reporting.lnk");
    if (fs.existsSync(updateExe) && !fs.existsSync(desktopShortcut)) {
      console.log("Creating desktop/start menu shortcuts...");
      spawn(updateExe, ["--createShortcut", exeName], { detached: true });
    }
  } catch (err) {
    console.error("Failed to create shortcuts manually:", err);
  }
});
app.on("open-file", (event, filePath) => {
  event.preventDefault();
  const ext = path.extname(filePath).toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(ext)) return;
  if (mainWindow) {
    mainWindow.webContents.send("open-file-path", filePath);
  } else {
    process.argv.push(filePath);
  }
});
function createHelpWindow() {
  if (helpWindow) {
    helpWindow.focus();
    return;
  }
  helpWindow = new BrowserWindow({
    width: 960,
    height: 720,
    title: "Help - X-TES Digital Reporting",
    webPreferences: {
      preload: path.join(__dirname, "help-preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
      // Enable sandbox for extra security
    }
  });
  {
    const helpUrl = new URL("help.html", "http://localhost:5173");
    helpWindow.loadURL(helpUrl.href).catch((err) => console.error("Failed to load help window URL:", err));
  }
  helpWindow.webContents.setWindowOpenHandler(() => {
    return { action: "deny" };
  });
  helpWindow.on("closed", () => {
    helpWindow = null;
  });
}
const menuTemplate = [
  ...process.platform === "darwin" ? [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideothers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" }
      ]
    }
  ] : [],
  {
    label: "File",
    submenu: [
      {
        label: "Save",
        click: () => {
          if (mainWindow) {
            mainWindow.webContents.send("quick-save-shortcut");
          }
        },
        accelerator: "CmdOrCtrl+S"
      },
      {
        label: "Save As...",
        click: () => {
          if (mainWindow) {
            mainWindow.webContents.send("save-project-shortcut");
          }
        },
        accelerator: "CmdOrCtrl+Shift+S"
      },
      {
        label: "Export PDF",
        click: () => {
          if (mainWindow) {
            mainWindow.webContents.send("export-pdf-shortcut");
          }
        },
        accelerator: "CmdOrCtrl+E"
      },
      { type: "separator" },
      {
        label: "Download Photos",
        click: () => {
          if (mainWindow) {
            mainWindow.webContents.send("download-photos");
          }
        },
        accelerator: "CmdOrCtrl+D"
      },
      { type: "separator" },
      {
        label: "Package Project…",
        click: () => {
          if (mainWindow) {
            mainWindow.webContents.send("package-project");
          }
        }
      },
      {
        label: "Open Package…",
        click: () => {
          if (mainWindow) {
            mainWindow.webContents.send("open-package");
          }
        }
      },
      { type: "separator" },
      process.platform === "darwin" ? { role: "close" } : { role: "quit" }
    ]
  },
  {
    label: "Edit",
    submenu: [
      { role: "undo" },
      { role: "redo" },
      { type: "separator" },
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      { role: "selectAll" }
    ]
  },
  {
    label: "Settings",
    submenu: [
      {
        label: "Preferences...",
        click: () => {
          if (mainWindow) {
            mainWindow.webContents.send("open-settings");
          }
        },
        accelerator: "CmdOrCtrl+,"
      }
    ]
  },
  {
    label: "Help",
    submenu: [
      {
        label: "How to Use",
        click: createHelpWindow
      },
      {
        label: "Report Issues",
        click: async () => {
          try {
            await shell.openExternal(REPORT_ISSUE_URL);
          } catch (err) {
            console.error("Failed to open issue form:", err);
            dialog.showErrorBox("Error", "Could not open the issue report form.");
          }
        }
      }
    ]
  }
];
function createWindow() {
  if (closeTimeout) {
    clearTimeout(closeTimeout);
    closeTimeout = null;
  }
  forceClose = false;
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 960,
    show: false,
    // Start hidden to prevent flickering before maximize
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      plugins: true,
      spellcheck: true
    }
  });
  mainWindow.once("ready-to-show", () => {
    if (process.argv.includes("--squirrel-firstrun") && process.platform === "win32") {
      mainWindow.maximize();
      mainWindow.show();
      setTimeout(() => {
        spawn(
          "taskkill",
          ["/F", "/IM", "x-tec-digital-reporting-webSetup.exe"],
          { detached: true, stdio: "ignore" }
        ).unref();
      }, 3e3);
    } else {
      mainWindow.maximize();
      mainWindow.show();
    }
  });
  const logCrash = (what, details) => {
    try {
      const dir = path.join(app.getPath("userData"), "logs");
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(path.join(dir, "crash.log"), `${(/* @__PURE__ */ new Date()).toISOString()} ${what} ${JSON.stringify(details || {})} v${app.getVersion()}
`);
    } catch {
    }
  };
  mainWindow.webContents.on("render-process-gone", async (_event, details) => {
    logCrash("render-process-gone", details);
    if (details.reason === "clean-exit") return;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "error",
      title: "X-TES Digital Reporting",
      message: "The report window stopped working.",
      detail: `Reason: ${details.reason}. Changes since your last save may be lost.

If this happened during a large import, try importing fewer files at a time.`,
      buttons: ["Reload", "Close"],
      defaultId: 0
    });
    if (response === 0 && !mainWindow.isDestroyed()) mainWindow.reload();
  });
  mainWindow.on("unresponsive", () => logCrash("unresponsive"));
  mainWindow.on("responsive", () => logCrash("responsive-again"));
  if (IS_BETA) {
    const BETA_SUFFIX = " — BETA";
    mainWindow.on("page-title-updated", (event, title) => {
      event.preventDefault();
      mainWindow.setTitle(title.endsWith(BETA_SUFFIX) ? title : title + BETA_SUFFIX);
    });
    mainWindow.setTitle(mainWindow.getTitle() + BETA_SUFFIX);
    mainWindow.webContents.on("dom-ready", () => {
      mainWindow.webContents.executeJavaScript(`(() => {
        if (document.getElementById('xtes-beta-badge')) return;
        const b = document.createElement('div');
        b.id = 'xtes-beta-badge';
        b.textContent = 'BETA · ' + ${JSON.stringify(app.getVersion())};
        b.style.cssText = 'position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
          'background:#ea580c;color:#fff;font:700 12px/1 system-ui,sans-serif;letter-spacing:.08em;' +
          'padding:7px 11px;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.3);pointer-events:none;user-select:none;';
        document.body.appendChild(b);
      })();`).catch(() => {
      });
    });
  }
  {
    mainWindow.loadURL("http://localhost:5173").catch((err) => console.error("Failed to load main window URL:", err));
  }
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const isF12 = input.key === "F12";
    const isCtrlShiftI = (input.control || input.meta) && input.shift && input.key === "I";
    if (isF12 || isCtrlShiftI) {
      if (mainWindow.webContents.isDevToolsOpened()) {
        mainWindow.webContents.closeDevTools();
      } else {
        mainWindow.webContents.openDevTools({ mode: "detach" });
      }
    }
    const isCtrlP = (input.control || input.meta) && input.key === "p";
    if (isCtrlP) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https:")) {
      shell.openExternal(url).catch((err) => console.error("Failed to open external URL:", err));
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("context-menu", (event, params) => {
    const menuTemplate2 = [];
    if (params.misspelledWord) {
      params.dictionarySuggestions.slice(0, 5).forEach((suggestion) => {
        menuTemplate2.push({
          label: suggestion,
          click: () => mainWindow.webContents.replaceMisspelling(suggestion)
        });
      });
      if (menuTemplate2.length > 0) {
        menuTemplate2.push({ type: "separator" });
      }
      menuTemplate2.push({
        label: "Add to Dictionary",
        click: () => mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
      });
      menuTemplate2.push({ type: "separator" });
    }
    menuTemplate2.push(
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { type: "separator" },
      { role: "selectAll", enabled: params.editFlags.canSelectAll }
    );
    const menu = Menu.buildFromTemplate(menuTemplate2);
    menu.popup({ window: mainWindow });
  });
  mainWindow.webContents.on("did-finish-load", () => {
    const filePath = process.argv.find(
      (arg) => ALLOWED_EXTENSIONS.some((ext) => arg.endsWith(ext))
    );
    if (filePath) {
      mainWindow.webContents.send("open-file-path", filePath);
    }
  });
  mainWindow.on("close", (e) => {
    if (!forceClose) {
      e.preventDefault();
      mainWindow.webContents.send("close-attempted");
      if (closeTimeout) clearTimeout(closeTimeout);
      closeTimeout = setTimeout(() => {
        closeTimeout = null;
        forceClose = true;
        mainWindow?.destroy();
      }, 1e4);
    }
  });
  ipcMain.removeAllListeners("confirm-close");
  ipcMain.on("confirm-close", () => {
    if (closeTimeout) {
      clearTimeout(closeTimeout);
      closeTimeout = null;
    }
    forceClose = true;
    if (mainWindow) mainWindow.destroy();
  });
  ipcMain.removeAllListeners("cancel-close");
  ipcMain.on("cancel-close", () => {
    if (closeTimeout) {
      clearTimeout(closeTimeout);
      closeTimeout = null;
    }
  });
  mainWindow.on("closed", () => {
    if (closeTimeout) {
      clearTimeout(closeTimeout);
      closeTimeout = null;
    }
    mainWindow = null;
    forceClose = false;
  });
}
const allowedPdfs = [
  "Example_DFR.pdf",
  "Example_DFR_Monitoring.pdf",
  "Example_DFR_NonCompliance.pdf",
  "Example_DFR_Herbicide.pdf",
  "Example_DFR_Construction.pdf",
  "Example_DFR_NestSweep.pdf"
];
app.whenReady().then(() => {
  process.on("uncaughtException", (err) => {
    console.error("Uncaught exception in main process:", err);
    dialog.showErrorBox("Unexpected Error", `An unexpected error occurred:

${err.message}`);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled promise rejection in main process:", reason);
  });
  if (isSquirrelEvent) return;
  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);
  session.defaultSession.setSpellCheckerLanguages(["en-US", "en-CA"]);
  session.defaultSession.setSpellCheckerEnabled(true);
  if (app.isPackaged && !IS_BETA) {
    const server = "https://update.electronjs.org";
    const feedUrl = `${server}/${REPO_URL}/${process.platform}-${process.arch}/${app.getVersion()}`;
    try {
      autoUpdater.setFeedURL(feedUrl);
    } catch (error) {
      console.error("Failed to set auto-updater feed URL:", error);
    }
    const checkForUpdates = () => {
      try {
        autoUpdater.checkForUpdates();
      } catch (err) {
        console.error("Update check failed:", err);
      }
    };
    setTimeout(checkForUpdates, 5e3);
    setInterval(checkForUpdates, 60 * 60 * 1e3);
    autoUpdater.on("update-available", () => {
      if (mainWindow) mainWindow.webContents.send("update-available");
    });
    autoUpdater.on("update-downloaded", () => {
      if (mainWindow) mainWindow.webContents.send("update-downloaded");
    });
    ipcMain.on("install-update-now", () => {
      forceClose = true;
      autoUpdater.quitAndInstall();
    });
    ipcMain.on("install-update-later", () => {
      pendingUpdate = true;
    });
    app.on("before-quit", () => {
      if (pendingUpdate) autoUpdater.quitAndInstall();
    });
    autoUpdater.on("error", (error) => {
      console.error("Auto-updater error:", error);
    });
  }
  ipcMain.handle("open-pdf", async (event, filename) => {
    if (!allowedPdfs.some((f) => f.toLowerCase() === filename.toLowerCase())) {
      console.error("Requested PDF is not allowed:", filename);
      dialog.showErrorBox("Error", "The requested file is not a valid example document.");
      return;
    }
    const assetsDir = app.isPackaged ? path.join(process.resourcesPath, "assets") : path.join(app.getAppPath(), "public", "assets");
    const pdfPath = path.normalize(path.join(assetsDir, filename));
    if (!pdfPath.startsWith(assetsDir + path.sep) && pdfPath !== assetsDir) {
      console.error("Path traversal attempt detected");
      return;
    }
    try {
      await shell.openPath(pdfPath);
    } catch (err) {
      console.error(`Failed to open PDF: ${pdfPath}`, err);
      dialog.showErrorBox("Error", `Could not open the file: ${pdfPath}`);
    }
  });
  ipcMain.handle("get-asset-path", (event, filename) => {
    if (typeof filename !== "string" || !filename) return "";
    const safeName = filename.replace(/\\/g, "/");
    const normalized = path.normalize(safeName).replace(/\\/g, "/");
    if (normalized.startsWith("..") || normalized.includes("/../") || path.isAbsolute(normalized)) {
      console.warn("[security] get-asset-path: blocked traversal attempt:", filename);
      return "";
    }
    const ALLOWED_EXTENSIONS2 = /* @__PURE__ */ new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".bmp", ".JPG", ".JPEG", ".PNG"]);
    const ext = path.extname(normalized);
    if (!ALLOWED_EXTENSIONS2.has(ext)) {
      console.warn("[security] get-asset-path: blocked disallowed extension:", ext);
      return "";
    }
    const encodedName = normalized.split("/").map((s) => encodeURIComponent(s)).join("/");
    {
      return `${"http://localhost:5173"}/assets/${encodedName}`;
    }
  });
  ipcMain.handle("generate-iogc-pdf", async (event, data, options) => {
    if (!generateIogcPdf) return { success: false, error: "IOGC PDF generation is not available in this build." };
    const assetsDir = app.isPackaged ? path.join(process.resourcesPath, "assets") : path.join(app.getAppPath(), "assets");
    try {
      const result = await generateIogcPdf(data, assetsDir, options || {});
      return { success: true, buffer: result.buffer, filename: result.filename };
    } catch (err) {
      console.error("IOGC PDF generation failed:", err);
      return { success: false, error: err.message };
    }
  });
  const resolveDialogPath = (defaultPath) => {
    if (!defaultPath) return app.getPath("documents");
    if (path.isAbsolute(defaultPath)) return defaultPath;
    return path.join(app.getPath("documents"), defaultPath);
  };
  ipcMain.handle("save-project", async (event, data, defaultPath) => {
    const window = BrowserWindow.getFocusedWindow();
    let filters = [{ name: "Project Files", extensions: ["json"] }];
    const ext = defaultPath ? path.extname(defaultPath).toLowerCase() : "";
    if (ext === ".spdfr") filters = [{ name: "SaskPower DFR Project", extensions: ["spdfr"] }];
    else if (ext === ".dfr") filters = [{ name: "X-TES DFR Project", extensions: ["dfr"] }];
    else if (ext === ".plog") filters = [{ name: "X-TES Photo Log", extensions: ["plog"] }];
    else if (ext === ".clog") filters = [{ name: "X-TES Combine Logs", extensions: ["clog"] }];
    else if (ext === ".iogc") filters = [{ name: "IOGC Audit File", extensions: ["iogc"] }];
    const { filePath } = await dialog.showSaveDialog(window, {
      title: "Save Project",
      defaultPath: resolveDialogPath(defaultPath),
      filters
    });
    if (filePath) {
      const onServer = await isNetworkPath(filePath).catch(() => false);
      const written = onServer ? await checkedWrite(filePath, data, { onProgress: saveProgressTo(event, filePath) }) : await safeWriteFile(filePath, data, saveProgressTo(event, filePath));
      const result = await withNetworkFlag(written, filePath);
      if (result.success && !onServer) noteFile(filePath, Buffer.from(data));
      else saveLog(`save-as failed report=${logId(filePath)} code=${result.code || "-"}`);
      return result.success ? { ...result, path: filePath } : result;
    }
    return { success: false };
  });
  ipcMain.handle("is-network-path", async (_event, filePath) => isNetworkPath(filePath).catch(() => false));
  initRecoveryStore(app.getPath("userData"));
  const guarded = (fn) => async (_event, ...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      console.error("Recovery store error:", err);
      return null;
    }
  };
  ipcMain.handle("recovery-save", guarded((id, meta, payload) => saveRecovery(id, meta, payload)));
  ipcMain.handle("recovery-clear", guarded((id) => clearRecovery(id)));
  ipcMain.handle("recovery-list", guarded(() => listRecovery()));
  ipcMain.handle("recovery-read", guarded((id) => readRecovery(id)));
  ipcMain.handle("pending-save", guarded((targetPath, meta, payload) => savePending(targetPath, meta, payload)));
  ipcMain.handle("pending-clear", guarded((targetPath) => clearPending(targetPath)));
  ipcMain.handle("pending-list", guarded(() => listPending()));
  ipcMain.handle("pending-read", guarded((targetPath) => readPending(targetPath)));
  initServerLinks(app.getPath("userData"));
  initVersions(app.getPath("userData"));
  ipcMain.handle("link-get", (_e, p) => findLink(p));
  ipcMain.handle("link-status", guarded((p) => linkStatus(p)));
  ipcMain.handle("link-unlink", guarded((p) => unlink(p)));
  ipcMain.handle("linked-save", async (event, p, data, force, meta) => {
    try {
      const t0 = Date.now();
      const link = findLink(p);
      const r = await linkedSave(p, data, { force: !!force, meta: meta || {}, onProgress: link ? saveProgressTo(event, link.serverPath) : void 0 });
      if (r.linked) {
        saveLog(`linked save report=${logId(r.serverPath)} local=${r.local?.success ? "ok" : "FAILED"} server=${r.server}${r.busy ? " (busy)" : ""}${r.paused ? " (paused)" : ""} ms=${Date.now() - t0}`);
        const pending = await readPending(r.serverPath).catch(() => null);
        prune(r.localPath, !!pending).catch(() => {
        });
      }
      return r;
    } catch (err) {
      console.error("Linked save failed:", err);
      return { linked: true, local: { success: false, error: err.message } };
    }
  });
  ipcMain.handle("move-to-server", async (event, localPath, targetPath, data, mode) => {
    try {
      const r = await moveToServer(localPath, targetPath, data, mode, saveProgressTo(event, targetPath));
      saveLog(`move to server report=${logId(r.serverPath || targetPath)} result=${r.success ? "ok" : r.exists ? "name taken" : "FAILED"}`);
      return r;
    } catch (err) {
      console.error("Move to server failed:", err);
      return { success: false, error: err.message };
    }
  });
  ipcMain.handle("link-relink", async (event, p, targetPath, data) => {
    try {
      return await relink(p, targetPath, data, saveProgressTo(event, targetPath));
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
  ipcMain.handle("link-adopt", guarded((p, myData) => adoptServerVersion(p, myData)));
  ipcMain.handle("link-all", () => allLinks().map((l) => ({ localPath: l.localPath, serverPath: l.serverPath })));
  ipcMain.handle("link-find-moved", guarded((p) => findMovedLocalCopy(p)));
  ipcMain.handle("link-reconnect", guarded((oldLocal, newLocal) => reconnectLocalCopy(oldLocal, newLocal)));
  ipcMain.handle("catch-up-now", guarded(() => catchUpNow(notifyCatchUp, { force: true, log: saveLog })));
  ipcMain.handle("lock-acquire", guarded((p, force) => acquireLock(p, !!force)));
  ipcMain.handle("lock-release", guarded((p) => releaseLock(p)));
  ipcMain.handle("versions-list", guarded((p) => listVersions(p)));
  ipcMain.handle("versions-read", guarded((p, id) => readVersion(p, id)));
  ipcMain.handle("versions-storage", guarded(() => storageUsed()));
  ipcMain.handle("link-local-copy", guarded((serverPath, localPath, data) => createLocalCopy(serverPath, localPath, data)));
  const pauseFile = path.join(app.getPath("userData"), "server-writes-paused");
  setServerWritesPaused(fs.existsSync(pauseFile));
  ipcMain.handle("server-writes-paused", () => serverWritesPaused());
  ipcMain.handle("set-server-writes-paused", (_e, v) => {
    try {
      if (v) fs.writeFileSync(pauseFile, String(Date.now()));
      else fs.rmSync(pauseFile, { force: true });
    } catch {
    }
    setServerWritesPaused(!!v);
    saveLog(`server writes ${v ? "PAUSED" : "resumed"}`);
    if (!v) catchUpNow(notifyCatchUp, { force: true, log: saveLog });
    return serverWritesPaused();
  });
  ipcMain.handle("damaged-records", () => damagedRecords());
  startCatchUp(notifyCatchUp, saveLog);
  app.on("will-quit", () => releaseAllLocks());
  ipcMain.handle("choose-server-target", async (event, defaultPath, title, buttonLabel) => {
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    const ext = path.extname(defaultPath || "").slice(1) || "json";
    const { filePath } = await dialog.showSaveDialog(win, {
      title: title || "Move to server — choose the server folder",
      buttonLabel: buttonLabel || "Move here",
      defaultPath: resolveDialogPath(defaultPath),
      filters: [{ name: "Report", extensions: [ext] }]
    });
    return filePath || null;
  });
  ipcMain.handle("write-to-file", async (event, data, filePath, force) => {
    try {
      if (!filePath || !path.isAbsolute(filePath)) {
        return { success: false, error: "Invalid file path" };
      }
      const r = await checkedWrite(filePath, data, { force: !!force, onProgress: saveProgressTo(event, filePath) });
      if (!r.success) saveLog(`save failed report=${logId(filePath)} code=${r.code || "error"}`);
      else prune(filePath, !!await readPending(filePath).catch(() => null)).catch(() => {
      });
      return await withNetworkFlag(r, filePath);
    } catch (err) {
      console.error("Failed to write project to file:", err);
      return { success: false, error: err.message };
    }
  });
  async function pickProjectFile(fileType) {
    const window = BrowserWindow.getFocusedWindow();
    let filters = [];
    if (fileType === "plog") filters.push({ name: "Photo Log Files", extensions: ["plog", "clog"] });
    else if (fileType === "dfr") filters.push({ name: "DFR Standard Files", extensions: ["dfr"] });
    else if (fileType === "spdfr") filters.push({ name: "SaskPower DFR Files", extensions: ["spdfr"] });
    else if (fileType === "clog") filters.push({ name: "Combine Logs Files", extensions: ["clog"] });
    else if (fileType === "iogc") filters.push({ name: "IOGC Audit Files", extensions: ["iogc"] });
    else filters.push({ name: "All Project Files", extensions: ["plog", "dfr", "spdfr", "clog", "iogc"] });
    filters.push({ name: "All Files", extensions: ["*"] });
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: "Open Project",
      properties: ["openFile"],
      filters
    });
    if (filePaths && filePaths.length > 0) {
      const chosenPath = filePaths[0];
      const ext = path.extname(chosenPath).toLowerCase();
      if (!ALLOWED_EXTENSIONS.includes(ext)) {
        console.error("Blocked unexpected file type from dialog:", chosenPath);
        return null;
      }
      try {
        const data = await fs.promises.readFile(chosenPath, "utf-8");
        noteFile(chosenPath, Buffer.from(data));
        return { data, path: chosenPath };
      } catch (err) {
        console.error("Failed to read project file:", err);
        return null;
      }
    }
    return null;
  }
  ipcMain.handle("load-project", async (event, fileType) => (await pickProjectFile(fileType))?.data ?? null);
  ipcMain.handle("load-project-file", async (event, fileType) => pickProjectFile(fileType));
  ipcMain.handle("read-file", async (event, filePath) => {
    if (!filePath || typeof filePath !== "string") return { success: false, error: "Invalid path" };
    if (!path.isAbsolute(filePath)) {
      console.error(`Blocked relative path in read-file: ${filePath}`);
      return { success: false, error: "Absolute path required." };
    }
    const ext = path.extname(filePath).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      console.error(`Blocked attempt to read unauthorized file type: ${filePath}`);
      return { success: false, error: "Unauthorized file type." };
    }
    try {
      const data = fs.readFileSync(filePath, "utf-8");
      noteFile(filePath, Buffer.from(data));
      return { success: true, data, path: filePath };
    } catch (err) {
      console.error("Failed to read file:", err);
      return { success: false, error: err.message };
    }
  });
  ipcMain.handle("check-path-exists", async (event, filePath) => {
    if (!filePath || typeof filePath !== "string" || !path.isAbsolute(filePath)) return false;
    try {
      await fs.promises.access(filePath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle("show-item-in-folder", (event, filePath) => {
    if (!filePath || typeof filePath !== "string" || !path.isAbsolute(filePath)) {
      return { success: false, error: "Invalid path" };
    }
    shell.showItemInFolder(filePath);
    return { success: true };
  });
  ipcMain.handle("open-user-data-folder", () => {
    shell.openPath(app.getPath("userData"));
    return { success: true };
  });
  ipcMain.handle("print-pdf", async (event, data) => {
    try {
      const tempPath = path.join(os.tmpdir(), `xtec_print_${Date.now()}.pdf`);
      fs.writeFileSync(tempPath, Buffer.from(data));
      const printWindow = new BrowserWindow({
        width: 1e3,
        height: 800,
        title: "Print Preview",
        parent: mainWindow,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: false,
          plugins: true
        }
      });
      printWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      const fileUrl = "file:///" + tempPath.replace(/\\/g, "/");
      await printWindow.loadURL(fileUrl);
      printWindow.show();
      printWindow.on("closed", () => {
        try {
          fs.unlinkSync(tempPath);
        } catch {
        }
      });
      return { success: true };
    } catch (err) {
      console.error("Failed to open print preview:", err);
      return { success: false, error: err.message };
    }
  });
  ipcMain.handle("open-pdf-preview", async (event, data) => {
    try {
      const tempPath = path.join(os.tmpdir(), `xtec_preview_${Date.now()}.pdf`);
      fs.writeFileSync(tempPath, Buffer.from(data));
      const previewWindow = new BrowserWindow({
        width: 1e3,
        height: 800,
        title: "PDF Preview",
        parent: mainWindow,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: false,
          plugins: true
        }
      });
      previewWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      await previewWindow.loadURL("file:///" + tempPath.replace(/\\/g, "/"));
      previewWindow.show();
      previewWindow.on("closed", () => {
        try {
          fs.unlinkSync(tempPath);
        } catch {
        }
      });
      return { success: true };
    } catch (err) {
      console.error("Failed to open PDF preview:", err);
      return { success: false, error: err.message };
    }
  });
  ipcMain.handle("write-pdf-temp", async (event, data) => {
    try {
      const tempPath = path.join(os.tmpdir(), `xtec_preview_${Date.now()}.pdf`);
      fs.writeFileSync(tempPath, Buffer.from(data));
      return "file:///" + tempPath.replace(/\\/g, "/");
    } catch (err) {
      console.error("Failed to write temp PDF:", err);
      return null;
    }
  });
  ipcMain.handle("delete-pdf-temp", async (event, fileUrl) => {
    try {
      if (typeof fileUrl !== "string") return;
      const filePath = fileUrl.replace(/^file:\/\/\//, "").replace(/\//g, path.sep);
      const resolved = path.resolve(filePath);
      const tmpDir = os.tmpdir();
      if (resolved.startsWith(tmpDir) && path.basename(resolved).startsWith("xtec_preview_")) {
        fs.unlinkSync(resolved);
      }
    } catch {
    }
  });
  ipcMain.handle("save-pdf", async (event, data, defaultPath) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePath } = await dialog.showSaveDialog(window, {
      title: "Save PDF",
      defaultPath: resolveDialogPath(defaultPath || "photolog.pdf"),
      filters: [{ name: "PDF Files", extensions: ["pdf"] }]
    });
    if (filePath) {
      const result = await safeWriteFile(filePath, Buffer.from(data), void 0, { allowInPlace: true });
      return result.success ? { ...result, path: filePath } : result;
    }
    return { success: false };
  });
  ipcMain.handle("save-zip-file", async (event, data, defaultPath) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePath } = await dialog.showSaveDialog(window, {
      title: "Save Photos As...",
      defaultPath: resolveDialogPath(defaultPath),
      filters: [{ name: "Zip Files", extensions: ["zip"] }]
    });
    if (filePath) {
      const result = await safeWriteFile(filePath, Buffer.from(data), void 0, { allowInPlace: true });
      return result.success ? { ...result, path: filePath } : result;
    }
    return { success: false };
  });
  ipcMain.handle("load-multiple-projects", async (event) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: "Import Photos from Files",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "All Project Files", extensions: ["plog", "dfr", "spdfr", "json", "clog", "iogc", "pdf"] },
        { name: "Photo Log Files", extensions: ["plog", "clog"] },
        { name: "DFR Files", extensions: ["dfr", "spdfr"] },
        { name: "DFR PDFs", extensions: ["pdf"] },
        { name: "IOGC Files", extensions: ["iogc"] },
        { name: "JSON files", extensions: ["json"] },
        { name: "All Files", extensions: ["*"] }
      ]
    });
    if (filePaths && filePaths.length > 0) {
      try {
        const filesContent = filePaths.map((filePath) => {
          const ext = path.extname(filePath).toLowerCase();
          if (ext === ".pdf") {
            return "data:application/pdf;base64," + fs.readFileSync(filePath).toString("base64");
          }
          if (!ALLOWED_EXTENSIONS.includes(ext)) {
            throw new Error("Unauthorized file type selected");
          }
          return fs.readFileSync(filePath, "utf-8");
        });
        return { success: true, data: filesContent, names: filePaths.map((p) => path.basename(p)) };
      } catch (err) {
        console.error("Failed to read project files:", err);
        return { success: false, error: err.message };
      }
    }
    return { success: false, data: [] };
  });
  ipcMain.handle("open-package-file", async (event) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: "Open Project Package",
      properties: ["openFile"],
      filters: [
        { name: "X-TEC Project Package", extensions: ["zip"] },
        { name: "All Files", extensions: ["*"] }
      ]
    });
    if (filePaths && filePaths.length > 0) {
      try {
        const buf = fs.readFileSync(filePaths[0]);
        return { success: true, data: buf.toString("base64"), path: filePaths[0] };
      } catch (err) {
        console.error("Failed to read package file:", err);
        return { success: false, error: err.message };
      }
    }
    return { success: false };
  });
  ipcMain.handle("select-extract-folder", async (event) => {
    const window = BrowserWindow.getFocusedWindow();
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: "Choose Extraction Folder",
      properties: ["openDirectory", "createDirectory"]
    });
    if (filePaths && filePaths.length > 0) {
      return { success: true, path: filePaths[0] };
    }
    return { success: false };
  });
  ipcMain.handle("extract-package-to-folder", async (event, folderPath, files) => {
    if (!folderPath || typeof folderPath !== "string" || !path.isAbsolute(folderPath)) {
      return { success: false, error: "Invalid destination folder path." };
    }
    if (!Array.isArray(files)) {
      return { success: false, error: "Invalid files list." };
    }
    const normalizedFolder = path.normalize(folderPath);
    try {
      for (const file of files) {
        if (!file.relativePath || typeof file.relativePath !== "string") continue;
        const destPath = path.normalize(path.join(normalizedFolder, file.relativePath));
        if (!destPath.startsWith(normalizedFolder + path.sep) && destPath !== normalizedFolder) {
          console.warn("[security] extract-package: blocked traversal attempt:", file.relativePath);
          continue;
        }
        const destDir = path.dirname(destPath);
        fs.mkdirSync(destDir, { recursive: true });
        const data = Buffer.from(file.dataBase64, "base64");
        fs.writeFileSync(destPath, data);
      }
      return { success: true };
    } catch (err) {
      console.error("Failed to extract package:", err);
      return { success: false, error: err.message };
    }
  });
  const MEDIA_PATTERNS = [
    { proc: "Spotify", re: /^(.+?) - (.+)$/, swap: true },
    { proc: "TIDAL", re: /^(.+?) - (.+?) \| TIDAL$/, swap: false },
    { proc: "foobar2000", re: /^\[(.+?)\] (.+?) - foobar2000/, swap: true },
    { proc: "vlc", re: /^(.+?) - VLC media player$/, swap: false, noArtist: true },
    { proc: "iTunes", re: /^(.+?) - iTunes$/, swap: false, noArtist: true },
    { proc: "chrome", re: /^(.+?) - YouTube/, swap: false, artist: "YouTube" },
    { proc: "msedge", re: /^(.+?) - YouTube/, swap: false, artist: "YouTube" },
    { proc: "firefox", re: /^(.+?) - YouTube/, swap: false, artist: "YouTube" }
  ];
  function parseTasklist(csv) {
    for (const line of csv.split("\n")) {
      const parts = line.trim().match(/^"([^"]+)","[^"]*","[^"]*","[^"]*","[^"]*","[^"]*","[^"]*","[^"]*","([^"]+)"/);
      if (!parts) continue;
      const [, procName, title] = parts;
      if (!title || title === "N/A") continue;
      for (const p of MEDIA_PATTERNS) {
        if (!procName.toLowerCase().startsWith(p.proc.toLowerCase())) continue;
        const m = title.match(p.re);
        if (!m) continue;
        let t, a;
        if (p.artist) {
          t = m[1];
          a = p.artist;
        } else if (p.noArtist) {
          t = m[1];
          a = "";
        } else if (p.swap) {
          a = m[1];
          t = m[2];
        } else {
          t = m[1];
          a = m[2];
        }
        return { active: true, isPlaying: true, title: t.trim(), artist: a.trim(), appId: procName, thumbnail: "" };
      }
    }
    return null;
  }
  ipcMain.handle("get-media-info", () => new Promise((resolve) => {
    if (process.platform === "darwin") {
      const script = [
        'set output to "inactive"',
        "try",
        '  tell application "System Events"',
        "    set running_apps to name of every process",
        "  end tell",
        '  if "Spotify" is in running_apps then',
        '    tell application "Spotify"',
        "      if player state is playing then",
        `        set output to "spotify|" & current track's name & "|" & current track's artist`,
        "      else if player state is paused then",
        '        set output to "spotify-paused||"',
        "      end if",
        "    end tell",
        "  end if",
        '  if output is "inactive" and "Music" is in running_apps then',
        '    tell application "Music"',
        "      if player state is playing then",
        `        set output to "music|" & current track's name & "|" & current track's artist`,
        "      end if",
        "    end tell",
        "  end if",
        "end try",
        "return output"
      ].join("\n");
      execFile("osascript", ["-e", script], { timeout: 4e3 }, (err, stdout) => {
        if (err) {
          resolve({ active: false });
          return;
        }
        const raw = (stdout || "").trim();
        if (!raw || raw === "inactive") {
          resolve({ active: false });
          return;
        }
        if (raw.startsWith("spotify-paused")) {
          resolve({ active: true, isPlaying: false, paused: true });
          return;
        }
        const parts = raw.split("|");
        resolve({ active: true, isPlaying: true, title: (parts[1] || "").trim(), artist: (parts[2] || "").trim() });
      });
      return;
    }
    const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const cmd = [
      `$r=$null;$paused=$false`,
      // Check dedicated media apps — match title for playing, detect process-exists for paused
      `foreach($n in @('Spotify','TIDAL','vlc','foobar2000','iTunes')){$procs=Get-Process -Name $n -EA 0;if($procs){$p=$procs|Where-Object{$_.MainWindowTitle}|Select-Object -First 1;if($p){$r=[PSCustomObject]@{name=$p.ProcessName;title=$p.MainWindowTitle};break}else{$paused=$true;$r=[PSCustomObject]@{name=$n;title=''};break}}}`,
      // Browser YouTube
      `if(-not $r){foreach($n in @('chrome','msedge','firefox')){$p=Get-Process -Name $n -EA 0|Where-Object{$_.MainWindowTitle -match 'YouTube'}|Select-Object -First 1;if($p){$r=[PSCustomObject]@{name=$p.ProcessName;title=$p.MainWindowTitle};break}}}`,
      `if($r){ConvertTo-Json -Compress ([PSCustomObject]@{name=$r.name;title=$r.title;paused=$paused})}else{Write-Output '{"active":false}'}`
    ].join(";");
    execFile(
      ps,
      ["-NonInteractive", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmd],
      { timeout: 5e3, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve({ active: false });
          return;
        }
        const raw = stdout.trim();
        if (!raw) {
          resolve({ active: false });
          return;
        }
        try {
          const obj = JSON.parse(raw);
          if (obj.active === false) {
            resolve({ active: false });
            return;
          }
          if (obj.paused) {
            resolve({ active: true, isPlaying: false, paused: true });
            return;
          }
          const parsed = parseTasklist(`"${obj.name}","","","","","","","","${obj.title}"`);
          if (parsed) {
            resolve(parsed);
            return;
          }
          const KNOWN_MEDIA = ["spotify", "tidal", "vlc", "foobar2000", "itunes"];
          if (KNOWN_MEDIA.some((n) => obj.name.toLowerCase().includes(n))) {
            resolve({ active: true, isPlaying: false, paused: true });
          } else {
            resolve({ active: false });
          }
        } catch {
          resolve({ active: false });
        }
      }
    );
  }));
  ipcMain.handle("get-album-art", async (event, title, artist) => {
    try {
      const q = encodeURIComponent(`${title} ${artist}`);
      const json = await fetch(`https://itunes.apple.com/search?term=${q}&media=music&limit=1`).then((r) => r.json());
      const artUrl = json?.results?.[0]?.artworkUrl100;
      if (!artUrl) return null;
      const highRes = artUrl.replace("100x100bb", "300x300bb");
      const imgRes = await fetch(highRes);
      const arrayBuf = await imgRes.arrayBuffer();
      const b64 = Buffer.from(arrayBuf).toString("base64");
      const mime = imgRes.headers.get("content-type") || "image/jpeg";
      return `data:${mime};base64,${b64}`;
    } catch (e) {
      console.error("[art] error:", e.message);
      return null;
    }
  });
  const VK = { playpause: 179, next: 176, prev: 177 };
  ipcMain.handle("media-key", (event, key) => new Promise((resolve) => {
    if (process.platform === "darwin") {
      const macActions = {
        playpause: "playpause",
        next: "next track",
        prev: "previous track"
      };
      const action = macActions[key];
      if (!action) {
        resolve(false);
        return;
      }
      const script = [
        "try",
        '  tell application "System Events"',
        "    set running_apps to name of every process",
        "  end tell",
        '  if "Spotify" is in running_apps then',
        `    tell application "Spotify" to ${action}`,
        '  else if "Music" is in running_apps then',
        `    tell application "Music" to ${action}`,
        "  end if",
        "end try"
      ].join("\n");
      execFile("osascript", ["-e", script], { timeout: 2e3 }, () => resolve(true));
      return;
    }
    if (!VK[key]) {
      resolve(false);
      return;
    }
    const vbs = `
      Dim WshShell : Set WshShell = CreateObject("WScript.Shell")
      WshShell.SendKeys Chr(${VK[key]})
    `;
    const tmp = path.join(os.tmpdir(), "xtec_mediakey.vbs");
    try {
      fs.writeFileSync(tmp, vbs);
    } catch {
      resolve(false);
      return;
    }
    const cscript = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cscript.exe");
    execFile(cscript, ["//NoLogo", tmp], { windowsHide: true, timeout: 2e3 }, () => resolve(true));
  }));
  ipcMain.handle("set-theme-source", (event, theme) => {
    nativeTheme.themeSource = theme;
  });
  ipcMain.handle("set-spellcheck-languages", (event, languages) => {
    try {
      if (!Array.isArray(languages) || !languages.every((lang) => typeof lang === "string")) {
        console.error("Invalid languages parameter");
        return { success: false, error: "Invalid languages parameter" };
      }
      session.defaultSession.setSpellCheckerLanguages(languages);
      return { success: true, languages };
    } catch (error) {
      console.error("Failed to set spell checker languages:", error);
      return { success: false, error: error.message };
    }
  });
  ipcMain.handle("get-spellcheck-languages", () => {
    try {
      const languages = session.defaultSession.getSpellCheckerLanguages();
      return { success: true, languages };
    } catch (error) {
      console.error("Failed to get spell checker languages:", error);
      return { success: false, error: error.message };
    }
  });
  ipcMain.handle("get-available-spellcheck-languages", () => {
    try {
      const languages = session.defaultSession.availableSpellCheckerLanguages;
      return { success: true, languages };
    } catch (error) {
      console.error("Failed to get available spell checker languages:", error);
      return { success: false, error: error.message };
    }
  });
  if (!app.isPackaged) {
    try {
      const { default: installExtension, REACT_DEVELOPER_TOOLS } = require("electron-devtools-installer");
      installExtension(REACT_DEVELOPER_TOOLS, { loadExtensionOptions: { allowFileAccess: true } }).then((name) => console.log(`[devtools] Installed: ${name}`)).catch((err) => console.warn("[devtools] Could not install React DevTools:", err.message));
    } catch (e) {
      console.warn("[devtools] electron-devtools-installer not available:", e.message);
    }
  }
  if (app.isPackaged) {
    const PROD_CSP = [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self' blob:",
      "frame-src blob: file:",
      "worker-src blob: 'self'",
      "object-src 'none'",
      "media-src 'none'",
      "base-uri 'self'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "manifest-src 'self'"
    ].join("; ");
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders ?? {},
          "Content-Security-Policy": [PROD_CSP]
        }
      });
    });
  }
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch((err) => {
  console.error("Fatal error during app startup:", err);
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
