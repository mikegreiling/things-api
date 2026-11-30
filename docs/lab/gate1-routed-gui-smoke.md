# GATE1 — every GUI-driven operation in the release gate

**Probed under: `things-lab-golden-v6h` · Things 3.25 (build 32500008) · DB v30, with classification cells on `things-lab-golden-v5h` · Things 3.24 (build 32400006) · DB v29 · macOS 15.7.7 guests · guest clock pinned 2026-07-05 12:00, never rolled.** Every run is ROUTED: helpers installed and granted in the guest, `helpers-enabled true`, every AppleScript/GUI hop brokered by the deputy (HELPGST1), normal CLI syntax, synthetic fixtures only (`E2E-ROUTED-*`, `X1-*`, `Y-*`, `Z-*`, `FM5-*`, `FM6-*`, `V5-*`). The `rc-suite` and a-suite A10 work ran on `things-lab-golden-v6` (direct). Every clone destroyed. Date: 2026-11-30.

## 0. Verdict

The routed GUI smoke that `npm run lab:regress` runs at the end of its routed arm ([`lab/guest/routed-gui-smoke.sh`](../../lab/guest/routed-gui-smoke.sh)) now drives **every GUI-driven operation**, through the deputy, with a database check per step. It grew from 13 steps to 50.

| run | smoke | result | guest wall time |
|---|---|---|---|
| before (origin/main smoke, current dist, a used routed clone) | 13 steps | green | 23 s |
| after, first run (`things-run-e2e-routed-20261130-161605`, fresh golden-v6h clone, `--gui-only`) | 50 steps | **green, 0 failures, 0 beeps, 0 deputy refusals** | 121 s |
| after, pre-fix dist (`things-run-e2e-routed-20261130-161923`, `--dist` built with origin/main's `ui-rawax-exec.ts`) | 50 steps | **red, 4 failures** — exactly the steps the fix below is for | 125 s |
| after, inside the final `lab:regress` (`things-run-e2e-routed-20261130-165224`, after the 136-step e2e in the same guest) | 50 steps | **green, 0 failures, 0 beeps, 0 deputy refusals** | 124 s |

It found one shipped bug, fixed here (§2.1), and two contract defects that are recorded and left out of the gate (§3.2, §3.3).

## 1. The inventory — every GUI-driven operation × what the gate asserts

`UI_DRIVE_OPS` (`src/write/operations.ts`) has 15 members; `reorder` has a GUI vector of its own (the arrow chords), which is the primary route for four scopes once `ui.enabled` is on (`src/write/reorder.ts`, `chordOrBounce` / `resolveStrategy`). Every row below is driven by the smoke on every gate. The oracle is always an independent read of the guest's database (`sqlite3` read-only; rules decoded with Python's `plistlib`, never with this package's decoder).

| operation | step(s) | what is asserted |
|---|---|---|
| `todo.add-repeating` (composite) | 2 | one new template; decoded rule `weekly 1 fixed`; cursor = the requested 2026-07-10 |
| `todo.pause-repeat` / `resume-repeat` | 3, 4 | `rt1_instanceCreationPaused` 1, then 0, back to back |
| `project.make-repeating` | 7 | decoded rule `weekly 1 fixed`; the original project is in the Trash |
| `project.pause-repeat` / `resume-repeat` | 8, 9 | paused 1, then 0 |
| `project.reschedule-repeat` | 10, 11 | decoded rule `weekly 2 fixed` (tightened: it used to assert only "the bytes changed"), then across a frequency change `monthly 1 fixed`, same template uuid |
| `project.move-heading-to-project` | 14 | heading's `project` = destination; its to-do followed; no project created by the picker |
| `todo.make-repeating` (standalone) | 16, 18, 20, 22 | one per quadrant (§4): the trace shows the quadrant asked for; decoded rule (daily 3, weekly 2, weekly 1, daily 2); the seed in the Trash; for the dated seeds the cursor is the seed's date. Two seeds are unscheduled Inbox rows (GV6 §5.2's failing shape) |
| `todo.reschedule-repeat` (dialog) | 23 | daily 3 → decoded `weekly 2 fixed` in place (a frequency change, §2.1) |
| `things undo` of a reschedule | 24 | re-drives the dialog with the captured rule: decoded `daily 3 fixed` again |
| `todo.create-next-copy` via `todo complete` on a series | 25 | the series had 0 occurrences; exactly 1 minted, dated the old cursor, `status` 3; cursor +7 days; template open, rule unchanged |
| … via `todo cancel` on a series | 26 | exactly 1 more minted, dated the new cursor, `status` 2; cursor +7 days |
| … via `todo update --exception --when 2026-07-30` | 27 | exactly 1 more minted, open, `startDate` 2026-07-30 (a non-slot day); cursor skipped that slot; rule unchanged |
| `todo.convert-to-project` | 29 | the fixture started as a to-do; a project with its title exists and kept its notes; no untrashed to-do with the old uuid |
| `project.promote-heading` | 30 | the MIDDLE heading of three: a project with its title exists; the heading row is gone; its to-do is in the new project with no heading, untrashed; the other headings' to-dos did not move; the parent keeps H1 H3 |
| `project.dissolve-heading` | 31 | the FIRST heading (§3.2): the heading row is gone; its to-do is a direct project child, untrashed; the next heading's to-do did not move; H2 H3 remain in order |
| `project.move-heading` (chords) | 32 | headings start H1 H2 H3; after `H3 --first` the full order is H3 H1 H2; the moved heading's to-do is still under it |
| `area.reorder` (sidebar drag) | 34 | the new area starts last; the FULL `TMArea` order afterwards is the new area followed by the previous order unchanged |
| `project.add-repeating` (composite) | 35 | decoded `monthly 1 fixed`; cursor 2026-07-10; in the requested area; its child to-do is in the template |
| `reorder` — chord, `today` | 36–37 | three fixtures; target = the REVERSE of their starting order; the starting column differs from the expected one; the result reports `placement.vector = ui` (the chord ran, not the bounce fallback); the FULL Today column, read with the app's Today comparator, equals the expected order (the named block at the earliest named slot, every other row in place) |
| `reorder` — chord, `evening` | 38–39 | same, on the live This Evening section |
| `reorder` — chord, `anytime` | 40–41 | same, on the loose area-less Anytime column (`index` axis) |
| `reorder` — chord, `area-someday` | 42–44 | same, on one area's Someday column |
| `rescue status` / `dismiss` / `relaunch` | 45–50 | with a Repeat dialog stranded by a System Events click (fixture): status sees it, dismiss reports `dismissed`, status is clear afterwards and the dialog changed nothing; relaunch leaves Things running under a new pid |

