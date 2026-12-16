import type { PhotoData } from '../types';
import { labelUnit, type UnitLabels } from './flagging/labels';
import { ALERT_LABELS, SUBJECT_LABELS, TOPIC_LABELS, TAG_TOPICS, type AlertCategory, type Subject, type Topic } from './flagging/lexicon';
import type { FindingResult, SubjectResult } from './flagging/engine';


// ─── Date helpers ────────────────────────────────────────────────────────────
// Report and photo dates are free text ("October 1, 2025", "Oct. 1 2025",
// "2025-10-01", "10/01/2025"), so parse leniently and always to local midnight.

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export const parseLooseDate = (raw: string | null | undefined): number | null => {
    if (!raw) return null;
    const s = raw.trim();
    if (!s) return null;

    // ISO yyyy-mm-dd (avoid Date.parse, which treats it as UTC)
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();

    // Numeric mm/dd/yyyy (North American)
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (m) {
        let year = +m[3];
        if (year < 100) year += 2000;
        let month = +m[1], day = +m[2];
        if (month > 12 && day <= 12) [month, day] = [day, month];
        return new Date(year, month - 1, day).getTime();
    }

    // "October 1, 2025", "Oct. 1st 2025", "1 October 2025"
    const cleaned = s.toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1').replace(/[.,]/g, ' ');
    const monthIdx = MONTH_NAMES.findIndex(mn => new RegExp(`\\b${mn}[a-z]*\\b`).test(cleaned));
    const nums = cleaned.match(/\d+/g);
    if (monthIdx >= 0 && nums && nums.length >= 2) {
        const year = nums.find(n => n.length === 4);
        const day = nums.find(n => n.length <= 2 && +n >= 1 && +n <= 31);
        if (year && day) return new Date(+year, monthIdx, +day).getTime();
    }

    const fallback = Date.parse(s);
    if (!isNaN(fallback)) {
        const d = new Date(fallback);
        return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    }
    return null;
};

