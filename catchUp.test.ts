// @vitest-environment node
// Background catch-up, the "changed since I opened it" check for files without a link,
// reconnecting a renamed local copy, and the IOGC open-file lock — against real temp folders.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as links from './serverLinks.mjs';
import * as versionsMod from './versions.mjs';
import * as recoveryMod from './recoveryStore.mjs';
import * as recovery from './recoveryStore.mjs';
import { catchUpNow } from './catchUp.mjs';
import * as lock from './fileLock.mjs';

let root: string, laptop: string, server: string, appData: string;
const read = (p: string) => fs.readFileSync(p, 'utf8');
const report = (v: string) => JSON.stringify({ headerData: { projectName: 'Test', v } });
const meta = (title: string, filePath: string) => ({ appType: 'dfrStandard', label: 'DFR', title, filePath });

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'xtec-catchup-'));
    laptop = path.join(root, 'laptop'); server = path.join(root, 'server'); appData = path.join(root, 'appdata');
    for (const d of [laptop, server, appData]) fs.mkdirSync(d);
    links.initServerLinks(appData);
    versionsMod.initVersions(appData);
    recoveryMod.initRecoveryStore(appData);
    links._setReachTimeout(1500);
    recovery.initRecoveryStore(appData);
});
afterEach(() => { lock.releaseAllLocks(); fs.rmSync(root, { recursive: true, force: true }); });

async function movedThenOffline() {
    const local = path.join(laptop, 'day1.dfr');
    fs.writeFileSync(local, report('v1'));
    const m = await links.moveToServer(local, path.join(server, 'day1.dfr'), report('v1'));
    const remote = m.serverPath as string;
    // Offline save: local copy written, server save waits.
    const parked = server + '-offline';
    fs.renameSync(server, parked);
    const r = await links.linkedSave(local, report('v2'));
    expect(r.server).toBe('unreachable');
    await recovery.savePending(remote, meta('Day 1', local), report('v2'));
    return { local, remote, parked };
}

describe('background catch-up', () => {
    it('finishes a waiting save once the server is back, then removes the waiting copy', async () => {
        const { remote, parked } = await movedThenOffline();
        const events: any[] = [];
        let pass = await catchUpNow(e => events.push(e), { force: true });
        expect(pass.results[0].outcome).toBe('unreachable');
        expect(await recovery.listPending()).toHaveLength(1);
        fs.renameSync(parked, server); // back in range
        pass = await catchUpNow(e => events.push(e), { force: true });
        expect(pass.results[0].outcome).toBe('saved');
        expect(read(remote)).toBe(report('v2'));
        expect(await recovery.listPending()).toHaveLength(0);
        expect(events.find(e => e.type === 'uploaded')).toMatchObject({ title: 'Day 1', targetPath: remote });
    });

    it('waits longer between tries while offline', async () => {
        await movedThenOffline();
        await catchUpNow(() => {}, {});            // first try: unreachable
        const second = await catchUpNow(() => {}, {}); // straight after: skipped (waiting)
        expect(second.results).toHaveLength(0);
    });

    it('never overwrites a server copy someone else changed; marks it for the user', async () => {
        const { remote, parked } = await movedThenOffline();
        fs.renameSync(parked, server);
        fs.writeFileSync(remote, report('reviewer edit'));
        const events: any[] = [];
        const pass = await catchUpNow(e => events.push(e), { force: true });
        expect(pass.results[0].outcome).toBe('conflict');
        expect(read(remote)).toBe(report('reviewer edit'));
        expect((await recovery.listPending())[0].status).toBe('conflict');
        expect(events.some(e => e.type === 'conflict')).toBe(true);
        // Skipped on later passes until the user decides.
        expect((await catchUpNow(() => {}, {})).results).toHaveLength(0);
    });

    it('server file moved meanwhile: marked missing, not recreated', async () => {
        const { remote, parked } = await movedThenOffline();
        fs.renameSync(parked, server);
        fs.renameSync(remote, path.join(server, 'renamed.dfr'));
        const pass = await catchUpNow(() => {}, { force: true });
        expect(pass.results[0].outcome).toBe('missing');
        expect(fs.existsSync(remote)).toBe(false);
    });

    it('keeps a newer save that arrived during the upload', async () => {
        const { remote, parked } = await movedThenOffline();
        fs.renameSync(parked, server);
        const entry = await recovery.readPending(remote);
        await new Promise(r => setTimeout(r, 5));
        await recovery.savePending(remote, meta('Day 1', ''), report('v3')); // newer save lands
        await recovery.clearPendingIf(remote, entry!.meta.savedAt);         // old upload finishing
        expect((await recovery.readPending(remote))?.payload).toBe(report('v3'));
    });

    it('also finishes saves for files saved straight to the server (no link)', async () => {
        const direct = path.join(server, 'audit.iogc');
        fs.writeFileSync(direct, report('v1'));
        await links.noteFile(direct, Buffer.from(report('v1')));
        await recovery.savePending(direct, meta('Audit', direct), report('v2'));
        const pass = await catchUpNow(() => {}, { force: true });
        expect(pass.results[0].outcome).toBe('saved');
        expect(read(direct)).toBe(report('v2'));
    });
});

