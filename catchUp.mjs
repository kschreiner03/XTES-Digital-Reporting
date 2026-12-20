// Background catch-up: finishes saves that were waiting for the server (PendingSaves),
// whether or not their report is open, at startup and then every minute.
//
// For each waiting save:
//   - server folder unreachable  → try again later, waiting longer each time
//                                  (30 s, 1, 2, 5, then every 10 min) so a long time
//                                  offline doesn't keep the laptop busy;
//   - server copy changed by someone else → stop; marked "needs your choice" until the
//                                  user opens the report and chooses (never overwritten);
//   - server file moved or deleted → stop; marked "missing" (never recreated);
//   - otherwise                   → write it (safe write + read-back check), then remove
//                                  the waiting copy — only if it wasn't replaced by a newer
//                                  save during the upload.
// Each result is reported through `notify` so the app can show it.
import * as recovery from './recoveryStore.mjs';
import crypto from 'crypto';
import { finishWaitingSave, repairInterrupted, serverWritesPaused } from './serverLinks.mjs';
/** Short code for a report in logs (no paths or names in the log). */
export const logId = (p) => crypto.createHash('sha1').update(String(p).toLowerCase()).digest('hex').slice(0, 8);

const BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000];
const attempts = new Map(); // targetPath -> { failures, nextAt }
let running = false;
let timer = null;

/** Run one pass now. `force` ignores the waiting times (the "Try now" button). */
export async function catchUpNow(notify, { force = false, log } = {}) {
  if (running) return { busy: true };
  running = true;
  const results = [];
  try {
    if (!serverWritesPaused()) await repairInterrupted();
    const entries = (await recovery.listPending()) || [];
    for (const meta of entries) {
      const target = meta.targetPath;
      if (!target) continue;
      if (!force && (meta.status === 'conflict' || meta.status === 'missing')) continue; // waiting for the user
      if (meta.format && meta.format > 1) continue;  // written by a newer app version: leave it alone
      if (serverWritesPaused()) break;               // operational pause: keep everything waiting
      const a = attempts.get(target);
      if (!force && a && Date.now() < a.nextAt) continue;
      const entry = await recovery.readPending(target);
      if (!entry) continue;
      const outcome = await finishWaitingSave(target, entry.payload, entry.meta).catch(() => 'error');
      // Replaced or withdrawn while it was being sent (a newer save, "Use theirs"): nothing to report.
      const still = outcome === 'saved' || (await recovery.readPending(target))?.meta.savedAt === entry.meta.savedAt;
      if (!still) { attempts.delete(target); continue; }
      results.push({ targetPath: target, outcome });
      log?.(`catch-up report=${logId(target)} rev=${meta.revision || '-'} outcome=${outcome} waited=${Math.round((Date.now() - meta.savedAt) / 1000)}s`);
      if (outcome === 'saved') {
        attempts.delete(target);
        await recovery.clearPendingIf(target, entry.meta.savedAt);
        notify?.({ type: 'uploaded', targetPath: target, filePath: meta.filePath, title: meta.title, waitingSince: meta.savedAt });
      } else if (outcome === 'conflict' || outcome === 'missing') {
        attempts.delete(target);
        await recovery.markPending(target, { status: outcome });
        notify?.({ type: outcome, targetPath: target, filePath: meta.filePath, title: meta.title });
      } else {
        const failures = (a?.failures || 0) + 1;
        attempts.set(target, { failures, nextAt: Date.now() + BACKOFF_MS[Math.min(failures - 1, BACKOFF_MS.length - 1)] });
      }
    }
  } finally {
    running = false;
  }
  notify?.({ type: 'pass', results });
  return { results };
}

/** Start the background catch-up: shortly after startup, then every minute. */
export function startCatchUp(notify, log) {
  stopCatchUp();
  setTimeout(() => catchUpNow(notify, { log }), 5_000);
  timer = setInterval(() => catchUpNow(notify, { log }), 60_000);
}
export function stopCatchUp() { if (timer) clearInterval(timer); timer = null; }
