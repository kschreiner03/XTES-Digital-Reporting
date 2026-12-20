# Move to Server — implementation status

Status of each item in the *Move to Server* spec (implementation and release checklist), as of 2026-12-16 (updated after adding report checks, same-report Replace, missing-local-copy recovery and Recent Projects badges).
**Built** = code and automated tests exist. **Partly** = built with a stated gap. **Open** = not built, or needs people, equipment or decisions outside the code (office share, IT, pilot, sign-off).
Nothing here certifies the build: the office, field and IT gates in the spec are all still open.

Code: `safeWrite.mjs`, `serverLinks.mjs`, `fileLock.mjs`, `catchUp.mjs`, `recoveryStore.mjs`, `versions.mjs` (main process); `components/save/*` (editors).
Tests: `safeWrite.test.ts`, `serverLinks.test.ts`, `catchUp.test.ts`, `saveProtocol.test.ts`, `recoveryStore.test.ts`, `crossPlatform.test.ts`, `protocolGaps.test.ts`.
Plain-language notes for staff and IT: `docs/saving/` (one per platform) (real temporary folders; a second computer is simulated by a lock file with another owner).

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
| Pending count on home screen + status bar; warn before export/package | Built | “N reports waiting for the server”; notice in PDF preview and Package Project; Recent Projects badges (On server / Waiting to upload / This computer only). |
| Log revision IDs, outcomes, timings, retry reasons; no content or client info | Built | `logs/save-log.txt` uses short report codes, not paths or names. |

## 9–10. Release tests, office/field sign-off, reliability and DR gates

| Item | Status |
|---|---|
| Automated: randomised save/outage/foreign-edit stress (150 steps), crash at journal / local / move / link boundaries, lock contention, takeover, fencing, decision table, version history, pause switch, damaged records, newer format, Mac share mounts, Windows name rules, clock differences | Built (427 tests total pass, run on macOS; Windows run **open** until CI is added) |
| Spec stress counts (10,000 cycles, 1,000 crashes / VPN cuts / concurrent clients, 500 corruption cases, 60–500 MB reports, 72 h offline, 7-day run) | **Open** — scale up the existing randomised tests; long runs need a dedicated machine |
| Two laptops on the office test share, different drive letters; DFR + IOGC; beta + production; disconnect during replace; IOGC session > 12 h | **Open** (office) |
| Power-loss test on supported storage; documented flush behaviour per Windows/SMB/VPN/OneDrive combination | **Open** (IT) |
| Independent backup and restore drill; RPO/RTO | **Open** (IT) |
| Upgrade/rollback with pending uploads; operational pause switch | Partly — pause switch built (Settings → Saving to the Server); upgrade/rollback exercise **open** |
| Pilot with 1–2 employees for a week; daily metrics; sign-offs (maintainer, IT, reporting lead) | **Open** |

## Windows and Mac on the same share (added 2026-12-17)

| Item | Status | Notes |
|---|---|---|
| Recognise the share on every platform | Built | Windows: UNC + mapped drives. macOS: `/Volumes/…` mounts of type smbfs/afpfs/nfs/webdav from `mount`. Linux: cifs/smb3/nfs in `/proc/mounts`. Refreshed every minute (shares connect and disconnect while the app runs). |
| Safety doesn't depend on recognising the share | Built | Every save (Save, Save As, catch-up) runs the conflict check and the write lock wherever the file is. Recognition only adds badges, the pause switch, missing-file protection and Move to server. |
| Save As onto an existing file | Built | Goes through the checked write. The user confirmed Replace in the dialog, so a file changed meanwhile is replaced with the other version kept beside it. |
| Clock differences between computers | Built | A lock is abandoned only after this computer has itself watched it go unrenewed for the lease (its own clock), or when its time is more than 10 minutes beyond the lease. After a crash, others may wait up to ~1 minute longer for the write lock, and see the “open on another laptop” notice for up to ~13 minutes (they can still Edit anyway). |
| Names and paths every computer can open | Built | New files (Save As, Move to server) are checked against Windows rules on every platform: `< > : " / \ | ? *`, control characters, trailing space or full stop, reserved names (CON, NUL, COM1…), name > 255, and the full path as Windows sees it (`\\server\share\…`) > 259. |
| Mac `._name` helper files on the share | Built | Opening one says it isn't a report and names the real file; Import skips them. Lock markers are hidden in Finder (`chflags hidden`) as well as Explorer. |
| Mac keeps its `/Volumes` path for linked reports | Built | A `\\server` path can't be opened on a Mac. Links are per computer, so this needs no cross-platform record. If the share mounts under another name (e.g. `/Volumes/Projects-1`), the report shows as missing and can be relinked. |
| Tests on Windows and macOS in CI | **Open** | GitHub Actions matrix running `npm test` on windows-latest and macos-latest. |
| Office share with a Mac and a Windows PC | **Open** (office) | Checklist below. |

