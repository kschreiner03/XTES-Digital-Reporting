// Regression library for the DFR classifier. Every wrong flag found in the field
// should be added here as a case, so a later fix can't quietly bring it back.
//
// Each case is ONE photo description (unless noted). Assertions are exact:
//   alerts / review   — exact set of categories (default: none). Status checks via `status`.
//   subjects / nearby — exact set when given (direct documentation vs. proximity/indirect).
// Wording is modelled on real inspector descriptions; no private report text is copied.

export interface Case {
    text: string;
    alerts?: string[];
    review?: string[];
    subjects?: string[];
    nearby?: string[];
    status?: Record<string, string>;      // category → expected status of that category's alert/review
    affects?: Record<string, string[]>;   // category → affected subjects
    milestone?: boolean;
    activities?: string[];                 // must include
    topics?: string[];                     // exact set of TAG topics (wetland, dewatering, blasting, …)
    note?: string;
}

// ─── Required by the specification: wetlands ─────────────────────────────────
export const WETLAND_CASES: Case[] = [
    { text: 'Wetland crossing at KP 12+450.', subjects: ['wetland'], nearby: [], activities: ['crossing'], note: 'wetland subject and crossing, no issue' },
    { text: 'Matting installed within wetland W-03.', subjects: ['wetland', 'controls'], nearby: [], activities: ['installation'], note: 'installation, no impact inferred' },
    { text: 'Inspected wetland W-03. No disturbance observed.', subjects: ['wetland'], nearby: [], activities: ['inspection'], note: 'negative finding does not remove the wetland' },
    { text: 'No wetlands identified in work area.', subjects: [], nearby: [], note: 'no positive wetland tag' },
    { text: 'Equipment parked outside wetland boundary.', subjects: ['equipment'], nearby: ['wetland'], note: 'outside reference only' },
    { text: 'Silt fence adjacent to wetland.', subjects: ['controls'], nearby: ['wetland'], note: 'proximity and control' },
    { text: 'Wetland crossing planned for tomorrow.', subjects: [], nearby: [], note: 'planned reference only' },
    { text: 'Wet ground and standing water in ditch.', subjects: [], nearby: [], note: 'no inferred wetland' },
    { text: 'Creek crossing inspected.', subjects: ['watercourse'], nearby: [], activities: ['inspection'], note: 'watercourse, not wetland' },
    { text: 'Wetland protection measures discussed at tailgate.', subjects: [], nearby: [], note: 'discussion only' },
    { text: 'Rutting observed within wetland W-03.', alerts: ['erosion'], subjects: ['wetland'], affects: { erosion: ['wetland'] }, note: 'confirmed rutting in wetland, no compliance inferred' },
    { text: 'Possible sediment entry into wetland W-03.', review: ['erosion'], subjects: ['wetland'], affects: { erosion: ['wetland'] }, note: 'suspected, for review' },
    { text: 'Rutting on access road outside wetland. No impacts to wetland.', alerts: ['erosion'], subjects: [], nearby: ['wetland'], affects: { erosion: [] }, note: 'road rutting only' },
    { text: 'Wetland W-03 inspected. Leak observed on excavator in yard.', alerts: ['spill'], subjects: ['wetland', 'equipment'], affects: { spill: [] }, note: 'leak not linked to wetland' },
];

// ─── Required by the specification: across categories ───────────────────────
export const REQUIRED_CASES: Case[] = [
    { text: 'Inspected equipment for cleanliness, damage and leaks etc.', alerts: [], activities: ['inspection'], note: 'inspection only' },
    { text: 'No leaks or spills observed but bucket damage noted.', alerts: ['equipment'], note: 'damage only' },
    { text: 'Inspected for leaks and found one at the fitting.', alerts: ['spill'], status: { spill: 'confirmed' } },
    { text: 'Hydraulic hose leaking. Repair not completed.', alerts: ['spill', 'equipment'], status: { spill: 'confirmed' } },
    { text: 'Fluid under excavator.', review: ['spill'], note: 'possible issue, no confirmed cause' },
    { text: 'Leak test passed.', alerts: [], activities: ['testing'] },
    { text: 'Replaced leaking hose.', alerts: ['spill', 'equipment'], status: { spill: 'corrective', equipment: 'corrective' }, note: 'corrective action, not a current leak' },
    { text: 'Spill kit inspected.', alerts: [] },
    { text: 'Sediment controls installed.', alerts: [], subjects: ['controls'] },
    { text: 'Erosion control inspected. Bank erosion observed downstream.', alerts: ['erosion'], status: { erosion: 'confirmed' } },
    { text: 'No delays anticipated.', alerts: [] },
    { text: 'Work suspended for two hours due to weather.', alerts: ['stoppage'] },
    { text: 'Crossing complete.', alerts: [], milestone: true },
];

