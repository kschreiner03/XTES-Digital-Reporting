// @vitest-environment node
// The three protocol gaps closed on 2026-12-17:
//  1. Conflict check with no record of the opened version ("precondition required").
//  2. Save-protocol version gate on shared folders.
//  3. One Unicode form for file paths used as record keys (NFC).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as links from './serverLinks.mjs';
import * as versionsMod from './versions.mjs';
import * as recoveryMod from './recoveryStore.mjs';
import * as lock from './fileLock.mjs';
import { catchUpNow } from './catchUp.mjs';
import { pathKey, _setNetworkDrives } from './safeWrite.mjs';
import { SAVE_PROTOCOL, GATE_FILE, _clearGateCache } from './protocolGate.mjs';

const report = (v: string) => JSON.stringify({ headerData: { projectName: 'Test', v } });
const read = (p: string) => fs.readFileSync(p, 'utf8');
let root: string, laptop: string, share: string, appData: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'xtec-gaps-'));
    laptop = path.join(root, 'laptop'); share = path.join(root, 'Volumes', 'Projects'); appData = path.join(root, 'appdata');
    for (const d of [laptop, share, appData]) fs.mkdirSync(d, { recursive: true });
    _setNetworkDrives({ [share]: '\\\\fs01\\Projects' });
    _clearGateCache();
    links.initServerLinks(appData);
    versionsMod.initVersions(appData);
    recoveryMod.initRecoveryStore(appData);
    links._setReachTimeout(1500);
    lock._setWriteLockTimings({ lease: 60_000, heartbeat: 10_000, wait: 600 });
});
afterEach(() => { lock.releaseAllLocks(); fs.rmSync(root, { recursive: true, force: true }); });

/** Forget this computer's records of opened versions (as after a crash, a wiped profile or an old app). */
const loseRecords = () => { fs.rmSync(path.join(appData, 'known-files.json'), { force: true }); links.initServerLinks(appData); };

describe('1. No record of the opened version: never overwrite blind', () => {
    it('stops and asks when an existing file has no record and different contents', async () => {
        const f = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(f, report('someone else'));
        const r = await links.checkedWrite(f, report('mine'));
        expect(r.success).toBe(false);
        expect(r.code).toBe('ECONFLICT');
        expect(r.unknownBase).toBe(true);
        expect(read(f)).toBe(report('someone else'));
    });

    it('"Keep mine" replaces it and keeps the other version beside it and in history', async () => {
        const f = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(f, report('someone else'));
        const r = await links.checkedWrite(f, report('mine'), { force: true });
        expect(r.success).toBe(true);
        expect(read(f)).toBe(report('mine'));
        expect(read(r.theirsKeptAs)).toBe(report('someone else'));
        expect(path.basename(r.theirsKeptAs)).toMatch(/other copy/);
        const hist = await versionsMod.listVersions(f);
        expect(hist.some((v: any) => v.reason === 'their version (conflict)')).toBe(true);
    });

    it('goes ahead when the file is a version this computer saved (its history proves it)', async () => {
        const f = path.join(laptop, 'day1.dfr');
        expect((await links.checkedWrite(f, report('v1'))).success).toBe(true);
        loseRecords();
        const r = await links.checkedWrite(f, report('v2'));
        expect(r.success).toBe(true);
        expect(read(f)).toBe(report('v2'));
    });

    it("a copy of someone else's version kept in history is not proof", async () => {
        const f = path.join(laptop, 'day1.dfr');
        expect((await links.checkedWrite(f, report('v1'))).success).toBe(true);
        fs.writeFileSync(f, report('theirs'));
        await versionsMod.addVersion(f, report('theirs'), 'before replace');
        loseRecords();
        expect((await links.checkedWrite(f, report('v2'))).code).toBe('ECONFLICT');
    });

    it('nothing to decide when the file already has exactly these contents', async () => {
        const f = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(f, report('same'));
        const r = await links.checkedWrite(f, report('same'));
        expect(r.success).toBe(true);
        expect(r.alreadyThere).toBe(true);
    });

    it('the record of an opened version is on disk as soon as the file is opened', async () => {
        const f = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(f, report('v1'));
        await links.noteFile(f, Buffer.from(report('v1')));
        links.initServerLinks(appData);              // app restarted (e.g. after a crash)
        await new Promise(r => setTimeout(r, 20));
        fs.writeFileSync(f, report('someone else'));
        const r = await links.checkedWrite(f, report('mine'));
        expect(r.code).toBe('ECONFLICT');
        expect(r.unknownBase).toBeFalsy();            // a real, recorded change
    });
});

