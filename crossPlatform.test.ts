// @vitest-environment node
// Windows and Mac computers saving the same reports on the same server share.
// A Mac sees the share as /Volumes/<Share>; Windows as \\server\share or a mapped drive.
// The safety checks must hold on both, and a report saved on either must open on both.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as links from './serverLinks.mjs';
import * as versionsMod from './versions.mjs';
import * as recoveryMod from './recoveryStore.mjs';
import * as lock from './fileLock.mjs';
import {
    isNetworkPath, windowsPathOf, windowsNameProblem, portablePathProblem, isMacHelperFile,
    parseMacMounts, parseLinuxMounts, _setNetworkDrives,
} from './safeWrite.mjs';

const UNC = '\\\\fs01\\Projects';
const report = (v: string) => JSON.stringify({ headerData: { projectName: 'Test', v } });
const read = (p: string) => fs.readFileSync(p, 'utf8');

describe('Finding the server share on each platform', () => {
    it('reads network shares from macOS `mount` output, ignoring local disks', () => {
        const map = parseMacMounts([
            '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
            '/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)',
            '//kole@fs01/Projects on /Volumes/Projects (smbfs, nodev, nosuid, mounted by kole)',
            '//fs01/Field%20Photos on /Volumes/Field Photos (smbfs, nodev, nosuid, mounted by kole)',
            'fs02:/export/archive on /Volumes/archive (nfs, nodev, nosuid, mounted by kole)',
            '/dev/disk4s1 on /Volumes/USB Stick (msdos, local, nodev, nosuid, noowners)',
        ].join('\n'));
        expect([...map.keys()]).toEqual(['/Volumes/Projects', '/Volumes/Field Photos', '/Volumes/archive']);
        expect(map.get('/Volumes/Projects')).toBe(UNC);
        expect(map.get('/Volumes/Field Photos')).toBe('\\\\fs01\\Field Photos');
        expect(map.get('/Volumes/archive')).toBe('\\\\fs02\\export\\archive');
    });

    it('reads network shares from Linux /proc/mounts', () => {
        const map = parseLinuxMounts([
            '/dev/sda1 / ext4 rw,relatime 0 0',
            '//fs01/Projects /mnt/projects cifs rw,vers=3.0 0 0',
            '//fs01/Field\\040Photos /mnt/field\\040photos cifs rw 0 0',
        ].join('\n'));
        expect(map.get('/mnt/projects')).toBe(UNC);
        expect(map.get('/mnt/field photos')).toBe('\\\\fs01\\Field Photos');
        expect(map.has('/')).toBe(false);
    });

    it('recognises files on a Mac-mounted share, and only those', async () => {
        _setNetworkDrives({ '/Volumes/Projects': UNC, 'S:': UNC });
        expect(await isNetworkPath('/Volumes/Projects/99001/day1.dfr')).toBe(true);
        expect(await isNetworkPath('/Volumes/Projects')).toBe(true);
        expect(await isNetworkPath('/Volumes/Projects Old/day1.dfr')).toBe(false); // a different volume
        expect(await isNetworkPath('/Users/kole/Documents/day1.dfr')).toBe(false);
        // Windows forms still work the same.
        expect(await isNetworkPath('S:\\99001\\day1.dfr')).toBe(true);
        expect(await isNetworkPath('C:\\Users\\me\\day1.dfr')).toBe(false);
        expect(await isNetworkPath('\\\\fs01\\Projects\\day1.dfr')).toBe(true);
    });

    it('knows how Windows computers see a file on a Mac-mounted share', async () => {
        _setNetworkDrives({ '/Volumes/Projects': UNC, '/Volumes/Projects/Nested': '\\\\fs02\\Nested', 'S:': UNC });
        expect(await windowsPathOf('/Volumes/Projects/Site A/day1.dfr')).toBe('\\\\fs01\\Projects\\Site A\\day1.dfr');
        expect(await windowsPathOf('/Volumes/Projects/Nested/a.dfr')).toBe('\\\\fs02\\Nested\\a.dfr'); // longest mount wins
        expect(await windowsPathOf('S:\\Site A\\day1.dfr')).toBe('\\\\fs01\\Projects\\Site A\\day1.dfr');
        expect(await windowsPathOf('/Users/kole/day1.dfr')).toBe('/Users/kole/day1.dfr');
    });
});

