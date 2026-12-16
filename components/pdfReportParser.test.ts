import { describe, it, expect } from 'vitest';
import { parseReportLayout, extractPageLayouts, ScannedPdfError, type PageLayout, type PdfTextItem, type PdfImageRect } from './pdfReportParser';

// Layouts mirror what pdf.js extracts from this app's exported PDFs
// (Letter page, bold labels in font "B", body text in font "R").
const B = 'B', R = 'R';
const t = (str: string, x: number, y: number, font = R): PdfTextItem => ({ str, x, y, w: str.length * 5, font });
const logo: PdfImageRect = { x: 47, y: 47, w: 113, h: 28, srcW: 1674, srcH: 434 };
const photoImg = (y: number): PdfImageRect => ({ x: 213, y, w: 362, h: 272, srcW: 1024, srcH: 768 });
const page = (items: PdfTextItem[], images: PdfImageRect[] = [logo]): PageLayout => ({ width: 612, height: 792, items, images });

const standardHeader = (y0: number) => [
    t('DATE:', 47, y0, B), t('October 2, 2025', 89, y0),
    t('PROPONENT:', 47, y0 + 15, B), t('Acme Energy', 131, y0 + 15),
    t('LOCATION:', 47, y0 + 30, B), t('KP 0+000 to KP 3+500', 124, y0 + 30),
    t('PROJECT #:', 358, y0, B), t('1234', 432, y0),
    t('MONITOR:', 358, y0 + 15, B), t('A. Monitor', 427, y0 + 15),
    t('ENV FILE:', 358, y0 + 30, B), t('N/A', 423, y0 + 30),
    t('PROJECT NAME:', 47, y0 + 46, B), t('Pipeline Tie-in', 152, y0 + 46),
];

const photoEntry = (y: number, n: string, desc: string[]) => [
    t('Photo:', 47, y, B), t(n, 84, y),
    t('Direction:', 47, y + 16, B), t('North', 102, y + 16),
    t('Date:', 47, y + 33, B), t('October 1, 2025', 79, y + 33),
    t('Location:', 47, y + 49, B), t('KP 1+200 near', 102, y + 49), t('the crossing', 99, y + 63),
    t('Description:', 47, y + 79, B),
    ...desc.map((d, i) => t(d, 47, y + 93 + i * 14)),
];

const standardPdf: PageLayout[] = [
    page([
        t('DAILY FIELD REPORT', 208, 67, B), ...standardHeader(101),
        t('Project Activities:', 47, 175, B),
        t('Mobilized to site.', 47, 194),
        t('- Topsoil stripping continued along the', 53, 211), t('right-of-way.', 61.5, 225),
        t('Location: KP 1+200', 47, 245, B),
        t('- Stick nest found 40 m north; buffer installed.', 53, 262),
        t('Communication:', 47, 300, B),
        t('- Tailgate completed.', 53, 318),
        t('Page 1 of 3', 531, 767),
    ]),
    page([
        t('DAILY FIELD REPORT', 208, 67, B), ...standardHeader(101),
        t('- Called landowner about access.', 53, 175), // section continues from page 1
        t('Wildlife Observations:', 47, 210, B),
        t('- No wildlife observed.', 53, 228),
        t('Page 2 of 3', 531, 767),
    ]),
    page([
        t('PHOTOGRAPHIC LOG', 209, 67, B), ...standardHeader(95),
        ...photoEntry(175, '1', ['- Stick nest in aspen,', 'looking north.']),
        ...photoEntry(470, '2', ['- Topsoil pile.']),
        t('Page 3 of 3', 531, 767),
    ], [logo, photoImg(166), photoImg(461)]),
];

describe('parseReportLayout — standard DFR', () => {
    const r = parseReportLayout(standardPdf);

    it('reads the header', () => {
        expect(r.kind).toBe('DFR');
        expect(r.header).toEqual({
            date: 'October 2, 2025', projectName: 'Pipeline Tie-in', proponent: 'Acme Energy',
            location: 'KP 0+000 to KP 3+500', projectNumber: '1234', monitor: 'A. Monitor',
        });
    });

    it('splits sections, joins wrapped lines, keeps bullets, continues across pages', () => {
        expect(r.sections.map(s => s.label)).toEqual(['Project Activities', 'Activity — KP 1+200', 'Communication', 'Wildlife Observations']);
        expect(r.sections[0].text).toBe('Mobilized to site.\n- Topsoil stripping continued along the right-of-way.');
        expect(r.sections[1].text).toBe('- Stick nest found 40 m north; buffer installed.');
        expect(r.sections[2].text).toBe('- Tailgate completed.\n- Called landowner about access.');
    });

    it('drops titles, page footers and header text from the body', () => {
        const all = r.sections.map(s => s.text).join('\n');
        expect(all).not.toMatch(/DAILY FIELD REPORT|PHOTOGRAPHIC LOG|Page \d of|PROPONENT|Acme Energy/);
    });

    it('matches each photo image to its details', () => {
        expect(r.photos).toHaveLength(2);
        expect(r.photos[0]).toMatchObject({
            page: 2, photoNumber: '1', isMap: false, direction: 'North', date: 'October 1, 2025',
            location: 'KP 1+200 near the crossing', description: '- Stick nest in aspen, looking north.',
        });
        expect(r.photos[0].rect.y).toBe(166);
        expect(r.photos[1]).toMatchObject({ photoNumber: '2', description: '- Topsoil pile.' });
        expect(r.photos[1].rect.y).toBe(461);
        expect(r.entriesWithoutImage).toBe(0);
    });
});