describe('A colleague saves while this computer is opening the file', () => {
    it('is noticed at the next save (contents read before their save, recorded after it)', async () => {
        const f = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(f, report('v1'));
        const opened = fs.readFileSync(f);
        fs.writeFileSync(f, report('v2'));            // same length, so only the contents differ
        await links.noteFile(f, opened);
        expect((await links.checkedWrite(f, report('v3'))).code).toBe('ECONFLICT');
        expect(read(f)).toBe(report('v2'));
    });

    it('is noticed after "Use theirs" on a linked report', async () => {
        const local = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(local, report('v1'));
        const m = await links.moveToServer(local, path.join(share, 'day1.dfr'), report('v1'));
        fs.writeFileSync(m.serverPath, report('v2'));
        // They save again right after their version was read: when the local copy is being written.
        const realRename = fs.rename;
        (fs as any).rename = (a: any, b: any, cb: any) => { if (b === local) fs.writeFileSync(m.serverPath, report('v4')); return realRename(a, b, cb); };
        const real = fs.promises.mkdir;
        (fs.promises as any).mkdir = async (...a: any[]) => { fs.writeFileSync(m.serverPath, report('v4')); return (real as any)(...a); };
        try { expect((await links.adoptServerVersion(local, null)).data).toBe(report('v2')); }
        finally { (fs.promises as any).mkdir = real; (fs as any).rename = realRename; }
        expect(read(m.serverPath)).toBe(report('v4'));
        expect((await links.linkedSave(local, report('v5'))).server).toBe('conflict');
        expect(read(m.serverPath)).toBe(report('v4'));
    });
});

describe('A save still waiting for the server never undoes a later choice', () => {
    // What the editor does when a save stops or can't reach the server (main.js 'pending-save').
    const stage = (f: string, v: string) => recoveryMod.savePending(f, { title: 't', filePath: f, baseSha: links.baseVersionOf(f) }, report(v));
    const inHistory = async (f: string, v: string) => {
        for (const e of await versionsMod.listVersions(f)) if (await versionsMod.readVersion(f, e.id) === report(v)) return true;
        return false;
    };

    it.each(['direct', 'linked'])('"Use theirs" is final: the background upload does not bring mine back (%s)', async (kind) => {
        const server = path.join(share, 'day1.dfr');
        let mine = server;
        if (kind === 'linked') { mine = path.join(laptop, 'day1.dfr'); await links.moveToServer(mine, server, report('v1')); }
        else await links.checkedWrite(server, report('v1'));
        fs.writeFileSync(server, report('theirs'));
        if (kind === 'linked') expect((await links.linkedSave(mine, report('mine'))).server).toBe('conflict');
        else { expect((await links.checkedWrite(server, report('mine'))).code).toBe('ECONFLICT'); await stage(server, 'mine'); }
        const stale = await recoveryMod.readPending(server);      // an upload that had already picked it up
        const r = await links.adoptServerVersion(mine, report('mine'));
        expect(read(r.mineKeptAs as string)).toBe(report('mine'));
        expect(await recoveryMod.readPending(server)).toBeNull();
        await catchUpNow(() => {}, { force: true });
        expect(await links.finishWaitingSave(server, stale!.payload, stale!.meta)).toBe('conflict');
        expect(read(server)).toBe(report('theirs'));
        if (kind === 'linked') expect(read(mine)).toBe(report('theirs'));
    });

    it('a newer save replaces an older waiting one, which stays in version history', async () => {
        const f = path.join(share, 'day1.dfr');
        await links.checkedWrite(f, report('v1'));
        await stage(f, 'offline');
        const stale = await recoveryMod.readPending(f);
        expect((await links.checkedWrite(f, report('newer'))).success).toBe(true);
        expect(await recoveryMod.readPending(f)).toBeNull();
        expect(await inHistory(f, 'offline')).toBe(true);
        expect(await links.finishWaitingSave(f, stale!.payload, stale!.meta)).toBe('conflict');
        expect(read(f)).toBe(report('newer'));
    });

    it('opening and re-noting the server version does not let an older waiting save overwrite it', async () => {
        const f = path.join(share, 'day1.dfr');
        await links.checkedWrite(f, report('v1'));
        await stage(f, 'offline');
        fs.writeFileSync(f, report('theirs'));
        await links.noteFile(f, Buffer.from(report('theirs')));   // opened the server version since
        await catchUpNow(() => {}, { force: true });
        expect(read(f)).toBe(report('theirs'));
        expect((await recoveryMod.readPending(f))!.meta.status).toBe('conflict'); // still there, to choose
    });

    it('an ordinary offline save still goes up by itself', async () => {
        const f = path.join(share, 'day1.dfr');
        await links.checkedWrite(f, report('v1'));
        await stage(f, 'offline');
        await catchUpNow(() => {}, { force: true });
        expect(read(f)).toBe(report('offline'));
        expect(await recoveryMod.readPending(f)).toBeNull();
    });
});

