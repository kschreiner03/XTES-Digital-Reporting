import { describe, it, expect } from 'vitest';
import { labelText, alertCategories, reviewCategories, subjectSet } from './labels';
import { WETLAND_CASES, REQUIRED_CASES, CATEGORY_CASES, PARAPHRASE_CASES, FIELD_REVIEW_CASES, type Case } from './classifier.cases';
import { TAG_TOPICS } from './lexicon';

const sorted = (a: string[]) => [...new Set(a)].sort();

const check = (c: Case) => {
    const l = labelText(c.text);
    const why = () => [...l.alerts, ...l.review, ...l.notFlagged].map(r =>
        r.kind === 'finding' ? `${r.category}:${r.status}(${r.matched}) ${r.reason}` : `${r.subject}:${r.relation}(${r.matched})`).join(' | ');

    expect(sorted(alertCategories(l)), `alerts for "${c.text}" — ${why()}`).toEqual(sorted(c.alerts ?? []));
    expect(sorted(reviewCategories(l)), `review for "${c.text}" — ${why()}`).toEqual(sorted(c.review ?? []));
    if (c.subjects) expect(sorted(subjectSet(l)), `subjects for "${c.text}" — ${why()}`).toEqual(sorted(c.subjects));
    if (c.nearby) expect(sorted(l.nearby.map(s => s.subject)), `nearby for "${c.text}" — ${why()}`).toEqual(sorted(c.nearby));
    for (const [cat, status] of Object.entries(c.status ?? {})) {
        const hit = [...l.alerts, ...l.review].filter(a => a.category === cat).map(a => a.status);
        expect(hit, `status of ${cat} for "${c.text}"`).toContain(status);
        if (status === 'corrective') expect(hit, `"${c.text}" must not also be a current ${cat}`).not.toContain('confirmed');
    }
    for (const [cat, subjects] of Object.entries(c.affects ?? {})) {
        const aff = [...l.alerts, ...l.review].filter(a => a.category === cat).flatMap(a => a.affects ?? []);
        expect(sorted(aff), `affected subjects of ${cat} for "${c.text}"`).toEqual(sorted(subjects));
    }
    if (c.topics) expect(sorted(l.topics.filter(t => TAG_TOPICS.includes(t))), `topics for "${c.text}" — ${why()}`).toEqual(sorted(c.topics));
    if (c.milestone !== undefined) expect(l.milestones.length > 0, `milestone for "${c.text}"`).toBe(c.milestone);
    for (const a of c.activities ?? []) expect([...l.activities, ...l.milestones].map(x => x.activity), `activities for "${c.text}"`).toContain(a);
    // Nothing is ever a regulatory conclusion unless the text says so
    if (!(c.alerts ?? []).includes('compliance')) expect(alertCategories(l)).not.toContain('compliance');
};

describe('specification: wetland cases', () => {
    for (const c of WETLAND_CASES) it(c.text, () => check(c));
});

describe('specification: cross-category cases', () => {
    for (const c of REQUIRED_CASES) it(c.text, () => check(c));
});

describe('every category: positive, misleading and mixed wording', () => {
    for (const [cat, cases] of Object.entries(CATEGORY_CASES)) {
        describe(cat, () => { for (const c of cases) it(c.text, () => check(c)); });
    }
});

describe('field review (inspector-checked real descriptions)', () => {
    for (const c of FIELD_REVIEW_CASES) it(c.text, () => check(c));
});

describe('unseen paraphrases and punctuation variants', () => {
    for (const c of PARAPHRASE_CASES) it(c.text, () => check(c));
});

describe('explanations', () => {
    it('every alert says which phrase and rule caused it', () => {
        const l = labelText('Replaced leaking hose. Rutting observed within wetland W-03.');
        for (const a of l.alerts) {
            expect(a.matched.length).toBeGreaterThan(0);
            expect(a.rule).toMatch(/^\w+\.\w/);
            expect(a.reason.length).toBeGreaterThan(5);
        }
        const rut = l.alerts.find(a => a.category === 'erosion')!;
        expect(rut.matched.toLowerCase()).toBe('rutting');
        expect(rut.affects).toEqual(['wetland']);
    });

    it('evidence offsets point at the original text', () => {
        const text = '- View of Bulldozer — deemed  UNCLEAN before arriving.';
        const a = labelText(text).alerts[0];
        expect(text.slice(a.start, a.end)).toBe(a.matched);
    });
});
