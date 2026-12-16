import { describe, it, expect } from 'vitest';
import { sameDay, nextReportDate, siblingPath, formatReportDate } from './dayGuard';

describe('sameDay', () => {
    it('matches the same day written different ways', () => {
        expect(sameDay('December 15, 2026', '2026-12-15')).toBe(true);
        expect(sameDay('Dec 15, 2026', 'December 15, 2026')).toBe(true);
    });
    it('tells different days apart', () => {
        expect(sameDay('December 14, 2026', 'December 15, 2026')).toBe(false);
    });
    it('treats blank as its own value', () => {
        expect(sameDay('', '  ')).toBe(true);
        expect(sameDay('', 'December 15, 2026')).toBe(false);
    });
});

describe('nextReportDate', () => {
    const now = new Date(2026, 11, 15, 9, 0);
    it('is tomorrow when the report is dated today', () => {
        expect(sameDay(nextReportDate(formatReportDate(now), now), '2026-12-16')).toBe(true);
    });
    it('is today when the report is from an earlier day', () => {
        expect(sameDay(nextReportDate('December 11, 2026', now), '2026-12-15')).toBe(true);
    });
    it('is today when the report has no date', () => {
        expect(sameDay(nextReportDate('', now), '2026-12-15')).toBe(true);
    });
    it('rolls over month ends', () => {
        const eom = new Date(2026, 11, 31, 9, 0);
        expect(sameDay(nextReportDate(formatReportDate(eom), eom), '2027-01-01')).toBe(true);
    });
});

describe('siblingPath', () => {
    it('puts the new file in the same folder', () => {
        expect(siblingPath('\\\\server\\jobs\\1234\\tie-in_2026-12-14.dfr', 'tie-in_2026-12-15.dfr')).toBe('\\\\server\\jobs\\1234\\tie-in_2026-12-15.dfr');
        expect(siblingPath('C:/jobs/a.plog', 'b.plog')).toBe('C:/jobs/b.plog');
    });
    it('falls back to just the name', () => {
        expect(siblingPath(null, 'b.plog')).toBe('b.plog');
        expect(siblingPath('a.plog', 'b.plog')).toBe('b.plog');
    });
});
