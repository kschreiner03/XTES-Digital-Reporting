// @vitest-environment node
// Stress tests for project-file saving. Every case checks the one thing that
// matters: the file on disk is always either the complete old version or the
// complete new version — never empty, partial or mixed.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Fault injection. The atomically library captures Node's callback-style fs
// functions when it loads, so install pass-through hooks before anything saves.
type Hook = ((...args: any[]) => void) | null;
const hooks: Record<'open' | 'write' | 'rename', Hook> = { open: null, write: null, rename: null };
const real = { open: fs.open, write: fs.write, rename: fs.rename };
for (const name of Object.keys(hooks) as (keyof typeof hooks)[]) {
    (fs as any)[name] = (...args: any[]) => (hooks[name] ?? (real as any)[name])(...args);
}
const cbOf = (args: any[]) => args[args.length - 1] as (err: any, ...r: any[]) => void;

// Load after the hooks are in place (a static import would be hoisted above them).
const { safeWriteFile, isNetworkPath, _setTestTimings } = await import('./safeWrite.mjs');

let dir: string;
const target = () => path.join(dir, 'Project_2026-12-14.plog');
const project = (n: number, kb = 50) => JSON.stringify({ headerData: { projectName: `v${n}` }, photosData: [{ imageUrl: 'data:image/jpeg;base64,' + 'A'.repeat(kb * 1024) }] });
const read = () => fs.readFileSync(target(), 'utf8');
const leftovers = () => fs.readdirSync(dir).filter(n => n.endsWith('.saving'));
const errno = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xtec-save-'));
    _setTestTimings({ timeoutMs: 3000, lockRetryMs: 300 });
});
afterEach(() => {
    vi.restoreAllMocks();
    hooks.open = hooks.write = hooks.rename = null;
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('safeWriteFile', () => {
    it('writes a new file and leaves no temp files', async () => {
        const r = await safeWriteFile(target(), project(1));
        expect(r.success).toBe(true);
        expect(read()).toBe(project(1));
        expect(leftovers()).toEqual([]);
    });

    it('overwrites an existing file completely', async () => {
        await safeWriteFile(target(), project(1, 500));
        await safeWriteFile(target(), project(2, 5)); // smaller: no trailing bytes from the old file
        expect(read()).toBe(project(2, 5));
    });

    it('handles a large (60 MB) project', async () => {
        const big = project(1, 60 * 1024);
        _setTestTimings({ timeoutMs: 30_000 });
        const r = await safeWriteFile(target(), big);
        expect(r.success).toBe(true);
        expect(fs.statSync(target()).size).toBe(Buffer.byteLength(big));
    }, 60_000);

    it('accepts Buffers (PDF/zip exports)', async () => {
        const buf = Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 255, 1, 2]);
        expect((await safeWriteFile(target(), buf)).success).toBe(true);
        expect(fs.readFileSync(target()).equals(buf)).toBe(true);
    });

    it('50 rapid saves: last edit wins, file always valid, nothing left behind', async () => {
        await safeWriteFile(target(), project(0));
        const results = await Promise.all(Array.from({ length: 50 }, (_, i) => safeWriteFile(target(), project(i + 1))));
        expect(results.every(r => r.success)).toBe(true);
        expect(read()).toBe(project(50));
        expect(leftovers()).toEqual([]);
    });

    it('file is never partial while saves are running (reader polling during writes)', async () => {
        await safeWriteFile(target(), project(0, 2000));
        const valid = new Set(Array.from({ length: 11 }, (_, i) => project(i, 2000)));
        let bad = 0, reads = 0, done = false;
        const poll = (async () => {
            while (!done) {
                try { const t = fs.readFileSync(target(), 'utf8'); reads++; if (!valid.has(t)) bad++; } catch { /* locked mid-rename on Windows is fine */ }
                await new Promise(r => setImmediate(r));
            }
        })();
        _setTestTimings({ timeoutMs: 10_000 });
        for (let i = 1; i <= 10; i++) await safeWriteFile(target(), project(i, 2000));
        done = true; await poll;
        expect(reads).toBeGreaterThan(0);
        expect(bad).toBe(0);
    }, 60_000);

    it('different files save independently', async () => {
        const other = path.join(dir, 'Other.dfr');
        const [a, b] = await Promise.all([safeWriteFile(target(), project(1)), safeWriteFile(other, project(2))]);
        expect(a.success && b.success).toBe(true);
        expect(read()).toBe(project(1));
        expect(fs.readFileSync(other, 'utf8')).toBe(project(2));
    });

    it('retries when the file is briefly locked (OneDrive / antivirus)', async () => {
        await safeWriteFile(target(), project(1));
        let fails = 2;
        hooks.rename = (...a: any[]) => (fails-- > 0 ? cbOf(a)(errno('EBUSY')) : real.rename(...(a as [any, any, any])));
        const r = await safeWriteFile(target(), project(2));
        expect(r.success).toBe(true);
        expect(read()).toBe(project(2));
    });

    it('if the file stays locked: clear error, old file untouched, temp removed', async () => {
        await safeWriteFile(target(), project(1));
        hooks.rename = (...a: any[]) => cbOf(a)(errno('EPERM'));
        const r = await safeWriteFile(target(), project(2));
        expect(r.success).toBe(false);
        expect(r.error).toMatch(/locked|Permission/);
        expect(read()).toBe(project(1));
        await new Promise(r => setTimeout(r, 100));
        expect(leftovers()).toEqual([]);
    });

    it('connection drops while writing: old file untouched', async () => {
        await safeWriteFile(target(), project(1));
        hooks.write = (...a: any[]) => { hooks.write = null; cbOf(a)(errno('ECONNRESET')); };
        const r = await safeWriteFile(target(), project(2));
        expect(r.success).toBe(false);
        expect(r.error).toMatch(/Lost connection/);
        expect(read()).toBe(project(1));
    });

    it('server stops responding: times out with a message instead of hanging', async () => {
        await safeWriteFile(target(), project(1));
        _setTestTimings({ timeoutMs: 400 });
        hooks.open = () => { /* never answers, like a dead network share */ };
        const r = await safeWriteFile(target(), project(2));
        expect(r.success).toBe(false);
        expect(r.error).toMatch(/isn't responding/);
        expect(read()).toBe(project(1));
    });

    it('partial writes from the drive are completed, not saved short', async () => {
        await safeWriteFile(target(), project(1));
        // The OS accepts only 4 KB per call (can happen on network shares).
        hooks.write = (fd: any, buffer: any, offset: any, length: any, position: any, cb: any) => {
            if (typeof offset === 'function' || typeof length === 'function') return (real.write as any)(fd, buffer, offset, length, position, cb);
            return (real.write as any)(fd, buffer, offset, Math.min(length, 4096), position, cb);
        };
        const r = await safeWriteFile(target(), project(2, 200));
        expect(r.success).toBe(true);
        expect(read()).toBe(project(2, 200));
    });

    it('missing folder (VPN down): clear message', async () => {
        const r = await safeWriteFile(path.join(dir, 'gone', 'x.plog'), project(1));
        expect(r.success).toBe(false);
        expect(r.error).toMatch(/folder is not available/);
    });

    it('folder allows editing but not creating files: a report save stops and leaves the file untouched', async () => {
        await safeWriteFile(target(), project(1));
        hooks.open = (...a: any[]) => (String(a[0]).endsWith('.saving') ? cbOf(a)(errno('EACCES')) : real.open(...(a as [any, any, any])));
        const r = await safeWriteFile(target(), project(2));
        expect(r.success).toBe(false);
        expect(r.code).toBe('ENOCREATE');
        expect(read()).toBe(project(1)); // previous version byte-for-byte
    });

    it('exports (opt-in) may still write in place in such folders', async () => {
        await safeWriteFile(target(), project(1));
        hooks.open = (...a: any[]) => (String(a[0]).endsWith('.saving') ? cbOf(a)(errno('EACCES')) : real.open(...(a as [any, any, any])));
        const r = await safeWriteFile(target(), project(2), undefined, { allowInPlace: true });
        expect(r.success).toBe(true);
        expect(r.inPlace).toBe(true);
        expect(read()).toBe(project(2));
    });

    it('a failed save does not block the next one', async () => {
        await safeWriteFile(target(), project(1));
        hooks.write = (...a: any[]) => { hooks.write = null; cbOf(a)(errno('EIO')); };
        expect((await safeWriteFile(target(), project(2))).success).toBe(false);
        expect((await safeWriteFile(target(), project(3))).success).toBe(true);
        expect(read()).toBe(project(3));
    });

    it('cleans up old temp files left by a crash, keeps recent ones', async () => {
        const old = path.join(dir, path.basename(target()) + '.123-1.saving');
        const fresh = path.join(dir, path.basename(target()) + '.123-2.saving');
        fs.writeFileSync(old, 'x'); fs.writeFileSync(fresh, 'x');
        const twoHoursAgo = (Date.now() - 2 * 3600_000) / 1000;
        fs.utimesSync(old, twoHoursAgo, twoHoursAgo);
        await safeWriteFile(target(), project(1));
        await new Promise(r => setTimeout(r, 100));
        expect(fs.existsSync(old)).toBe(false);
        expect(fs.existsSync(fresh)).toBe(true);
    });

    it('reports progress from start to 100% and marks the save verified', async () => {
        const events: { pct: number; phase: string }[] = [];
        const r = await safeWriteFile(target(), project(1, 3000), (p: any) => events.push(p));
        expect(r.success).toBe(true);
        expect(r.verified).toBe(true);
        expect(events.length).toBeGreaterThan(5);
        const pcts = events.map(e => e.pct);
        expect(pcts).toEqual([...pcts].sort((a, b) => a - b)); // never goes backwards
        expect(events.some(e => e.phase === 'verifying')).toBe(true);
        expect(events[events.length - 1]).toEqual({ pct: 100, phase: 'done' });
    });

    it('fails (and says so) when the saved file does not read back the same', async () => {
        const realRead = fs.promises.readFile;
        vi.spyOn(fs.promises, 'readFile').mockImplementation(async (...a: any[]) => {
            const b = await (realRead as any)(...a);
            return Buffer.from(b).fill(66, 0, 1); // flip the first byte, same size
        });
        const r = await safeWriteFile(target(), project(2));
        expect(r.success).toBe(false);
        expect(r.code).toBe('EVERIFY');
        expect(r.error).toMatch(/didn't match/);
    });
});

describe('isNetworkPath', () => {
    it('treats UNC paths as network and plain relative paths as local', async () => {
        expect(await isNetworkPath('\\\\server\\Projects\\a.dfr')).toBe(true);
        expect(await isNetworkPath('//server/Projects/a.dfr')).toBe(true);
        expect(await isNetworkPath('relative/a.dfr')).toBe(false);
        expect(await isNetworkPath('')).toBe(false);
    });
});