describe('parseReportLayout — SaskPower DFR', () => {
    // Two-column header; LOCATION wraps onto a second line; bullets are a separate "-" item.
    const spHeader = (y0: number) => [
        t('PROPONENT:', 47, y0, B), t('Acme Power', 131, y0),
        t('PROJECT:', 47, y0 + 16, B), t('Line 7 Rebuild', 112, y0 + 16),
        t('LOCATION:', 47, y0 + 32, B), t('SE-24-41-07 W3M to NE-13-41-07', 124, y0 + 32), t('W3M', 121, y0 + 46),
        t('ENV FILE NUMBER:', 47, y0 + 62, B), t('N/A', 169, y0 + 62),
        t('DATE:', 312, y0, B), t('October 24, 2025', 353, y0),
        t('X-TERRA PROJECT #:', 312, y0 + 16, B), t('2521', 444, y0 + 16),
        t('MONITOR:', 312, y0 + 32, B), t('B. Monitor', 381, y0 + 32),
        t('VENDOR:', 312, y0 + 49, B), t('Acme Utilities / J. Smith', 373, y0 + 49),
    ];
    const pages: PageLayout[] = [
        page([
            t('DAILY FIELD REPORT', 208, 67, B), ...spHeader(107),
            t('Project Activities (detailed description with timestamps):', 47, 205, B),
            t('-', 47, 224), t('Minor hydraulic leak from backhoe; contained', 61.5, 224), t('with absorbent pads.', 61.5, 238),
            t('X-Terra Equipment Onsite:', 47, 270, B),
            t('-', 47, 288), t('Backhoe x2', 61.5, 288),
            t('Completed/Reviewed X-Terra Tailgate:', 47, 320), t('Yes', 404, 320), t('No', 461, 320), t('NA', 518, 320),
            t('Total Hours Worked: 10', 47, 350, B),
            t('Page 1 of 2', 531, 767),
        ]),
        page([...spHeader(53), ...photoEntry(152, '1', ['Raptor nest observed in', 'shelterbelt.'])], [photoImg(143)]),
    ];
    const r = parseReportLayout(pages);

    it('detects SaskPower and reads the two-column header', () => {
        expect(r.kind).toBe('SaskPower DFR');
        expect(r.header).toEqual({
            date: 'October 24, 2025', projectName: 'Line 7 Rebuild', proponent: 'Acme Power',
            location: 'SE-24-41-07 W3M to NE-13-41-07 W3M', projectNumber: '2521', monitor: 'B. Monitor',
        });
    });

    it('cleans the long heading, skips the checklist and hours', () => {
        expect(r.sections.map(s => s.label)).toEqual(['Project Activities', 'X-Terra Equipment Onsite']);
        expect(r.sections[0].text).toBe('- Minor hydraulic leak from backhoe; contained with absorbent pads.');
        expect(r.sections[1].text).toBe('- Backhoe x2');
    });

    it('reads photo pages that have no title', () => {
        expect(r.photos).toHaveLength(1);
        expect(r.photos[0].description).toBe('Raptor nest observed in shelterbelt.');
    });
});

