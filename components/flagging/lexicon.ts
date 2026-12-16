// Vocabulary for the DFR classification engine (see engine.ts).
//
// Built from the wording inspectors actually use in DFR photo descriptions and
// report sections (pad builds, nest sweeps, vegetation management, culvert work,
// SaskPower line monitoring). Everything here is data: patterns are matched as
// whole words/phrases on normalised lower-case text, and context (negation,
// inspection purpose, plans, corrective action…) is resolved by the engine, not
// by exclusions here.

// ─── Alert (issue/event) categories ──────────────────────────────────────────

export type AlertCategory =
    | 'wildlife' | 'sar' | 'spill' | 'equipment' | 'safety' | 'erosion'
    | 'water' | 'heritage' | 'compliance' | 'stoppage';

export const ALERT_LABELS: Record<AlertCategory, string> = {
    wildlife: 'Wildlife / Nests',
    sar: 'Species at Risk',
    spill: 'Spill / Leak',
    equipment: 'Equipment Issue',
    safety: 'Safety / Incident',
    erosion: 'Erosion / Sediment',
    water: 'Water / Wetland Issue',
    heritage: 'Heritage / Cultural',
    compliance: 'Compliance Issue',
    stoppage: 'Work Stoppage / Delay',
};

// ─── Subjects (what a photo/text documents) ──────────────────────────────────

export type Subject = 'wetland' | 'watercourse' | 'nest' | 'wildlife' | 'fish' | 'equipment' | 'controls';

export const SUBJECT_LABELS: Record<Subject, string> = {
    wetland: 'Wetland',
    watercourse: 'Watercourse / Waterbody',
    nest: 'Nest',
    wildlife: 'Wildlife Sighting',
    fish: 'Fish / Fish Salvage',
    equipment: 'Equipment',
    controls: 'Erosion & Sediment Controls',
};

// ─── Activities ──────────────────────────────────────────────────────────────

export type Activity =
    | 'inspection' | 'testing' | 'installation' | 'maintenance' | 'cleaning'
    | 'dewatering' | 'crossing' | 'completion' | 'discussion' | 'salvage' | 'blasting' | 'slashing';

export const ACTIVITY_LABELS: Record<Activity, string> = {
    inspection: 'Inspection', testing: 'Testing', installation: 'Installation',
    maintenance: 'Repair / Maintenance', cleaning: 'Cleaning', dewatering: 'Dewatering / Pumping',
    crossing: 'Crossing', completion: 'Work Completed', discussion: 'Discussion', salvage: 'Fish Salvage',
    blasting: 'Blasting', slashing: 'Slashing / Hand Clearing',
};

// ─── Topics: what a photo is ABOUT (shown as tags, separate from issue alerts) ─
// Chosen from field review: for as-builts, photos of wetland work, dewatering,
// fish salvage, ESC controls, blasting and slashing should be easy to find even
// when nothing went wrong.

export type Topic = 'wetland' | 'watercourse' | 'fish' | 'controls' | 'dewatering' | 'blasting' | 'slashing' | 'nest' | 'wildlife' | 'equipment';

export const TOPIC_LABELS: Record<Topic, string> = {
    wetland: 'Wetland',
    watercourse: 'Watercourse / Waterbody',
    fish: 'Fish / Fish Salvage',
    controls: 'Erosion & Sediment Controls',
    dewatering: 'Dewatering / Pumping',
    blasting: 'Blasting',
    slashing: 'Slashing / Hand Clearing',
    nest: 'Nest',
    wildlife: 'Wildlife Sighting',
    equipment: 'Equipment',
};

/** Topics shown as tags on photos (the rest are filter-only, to avoid tagging nearly every photo). */
export const TAG_TOPICS: Topic[] = ['wetland', 'watercourse', 'fish', 'controls', 'dewatering', 'blasting', 'slashing'];

// ─── Shared word lists ───────────────────────────────────────────────────────