// ─── Per category: positive / misleading / mixed / paraphrase ────────────────
export const CATEGORY_CASES: Record<string, Case[]> = {
    wildlife: [
        { text: 'View of active Canada Goose nest.', alerts: ['wildlife'], subjects: ['nest', 'wildlife'] },
        { text: 'Unidentified stick nest on structure 209', alerts: ['wildlife'] },
        { text: 'EAGLE NEST AT STRUCTURE 210', alerts: ['wildlife'], note: 'all caps' },
        { text: 'Female goose flushed on approach; one egg remained in the nest.', alerts: ['wildlife'] },
        { text: 'Dead hawk found under the conductor at str 104.', alerts: ['wildlife'] },
        { text: 'Fresh wolf tracks on the mulched area heading west.', alerts: ['wildlife'] },
        { text: 'Black bear observed near the laydown; crew moved to trucks.', alerts: ['wildlife'] },
        // misleading
        { text: 'View of inactive nest at 24+530.', alerts: [], subjects: ['nest'], note: 'inactive nest is documented, not an alert' },
        { text: 'View of inactive nest, no signs of nest.', alerts: [] },
        { text: 'Nest was no longer active, no eggs present.', alerts: [] },
        { text: 'View of start of nest sweep at km 16+400.', alerts: [], note: '"nest sweep" is an activity' },
        { text: 'No nests found, nesting habitat present.', alerts: [] },
        { text: 'View of proposed burrow site at 8+000.', alerts: [], note: 'planned' },
        { text: 'Bear spray carried by all crew members.', alerts: [] },
        { text: 'Red Fox near structure 225.', alerts: [], subjects: ['wildlife'], note: 'a sighting, not an alert' },
        { text: 'Wildlife observations: Raven, Coyote, Mule Deer.', alerts: [] },
        { text: 'Contacted the client about the status of the nests.', alerts: [], note: 'reference, not a finding' },
        { text: 'Area unlikely to have nests present due to stripping.', alerts: [] },
        { text: 'Four previously identified goose nests were confirmed to still be active.', alerts: ['wildlife'], note: 'found earlier, active now' },
        { text: 'Clay-colored sparrow nest and mallard nest from previous visit were not found.', alerts: [] },
        // review
        { text: 'View of potential Pileated Woodpecker cavity on structure 127.', review: ['wildlife'] },
        // mixed
        { text: 'No wildlife observed in the morning; stick nest found near laydown in the afternoon.', alerts: ['wildlife'] },
    ],
    sar: [
        { text: 'Burrowing Owl observed 150 m from structure 102.', alerts: ['sar'] },
        { text: "Sprague's Pipit heard within the ROW.", alerts: ['sar'] },
        { text: 'No Burrowing Owls observed during the sweep.', alerts: [] },
        { text: 'Swept for burrowing owls and ferruginous hawks before work.', alerts: [] },
        { text: 'Work is within potential Woodland Caribou habitat.', alerts: [], note: 'habitat, not a sighting' },
        { text: 'If Woodland Caribou are sighted, stop work and notify the PM.', alerts: [], note: 'hypothetical procedure' },
        { text: 'Complete tailgate, review permit conditions and discuss\n- procedures for sighted Woodland Caribou.', alerts: [], note: 'sentence wrapped onto a new bullet line' },
        { text: '- no rutting\n- erosion on the north slope', alerts: ['erosion'], note: 'a new bullet is a new item' },
    ],
    spill: [
        { text: 'Minor hydraulic leak from backhoe; contained with absorbent pads.', alerts: ['spill', 'equipment'] },
        { text: 'Sheen observed on standing water near the pump.', alerts: ['spill'] },
        { text: 'Did a spill occur? Yes, about 2 L of hydraulic oil.', alerts: ['spill'] },
        { text: 'Spill - no impact to soil, cleaned up with pads.', alerts: ['spill'] },
        // misleading
        { text: 'Determined to be clean and clear of leaks and debris.', alerts: [], note: '"clear of"' },
        { text: 'Equipment was free of leaks.', alerts: [] },
        { text: 'Mulcher inspected for leaks at start of day.', alerts: [] },
        { text: 'View of crew mulcher after being checked for leaks.', alerts: [] },
        { text: 'Daily leak checks completed on all machinery.', alerts: [] },
        { text: 'Spill prevention measures in place.', alerts: [] },
        { text: 'Drip trays placed under equipment to prevent spills.', alerts: [] },
        { text: 'Spills reported - 0', alerts: [] },
        { text: 'Any spills or leaks? No', alerts: [] },
        { text: 'Leak test passed on the new line.', alerts: [] },
        // mixed
        { text: 'Equipment inspected for leaks; found a small leak at the pump.', alerts: ['spill'] },
        { text: 'No wildlife observed; hydraulic leak at pump.', alerts: ['spill', 'equipment'] },
    ],
    equipment: [
        { text: 'View of broken-down mulcher.', alerts: ['equipment'] },
        { text: 'Mulcher requiring maintenance that will not be operational for the day.', alerts: ['equipment'] },
        { text: 'View of bulldozer deemed unclean before arriving onsite.', alerts: ['equipment'] },
        { text: 'Debris on bulldozer tracks.', alerts: ['equipment'] },
        { text: 'Dozer broke down at KP 3, waiting on mechanic.', alerts: ['equipment'] },
        { text: 'One of the semis got stuck on the access road.', alerts: ['equipment'] },
        { text: 'View of crew fixing excavator.', alerts: ['equipment'], status: { equipment: 'corrective' } },
        // misleading
        { text: 'Fence repair completed by the landowner.', alerts: [], note: 'no machine' },
        { text: 'Topsoil damage minimized by working on frozen ground.', alerts: [] },
        { text: 'Crew started and serviced the equipment.', alerts: [], note: 'routine servicing' },
        { text: 'View of equipment being cleaned before entering native prairie.', alerts: [], note: 'routine cleaning protocol' },
        { text: 'Equipment was not damaged.', alerts: [] },
        { text: 'View of Dozer continuing work stripping topsoil.', alerts: [], subjects: ['equipment'] },
        { text: 'During ploughing a small section of pipe was damaged in the native prairie.', alerts: ['equipment'], note: 'infrastructure damage' },
        { text: 'Crew calls a halt to work for the day.', alerts: [], note: 'normal end of day, not a stoppage' },
    ],
    safety: [
        { text: 'Near miss reported when the loader backed up.', alerts: ['safety'] },
        { text: 'Labourer injured hand; first aid treatment given.', alerts: ['safety'] },
        { text: 'Incident-free day on site.', alerts: [] },
        { text: 'Reviewed incident reporting procedures with crew.', alerts: [] },
        { text: 'Fire extinguisher available in each truck.', alerts: [] },
        { text: 'Any incidents or near misses? No', alerts: [] },
    ],
    erosion: [
        { text: 'Discharge location, some sedimentation (mostly sand). No scouring observed.', alerts: ['erosion'] },
        { text: 'Erosion observed on the north slope after the storm.', alerts: ['erosion'] },
        { text: 'Silt fence damaged by runoff at the crossing.', alerts: ['erosion'] },
        { text: 'Silt fence repaired at KP 2+300 after heavy rain.', alerts: ['erosion'], status: { erosion: 'corrective' } },
        { text: 'Silt fence installed along the wetland boundary.', alerts: [], subjects: ['controls', 'wetland'], nearby: [], note: 'field review: work along a wetland is wetland work' },
        { text: 'Erosion control blankets installed on the slope.', alerts: [], subjects: ['controls'] },
        { text: 'Floating turbidity curtain installed along the shore.', alerts: [], subjects: ['controls'] },
        { text: 'View of sediment fence installed around culvert at 37+200', alerts: [], subjects: ['controls'] },
        { text: 'No rutting or compaction occurred as a result of activities.', alerts: [] },
        { text: 'Crew watched for signs of erosion along the ditch line.', alerts: [] },
    ],
    water: [
        { text: 'Water entering the trench; dewatering onto vegetated area.', alerts: ['water'] },
        { text: 'Work area flooded overnight.', alerts: ['water'] },
        { text: 'Water discharged onto bedrock.', alerts: [], activities: ['dewatering'], note: 'routine discharge' },
        { text: 'View of wetland being pumped off prior to culvert install.', alerts: [], subjects: ['wetland'], activities: ['dewatering'] },
        { text: 'Pumped water from the bell hole onto stable vegetation.', alerts: [] },
        { text: 'Worksite runoff dammed from nearby isolated wetland.', alerts: [], nearby: ['wetland'] },
        { text: 'Machinery crossing the wetland; wetland was frozen and cleared to pass.', alerts: [], subjects: ['equipment', 'wetland'] },
        { text: 'View of fen located near structure 92.', alerts: [], subjects: ['wetland'] },
        { text: 'Wetland located north of the laydown area.', alerts: [], subjects: ['wetland'] },
        { text: 'Refuelling completed more than 100 m away from wetlands.', alerts: [], nearby: ['wetland'] },
        { text: 'Impacts to the wetland observed where equipment entered.', alerts: ['water'], affects: { water: ['wetland'] } },
    ],
    heritage: [
        { text: 'Artifact found during topsoil stripping at KP 1+500.', alerts: ['heritage'] },
        { text: 'Potential artifact found during stripping.', review: ['heritage'] },
        { text: 'Cultural monitor on site during stripping.', alerts: [] },
        { text: 'No heritage resources found during the survey.', alerts: [] },
    ],
    compliance: [
        { text: 'This is a non-compliance with the permit.', alerts: ['compliance'] },
        { text: 'Resulted in non-compliance.', alerts: ['compliance'] },
        { text: 'CER inspector issued a non-compliance for topsoil handling.', alerts: ['compliance'] },
        { text: 'Landowner complaint received about dust.', alerts: ['compliance'] },
        { text: 'Corrective action required: replace damaged silt fence.', alerts: ['compliance', 'erosion'] },
        { text: 'CER inspector on site for a routine inspection.', alerts: [] },
        { text: 'Deficiencies noted: None', alerts: [] },
        { text: 'Corrective Action: N/A', alerts: [] },
        { text: 'All permit conditions were followed.', alerts: [] },
    ],
    stoppage: [
        { text: 'Creek at str 373. Crew unable to cross.', alerts: ['stoppage'], subjects: ['watercourse'] },
        { text: 'Construction activities halted at approximately 1200 due to rain.', alerts: ['stoppage'] },
        { text: 'Work was delayed in the morning until the rain stopped.', alerts: ['stoppage'] },
        { text: 'Crews could not access the western portion of the site.', alerts: ['stoppage'] },
        { text: 'No delays expected.', alerts: [] },
        { text: 'Stop work authority reviewed at tailgate.', alerts: [] },
    ],
    subjects: [
        { text: '30cm pike caught with electro fisher', alerts: [], subjects: ['fish'], activities: ['salvage'] },
        { text: 'Fyke net set up along the shore', alerts: [], subjects: ['fish'] },
        { text: 'View East to Str 20 and Beaver Dam', alerts: [], subjects: ['wildlife'] },
        { text: 'View of drilling into the creek bank', alerts: [], subjects: ['watercourse'] },
        { text: 'Culvert inlet after rip-rap and silt fence install', alerts: [], subjects: ['controls'] },
        { text: 'View of mulching being complete at structure 197.', alerts: [], milestone: true },
        { text: 'View of work area before being slashed.', alerts: [], milestone: false },
    ],
};