describe('parseReportLayout — attached tailgates', () => {
    // Tailgate / hazard forms merged onto the end of the exported DFR:
    // one text-based form (reusing "DATE:" etc.) and one scanned page.
    const tailgateText = page([
        t('FIELD LEVEL HAZARD ASSESSMENT / TAILGATE', 150, 60, 'X'),
        t('DATE:', 47, 100, 'X'), t('Oct 2', 90, 100, 'X'),
        t('LOCATION:', 47, 116, 'X'), t('Lease 4', 120, 116, 'X'),
        t('PROJECT #:', 300, 100, 'X'), t('99', 380, 100, 'X'),
        t('Hazards identified: overhead lines, pinch points', 47, 160, 'X'),
        t('Deficiencies: None. Corrective action: N/A', 47, 180, 'X'),
        t('Any incidents or near misses? No', 47, 200, 'X'),
    ], []);
    const tailgateScan = page([t('Scanned with CamScanner', 230, 780, 'X')], [{ x: 0, y: 0, w: 612, h: 792, srcW: 2550, srcH: 3300 }]);
    const r = parseReportLayout([...standardPdf, tailgateText, tailgateScan]);

    it('skips attached pages entirely and says what they were', () => {
        expect(r.skippedPages).toEqual({ count: 2, looksLikeSafetyForms: true });
    });

    it('keeps tailgate text out of the report sections', () => {
        const all = r.sections.map(s => s.text).join('\n');
        expect(all).not.toMatch(/Hazards identified|Deficiencies|near misses|CamScanner/);
        expect(r.sections.map(s => s.label)).toEqual(['Project Activities', 'Activity — KP 1+200', 'Communication', 'Wildlife Observations']);
    });

    it('does not turn scanned pages into photos', () => {
        expect(r.photos).toHaveLength(2);
        expect(r.photos.every(p => p.rect.w < 400)).toBe(true);
    });

    it('reports nothing skipped for a plain export', () => {
        expect(parseReportLayout(standardPdf).skippedPages.count).toBe(0);
    });
});

describe('parseReportLayout — other PDFs', () => {
    it('falls back to notes + bare images for PDFs from other tools', () => {
        const r = parseReportLayout([page([
            t('Site Visit Summary', 72, 72, 'X'),
            t('Crew observed a sheen on the pond near the lease.', 72, 100, 'Y'),
        ], [{ x: 72, y: 200, w: 300, h: 220, srcW: 1200, srcH: 880 }])]);
        expect(r.kind).toBe('PDF');
        expect(r.sections[0].label).toBe('Report Notes');
        expect(r.sections[0].text).toContain('sheen on the pond');
        expect(r.photos).toHaveLength(1);
        expect(r.photos[0].description).toBe('');
    });

    it('skips whole-page scans but keeps real photos in PDFs from other tools', () => {
        const r = parseReportLayout([
            page([t('Site Visit Summary', 72, 72, 'X'), t('Crew observed a sheen on the pond near the lease.', 72, 100, 'Y')],
                [{ x: 72, y: 200, w: 300, h: 220, srcW: 1200, srcH: 880 }]),
            page([t('Tailgate meeting sign-in sheet', 200, 40, 'X')], [{ x: 10, y: 10, w: 590, h: 770, srcW: 2550, srcH: 3300 }]),
        ]);
        expect(r.photos).toHaveLength(1);
        expect(r.skippedPages).toEqual({ count: 1, looksLikeSafetyForms: true });
    });

    it('rejects scanned PDFs (full-page images, no text)', () => {
        expect(() => parseReportLayout([page([], [{ x: 0, y: 0, w: 612, h: 792, srcW: 2550, srcH: 3300 }])]))
            .toThrow(ScannedPdfError);
    });

    it('counts photo entries whose image is missing', () => {
        const r = parseReportLayout([page([...standardHeader(95), ...photoEntry(175, '1', ['x']), ...photoEntry(470, '2', ['y'])], [photoImg(166)])]);
        expect(r.photos).toHaveLength(1);
        expect(r.entriesWithoutImage).toBe(1);
    });
});

