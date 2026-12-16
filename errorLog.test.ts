// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import JSZip from 'jszip';
import { initErrorLog, logError, redact, createProblemReport } from './errorLog.mjs';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xtec-errlog-')); initErrorLog(dir, '9.9.9-test'); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('error log', () => {
    it('removes file paths and the user name', () => {
        const user = os.userInfo().username;
        const t = redact(`ENOENT: open '\\\\fileserver\\Projects\\99001 Client X\\day1.dfr' and C:\\Users\\${user}\\Desktop\\Client Y.dfr`);
        expect(t).not.toMatch(/Client X|Client Y|fileserver/);
        if (user) expect(t).not.toContain(user);
        expect(t).toContain('<server path>');
        expect(t).toContain('<path>');
    });
    it('writes errors with version, place and stack; skips quick repeats', () => {
        const e = new Error('PDF export failed');
        logError('window: export', e, { screen: 'dfrStandard' });
        logError('window: export', e, { screen: 'dfrStandard' });
        const log = fs.readFileSync(path.join(dir, 'logs', 'errors.log'), 'utf8');
        expect(log.match(/\[window: export\]/g)).toHaveLength(1);
        expect(log).toContain('v9.9.9-test');
        expect(log).toContain('[window: export]');
        expect(log).toContain('screen=dfrStandard');
    });
    it('problem report zip holds the logs, versions and the note', async () => {
        logError('main', new Error('boom'));
        const file = await createProblemReport('Clicked Export PDF', { 'Open screen': 'iogcLeaseAudit' }, dir);
        const zip = await JSZip.loadAsync(fs.readFileSync(file));
        expect(Object.keys(zip.files)).toEqual(expect.arrayContaining(['errors.log', 'about.txt']));
        const about = await zip.file('about.txt')!.async('string');
        expect(about).toContain('9.9.9-test');
        expect(about).toContain('Clicked Export PDF');
        expect(about).toContain('iogcLeaseAudit');
    });
});