/** Unseen paraphrases and punctuation variants (never used while writing the rules). */
export const PARAPHRASE_CASES: Case[] = [
    { text: 'equipment checked over for leaks/damage – none noted', alerts: [] },
    { text: 'Leaks: none.', alerts: [] },
    { text: 'small oil drip under the grader', review: ['spill'] },
    { text: 'Grader was found leaking hydraulic fluid!', alerts: ['spill'] },
    { text: 'ex. was down for repairs most of the afternoon (excavator)', alerts: ['equipment'] },
    { text: 'Trackhoe   had a flat   tire', alerts: ['equipment'] },
    { text: 'crossing of the slough completed', alerts: [], subjects: ['wetland'], milestone: true },
    { text: 'The stream crossing will be completed next week.', alerts: [], subjects: [], milestone: false },
    { text: 'Hawk observed hunting over the ROW', alerts: [], subjects: ['wildlife'] },
    { text: 'Goose nest (active) – 100 m buffer flagged', alerts: ['wildlife'] },
    { text: 'Old stick nest on str 12, not in use', alerts: [] },
    { text: 'Silt fence was undermined at the outlet', alerts: ['erosion'] },
    { text: 'No sediment entering the creek.', alerts: [] },
    { text: 'Possible fuel staining near the tank?', review: ['spill'] },
    { text: 'Delay of 2 hrs due to lightning', alerts: ['stoppage'] },
    { text: 'Equipment inspected before starting, then a leak was found at the pump.', alerts: ['spill'], note: '"before" must not reach a later finding' },
];

