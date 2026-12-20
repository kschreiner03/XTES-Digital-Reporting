// @vitest-environment node
// The save protocol from the Move to Server spec: cross-computer write lock and fencing,
// the decision table, the journal (recording a save before replacing anything), crash
// recovery at each boundary, version history, and a randomised stress run.
// Real temporary folders stand in for the laptop and the server share; a second
// "computer" is simulated by a lock file with another owner.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as links from './serverLinks.mjs';
import { isNetworkPath } from './safeWrite.mjs';
import * as recovery from './recoveryStore.mjs';
import * as versions from './versions.mjs';
import * as lock from './fileLock.mjs';
import { catchUpNow } from './catchUp.mjs';

let root: string, laptop: string, server: string, appData: string;
const read = (p: string) => fs.readFileSync(p, 'utf8');
const report = (v: string | number) => JSON.stringify({ headerData: { projectName: 'Test', v: String(v) } });

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'xtec-protocol-'));
    laptop = path.join(root, 'laptop'); server = path.join(root, 'server'); appData = path.join(root, 'appdata');
    for (const d of [laptop, server, appData]) fs.mkdirSync(d);
    links.initServerLinks(appData);
    links._setReachTimeout(1500);
    recovery.initRecoveryStore(appData);
    versions.initVersions(appData);
    versions._setRetention(10, 30);
    lock._setWriteLockTimings({ lease: 60_000, heartbeat: 10_000, wait: 600 });
});
afterEach(() => { lock.releaseAllLocks(); fs.rmSync(root, { recursive: true, force: true }); });

async function moved(v: string | number = 1) {
    const local = path.join(laptop, 'day1.dfr');
    fs.writeFileSync(local, report(v));
    const m = await links.moveToServer(local, path.join(server, 'day1.dfr'), report(v));
    expect(m.success).toBe(true);
    return { local, remote: m.serverPath as string };
}
const otherComputerLock = (file: string, ageMs = 0) => {
    const lp = lock.writeLockPathFor(file);
    fs.writeFileSync(lp, JSON.stringify({ token: 'other', session: 'other', user: 'jane', machine: 'FIELD-07', at: Date.now() }));
    if (ageMs) { const t = new Date(Date.now() - ageMs); fs.utimesSync(lp, t, t); }
    return lp;
};

// Windows lists its network drives through PowerShell, which is slow to start the first time.
beforeAll(async () => { await isNetworkPath('C:\\x'); }, 30_000);

