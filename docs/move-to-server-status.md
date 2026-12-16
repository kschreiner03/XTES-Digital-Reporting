# Move to Server — implementation status

Status of each item in the *Move to Server* spec (implementation and release checklist), as of 2026-12-16 (updated after adding report checks, same-report Replace, missing-local-copy recovery and Recent Projects badges).
**Built** = code and automated tests exist. **Partly** = built with a stated gap. **Open** = not built, or needs people, equipment or decisions outside the code (office share, IT, pilot, sign-off).
Nothing here certifies the build: the office, field and IT gates in the spec are all still open.

Code: `safeWrite.mjs`, `serverLinks.mjs`, `fileLock.mjs`, `catchUp.mjs`, `recoveryStore.mjs`, `versions.mjs` (main process); `components/save/*` (editors).
Tests: `safeWrite.test.ts`, `serverLinks.test.ts`, `catchUp.test.ts`, `saveProtocol.test.ts`, `recoveryStore.test.ts` (real temporary folders; a second computer is simulated by a lock file with another owner).

## Changes to the original plan

| Item | Status | Notes |
|---|---|---|
| Remove in-place fallback for report writes | Built | Reports fail with the reason and leave the file untouched (`ENOCREATE`). PDF/zip exports keep the fallback (opt-in). |
| Conflict checks + exclusive write coordination before background uploads | Built | Server write lock on the share (`fileLock.withServerWriteLock`): exclusive create, renewed lease, fencing before publish, held through check → backup → replace → verify → record. Cooperative only (see Scope). |
| Record save intent before replacing the local copy; recover at startup | Built | The waiting-saves store is the journal: a linked save is recorded before the local file is replaced; catch-up finishes it (local first, then server). |
| Version history before daily use; detect external local changes | Built | `versions.mjs`; local copy changed outside the app is kept beside it before replacing. |
| IOGC open-file warning separate from the write lock | Built | Different files (`~$name.lock` vs `~$name.writing`). |

## 1. Local save and recovery

| Item | Status | Notes |
|---|---|---|
| Versioned link record (report ID, local path, UNC path, synced hash, local hash, upload time) | Built | `server-links.json` `{ format: 1, links }`; link `id`, `localSha`, `serverSha/size/mtime`, `lastUploadAt`. Stored in app data, not in the report. |
| Consistent snapshot; validate schema, required fields, photo references; revision ID + SHA-256 | Built | `components/save/validateReport.ts` checks each report kind’s structure and that every photo’s image is stored in the file before anything is written; SHA-256 revision per save. |
| Stage snapshot + journal destination, revision, expected server hash before replacing local | Partly | Staged with destination and revision; expected server hash is the link’s `serverSha`. **Open:** link generation in the record. |
| Unexpected local changes → keep both | Built | “changed outside the app” copy beside the local file. |
| Temp file, flush, verify, replace; read back before acknowledging | Built | `atomically` + SHA-256 read-back. |
| Persist pending upload before retiring the journal; reconcile at startup; keep ambiguous entries | Built | Damaged records are moved to `PendingSaves/Damaged`, never reused or deleted. |
| AutoRecover independent of manual saves; max interval while typing | Built | 8 s after a pause, at least every 60 s while typing. |

## 2. Move to Server

| Item | Status | Notes |
|---|---|---|
| Keep laptop copy; UNC conversion; validate folder, name, permissions, path length | Built | |
| New destination: no-replace publish; Keep both / Cancel; replace only after confirming and preserving prior | Built | Existence re-checked under the write lock; Replace is offered only when the file there is the same report (project number, name and date); prior version kept before Replace. |
| Record pending move before upload; activate link after verified publish; crash recovery without duplicate | Built | Tested. |
| Direct network Save As through the same protections; offer offline copy | Built | Save As to a network path uses the write lock and checks; then offers “Keep a copy on this PC”. |

## 3. Coordinate writes across computers