describe.skipIf(process.platform === 'win32')('A save interrupted between removing the old server file and placing the new one', () => {
    // What a Mac leaves on a share if it crashes right then: no report, only the finished temp file.
    const tempFor = (f: string, v: string, written = report(v)) => {
        const t = `${f}.123-${Date.now()}-abc123-${crypto.createHash('sha256').update(report(v)).digest('hex').slice(0, 16)}.saving`;
        fs.writeFileSync(t, written);
        return t;
    };
    const crashed = (f: string) => { fs.writeFileSync(path.join(appData, 'replacing.json'), JSON.stringify({ [pathKey(f)]: { path: f, at: Date.now() } })); links.initServerLinks(appData); };
    const f = () => path.join(share, 'day1.dfr');

    it('is put back by the same computer at its next start', async () => {
        await links.checkedWrite(f(), report('v1'));
        tempFor(f(), 'v2'); fs.unlinkSync(f()); crashed(f());
        await catchUpNow(() => {}, { force: true });
        expect(read(f())).toBe(report('v2'));
        expect((await links.checkedWrite(f(), report('v3'))).success).toBe(true);   // its own save: no question
    });

    it('is put back when another computer opens the report', async () => {
        tempFor(f(), 'v2');
        expect((await links.readReport(f())).toString()).toBe(report('v2'));
        expect(fs.readdirSync(share).filter(n => n.endsWith('.saving'))).toEqual([]);
    });

    it('another computer that had the old version is asked, not overwritten', async () => {
        await links.checkedWrite(f(), report('v1'));
        tempFor(f(), 'v2'); fs.unlinkSync(f());
        expect((await links.checkedWrite(f(), report('mine'))).code).toBe('ECONFLICT');
        expect(read(f())).toBe(report('v2'));
    });

    it('a successful save clears out-of-date temp files, so they can never come back', async () => {
        await links.checkedWrite(f(), report('v1'));
        tempFor(f(), 'old');
        await links.checkedWrite(f(), report('v2'));
        fs.unlinkSync(f());                                    // moved away by someone, later
        expect((await links.checkedWrite(f(), report('v3'))).code).toBe('EMISSING');
    });

    it('a half-written temp file is never used', async () => {
        await links.checkedWrite(f(), report('v1'));
        tempFor(f(), 'v2', report('v2').slice(0, 10)); fs.unlinkSync(f());
        expect((await links.checkedWrite(f(), report('mine'))).code).toBe('EMISSING');
        expect(fs.existsSync(f())).toBe(false);
    });

    it('with no temp file left, the computer that was replacing it may write it again', async () => {
        await links.checkedWrite(f(), report('v1'));
        fs.unlinkSync(f()); crashed(f());
        expect((await links.checkedWrite(f(), report('v2'))).success).toBe(true);
        expect(read(f())).toBe(report('v2'));
    });

    it('works for a linked report too', async () => {
        const local = path.join(laptop, 'day1.dfr');
        await links.moveToServer(local, f(), report('v1'));
        fs.unlinkSync(f()); crashed(f());
        expect((await links.linkedSave(local, report('v2'))).server).toBe('saved');
        expect(read(f())).toBe(report('v2'));
    });

    it('opening waits for another computer that is in the middle of saving', async () => {
        fs.writeFileSync(lock.writeLockPathFor(f()), JSON.stringify({ token: 'pc', session: 'pc' }));
        setTimeout(() => { fs.writeFileSync(f(), report('v2')); fs.unlinkSync(lock.writeLockPathFor(f())); }, 150);
        expect((await links.readReport(f())).toString()).toBe(report('v2'));
    });
});