/** Machines and their parts. An equipment problem needs one of these in the clause. */
export const EQUIPMENT_NOUNS = String.raw`equipment|machine(?:ry|s)?|excavators?|(?:track|back|trac)[- ]?hoes?|hoes?|dozers?|bulldozers?|loaders?|skid[- ]?steers?|graders?|side[- ]?booms?|cranes?|pickups?|trucks?|vehicles?|units?|pumps?|generators?|compressors?|hoses?|hydraulics?|tires?|tyres?|engines?|welders?|trailers?|semis?|scrapers?|mulchers?|slashers?|feller[- ]?bunchers?|side[- ]?dumps?|rock trucks?|hydro-?vacs?|augers?|drills?|rigs?|snowmobiles?|atvs?|utvs?|buckets?|blades?|attachments?|rock hammers?|packers?|compactors?|graders?|telehandlers?|forklifts?|picker trucks?|boom trucks?`;

const EQ = new RegExp(String.raw`\b(?:${EQUIPMENT_NOUNS})\b`, 'i');
export const mentionsEquipment = (s: string) => EQ.test(s);

/** Species listed under SARA / provincial lists that monitors watch for on Prairie projects. */
const SAR_SPECIES = String.raw`burrowing owls?|ferruginous hawks?|piping plovers?|sprague'?s pipits?|loggerhead shrikes?|chestnut-collared longspurs?|thick-billed longspurs?|mccown'?s longspurs?|bobolinks?|barn swallows?|bank swallows?|common nighthawks?|short-eared owls?|horned grebes?|yellow rails?|whooping cranes?|greater sage-grouse|lark buntings?|baird'?s sparrows?|olive-sided flycatchers?|canada warblers?|rusty blackbirds?|red-headed woodpeckers?|northern leopard frogs?|great plains toads?|western tiger salamanders?|swift fox(?:es)?|monarch butterfl(?:y|ies)|monarchs|little brown (?:bat|myotis)|northern myotis|woodland caribou|wood bison|prairie rattlesnakes?|eastern yellow-bellied racers?`;

/** Commonly observed species (documentation, not alerts). */
const COMMON_WILDLIFE = String.raw`wildlife|red fox|fox(?:es)?|coyotes?|deer|mule deer|white-tailed deer|moose|elk|pronghorn|antelope|rabbits?|hares?|jackrabbits?|gophers?|ground squirrels?|squirrels?|beavers?|beaver dams?|beaver lodges?|muskrats?|porcupines?|skunks?|raccoons?|badgers?|weasels?|mink|otters?|lynx|bobcats?|geese|goose|canada geese|ducks?|mallards?|shovelers?|grebes?|herons?|cranes?|gulls?|pelicans?|cormorants?|hawks?|red-tailed hawks?|eagles?|bald eagles?|golden eagles?|owls?|great horned owls?|falcons?|kestrels?|harriers?|vultures?|turkey vultures?|ravens?|crows?|magpies?|jays?|blackbirds?|meadowlarks?|robins?|sparrows?|grouse|pheasants?|partridges?|woodpeckers?|pileated woodpeckers?|songbirds?|birds?|frogs?|toads?|salamanders?|garter snakes?|snakes?|turtles?|butterfl(?:y|ies)|(?:animal|wildlife|deer|moose|elk|wolf|bear|coyote|fox|cougar) (?:tracks|scat|sign)`;

export const FISH = String.raw`fish|pike|northern pike|perch|walleye|minnows?|crawfish|crayfish|trout|suckers?|sticklebacks?|burbot|goldeye|carp|fish salvage|fish rescue|electro-?fish(?:er|ing|ed)?|fyke nets?|minnow traps?`;

// ─── Lexicon entries ─────────────────────────────────────────────────────────

export interface FindingEntry {
    id: string;                 // rule id, shown in "Why flagged?"
    category: AlertCategory;
    pattern: string;            // regex source, whole-word matched
    /** Clause must also contain this (e.g. a machine for equipment problems). */
    requires?: RegExp;
    /** Words that, right after the term, make it a modifier ("spill KIT", "erosion CONTROL"). */
    modifierHeads?: string;
    /** The term itself already describes a repair (e.g. "fixing the excavator"). */
    corrective?: boolean;
    /** The term only suggests a problem (e.g. "fluid under excavator"). */
    suspectedOnly?: boolean;
    /** Generic impact words: only an issue when linked to a wetland/watercourse in the clause. */
    needsAffected?: boolean;
    description: string;        // what the rule looks for, for explanations
}

