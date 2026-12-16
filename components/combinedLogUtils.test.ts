import { describe, it, expect } from 'vitest';
import {
    parseLooseDate, dayKeyFromTs, sortPhotosByDate, insertByDate,
    findFlags, findReview, buildSourceReport, groupByDay,
    sortPhotosBy, sortByReportOrder, placeIncoming,
} from './combinedLogUtils';

const day = (s: string) => dayKeyFromTs(parseLooseDate(s));
const cats = (text: string) => findFlags(text, 'Test').map(f => f.category);

describe('parseLooseDate', () => {
    it.each([
        ['October 1, 2025', '2025-10-01'],
        ['Oct. 3rd 2025', '2025-10-03'],
        ['oct 3 2025', '2025-10-03'],
        ['7 October 2025', '2025-10-07'],
        ['2025-10-05', '2025-10-05'],
        ['2025/10/05', '2025-10-05'],
        ['10/07/2025', '2025-10-07'],
        ['25/10/2025', '2025-10-25'], // day > 12 → must be day-first
    ])('%s → %s', (input, expected) => {
        expect(day(input)).toBe(expected);
    });

    it('returns null for empty or unreadable text', () => {
        expect(parseLooseDate('')).toBeNull();
        expect(parseLooseDate('   ')).toBeNull();
        expect(parseLooseDate('TBD')).toBeNull();
        expect(parseLooseDate(undefined)).toBeNull();
    });

    it('parses ISO dates as local midnight, not UTC', () => {
        const d = new Date(parseLooseDate('2025-10-05')!);
        expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2025, 9, 5, 0]);
    });
});

describe('sortPhotosByDate', () => {
    it('sorts by date, keeps ties stable, puts undated last', () => {
        const photos = [
            { n: 1, date: 'Oct 5 2025' },
            { n: 2, date: '' },
            { n: 3, date: '2025-10-01' },
            { n: 4, date: 'October 5, 2025' },
            { n: 5, date: 'unknown' },
        ];
        expect(sortPhotosByDate(photos).map(p => p.n)).toEqual([3, 1, 4, 2, 5]);
    });
});

describe('insertByDate', () => {
    it('keeps the existing (manual) order and slots new photos by date', () => {
        // Existing order is deliberately not chronological
        const existing = [
            { n: 'A', date: 'Oct 3 2025' },
            { n: 'B', date: 'Oct 1 2025' },
            { n: 'C', date: 'Oct 5 2025' },
        ];
        const incoming = [
            { n: 'x', date: 'Oct 4 2025' },
            { n: 'y', date: 'Sep 1 2025' },
            { n: 'z', date: '' },
        ];
        const out = insertByDate(existing, incoming).map(p => p.n);
        expect(out.filter(n => 'ABC'.includes(n))).toEqual(['A', 'B', 'C']);
        // after the last photo dated on/before Oct 4 (B), i.e. just before C (Oct 5)
        expect(out.indexOf('x')).toBe(out.indexOf('C') - 1);
        expect(out[0]).toBe('y');                                   // earliest goes first
        expect(out[out.length - 1]).toBe('z');                      // undated at end
    });

    it('keeps same-day photos in import order after existing ones', () => {
        const out = insertByDate(
            [{ n: 'A', date: 'Oct 1 2025' }],
            [{ n: 'x', date: 'Oct 1 2025' }, { n: 'y', date: 'Oct 1 2025' }],
        ).map(p => p.n);
        expect(out).toEqual(['A', 'x', 'y']);
    });

    it('works on an empty log', () => {
        expect(insertByDate([], [{ n: 1, date: 'Oct 2 2025' }, { n: 2, date: 'Oct 1 2025' }]).map(p => p.n)).toEqual([2, 1]);
    });
});