describe.skipIf(process.platform === 'win32')('2. Save-protocol gate on the share', () => {
    const gate = () => path.join(share, GATE_FILE);

    it('the first save to a share stamps it with this protocol', async () => {
        expect((await links.checkedWrite(path.join(share, 'day1.dfr'), report('v1'))).success).toBe(true);
        expect(JSON.parse(read(gate())).minimumProtocol).toBe(SAVE_PROTOCOL);
    });

    it('a share that needs a newer protocol refuses saves and says to update', async () => {
        fs.writeFileSync(gate(), JSON.stringify({ minimumProtocol: SAVE_PROTOCOL + 1 }));
        const f = path.join(share, 'day1.dfr');
        const r = await links.checkedWrite(f, report('v1'));
        expect(r.code).toBe('EPROTOCOL');
        expect(r.error).toMatch(/newer version/);
        expect(fs.existsSync(f)).toBe(false);
    });

    it('a linked report keeps its laptop copy and stays waiting while the share needs a newer app', async () => {
        const local = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(local, report('v1'));
        const m = await links.moveToServer(local, path.join(share, 'day1.dfr'), report('v1'));
        expect(m.success).toBe(true);
        fs.writeFileSync(gate(), JSON.stringify({ minimumProtocol: SAVE_PROTOCOL + 1 }));
        _clearGateCache();
        const r = await links.linkedSave(local, report('v2'));
        expect(r.server).toBe('error');
        expect((r as any).code).toBe('EPROTOCOL');
        expect(read(local)).toBe(report('v2'));
        expect(read(m.serverPath)).toBe(report('v1'));
        expect(await recoveryMod.readPending(m.serverPath)).not.toBeNull(); // goes up after updating
    });

    it('raises an older number to this protocol', async () => {
        fs.writeFileSync(gate(), JSON.stringify({ minimumProtocol: 1 }));
        expect((await links.checkedWrite(path.join(share, 'day1.dfr'), report('v1'))).success).toBe(true);
        expect(JSON.parse(read(gate())).minimumProtocol).toBe(SAVE_PROTOCOL);
    });

    it('leaves folders that are not on a share alone', async () => {
        expect((await links.checkedWrite(path.join(laptop, 'day1.dfr'), report('v1'))).success).toBe(true);
        expect(fs.existsSync(path.join(laptop, GATE_FILE))).toBe(false);
    });
});