const CONTROL_HEADS = String.raw`habitat|cover|season|period|status|re-?checks?|rechecks?|kits?|controls?|tests?|testing|plans?|response|prevention|curtains?|fenc(?:e|es|ing)|sweeps?|surveys?|checks?|inspections?|procedures?|training|measures?|barriers?|matting|mats|blankets?|monitoring|management|logs?|forms?|drills?|trays?|pans?|pads?|containment|reporting|awareness|spray|bangers|safety|protection|detection|booms?|socks?|wattles?|bags?|zones?|buffers?|setbacks?|timing|windows?|surveys?`;

export const FINDINGS: FindingEntry[] = [
    // Wildlife / nests (sightings of common species are subjects, not alerts)
    { id: 'wildlife.nest', category: 'wildlife', pattern: String.raw`(?:stick |raptor |eagle |hawk |owl |heron |goose |canada goose |duck |ground |cavity |bird |robin )?nests?|eggs?|nestlings?|fledglings?|young birds?|brood(?:ing)?|birds? nesting|actively nesting`, modifierHeads: CONTROL_HEADS, description: 'a nest, eggs or young' },
    { id: 'wildlife.cavity', category: 'wildlife', pattern: String.raw`(?:pileated )?woodpecker (?:nest(?:ing)? )?cavit(?:y|ies)|nest(?:ing)? cavit(?:y|ies)`, description: 'a woodpecker / nest cavity (protected year-round)' },
    { id: 'wildlife.den', category: 'wildlife', pattern: String.raw`dens?|denning|occupied burrows?|active burrows?|burrows?|hibernacul(?:um|a)`, modifierHeads: CONTROL_HEADS, description: 'a den, burrow or hibernaculum' },
    { id: 'wildlife.mortality', category: 'wildlife', pattern: String.raw`carcass(?:es)?|mortalit(?:y|ies)|roadkill|dead (?:bird|animal|deer|moose|hawk|owl|raptor|fish|duck|goose|fox|coyote)s?|injured (?:bird|animal|deer|moose|hawk|owl|raptor|duck|goose)s?|(?:wildlife|bird|vehicle|animal) (?:strike|collision)s?|struck (?:a |an )?(?:deer|moose|bird|animal)`, description: 'a dead or injured animal, or a strike' },
    { id: 'wildlife.predator', category: 'wildlife', pattern: String.raw`(?:black |grizzly )?bears?|cougars?|wolf|wolves|wolf tracks|bear tracks|rattlesnakes?`, modifierHeads: CONTROL_HEADS, description: 'a bear, cougar, wolf or rattlesnake (crew safety)' },

    { id: 'sar.species', category: 'sar', pattern: String.raw`species at risk|sar species|listed species|cosewic|sara[- ]listed|${SAR_SPECIES}`, modifierHeads: CONTROL_HEADS, description: 'a listed species at risk' },

    // Spills / leaks
    { id: 'spill.spill', category: 'spill', pattern: String.raw`spill(?:s|ed|age)?|leak(?:s|ing|ed|age)?|sheen|(?:fuel|oil|hydraulic|hydrocarbon|diesel|coolant|antifreeze|glycol) (?:release|spill|leak|discharge)s?|release of (?:fuel|oil|fluid|hydrocarbons?|product|diesel)|hydrocarbon (?:stain(?:ing|ed)?|contamination|impacted soil)|(?:fuel|oil|diesel|hydraulic|hydrocarbon) stain(?:s|ing|ed)?|stained soil|contaminat(?:ed|ion)`, modifierHeads: CONTROL_HEADS, description: 'a spill, leak, sheen or release' },
    { id: 'spill.fluid', category: 'spill', pattern: String.raw`(?:fluid|oil|fuel|diesel|hydraulic fluid|coolant|drips?)(?= (?:under|beneath|below|on the ground|on ground|around|pooling|pooled|on the soil|on soil))|drips?|dripping`, suspectedOnly: true, modifierHeads: CONTROL_HEADS, description: 'fluid on the ground near equipment (cause not stated)' },

    // Equipment problems (only when the clause is about a machine)
    { id: 'equipment.problem', category: 'equipment', requires: EQ, pattern: String.raw`broke(?:n)?(?:[- ]down)?|break ?downs?|broke down|malfunction(?:s|ed|ing)?|fail(?:ed|ure|ures|ing)|damage(?:d)?|cracked|bent|flat tire|flat tyre|stuck|tipped(?: over)?|rolled(?: over)?|not operational|non-?operational|inoperable|out of service|down for repairs?|requir(?:es|ing|ed) (?:maintenance|repairs?|servicing)|needs? (?:maintenance|repairs?|servicing)|deemed unclean|unclean|not clean|dirty|debris (?:on|was noted on|noted on)|mud on|weeds? on|hydraulic (?:leaks?|leaking)|(?:hoses?|lines?|fittings?|seals?|cylinders?|tanks?|pumps?) (?:is |was |were |are )?(?:leak(?:ing|ed|s)?|weeping|seeping)|(?:hose|line) (?:blown|burst|ruptured)|blown (?:hose|line)|blew (?:a |the )?(?:hose|line)|hose blew|overheat(?:ed|ing)`, description: 'a broken, damaged, unclean or out-of-service machine' },
    { id: 'equipment.infrastructure', category: 'equipment', pattern: String.raw`(?:pipe|pipeline|pipes|cable|cables|culvert|culverts|utility|utilities|power ?line|gas line|water line|tile drain|riser|valve)s? (?:was |were |is |are |got |has been )?(?:damaged|struck|hit|broken|cracked|crushed|punctured|ruptured|severed)|(?:damaged|struck|hit|broke|cracked|crushed|punctured|ruptured|severed) (?:a |an |the )?(?:section of )?(?:pipe|pipeline|cable|culvert|utility|power ?line|gas line|water line|tile drain|riser|valve)s?`, description: 'damage to a pipe, cable, culvert or other infrastructure' },
    { id: 'equipment.repair', category: 'equipment', requires: EQ, corrective: true, pattern: String.raw`fix(?:ed|ing)|repair(?:ed|ing|s)?|replac(?:ed|ing)`, description: 'a machine being repaired' },

    // Safety
    { id: 'safety.incident', category: 'safety', pattern: String.raw`incidents?|injur(?:y|ies|ed)|near[- ]miss(?:es)?|first aid (?:treatment|administered|provided|required|given|case)|medical (?:aid|treatment|emergency)|unsafe (?:conditions?|acts?|behaviou?r)|(?:grass |brush |equipment |vehicle )?fires?`, modifierHeads: String.raw`${CONTROL_HEADS}|extinguishers?|bans?|hazards?|risk|watch|breaks?|guards?|suppression|season|permits?|pumps?|reports?|free|-free|investigation`, description: 'an incident, injury, near miss or fire' },

    // Erosion / sediment
    { id: 'erosion.erosion', category: 'erosion', pattern: String.raw`erosion|eroded|eroding|rut(?:s|ting|ted)?|slump(?:s|ing|ed)?|slough(?:ing|ed)|wash-?outs?|washed out|scour(?:ing|ed)?|gull(?:y|ies)|rills?|subsidence|sedimentation|sediment (?:release|entry|entering|into|deposit(?:ion|s)?|plume|transport|runoff|laden)|sediment-laden|turbid(?:ity)?(?: water| plume)?`, modifierHeads: CONTROL_HEADS, description: 'erosion, rutting, scour or sediment movement' },
    { id: 'erosion.control-failure', category: 'erosion', pattern: String.raw`(?:silt fenc(?:e|ing)|turbidity curtain|erosion control|sediment control|wattle|check dam|cofferdam)s? (?:was |were |is |are )?(?:damaged|down|failed|failing|breached|overtopped|undermined|blown out|knocked down|torn|ineffective|not functioning)|(?:damaged|failed|breached|torn|collapsed|undermined|overtopped) (?:silt fenc(?:e|ing)|turbidity curtain|erosion controls?|sediment controls?|wattles?|check dams?|cofferdams?)`, description: 'a damaged or failed erosion / sediment control' },

    { id: 'erosion.control-repair', category: 'erosion', corrective: true, pattern: String.raw`(?:silt fenc(?:e|ing)|turbidity curtain|erosion control|sediment control|wattle|check dam|cofferdam)s? (?:was |were |is |are |has been |have been )?(?:repaired|replaced|re-?installed|re-?set|fixed|re-?trenched)`, description: 'an erosion / sediment control being repaired' },

    // Water / wetland issues (wetland or creek nearby is a subject, not an issue)
    { id: 'water.trench', category: 'water', pattern: String.raw`flood(?:ed|ing)|overflow(?:ed|ing)?|water (?:in|into|entering|filling|filled|pooling in|pooled in) (?:the )?(?:trench|excavation|ditch line|pit|bell ?holes?|bore ?pits?)|uncontrolled (?:discharge|flow|release)|discharg(?:ed|ing) (?:in)?to (?:the )?(?:creek|wetland|watercourse|river|stream)`, description: 'flooding, water in an excavation, or an uncontrolled discharge' },
    { id: 'water.impact', category: 'water', needsAffected: true, pattern: String.raw`impacts?|impacted|disturbance|disturbed|damage(?:d)?|degradation`, description: 'an impact on a wetland or watercourse' },

    // Heritage
    { id: 'heritage.find', category: 'heritage', pattern: String.raw`artifacts?|artefacts?|archaeological (?:site|find|material|feature)s?|heritage (?:site|find|resource|feature)s? (?:found|discovered|identified|encountered)|historic resources? (?:found|discovered|identified|encountered)|human remains|bone fragments?`, description: 'an artifact or heritage find' },

    // Compliance
    { id: 'compliance.finding', category: 'compliance', pattern: String.raw`non-?complian(?:ce|t)|out of compliance|deficienc(?:y|ies)|corrective actions?|violations?|infractions?|stop[- ]work orders?|warning letters?|enforcement|(?:inspector|regulator|cer|aer|bcer|ministry|wsa|landowner)s? (?:issued|identified|noted|found|raised|cited|directed|ordered|complained)|complaints?`, modifierHeads: String.raw`procedures?|forms?|training|log|register|process`, description: 'a non-compliance, deficiency or complaint' },

    // Work stoppage / delay
    { id: 'stoppage.stop', category: 'stoppage', pattern: String.raw`(?:work|operations|activities|crews?) (?:was |were |is |are )?(?:suspended|stopped|halted|shut ?down|ceased|paused|postponed|cancell?ed|delayed)|(?:suspended|stopped|halted|shut ?down|postponed|cancell?ed) (?:work|operations|activities)|stop[- ]work|had (?:them|the crew|crews?) stop|stand-?by|standby|delays?|delayed|unable to (?:cross|access|proceed|work|continue|complete|reach|mobili[sz]e)|could not (?:cross|access|proceed|continue|reach)|did not (?:proceed|work)|weather (?:hold|delay|shutdown)`, modifierHeads: String.raw`plans?|procedures?`, description: 'work stopped, suspended, delayed or blocked' },
];