describe('findFlags', () => {
    it('flags real events', () => {
        expect(cats('Stick nest identified 30 m north of ROW; 100 m buffer flagged.')).toContain('wildlife');
        expect(cats('Minor hydraulic leak from excavator contained with absorbent pads.')).toEqual(expect.arrayContaining(['spill', 'equipment']));
        expect(cats('Silt fence repaired at KP 2+300 after heavy rain.')).toEqual(['erosion']);
        // "Potential" = suspected: goes to review, never a confirmed heritage find; the stoppage is confirmed
        expect(cats('Potential artifact found during stripping; work stopped.')).toEqual(['stoppage']);
        expect(findReview('Potential artifact found during stripping; work stopped.', 'T').map(f => f.category)).toEqual(['heritage']);
    });

    it('ignores negated statements', () => {
        expect(cats('No spills or leaks were observed.')).toEqual([]);
        expect(cats('No wildlife observed.')).toEqual([]);
        expect(cats('There was no evidence of erosion along the ROW.')).toEqual([]);
        expect(cats('Equipment was not damaged.')).toEqual([]);
    });

    it('ignores routine boilerplate', () => {
        expect(cats('Spill kits on site and inspected.')).toEqual([]);
        expect(cats('Completed field level hazard assessment and tailgate meeting.')).toEqual([]);
        expect(cats('Reviewed emergency response plan with crew.')).toEqual([]);
    });

    it('ignores routine checks and prevention wording', () => {
        expect(cats('Equipment was inspected for leaks prior to start-up.')).toEqual([]);
        expect(cats('Checked all equipment for any leaks or drips.')).toEqual([]);
        expect(cats('Daily leak checks completed on all machinery.')).toEqual([]);
        expect(cats('Spill prevention measures in place.')).toEqual([]);
        expect(cats('Nest sweep completed prior to clearing.')).toEqual([]);
        expect(cats('Crew watched for signs of erosion along the ditch line.')).toEqual([]);
        expect(cats('Drip trays placed under equipment to prevent spills.')).toEqual([]);
    });

    it('ignores routine inspections written as lists (real DFR wording)', () => {
        expect(cats('Equipment and utility/pickup trucks were visually inspected for cleanliness and leaks.')).toEqual([]);
        expect(cats('All units were free of non-project associated soil and vegetative debris and appear to be free of leaks.')).toEqual([]);
        expect(cats('The respective operators completed daily inspections on their equipment for leaks.')).toEqual([]);
        expect(cats('Checked for damage, wear and leaks before start-up.')).toEqual([]);
        expect(cats('Inspected for 2 hours and found a leak at the pump.')).toContain('spill');
    });

    it('does not flag routine species lists (real SaskPower DFR wording)', () => {
        for (const sp of ['Red-tailed Hawk', 'Coyote', 'Mule Deer', 'Red-winged Blackbird', 'Western Meadowlark', 'Canada Goose', 'Mallard', 'Northern Shoveler', 'Turkey Vulture']) {
            expect(cats(sp)).toEqual([]);
        }
        expect(cats('Bear spray carried by all crew members.')).toEqual([]);
    });

    it('flags species at risk, nests, mortalities and bears', () => {
        expect(cats('Burrowing Owl observed 150 m from structure 102.')).toContain('sar');
        expect(cats("Sprague's Pipit heard singing within the ROW.")).toContain('sar');
        expect(cats('No Burrowing Owls observed during the sweep.')).toEqual([]);
        expect(cats('Swept for burrowing owls and ferruginous hawks before work.')).toEqual([]);
        expect(cats('Dead hawk found under the conductor at str 104.')).toContain('wildlife');
        expect(cats('Black bear observed near the laydown; crew moved to trucks.')).toContain('wildlife');
        expect(cats('Active raptor nest on structure 368, 200 m buffer applied.')).toContain('wildlife');
    });

    it('does not flag site descriptions and mitigation (photo descriptions included)', () => {
        expect(cats('Wetland located north of the laydown area.')).toEqual([]);
        expect(cats('View of creek crossing location, looking north.')).toEqual([]);
        expect(cats('Refuelling completed more than 100 m away from wetlands.')).toEqual([]);
        expect(cats('Silt fence installed along the wetland boundary.')).toEqual([]);
        expect(cats('Erosion control blankets installed on the slope.')).toEqual([]);
        expect(cats('Fence repair completed by the landowner.')).toEqual([]);
        expect(cats('Topsoil damage minimized by working on frozen ground.')).toEqual([]);
        expect(cats('Cultural monitor on site during stripping.')).toEqual([]);
        expect(cats('Equipment inspected for leaks.')).toEqual([]);
        expect(cats('Excavator inspected for leaks and damage before entering the wetland.')).toEqual([]);
    });

    it('flags real equipment, water and erosion problems', () => {
        expect(cats('Excavator hydraulic hose blown; repaired on site.')).toContain('equipment');
        expect(cats('Dozer broke down at KP 3, waiting on mechanic.')).toContain('equipment');
        expect(cats('Water entering the trench; dewatering onto vegetated area.')).toContain('water');
        // Pumping water out is routine dewatering (an activity), not a water problem in itself
        expect(cats('Pumped water from the bell hole onto stable vegetation.')).toEqual([]);
        expect(cats('Silt fence damaged by runoff at the crossing.')).toContain('erosion');
        expect(cats('Erosion observed on the north slope after the storm.')).toContain('erosion');
        expect(cats('Artifact found during topsoil stripping at KP 1+500.')).toContain('heritage');
    });

    it('ignores empty form answers and checklist rows (tailgates, hazard assessments)', () => {
        expect(cats('Deficiencies noted: None')).toEqual([]);
        expect(cats('Corrective Action: N/A')).toEqual([]);
        expect(cats('Any incidents or near misses? No')).toEqual([]);
        expect(cats('Spills reported - 0')).toEqual([]);
        expect(cats('Completed/Reviewed X-Terra Tailgate: Yes No NA')).toEqual([]);
        expect(cats('Incident-free day on site.')).toEqual([]);
        expect(cats('Reviewed incident reporting procedures with crew.')).toEqual([]);
        expect(cats('Nothing to report regarding spills.')).toEqual([]);
    });

    it('treats compliance as something found or issued, not someone present', () => {
        expect(cats('CER inspector on site for a routine inspection.')).toEqual([]);
        expect(cats('CER inspector issued a non-compliance for topsoil handling.')).toContain('compliance');
        expect(cats('Inspector noted silt fence deficiencies at the crossing.')).toContain('compliance');
        expect(cats('Landowner complaint received about dust on the access road.')).toContain('compliance');
        expect(cats('Corrective action required: replace damaged silt fence.')).toContain('compliance');
    });

    it('still flags real answers on forms', () => {
        expect(cats('Did a spill occur? Yes, about 2 L of hydraulic oil.')).toContain('spill');
        expect(cats('Spill - no impact to soil, cleaned up with pads.')).toContain('spill');
    });

    it('still flags real events next to routine wording', () => {
        expect(cats('Inspected the leak at the valve and replaced the fitting.')).toContain('spill');
        expect(cats('Equipment inspected for leaks; found a small leak at the pump.')).toContain('spill');
        expect(cats('Hydraulic hose leaking after inspection.')).toContain('spill');
        expect(cats('Nest sweep found an active stick nest at KP 2+100.')).toContain('wildlife');
    });

    it('only lets a negation cancel a nearby keyword in the same clause', () => {
        expect(cats('No wildlife observed; hydraulic leak at pump.')).toContain('spill');
        expect(cats('No issues, but a stick nest was found near the laydown.')).toContain('wildlife');
        expect(cats('Crew did not attend in the morning and the excavator hydraulic hose blew.')).toContain('equipment');
    });

    it('negation reaches only its own phrase, not a later clause', () => {
        expect(cats('No crew on site until noon, and then a small spill occurred.')).toContain('spill');
        expect(cats('No spill occurred')).toEqual([]);
    });
});