describe('files without a link: changed since I opened it?', () => {
    it('stops when someone else saved the file, keeps theirs when I choose mine', async () => {
        const f = path.join(server, 'audit.iogc');
        fs.writeFileSync(f, report('v1'));
        await links.noteFile(f, Buffer.from(report('v1')));     // I opened it
        fs.writeFileSync(f, report('reviewer'));                 // someone else saved
        const r = await links.checkedWrite(f, report('mine'));
        expect(r.success).toBe(false);
        expect(r.code).toBe('ECONFLICT');
        expect(read(f)).toBe(report('reviewer'));
        const forced = await links.checkedWrite(f, report('mine'), { force: true });
        expect(forced.success).toBe(true);
        expect(read(f)).toBe(report('mine'));
        expect(read(forced.theirsKeptAs!)).toBe(report('reviewer'));
    });

    it('saves normally when nobody else changed it', async () => {
        const f = path.join(server, 'audit.iogc');
        fs.writeFileSync(f, report('v1'));
        await links.noteFile(f, Buffer.from(report('v1')));
        expect((await links.checkedWrite(f, report('v2'))).success).toBe(true);
        expect((await links.checkedWrite(f, report('v3'))).success).toBe(true); // my own saves never conflict
    });

    it('use theirs: mine is kept as a copy, theirs is returned', async () => {
        const f = path.join(server, 'audit.iogc');
        fs.writeFileSync(f, report('reviewer'));
        const r = await links.adoptDirect(f, report('mine'));
        expect(r.success).toBe(true);
        expect(r.data).toBe(report('reviewer'));
        expect(read(r.mineKeptAs!)).toBe(report('mine'));
    });
});

describe('renamed local copy', () => {
    it('is recognised by its contents and reconnected', async () => {
        const local = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(local, report('v1'));
        const m = await links.moveToServer(local, path.join(server, 'day1.dfr'), report('v1'));
        const renamed = path.join(laptop, 'Day 1 final.dfr');
        fs.renameSync(local, renamed);
        const found = await links.findMovedLocalCopy(renamed);
        expect(found?.serverPath).toBe(m.serverPath);
        await links.reconnectLocalCopy(found!.localPath, renamed);
        expect(links.findLink(renamed)?.serverPath).toBe(m.serverPath);
        expect((await links.linkedSave(renamed, report('v2'))).server).toBe('saved');
    });
});

describe('open-file lock (IOGC)', () => {
    it('places a lock, which this same app replaces and releases', async () => {
        const f = path.join(server, 'audit.iogc');
        fs.writeFileSync(f, 'x');
        expect((await lock.acquireLock(f)).acquired).toBe(true);
        expect(fs.existsSync(lock.lockPathFor(f))).toBe(true);
        expect((await lock.acquireLock(f)).acquired).toBe(true); // re-acquire own lock
        await lock.releaseLock(f);
        expect(fs.existsSync(lock.lockPathFor(f))).toBe(false);
    });

    it("reports someone else's lock, unless forced; ignores stale ones", async () => {
        const f = path.join(server, 'audit.iogc');
        fs.writeFileSync(f, 'x');
        fs.writeFileSync(lock.lockPathFor(f), JSON.stringify({ user: 'jane', machine: 'FIELD-07', since: Date.now(), session: 'other' }));
        const r = await lock.acquireLock(f);
        expect(r.acquired).toBe(false);
        expect(r.heldBy?.user).toBe('jane');
        expect((await lock.acquireLock(f, true)).acquired).toBe(true); // Edit anyway
        fs.unlinkSync(lock.lockPathFor(f));
        // A session that stopped renewing its marker has ended (its age alone wouldn't prove that).
        fs.writeFileSync(lock.lockPathFor(f), JSON.stringify({ user: 'jane', machine: 'FIELD-07', since: Date.now() - 13 * 3600_000, session: 'old' }));
        // Not renewed for 4 minutes by its own clock: that could just be clocks 4 minutes apart.
        const recent = new Date(Date.now() - 4 * 60_000);
        fs.utimesSync(lock.lockPathFor(f), recent, recent);
        expect((await lock.acquireLock(f)).acquired).toBe(false);
        // Not renewed for an hour: beyond any clock difference, so the session has ended.
        const old = new Date(Date.now() - 3600_000);
        fs.utimesSync(lock.lockPathFor(f), old, old);
        const stale = await lock.acquireLock(f);
        expect(stale.acquired).toBe(true);
        expect(stale.replacedStale?.user).toBe('jane');
    });

    it('a long session that keeps renewing is still respected (age alone proves nothing)', async () => {
        const f = path.join(server, 'audit.iogc');
        fs.writeFileSync(f, 'x');
        fs.writeFileSync(lock.lockPathFor(f), JSON.stringify({ user: 'jane', machine: 'FIELD-07', since: Date.now() - 30 * 3600_000, session: 'other' }));
        expect((await lock.acquireLock(f)).acquired).toBe(false); // renewed just now (fresh mtime)
    });

    it('never removes a lock that belongs to someone else', async () => {
        const f = path.join(server, 'audit.iogc');
        fs.writeFileSync(f, 'x');
        fs.writeFileSync(lock.lockPathFor(f), JSON.stringify({ user: 'jane', machine: 'FIELD-07', since: Date.now(), session: 'other' }));
        await lock.releaseLock(f);
        expect(fs.existsSync(lock.lockPathFor(f))).toBe(true);
    });

    it('offline: no lock, editing still allowed', async () => {
        const r = await lock.acquireLock(path.join(root, 'gone', 'audit.iogc'));
        expect(r).toMatchObject({ acquired: false, offline: true });
    });
});