// ─── Subject entries ─────────────────────────────────────────────────────────

export interface SubjectEntry { id: string; subject: Subject; pattern: string; modifierHeads?: string }

export const SUBJECTS: SubjectEntry[] = [
    // "wetland" also matches "wetland W-03"; "wet ground" / "standing water" are NOT wetlands.
    { id: 'subject.wetland', subject: 'wetland', pattern: String.raw`wetlands?|fens?|bogs?|marsh(?:es)?|swamps?|sloughs?|muskeg|wet meadows?|beaver ponds?` },
    { id: 'subject.watercourse', subject: 'watercourse', pattern: String.raw`creeks?|streams?|rivers?|brooks?|tributar(?:y|ies)|watercourses?|water ?bod(?:y|ies)|lakes?|ponds?|reservoirs?|spillways?|dams?(?= (?:site|structure|spillway))` },
    { id: 'subject.nest', subject: 'nest', pattern: String.raw`(?:stick |raptor |eagle |hawk |owl |heron |goose |canada goose |duck |ground |bird )?nests?`, modifierHeads: CONTROL_HEADS },
    { id: 'subject.wildlife', subject: 'wildlife', pattern: COMMON_WILDLIFE, modifierHeads: String.raw`${CONTROL_HEADS}|habitat|observations?|sightings? log|crossings? signs?` },
    { id: 'subject.fish', subject: 'fish', pattern: FISH, modifierHeads: String.raw`habitat|bearing|passage|timing|windows?` },
    { id: 'subject.equipment', subject: 'equipment', pattern: EQUIPMENT_NOUNS, modifierHeads: String.raw`list|onsite list|inventory|sign-?in` },
    { id: 'subject.controls', subject: 'controls', pattern: String.raw`silt[- ]fenc(?:e|es|ing)|turbidity curtains?|rip-?rap|erosion control(?: blankets?| matting)?|sediment controls?|erosion and sediment controls?|esc measures?|access mats?|matting|rig mats?|straw wattles?|wattles?|check dams?|cofferdams?|sand ?bags?|silt curtains?|sediment (?:fenc(?:e|es|ing)|curtains?|traps?|ponds?)|hydro-?seed(?:ed|ing)?|erosion blankets?|coir logs?` },
];

