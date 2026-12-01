# SFORD1 + VIEWPAR1 — SIMFID sees order; the read views meet the app's own lists

**Probed under: `things-lab-golden-v6` · Things 3.25 (build 32500008) · DB v30 · macOS 15.7.7 guest · guest clock pinned 2026-07-05 12:00, never rolled · airgapped · direct arm (`THINGS_API_WRITE_DIRECT=1`, no helpers).** The full `lab:regress` that closes the campaign also ran the routed arm on `things-lab-golden-v6h` (same Things build). Synthetic fixtures only: the golden's own `LAB-*` seed plus `SF *` (SIMFID) and `VP *` (view parity) rows created through the shipped CLI. Every clone destroyed. Date: 2026-11-30.

## 0. Verdict

| | before | after |
|---|---|---|
| SIMFID cases | 35 | **45** (10 order cases added) |
| goldens that are a real app capture | 6 | **16** (6 CRUD + 10 order) |
| goldens that compare the simulator with itself | 29, labelled as app evidence ("regression anchors") | **29, checked in as `simulator-anchored` and labelled "NOT app-verified" in every row of the output** |
| can SIMFID see order? | no — `index`/`todayIndex` were ranked or masked and any residual was tolerated | **yes** — order cases compare each container's final order as a list of fixture titles, after checking the start order |
| `--gate` fails on | DIVERGENT | DIVERGENT **or a replay error** |
| in `lab:regress`? | no | **yes**, after the e2e arms, with view parity in the same clone |
| simulator vs app on the order cases (pre-fix simulator) | — | **4 DIVERGENT + 1 replay error** |
| simulator vs app on the order cases (fixed simulator) | — | **0 DIVERGENT** — 5 MATCH, 5 TOLERATED(`reorder-route-umd`) |
| read views vs the app's own AppleScript lists | never compared | **7 of 7 read verbs agree**, after four named expectations, three of which record a difference in OUR view |

Standing on the final code (host and clone alike): **45 cases: 35 MATCH · 10 TOLERATED · 0 DIVERGENT · 0 replay-error — 16 app-verified, 29 simulator-anchored.** View parity: **9 of 9 lists agree** (7 read verbs + 2 census-only lists).

## 1. What SIMFID now does

**Order mode.** A case may declare containers (`order` in [`lab/simfid/cases.ts`](../../lab/simfid/cases.ts)). For each, both sides' before- and after-snapshots are projected to the ordered list of fixture titles the container's rows sort to ([`lab/simfid/order.ts`](../../lab/simfid/order.ts)): `index` ascending, or the Today comparator (`startBucket`, `todayIndexReferenceDate` DESC, `todayIndex`). Rows whose keys tie are reported as one `A = B` group, so a tie on one side against a strict order on the other is a difference rather than something resolved by title. The START orders are compared first: a mismatch there is reported as a FIXTURE error (the simulator's pre-state does not reproduce the app's), never as a divergence. Then the FINAL orders. The order columns (`index`, `todayIndex`, and the newly snapshotted `todayIndexReferenceDate`) leave the field-by-field delta for these cases, so two routes that re-rank with different numbers but land the same order agree, and a route that lands a different order never does. Every other column is still compared field by field: membership (`project`/`area`/`heading`), `start`, `startDate`, `startBucket`, `deadline`, `status`, and `userModificationDate` (as a date bucket, and whether it changed at all). A row changed on one side only is compared field by field in order mode instead of as a bare "row changed by APP only", so a side effect on a sibling reaches the tolerance check by name.

**The same planner on both sides.** The order cases replay through the orchestrators the CLI verbs call (`runTodoMove` for `things todo move`, `runUniversalReorder` for `things reorder`), not through a single `runMutation`, so the simulator side plans the same membership leg, placement leg and fallback choice the guest CLI plans. The replay config now carries the CLI's shipped defaults for the ordering keys (`allow-experimental` on, the bounce enabled, cap 30). Before this the replay config had `allowExperimental: false` and no `bounceEnabled` at all, so any reorder the old cases had tried would have refused on the sim side before an applier ran.

