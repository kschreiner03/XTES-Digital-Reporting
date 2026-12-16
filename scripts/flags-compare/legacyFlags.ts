// FROZEN COPY of the keyword-based flagging used before the contextual engine (components/flagging).
// Used only by scripts/flags-compare to show old vs new results. Do not import from the app.

export interface FlagCategory {
    id: string;
    label: string;
    pattern: RegExp;
    /** If set, the sentence must also match this (e.g. name a piece of equipment). */
    requires?: RegExp;
}

export const FLAG_CATEGORIES: FlagCategory[] = [
    // Not plain species names: almost every DFR lists birds/mammals seen ("Red-tailed Hawk",
    // "Mule Deer"). Flag what needs action: nests/dens/burrows, mortalities, strikes, and bears.
    { id: 'wildlife', label: 'Wildlife / Nests',
      pattern: /\b(stick nests?|nests?|nesting|dens?|denning|burrows?|eggs?|hibernacul\w*|carcass(es)?|mortalit(y|ies)|dead (bird|animal|deer|moose|hawk|owl|raptor)s?|injured (bird|animal|deer|hawk|owl|raptor)s?|roadkill|(wildlife|bird|vehicle) (strike|collision|encounter|conflict)s?|bears?|cougars?|wolf|wolves|rattlesnakes?)\b/i },
    // Federally / provincially listed species monitors watch for on Prairie projects.
    { id: 'sar', label: 'Species at Risk',
      pattern: /\b(species at risk|SAR species|listed species|COSEWIC|SARA[- ]listed|burrowing owls?|ferruginous hawks?|piping plovers?|sprague'?s pipits?|loggerhead shrikes?|chestnut-collared longspurs?|thick-billed longspurs?|mccown'?s longspurs?|bobolinks?|barn swallows?|bank swallows?|common nighthawks?|short-eared owls?|horned grebes?|yellow rails?|whooping cranes?|greater sage-grouse|lark buntings?|baird'?s sparrows?|olive-sided flycatchers?|canada warblers?|rusty blackbirds?|red-headed woodpeckers?|northern leopard frogs?|great plains toads?|western tiger salamanders?|swift fox(es)?|monarch butterfl(y|ies)|little brown (bat|myotis)|northern myotis|woodland caribou|wood bison)\b/i },
    { id: 'spill', label: 'Spill / Leak',
      pattern: /\b(spill(s|ed)?(?! (kit|response|tray|pad|prevention))|leak(s|ed|ing|age)?|sheen|fluid loss|contaminat\w*)\b/i },
    // "damage"/"repair" alone is usually about fences, roads, topsoil or crops — only
    // count it when the sentence is about a machine.
    { id: 'equipment', label: 'Equipment Issue',
      pattern: /\b(broke(n)?|break ?down|broke down|malfunction\w*|damaged?|fail(ed|ure)|repair(s|ed)?|hydraulic (hose|line|leak)s?|blown hose|blew|stuck|tipped|rolled over|out of service|down for repairs?)\b/i,
      requires: /\b(equipment|machine(ry|s)?|excavators?|(track|back|trac)[- ]?hoes?|hoes?|dozers?|bulldozers?|loaders?|skid[- ]?steers?|graders?|side[- ]?booms?|cranes?|trucks?|vehicles?|units?|pumps?|generators?|compressors?|hoses?|hydraulic\w*|tracks?|tires?|tyres?|engines?|welders?|trailers?|semis?|picker|boom|bucket)\b/i },
    { id: 'safety', label: 'Safety / Incident',
      pattern: /\b(incident|injur(y|ies|ed)|near[- ]miss|stop[- ]work|first aid treatment|unsafe)\b/i },
    // Installed controls ("silt fence installed", "erosion control blankets") are mitigation, not problems.
    { id: 'erosion', label: 'Erosion / Sediment',
      pattern: /\b(erosion|eroded|eroding|wash ?outs?|washed out|rutting|ruts|slump\w*|slough\w*|sediment(?:-laden)? (release|entering|into|deposit\w*|plume|laden|runoff)|silt fence (was |were )?(damaged|down|failed|breached|overtopped|blown out|knocked down|repaired))\b/i },
    // Wetlands/creeks being nearby is site description; flag water actually being a problem.
    { id: 'water', label: 'Water Issue',
      pattern: /\b(dewater\w*|flood(ed|ing)?|water (in|into|entering|filling|filled|pooling in) (the )?(trench|excavation|ditch|pit|bell ?hole|bore ?pit)|pump(ed|ing)? (out )?(water|the trench|the excavation)|sediment[- ]laden water|turbid water|water (was )?(discharged|released)|ponding on (the )?(ROW|right[- ]of[- ]way|lease|road))\b/i },
    { id: 'heritage', label: 'Heritage / Cultural',
      pattern: /\b(artifacts?|artefacts?|archaeological (site|find|material|feature)s?|heritage (site|find|resource|feature)s? (found|discovered|identified|encountered)|historic resources? (found|discovered|identified|encountered)|human remains|bone fragments?)\b/i },
    // A regulator or inspector simply being on site is not an issue; them issuing or
    // finding something is. Landowner/stakeholder complaints are tracked here too.
    { id: 'compliance', label: 'Compliance Issue',
      pattern: /\b(non[- ]?complian\w*|out of compliance|deficienc\w*|corrective action|violation|infraction|stop[- ]work order|warning letter|enforcement|(inspector|regulator|CER|AER|BCER|ministry|WSA|landowner)\s+(issued|identified|noted|found|raised|cited|directed|ordered|complained)|complaints?)\b/i },
];

// A match in a sentence like "No spills or leaks were observed" is not an event.
// The negation must sit in the same clause, a few words before the keyword, so
// "No wildlife observed; hydraulic leak at pump" still flags the leak.
const NEGATION = /\b(no|not|none|nil|nothing|never|neither|nor|without|zero|n\/a|absence of|free of)\b/i;
const CLAUSE_BREAK = /[;:,()]|\b(but|however|although|though|except|while|whereas)\b/gi;
const NEGATION_WINDOW_WORDS = 5;

export const isNegated = (sentence: string, matchIndex: number): boolean => {
    const before = sentence.slice(0, matchIndex);
    let clauseStart = 0;
    for (const m of before.matchAll(CLAUSE_BREAK)) clauseStart = (m.index ?? 0) + m[0].length;
    const words = before.slice(clauseStart).trim().split(/\s+/).filter(Boolean);
    return NEGATION.test(words.slice(-NEGATION_WINDOW_WORDS).join(' '));
};

// Routine checks and prevention wording describe what was looked for, not what happened:
// "Equipment was inspected for leaks", "checked for any nests", "spill prevention",
// "leak checks completed", "nest sweep conducted". "Inspected the leak" still flags.
// "for" may introduce a list: "inspected for cleanliness and leaks", "checked for damage, wear and leaks".
const ROUTINE_BEFORE = /\b(inspect|check|monitor|look|watch|survey|scan|examin|sweep|swept|search|assess)\w*\s+([\w/-]+\s+){0,3}?for\s+(?:[\w'-]+(?:\s+[\w'-]+){0,3}(?:,\s*|\s+(?:and|or)\s+))*(any\s+|all\s+|potential\s+|possible\s+|signs?\s+of\s+|evidence\s+of\s+)?$|\b(prevent\w*|avoid\w*|minimi[sz]\w*|in case of|in the event of|risk of|potential for|to reduce)\s+(any\s+|potential\s+|possible\s+)?$/i;
const ROUTINE_AFTER = /^\s*(check|checks|inspection|inspections|detection|prevention|kits?|plans?|response|trays?|pads?|containment|procedures?|sweeps?|surveys?|search(es)?|protocols?|training|reporting|management|forms?|log|register|spray|bangers|awareness|safety|controls?|blankets?|matting|measures?|monitor(s|ing)?)\b|^\s*-?\s*free\b/i;

// Form-style answers say nothing happened: "Deficiencies: None", "Corrective Action: N/A",
// "Any incidents or near misses? No", "Spills reported - 0".
const EMPTY_ANSWER_AFTER = /^[^.;!?:]{0,40}?((:|\?)\s*(none|n\/?a|nil|no|0|not applicable|nothing)|\s(-|–)\s*(none|n\/?a|nil|0))\b/i;
// Checklist rows printed with their options ("…Tailgate: Yes No NA") carry no answer in the text.
const CHECKLIST_ROW = /\bYes\s+No\s+N\/?A\b/i;

export const isRoutineMention = (sentence: string, matchIndex: number, matchLength: number): boolean => {
    const before = sentence.slice(0, matchIndex);
    // Commas here usually separate list items ("for damage, wear and leaks"), so only stronger breaks end the clause.
    let clauseStart = 0;
    for (const m of before.matchAll(/[;:()]|\b(but|however|although|though|except|while|whereas)\b/gi)) clauseStart = (m.index ?? 0) + m[0].length;
    const after = sentence.slice(matchIndex + matchLength);
    return ROUTINE_BEFORE.test(before.slice(clauseStart)) || ROUTINE_AFTER.test(after) || EMPTY_ANSWER_AFTER.test(after);
};

const splitSentences = (text: string): string[] =>
    text
        // Keep a short form answer with its question: "Any incidents? No" is one sentence.
        .split(/\r?\n|(?<=[.!])\s+|(?<=\?)\s+(?!(?:yes|no|n\/?a|none|nil)\b)/i)
        .map(s => s.replace(/^[\s•\-*]+/, '').trim())
        .filter(Boolean);

export interface FlagHit {
    category: string;
    sentence: string;
    source: string; // e.g. "Wildlife Observations" or "Photo 4"
}

export const findFlags = (text: string, source: string): FlagHit[] => {
    if (!text) return [];
    const hits: FlagHit[] = [];
    for (const sentence of splitSentences(text)) {
        if (CHECKLIST_ROW.test(sentence)) continue;
        for (const cat of FLAG_CATEGORIES) {
            // Check every mention: "Inspected for leaks; found a leak at the valve" must still flag.
            const all = new RegExp(cat.pattern.source, 'gi');
            if (cat.requires && !cat.requires.test(sentence)) continue;
            for (const m of sentence.matchAll(all)) {
                const i = m.index ?? 0;
                if (isNegated(sentence, i) || isRoutineMention(sentence, i, m[0].length)) continue;
                hits.push({ category: cat.id, sentence, source });
                break;
            }
        }
    }
    return hits;
};

