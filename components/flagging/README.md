# DFR photo classification engine

Deterministic, local, rule-based classification for the Combined Log photo picker
(`AsBuiltPhotoBrowser`). No models, no network calls, nothing uploaded.

## What it decides

Every mention in a unit of text is classified on four independent dimensions:

| Dimension | Values |
|---|---|
| Subject | wetland, watercourse, nest, wildlife sighting, fish, equipment, erosion & sediment controls |
| Relationship | in, crossing, documented (shown), adjacent, outside, indirect (named only as not affected), absent, planned, discussed, historical |
| Activity | inspection, testing, installation, repair/maintenance, cleaning, dewatering, crossing, completion (milestone), discussion, fish salvage |
| Finding status | confirmed, suspected, corrective, absent, objective (inspection purpose), planned, discussed, historical, tested, resolved, inactive |

Only **confirmed** and **corrective** findings become alerts; **suspected** findings go to
*Needs review*. Subjects with a direct relationship (in / crossing / documented) drive
the *Photos showing* filters; proximity and indirect references stay searchable only.

## Units and evidence

- A photo is classified from **its own** description (alerts + subjects) and location
  field (subjects only). Report sections are classified separately and shown as day
  context — never attached to individual photos. Generated labels are never fed back.
- PDF captions are bound per photo by the reader (`pdfReportParser.ts`): app exports by
  "Photo:/Description:" entries level with the image, SiteDocs grids by the caption
  directly below each image. Text that can't be tied to one photo is kept as
  *Unassigned photo-page text* for review. Attached forms (tailgates) are skipped.
- Every result carries the matched phrase, character offsets in the original field,
  the rule id and a plain-language reason ("Why flagged?").

## How context is resolved (`engine.ts`)

ConText-style triggers with a direction and scope (cf. medspaCy ConText), resolved per
mention inside its clause (`;`, `:`, *but*, *however*, … end a clause; commas do not,
so coordinated lists stay together):

| Trigger | Examples | Effect |
|---|---|---|
| Negation (fwd/back) | no, not, free of, clear of, unlikely to, *… not observed*, *none found* | absent — scope stops at an observation verb or a new clause |
| Inspection purpose | inspected/checked/swept … **for** *(list)* | objective — stops at *found/noted*; "found one" confirms it |
| Uncertainty | possible, potential, suspected, appears to, *?* | suspected (review) |
| Plans / hypotheticals | planned, proposed, will, tomorrow, if, to prevent, avoid | planned |
| Discussion / reference | discussed, reviewed, at tailgate, status of | discussed |
| History | previously, old, last week | historical (an active nest still counts) |
| Corrective / resolved | replaced, repaired, fixed / no longer, resolved | corrective / resolved |
| Compound modifiers | spill **kit**, erosion **control**, leak **test**, nest **sweep**, nesting **habitat** | not a finding |
| Form answers | *Deficiencies: None*, *Any spills? No*, checklist rows | absent |

Impacts are linked to the feature they affect only within the same clause and only
for in/into/within relations (*rutting within wetland W-03* → affects wetland;
*rutting on road outside wetland* → does not).

## Coverage

| Category | Governing rules (`lexicon.ts`) | Positive cases | Misleading / mixed cases |
|---|---|---|---|
| Wildlife / Nests | `wildlife.nest`, `.cavity`, `.den`, `.mortality`, `.predator` + nest status | 11 | 12 |
| Species at Risk | `sar.species` | 2 | 6 |
| Spill / Leak | `spill.spill`, `spill.fluid` (review only) | 14 | 10 |
| Equipment Issue | `equipment.problem`, `.infrastructure`, `.repair` (corrective); needs a machine in the clause | 15 | 7 |
| Safety / Incident | `safety.incident` | 2 | 4 |
| Erosion / Sediment | `erosion.erosion`, `.control-failure`, `.control-repair` (corrective) | 11 | 6 |
| Water / Wetland Issue | `water.trench`, `water.impact` (only when tied to a wetland/watercourse) | 3 | 8 |
| Heritage / Cultural | `heritage.find` | 2 | 2 |
| Compliance Issue | `compliance.finding` | 5 | 4 |
| Work Stoppage / Delay | `stoppage.stop` | 6 | 2 |
| Subjects | `subject.*` — wetland 11 direct / 6 nearby, controls 8, watercourse 3, wildlife 4, equipment 4, fish 2, nest 2 | | |
| Milestones | `activity.completion` | 5 | |

Cases live in `classifier.cases.ts` (156 cases, including every case required by the
specification and unseen paraphrases). PDF binding cases are in
`../pdfReportParser.test.ts`; the two-report filter scenario is `integration.test.ts`.

## Adding a case

When a description is flagged wrongly in the field, add it to `classifier.cases.ts`
with the expected result, run `npm test`, then fix the lexicon or a trigger — never by
hard-coding the sentence. Use `npm run flags:compare -- <folder of DFRs>` to see old vs
new labels, added/removed flags and photo-association problems across real reports
(output is written locally to `flags-compare-report/`, which is git-ignored).

## Corrections

People can mark an alert *Not right* or *Confirm* a review item in the picker preview.
Decisions are stored per photo identity (report project # + date + name + photo #) in
local storage (`overrides.ts`), so they survive re-import, sorting and importing the same
report as PDF. Saved logs and reports are never modified; automatic labels are never
stored, so an edited description is re-labelled automatically while the person's
decision is kept. Clearing `xtec_flag_overrides_v1` reverts every decision.