**Fixtures with distinct ranks.** Each order case's simulator pre-state is the app's own before-snapshot transcribed value for value (`index`, `todayIndex`, `todayIndexReferenceDate`), and the start-order check proves it on every run. No container has tied ranks (the fixture builder's default of `index 0` everywhere would hide exactly the bugs these cases exist to catch), and every case's start order differs from its expected final order. The two move cases whose first draft did not discriminate — the movee already sorted first by accident — were redrawn so that "index unchanged" and the app's law land different orders.

**Honest goldens.** Every case now has a checked-in golden in [`lab/simfid/app-golden/`](../../lab/simfid/app-golden/README.md), each saying what it is: `app-captured` (16: a clone capture, frozen, naming its run and app build) or `simulator-anchored` (29: today's banked-evidence derivation — the simulator's own delta plus the documented recurrence extras — frozen). Freezing was checked for soundness before it was adopted: five consecutive full host runs, and runs filtered to subsets (which shifts the seed builder's uuid counter), all reproduced every frozen golden exactly; the fresh clone captures of the gate validation run were byte-identical to the 16 frozen app captures. A frozen simulator-anchored golden is a regression anchor against simulator edits — this campaign's own simulator changes were run against them and moved none of the 29 — and it proves nothing about the app. The console prints `[app]` or `[sim-anchored]` on every row and a count of each; the results table has an Anchor column. [`lab/simfid/freeze.ts`](../../lab/simfid/freeze.ts) writes both kinds and refuses to overwrite an app capture with simulator output.

**In the gate.** `lab:regress` now ends with `bash lab/scripts/simfid.sh -- --gate`, which fails on any DIVERGENT, any replay error, or any view-parity difference no expectation names.

## 2. The cases, the divergences, and what was done

Ten order cases, all driven through the shipped CLI in the guest and through the same orchestrator on the simulator. Routes on 3.25 come from each side's own result (`op.json` in the guest; the replay note on the host).

| case | CLI | app route (3.25) | sim route | pre-fix sim | fixed sim |
|---|---|---|---|---|---|
| `move-order-project` | `todo move <last child of SF MP Src> --to-project "SF MP Proj"` | membership + PROJROOT placement | membership + native placement | TOLERATED | TOLERATED(`reorder-route-umd`) |
| `move-order-area` | `todo move <inbox to-do> --to-area "SF MA Area"` | membership only (no placement planned, §4.1) | membership only | **DIVERGENT** | MATCH |
| `move-order-heading` | `todo move <loose to-do> --to-project … --to-heading "SF MH Head"` | membership; placement refused (§4.2) | membership; placement refused | **DIVERGENT** | MATCH |
| `move-order-inbox` | `todo move <project child> --inbox` | membership (AppleScript) + INBOXBACK | membership + native | MATCH | MATCH |
| `move-order-today-project` | `todo move <Today to-do> --to-project "SF MT Proj"` | membership only (keeps its Today slot, MOVPLC) | membership only | **DIVERGENT** | MATCH |
| `reorder-today` | `reorder B C A --in today` | the `today` bounce | native `list "Today"` wire | TOLERATED | TOLERATED(`reorder-route-umd`) |
| `reorder-inbox` | `reorder B C A --in inbox` | INBOXBACK | native | TOLERATED | TOLERATED(`reorder-route-umd`) |
| `reorder-someday` | `reorder B C A --in someday` | SOMEBACK | native | TOLERATED | TOLERATED(`reorder-route-umd`) |
| `reorder-anytime` | `reorder B C A --in anytime` | the `anytime` bounce | the `anytime` bounce | **DIVERGENT + replay error** (`bounce-aborted`) | MATCH |
| `reorder-project` | `reorder B C A` (three project children) | PROJROOT | native | TOLERATED | TOLERATED(`reorder-route-umd`) |

### 2.1 Divergence: the simulator never re-positioned a moved row — FIXED IN THE SIMULATOR

The simulator's `todo.move` changed membership and left `index` alone, so a membership-only move kept the row wherever it had been in the old container. The app re-inserts it. Captured on golden-v6 (clone run `simfid-clone-20261130-172909`; rows read from the guest database, other rows of each case unchanged):

```
move-order-today-project  (a Today to-do moved into a project with two children; no placement leg: the CLI keeps the Today slot)
  before  SF MT Kid A idx=0     SF MT Kid B idx=1000    SF MT Movee idx=-3871 (loose, Today, ti=-1000)
  after   SF MT Kid A idx=0     SF MT Kid B idx=1000    SF MT Movee idx=2000  (project=SF MT Proj, ti=-1000, tiRef unchanged)
  pre-fix sim final order: Movee, Kid A, Kid B     app: Kid A, Kid B, Movee

move-order-heading  (a loose to-do moved under a heading with two children)
  before  SF MH Kid A idx=0     SF MH Kid B idx=1000    SF MH Movee idx=-3871 (loose)
  after   SF MH Kid A idx=0     SF MH Kid B idx=1000    SF MH Movee idx=2000  (heading=SF MH Head)
  pre-fix sim: Movee, Kid A, Kid B     app: Kid A, Kid B, Movee

move-order-area  (an Inbox to-do moved into an area with three members)
  before  SF MA Kid C idx=-2000  SF MA Movee idx=-1510 (Inbox)  SF MA Kid B idx=-1000  SF MA Kid A idx=0
  after   SF MA Movee idx=-3000 (area, start 0→1)  SF MA Kid C idx=-2000  SF MA Kid B idx=-1000  SF MA Kid A idx=0
  pre-fix sim: Kid C, Movee, Kid B, Kid A     app: Movee, Kid C, Kid B, Kid A

move-order-inbox  (a project child moved back to the Inbox; the INBOXBACK placement follows)
  after   SF MI Movee idx=-3510 (start 1→0)  SF MI Kid B idx=-2510  SF MI Kid A idx=-1510
```

These are SIT7's re-entry law, now measured on 3.25 through the shipped CLI: a CONTAINER (a project root, a heading) BACK-inserts past its maximum; a LOOSE-like bucket (an area's direct members, the Inbox) FRONT-inserts below its minimum; the step is 1000 every time. The simulator now implements it ([`src/write/vectors/simulator.ts`](../../src/write/vectors/simulator.ts) `placeMoveReentry`): `--to-project` / heading back of the bucket, `--to-area` / `--inbox` / `--loose` front of the bucket, a move into the bucket the row already occupies is index-inert (SIT7 INBOXBACK (a), §9l), `--no-heading` keeps the index (HEADSUB2), and an EMPTY destination bucket keeps the row's index because nothing has measured what the app does there. Host locks: `test/engine/write-simulator.test.ts` "index re-entry placement (SFORD1)", each cell citing the capture value it reproduces.

### 2.2 Divergence: the simulator's `when=` legs could not reorder anything — FIXED IN THE SIMULATOR

`reorder --in anytime` takes the `anytime` bounce on BOTH sides (it is a bounce-only scope; the chord is off by default and unavailable under the simulator fence). The bounce is a `when=someday` → `when=anytime` round-trip per row in reverse target order, and it works only because each `when=` leg re-inserts the row at the front of its new stage. The simulator's `todo.update` changed `start` and left `index`, so on the sim side the round-trip changed nothing, the bounce's own verify caught it, and the reorder aborted: replay error `reorder move-leg-failed: the reorder leg did not complete (bounce-aborted)`. The app landed `B C A` (`SF RA B -11871`, `SF RA C -10871`, `SF RA A -9871`).

The simulator now applies the `when=` re-entry law when a leg actually moves a row between stages (`placeWhenReentry`): a loose row or an area's direct member FRONT-inserts into its new stage (SIT7 SOMEBACK, ANYBNC, SIT7 arm 4); a project or heading child BACK-inserts on its way back to Anytime and keeps its index on the way to Someday (BOUNCE2-h, SIT7 arm 3b); a `when=` that does not change the stage does not re-insert. Host lock: the same `describe`, last cell.

### 2.3 Not a divergence: `userModificationDate` on rows the app's fallback touched — a NAMED TOLERANCE

On 3.25 the private reorder command is inert, so the CLI runs the SIT7 fallbacks and the bounce; every leg of those is a URL field-write or an AppleScript move and bumps `userModificationDate`. Under the simulator fence the planner treats the native command as available (`nativeReorderAvailable` in `src/write/reorder.ts`, deliberately, so the bench behaves the same on any host), and the simulator's native re-rank is `userModificationDate`-silent — which is the measured NATIVE law (ORD-13). So in five cases the app re-stamps ordered rows the simulator leaves alone (in `move-order-project`, the two existing children PROJROOT parked and re-homed). That is the route, not the applier, and the brief expected the routes to differ. New tolerance `reorder-route-umd` ([`lab/simfid/tolerances.ts`](../../lab/simfid/tolerances.ts)), deliberately narrow: order cases only; this one column; only rows the case's containers order; only "the app bumped it to a date, the simulator left it unchanged". The reverse (the simulator stamping a row the app left alone) stays DIVERGENT, and so does any difference in the order itself; both directions are unit-tested (`test/unit/simfid-order.test.ts`). The cost of the stand-in is recorded in up-next: if the simulator ever routes like a ≥3.23 host, this tolerance goes.

Everything else the order cases compare agreed with no tolerance: final membership, `start` (the area and Inbox moves promote 0→1 and demote 1→0 on both sides), `startDate`/`startBucket` (the Today movee keeps its Today slot on both sides), `deadline`, `status`.

### 2.4 No DIVERGENT-KNOWN

Every divergence this campaign found was resolved in the simulator from captured evidence. None was left open.

## 3. VIEWPAR1 — every built-in list against the matching read verb

In the same clone, after the SIMFID drive, [`lab/guest/view-parity.py`](../../lab/guest/view-parity.py) seeds eleven `VP *` rows through the CLI (an evening to-do; a to-do completed today and one canceled today; an anytime to-do with today's deadline; a someday to-do with a deadline in three days; a Today project in an area with a Today child and an anytime child; a someday to-do in an area; a future-dated to-do; a trashed to-do), then records for each list the app's own ordered ids — `Application("Things3").lists.byName(name).toDos.id()`, the array order the app returns — beside `things <verb> --json --all`. With the golden's seed (inbox items, an evening row from two days ago, a pinned Today row, a deadline-overdue row, three daily repeat instances, a repeating project instance, the repeating templates' Upcoming projections, projects with headings in areas, logged and trashed rows) and the SIMFID order fixtures, the fixture is about a hundred rows. The judge ([`lab/simfid/view-parity.ts`](../../lab/simfid/view-parity.ts), unit-tested in `test/unit/view-parity.test.ts`) requires an exact match after four named, list-scoped expectations.

The app's dictionary lists `Inbox, Today, Tomorrow, Anytime, Upcoming, Someday, Later Projects, Logbook, Trash` plus one list per area. Seven have a read verb; `Tomorrow` and `Later Projects` are recorded as a census only (`things upcoming` covers both).

| list | verb | result | rows | expectation(s) that fired |
|---|---|---|---|---|
| Inbox | `inbox` | **agree exactly** | 8 | — |
| Today | `today` | **agree exactly** (Today section then This Evening, projects included, the deadline-overdue row and three repeat instances in the app's cohort order) | 15 | — |
| Anytime | `anytime` | agree after three expectations | 46 | `anytime-projects-are-headers`, `anytime-project-heading-order`, `anytime-index-tie-uuid` |
| Upcoming | `upcoming` | **agree exactly** (scheduled rows, deadline-forecast rows and both repeating templates' projections, interleaved) | 6 | — |
| Someday | `someday` | **agree exactly** | 6 | — |
| Logbook | `logbook` | agree after one expectation | 8 | `logbook-logged-project-children` |
| Trash | `trash` | **agree exactly** | 8 | — |
| Tomorrow | — | census: 2 rows (a deadline-forecast row and a template projection) | 2 | — |
| Later Projects | — | census: 1 row (the repeating project template's projection) | 1 | — |

### 3.1 The four documented differences

1. **`anytime-projects-are-headers` — the AppleScript list is not the GUI's shape; our view is right.** `to dos of list "Anytime"` returns to-dos only, while `to dos of list "Today"` includes projects (the Today project and the repeating project instance both appear there). The GUI's Anytime draws each project as the header of its group; `things anytime` emits that header as a row of its own (`type 1`). The expectation sets project rows aside before comparing. Nothing to fix.
2. **`anytime-project-heading-order` — OUR VIEW IS WRONG.** Inside a project's group the app lists the project's own order: unheaded to-dos first, then each heading's to-dos, heading by heading. `things anytime` sorts a project's to-dos by raw `index` across headings. Golden seed, `LAB-PROJ-HEADINGS`: app `LAB-H-FLAT (unheaded, 0), LAB-H-A1 (Alpha, -609), LAB-H-A2 (Alpha, 0), LAB-H-B1 (Beta, 0)`; ours `LAB-H-A1, LAB-H-FLAT, LAB-H-A2, LAB-H-B1`. The expectation reproduces the app's rule on our rows, so the probe stays green and says on every run that our view still differs. Up-next owns the fix (not made here, per the brief).
3. **`anytime-index-tie-uuid` — OUR VIEW IS WRONG (its tie order is unspecified).** Three daily repeat instances share `index -940`. The app lists them in uuid order (`11NN…`, `QKbe…`, `RAAM…`) — the same `(index, uuid)` rule ORD-14 measured for the area sidebar. `things anytime` sorts on `index` alone, so a tie falls to SQLite's row order (here creation order: 07-03, 07-04, 07-05 instances). The expectation re-sorts only runs of rows that tie on `index` in the same container; a genuine order difference between rows that do not tie still fails (unit-tested). Up-next.
4. **`logbook-logged-project-children` — recorded as ours to reconcile; the GUI was not screen-checked.** `LAB-PROJ-COMPLETED` and its two to-dos were completed together. The app's Logbook list has the project and not the two to-dos; `things logbook` lists them as separate rows after the project. Things logs a completed project as one entry, so the most likely reading is that our view lists rows the GUI does not, but this campaign had no display to confirm it on. Up-next.

Everything else agreed with no expectation, including the parts most likely to drift: the Today comparator across three entry cohorts (07-03, 07-04, 07-05), a project and a repeat instance inside Today, This Evening after the Today section, the deadline-overdue row in Today, the three repeat instances in Today in cohort order, the repeating templates' projections in Upcoming, deadline-forecast rows interleaved with scheduled ones, area sections in Someday, and the Logbook's stop-date order.

The probe is cheap (about 10 s in a clone already booted for SIMFID) and serial. A mismatch no expectation names fails `simfid.sh -- --gate`, and so `lab:regress`. An `ours-wrong` expectation that stops firing — because the view was fixed — prints a note telling whoever fixed it to delete the expectation and its up-next item.

## 4. Things found in our CLI and recorded, not fixed (production write behaviour unchanged in this PR)

### 4.1 `todo move <inbox to-do> --to-area <area>` plans no placement, and its note says why wrongly

The landing predictor (`todoLandedRow` in `src/write/move.ts`) keeps the movee's `start = 0` for an area destination, but the app promotes a filed Inbox row to Anytime (`start 0 → 1`, both captures). So the planner classifies the landing as `"a direct-area to-do's scheduled bucket (app-default)"`, runs no placement, and reports `placementClass: app-default` with that note. The app's own re-entry happens to put the movee at the front of the area, which is where the implied `--first` would have put it, so the order came out right this time; with an explicit `--last` it would not. Up-next.

### 4.2 A bare `todo move … --to-heading <H>` never places the movee, and names the wrong remedy

For a heading destination the landing row carries the placeholder container `"landed-heading"`, and that placeholder is what reaches the heading reorder: `blocked … reorder request rejected: <movee> is not an open member of this scope` → the move reports `placementClass: app-default` with exit 0, and the note suggests `things config set allow-experimental true`, which is already on (the default). So the movee stays where the app's re-entry put it — LAST under the heading (§2.1) — although the verb's help says placement is guaranteed for "a heading's children" and a bare move implies `--first`. Up-next.

### 4.3 App observations (oddities §39, §40)

- `to dos of list "Anytime"` omits projects while `to dos of list "Today"` includes them (§3.1 item 1), and the AppleScript lists break `index` ties by uuid (§3.1 item 3). Oddities §39.
- The SOMEBACK leg's index lands after its own read-back: in `reorder-someday`, the CLI's verify observed the last-dispatched row at `-6871` (its value after the `when=anytime` leg, the front of Anytime at that moment), and the snapshot two seconds later read `-6000` (the front of Someday). Same values in all three clone runs. The final order was right, and the verify passed because both values sorted first. Oddities §40; up-next carries the question whether the bounce verify can read a row mid-flight in a column where the transient value would sort wrong.

## 5. What the brief had wrong

- *"Under the simulator, reorder takes the pre-3.23 native route"* — true of the bench, but not of SIMFID as it stood: SIMFID's replay config had `allowExperimental: false` and no `bounceEnabled`, and the config check runs before the simulator-fence shortcut in `nativeReorderAvailable`, so a SIMFID reorder would have taken no native route and been refused for the bounce too. It is true now that SIMFID runs the CLI's defaults, and the bounce-only scopes (`anytime`, heading) take the bounce on both sides.
- The four `todo.move` cases compare membership only, as the brief said, and they still do: each seeds a single to-do into a destination that holds no other row (the fixture database starts empty), where the new placement law deliberately changes nothing, so they keep matching their frozen simulator-anchored goldens. Order is what the ten new cases are for.
- *"29 of the 35 cases compare the simulator with itself"* — exact, and still 29 (now labelled); the 16 app-verified are the old 6 plus the 10 new order cases.

## 6. The gate on the final code

`npm run lab:regress` **GREEN**, exit 0, **1,897 s wall (31.6 min; 28.8 min before this leg)**, on golden-v6 / -v6h, every leg 0 alert beeps:

| leg | run id | result |
|---|---|---|
| u-suite | `u-20261130-234020` | 23/23 |
| a-suite | `a-20261130-234254` | 39/39 |
| x-suite | `x-20261130-234616` | 3/3 |
| o-suite | `o-20261130-234705` | 43/43 |
| r-suite | `r-20261130-235526` | 21/21 |
| e-suite | `e-20261130-235726` | 19/19 |
| p-suite | `p-20261130-235924` | 30/30 |
| s-suite | `s-20261201-000232` | 4/4 |
| rc-suite | `rc-20261201-000329` | 3/3 |
| write-layer e2e, direct arm | `things-run-e2e-direct-20261130-180429` | 133 steps, 0 failures |
| write-layer e2e, routed arm | `things-run-e2e-routed-20261130-180553` | 136 steps, 0 failures |
| routed GUI smoke (same guest) | `things-run-e2e-routed-20261130-180553` | 50 steps, 0 failures, 123 s |
| **SIMFID clone drive (new)** | `simfid-clone-20261130-180927` / comparator `simfid-20261201-001156` | **45 cases: 35 MATCH · 10 TOLERATED · 0 DIVERGENT · 0 replay-error; 16 app-verified, 29 simulator-anchored**; all 16 fresh captures byte-identical to the checked-in app goldens |
| **view parity (new, same guest)** | `simfid-clone-20261130-180927` | **9/9 lists agree** (7 read verbs, 2 census) |

The new leg costs about 2.5 minutes (one clone boot, the 16-case drive, ~10 s of view parity). `tart list` afterwards: the six goldens, all stopped.

## 7. Evidence

Clone runs (artifacts in this campaign's gitignored `lab/artifacts/`, which do not outlive the worktree — every row and value a later reader needs is quoted above): `simfid-clone-20261130-171535` (first manifest; discovery), `simfid-clone-20261130-172909` (final manifest; the 16 `app-captured` goldens are frozen from it), `simfid-clone-20261130-173613` (gate validation: all 16 fresh captures byte-identical to the frozen ones, view parity 9 of 9), `simfid-clone-20261130-180927` (inside the closing `lab:regress`: the same). The pre-fix comparison (4 DIVERGENT + 1 replay error) is the same capture compared with `origin/main`'s `simulator.ts`. The checked-in app goldens themselves are the durable capture record: `lab/simfid/app-golden/move-order-*.json` and `reorder-*.json` carry each case's normalized delta and its before/after order projections.