describe('server write lock (shared by every computer)', () => {
    it('waits while another computer is writing, and keeps the save waiting', async () => {
        const { local, remote } = await moved();
        otherComputerLock(remote);
        const r = await links.linkedSave(local, report(2));
        expect(r.server).toBe('unreachable');       // busy → stays recorded, retried later
        expect((r as any).busy).toBe(true);
        expect(read(remote)).toBe(report(1));        // untouched
        expect(read(local)).toBe(report(2));         // laptop copy saved
        expect(await recovery.readPending(remote)).not.toBeNull();
    });

    it('takes over a lock abandoned by a crashed or disconnected writer', async () => {
        const { local, remote } = await moved();
        otherComputerLock(remote, 2 * 3600_000);     // not renewed for 2 hours: beyond any clock difference
        expect((await links.linkedSave(local, report(2))).server).toBe('saved');
        expect(read(remote)).toBe(report(2));
        expect(fs.existsSync(lock.writeLockPathFor(remote))).toBe(false); // released
    });

    it("doesn't trust the other computer's clock: a lock that only looks old is not taken over", async () => {
        // The writer's clock is 2 minutes behind this computer's, so its live lock looks 2 minutes stale.
        const { local, remote } = await moved();
        otherComputerLock(remote, 2 * 60_000);
        const r = await links.linkedSave(local, report(2));
        expect(r.server).toBe('unreachable');
        expect((r as any).busy).toBe(true);
        expect(read(remote)).toBe(report(1));
    });

    it('takes over a lock once this computer has itself watched it go unrenewed for the lease', async () => {
        lock._setWriteLockTimings({ lease: 300, heartbeat: 10_000, wait: 1500 });
        const { local, remote } = await moved();
        otherComputerLock(remote);                   // looks fresh, but its writer has crashed
        expect((await links.linkedSave(local, report(2))).server).toBe('saved');
        expect(read(remote)).toBe(report(2));
    });

    it('keeps waiting while the other computer renews its lock, whatever its clock says', async () => {
        lock._setWriteLockTimings({ lease: 300, heartbeat: 10_000, wait: 900 });
        const { local, remote } = await moved();
        const lp = otherComputerLock(remote, 3600_000); // clock far behind: every renewal looks an hour old
        let n = 0;
        const renew = setInterval(() => { const t = new Date(Date.now() - 3600_000 + ++n * 1000); fs.utimesSync(lp, t, t); }, 100);
        try {
            lock._setSkewAllowance(2 * 3600_000);
            const r = await links.linkedSave(local, report(2));
            expect((r as any).busy).toBe(true);
            expect(read(remote)).toBe(report(1));
        } finally { clearInterval(renew); lock._setSkewAllowance(10 * 60_000); }
    });

    it('a writer that lost its lock does not publish (fencing)', async () => {
        const f = path.join(server, 'x.dfr');
        fs.writeFileSync(f, 'old');
        const r = await lock.withServerWriteLock(f, async (fence: () => Promise<void>) => {
            // Another computer takes over while we were paused (e.g. our VPN dropped).
            fs.writeFileSync(lock.writeLockPathFor(f), JSON.stringify({ token: 'other' }));
            try { await fence(); return { published: true }; } catch (e: any) { return { published: false, code: e.code }; }
        });
        expect(r).toEqual({ published: false, code: 'ELOCKLOST' });
        expect(read(f)).toBe('old');
        expect(fs.existsSync(lock.writeLockPathFor(f))).toBe(true); // theirs is not removed by us
    });

    it('two writers starting from the same version: one publishes, the other sees the change', async () => {
        const { local, remote } = await moved();
        // Computer B (simulated) saves first from the same starting version.
        fs.writeFileSync(remote, report('from B'));
        const r = await links.linkedSave(local, report('from A'));
        expect(r.server).toBe('conflict');
        expect(read(remote)).toBe(report('from B'));
        expect(read(local)).toBe(report('from A'));   // A's work kept for the decision
    });
});

describe('decision table', () => {
    it('server already has exactly this version: success, nothing uploaded', async () => {
        const { local, remote } = await moved();
        fs.writeFileSync(remote, report(2));           // e.g. an upload whose reply was lost
        const mtime = fs.statSync(remote).mtimeMs;
        const r = await links.linkedSave(local, report(2));
        expect(r.server).toBe('saved');
        expect((r as any).alreadyThere).toBe(true);
        expect(fs.statSync(remote).mtimeMs).toBe(mtime);
        expect(await recovery.listPending()).toHaveLength(0);
    });

    it('conflict: keep mine keeps theirs beside it and in version history', async () => {
        const { local, remote } = await moved();
        fs.writeFileSync(remote, report('theirs'));
        const r = await links.linkedSave(local, report('mine'), { force: true });
        expect(r.server).toBe('saved');
        expect(read(r.theirsKeptAs!)).toBe(report('theirs'));
        const v = await versions.listVersions(remote);
        expect(v.some(x => x.reason === 'their version (conflict)')).toBe(true);
    });
});