describe('buildSourceReport', () => {
    const photo = (n: number, date = '', description = '') =>
        ({ id: n, photoNumber: String(n), date, location: '', description, imageUrl: 'data:x' });

    it('reads a standard DFR, falls back to the report date for undated photos', () => {
        const r = buildSourceReport({
            headerData: { date: 'October 2, 2025', projectName: 'Line 7' },
            bodyData: {
                generalActivity: 'Topsoil stripping.',
                locationActivities: [{ id: 1, location: 'KP 1+200', activities: 'Raptor nest active.' }],
                wildlifeObservations: 'No wildlife observed.',
                highlights: { generalActivity: [{ start: 0, end: 7 }] },
            },
            photosData: [photo(1), photo(2, 'October 1, 2025', 'Leak at valve')],
        }, 'f.dfr', 0)!;

        expect(r.kind).toBe('DFR');
        expect(r.name).toBe('Line 7');
        expect(r.dayKey).toBe('2025-10-02');
        expect(r.flags.map(f => f.category)).toEqual(expect.arrayContaining(['wildlife', 'highlight']));
        expect(r.photos.map(p => p.dayKey)).toEqual(['2025-10-02', '2025-10-01']);
        expect(r.photos[1].flags.map(f => f.category)).toContain('spill');
        expect(new Set(r.photos.map(p => p.key)).size).toBe(2);
    });

    it('reads a SaskPower DFR (flat shape)', () => {
        const r = buildSourceReport({
            date: '2025-10-03', projectName: 'SP Job', environmentalMonitor: 'K', vendorAndForeman: 'V',
            generalActivity: '', locationActivities: [], equipmentOnsite: 'Broken track on dozer.',
            photosData: [photo(1)],
        }, 'f.spdfr', 1)!;
        expect(r.kind).toBe('SaskPower DFR');
        expect(r.flags.map(f => f.category)).toContain('equipment');
        expect(r.photos[0].key).toBe('1-0');
    });

    it('reads a photo log and rejects data without photos', () => {
        expect(buildSourceReport({ headerData: { date: '' }, photosData: [photo(1)] }, 'a.plog', 0)!.kind).toBe('Photo Log');
        expect(buildSourceReport({ headerData: {} }, 'x', 0)).toBeNull();
        expect(buildSourceReport(null, 'x', 0)).toBeNull();
    });
});

