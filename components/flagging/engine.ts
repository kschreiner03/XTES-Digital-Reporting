// Deterministic contextual classifier for DFR text (photo descriptions, report sections).
//
// For every mention of a finding, subject or activity it decides, independently:
//   1. subject documented (wetland, watercourse, nest, equipment, …)
//   2. relationship to that subject (in, crossing, adjacent, outside, absent, planned, …)
//   3. activity (inspection, testing, installation, repair, completion, …)
//   4. finding status (confirmed, suspected, absent, inspection objective, planned,
//      discussed, historical, tested, corrective, resolved, inactive)
//
// Context is resolved per mention ConText-style (cf. medspaCy ConText): trigger
// phrases carry a direction and a scope that stops at clause boundaries and at
// "pivot" verbs, so independent findings in one description stay independent:
//   "No leaks or spills observed but bucket damage noted."  → damage only
//   "Inspected for leaks and found one at the fitting."      → confirmed leak
//   "Replaced leaking hose."                                  → corrective action
// Nothing here looks at images, and nothing is fed back from generated labels.

import {
    FINDINGS, SUBJECTS, ACTIVITIES, ALERT_LABELS, SUBJECT_LABELS, ACTIVITY_LABELS,
    type AlertCategory, type Subject, type Activity, type FindingEntry,
} from './lexicon';

// ─── Public types ────────────────────────────────────────────────────────────

export type FindingStatus =
    | 'confirmed' | 'suspected' | 'corrective'                  // reported as alerts / review
    | 'absent' | 'objective' | 'planned' | 'discussed' | 'historical' | 'tested' | 'resolved' | 'inactive';

export type Relation = 'in' | 'crossing' | 'edge' | 'adjacent' | 'outside' | 'documented' | 'indirect' | 'absent' | 'planned' | 'discussed' | 'historical';

export interface Evidence {
    field: string;       // which field the text came from (description, location, section label…)
    sentence: string;    // original sentence
    matched: string;     // original matched phrase
    start: number;       // offsets of the match in the original field text
    end: number;
}

export interface FindingResult extends Evidence {
    kind: 'finding';
    category: AlertCategory;
    status: FindingStatus;
    rule: string;
    reason: string;
    affects?: Subject[];
}

export interface SubjectResult extends Evidence {
    kind: 'subject';
    subject: Subject;
    relation: Relation;
    rule: string;
    reason: string;
    nestStatus?: 'active' | 'inactive' | 'unknown';
}

export interface ActivityResult extends Evidence {
    kind: 'activity';
    activity: Activity;
    status: 'confirmed' | 'absent' | 'planned' | 'discussed' | 'objective';
    rule: string;
}

export interface Classification {
    findings: FindingResult[];
    subjects: SubjectResult[];
    activities: ActivityResult[];
}

/** Statuses that make a finding show up as an alert or for review. */
export const ALERT_STATUSES: FindingStatus[] = ['confirmed', 'corrective'];
export const REVIEW_STATUSES: FindingStatus[] = ['suspected'];
/** Relations that mean the photo/text directly documents the subject (used by subject filters). */
// 'edge' = work along / at the edge of it (e.g. silt fence along wetland 1) — counts as about the wetland.
export const DIRECT_RELATIONS: Relation[] = ['in', 'crossing', 'edge', 'documented'];
/** Mentioned but not shown: near it, outside it, or only as something that was NOT affected. Searchable, not filtered. */
export const PROXIMITY_RELATIONS: Relation[] = ['adjacent', 'outside', 'indirect'];

// ─── Normalisation (keeps an offset map back to the original text) ──────────

interface Norm { text: string; map: number[] }

const normalise = (s: string): Norm => {
    let text = '';
    const map: number[] = [];
    let lastSpace = true;
    for (let i = 0; i < s.length; i++) {
        let ch = s[i];
        if (/[‘’ʼ]/.test(ch)) ch = "'";
        else if (/[“”]/.test(ch)) ch = '"';
        else if (/[‐-―−]/.test(ch)) ch = '-';
        if (/\s/.test(ch)) {
            if (lastSpace) continue;
            ch = ' ';
            lastSpace = true;
        } else lastSpace = false;
        text += ch.toLowerCase();
        map.push(i);
    }
    map.push(s.length);
    return { text, map };
};