describe('journal and crash recovery', () => {
    it('crash after recording the save, before the local copy was replaced: finished at next start', async () => {
        const { local, remote } = await moved();
        await recovery.savePending(remote, { title: 'Day 1', filePath: local }, report(2)); // recorded, then crash
        expect(read(local)).toBe(report(1));
        const pass = await catchUpNow(() => {}, { force: true });
        expect(pass.results[0].outcome).toBe('saved');
        expect(read(local)).toBe(report(2));
        expect(read(remote)).toBe(report(2));
        expect(await recovery.listPending()).toHaveLength(0);
    });

    it('crash between publishing a move and linking it: link made, no duplicate', async () => {
        const local = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(local, report(1));
        const target = path.join(server, 'day1.dfr');
        await recovery.savePending(target, { move: true, localPath: local, filePath: local, title: 'Day 1' }, report(1));
        fs.writeFileSync(target, report(1));           // published, then crash before the link
        const pass = await catchUpNow(() => {}, { force: true });
        expect(pass.results[0].outcome).toBe('saved');
        expect(links.findLink(local)?.serverPath).toBe(target);
        expect(fs.readdirSync(server).filter(n => n.endsWith('.dfr'))).toEqual(['day1.dfr']);
    });

    it('a newer save is never cleared by an older upload finishing', async () => {
        const { remote } = await moved();
        const a = await recovery.savePending(remote, { title: 'A' }, report('A'));
        await new Promise(r => setTimeout(r, 5));
        await recovery.savePending(remote, { title: 'B' }, report('B'));
        await recovery.clearPendingIf(remote, a.savedAt);
        expect((await recovery.readPending(remote))?.payload).toBe(report('B'));
    });

    it('if the save can’t be recorded first, nothing is replaced', async () => {
        const { local, remote } = await moved();
        recovery.initRecoveryStore(path.join(root, 'not-a-folder.txt'));
        fs.writeFileSync(path.join(root, 'not-a-folder.txt'), 'x'); // PendingSaves can't be created inside a file
        const r = await links.linkedSave(local, report(2));
        expect(r.local?.success).toBe(false);
        expect(read(local)).toBe(report(1));
        expect(read(remote)).toBe(report(1));
    });
});

describe('local copy changed outside the app', () => {
    it('keeps both versions', async () => {
        const { local } = await moved();
        fs.writeFileSync(local, report('restored by OneDrive'));
        const r = await links.linkedSave(local, report(2));
        expect(r.local?.success).toBe(true);
        const kept = (r.local as any).changedOutsideKeptAs;
        expect(kept && read(kept)).toBe(report('restored by OneDrive'));
        expect(read(local)).toBe(report(2));
    });
});

describe('version history', () => {
    it('keeps the previous version before each replacement, newest first', async () => {
        const { local } = await moved(1);
        await links.linkedSave(local, report(2));
        await links.linkedSave(local, report(3));
        const v = await versions.listVersions(local);
        const contents = await Promise.all(v.map(x => versions.readVersion(local, x.id)));
        expect(contents[0]).toBe(report(3));
        expect(contents).toContain(report(2));
        expect(contents).toContain(report(1));
    });

    it('stops the save if the previous version can’t be kept', async () => {
        const { local, remote } = await moved(1);
        const blocker = path.join(root, 'versions-blocked');
        fs.writeFileSync(blocker, 'x');
        versions.initVersions(blocker);  // Versions folder can't be created inside a file
        const r = await links.linkedSave(local, report(2));
        expect(r.local?.success).toBe(false);
        expect(read(local)).toBe(report(1));
        expect(read(remote)).toBe(report(1));
    });

    it('keeps the newest 10 plus one per day for 30 days; never prunes while protected', async () => {
        const f = path.join(laptop, 'r.dfr');
        for (let i = 0; i < 15; i++) await versions.addVersion(f, report(i));
        expect((await versions.prune(f, true)).removed).toBe(0);
        await versions.prune(f);
        const left = await versions.listVersions(f);
        expect(left.length).toBe(10);                    // all from today: 10 newest kept
        expect(await versions.readVersion(f, left[0].id)).toBe(report(14));
    });
});

describe('unlink / new destination', () => {
    it('cancels waiting uploads to the old destination', async () => {
        const { local, remote } = await moved();
        fs.renameSync(server, server + '-off');
        await links.linkedSave(local, report(2));        // waits
        fs.renameSync(server + '-off', server);
        expect(await recovery.readPending(remote)).not.toBeNull();
        await links.unlink(local);
        expect(await recovery.readPending(remote)).toBeNull();
        expect(read(remote)).toBe(report(1));            // never uploaded to the old place
    });
});