describe('parseReportLayout — binding each caption to the right photo', () => {
    it('a group heading and a blank caption never borrow text', () => {
        // Photo 1 has a blank description; a "Wetlands" group heading sits far below it, before photo 2.
        const r = parseReportLayout([page([
            ...standardHeader(95),
            t('Photo:', 47, 175, B), t('1', 84, 175), t('Description:', 47, 254, B),
            t('Wetlands', 47, 420, B),
            ...photoEntry(470, '2', ['Crew unloading supplies.']),
        ], [photoImg(166), photoImg(461)])]);
        expect(r.photos.map(p => p.description)).toEqual(['', 'Crew unloading supplies.']);
        expect(r.sections.find(s => s.label === 'Unassigned photo-page text')?.text).toBe('Wetlands');
    });

    it('SiteDocs grid: each caption belongs to the image directly above it, column by column', () => {
        const img = (x: number, y: number): PdfImageRect => ({ x, y, w: 116, h: 87, srcW: 600, srcH: 450 });
        const r = parseReportLayout([page([
            t('Proponent:', 47.5, 280, R), t('SaskPower', 340, 280, B),
            t('Project Name:', 47.5, 304, R), t('P3C Veg Management', 340, 304, B),
            t('Environmental Monitor:', 47.5, 328, R), t('A. Monitor', 340, 328, B),
            t('Friday, February 14th 2025, 3:11 PM (CST -06:00)', 70, 238, R),
            t('Viewing east to', 59.5, 575.5), t('structure #510.', 59.5, 588.3),
            t('Viewing north to', 182.7, 575.5), t('wetland at structure', 182.7, 588.3), t('#588.', 182.7, 601),
            t('FORM ID - aaaaaaaa-1111', 13.5, 787),
        ], [img(47.5, 470.5), img(170.5, 470.5), img(294.3, 470.5)])]);
        expect(r.format).toBe('sitedocs');
        expect(r.header.date).toBe('February 14th 2025');
        expect(r.photos.map(p => p.description)).toEqual(['Viewing east to structure #510.', 'Viewing north to wetland at structure #588.', '']);
        expect(r.sections.map(s => s.text).join(' ')).not.toMatch(/Viewing/);
    });

    it('a word hyphenated across caption lines is rejoined ("non-" / "compliance")', () => {
        const img: PdfImageRect = { x: 170, y: 470, w: 116, h: 87, srcW: 600, srcH: 450 };
        const r = parseReportLayout([page([t('Resulted in non-', 182, 575), t('compliance.', 182, 588)], [img])]);
        expect(r.photos[0].description).toBe('Resulted in non-compliance.');
    });

    it('SiteDocs: an attached form with a different FORM ID is skipped', () => {
        const r = parseReportLayout([
            page([t('Proponent:', 47.5, 280, R), t('SaskPower', 340, 280, B), t('Project Name:', 47.5, 304, R), t('P52', 340, 304, B),
                t('Project Activities:', 47.5, 330, R), t('Arrived on site.', 70, 350), t('FORM ID - aaaaaaaa-1111', 13.5, 787)]),
            page([t('Site Specific - Tailgate Meeting', 214, 144), t('Spill Kit:', 48, 300), t('Truck', 70, 320), t('FORM ID - bbbbbbbb-2222', 13.5, 787)]),
        ]);
        expect(r.skippedPages).toEqual({ count: 1, looksLikeSafetyForms: true });
        expect(r.sections.map(s => s.text).join(' ')).not.toMatch(/Spill Kit/);
    });

    it('wrapped lines are rejoined into one sentence', () => {
        const r = parseReportLayout([page([
            ...standardHeader(101),
            t('Project Activities:', 47, 175, B),
            t('07:00 - Arrived and reviewed the hazard and risk assessment with the', 70, 194),
            t('crew before starting work.', 70, 207),
            t('08:00 - Began mulching at structure 12.', 70, 225),
        ])]);
        expect(r.sections[0].text).toBe('07:00 - Arrived and reviewed the hazard and risk assessment with the crew before starting work.\n08:00 - Began mulching at structure 12.');
    });

    it('ligature splits ("identi" "fi" "ed") are joined without spaces', () => {
        const r = parseReportLayout([page([
            ...standardHeader(101),
            t('Wildlife Observations:', 47, 175, B),
            { str: 'Nest identi', x: 47, y: 194, w: 50, font: R }, { str: 'fi', x: 97, y: 194, w: 6, font: R }, { str: 'ed and', x: 103, y: 194, w: 30, font: R },
            { str: 'fl', x: 136, y: 194, w: 6, font: R }, { str: 'agged.', x: 142, y: 194, w: 28, font: R },
        ])]);
        expect(r.sections[0].text).toBe('Nest identified and flagged.');
    });
});

describe('extractPageLayouts — image placement', () => {
    it('applies a form XObject matrix to images drawn inside it (portrait photos in some exports)', async () => {
        const OPS = { save: 1, restore: 2, transform: 3, paintImageXObject: 4, paintInlineImageXObject: 5, paintFormXObjectBegin: 6, paintFormXObjectEnd: 7 };
        const page = {
            getViewport: () => ({ width: 612, height: 792, transform: [1, 0, 0, -1, 0, 792] }),
            getTextContent: async () => ({ items: [] }),
            getOperatorList: async () => ({
                fnArray: [OPS.save, OPS.paintFormXObjectBegin, OPS.paintImageXObject, OPS.paintFormXObjectEnd, OPS.restore],
                // the form scales its unit square to a 339 x 278 pt photo at (237, 378)
                argsArray: [[], [[339, 0, 0, 278, 237, 378], [0, 0, 1, 1]], ['img1', 1160, 950], [], []],
            }),
            cleanup: () => {},
        };
        const [layout] = await extractPageLayouts({ numPages: 1, getPage: async () => page }, OPS);
        expect(layout.images).toHaveLength(1);
        expect(layout.images[0]).toMatchObject({ x: 237, w: 339, h: 278, srcW: 1160 });
        expect(Math.round(layout.images[0].y)).toBe(792 - 378 - 278);
    });
});