// ─── Sentences and clauses ───────────────────────────────────────────────────

const ABBREVIATIONS = /\b(?:str|strs|approx|no|nos|e\.g|i\.e|etc|km|hwy|st|ave|rd|dr|mr|mrs|ms|vs|ft|ca|est|max|min|sec|twp|rge|sp|spp|inc|ltd|co|kp|ne|nw|se|sw|n|s|e|w)\.$/i;

interface Span { start: number; end: number }

/** Sentences of a field, as spans of the ORIGINAL text. A short form answer stays with its question. */
const splitSentences = (text: string): Span[] => {
    const out: Span[] = [];
    let start = 0;
    const push = (end: number) => {
        let s = start, e = end;
        while (s < e && /[\s•*\-–—]/.test(text[s]) && !(text[s] === '-' && /\d/.test(text[s + 1] ?? ''))) s++;
        while (e > s && /\s/.test(text[e - 1])) e--;
        if (e > s) out.push({ start: s, end: e });
    };
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\n' || ch === '\r') {
            // A wrapped line continues the sentence: previous line unfinished, next starts in lower case
            const prev = text.slice(start, i).trimEnd();
            const rawNext = text.slice(i + 1);
            const bulleted = /^\s*[•*\-–—]\s/.test(rawNext);
            const next = rawNext.replace(/^[\s•*\-–—]+/, '');
            const midway = /(?:,|\b(?:and|or|the|a|an|to|of|for|with|in|on|at|by|from|as|that|which|discuss|review|reviewed|regarding|about|including|into|onto))$/i.test(prev);
            // A wrapped line continues the sentence (a new bullet only when the previous line stops mid-phrase)
            if (prev && !/[.!?:;]$/.test(prev) && /^[a-z(]/.test(next) && (!bulleted || midway)) continue;
            push(i); start = i + 1; continue;
        }
        if (ch === '.' || ch === '!' || ch === '?') {
            const next = text.slice(i + 1, i + 12);
            if (!/^\s/.test(next) && i + 1 < text.length) continue;               // "3.5", "e.g.x"
            const before = text.slice(start, i + 1);
            if (ch === '.' && ABBREVIATIONS.test(before) && /^\s+[a-z0-9#(]/.test(next)) continue; // "str. 201", "No. 5"
            if (ch === '?' && /^\s+(?:yes|no|n\/?a|none|nil)\b/i.test(next)) continue;          // "Any incidents? No"
            push(i + 1); start = i + 1;
        }
    }
    push(text.length);
    return out;
};

// Clause boundaries inside a sentence (normalised text). Commas are NOT boundaries:
// they usually separate list items ("for damage, wear and leaks").
const CLAUSE_BREAK = /;|:(?!\d)|\bbut\b|\bhowever\b|\balthough\b|\bthough\b|\byet\b|\bexcept\b|\bwhereas\b|\bapart from\b|\bother than\b/g;

const clausesOf = (n: string): Span[] => {
    const cuts: Span[] = [];
    let start = 0;
    for (const m of n.matchAll(CLAUSE_BREAK)) {
        const i = m.index!;
        if (n[i] === ':' && /\d$/.test(n.slice(0, i)) ) continue; // times like 8:30
        cuts.push({ start, end: i });
        start = i + m[0].length;
    }
    cuts.push({ start, end: n.length });
    return cuts;
};

// ─── Context triggers ────────────────────────────────────────────────────────

type ModType = 'NEG' | 'POSSIBLE' | 'PLANNED' | 'HYPO' | 'OBJECTIVE' | 'DISCUSSED' | 'HISTORICAL' | 'CORRECTIVE' | 'RESOLVED';

interface TriggerDef { type: ModType; dir: 'f' | 'b'; re: RegExp; window: number; label: string }

const OBS_VERBS = /\b(?:observed|found|noted|identified|detected|seen|present|occurred|occurring|encountered|evident|recorded|documented|reported|visible|located)\b/;
const NEW_CLAUSE = /,?\s\b(?:and|while|whereas|then|so)\s+(?:the|a|an|then|one|two|three|crews?|operators?|it|they|we|he|she|our|their)\b/;
const DISCOVERY = /\b(?:found|noted|identified|revealed|discovered|detected|observed|showed|indicated)\b/;

const T = (type: ModType, dir: 'f' | 'b', src: string, window: number, label: string): TriggerDef =>
    ({ type, dir, re: new RegExp(src, 'g'), window, label });

const TRIGGERS: TriggerDef[] = [
    // negation
    T('NEG', 'f', String.raw`\b(?:no(?!\.\s*\d)|not|nor|never|unlikely(?: to)?|not likely(?: to)?|without|neither|zero|nil|none of(?: the)?|free (?:of|from)|clear of|absence of|absent of|lack of|no signs? of|no evidence of|no indication of|nothing (?:to report|of concern|concerning|found|observed)?(?: regarding| about| of)?)\b`, 12, 'negation'),
    T('NEG', 'b', String.raw`\b(?:(?:was|were|is|are|has|have|had|been) not|not) (?:observed|found|noted|identified|detected|present|seen|visible|encountered|evident|apparent|recorded|occur(?:red)?|located)\b|\bnot (?:yet )?(?:completed?|done|finished|installed|repaired|fixed|replaced|started|conducted|performed|undertaken)\b|\bnone (?:observed|found|noted|identified|detected|present|seen)\b|\bnot (?:an issue|a concern|of concern)\b|\babsent\b`, 10, 'negation'),
    // uncertainty
    T('POSSIBLE', 'f', String.raw`\b(?:possible|possibly|potential(?:ly)?|suspected|suspect|probable|probably|likely|apparent(?:ly)?|presumed|unconfirmed|may|might|could(?! not)|appears? to(?: be)?|seems? to(?: be)?|signs? of|evidence of|indications? of|what (?:appears|looks) to be|looks like|it appear(?:s|ed)|appeared(?: to(?: be)?)?|it seem(?:s|ed)|seemed(?: to(?: be)?)?)\b`, 5, 'uncertainty'),
    T('POSSIBLE', 'b', String.raw`\b(?:suspected|possibly|unconfirmed|to be confirmed|tbc|not confirmed|needs? confirmation)\b|\(\?\)|\?`, 5, 'uncertainty'),
    // future / plans
    T('PLANNED', 'f', String.raw`\b(?:planned|proposed|scheduled|upcoming|future|anticipated|expected|will|shall|plan(?:s|ning)? to|intend(?:s|ed)? to|to be|prior to|before|pending|awaiting|in preparation for)\b`, 7, 'plan / future'),
    // a suggestion covers the whole proposal that follows it
    T('PLANNED', 'f', String.raw`\b(?:(?:it was |it is )?suggest(?:s|ed)?(?: that)?|recommend(?:s|ed)?(?: that)?|should be|could be|would be)\b`, 16, 'suggestion / recommendation'),
    T('PLANNED', 'b', String.raw`\b(?:planned|proposed|scheduled|anticipated|expected|tomorrow|next (?:week|day|month|season|year)|later (?:today|this week)|upcoming|to be (?:completed|installed|done|conducted|scheduled))\b`, 10, 'plan / future'),
    T('HYPO', 'f', String.raw`\b(?:if|unless|in case of|in the event of|should (?:a|an|any|there)|would|to prevent|prevent(?:s|ing|ion of)?|avoid(?:s|ing|ed)?|minimi[sz](?:e|es|ing|ed)(?: the)?(?: risk of)?|reduc(?:e|es|ing)(?: the)?(?: risk of)?|risk of|potential for|protect(?:s|ing|ion)? (?:against|from)|in order to avoid|ensure no|so that no)\b`, 7, 'preventive / hypothetical'),
    // inspection purpose ("inspected X for leaks", "swept for nests")
    T('OBJECTIVE', 'f', String.raw`\b(?:inspect|check|monitor|look|watch|survey|scan|examin|sweep|swept|search|assess|test|screen)\w*\b(?:\s+[\w/'#-]+){0,4}?\s+for\b`, 14, 'inspection objective'),
    // discussion / training
    T('DISCUSSED', 'f', String.raw`\b(?:discuss(?:ed|ion of|ing)?|review(?:ed|ing)?|talked about|went over|reminded(?: the)?(?: crews?| operators?| workers?)? (?:of|about|to)|toolbox talk(?: on| about)?|tailgate (?:meeting|topic)s?(?: on| about)?|briefed on|briefing on|training on|orientation on|(?:status|details|information|update)s? (?:of|on|about|regarding)|regarding|in regards? to|with respect to)\b`, 12, 'discussion / reference'),
    T('DISCUSSED', 'b', String.raw`\b(?:discussed|reviewed|covered|talked about|at (?:the )?(?:tailgate|toolbox|safety meeting|morning meeting|tailgate meeting)|during (?:the )?(?:tailgate|toolbox|safety meeting|orientation))\b`, 10, 'discussion'),
    // history
    T('HISTORICAL', 'f', String.raw`\b(?:previous(?:ly)?|prior|historic(?:al|ally)?|old|former|earlier|last (?:week|month|year|season|summer|fall|winter|spring))\b`, 3, 'historical'),
    T('HISTORICAL', 'b', String.raw`\b(?:previously|last (?:week|month|year|season)|in (?:previous|prior) years?|from (?:a )?previous)\b`, 6, 'historical'),
    // repairs / fixes
    T('CORRECTIVE', 'f', String.raw`\b(?:replac(?:ed|ing)|repair(?:ed|ing)|fix(?:ed|ing)|patch(?:ed|ing)|clean(?:ed|ing)? up|remediat(?:ed|ing)|re-?install(?:ed|ing)|swapped(?: out)?|tighten(?:ed|ing)|re-?secured|corrected|addressed)\b`, 4, 'corrective action'),
    T('CORRECTIVE', 'b', String.raw`\b(?:(?:was|were|has been|have been|been|got) )?(?:repaired|replaced|fixed|patched|cleaned up|remediated|corrected|addressed|re-?installed|re-?secured)\b`, 4, 'corrective action'),
    T('RESOLVED', 'f', String.raw`\b(?:no longer|resolved|verified (?:repaired|fixed|resolved)|confirmed (?:repaired|fixed|resolved))\b`, 5, 'resolved'),
    T('RESOLVED', 'b', String.raw`\b(?:(?:was|were|has been|have been|is|are) )?(?:resolved|no longer (?:leaking|present|an issue))\b|\brepairs? (?:was |were )?verified\b`, 6, 'resolved'),
];

interface Trig { def: TriggerDef; start: number; end: number; text: string }

const findTriggers = (n: string): Trig[] => {
    const out: Trig[] = [];
    for (const def of TRIGGERS) {
        def.re.lastIndex = 0;
        for (const m of n.matchAll(def.re)) out.push({ def, start: m.index!, end: m.index! + m[0].length, text: m[0] });
    }
    return out;
};

const wordsBetween = (n: string, a: number, b: number) => (a >= b ? 0 : n.slice(a, b).trim().split(/\s+/).filter(Boolean).length);

/** Which triggers govern the mention [ms, me) inside clause c. */
const modifiersFor = (n: string, c: Span, ms: number, me: number, trigs: Trig[]): Trig[] => {
    const hits: Trig[] = [];
    for (const t of trigs) {
        if (t.start < c.start || t.end > c.end) continue;
        if (t.start < me && t.end > ms) continue;                        // the trigger is part of the term itself ("did not proceed")
        if (t.def.dir === 'f') {
            if (t.end > ms) continue;
            const between = n.slice(t.end, ms);
            if (wordsBetween(n, t.end, ms) > t.def.window) continue;
            if (NEW_CLAUSE.test(between)) continue;                               // "…did not attend and the excavator hose blew"
            if (t.def.type === 'NEG' && OBS_VERBS.test(between)) continue;        // "No X observed — Y" : scope ended at "observed"
            if (t.def.type === 'OBJECTIVE' && DISCOVERY.test(between)) continue;  // "inspected for X and found Y"
            if (t.def.type !== 'NEG' && t.def.type !== 'OBJECTIVE' && /,/.test(between) && t.def.window <= 5) continue;
            hits.push(t);
        } else {
            if (t.start < me) continue;
            if (wordsBetween(n, me, t.start) > t.def.window) continue;
            hits.push(t);
        }
    }
    return hits;
};

// "Deficiencies: None", "Any incidents or near misses? No", "Spills reported - 0"
const EMPTY_ANSWER = /^[^.;!?:]{0,40}?(?:(?::|\?)\s*(?:none|n\/?a|nil|no|0|not applicable|nothing|nope)\b|\s[-–]\s*(?:none|n\/?a|nil|0)\b)/;
const YES_ANSWER = /^[^.;!?:]{0,40}?(?::|\?)\s*(?:yes|y)\b/;

// ─── Lexicon compilation ─────────────────────────────────────────────────────

const wholeWord = (src: string) => new RegExp(String.raw`(?<![\w-])(?:${src})(?![\w])`, 'g');

const headRe = (src: string) => new RegExp(String.raw`^\s*(?:\/\s*[\w-]+\s*)?-?(?:${src})\b`);
const compiledFindings = FINDINGS.map(f => ({ entry: f, re: wholeWord(f.pattern), heads: f.modifierHeads ? headRe(f.modifierHeads) : null }));
const compiledSubjects = SUBJECTS.map(s => ({ entry: s, re: wholeWord(s.pattern), heads: s.modifierHeads ? headRe(s.modifierHeads) : null }));
const compiledActivities = ACTIVITIES.map(a => ({ entry: a, re: wholeWord(a.pattern) }));

// ─── Subject relations ───────────────────────────────────────────────────────

const REL_PREPS: [Relation, RegExp][] = [
    // Field review: "silt fence along wetland 1" is wetland work; "nest next to the wetland" is not.
    ['edge', /\b(?:along(?:side)?|bordering|border(?:s)? of|edges? of|around|perimeter of|portion of|side of|(?:north|south|east|west|northeast|northwest|southeast|southwest|ne|nw|se|sw)(?:ern)? (?:side|edge|portion|end|corner) of)$/],
    ['adjacent', /\b(?:adjacent(?: to)?|near(?:by)?|next to|beside|close to|(?:up|down)(?:slope|stream|hill)(?: of| from)?|(?:north|south|east|west|northeast|northwest|southeast|southwest|ne|nw|se|sw)(?:ern)? of)$/],
    ['outside', /\b(?:outside(?: of)?|beyond|away from|clear of|setback (?:from|of)|offset from|\d+\s?m(?:etres?|eters?)?(?: away)? from|well away from)$/],
    ['crossing', /\b(?:cross(?:ing|ed|es)?|across|over)$/],
    ['in', /\b(?:in|within|inside|into|onto|through|throughout|entering|entry into|in the middle of|on)$/],
];

const relationFor = (n: string, c: Span, ms: number, me: number, mods: Trig[]): { relation: Relation; reason: string } => {
    // Negation directly on the subject ("No wetlands identified"), not on something about it ("No impacts to wetland")
    for (const t of mods) {
        if (t.def.type !== 'NEG') continue;
        const between = t.def.dir === 'f' ? n.slice(t.end, ms) : n.slice(me, t.start);
        if (!/\b(?:to|in|on|at|of|near|from|within|into|for|by|with|along|outside|adjacent)\b/.test(between)) {
            return { relation: 'absent', reason: `the ${t.def.label} "${t.text.trim()}" applies to it` };
        }
        // "No impacts to wetland": the wetland is only named as something that was not affected
        if (t.def.dir === 'f' && /\b(?:impacts?|disturbance|damage|effects?|concerns?|issues?|sediment|erosion|rutting|spills?|leaks?)\b/.test(between)) {
            return { relation: 'indirect', reason: `only named as not affected ("${t.text.trim()}${between}")` };
        }
    }
    const has = (type: ModType) => mods.find(t => t.def.type === type);
    const planned = has('PLANNED') ?? has('HYPO');
    if (planned) return { relation: 'planned', reason: `${planned.def.label} wording "${planned.text.trim()}"` };
    const disc = has('DISCUSSED');
    if (disc) return { relation: 'discussed', reason: `discussion wording "${disc.text.trim()}"` };
    const hist = has('HISTORICAL');
    if (hist) return { relation: 'historical', reason: `historical wording "${hist.text.trim()}"` };

    const after = n.slice(me, Math.min(c.end, me + 30));
    if (/^\s*(?:[\w#-]+\s+)?crossings?\b/.test(after)) return { relation: 'crossing', reason: 'described as a crossing' };

    // nearest relational preposition within the 6 words before the mention
    const before = n.slice(c.start, ms).replace(/\s+/g, ' ').trimEnd();
    const words = before.split(' ');
    for (let k = words.length; k >= Math.max(0, words.length - 6); k--) {
        const tail = words.slice(0, k).join(' ');
        const skipped = words.slice(k);
        // allow determiners / adjectives / IDs between the preposition and the subject
        if (skipped.some(w => /^(?:and|or|but|with|for|from|at|by|of|to)$/.test(w))) break;
        for (const [rel, re] of REL_PREPS) {
            if (re.test(tail)) return { relation: rel, reason: `"${tail.split(' ').slice(-3).join(' ')} … ${n.slice(ms, me)}"` };
        }
    }
    return { relation: 'documented', reason: 'named as what the photo / text shows' };
};

const nestStatusFor = (n: string, ms: number, me: number): 'active' | 'inactive' | 'unknown' => {
    const ctx = n.slice(Math.max(0, ms - 40), Math.min(n.length, me + 70));
    if (/\b(?:inactive|unoccupied|old|abandoned|empty|vacant|remnant|no longer (?:active|in use|occupied)|not (?:active|occupied|in use)|no signs? of (?:use|activity|nesting))\b/.test(ctx)) return 'inactive';
    if (/\b(?:active|occupied|in use|with (?:eggs|young|chicks|nestlings)|incubating|eggs|young|chicks|nestlings|fledglings)\b/.test(ctx)) return 'active';
    return 'unknown';
};

// ─── Main entry ──────────────────────────────────────────────────────────────

const STATUS_BY_MOD: Record<ModType, FindingStatus> = {
    NEG: 'absent', OBJECTIVE: 'objective', DISCUSSED: 'discussed', PLANNED: 'planned', HYPO: 'planned',
    HISTORICAL: 'historical', RESOLVED: 'resolved', CORRECTIVE: 'corrective', POSSIBLE: 'suspected',
};
// Strongest first: an absent/objective/planned mention is never an alert.
const MOD_PRECEDENCE: ModType[] = ['NEG', 'OBJECTIVE', 'DISCUSSED', 'PLANNED', 'HYPO', 'HISTORICAL', 'RESOLVED', 'CORRECTIVE', 'POSSIBLE'];

const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;

/** A short label before a colon at the start of a sentence ("Nest/Nesting Habitat:", "Spills:"). */
const isFieldLabel = (n: string, c: Span) => {
    if (c.start !== 0 || n[c.end] !== ':') return false;
    const label = n.slice(c.start, c.end).trim();
    // Only heading-like labels; "Spill: diesel under the pump" keeps its finding.
    return label.split(/\s+/).length <= 5 &&
        (/\//.test(label) || /\b(?:habitat|observations?|requirements?|measures|conditions|activities|onsite|notes|comments|details|summary|information|status|type|location)\b/.test(label));
};

export const classifyText = (text: string, field = 'description'): Classification => {
    const out: Classification = { findings: [], subjects: [], activities: [] };
    if (!text || !text.trim()) return out;

    for (const sent of splitSentences(text)) {
        const original = text.slice(sent.start, sent.end);
        if (/\byes\s+no\s+n\/?a\b/i.test(original)) continue;            // checklist rows carry no answer in text
        const { text: n, map } = normalise(original);
        const clauses = clausesOf(n);
        const trigs = findTriggers(n);
        const clauseOf = (i: number) => clauses.find(c => i >= c.start && i < c.end) ?? clauses[clauses.length - 1];
        const ev = (s: number, e: number): Evidence => ({
            field, sentence: original.trim(),
            matched: original.slice(map[s], map[e - 1] + 1),
            start: sent.start + map[s], end: sent.start + map[e - 1] + 1,
        });

        // ── subjects (needed first: findings link to them)
        const subjectSpans: { subject: Subject; span: Span; relation: Relation }[] = [];
        const takenSubject: Span[] = [];
        for (const { entry, re, heads } of compiledSubjects) {
            re.lastIndex = 0;
            for (const m of n.matchAll(re)) {
                const span = { start: m.index!, end: m.index! + m[0].length };
                if (takenSubject.some(t => overlaps(t, span) && entry.subject !== 'wildlife')) continue;
                if (heads && heads.test(n.slice(span.end))) continue;     // "nest sweep", "fish habitat"
                const c = clauseOf(span.start);
                const mods = modifiersFor(n, c, span.start, span.end, trigs);
                const { relation, reason } = relationFor(n, c, span.start, span.end, mods);
                const res: SubjectResult = { kind: 'subject', subject: entry.subject, relation, rule: entry.id, reason, ...ev(span.start, span.end) };
                if (entry.subject === 'nest') res.nestStatus = nestStatusFor(n, span.start, span.end);
                out.subjects.push(res);
                subjectSpans.push({ subject: entry.subject, span, relation });
                if (entry.subject !== 'wildlife') takenSubject.push(span);
            }
        }

        // ── findings
        const takenFinding: { span: Span; category: AlertCategory }[] = [];
        for (const { entry, re, heads } of compiledFindings) {
            re.lastIndex = 0;
            for (const m of n.matchAll(re)) {
                const span = { start: m.index!, end: m.index! + m[0].length };
                // one finding per category per span; different categories may share words ("hydraulic leak")
                if (takenFinding.some(t => t.category === entry.category && overlaps(t.span, span))) continue;
                const c = clauseOf(span.start);
                const clauseText = n.slice(c.start, c.end);
                if (entry.requires && !entry.requires.test(clauseText)) continue;
                if (isFieldLabel(n, c)) continue;
                const result = decideFinding(entry, n, c, span, trigs, heads, subjectSpans, sent, ev);
                if (!result) continue;
                out.findings.push(result);
                takenFinding.push({ span, category: entry.category });
            }
        }

        // ── activities
        for (const { entry, re } of compiledActivities) {
            re.lastIndex = 0;
            for (const m of n.matchAll(re)) {
                const span = { start: m.index!, end: m.index! + m[0].length };
                const c = clauseOf(span.start);
                const mods = modifiersFor(n, c, span.start, span.end, trigs);
                const top = MOD_PRECEDENCE.find(t => mods.some(x => x.def.type === t));
                const status: ActivityResult['status'] =
                    top === 'NEG' ? 'absent' : top === 'PLANNED' || top === 'HYPO' ? 'planned' : top === 'DISCUSSED' ? 'discussed' : 'confirmed';
                out.activities.push({ kind: 'activity', activity: entry.activity, status, rule: entry.id, ...ev(span.start, span.end) });
            }
        }
    }
    return out;
};

const decideFinding = (
    entry: FindingEntry, n: string, c: Span, span: Span, trigs: Trig[], heads: RegExp | null,
    subjects: { subject: Subject; span: Span; relation: Relation }[], sent: Span,
    ev: (s: number, e: number) => Evidence,
): FindingResult | null => {
    const term = n.slice(span.start, span.end);
    const after = n.slice(span.end);
    const base = { kind: 'finding' as const, category: entry.category, rule: entry.id, ...ev(span.start, span.end) };

    // Compound modifiers: "spill kit", "erosion control", "leak test", "nest sweep", "incident-free"
    if (heads && heads.test(after)) {
        if (/^\s*-?tests?|^\s*-?testing/.test(after)) {
            const failed = /\bfail(?:ed|ure|s)?\b/.test(n.slice(c.start, c.end));
            return { ...base, status: failed ? 'confirmed' : 'tested', reason: failed ? `"${term} test" failed` : `"${term}" describes a test, not a finding` };
        }
        return null;
    }

    // Form answers: "Deficiencies: None", "Any spills? No" / "…? Yes"
    if (EMPTY_ANSWER.test(after)) return { ...base, status: 'absent', reason: 'form answer says none' };
    const yes = YES_ANSWER.test(after) || /\?\s*yes\b/.test(n.slice(span.end, c.end));

    const mods = yes ? [] : modifiersFor(n, c, span.start, span.end, trigs);

    // Generic impact words only count when tied to a wetland / watercourse in the same clause
    let affects: Subject[] | undefined;
    const linked = subjects.filter(s =>
        (s.subject === 'wetland' || s.subject === 'watercourse') &&
        s.span.start >= span.end && s.span.start <= c.end &&
        (s.relation === 'in' || s.relation === 'crossing' || /\b(?:to|of|on|in|into|within|entering)\s+(?:the\s+|a\s+)?(?:[\w#-]+\s+){0,2}$/.test(n.slice(span.end, s.span.start))) &&
        s.relation !== 'outside' && s.relation !== 'adjacent');
    if (linked.length) affects = [...new Set(linked.map(s => s.subject))];
    if (entry.needsAffected && !affects) return null;

    // Nests: inactive nests are documented, not alerts
    if (entry.id === 'wildlife.nest' && /nest/.test(term)) {
        const ns = nestStatusFor(n, span.start, span.end);
        if (ns === 'inactive') return { ...base, status: 'inactive', reason: 'described as inactive', affects };
    }

    // Context, strongest first
    const activeNest = entry.id === 'wildlife.nest' && nestStatusFor(n, span.start, span.end) === 'active';
    for (const type of MOD_PRECEDENCE) {
        const t = mods.find(x => x.def.type === type);
        if (!t) continue;
        // "previously identified nests … confirmed to still be active": found earlier, but active now
        if (type === 'HISTORICAL' && activeNest) continue;
        const status = STATUS_BY_MOD[type];
        return { ...base, status, reason: `${t.def.label} wording "${t.text.trim()}"`, affects };
    }

    // "Inspected for leaks and found one at the fitting" — promote handled by OBJECTIVE scope stopping at the
    // discovery verb; a pronoun after it ("found one") confirms the objective term:
    if (entry.corrective) return { ...base, status: 'corrective', reason: `"${term}" describes a repair`, affects };
    if (entry.suspectedOnly) return { ...base, status: 'suspected', reason: `"${term}" suggests a problem but the cause isn't stated`, affects };
    const plain = activeNest ? 'described as an active nest'
        : 'stated as observed — no negation, inspection, plan or uncertainty wording around it';
    return { ...base, status: 'confirmed', reason: yes ? 'form answer says yes' : plain, affects };
};

// ─── Helpers for callers ─────────────────────────────────────────────────────

/** "Inspected for leaks and found one": promote objective findings when the same clause reports finding one. */
export const promoteFoundObjectives = (text: string, c: Classification): Classification => {
    const FOUND_ONE = /\b(?:found|noted|observed|identified|detected|discovered)\s+(?:one|some|a few|several|it|them|two|three|\d+|a (?:small|minor|slow|large|major|significant)? ?(?:one|leak|drip|spill|issue|problem))\b/i;
    for (const f of c.findings) {
        if (f.status !== 'objective') continue;
        const tail = f.sentence.slice(f.sentence.toLowerCase().indexOf(f.matched.toLowerCase()) + f.matched.length);
        if (FOUND_ONE.test(tail)) { f.status = 'confirmed'; f.reason = `the inspection found one ("${tail.match(FOUND_ONE)![0]}")`; }
    }
    return c;
};

export const classify = (text: string, field = 'description'): Classification => promoteFoundObjectives(text, classifyText(text, field));

export const labelOf = {
    alert: (c: AlertCategory) => ALERT_LABELS[c],
    subject: (s: Subject) => SUBJECT_LABELS[s],
    activity: (a: Activity) => ACTIVITY_LABELS[a],
};