| Item | Status | Notes |
|---|---|---|
| Same exclusive protocol for saves, retries, moves, conflict decisions, beta + production | Built (code) / **Open (office share test)** | Must be verified on the actual office share (SMB exclusive create, behaviour on disconnect). |
| Acquire before reading server hash; hold through backup, replace, verify, record; release on every path | Built | |
| Recheck generation/revision under lock; fence expired writers | Partly | Fencing check before publish. **Open:** a writer that lost its lease *during* the replace can’t be stopped mid-write (cooperative lock limit); link generation. |
| Decision table; release lock before prompting; recheck before applying | Built | The lock is never held during a prompt; choices re-run the whole protocol. |
| Publish only by safe replace; verify hash; clear only matching queue entry | Built | `clearPendingIf(savedAt)`; tested. |
| Timeout = unknown outcome; no competing write until settled | Built | Timed-out writes keep the per-file queue and server lock until they end (max 10 min). |

## 4. Background uploads

| Item | Status | Notes |
|---|---|---|
| Durable, versioned queue; migrate; quarantine damaged | Built | `format: 1`; newer-format entries are left alone; damaged ones set aside and reported. |
| Newest complete snapshot per report + in-flight | Built | |
| Startup + per-entry back-off 30 s, 1, 2, 5, 10 min | Built | Scan every minute respects each entry’s next try. |
| One upload at a time; 45 s + 2 s/MB timeout | Built (code) / **Open (measure on office VPN)** | |
| Next day leaves yesterday’s upload; unlink/relink invalidates stale jobs | Built | Tested. |

## 5. Version history

| Item | Status | Notes |
|---|---|---|
| Keep verified previous version before replace / conflict; stop if backup fails | Built | Tested. |
| Retention 10 + 30 daily; measure storage | Built (trial values) / **Open (confirm retention with the company, measure photo-heavy reports)** | Storage shown in Settings. |
| Restore as a new revision; never prune only copy, conflicts or pending | Built | File → Version history… opens a version as unsaved changes. |

## 6. Missing files and relinking

| Item | Status | Notes |
|---|---|---|
| Relink renamed local copies by hash, with confirmation | Built | Exact hash match only; asks first. |
| Local file gone: check pending/recovery before restoring from server | Built | On open, the newest of the waiting upload and AutoRecover copies is offered first; the server copy only if nothing newer is on this PC. |

## 7. IOGC editing warning

| Item | Status | Notes |
|---|---|---|
| Show active editor; read-only or Edit anyway; recheck on reconnect | Built | |
| Unique session ID + renewable heartbeat; only owner releases | Built | Renewed every minute; ended only when renewal stops for 3 min. |
| Edit anyway never bypasses the write protocol | Built | |

## 8. Status and diagnostics

| Item | Status | Notes |
|---|---|---|
| Status wording (table) | Built | Status bar. |
| Pending count on home screen + status bar; warn before export/package | Built | “N reports waiting for the server”; notice in PDF preview and Package Project; Recent Projects badges (On server / Waiting to upload / This PC only). |
| Log revision IDs, outcomes, timings, retry reasons; no content or client info | Built | `logs/save-log.txt` uses short report codes, not paths or names. |

## 9–10. Release tests, office/field sign-off, reliability and DR gates

| Item | Status |
|---|---|
| Automated: randomised save/outage/foreign-edit stress (150 steps), crash at journal / local / move / link boundaries, lock contention, takeover, fencing, decision table, version history, pause switch, damaged records, newer format | Built (371 tests total pass) |
| Spec stress counts (10,000 cycles, 1,000 crashes / VPN cuts / concurrent clients, 500 corruption cases, 60–500 MB reports, 72 h offline, 7-day run) | **Open** — scale up the existing randomised tests; long runs need a dedicated machine |
| Two laptops on the office test share, different drive letters; DFR + IOGC; beta + production; disconnect during replace; IOGC session > 12 h | **Open** (office) |
| Power-loss test on supported storage; documented flush behaviour per Windows/SMB/VPN/OneDrive combination | **Open** (IT) |
| Independent backup and restore drill; RPO/RTO | **Open** (IT) |
| Upgrade/rollback with pending uploads; operational pause switch | Partly — pause switch built (Settings → Saving to the Server); upgrade/rollback exercise **open** |
| Pilot with 1–2 employees for a week; daily metrics; sign-offs (maintainer, IT, reporting lead) | **Open** |

## Scope of protection

The server write lock is cooperative: it protects writers using this app (any version with this code). File Explorer, sync tools and older app versions don’t take part. Overwrite protection on the office share is not promised until it has been tested there (spec §3, §10).