describe('groupByDay', () => {
    it('groups photos and report notes by day, oldest first, undated last', () => {
        const dfr = buildSourceReport({
            headerData: { date: 'Oct 2 2025' },
            bodyData: { generalActivity: 'Leak found at tank.', locationActivities: [] },
            photosData: [
                { id: 1, photoNumber: '1', date: 'Oct 2 2025', location: '', description: '', imageUrl: 'x' },
                { id: 2, photoNumber: '2', date: 'Oct 1 2025', location: '', description: '', imageUrl: 'x' },
            ],
        }, 'a', 0)!;
        const log = buildSourceReport({
            headerData: { date: '' },
            photosData: [{ id: 1, photoNumber: '1', date: '', location: '', description: '', imageUrl: 'x' }],
        }, 'b', 1)!;

        const days = groupByDay([log, dfr]);
        expect(days.map(d => d.key)).toEqual(['2025-10-01', '2025-10-02', 'undated']);
        expect(days[1].flags.map(f => f.category)).toContain('spill');
        expect(days.reduce((n, d) => n + d.photos.length, 0)).toBe(3);
    });
});

describe('photo ordering options', () => {
    const ph = (id: string, date: string, location?: string) => ({ id, date, location });
    const ids = (ps: { id: string }[]) => ps.map(p => p.id).join(' ');
    const set = [
        ph('a', 'Oct 3, 2025', 'KP 10+000'),
        ph('b', 'Oct 1, 2025', 'KP 2+100'),
        ph('c', 'Oct 2, 2025', ''),
        ph('d', '', 'KP 2+100'),
        ph('e', 'Oct 1, 2025', 'KP 10+000'),
    ];

    it('by location: KP numbers sort numerically, blanks last, ties keep order', () => {
        expect(ids(sortPhotosBy(set, 'location'))).toBe('b d a e c');
    });
    it('by location, then date: undated last within a location', () => {
        expect(ids(sortPhotosBy(set, 'location-date'))).toBe('b d e a c');
    });
    it('by date, then location', () => {
        expect(ids(sortPhotosBy(set, 'date-location'))).toBe('b e c a d');
    });
    it('by date', () => {
        expect(ids(sortPhotosBy(set, 'date'))).toBe('b e c a d');
    });
    it('location matching ignores case', () => {
        expect(ids(sortPhotosBy([ph('x', '', 'kp 5'), ph('y', '', 'KP 1'), ph('z', '', 'KP 5')], 'location'))).toBe('y x z');
    });
    it('original report order uses report index, then photo index (not string order)', () => {
        const picked = [{ key: '1-0' }, { key: '0-10' }, { key: '0-2' }, { key: '10-0' }, { key: '2-1' }];
        expect(sortByReportOrder(picked).map(p => p.key).join(' ')).toBe('0-2 0-10 1-0 2-1 10-0');
    });
    it('date merges into the log; other orders append without moving existing photos', () => {
        const log = [ph('L1', 'Oct 1, 2025', 'KP 1'), ph('L2', 'Oct 3, 2025', 'KP 1')];
        const incoming = [ph('n1', 'Oct 2, 2025', 'KP 9'), ph('n2', 'Oct 4, 2025', 'KP 3')];
        expect(ids(placeIncoming(log, incoming, 'date'))).toBe('L1 n1 L2 n2');
        expect(ids(placeIncoming(log, incoming, 'report'))).toBe('L1 L2 n1 n2');
        expect(ids(placeIncoming(log, incoming, 'location'))).toBe('L1 L2 n2 n1');
    });
});