Plus, as before: the deputy refused no script (`rejected-script` count since the run's log mark), and the beep sentinel reads 0 alert beeps across all 52 marks.

**What the audit in the brief missed, and is now driven:** `things undo` of a rule change (it re-drives the Repeat dialog — the undo planner's inverse for `*.reschedule-repeat`), `project reschedule-repeat` across a frequency change (the same rebuild as §2.1), and the `rescue` verbs (`dismiss` presses a dialog's Cancel; `relaunch` force-quits and restarts the app). `reorder`'s chord vector was in the audit; `area.reorder` reached through `things reorder` is the same op as `things area reorder` and is not driven twice. `todo.create-next-copy` has no verb of its own and is driven only through the three composites.

## 2. Failures found, and what was done

### 2.1 `reschedule-repeat` across a frequency change refused on every routed host — FIXED

**Symptom.** On a to-do template, `todo reschedule-repeat --frequency daily --interval 3` from a weekly rule refused with *"ui drive stopped at "interval = 3" (refused to type "3": the field did not take keyboard focus …)"*, nothing changed. It also broke `things undo` of any reschedule that had changed the frequency. Same-frequency changes (every week → every 2 weeks, the only shape any gate or certification cell had used) were fine.

**Not the fixture.** One to-do template, twelve reschedules in a row on golden-v6h through the raw-AX transport (the default), each result decoded from the database:

```
weekly→daily 3   REFUSED     weekly→weekly 2  ok          weekly→daily 3   REFUSED
weekly→daily 2   REFUSED     weekly→monthly 2 ok          monthly→weekly 3 REFUSED
monthly→weekly 1 REFUSED     monthly→daily 4  REFUSED     weekly→daily 2   REFUSED
weekly→weekly 2  ok          weekly→yearly 1  ok          yearly→daily 5   ok
```

Seven of twelve refused, and every refusal was weekly → daily (4 of 4), monthly → weekly (2 of 2) or monthly → daily (1 of 1). Four transitions in between with `THINGS_API_REPEAT_RAWAX=0` (the AppleScript transport) — monthly → weekly 3, weekly → daily 3, daily → monthly 1, monthly → weekly 1, three of them the very directions the raw transport refused — landed 4 of 4.

**Diagnosis.** The trace of a refusal: `select-popup` ok (235 ms), `settle-group` ok (131 ms — two agreeing reads of the cadence group), `type-into` refused after 1,411 ms of focus attempts. The raw transport resolved the interval field ONCE, before its retry loop. After a frequency change the app rebuilds the cadence group a beat AFTER it has stopped moving, so the settle's two agreeing reads were of the pre-rebuild group and the element the loop kept asking to focus was dead (oddities §38). The AppleScript transport re-resolves its path on every statement, which is why it never saw this. On 3.24 the same race also showed its other face: the field lookup caught the group mid-rebuild with no numeric field at all (*"carries neither an "Every" nor an "Ends:" label and offers 0 numeric field(s)"*), after the first fix attempt.

**Fix** (`src/write/vectors/ui-rawax-exec.ts`, `opTypeInto`): the field is looked up again on every attempt, and a lookup that finds no field waits for one (≤ 2 s, 100 ms polls) before its own refusal stands — the observable is the field itself (RDLAT2's settle law), not a longer sleep. Nothing is typed without proven focus, unchanged; the pre-commit audit still re-reads every control. Unit lock: `test/unit/ui-rawax.test.ts` ("re-resolves the field on every attempt and waits for it to exist").

**Re-driven in the guest** (`freqmatrix.sh`, scratch): one to-do template and one project template per version, seven transitions each (→ daily 3, weekly 2, monthly 2, weekly 1, daily 2, yearly 1, weekly 3), five reps, every result decoded from the database:

| run | Things | result |
|---|---|---|
| FM6 | 3.25 (golden-v6h) | **70 of 70** |
| FM5 | 3.24 (golden-v5h) | **70 of 70** |

The same 3.24 clone, with the original code and the fix interleaved on one template (4 transitions × 3 rounds each): original 7 of 12, fixed 11 of 12 with the one-line first fix (the mid-rebuild case above, which the final fix covers). So this is not a 3.25 change: 3.24 refuses the same way, intermittently. The pre-fix dist goes red in the new smoke at steps 11 (project weekly → monthly) and 24 (the undo, weekly → daily); step 23 happened to land in that run, which is the intermittency.

### 2.2 Nothing else refused

Every other operation landed first time on 3.25, including the two the GV6 sweep had seen refuse: the unscheduled Inbox seed (fixed by the shape manifest in #762) and everything UIFIX1 repaired.

## 3. Known failures and contract defects — left out of the gate

The smoke harness has no expected-fail mechanism, so per the brief these stay OUT of the gate and are recorded with evidence and an open item in [up-next](../up-next.md).

### 3.1 (none in the gate)

Every step in the smoke is expected to pass. No step is skipped or marked known-failing.

### 3.2 `project dissolve-heading` of a non-first heading files its to-dos under the heading above

Fixture: one project with headings H1, H2, H3, one to-do each. Dissolving H2 (golden-v6h):

```
Y-DS-H2-C   project=NULL  heading=Y-DS-H1  trashed=0  index=1000   <- appended under H1, not a direct child
Y-DS-H1-C   project=NULL  heading=Y-DS-H1  trashed=0  index=0
```

Dissolving H3 then H1 of another such project: H3's to-do went under H2; H1's to-do became a direct project child (`project` = the project, `heading` NULL). On golden-v5h (3.24) dissolving H2 also put its to-do under H1. So it is not a 3.25 change. The op's help text, the capability matrix and DISS1 say the to-dos "become direct children of the project"; every earlier measurement (DISS1, CERTSWEEP1 §6.1, GV6 cell 4c) dissolved a project's only or first heading, where that is true. The op's verify checks only that the heading is gone, so it reports success either way. Nothing is lost or trashed, and it is what the app's own `…` ▸ Delete does. Whether to correct the contract or re-home the to-dos is a decision (up-next). The gate dissolves the FIRST heading, where the documented contract holds, and asserts it in full.

### 3.3 `project make-repeating --after-completion` with a future seed date always reports a mismatch — the UIFIX1 sighting explained

UIFIX1 §4 saw this once and recorded "two untrashed templates of the same title". Reproduced 3 of 3 on golden-v6h and 1 of 1 on golden-v5h: an area project dated 2026-07-10, `--frequency weekly --interval 2 --after-completion`, exit 3 `verify-failed:mismatch` — *"its first occurrence landed on 2026-07-05, not the requested 2026-07-10"*. The rows after one run:

```
BRbM…  type=1 trashed=0 start=1 startDate=2026-07-05 rt1_repeatingTemplate=AN1k…  rule=none   <- the disposable clone, relinked as the first occurrence and re-dated to today
2MeE…  type=1 trashed=1 start=2 startDate=2026-07-10                             rule=none   <- the original, in the Trash
AN1k…  type=1 trashed=0 start=2                                                  rule=yes    <- the template
```

So there is ONE template; the second untrashed same-title project is the series' first occurrence. The drive itself is clean (trace: after completion → read pre-fill → unit week (pre-filled) → interval 2 → audit → OK; no `Next:` step), and the series lands with the requested rule. What fails is the composite's post-drive check (`firstOccurrenceHonored`, after-completion oracle = the instance's start date): the app re-dates a PROJECT's relinked occurrence to today, so a future seed date cannot be honored, and the command exits 3 after a successful create with nothing rolled back. A to-do keeps its seed's date (PROVREM1), which is why only projects show it. Out of the gate; the decision (refuse a future date up front, or accept and disclose) is in up-next.

## 4. The optional-machinery quadrants (AGENTS.md release gate (c))

One representative Repeat-dialog drive per quadrant, `todo make-repeating`, each proven from its OWN trace (`phase:"ui-observer"` `armed`; `ui-rawax` `verify-prefill` or `ui-prefill` `verify`) — DEFAULTS3's rule that a switch is only one of the reasons machinery is absent:

| step | observer | prefill | seed | rule | trace |
|---|---|---|---|---|---|
| 16 | on (default) | on (default) | dated 2026-07-10 | daily 3 | observer=1 prefill=1 |
| 18 | on | **off** (`THINGS_API_PREFILL=0`) | unscheduled Inbox | weekly 2 | observer=1 prefill=0 |
| 20 | **off** (`THINGS_API_AX_OBSERVER=0`) | on | dated 2026-07-12 | weekly 1 | observer=0 prefill=1 |
| 22 | off | off | unscheduled Inbox | daily 2 | observer=0 prefill=0 |

The prefill-on quadrants use dated seeds because prefill only engages where the seed's shape makes the dialog's defaults provable (DEFAULTS2); an unscheduled seed in a prefill-on quadrant would read `prefill=0` for a reason that is not the switch. Every other drive in the smoke runs the routed host's default quadrant (observer on — deputy-hosted — and prefill on). This is one drive per quadrant, not a certification of every drive in every quadrant: a batch that changes a drive still owes that drive's own quadrant cells (release checklist (c)).

## 5. In-scope housekeeping

- **`rc-suite` joins `lab:regress`.** Run alone first on golden-v6 (`rc-20261130-215521`): RC01, RC02, RC03 all `supported`, tier 0, 0 beeps, 46 s. Added after the eight suites in `lab/scripts/regress.sh`; it holds the only probes for the clear-reminder bounce fallback.
- **a-suite A10 locked to golden-v6's counts.** Its seven checks only matched `^\d+`. Two banked golden-v6 runs (`a-20261124-172517`, `a-20261124-204535`) read Inbox 2, Today 8, Anytime 17, Someday 1, Upcoming 4, Logbook 4, Trash 2 identically; the checks now match exactly those (`^2$` … `^2$`). A10 runs first in the suite, on the pristine golden.
- **Stale statements refreshed:** [suite-audit.md](../reference/suite-audit.md) (the 27/34 header, the "golden has no Accessibility grant" paragraph, `area.reorder-sidebar` → `area.reorder`), [release-checklist.md](../reference/release-checklist.md) (the same stale claim, eight → nine suites), [things-update-runbook.md](things-update-runbook.md) (3.25 is certified; the verified pipeline catches a silent change only in a field the verify reads; a recertification step saying the routed GUI smoke drives every GUI operation), and AGENTS.md's gate condition (a).

## 6. The gate on the final code

`npm run lab:regress` **GREEN**, exit 0, 1,727 s wall (28.8 min), on golden-v6 / -v6h, every leg 0 alert beeps:

| leg | run id | result |
|---|---|---|
| u-suite | `u-20261130-222704` | 23/23 |
| a-suite | `a-20261130-222935` | 39/39 (A10 now on locked counts) |
| x-suite | `x-20261130-223256` | 3/3 |
| o-suite | `o-20261130-223341` | 43/43 |
| r-suite | `r-20261130-224159` | 21/21 |
| e-suite | `e-20261130-224402` | 19/19 |
| p-suite | `p-20261130-224558` | 30/30 |
| s-suite | `s-20261130-224914` | 4/4 (2 interactive probes skipped, as always) |
| rc-suite (new in the gate) | `rc-20261130-225008` | 3/3 |
| write-layer e2e, direct arm | `things-run-e2e-direct-20261130-165056` | 133 steps, 0 failures |
| write-layer e2e, routed arm | `things-run-e2e-routed-20261130-165224` | 136 steps, 0 failures |
| routed GUI smoke (same guest) | `things-run-e2e-routed-20261130-165224` | 50 steps, 0 failures, 124 s |

Added gate time: the GUI smoke went from ~23 s to ~2 min, and `rc-suite` adds ~50 s, so about 2.5 minutes on a ~29-minute gate. `tart list` afterwards: the six goldens, all stopped.

## 7. Evidence

The run artifacts (transcripts, deputy logs, audit trails, traces) were written to the campaign worktree's gitignored `lab/artifacts/` — `things-run-e2e-routed-20261130-161605/` (the first green 50-step run), `things-run-e2e-routed-20261130-161923/` (the pre-fix dist, red), `rc-20261130-215521/` — and do not outlive it. Per the harness's durable-artifact rule, everything a later reader needs is quoted in this document: the transition tables, the trace lines behind the diagnosis, the row dumps behind §3, and the step inventory. The scratch drivers (`explore*.sh`, `freqmatrix.sh`, `v5probe.sh`) were throwaway; each measurement they produced is reproduced above with its fixture and version.
