// Turns engine output into what the as-built picker shows for ONE source unit
// (a photo's own description/fields, or one report section). Units are never
// merged: a photo's labels come only from that photo's text.

import {
    classify, ALERT_STATUSES, REVIEW_STATUSES, DIRECT_RELATIONS, PROXIMITY_RELATIONS,
    type Classification, type FindingResult, type SubjectResult, type ActivityResult,
} from './engine';
import type { AlertCategory, Subject, Topic } from './lexicon';

export interface UnitLabels {
    /** Confirmed findings and corrective actions — shown as alerts. */
    alerts: FindingResult[];
    /** Suspected findings — shown in "Needs review", never as confirmed. */
    review: FindingResult[];
    /** Subjects the unit directly documents (in, crossing, or simply shown). Drive subject filters. */
    subjects: SubjectResult[];
    /** Subjects only nearby / outside / named as unaffected. Searchable, not in filters. */
    nearby: SubjectResult[];
    /** Completed-work milestones ("Crossing complete"). */
    milestones: ActivityResult[];
    /** Confirmed activities (inspection, installation, dewatering, …). */
    activities: ActivityResult[];
    /** Everything that was recognised but deliberately NOT flagged, with the reason. */
    notFlagged: (FindingResult | SubjectResult)[];
    /** What the unit is about: directly shown features + work activities (see TOPIC_LABELS). */
    topics: Topic[];
}

export interface SourceField { field: string; text: string; subjectsOnly?: boolean }

const empty = (): UnitLabels => ({ alerts: [], review: [], subjects: [], nearby: [], milestones: [], activities: [], notFlagged: [], topics: [] });

// Activities that make a photo "about" a topic. Planned prep work counts (e.g. drilling holes
// for blasting); negated or merely discussed activities don't.
const ACTIVITY_TOPIC: Partial<Record<string, Topic>> = { dewatering: 'dewatering', blasting: 'blasting', slashing: 'slashing', salvage: 'fish' };

/**
 * Label one unit from its own fields. `subjectsOnly` fields (e.g. a photo's Location
 * field) can establish what/where a photo is, but never raise an alert.
 */
export const labelUnit = (fields: SourceField[]): UnitLabels => {
    const out = empty();
    for (const f of fields) {
        if (!f.text || !f.text.trim()) continue;
        const c: Classification = classify(f.text, f.field);
        if (!f.subjectsOnly) {
            for (const r of c.findings) {
                if (ALERT_STATUSES.includes(r.status)) out.alerts.push(r);
                else if (REVIEW_STATUSES.includes(r.status)) out.review.push(r);
                else out.notFlagged.push(r);
            }
            for (const a of c.activities) {
                if (a.status !== 'confirmed') continue;
                if (a.activity === 'completion') out.milestones.push(a);
                else out.activities.push(a);
            }
        }
        for (const s of c.subjects) {
            if (DIRECT_RELATIONS.includes(s.relation)) out.subjects.push(s);
            else if (PROXIMITY_RELATIONS.includes(s.relation)) out.nearby.push(s);
            else out.notFlagged.push(s);
        }
        if (!f.subjectsOnly) {
            for (const a of c.activities) {
                const t = ACTIVITY_TOPIC[a.activity];
                if (t && (a.status === 'confirmed' || a.status === 'planned')) out.topics.push(t);
            }
        }
    }
    out.topics = [...new Set([...out.subjects.map(s => s.subject as Topic), ...out.topics])];
    return out;
};

export const labelText = (text: string, field = 'description') => labelUnit([{ field, text }]);

/** Distinct alert categories, strongest status per category (confirmed beats corrective). */
export const alertCategories = (l: UnitLabels): AlertCategory[] => [...new Set(l.alerts.map(a => a.category))];
export const reviewCategories = (l: UnitLabels): AlertCategory[] =>
    [...new Set(l.review.map(a => a.category))].filter(c => !l.alerts.some(a => a.category === c));
export const subjectSet = (l: UnitLabels): Subject[] => [...new Set(l.subjects.map(s => s.subject))];

/** One-line "Why flagged?" for a finding or subject. */
export const explain = (r: FindingResult | SubjectResult): string => {
    if (r.kind === 'finding') {
        const where = r.affects?.length ? ` — affects ${r.affects.join(', ')}` : '';
        return `${r.matched} → ${r.status}: ${r.reason}${where} [${r.rule}]`;
    }
    return `${r.matched} → ${r.relation}: ${r.reason} [${r.rule}]`;
};