describe('Names every computer can open', () => {
    it('accepts ordinary report names', () => {
        for (const n of ['Daily Report 2026-12-17.dfr', 'Site #4 (rev 2).spdfr', 'Kole’s log.plog', 'é-ñ-日本.iogc']) {
            expect(windowsNameProblem(n)).toBeNull();
        }
    });
    it('rejects names a Mac allows but Windows cannot open', () => {
        for (const n of ['Site 4: east.dfr', 'What?.dfr', 'a*b.dfr', 'quote".dfr', 'a<b>.dfr', 'pipe|.dfr',
            'trailing space.dfr ', 'ends with dot.', 'CON.dfr', 'nul', 'com1.plog', 'LPT9.dfr',
            'tab\there.dfr', 'x'.repeat(252) + '.dfr', '', '   ']) {
            expect(windowsNameProblem(n), n).not.toBeNull();
        }
        expect(windowsNameProblem('console.dfr')).toBeNull(); // only the exact reserved names
    });
    it('rejects a share path too long for Windows, measured as Windows sees it', async () => {
        _setNetworkDrives({ '/Volumes/Projects': UNC });
        const deep = '/Volumes/Projects/' + 'Folder Name Long/'.repeat(14) + 'day1.dfr';
        expect((await windowsPathOf(deep)).length).toBeGreaterThan(259);
        expect(await portablePathProblem(deep)).toMatch(/too long/);
        expect(await portablePathProblem('/Volumes/Projects/Site A/day1.dfr')).toBeNull();
        expect(await portablePathProblem('/Volumes/Projects/Site: A.dfr')).toMatch(/characters/);
    });
    it('spots the hidden "._" helper files a Mac leaves on shares', () => {
        expect(isMacHelperFile('/Volumes/Projects/._day1.dfr')).toBe(true);
        expect(isMacHelperFile('S:\\Projects\\._day1.dfr')).toBe(true);
        expect(isMacHelperFile('/Volumes/Projects/day1.dfr')).toBe(false);
        expect(isMacHelperFile('/Volumes/Projects/.hidden.dfr')).toBe(false);
    });
});

// Real folders: a temporary folder registered as a Mac share mount point. (On Windows the
// same behaviour is covered with mapped drives in serverLinks.test.ts.)
describe.skipIf(process.platform === 'win32')('Saving from a Mac to the share', () => {
    let root: string, laptop: string, share: string, appData: string;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'xtec-mac-'));
        laptop = path.join(root, 'laptop'); share = path.join(root, 'Volumes', 'Projects'); appData = path.join(root, 'appdata');
        for (const d of [laptop, share, appData]) fs.mkdirSync(d, { recursive: true });
        _setNetworkDrives({ [share]: UNC });
        links.initServerLinks(appData);
        versionsMod.initVersions(appData);
        recoveryMod.initRecoveryStore(appData);
        links._setReachTimeout(1500);
        lock._setWriteLockTimings({ lease: 60_000, heartbeat: 10_000, wait: 600 });
    });
    afterEach(() => { links.setServerWritesPaused(false); lock.releaseAllLocks(); fs.rmSync(root, { recursive: true, force: true }); });

    it('treats the share as the server: a deleted server file is never silently recreated', async () => {
        const f = path.join(share, 'day1.dfr');
        expect((await links.checkedWrite(f, report('v1'))).success).toBe(true);
        fs.unlinkSync(f); // someone moved it on the Windows PC
        const r = await links.checkedWrite(f, report('v2'));
        expect(r.code).toBe('EMISSING');
        expect(fs.existsSync(f)).toBe(false);
    });

    it('stops when the Windows PC changed the file since the Mac opened it', async () => {
        const f = path.join(share, 'day1.dfr');
        expect((await links.checkedWrite(f, report('v1'))).success).toBe(true);
        await new Promise(r => setTimeout(r, 20));
        fs.writeFileSync(f, report('from windows'));
        const r = await links.checkedWrite(f, report('from mac'));
        expect(r.code).toBe('ECONFLICT');
        expect(read(f)).toBe(report('from windows'));
    });

    it('waits while the Windows PC holds the write lock', async () => {
        const f = path.join(share, 'day1.dfr');
        fs.writeFileSync(lock.writeLockPathFor(f), JSON.stringify({ token: 'pc', session: 'pc', user: 'jane', machine: 'XTES-PC07', at: Date.now() }));
        const r = await links.checkedWrite(f, report('v1'));
        expect(r.code).toBe('EBUSY');
        expect(r.error).toMatch(/jane/);
        expect(fs.existsSync(f)).toBe(false);
    });

    it('honours "pause server writes" for the share', async () => {
        links.setServerWritesPaused(true);
        const r = await links.checkedWrite(path.join(share, 'day1.dfr'), report('v1'));
        expect(r.code).toBe('EPAUSED');
    });

    it('moves a report to the share, keeping the Mac path (a \\\\server path cannot be opened on a Mac)', async () => {
        const local = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(local, report('v1'));
        const m = await links.moveToServer(local, path.join(share, 'day1.dfr'), report('v1'));
        expect(m.success).toBe(true);
        expect(m.serverPath).toBe(path.join(share, 'day1.dfr'));
        expect((await links.linkedSave(local, report('v2'))).server).toBe('saved');
        expect(read(path.join(share, 'day1.dfr'))).toBe(report('v2'));
    });

    it("won't move a report to the share under a name Windows can't open", async () => {
        const local = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(local, report('v1'));
        const m = await links.moveToServer(local, path.join(share, 'Site 4: east.dfr'), report('v1'));
        expect(m.success).toBe(false);
        expect(m.error).toMatch(/characters/);
        expect(fs.readdirSync(share)).toEqual([]);
    });

    it('uses the write lock even for a folder it does not recognise as the server', async () => {
        const f = path.join(laptop, 'day1.dfr'); // e.g. a share mounted some other way
        fs.writeFileSync(lock.writeLockPathFor(f), JSON.stringify({ token: 'pc', session: 'pc', user: 'jane', machine: 'XTES-PC07', at: Date.now() }));
        const r = await links.checkedWrite(f, report('v1'));
        expect(r.code).toBe('EBUSY');
    });
});