describe('randomised stress (saves, outages, foreign edits, catch-ups)', () => {
    it('the last save always reaches the server once reconnected, and no foreign edit is overwritten', async () => {
        const { local, remote } = await moved(0);
        let online = true, last = 0, rnd = 12345;
        const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
        for (let i = 1; i <= 150; i++) {
            const roll = rand();
            if (roll < 0.15) {
                if (online) fs.renameSync(server, server + '-off'); else fs.renameSync(server + '-off', server);
                online = !online;
            } else if (roll < 0.9) {
                last = i;
                const r = await links.linkedSave(local, report(i));
                expect(r.local?.success).toBe(true);
                expect(read(local)).toBe(report(i));
                if (r.server === 'saved') expect(read(remote)).toBe(report(i));
                expect(['saved', 'unreachable']).toContain(r.server);
            } else {
                await catchUpNow(() => {}, { force: true });
            }
        }
        if (!online) fs.renameSync(server + '-off', server);
        await catchUpNow(() => {}, { force: true });
        expect(read(remote)).toBe(report(last));
        expect(read(local)).toBe(report(last));
        expect(await recovery.listPending()).toHaveLength(0);
        // Now a foreign edit: never overwritten by later saves or catch-ups.
        fs.writeFileSync(remote, report('foreign'));
        for (let i = 0; i < 5; i++) { await links.linkedSave(local, report(`after ${i}`)); await catchUpNow(() => {}, { force: true }); }
        expect(read(remote)).toBe(report('foreign'));
        expect(read(local)).toBe(report('after 4'));
    }, 120_000);
});

describe('operations', () => {
    it('pause switch: saves stay on this PC, nothing written to the server until resumed', async () => {
        const { local, remote } = await moved();
        links.setServerWritesPaused(true);
        try {
            const r = await links.linkedSave(local, report(2));
            expect(r.server).toBe('unreachable');
            expect(read(local)).toBe(report(2));
            expect(read(remote)).toBe(report(1));
            expect((await catchUpNow(() => {}, { force: true })).results).toHaveLength(0);
        } finally { links.setServerWritesPaused(false); }
        expect((await catchUpNow(() => {}, { force: true })).results[0].outcome).toBe('saved');
        expect(read(remote)).toBe(report(2));
    });

    it('keep a copy on this PC for a report saved straight to the server', async () => {
        const remote = path.join(server, 'audit.iogc');
        fs.writeFileSync(remote, report(1));
        const local = path.join(laptop, 'audit.iogc');
        const r = await links.createLocalCopy(remote, local, report(1));
        expect(r.success).toBe(true);
        expect(links.findLink(local)?.serverPath).toBe(remote);
        expect((await links.linkedSave(local, report(2))).server).toBe('saved');
        expect(read(remote)).toBe(report(2));
    });

    it('damaged waiting-save records are set aside, never reused or silently dropped', async () => {
        const { remote } = await moved();
        await recovery.savePending(remote, { title: 'x' }, report(2));
        const dir = path.join(appData, 'PendingSaves');
        const json = fs.readdirSync(dir).find(n => n.endsWith('.json'))!;
        fs.writeFileSync(path.join(dir, json), '{ broken');
        expect(await recovery.listPending()).toHaveLength(0);
        expect(fs.readdirSync(path.join(dir, 'Damaged')).length).toBe(2); // record + contents kept
        expect(recovery.damagedRecords()).toBeGreaterThan(0);
    });

    it('records written by a newer app version are left alone', async () => {
        const { local, remote } = await moved();
        const f = path.join(appData, 'server-links.json');
        const raw = JSON.parse(read(f));
        fs.writeFileSync(f, JSON.stringify({ ...raw, format: 99 }));
        links.initServerLinks(appData);
        const r = await links.linkedSave(local, report(2));
        expect(r.server).toBe('error');
        expect(read(remote)).toBe(report(1));
        expect(JSON.parse(read(f)).format).toBe(99); // not rewritten
    });
});