describe('A lock file left empty by a crash while it was being created', () => {
    it('expires like any other abandoned write lock, so saving works again', async () => {
        lock._setWriteLockTimings({ lease: 200, heartbeat: 10_000, wait: 2000 });
        const f = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(lock.writeLockPathFor(f), '');
        expect((await links.checkedWrite(f, report('v1'))).success).toBe(true);
        expect(fs.existsSync(lock.writeLockPathFor(f))).toBe(false);
    });

    it('is respected until it expires, and waiting always ends', async () => {
        const f = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(lock.writeLockPathFor(f), '');
        expect((await links.checkedWrite(f, report('v1'))).code).toBe('EBUSY');
    });

    it('waiting ends even if the abandoned lock cannot be removed', async () => {
        lock._setWriteLockTimings({ lease: 50, heartbeat: 10_000, wait: 400 });
        const f = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(lock.writeLockPathFor(f), '');
        const real = fs.promises.unlink;
        (fs.promises as any).unlink = async () => { throw Object.assign(new Error('no'), { code: 'EPERM' }); };
        try { expect((await links.checkedWrite(f, report('v1'))).code).toBe('EBUSY'); }
        finally { (fs.promises as any).unlink = real; }
    });

    it('does not block the "open on another computer" notice', async () => {
        const f = path.join(laptop, 'audit.iogc');
        fs.writeFileSync(lock.lockPathFor(f), '');
        expect((await lock.acquireLock(f)).acquired).toBe(true);
        expect(JSON.parse(read(lock.lockPathFor(f))).machine).toBe(os.hostname());
    });
});

describe.skipIf(process.platform === 'win32')('A save that reached the server damaged', () => {
    it('is written again without being mistaken for a colleague’s change', async () => {
        const f = path.join(share, 'day1.dfr');
        await links.checkedWrite(f, report('v1'));
        fs.writeFileSync(f, 'damaged');
        fs.writeFileSync(path.join(appData, 'replacing.json'), JSON.stringify({ [pathKey(f)]: { path: f, at: 1, bad: crypto.createHash('sha256').update('damaged').digest('hex') } }));
        links.initServerLinks(appData);
        await links.repairInterrupted();
        expect((await links.checkedWrite(f, report('v2'))).success).toBe(true);
        expect(read(f)).toBe(report('v2'));
        expect(read(path.join(appData, 'replacing.json'))).toBe('{}');
    });
});

describe('The write lock shows it is alive in its contents', () => {
    it('renews the time inside the file without ever changing its owner', async () => {
        lock._setWriteLockTimings({ lease: 60_000, heartbeat: 30, wait: 600 });
        const f = path.join(laptop, 'x.dfr');
        await lock.withServerWriteLock(f, async () => {
            const a = JSON.parse(read(lock.writeLockPathFor(f)));
            await new Promise(r => setTimeout(r, 300));
            const b = JSON.parse(read(lock.writeLockPathFor(f)));
            expect(b.at).toBeGreaterThan(a.at);
            expect({ ...b, at: 0 }).toEqual({ ...a, at: 0 });
            return {};
        });
    });
});

describe('3. One Unicode form for file names', () => {
    const nfc = 'Rapport Montréal.dfr';
    const nfd = nfc.normalize('NFD');

    it('the two spellings of an accented name are the same record', () => {
        expect(nfc).not.toBe(nfd);
        expect(pathKey(path.join(laptop, nfc))).toBe(pathKey(path.join(laptop, nfd)));
        expect(pathKey(path.join(laptop, 'DAY1.dfr'))).toBe(pathKey(path.join(laptop, 'day1.dfr')));
    });

    it('version history found under either spelling', async () => {
        await versionsMod.addVersion(path.join(laptop, nfc), report('v1'), 'save');
        expect((await versionsMod.listVersions(path.join(laptop, nfd))).length).toBe(1);
    });

    it('a waiting save found under either spelling', async () => {
        const staged = await recoveryMod.savePending(path.join(share, nfd), { title: 't' }, report('v1'));
        expect(staged.success).toBe(true);
        expect(await recoveryMod.readPending(path.join(share, nfc))).not.toBeNull();
    });
});