// ─── Activity entries ────────────────────────────────────────────────────────

export interface ActivityEntry { id: string; activity: Activity; pattern: string }

export const ACTIVITIES: ActivityEntry[] = [
    { id: 'activity.inspection', activity: 'inspection', pattern: String.raw`inspect(?:ed|ing|ion|ions)?|check(?:ed|ing)? (?:for|over)|monitor(?:ed|ing)|assess(?:ed|ing|ment)|examin(?:ed|ing)|(?:nest |wildlife |pre-?construction |pre-?clearing )?sweeps?|swept|survey(?:ed|ing)?|deemed|determined to be` },
    { id: 'activity.testing', activity: 'testing', pattern: String.raw`(?:leak|pressure|hydro|ice|soil|water quality) tests?|test(?:ed|ing)?|prob(?:e|ed|ing)|sampl(?:e|ed|ing)` },
    { id: 'activity.installation', activity: 'installation', pattern: String.raw`install(?:ed|ing|ation|s)?|placed|placement|laid out|set up|setting up|construct(?:ed|ing|ion)` },
    { id: 'activity.maintenance', activity: 'maintenance', pattern: String.raw`repair(?:ed|ing|s)?|maintenance|fix(?:ed|ing)|replac(?:ed|ing|ement)|servic(?:ed|ing)` },
    { id: 'activity.cleaning', activity: 'cleaning', pattern: String.raw`clean(?:ed|ing)|wash(?:ed|ing)|pressure[- ]washed|bleach(?:ed|ing)` },
    { id: 'activity.dewatering', activity: 'dewatering', pattern: String.raw`de-?water(?:ed|ing)?|pump(?:ed|ing)? (?:off|out|down)|pump-?off|being pumped|water (?:discharge|discharged)|discharg(?:e|ed|ing)|water (?:has been |was )?(?:sufficiently )?lowered|view of (?:the )?pumps?\b|(?:trash|dewatering|sump) pumps?` },
    { id: 'activity.blasting', activity: 'blasting', pattern: String.raw`blast(?:s|ing|ed)?|blasting (?:ops|operations|area)|blast mats?|(?:drill(?:ed|ing)?|advancing) (?:blast )?holes?(?: for blasting)?|overburden from (?:the )?blasting area` },
    { id: 'activity.slashing', activity: 'slashing', pattern: String.raw`slash(?:ing|ed)|selectively slashed|hand[- ](?:cut|fallen|clear(?:ed|ing)|slash(?:ed|ing)|fell(?:ed|ing))|brushing|brush clearing` },
    { id: 'activity.crossing', activity: 'crossing', pattern: String.raw`crossings?|cross(?:ed|ing)` },
    { id: 'activity.completion', activity: 'completion', pattern: String.raw`complete(?:d)?|completion|finished|finish(?:ing)? up|wrapped up|done` },
    { id: 'activity.discussion', activity: 'discussion', pattern: String.raw`discuss(?:ed|ion)|tailgate|toolbox|briefing|safety meeting|orientation` },
    { id: 'activity.salvage', activity: 'salvage', pattern: String.raw`fish salvage|fish rescue|electro-?fish(?:er|ing|ed)?|fyke nets?|minnow traps?|caught with|removed from (?:one of )?the (?:fyke )?nets?` },
];
