// @vitest-environment node
// AutoRecover snapshots and saves waiting for the server: stored, listed, read back, cleared.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as store from './recoveryStore.mjs';

let dir: string;
const meta = (title: string, filePath: string | null = null) => ({ appType: 'dfrStandard', label: 'DFR', title, filePath });

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xtec-recover-')); store.initRecoveryStore(dir); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('AutoRecover snapshots', () => {
    it('saves, lists (newest first) and reads back the report contents', async () => {
        expect((await store.saveRecovery('dfr-1', meta('Day 1'), '{"a":1}')).success).toBe(true);
        await new Promise(r => setTimeout(r, 5));
        await store.saveRecovery('dfr-2', meta('Day 2', 'C:\\reports\\day2.dfr'), '{"b":2}');
        const list = await store.listRecovery();
        expect(list.map((m: any) => m.title)).toEqual(['Day 2', 'Day 1']);
        expect(list[0].filePath).toBe('C:\\reports\\day2.dfr');
        const r = await store.readRecovery('dfr-1');
        expect(r?.payload).toBe('{"a":1}');
    });

    it('a newer snapshot replaces the older one for the same report', async () => {
        await store.saveRecovery('dfr-1', meta('Day 1'), 'old');
        await store.saveRecovery('dfr-1', meta('Day 1'), 'new');
        expect(await store.listRecovery()).toHaveLength(1);
        expect((await store.readRecovery('dfr-1'))?.payload).toBe('new');
    });

    it('clearing removes it; reading a missing one gives null', async () => {
        await store.saveRecovery('dfr-1', meta('Day 1'), 'x');
        await store.clearRecovery('dfr-1');
        expect(await store.listRecovery()).toHaveLength(0);
        expect(await store.readRecovery('dfr-1')).toBeNull();
    });

    it('ignores half-written entries (description without contents)', async () => {
        await store.saveRecovery('dfr-1', meta('Day 1'), 'x');
        fs.unlinkSync(path.join(dir, 'AutoRecover', 'dfr-1.data'));
        expect(await store.listRecovery()).toHaveLength(0);
    });
});

describe('saves waiting for the server', () => {
    const server = '\\\\server\\Projects\\99001\\day1.dfr';

    it('is keyed by the server file, whatever the letter case', async () => {
        await store.savePending(server, meta('Day 1', server), '{"v":1}');
        const r = await store.readPending(server.toUpperCase());
        expect(r?.payload).toBe('{"v":1}');
        expect(r?.meta.targetPath).toBe(server);
    });

    it('lists and clears', async () => {
        await store.savePending(server, meta('Day 1', server), 'x');
        expect((await store.listPending()).map((m: any) => m.targetPath)).toEqual([server]);
        await store.clearPending(server);
        expect(await store.listPending()).toHaveLength(0);
        expect(await store.readPending(server)).toBeNull();
    });
});
