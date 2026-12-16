// @vitest-environment node
// Move to server + linked saves, against real temporary folders standing in for the
// laptop and the server share.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as links from './serverLinks.mjs';
import * as versionsMod from './versions.mjs';
import * as recoveryMod from './recoveryStore.mjs';
import { toUncPath, _setNetworkDrives } from './safeWrite.mjs';

let root: string, laptop: string, server: string, appData: string;
const read = (p: string) => fs.readFileSync(p, 'utf8');
const report = (v: string) => JSON.stringify({ headerData: { projectName: 'Test', v } });

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'xtec-links-'));
    laptop = path.join(root, 'laptop'); server = path.join(root, 'server'); appData = path.join(root, 'appdata');
    for (const d of [laptop, server, appData]) fs.mkdirSync(d);
    links.initServerLinks(appData);
    versionsMod.initVersions(appData);
    recoveryMod.initRecoveryStore(appData);
    links._setReachTimeout(1500);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

async function moved(v = 'v1') {
    const local = path.join(laptop, 'day1.dfr');
    fs.writeFileSync(local, report(v));
    const r = await links.moveToServer(local, path.join(server, 'day1.dfr'), report(v));
    expect(r.success).toBe(true);
    return { local, remote: r.serverPath as string };
}

describe('Move to server', () => {
    it('copies the report, checks it, and links the local copy', async () => {
        const { local, remote } = await moved();
        expect(read(remote)).toBe(report('v1'));
        expect(links.findLink(local)?.serverPath).toBe(remote);
        expect(links.findLink(remote)?.localPath).toBe(path.resolve(local)); // found from either side
    });

    it('remembers links after a restart', async () => {
        const { local, remote } = await moved();
        links.initServerLinks(appData); // reload from disk
        expect(links.findLink(local)?.serverPath).toBe(remote);
    });

    it('stops if a file with that name is already on the server, then replace or keep both', async () => {
        const local = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(local, report('mine'));
        fs.writeFileSync(path.join(server, 'day1.dfr'), report('someone else'));
        const first = await links.moveToServer(local, path.join(server, 'day1.dfr'), report('mine'));
        expect(first.exists).toBe(true);
        expect(read(path.join(server, 'day1.dfr'))).toBe(report('someone else')); // untouched
        const both = await links.moveToServer(local, path.join(server, 'day1.dfr'), report('mine'), 'keepBoth');
        expect(both.serverPath).toBe(path.join(server, 'day1 (2).dfr'));
        expect(read(path.join(server, 'day1.dfr'))).toBe(report('someone else'));
        expect(read(path.join(server, 'day1 (2).dfr'))).toBe(report('mine'));
    });

    it('refuses the same file, and an unreachable folder', async () => {
        const local = path.join(laptop, 'day1.dfr');
        fs.writeFileSync(local, report('v1'));
        expect((await links.moveToServer(local, local, report('v1'))).success).toBe(false);
        const r = await links.moveToServer(local, path.join(root, 'no-such-share', 'day1.dfr'), report('v1'));
        expect(r.unreachable).toBe(true);
    });

    it('stores a mapped drive as its \\\\server\\share path', async () => {
        _setNetworkDrives({ 'S:': '\\\\fileserver\\Projects' });
        expect(await toUncPath('S:\\99001\\day1.dfr')).toBe('\\\\fileserver\\Projects\\99001\\day1.dfr');
        expect(await toUncPath('C:\\Users\\me\\day1.dfr')).toBe('C:\\Users\\me\\day1.dfr');
    });
});

describe('Saving a moved report', () => {
    it('writes the local copy and the server file', async () => {
        const { local, remote } = await moved();
        const r = await links.linkedSave(local, report('v2'));
        expect(r.server).toBe('saved');
        expect(read(local)).toBe(report('v2'));
        expect(read(remote)).toBe(report('v2'));
    });

    it('also works when opened from the server file', async () => {
        const { local, remote } = await moved();
        const r = await links.linkedSave(remote, report('v2'));
        expect(r.server).toBe('saved');
        expect(read(local)).toBe(report('v2'));
    });

    it('offline: local copy saved, server untouched, reported as unreachable', async () => {
        const { local, remote } = await moved();
        const parked = server + '-offline';
        fs.renameSync(server, parked); // the share disappears
        const r = await links.linkedSave(local, report('v2'));
        expect(r.server).toBe('unreachable');
        expect(read(local)).toBe(report('v2'));
        fs.renameSync(parked, server);
        expect(read(remote)).toBe(report('v1'));
        expect((await links.linkedSave(local, report('v2'))).server).toBe('saved'); // back online
        expect(read(remote)).toBe(report('v2'));
    });

    it('someone else changed the server copy: stops instead of overwriting', async () => {
        const { local, remote } = await moved();
        fs.writeFileSync(remote, report('reviewer edit'));
        const r = await links.linkedSave(local, report('mine'));
        expect(r.server).toBe('conflict');
        expect(read(remote)).toBe(report('reviewer edit'));
        expect(read(local)).toBe(report('mine')); // my work is still on the laptop
    });

    it('keep mine: theirs is kept as a copy beside it', async () => {
        const { local, remote } = await moved();
        fs.writeFileSync(remote, report('reviewer edit'));
        const r = await links.linkedSave(local, report('mine'), { force: true });
        expect(r.server).toBe('saved');
        expect(read(remote)).toBe(report('mine'));
        expect(r.theirsKeptAs && read(r.theirsKeptAs)).toBe(report('reviewer edit'));
    });

    it('use theirs: mine is kept as a copy, local copy matches the server', async () => {
        const { local, remote } = await moved();
        fs.writeFileSync(remote, report('reviewer edit'));
        const r = await links.adoptServerVersion(local, report('mine'));
        expect(r.success).toBe(true);
        expect(read(local)).toBe(report('reviewer edit'));
        expect(r.mineKeptAs && read(r.mineKeptAs)).toBe(report('mine'));
        expect((await links.linkedSave(local, report('next'))).server).toBe('saved'); // in step again
    });

    it('server file deleted or renamed: reported as missing, never recreated', async () => {
        const { local, remote } = await moved();
        fs.renameSync(remote, path.join(server, 'renamed.dfr'));
        const r = await links.linkedSave(local, report('v2'));
        expect(r.server).toBe('missing');
        expect(fs.existsSync(remote)).toBe(false);
        expect(read(local)).toBe(report('v2'));
    });

    it('keep on laptop only: forgets the link, files stay', async () => {
        const { local, remote } = await moved();
        await links.unlink(local);
        expect(links.findLink(local)).toBeNull();
        expect((await links.linkedSave(local, report('v2'))).linked).toBe(false);
        expect(fs.existsSync(remote)).toBe(true);
    });

    it('a copy tool that only touches the time is not a conflict', async () => {
        const { local, remote } = await moved();
        const t = new Date(Date.now() + 60_000);
        fs.utimesSync(remote, t, t);
        expect((await links.linkedSave(local, report('v2'))).server).toBe('saved');
    });
});

describe('Opening a moved report', () => {
    it('tells when the server copy is newer', async () => {
        const { local, remote } = await moved();
        let s = await links.linkStatus(local);
        expect(s).toMatchObject({ linked: true, reachable: true, serverChanged: false, localChanged: false });
        fs.writeFileSync(remote, report('reviewer edit'));
        s = await links.linkStatus(local);
        expect(s.serverChanged).toBe(true);
        expect(s.localChanged).toBe(false);
    });
});