export const dayKeyFromTs = (ts: number | null): string => {
    if (ts === null) return 'undated';
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const formatDayLabel = (key: string): string => {
    if (key === 'undated') return 'No date';
    const [y, mo, d] = key.split('-').map(Number);
    return new Date(y, mo - 1, d).toLocaleDateString('en-CA', { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' });
};

/** Stable sort by parsed photo date; photos without a readable date go last. */
export const sortPhotosByDate = <T extends Pick<PhotoData, 'date'>>(photos: T[]): T[] =>
    photos
        .map((p, i) => ({ p, i, ts: parseLooseDate(p.date) }))
        .sort((a, b) => {
            if (a.ts === null && b.ts === null) return a.i - b.i;
            if (a.ts === null) return 1;
            if (b.ts === null) return -1;
            return a.ts - b.ts || a.i - b.i;
        })
        .map(x => x.p);

/**
 * Merge new photos into an existing list by date WITHOUT reordering the
 * existing photos: each incoming photo goes after the last existing photo
 * dated on or before it. Undated incoming photos go at the end.
 */
export const insertByDate = <T extends Pick<PhotoData, 'date'>>(existing: T[], incoming: T[]): T[] => {
    const result = [...existing];
    for (const photo of sortPhotosByDate(incoming)) {
        const ts = parseLooseDate(photo.date);
        if (ts === null) { result.push(photo); continue; }
        let insertAt = 0;
        for (let i = 0; i < result.length; i++) {
            const t = parseLooseDate(result[i].date);
            if (t !== null && t <= ts) insertAt = i + 1;
        }
        // Nothing dated on/before it: place before the first later-dated photo
        if (insertAt === 0) {
            const firstLater = result.findIndex(p => { const t = parseLooseDate(p.date); return t !== null && t > ts; });
            insertAt = firstLater === -1 ? result.length : firstLater;
        }
        result.splice(insertAt, 0, photo);
    }
    return result;
};

// ─── Ordering options (import + "Sort by") ───────────────────────────────────

export type PhotoOrder = 'date' | 'report' | 'location' | 'location-date' | 'date-location';

export const PHOTO_ORDERS: { id: PhotoOrder; label: string; hint: string; importOnly?: boolean }[] = [
    { id: 'date', label: 'By date', hint: 'Merged into the log by date. Photos already in the log keep their order.' },
    { id: 'report', label: 'Original report order', hint: 'Added at the end, exactly as ordered in each report (reports in the order you picked them).', importOnly: true },
    { id: 'location', label: 'By location', hint: 'Grouped by location (KP / station numbers sort numerically). Photos without a location go last.' },
    { id: 'location-date', label: 'By location, then date', hint: 'Grouped by location; oldest first within each location.' },
    { id: 'date-location', label: 'By date, then location', hint: 'Oldest day first; within a day, by location.' },
];

const locationCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
type Orderable = Pick<PhotoData, 'date' | 'location'>;
const compareLocation = (a: Orderable, b: Orderable) => {
    const x = (a.location ?? '').trim(), y = (b.location ?? '').trim();
    if (!x || !y) return x ? -1 : y ? 1 : 0; // blanks last
    return locationCollator.compare(x, y);
};
const compareDate = (a: Orderable, b: Orderable) => {
    const x = parseLooseDate(a.date), y = parseLooseDate(b.date);
    if (x === null || y === null) return x !== null ? -1 : y !== null ? 1 : 0; // undated last
    return x - y;
};

/** Stable sort by one of the orders (ties keep their current order). */
export const sortPhotosBy = <T extends Orderable>(photos: T[], order: Exclude<PhotoOrder, 'report'>): T[] => {
    const cmp: ((a: T, b: T) => number)[] =
        order === 'date' ? [compareDate]
        : order === 'location' ? [compareLocation]
        : order === 'location-date' ? [compareLocation, compareDate]
        : [compareDate, compareLocation];
    return photos
        .map((p, i) => ({ p, i }))
        .sort((a, b) => { for (const c of cmp) { const d = c(a.p, b.p); if (d) return d; } return a.i - b.i; })
        .map(x => x.p);
};

/** Picker photos back in their original report order (report picked first, then photo order within it). */
export const sortByReportOrder = <T extends { key: string }>(photos: T[]): T[] => {
    const parts = (k: string) => k.split('-').map(Number);
    return [...photos].sort((a, b) => { const [ra, ia] = parts(a.key), [rb, ib] = parts(b.key); return ra - rb || ia - ib; });
};

/**
 * Put imported photos into the log. 'date' merges by date without moving existing
 * photos; every other order appends them at the end, arranged that way
 * ('report' expects them already in report order).
 */
export const placeIncoming = <T extends Orderable>(existing: T[], incoming: T[], order: PhotoOrder): T[] =>
    order === 'date' ? insertByDate(existing, incoming)
    : [...existing, ...(order === 'report' ? incoming : sortPhotosBy(incoming, order))];

// ─── Notable-event flags ─────────────────────────────────────────────────────

// ─── Notable-event flags ─────────────────────────────────────────────────────
// Classification is done by the contextual engine in ./flagging. Each unit (a
// photo's own fields, or one report section) is classified on its own text only.


export interface FlagCategory { id: string; label: string }

export const FLAG_CATEGORIES: FlagCategory[] = (Object.keys(ALERT_LABELS) as AlertCategory[]).map(id => ({ id, label: ALERT_LABELS[id] }));
export const SUBJECT_CATEGORIES: { id: Subject; label: string }[] = (Object.keys(SUBJECT_LABELS) as Subject[]).map(id => ({ id, label: SUBJECT_LABELS[id] }));
/** Topic tags: what a photo is about (wetland work, dewatering, blasting, …). `tag` = shown on the photo. */
export const TOPIC_CATEGORIES: { id: Topic; label: string; tag: boolean }[] =
    (Object.keys(TOPIC_LABELS) as Topic[]).map(id => ({ id, label: TOPIC_LABELS[id], tag: TAG_TOPICS.includes(id) }));

export interface FlagHit {
    category: string;            // alert category id, or 'highlight'
    sentence: string;            // the sentence the flag is based on
    source: string;              // e.g. "Wildlife Observations" or "Photo 4"
    status?: FindingResult['status'];
    matched?: string;            // the phrase that matched
    rule?: string;               // rule id, for "Why flagged?"
    reason?: string;             // plain-language reason
    affects?: Subject[];         // e.g. rutting *in a wetland*
}

export interface SubjectHit {
    subject: Subject;
    relation: SubjectResult['relation'];
    matched: string;
    sentence: string;
    reason: string;
    nestStatus?: SubjectResult['nestStatus'];
}

const toHit = (r: FindingResult, source: string): FlagHit => ({
    category: r.category, sentence: r.sentence, source, status: r.status,
    matched: r.matched, rule: r.rule, reason: r.reason, affects: r.affects,
});
const toSubject = (r: SubjectResult): SubjectHit => ({
    subject: r.subject, relation: r.relation, matched: r.matched, sentence: r.sentence, reason: r.reason, nestStatus: r.nestStatus,
});

/** Confirmed alerts (and corrective actions) in a piece of text. */
export const findFlags = (text: string, source: string): FlagHit[] =>
    labelUnit([{ field: source, text }]).alerts.map(r => toHit(r, source));

/** Suspected findings that need a person to look. */
export const findReview = (text: string, source: string): FlagHit[] =>
    labelUnit([{ field: source, text }]).review.map(r => toHit(r, source));

// ─── Source reports ──────────────────────────────────────────────────────────

export interface ReportSection {
    label: string;
    text: string;
    /** Text the author highlighted in the DFR editor, treated as notable. */
    highlighted: string[];
}

export interface BrowserPhoto extends PhotoData {
    /** Unique key inside the browser (source index + photo index). */
    key: string;
    /** Stable across re-imports and file formats (.dfr vs PDF of the same report). Used for saved corrections. */
    identity: string;
    sourceName: string;
    dayKey: string;
    /** Alerts from THIS photo's own description (confirmed findings and corrective actions). */
    flags: FlagHit[];
    /** Suspected findings from this photo's own description. */
    review: FlagHit[];
    /** What the photo directly documents (wetland, crossing, nest, …). */
    subjects: SubjectHit[];
    /** Things only near / outside / named as unaffected. Searchable, not filtered. */
    nearby: SubjectHit[];
    /** Completed-work milestones. */
    milestones: string[];
    /** What the photo is about — wetland work, dewatering, fish salvage, controls, blasting, slashing, … */
    topics: Topic[];
    /** Small preview (blob: URL) used in grids; imageUrl stays full-size. */
    thumbUrl?: string;
    /** SHA-1 of the image bytes, for duplicate detection. */
    hash?: string;
    /** Perceptual hash, catches the same photo re-encoded (e.g. cropped from a PDF). */
    phash?: string;
    /** 32×32 greyscale + aspect, confirms a perceptual match (see photoMatch.ts). */
    fp?: Uint8Array;
    aspect?: number;
    /** Set when the same image is already in the log, or earlier in this import. */
    duplicateOf?: 'log' | 'import';
}

export interface SourceReport {
    name: string;
    kind: 'DFR' | 'SaskPower DFR' | 'Photo Log' | 'Combined Log' | 'DFR (PDF)' | 'SaskPower DFR (PDF)' | 'PDF';
    /** Stable report identity (project # + date + name), shared by a .dfr and its PDF. */
    identity: string;
    dayKey: string;
    sections: ReportSection[];
    /** Alerts from the report TEXT (sections). Never attached to individual photos. */
    flags: FlagHit[];
    review: FlagHit[];
    photos: BrowserPhoto[];
}

const highlightedSnippets = (text: string, ranges?: { start: number; end: number }[]): string[] =>
    (ranges || [])
        .map(r => text.slice(Math.max(0, r.start), Math.max(0, r.end)).trim())
        .filter(Boolean);

const collectSections = (body: any, fields: [string, string][]): ReportSection[] => {
    const sections: ReportSection[] = [];
    const push = (label: string, text: unknown, ranges?: any) => {
        if (typeof text !== 'string' || !text.trim()) return;
        sections.push({ label, text: text.trim(), highlighted: highlightedSnippets(text, ranges) });
    };

    push('General Activity', body.generalActivity, body.highlights?.generalActivity);
    if (Array.isArray(body.locationActivities)) {
        for (const la of body.locationActivities) {
            push(la.location ? `Activity — ${la.location}` : 'Activity', la.activities, la.highlights?.activities);
        }
    }
    if (!body.locationActivities?.length) push('Project Activities', body.projectActivities);
    for (const [key, label] of fields) push(label, body[key], body.highlights?.[key]);
    return sections;
};

const STANDARD_FIELDS: [string, string][] = [
    ['communication', 'Communication'],
    ['weatherAndGroundConditions', 'Weather & Ground Conditions'],
    ['environmentalProtection', 'Environmental Protection'],
    ['wildlifeObservations', 'Wildlife Observations'],
    ['furtherRestoration', 'Further Restoration'],
];

const SASKPOWER_FIELDS: [string, string][] = [
    ['equipmentOnsite', 'Equipment Onsite'],
    ['weatherAndGroundConditions', 'Weather & Ground Conditions'],
    ['environmentalProtection', 'Environmental Protection'],
    ['wildlifeObservations', 'Wildlife Observations'],
    ['futureMonitoring', 'Future Monitoring'],
];

/** Report identity: the same DFR imported as .dfr or as PDF gets the same key. */
export const reportIdentity = (h: { projectNumber?: string; date?: string; projectName?: string }, fallback: string) => {
    const norm = (v?: string) => (v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const day = dayKeyFromTs(parseLooseDate(h.date));
    const parts = [norm(h.projectNumber), day === 'undated' ? '' : day, norm(h.projectName)].filter(Boolean);
    return parts.length >= 2 ? parts.join('|') : `file|${norm(fallback)}`;
};

/**
 * Normalise any supported project payload (recent-project state or file JSON)
 * into a SourceReport. Photos are returned without resolved images; the caller
 * fills imageUrl.
 */
export const buildSourceReport = (data: any, fallbackName: string, sourceIndex: number): SourceReport | null => {
    if (!data || !Array.isArray(data.photosData)) return null;

    let kind: SourceReport['kind'];
    let headerDate: string | undefined;
    let name: string;
    let sections: ReportSection[] = [];
    let identity: string;

    if (data.bodyData) {
        kind = 'DFR';
        headerDate = data.headerData?.date;
        name = data.headerData?.projectName || fallbackName;
        sections = collectSections(data.bodyData, STANDARD_FIELDS);
        identity = reportIdentity(data.headerData ?? {}, fallbackName);
    } else if ('environmentalMonitor' in data || 'vendorAndForeman' in data) {
        kind = 'SaskPower DFR';
        headerDate = data.date;
        name = data.projectName || fallbackName;
        sections = collectSections(data, SASKPOWER_FIELDS);
        identity = reportIdentity(data, fallbackName);
    } else {
        kind = fallbackName.toLowerCase().endsWith('.clog') ? 'Combined Log' : 'Photo Log';
        headerDate = data.headerData?.date;
        name = data.headerData?.projectName || fallbackName;
        identity = reportIdentity(data.headerData ?? {}, fallbackName);
    }

    return sourceReportFromParts({ name, kind, headerDate, sections, photos: data.photosData as PhotoData[], identity }, sourceIndex);
};

/** Label one photo from ITS OWN fields only. Location can say where/what, never raise an alert. */
export const labelPhoto = (p: Pick<PhotoData, 'description' | 'location'>): UnitLabels =>
    labelUnit([
        { field: 'description', text: p.description || '' },
        { field: 'location', text: p.location || '', subjectsOnly: true },
    ]);

const dedupeSubjects = (list: SubjectResult[]) => {
    const seen = new Set<string>();
    return list.filter(s => { const k = s.subject + s.relation; if (seen.has(k)) return false; seen.add(k); return true; }).map(toSubject);
};

/**
 * Shared final step for every source (project files and PDFs): date the report,
 * classify its sections and each photo separately, and key its photos.
 */
export const sourceReportFromParts = (
    parts: { name: string; kind: SourceReport['kind']; headerDate?: string; sections: ReportSection[]; photos: PhotoData[]; identity?: string },
    sourceIndex: number,
): SourceReport => {
    const { name, kind, headerDate, sections } = parts;
    const reportTs = parseLooseDate(headerDate);
    const reportDay = dayKeyFromTs(reportTs);
    const identity = parts.identity ?? reportIdentity({ date: headerDate, projectName: name }, name);

    const flags: FlagHit[] = [];
    const review: FlagHit[] = [];
    for (const s of sections) {
        const l = labelUnit([{ field: s.label, text: s.text }]);
        flags.push(...l.alerts.map(r => toHit(r, s.label)));
        review.push(...l.review.map(r => toHit(r, s.label)));
        for (const h of s.highlighted) {
            if (!flags.some(f => f.sentence.includes(h))) {
                flags.push({ category: 'highlight', sentence: h, source: `${s.label} (highlighted)`, reason: 'highlighted by the author in the DFR' });
            }
        }
    }

    const photos: BrowserPhoto[] = parts.photos.map((p, i) => {
        const ts = parseLooseDate(p.date) ?? reportTs;
        const label = p.isMap ? p.photoNumber || 'Map' : `Photo ${p.photoNumber || i + 1}`;
        const l = labelPhoto(p);
        return {
            ...p,
            date: p.date || headerDate || '',
            key: `${sourceIndex}-${i}`,
            identity: `${identity}#${p.isMap ? 'M' : 'P'}${p.photoNumber || `i${i}`}`,
            sourceName: name,
            dayKey: dayKeyFromTs(ts),
            flags: l.alerts.map(r => toHit(r, label)),
            review: l.review.map(r => toHit(r, label)),
            subjects: dedupeSubjects(l.subjects),
            nearby: dedupeSubjects(l.nearby),
            milestones: [...new Set(l.milestones.map(m => m.matched))],
            topics: l.topics,
        };
    });

    return { name, kind, identity, dayKey: reportDay, sections, flags, review, photos };
};

export const HIGHLIGHT_CATEGORY: FlagCategory = { id: 'highlight', label: 'Highlighted in DFR' };
export const REVIEW_CATEGORY: FlagCategory = { id: 'review', label: 'Needs review' };

export const getFlagCategory = (id: string): FlagCategory =>
    FLAG_CATEGORIES.find(c => c.id === id) ?? (id === 'review' ? REVIEW_CATEGORY : HIGHLIGHT_CATEGORY);

// ─── Saved corrections ───────────────────────────────────────────────────────
// A person can dismiss a wrong alert or confirm a review item for one photo.
// Keyed by the photo's stable identity, so it survives re-import, sorting and
// importing the same report as PDF; automatic labels are never stored.

export type OverrideDecision = 'dismissed' | 'confirmed';
export type OverrideMap = Record<string, Record<string, OverrideDecision>>; // photo identity → category → decision

/** Alerts/review for a photo after the person's corrections. */
export const effectiveLabels = (p: Pick<BrowserPhoto, 'identity' | 'flags' | 'review'>, overrides: OverrideMap = {}) => {
    const o = overrides[p.identity] ?? {};
    const flags = p.flags.filter(f => o[f.category] !== 'dismissed');
    const promoted = p.review.filter(f => o[f.category] === 'confirmed' && !flags.some(x => x.category === f.category));
    const review = p.review.filter(f => !o[f.category] && !flags.some(x => x.category === f.category));
    return { flags: [...flags, ...promoted.map(f => ({ ...f, status: 'confirmed' as const, reason: `confirmed by you (${f.reason ?? ''})` }))], review };
};

// ─── Day grouping & filters ──────────────────────────────────────────────────

export interface DaySummary {
    key: string;
    reports: SourceReport[];
    photos: BrowserPhoto[];
    flags: FlagHit[];  // report-text flags + photo-description flags (each keeps its source)
    review: FlagHit[];
    /** Only the report-text (section) findings for this day — context, never photo tags. */
    reportFlags: FlagHit[];
    reportReview: FlagHit[];
}

export const groupByDay = (reports: SourceReport[]): DaySummary[] => {
    const days = new Map<string, DaySummary>();
    const get = (key: string) => {
        let d = days.get(key);
        if (!d) { d = { key, reports: [], photos: [], flags: [], review: [], reportFlags: [], reportReview: [] }; days.set(key, d); }
        return d;
    };
    for (const r of reports) {
        if (r.sections.length > 0 || r.photos.length === 0) {
            const d = get(r.dayKey);
            d.reports.push(r);
            d.flags.push(...r.flags);
            d.review.push(...r.review);
            d.reportFlags.push(...r.flags);
            d.reportReview.push(...r.review);
        }
        for (const p of r.photos) {
            const d = get(p.dayKey);
            if (!d.reports.includes(r) && r.sections.length === 0) d.reports.push(r);
            d.photos.push(p);
            d.flags.push(...p.flags);
            d.review.push(...p.review);
        }
    }
    return [...days.values()].sort((a, b) => {
        if (a.key === 'undated') return 1;
        if (b.key === 'undated') return -1;
        return a.key.localeCompare(b.key);
    });
};

export interface PickerFilter {
    anyEvent: boolean;            // photo has any alert
    review: boolean;              // photo has something to review
    categories: Set<string>;      // alert categories (any of)
    topics: Set<string>;          // topic tags (any of): wetland, dewatering, blasting, …
    query: string;                // free text over description, location and nearby references
}

export const emptyFilter = (): PickerFilter => ({ anyEvent: false, review: false, categories: new Set(), topics: new Set(), query: '' });
export const filterActive = (f: PickerFilter) => f.anyEvent || f.review || f.categories.size > 0 || f.topics.size > 0 || !!f.query.trim();

/** Photo-level filter: only this photo's own labels count, never its report's text. */
export const photoMatches = (p: BrowserPhoto, f: PickerFilter, overrides: OverrideMap = {}): boolean => {
    if (!filterActive(f)) return true;
    const { flags, review } = effectiveLabels(p, overrides);
    const alertCats = new Set(flags.filter(x => x.category !== 'highlight').map(x => x.category));
    if (f.anyEvent && alertCats.size === 0) return false;
    if (f.review && review.length === 0) return false;
    if (f.categories.size && ![...f.categories].some(c => alertCats.has(c) || (f.review && review.some(r => r.category === c)))) return false;
    if (f.topics.size && !p.topics.some(t => f.topics.has(t))) return false;
    const q = f.query.trim().toLowerCase();
    if (q && ![p.description, p.location, p.sourceName, ...p.nearby.map(n => n.matched)].some(t => (t || '').toLowerCase().includes(q))) return false;
    return true;
};

/** Report-text findings that match the category part of a filter (shown as day context, never as photo tags). */
export const reportTextMatches = (d: DaySummary, f: PickerFilter): FlagHit[] => {
    // Topic and text filters are about what photos show; report text can't satisfy them.
    if (!filterActive(f) || f.topics.size || f.query.trim()) return [];
    const pool = [...(f.anyEvent || f.categories.size ? d.reportFlags : []), ...(f.review ? d.reportReview : [])]
        .filter(x => x.category !== 'highlight');
    return f.categories.size ? pool.filter(x => f.categories.has(x.category)) : pool;
};

export const dayMatches = (d: DaySummary, f: PickerFilter, overrides: OverrideMap = {}) =>
    !filterActive(f) || d.photos.some(p => photoMatches(p, f, overrides)) || reportTextMatches(d, f).length > 0;
