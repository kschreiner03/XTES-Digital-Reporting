import { describe, it, expect } from 'vitest';
import {
    sourceReportFromParts, groupByDay, photoMatches, dayMatches, reportTextMatches, emptyFilter,
    type PickerFilter, type SourceReport, type OverrideMap,
} from '../combinedLogUtils';
import type { PhotoData } from '../../types';

// Two reports with IDENTICAL photo numbers. A: "Wetlands" group heading (as section text,
// never attached to a photo), a general leak narrative, a routine inspection photo, a blank photo.
// B: a wetland crossing, a separate confirmed leak photo, an unrelated crew photo.
const photo = (n: string, description: string, date = 'October 1, 2025'): PhotoData =>
    ({ id: +n, photoNumber: n, date, location: '', description, imageUrl: 'x' });

const buildA = (idx: number) => sourceReportFromParts({
    name: 'Pad Build', kind: 'DFR', headerDate: 'October 1, 2025', identity: 'proj1|2025-10-01|padbuild',
    sections: [
        { label: 'General Activity', text: 'Hydraulic leak noted on the loader during the morning; cleaned up with pads.', highlighted: [] },
        { label: 'Unassigned photo-page text', text: 'Wetlands', highlighted: [] },
    ],
    photos: [photo('1', 'Crew unloading supplies.'), photo('2', 'Mulcher inspected for leaks at start of day.'), photo('3', '')],
}, idx);

const buildB = (idx: number, leakText = 'Hydraulic hose leaking at the fitting.') => sourceReportFromParts({
    name: 'Line Work', kind: 'DFR', headerDate: 'October 1, 2025', identity: 'proj2|2025-10-01|linework',
    sections: [{ label: 'General Activity', text: 'Crossing work continued.', highlighted: [] }],
    photos: [photo('1', 'Wetland crossing at KP 12+450.'), photo('2', leakText), photo('3', 'Crew loading tools into truck.')],
}, idx);

const f = (over: Partial<PickerFilter>): PickerFilter => ({ ...emptyFilter(), ...over });
const matching = (reports: SourceReport[], filter: PickerFilter, overrides: OverrideMap = {}) =>
    reports.flatMap(r => r.photos.filter(p => photoMatches(p, filter, overrides)).map(p => `${r.name}#${p.photoNumber}`)).sort();

const scenarios: [string, () => SourceReport[]][] = [
    ['A then B', () => [buildA(0), buildB(1)]],
    ['B then A', () => [buildB(0), buildA(1)]],
    ['re-imported', () => [buildA(5), buildB(6), buildA(7)].slice(0, 2)],
];

describe('integration: two reports with identical photo numbers', () => {
    for (const [name, make] of scenarios) {
        describe(name, () => {
            const reports = make();

            it('each photo keeps its own identity even with reused numbers', () => {
                const ids = reports.flatMap(r => r.photos.map(p => p.identity));
                expect(new Set(ids).size).toBe(6);
            });

            it('Spill / Leak filter: only the photo that shows a leak', () => {
                expect(matching(reports, f({ categories: new Set(['spill']) }))).toEqual(['Line Work#2']);
            });

            it("Wetland filter: only the crossing photo — not A's photos under the Wetlands heading", () => {
                expect(matching(reports, f({ topics: new Set(['wetland']) }))).toEqual(['Line Work#1']);
            });

            it('Any event: the routine inspection and the blank photo stay out', () => {
                expect(matching(reports, f({ anyEvent: true }))).toEqual(['Line Work#2']);
            });

            it("A's leak narrative is day context, not a tag on any of A's photos", () => {
                const day = groupByDay(reports)[0];
                const ctx = reportTextMatches(day, f({ categories: new Set(['spill']) }));
                expect(ctx.map(x => x.source)).toEqual(['General Activity']);
                const a = reports.find(r => r.name === 'Pad Build')!;
                expect(a.photos.every(p => p.flags.length === 0 && p.review.length === 0)).toBe(true);
                expect(dayMatches(day, f({ categories: new Set(['spill']) }))).toBe(true);
            });

            it('free-text search still finds nearby/indirect references', () => {
                expect(matching(reports, f({ query: 'supplies' }))).toEqual(['Pad Build#1']);
            });
        });
    }

    it('a saved correction survives re-import and the reverse order', () => {
        const first = [buildA(0), buildB(1)];
        const leak = first[1].photos[1];
        const overrides: OverrideMap = { [leak.identity]: { spill: 'dismissed' } };
        expect(matching(first, f({ categories: new Set(['spill']) }), overrides)).toEqual([]);
        expect(matching([buildB(0), buildA(1)], f({ categories: new Set(['spill']) }), overrides)).toEqual([]);
        // the other report's photo #2 (same number) is unaffected by that correction
        expect(first[0].photos[1].identity).not.toBe(leak.identity);
    });

    it('an edited description re-labels automatically, and the manual decision is kept', () => {
        const overrides: OverrideMap = {};
        const before = buildB(0);
        expect(before.photos[1].flags.map(x => `${x.category}:${x.status}`)).toContain('spill:confirmed');
        overrides[before.photos[1].identity] = { equipment: 'dismissed' };
        const edited = buildB(0, 'Replaced leaking hose.');
        expect(edited.photos[1].identity).toBe(before.photos[1].identity);
        // automatic labels follow the new text (corrective, no longer a current leak)…
        expect(edited.photos[1].flags.map(x => `${x.category}:${x.status}`)).toEqual(expect.arrayContaining(['spill:corrective']));
        expect(edited.photos[1].flags.map(x => x.status)).not.toContain('confirmed');
        // …while the person's decision on that photo still applies
        expect(matching([edited], f({ categories: new Set(['equipment']) }), overrides)).toEqual([]);
        expect(matching([edited], f({ categories: new Set(['spill']) }), overrides)).toEqual(['Line Work#2']);
    });

    it('a review item can be confirmed by a person', () => {
        const r = sourceReportFromParts({ name: 'X', kind: 'DFR', headerDate: 'Oct 1 2025', sections: [], photos: [photo('1', 'Fluid under excavator.')], identity: 'x' }, 0);
        const p = r.photos[0];
        expect(photoMatches(p, f({ categories: new Set(['spill']) }))).toBe(false);
        expect(photoMatches(p, f({ review: true }))).toBe(true);
        expect(photoMatches(p, f({ categories: new Set(['spill']) }), { [p.identity]: { spill: 'confirmed' } })).toBe(true);
    });
});