/**
 * Field review 2026-12-14: 114 real photo descriptions checked by an inspector.
 * Every event flag was judged right; these record the topic tags the inspector
 * wanted (wetland work, dewatering, fish, controls, blasting, slashing) and the
 * near-vs-along wetland line. Wording paraphrased, names removed.
 */
export const FIELD_REVIEW_CASES: Case[] = [
    { text: '- View of crew installing silt fencing along eastern portion of wetland 1.', alerts: [], topics: ['wetland', 'controls'] },
    { text: '- View of silt-fencing placed along eastern portion of wetland 1.', alerts: [], topics: ['wetland', 'controls'] },
    { text: '- View of skid steer trenching for silt fence along western portion of wetland 1.', alerts: [], topics: ['wetland', 'controls'] },
    { text: '- View of silt-fence laid out along wetland 2.', alerts: [], topics: ['wetland', 'controls'] },
    { text: '- Additional silt fence installed along wetland\n- Existing silt fence repaired', alerts: ['erosion'], status: { erosion: 'corrective' }, topics: ['wetland', 'controls'] },
    { text: '- Wetland requiring silt fence', alerts: [], topics: ['wetland', 'controls'] },
    { text: 'Viewing southeast to wetland area swept at Site #4.', alerts: [], topics: ['wetland'] },
    { text: '- View of wetland being pumped off prior to culvert install', alerts: [], topics: ['wetland', 'dewatering'] },
    { text: '- Wetland nearly de-watered', alerts: [], topics: ['wetland', 'dewatering'] },
    { text: '- View of pump. Water has been sufficiently lowered', alerts: [], topics: ['dewatering'] },
    { text: '- 30cm pike caught with electro fisher', alerts: [], topics: ['fish'] },
    { text: '- Fyke net set up along the shore', alerts: [], topics: ['fish'] },
    { text: '- View of sediment curtain at the lake. Sediment is being contained within curtain.', alerts: [], topics: ['watercourse', 'controls'] },
    { text: '- Floating turbidity curtain installed along the shore adjacent to worksite.', alerts: [], topics: ['controls'] },
    { text: '- Silt fence install in progress', alerts: [], topics: ['controls'] },
    { text: '- Excavator placing mats for blast', alerts: [], topics: ['blasting'] },
    { text: '- Excavator drill advancing holes for blasting ops', alerts: [], topics: ['blasting'] },
    { text: '- Recently drilled holes in preparation for blasting', alerts: [], topics: ['blasting'] },
    { text: '- View of slashing taking place around structures, taken from structure 31.', alerts: [], topics: ['slashing'] },
    // the inspector's line: near / next to / adjacent is NOT wetland work
    { text: 'Image of an active Canada Goose nest in the east ditch, next to the major wetland.', alerts: ['wildlife'], topics: [] },
    { text: '- Worksite runoff dammed from nearby isolated wetland.', alerts: [], topics: [] },
    { text: '- Viewing full inlet area from adjacent wetland.', alerts: [], topics: [] },
    // routine work stays untagged
    { text: 'Mulcher mulching at str 238', alerts: [], topics: [] },
    { text: '- Excavator loading truck with overburden - Rock hammer operating', alerts: [], topics: [] },
    { text: 'It was suggested that trees and slash be placed on slope as a long term erosion control measure.', alerts: [], topics: [] },
    { text: 'upper structure member assembly completed', alerts: [], topics: [] },
];