## Protocol gaps closed (2026-12-17)

Each part of the design was checked against an established protocol. Three gaps were closed:

| Gap | Established protocol | Status | Notes |
|---|---|---|---|
| Conflict check let a save through when there was no record of the opened version | Optimistic concurrency / HTTP `If-Match` (RFC 9110 §13.1.1); “precondition required” (RFC 6585 §3) | Built | No record → the save goes ahead only if the file is a version this computer saved (its version history, reason “save”); otherwise `ECONFLICT` + `unknownBase` and the user chooses (own dialog wording). The opened-version record is written to disk before the file is shown (no 500 ms window); limit raised from 2,000 to 5,000 files. One-time cost: after updating from 1.1.6 (no records), the first re-save of a file someone else could have changed asks once. |
| Apps on an older save protocol writing to the same share | File-format version numbers (as in SQLite's read/write version bytes) | Built | `protocolGate.mjs`: `.xtes-save-protocol.json` at the top of the share holds `minimumProtocol`. First writer stamps it; a lower number is raised; a higher one stops every server write (`EPROTOCOL`), the save stays on the PC and goes up after updating. Read-only share roots: nothing stamped, saving continues. **Limit:** 1.1.6 and older don't read it — retire them by updating everyone before the share is used with this version. |
| Same accented file name spelled two ways (macOS often uses decomposed Unicode) | Unicode normalisation, NFC (UAX #15) | Built | `safeWrite.pathKey` (resolve → NFC → lower case) for every record key: links, known versions, version history, waiting saves, write queue. Windows keys are unchanged (already NFC). |
| “Use theirs” undone later by the background upload | `If-Match` travels with the request | Built | Every waiting save records the version it was based on (`baseSha`) and goes up only over that version; “Use theirs” and newer saves take it off the queue and keep it in version history. |
| File version recorded from a time read after the contents | Optimistic concurrency | Built | A colleague's save during opening was missed. Times read after the contents are no longer recorded; the next save compares contents. |
| Empty lock file after a crash blocked every later save | Leases | Built | It expires like any other lock, and waiting always ends. |
| macOS answering from its cache; macOS replacing in two steps | Verify at the storage | Built | `readFresh` (uncached), `finishInterruptedReplace`, `replacing.json`. Found with a local SMB test server (impacket, corrected for exclusive create, file size, times and out-of-order writes), not the office server. |
| Writer that lost its lease during the replace | Fencing tokens (Kleppmann 2016) | **Not possible on a plain share** | The share can't reject a stale writer. Guarantee is “never lose a version” (history + read-back), not “never overwrite”. Storage that enforces it (SharePoint/OneDrive `If-Match` via Microsoft Graph) is the long-term option. |

### Office share checklist — one Windows PC and one Mac, same report on the share

1. Save on the PC, then save on the Mac without reopening: the Mac must show the conflict choices, and the PC's version must still be on the share.
2. Open an IOGC audit on the PC, then on the Mac: the Mac must say it's open on the PC (user and computer name).
3. Start saving a large report on the Mac and turn off its Wi-Fi mid-save: the save must be kept on the Mac and finish after reconnecting; the share must have the old or the new version, never a broken one.
4. Rename or move the report on the PC, then save on the Mac: the Mac must show the missing-file choices and must not recreate the old file.
5. Save the same report on both within a few seconds of each other, several times: never a lost save; one of them waits or gets the conflict choices.
6. Check Explorer on the PC: no `~$…` files left behind once both have closed the report; `._…` files may appear (made by macOS) and must not open as reports.
7. Settings → pause server writes on the Mac, save: kept on the Mac, nothing written to the share.

## Scope of protection

The server write lock is cooperative: it protects writers using this app (any version with this code). File Explorer, sync tools and older app versions don’t take part. Overwrite protection on the office share is not promised until it has been tested there (spec §3, §10).
