# Things 3 automation-surface craft — the engineering-appreciation catalog

The flattering twin of [things-app-oddities.md](things-app-oddities.md). Where the oddities doc is the report-ready bug list, this is the log of the genuinely **clever** engineering we found while probing the same surfaces — designs that handle a novel problem so cleanly most users would never notice there was a problem to handle, and the interesting edge cases this project routed through as a result. Every entry carries the same probe id / evidence pointer discipline as the oddities doc, so a note of appreciation to Cultured Code (or a design review of our own reader) can cite it precisely. This is craft, not bugs — anything that misbehaves belongs next door.

**Maintenance rule (part of every change):** record each newly discovered piece of app craft THE MOMENT it is found, with probe evidence — exactly as the oddities doc records each newly discovered bug/quirk.

**Environment / provenance.** Findings span two golden pins: the 3.22.11 campaigns (golden `things-lab-golden-v1`, probed 2026-07) and the 3.22.12 campaigns (golden `things-lab-golden-v2`, build 32212016, probed 2026-08-05). Each entry names its own version where it matters. Probe evidence is version-stamped and immutable per the [harness version-stamping policy](lab/harness.md); confirmations under a later golden live in the [assumption register](reference/assumption-register.md), never by editing the campaign docs. Companions: the [capability matrix](capability-matrix.md), the [reference compendium](reference/README.md), and [reference/timezones.md](reference/timezones.md) (the consolidated timezone-behavior map, most of whose entries are craft).

---

## 1. Derivation over storage — the render-time projection discipline

The load-bearing design choice, from which most of the rest follows: Things stores as little derived state as it can, and computes lists at **render time from the device wall-clock**. A day rollover, a timezone change, a completed-item sweep — none of them mutate a `TMTask` row. Whole categories of stale-state bugs are structurally impossible because there is no stored state to go stale.

### 1a. Logbook membership is a pure projection — no per-row "logged" bit

An item is *logged* (out of its live list, into the Logbook) when `status IN (2,3) AND stopDate ≤ boundary`, where `boundary = max(interval edge, manualLogDate)` from the `TMSettings` singleton. There is **no per-row swept flag**, and `log completed now` (the manual sweep) advances only `manualLogDate` — it **mutates zero task rows**. The elegance shows up in the corner cases:

- An item's `index`, `startBucket`, `reminderTime`, and every other column **survive the whole complete → sweep → reactivate cycle untouched**, because the sweep never wrote them in the first place — reopening a swept item drops it back into its live list in its original position with no repair pass needed.
- The same purity is what lets a single-app timezone shift stand in for a second synced device (§4): a rollover relaunch mutates only one opaque `TMMetaItem` day-cursor blob and **zero `TMTask` rows** (TIMEZ Z-ROLL-c).

Evidence: [reference/timezones.md](reference/timezones.md) §1 + [reference/glossary.md](reference/glossary.md) (log-boundary); plog1/A28/LOGNOW ([lab/plog1-research.md](lab/plog1-research.md)); HEADSORT/LOGSORT reopen-in-place observations ([lab/headsort-heading-lifecycle-reorder.md](lab/headsort-heading-lifecycle-reorder.md), [lab/logsort-logged-child-reorder.md](lab/logsort-logged-child-reorder.md)). Implementation mirror: [src/read/log-boundary.ts](../src/read/log-boundary.ts). (The one place the projection design bites — a stranded open child riding a logged project into the Logbook because the sweep can't reconcile it — is the oddities §6¾ report item; the projection is the *reason* no reconciliation pass exists to save it, which is itself the honest design trade-off.)

### 1b. Logbook day-grouping is viewer-local and render-time

The Logbook groups completed items by the local day of their `stopDate` UTC epoch, **computed in the viewer's current zone**. Two items completed at the same fixed instant group under "Today" in New York *and* under "Today" in Kiritimati (an 18-hour-ahead reinterpretation) — the `stopDate` bytes are byte-identical across every zone; only the bucketing moves. Because the day label is derived at render, never stored, the same synced instant labels itself correctly in every timezone with no per-device fix-up. [CERTIFIED byte+GUI]. Evidence: [reference/timezones.md](reference/timezones.md) §2, [lab/timez-evening-and-zones.md](lab/timez-evening-and-zones.md) Z-LOGVIEW (Things 3.22.12, golden-v2).

### 1c. Today-order reference-date cohorts — 18 months of coexisting cohorts, no launch normalization

Today's manual order is a two-level sort: `COALESCE(todayIndexReferenceDate, startDate, deadline) DESC, todayIndex ASC, uuid ASC` — items cluster into **entry-date cohorts** (the day each item entered Today), newest cohort on top, hand-ordered within a cohort. The craft is what the app *declines* to do: it **never normalizes `todayIndexReferenceDate` at launch**. A production library carries reference dates spanning **18 months** of coexisting cohorts, and the comparator still produces a stable, correct order over all of them — no migration, no daily rewrite, no "renumber Today" pass that would churn sync. (This is exactly the fact that broke our own naïve `(startBucket, todayIndex)` comparator until we matched the app's cohort model; live reconciliation then landed 393 = 393 exactly.) Evidence: [lab/today-order-research.md](lab/today-order-research.md); [atlas/schema-v26.md](atlas/schema-v26.md) (Today row); refined by [lab/banner1-research.md](lab/banner1-research.md) L5 (the stamp is the deadline/entry date, written at creation, invariant to a late first launch). Things 3.22.11, golden-v1.

### 1d. Evening is a date-anchored sub-placement of Today, so stale evening flags cannot present

"This Evening" (`startBucket=1`) is **inseparably bound to `startDate == the device's current local day`** on every surface — evening is a sub-placement of *Today*, and Today is always the wall-clock day. An evening item whose day has passed does not linger as a stale evening entry: it **rolls back into flat Today** (no "This Evening" section), and a future-dated evening item pins into Today/Anytime a day early rather than waiting in Upcoming. The design consequence is that an evening flag can never accumulate as a wrong-day artifact in the *presentation* — the render always re-derives placement against today. (The underlying `startBucket=1` byte is left in place when the day goes stale rather than cleared — see oddities §9n — but the render-time anchoring means it never *shows* as evening on the wrong day; the honest cost is that a reader keying on the raw column must suppress it exactly as the GUI does.) The same invariant is why no headless surface can write a dated-evening row (`startBucket=1` with a non-today `startDate`) — evening and a non-today date are mutually exclusive by construction (TIMEZ-NODATE). Evidence: [atlas/schema-v26.md](atlas/schema-v26.md) (`startBucket`, "This Evening expires daily"); [reference/timezones.md](reference/timezones.md) §4/§5, [lab/timez-evening-and-zones.md](lab/timez-evening-and-zones.md) Z-ROLL / TIMEZ-NODATE (Things 3.22.12, golden-v2); oddities §9n; [lab/stev1-stale-evening.md](lab/stev1-stale-evening.md) (Things 3.23, golden-v4 — the render is now measured in the AX tree: the stale rows draw at the bottom of Today proper, ABOVE the "This Evening" header, which still appears for the live ones, and the row is byte-identical across a rollover, a view visit, a select-and-scroll and two relaunches — the app re-derives placement rather than migrating data, every single time).

### 1d. Reminder liveness is ONE law, applied identically at read AND write time

The §9n stale-reminder rule (oddities §9n) has a flattering twin. A reminder renders (its bell + When-popover row) **only while `startDate ≥ today`**; once `startDate` goes strictly past, the app hides the bell but never *passively* clears the byte — pure render-time projection, again (§1). The craft is that the app applies the **same liveness predicate at WRITE time**: rescheduling a to-do carries its reminder forward **iff it was live**, and drops it if it was already stale — uniformly across URL, AppleScript, and the GUI's own When picker. So a reschedule cleanly garbage-collects exactly the dead reminders (the ones the GUI has already hidden) and preserves exactly the live ones the user can still see, with **no revival on any surface** and **no destroy of a live reminder** on a bare reschedule. It is visible right in the When popover: a stale reminder shows the empty **"+ Add Reminder"** affordance (so a committed reschedule writes no reminder → byte cleared), a live one shows the existing **"🔔 Reminder 6:00 PM ✕"** row (carried forward). The GUI is the canonical reference here and the two headless surfaces match it byte-for-byte — read-time and write-time liveness are the same law, which is exactly why this project can gate both its reader and its reschedule ops on the one `reminderIsLive(startDate, today)` predicate ([src/read/stage.ts](../src/read/stage.ts), consulted by [src/write/commands.ts](../src/write/commands.ts) `effectiveReminder`). [CERTIFIED byte+GUI]. Evidence: [lab/remrev-stale-reminder-reschedule.md](lab/remrev-stale-reminder-reschedule.md) (REMREV, Things 3.22.12, golden-v2); the passive-hide half is [lab/sit3-arrival-evening-lists.md](lab/sit3-arrival-evening-lists.md) REMSTALE + oddities §9n.

### 1e. A repeating series carries no cached container — the spawner reads the template's at MINT time

A template is a factory, so the interesting question about moving one is not "did the FK change?" but "where do its future products land?". Things answers it the cheapest correct way: **nothing about the container is copied into the rule or cached on the series** — the spawner reads the template row's `project`/`area` at the moment it mints, so moving a template between containers is fully forward-effective with no repair pass and no rule rewrite. Measured on BOTH minting paths against the same fixture shape: rolling the clock onto two missed daily slots inserted both occurrences straight into the new project, and the `Create Next Copy` gesture minted its occurrence there too, in each case with the template's `rt1_recurrenceRule` byte-identical by sha256 and only the ordinary cursor advance beside it (TMOV1 §6.2). The whole delta of the move itself is three fields — the template's container FK, its `userModificationDate`, and the two containers' cached leaf counts.

The corollary is the honest one and Things does not pretend otherwise: an occurrence that has ALREADY been materialized is an ordinary row with its own container, so it stays where it was and the series shows up in two places for a while. That is the same thing the GUI does, and it is the right trade — the alternative is a cascade that rewrites rows the user may have deliberately filed elsewhere. It is simply invisible from the move's own result, which is why ours discloses it. Evidence: [lab/tmov1-template-container-move.md](lab/tmov1-template-container-move.md) §6.

---

## 2. Guard rails that keep history from corrupting

The flip side of the projection design: where a derived boundary *could* be rewound by a setting or a clock, the app pins it at the moment of change so history cannot retroactively move.

### 2a. The settings-flip stamp guard — no preference change can rewind the Logbook boundary

The Logbook boundary is `max(interval edge, manualLogDate)`. The trap this avoids: flipping "Move completed items to Logbook" between Immediately / Daily / Manually could, naïvely, move the boundary *backward* and dump years of logged history back into the live lists. It cannot, because switching the setting **stamps `manualLogDate` at flip time** — the `max()` floor ratchets forward and never rewinds. A user toggling the preference sees no retroactive resurrection of old completed items. [CERTIFIED]. Evidence: [reference/timezones.md](reference/timezones.md) §1 (settings-flip stamp guard); observed during the HEADSORT/LOGSORT AX flips ([lab/headsort-heading-lifecycle-reorder.md](lab/headsort-heading-lifecycle-reorder.md), [lab/logsort-logged-child-reorder.md](lab/logsort-logged-child-reorder.md)). (One transition — Daily→Manually — is the single [UNPROBED] corner, flagged in timezones §1.)

### 2b. Cursor-keyed repeat materialization — a device ahead in time/zone never spawns a duplicate

When a device's effective "today" runs ahead (a pinned-ahead timezone, a fast clock, or a manual time-travel), the repeat engine materializes the next instance early **and advances the template's next-instance cursor and instance counter past that day**. The cleverness is the dedupe: when other devices — or the real day — later reach that date, the engine **dedupes on the advanced cursor** rather than re-materializing, so **no duplicate instance is ever created**. The cursor is a stored row value that Cloud sync replicates, so the guarantee holds across devices, not just within one. This is quiet multi-device timezone safety: the price is one instance pulled permanently forward (it is not rolled back when the clock reverses — oddities §9x), but never a double. Evidence: [lab/timez2-pinned-zone-workaround.md](lab/timez2-pinned-zone-workaround.md) T2-DEDUPE / T2-SIDEFX (Things 3.22.12, golden-v2); [reference/timezones.md](reference/timezones.md) §7 (bill #2), §8; oddities §9x.

### 2c. Deadline-nag suppression stores the *dismissed deadline*, so it re-arms if the deadline moves

Dismissing an overdue-deadline nag does not set a boolean "dismissed" flag — it stores the **dismissed deadline value** in `deadlineSuppressionDate`, and Today-membership suppression requires `deadlineSuppressionDate IS NULL OR < deadline`. The consequence is self-correcting: if the user later pushes the deadline *further out*, the stored suppression date is now `< deadline`, so the nag **re-arms automatically** — no separate "un-dismiss" step, and no way for a dismissal to silently swallow a genuinely new deadline. (In a live library all 12 deadline items absent from Today carried `deadlineSuppressionDate = deadline` exactly — the model closed the "deadline alone should pull into Today" reconciliation to 393 = 393.) Evidence: [atlas/schema-v26.md](atlas/schema-v26.md) (Today row: "stores the dismissed deadline; suppression requires `>= deadline`"); [lab/today-order-research.md](lab/today-order-research.md) (F-DL suppression: "a later deadline re-arms the nag"); oddities §8e (the dismissal is itself a reschedule side-effect, not a button). Things 3.22.11, golden-v1.

### 2d. Making an item repeat preserves the source in place whenever it holds finished work — a terminal element flips destruction to preservation

`make-repeating` normally *replaces* the source (hard-delete the old row, mint a fresh template + instance — identity replacement, §8g). But the app quietly makes an exception whenever the source carries **finished work**: if the subtree contains a **terminal element** — a completed/canceled child, or a **checked (completed) checklist item** anywhere — the source row is instead **kept and relinked in place as the current-occurrence instance** (only the template is minted fresh), so the completed history rides along on a surviving row rather than being destroyed. It generalizes cleanly across granularity — a checked checklist item counts the same as a completed child, and it preserves even alongside open siblings — unifying with the two structural preserve triggers (a to-do deadline; a project's nested repeater). The design intent is coherent: don't throw away a row that records something the user actually finished. Evidence: [lab/srcfate-reconciliation-sweep.md](lab/srcfate-reconciliation-sweep.md) (SF matrix, 14 cells 2/2; `replacedUuid=null` on every preserve); reconciles [lab/rsim-results.md](lab/rsim-results.md) §RSIM-R/T/U. Things 3.22.12, golden-v2.

### 2e. Convert-to-Project is lossless — checklist items become real sub-to-dos, notes ride along

Converting a to-do into a project doesn't discard the to-do's checklist (which a project can't hold) — it **promotes each checklist item into a real child to-do** of the new project, in order, and carries the notes across. Nothing the user typed is dropped in the transform; a flat checklist becomes a structured project the moment it outgrows a single to-do. (The row itself is an identity replacement — new project uuid, conversion-wall-clock creationDate — so external references to the old to-do dangle, the one caveat.) Evidence: [lab/srcfate-reconciliation-sweep.md](lab/srcfate-reconciliation-sweep.md) (CVT: 2 checklist items → 2 child to-dos, `TMChecklistItem` consumed, notes preserved). Things 3.22.12, golden-v2.

### 2f. Undo restores the record, not just the effect — so an undone edit leaves no trace on the changes timeline

`userModificationDate` is the key the app's own *changes* ordering and every third-party "what moved recently" query sort on. An undo has a choice about it, and the lazy answer is defensible: reverse the fields, stamp `umd = now`, and let the undo appear in history as its own event. Things takes the other one. Measured on ordinary to-dos, on two structurally different edit classes:

```
complete (checkbox click), then ⌘Z
  status    0 -> 3 -> 0
  stopDate  NULL -> 1783253395.11078 -> NULL
  umd       1783253326.578821 -> 1783253395.111023 -> 1783253326.578821

Edit ▸ Delete (move to trash), then ⌘Z
  trashed   0 -> 1 -> 0
  umd       1783253900.707706 -> 1783253967.728970 -> 1783253900.707706
```

The value that comes back is the **stored float, digit for digit** — not `floor()` of it, not a value a second away — and both are durable across a relaunch, netting to *no field changed on any surviving row* against the pre-gesture snapshot. The app is not computing a compensating edit; it is putting the row back. §6j found the same thing on a repeat template (where it also restored the recurrence blob's original bytes); this is the general case, on the rows a user actually touches.

What that buys the user is subtle and worth naming: an accidental completion, undone, does not push the item to the top of everything that sorts by recency, and does not queue a spurious change for the sync layer to carry to every other device. The undo is invisible *downstream*, which is exactly what "that didn't happen" ought to mean.

It is also the behavior our own `--preserve-modified` undo mirrors, which is the reason to have measured it: the flag's whole purpose is a write that stays off that timeline, and the symmetric restore on undo is not a convenience we invented — it is what the app does to itself. The one difference is resolution, and it falls on the safe side: our restore goes through AppleScript `set modification date`, whose `date` type has no sub-second, so we land on `floor(umd0)` — always ≤ the app's value, the direction that keeps a restored row from re-surfacing in a `changes --since` query.

Evidence: [lab/umdz1-undo-umd.md](lab/umdz1-undo-umd.md) §2–§3 (and §1 for the bound: a URL-scheme write never enters this undo stack at all, so the parity has to be mirrored rather than delegated to). Things 3.23, golden-v4.

---

## 3. Cross-surface consistency and deep idempotency

Where a behavior is reachable from several surfaces (GUI, URL scheme, AppleScript, Shortcuts), the app is often more internally consistent than its documentation would suggest.

### 3a. Resolution-kind flips preserve `stopDate` on every surface, and re-resolving is a true no-op

Flipping an item between completed and canceled — in either direction, on a to-do or a project — **preserves `stopDate` byte-identically** on *every* write surface: URL `update`/`update-project`, AppleScript `set status`, and the GUI all behave identically (status changes, the completion instant is retained, `userModificationDate` bumps). Two further consistency properties make this deep rather than incidental: the flip is **sweep-invariant** (it behaves the same whether or not the item has crossed the Logbook boundary), and **re-resolving an already-resolved item is a true no-op — not even a `userModificationDate` bump.** So automation can re-assert a completion idempotently without generating a spurious sync delta, and the completion instant is never accidentally reset by a canceled↔completed correction. Evidence: [lab/backdt-project-backdating-and-flips.md](lab/backdt-project-backdating-and-flips.md) B-FLIP / B-FLIP2; [reference/README.md](reference/README.md) (BACKDT row: "Resolution FLIPs PRESERVE stopDate on every surface … re-complete = true no-op"). Things 3.22.12, golden-v2.

### 3b. `userModificationDate`-bump discipline — placement re-ranks stay silent, state changes bump

The app curates `userModificationDate` (`umd`) precisely enough to be usable as a sync-noise minimizer: a **pure placement re-rank** — a GUI drag within an Upcoming day-block, or the private `reorder` command writing a row's `todayIndex`/`index` — is **`umd`-silent** (byte-verified: one row, one column, `umd` untouched), while every genuine field write (`when=`, `deadline=`) and every containment reparent **does** bump it. The line is drawn where it matters: reordering is treated as non-user-modifying, so re-sorting a big list does not flood the sync change-log, whereas a real state change is always recorded. The reopen-on-reorder cases sharpen this — the `umd`-bump count per reorder equals exactly the number of members whose *status* actually changed (swept to-dos / archived headings that got reopened), never the number merely repositioned. (The one caveat this discipline imposes on us: a watcher diffing on `umd` alone will miss a pure re-rank — noted so our own change-detection doesn't rely on it.) Evidence: oddities §9r; [lab/tdrag-ax-residuals.md](lab/tdrag-ax-residuals.md) TDRAG-1/2/3 (Things 3.22.12, golden-v2); the `umd`-count laws in [lab/headsort-heading-lifecycle-reorder.md](lab/headsort-heading-lifecycle-reorder.md) / [lab/logsort-logged-child-reorder.md](lab/logsort-logged-child-reorder.md).

### 3c. The open-child reopen invariant is a coherent self-healing guard

Adding or moving an *open* child into a resolved (completed/canceled/logged) project — or, identically, under an archived heading — silently **reopens the container** (`status 3→0` + `stopDate→NULL`, byte-identical to the AppleScript un-archive). Read as a bug in isolation (oddities §5b/§5o) it is a surprising side effect; read as a system property it is a genuine invariant: through every ordinary add/move/reopen surface, the app **refuses to let an actionable item be stranded inside a resolved container** — the illegal (resolved-parent + open-child) state is simply not reachable, because any write that would produce it heals the parent instead. It is even protective for our own resolvers: `resolveHeadingRef` carries no status filter, yet cannot strand a child under an invisible archived heading, precisely because landing the child reopens the section (HEADARC — no PLOG1 cousin). The invariant has exactly one gap — GUI **Put Back** of a trashed open child, the single surface that skips the reopen — and that gap is the oddities §6¾ report item; the craft is that every *other* surface upholds the invariant uniformly. Evidence: oddities §5b/§5o/§5q; [lab/headarc-archived-heading-moves.md](lab/headarc-archived-heading-moves.md) (all four headless surfaces reopen with the identical byte delta); oddities §6¾ / [lab/headarc2-residual-captures.md](lab/headarc2-residual-captures.md) (the Put-Back gap).

### 3d. `set modification date` is a surgical, durable, reversible escape hatch — the complement to the umd-bump discipline

The AppleScript `modification date` property of a to-do/project is a genuinely writable, precise single-column setter, and the app treats it with real discipline: writing it changes **only** `userModificationDate` (full-row byte-diff on to-dos, projects, and logged rows shows every other column — `creationDate`, `stopDate`, `status`, `start*`, `cachedTags` — byte-identical), the written value **sticks across an app relaunch** (the app never opportunistically re-stamps it back to "now"), it accepts arbitrary past AND future instants, and it survives subsequent unrelated activity untouched. Paired with the umd-bump discipline (3b — placement re-ranks stay silent, real edits bump), this gives automation a complete **capture-and-restore** story: read `umd`, make a genuine edit (which bumps `umd`), then set `modification date` back to the captured value — leaving only the intended change, with the sync/`changes`-timeline tripwire returned to where it was. The one honest limit is resolution: the AppleScript `date` type is second-granular, so a restore lands on the floored second (a sub-second `.xxx` fraction cannot be reproduced) — always ≤ the original, which is the safe direction for a `changes --since` query. This is what makes a timeline-silent bulk tag-apply feasible (the umd cost that 3b's discipline does NOT spare — a tag write bumps every member; TAGMOD-T1). Evidence: [lab/tagmod-tag-area-umd.md](lab/tagmod-tag-area-umd.md) T5 (surgical byte-diffs, relaunch durability, the floored-second restore, the real set-tags→restore recipe); the umd-silent creation-date sibling in [lab/backdt-project-backdating-and-flips.md](lab/backdt-project-backdating-and-flips.md).

### 3e. Suspending a repeating series is non-destructive and reversible — Pause preserves the rule, Resume re-anchors instead of flooding

The two ways to stop a repeating series are both careful about not losing or dumping data. **Pause** (`Items ▸ Repeat ▸ Pause`) writes only `rt1_instanceCreationPaused 0→1` and clears the generation cursor `rt1_nextInstanceStartDate → NULL`, leaving the **rule blob and the anchor `rt1_instanceCreationStartDate` byte-unchanged** — so a paused series is fully recoverable, nothing about the schedule definition is discarded. **Resume** then **re-anchors to today**: it spawns *today's* occurrence and sets `next = today+1`, deliberately **NOT** replaying the periods skipped while paused — the user gets a clean pick-up, not a flood of back-dated occurrences. Even the cruder path is reversible: **trashing a repeating template** clears its cursor, but the GUI **Put Back in Inbox** restores the template AND its cursor (the series resumes), so a mis-trashed schedule is recoverable from the Trash. (The contrast that makes Resume's restraint visible: Put-Back restores the *old* past-dated cursor, so a template trashed-then-restored across several days WOULD back-fill on next launch — whereas Resume, the purpose-built control, re-bases on the resume day and never floods.) Evidence: [lab/serdel-series-removal.md](lab/serdel-series-removal.md) S2/S3 (pause byte-set, resume re-anchor spawn, Put-Back cursor restore). Things 3.22.12, golden-v2.

---

## 4. Sync designed as a merge, not a race

### 4a. Things Cloud is a timestamp-ordered 3-way merge, not last-writer-wins

Live-probed conflict resolution (two clones, one throwaway account) shows Cloud ("Syncrony") resolves **per-attribute**, and same-field text conflicts (notes, title) as a **timestamp-ordered 3-way merge** with a `--` separator — *not* last-writer-wins. Concurrent edits to the same field on two devices converge with **nothing dropped**; checklists merge as a **union**; a delete-vs-edit race loses no data. For a task manager whose whole value is trusting that a note typed on the phone won't be clobbered by an edit on the Mac, choosing merge semantics over the far simpler LWW is a real, user-invisible investment. It also composes cleanly with the derivation discipline above: because rollovers and zone changes write no rows (§1), two synced devices in different zones can legitimately *disagree about which day something is in* without that ever registering as a sync conflict — the disagreement is pure render, there is nothing to merge. Evidence: [lab/headless-research.md](lab/headless-research.md) §SYNC2; [reference/README.md](reference/README.md) (SYNC2 row); [reference/timezones.md](reference/timezones.md) §8. (The independently-materialized-repeat-instance corner is now verified — see 4c.)

### 4b. `userModificationDate` is merged data, not a protected sync clock

A subtle robustness choice, live-probed against the durable account (SYNC2B): Things Cloud carries `userModificationDate` as **ordinary per-attribute synced data** — a device can write a row's `umd` to an *older* value (even years back) and that lower value **propagates to every device and survives the round-trip**, never rejected, clamped, or re-bumped by the server. Most sync engines special-case a modification timestamp as a monotonic Lamport-style clock to break ties; Things instead lets the *content* changes ride the sync change-log independently, so `umd` is free to be a plain user-facing field. That is exactly what makes the `--preserve-modified` lever sound across sync — a mutation still reaches the other devices while its `umd` restore keeps it off the modification-date timeline everywhere — with the merge only re-bumping `umd` when the SAME row is genuinely edited on two devices at once (the §4a max-merge, which fails safe). Evidence: [lab/sync2b-durable-account.md](lab/sync2b-durable-account.md) SY-2/SY-2M.

### 4c. Independently-materialized repeat occurrences deduplicate across devices

The corner 4a left open, now verified and made precise (SYNC2B SY-3, refined by SYNC3 SY-3b). When two devices are each advanced past a repeating template's occurrence day **while disconnected from one another**, each independently materializes that occurrence — and, the crux, **each mints the IDENTICAL instance uuid for it** (`U8NHn3sSbJx5rGUmVrgRGB` on both, for the same template + occurrence day). The instance uuid is **deterministic** from the template lineage and the occurrence, not a per-device random id, so the two devices are not creating "two rows that must be deduped" — they are independently creating *the same row*. That is the real craft: the occurrence is given a canonical identity up front, which makes a duplicate structurally impossible rather than something a reconciler has to detect and clean up after the fact. On reconvergence there is simply an add/add on one uuid, resolved by Things Cloud's ordinary **per-attribute 3-way merge** — scalars to the greater value (`creationDate`/`userModificationDate` → MAX), free-text (`notes`) to a union — no duplicate, no ghost, no merge UI. For a multi-device user whose phone and Mac both roll into a new day before they next sync, this is the difference between "one to-do" and "two identical to-dos to reconcile by hand" every single day. (The surviving `creationDate` is `MAX(local-midnight)` — the later/western device's — and the SY-3 winner-tiebreak residual is now resolved: value-based, independent of reconnect order and device. §1/§4-zone craft explains why each device's midnight differs.) Evidence: [lab/sync2b-durable-account.md](lab/sync2b-durable-account.md) SY-3; [lab/sync3-dedupe-tiebreak.md](lab/sync3-dedupe-tiebreak.md) SY-3b.

### 4d. A one-time exception replicates across devices with no exception-specific sync code — and the user's edit outranks the other device's derivation

4c's deterministic occurrence identity has a second payoff that only shows up when the two devices *disagree*, and SYNCX1 drove exactly that disagreement. A `Make Exception` on device A does two things: it advances the template's cursor and watermark past the consumed slot, and it mints that slot's occurrence at the chosen date. Both halves are ordinary synced data — REPX3 §1.3 measured the template delta as **field-for-field identical to what an ordinary clock spawn of that slot writes**, and the minted row carries the **slot's** deterministic uuid even though it is dated a week away from the slot. Neither half is marked as "an exception".

That is the whole design, and it is why it works. A second Mac that receives the change does not have to understand anything: its spawner's only question is whether the slot is behind the watermark, and it now is, so **it produces nothing** when its clock reaches the vacated day (measured against two untouched controls spawning normally on the same clock roll). And a second Mac that got to the slot *first*, while disconnected, has already created a row with **the same uuid** — so reconvergence is an add/add on one record rather than two rows needing a reconciler, exactly as in 4c.

The interesting part is which side that merge keeps. The two claimants are asymmetric in a way that matters:

```
device A (Make Exception)   startDate 2026-07-14   creationDate 1783252967.59 (gesture)    umd 1783252967.597
device B (clock spawn)      startDate 2026-07-07   creationDate 1783382400.0  (midnight)   umd NULL
after the merge, on BOTH    startDate 2026-07-14   creationDate 1783252967.59              umd 1783252967.597
```

B's row was the **later arriver** (it stayed offline until after A had pushed) and carried the numerically **larger** `creationDate`, and it lost anyway — every contested attribute took A's value. What separated them is `userModificationDate`: a clock spawn is a derived materialization and is born unstamped, while an exception is a user edit and stamps it. So the merge's arbitration says *the person's deliberate act beats the machine's derivation*, regardless of which device is later or reconnects last — the same instinct as 4a's refusal of last-writer-wins, applied to a conflict between a human edit and an automatic one. For a two-Mac user this is the difference between "the appointment I moved stays moved" and "my laptop quietly put it back". (It also sharpens 4c's tiebreak: SY-3b's `creationDate` → MAX was measured on two *unstamped* spawns, i.e. a tie in the primary key; when the two sides' `umd` differ, `creationDate` follows the winner and can move down.) Evidence: [lab/syncx1-exception-sync.md](lab/syncx1-exception-sync.md) §2/§3. Things 3.23.

---

## 5. Ordering craft

The private `_private_experimental_ reorder` command and the `when=`/`deadline=` bounce family are, on the container surfaces, more principled than "experimental" suggests. (The *aggregate* specifiers — `list "Anytime"`, `list "Upcoming"`, `area` — carry the destructive side effects catalogued in oddities §9c/§9f/§9g; those are the bugs. This section is only the parts that are clean.) §5c is the GUI-side ordering primitive that outclasses all of them — and whose only flaw is that nothing tells the user it exists (oddities §20).

### 5a. `list "Tomorrow"` is a clean one-call, exact-order, minimum-write day sorter

`_private_experimental_ reorder to dos in list "Tomorrow" with ids "…"` re-ranks the entire next-day group on `todayIndex` in the **exact sent order**, in a single call, and — unlike its sibling `list "Upcoming"` — **preserves each row's `startDate`** (no destructive re-date). It accepts a scheduled area-less **project** uuid inline and re-ranks it in position (projects inherit `to do` in the sdef), and preserves `start`/`startBucket`/container FKs on every row. It is the one surface that turns "sort tomorrow exactly like this" into a single minimum-write dispatch rather than a park-sort-restore compound. Evidence: [reference/novel-paths.md](reference/novel-paths.md) #47; [lab/ordfin2-followups.md](lab/ordfin2-followups.md) Arm 2; the opposite-placement-law contrast with `list "Upcoming"` in [lab/ptmpl-project-templates.md](lab/ptmpl-project-templates.md) PTMPL-C. Things 3.22.11–3.22.12.

### 5b. The container-specifier reorder is deterministic and state-preserving, with a coherent anchor-stack protocol

On a *container* specifier (`reorder to dos in project id …` / `area …`) the command is deterministic and faithful — it re-ranks `index` (or `todayIndex`, date-preservingly) into the exact requested order and preserves the container FK. Its front-insert geometry is internally consistent enough to build exact-order protocols on: the `when=` bounce **front-inserts** a loose/area-direct member at the group `index` minimum and **back-inserts** a container child at the group end, both fully deterministic and both preserving `start`, the container FK, `reminderTime`, and `deadline` — so a reverse-order (front-insert) or forward-order (back-insert) leg sequence lands any target order exactly. `list "Someday"` even carries a distinct but coherent **anchor-stack** model (the call's original top item never moves; to-dos stack ascending, someday projects descending), which is unusual but self-consistent across the two-call protocol. The determinism is the craft — it is precisely what the aggregate specifiers lack. Evidence: [reference/novel-paths.md](reference/novel-paths.md) #1 (the private reorder + anchor-stack), #37 (SOMEBNC front/back-insert split), #48 (DAYBNC); [lab/reordgaps-results.md](lab/reordgaps-results.md) (SOMEBNC / BOUNCE2-h); oddities §9h (the containment-dependent re-entry direction, recorded there as an *inconsistency* note — clean and deterministic, just not uniform).

### 5c. The keyboard reorder writes ONE row — a sparse-index insertion that renumbers nothing and carries the subtree for free

With a heading row selected, `⌘↑`/`⌘↓` move it one slot and `⌘⌥↑`/`⌘⌥↓` move it to the top/bottom of the project's heading list. What makes it the cleanest ordering primitive we have measured anywhere — headless or GUI — is what the write consists of: **the moved row's `index` and nothing else.**

```
title  uuid8     idx        (after one ⌘↑ on K3, third of five)
K1     2d9pRAci  -497
K3     F8qma36g  -357   <- the only row rewritten (was -81)
K2     HnJhsJkd  -235
K4     LVC1TPST  -39
K5     3P9vmFQf  0
```

The app does not re-sequence the list; it picks a value in the gap between the two rows it is landing between and writes that. `index` is a sparse signed space precisely so that this is always possible, and the design pays off three times over. **No sibling heading is renumbered, and neither is any loose to-do in the project** — contrast the `when=` bounce, which achieves its placement by rewriting every row it did *not* move (BOUNCE2 §9h), and the private container reorder, which restates the whole order. **The moved heading's children are not touched at all** — byte-identical `index` values and a NULL project FK across the move, following the heading through its intact FK exactly as the cross-project move does (HEADXPROJ) — so reordering a section never disturbs the order *inside* it. And because one step is one row, each step is independently verifiable and independently reversible: the inverse chord is an exact inverse, which the bounce protocol conspicuously is not (its recovery leg front-inserts too, so an aborted bounce perturbs the order further rather than restoring it).

The boundary behaviour is equally deliberate. A chord with nowhere to go is **declined — zero delta and one alert beep**, not a wrap, not a silent no-op, and not a nudge into the neighbouring bucket. Validated 1:1: ten `⌘↑` chords fired at a bottom-selected heading produced four moves and exactly six beeps. A heading driven past the project's loose block captures nothing (the loose to-do's heading FK stays NULL), so the gesture cannot accidentally change membership. The one place a chord *does* change membership is a headed **child** driven past its bucket edge, which crosses into the adjacent heading with its `index` preserved — and that is the right answer too, since it is precisely what dragging the row does; it is a hazard for a *driver* (which must fence its chords at the bucket edge), not a defect in the app.

The bounded credit: this is the mechanism, not the affordance. Nothing in the app advertises the chords — no menu item, no context-menu item, no AX action, no key equivalent anywhere in the menu bar — which is the [oddities §20](things-app-oddities.md) report item. The engineering underneath is excellent and the way in is a secret. Evidence: [lab/headord1-heading-order.md](lab/headord1-heading-order.md) §1/§2 (HEADORD1, 2026-08-25; cells 1e / 1g1–1g4 / 1i2 / 1i3, null-controlled). Things 3.23, golden-v4.

**Two refinements measured since.** The one-row write is **direction-dependent** — a `⌘↓` leaves the *mover* byte-identical and renumbers the *sibling it passes* (`B −201 → −1152`), while `⌘↑` and both `⌘⌥` endpoint chords renumber the mover. Exactly one row either way, and always one the gesture passed over ([lab/chordmh1-move-heading-build.md](lab/chordmh1-move-heading-build.md)). And the same primitive serves **every rank axis and every row kind**: `index` in a project list, the Inbox, Someday and Anytime; `todayIndex` in Today, This Evening and an Upcoming day-group — one column, one row, per chord, with no `startDate` write anywhere and no re-dating (CHORD2 §4). The one primitive covers what the headless surface needed eight separate protocols for.

### 5d. A multi-row reorder never rewrites a row you selected — it renumbers around the block, and coalesces a scattered selection for free

§5c's single-row insertion generalizes into something better. Select several rows and chord them, and the app moves the whole block as a unit with its internal order intact — while **not writing a single one of the selected rows.** It renumbers only the unselected rows it has to displace, which for a ±1 move of a contiguous block is exactly one:

```
V1<V2<V3<V4<V5<V6, selection {V2,V3,V4}, one ⌘↑
  ==> V2 < V3 < V4 < V1 < V5 < V6
  CHANGED V1.index: -636 -> -74          <- one row, and it is not in the block
```

The elegant case is a **non-contiguous** selection, where the obvious implementations are all worse. Things coalesces it — and does so by *leaving the selected rows exactly where they are numerically* and lifting everything else past them:

```
before                      after                    selection {G2, G5}
  G1  -390                    G2  -215   selected, index UNTOUCHED
  G2  -215  selected          G5   -19   selected, index UNTOUCHED
  G3   -79                    G1   625
  G4   -51                    G3  1007
  G5   -19  selected          G4  1665
  G6     0                    G6  2093
```

Four writes reorder six rows, the two rows the user is holding are never touched, and the unselected rows keep their own relative order. The property that makes it work is the same sparse `index` space as §5c, used from the other side: instead of finding a gap for the mover, find values *beyond* the block for everyone else. It also means a multi-row reorder is **atomic from the mover's point of view** — nothing about the rows you grabbed can be corrupted by the operation, because nothing about them is written.

Two more deliberate touches in the same family. A selection **mixing a heading with a to-do** is refused wholesale — zero delta, one beep, both directions — rather than partially applied, so there is no half-move to unwind. And the chord is **view-relative**: under a tag filter it re-ranks against the rows the view is *displaying*, not the container's true sibling list, which is what a user pressing `⌘↑` on what looks like the second row means. (That last one is correct for a human and a trap for a driver, which must own the view's filter state — CHORD2 §4bf.) Evidence: [lab/chord2-reorder-laws.md](lab/chord2-reorder-laws.md) §2 (CHORD2, 2026-08-25; cells 2a/2a2/2b1/2b3/2b4/2c1/2c3/2c4, full 41-column row diffs, selection read back on every arm). Things 3.23, golden-v4.

### 5e. A reorder is not a modification — `userModificationDate` separates "moved" from "reparented"

Ranking a row is not editing it, and Things models that distinction in the one column that carries it. **A pure rank move does not stamp `userModificationDate`** — not in a project list, not in Today, not in an Upcoming day-block, not for a heading, a to-do, or a repeating template's projection. The entire delta of a `⌘↑` on a to-do is one integer:

```
6a  ⌘↑ on a plain to-do
    CHANGED PnUDfiYY.index: -320 -> -1133
    (that is the ENTIRE delta — 4 rows, 164 fields compared)
```

But the gestures that look identical and are *not* pure reorders — a headed child driven off the end of its bucket into the next one, a child driven off the first heading's top edge into the project root, a loose row adopted by the first heading, a row driven out of This Evening into the daytime section — every one of them **does** stamp it, alongside the FK or `startBucket` it rewrote:

```
3e  CHANGED UKNv7MES.heading: UyZ6uyCe…(DH1) -> Fi5KHSPp…(DH2)
    CHANGED UKNv7MES.userModificationDate: …712.355946 -> …779.903347
4be2 CHANGED GE5wAw5y.startBucket: 1 -> 0
     CHANGED GE5wAw5y.userModificationDate: …180.778549 -> …222.051719
```

So the column means what it says: it moved when the row's *content or membership* changed, and stayed still when only its position did. For sync that is the difference between a reorder replicating as a rank record and as an edit; for us it is a free, reliable post-drive oracle for the one hazard the alert beep cannot report — because a boundary crossing is performed silently, while only a *declined* chord beeps. Evidence: [lab/chord2-reorder-laws.md](lab/chord2-reorder-laws.md) §6/§3 (CHORD2, 2026-08-25). Things 3.23, golden-v4.

### 5f. An archived heading leaves the rendered row list entirely, so positional addressing stays honest

A completed or canceled heading keeps its `index` in the project's one shared heading axis (HEADSORT's lifecycle trinary), which raises an obvious worry for anything that addresses rows by position: does a retired heading sit in the list as a ghost slot? It does not. It **is not rendered as a content row at all** — the project view's heading rows drop from four to three when one is archived — and the row ordinals a positional walk sees are exactly the live headings, in order, with no gap:

```
DB:  BH1 status 0 idx -547 | BH2 status 3 idx -263 | BH3 status 0 idx -167 | BH4 status 0 idx 0
rendered heading rows: BH1, BH3, BH4          (BH2 absent)
select-heading-row ordinal 0/1/2 -> OK, OK, OK    ordinal 3 -> NOMATCH
```

And the chord agrees with the rendering rather than with the database: one `⌘↑` on `BH3` moves it straight past the archived `BH2` *and* under `BH1` in a single step, no beep, one row written (`BH3.index −167 → −1127`). The visible list and the gesture that reorders it share one model — the archived row is not a hidden obstacle that a ±1 has to be spent on, and its own `index` is never rewritten. Evidence: [lab/chord2-reorder-laws.md](lab/chord2-reorder-laws.md) §7 (CHORD2 cell 7a′, 2026-08-25). Things 3.23, golden-v4.

## 6. Repeat craft in the 3.23 dialog

### 6a. `Create Next Copy` is a clean "spawn the pending occurrence now" — with the same bookkeeping the clock does

Things 3.23 adds `Items ▸ Repeat ▸ Create Next Copy` on a template. One press materializes the instance the cursor is pointing at AND advances the series exactly as the date's arrival would: the new row lands with the cursor's own `startDate` and its `rt1_repeatingTemplate` FK set, `rt1_instanceCreationStartDate` steps to the next occurrence, and `rt1_instanceCreationCount` increments. No dialog, no confirmation, no divergence between the manual path and the automatic one — the same state machine, just triggered by hand. It is the affordance a user who wants "do next week's one today" previously had to fake by editing dates. Evidence: [lab/rdlg2-323-recipe-cert.md](lab/rdlg2-323-recipe-cert.md) §5.2. Things 3.23.

### 6b. The occurrence pop-up is bounded, lazily generated, and semantically tagged

The redesigned `Next:` control (whose *cost* is oddities §11) is, as a piece of engineering, careful: rather than rendering an unbounded date list it shows a window of the rule's own occurrences and hangs the rest off cascading `More…` submenus, generated only as each level is reached — the AX tree shows populated levels ahead of the pointer and zero-frame placeholders beyond, about ten years out. Every occurrence item carries a shared `AXIdentifier` (`nextDateOptionAction:`) distinguishing it from the separator (`_popUpItemAction:`), which is a genuinely accessible way to say "these are the data rows" without depending on their localized titles. The preview line beside the rule (`",  7/12/26,  7/19/26, …"`) updates live as the rule is edited, so the dialog answers "what will this actually do?" before OK is pressed. Evidence: [lab/rdlg2-323-recipe-cert.md](lab/rdlg2-323-recipe-cert.md) §1.1. Things 3.23.

### 6c. The weekday set is stored deduplicated, so a transient duplicate row cannot corrupt a rule

The weekly dialog lets two rows name the same weekday, and the app simply collapses them on commit — the stored rule holds a SET. That is what makes a deterministic weekday drive possible without a remove gesture at all: overwrite surplus rows with a duplicate of a wanted day and the committed rule is exactly the wanted set. A dialog that instead stored the row list verbatim would have made every set-shrink a fragile removal dance. Evidence: [lab/rdlg2-323-recipe-cert.md](lab/rdlg2-323-recipe-cert.md) §2.4 + cell C12; [lab/vmq1-probe-closeout.md](lab/vmq1-probe-closeout.md) §2. Things 3.22.14 + 3.23.

### 6d. Checking off a future occurrence mints it just-in-time — one click, one coherent row, no phantom state

Things 3.23's Upcoming renders a repeating series as a single projection row at its next occurrence day. That row is not a real to-do — no `TMTask` exists for it — and yet it carries an ordinary checkbox, indistinguishable in the accessibility tree from any materialized row's. Clicking it does the only thing that could be right: the app **mints the occurrence and completes it in the same gesture**, then advances the series exactly as the clock would have.

```
INSERTED  status=3  stopDate=<the click>  startDate=2026-07-06 (the projection day)
          start=2   rt1_repeatingTemplate=<template>   leavesTombstone=1
CHANGED   template  rt1_nextInstanceStartDate     2026-07-06 -> 2026-07-07
CHANGED   template  rt1_instanceCreationStartDate 2026-07-06 -> 2026-07-07
CHANGED   template  rt1_instanceCreationCount     1 -> 2
```

The craft is in what is *not* there. The completed occurrence is a fully-formed instance with a real FK and a real occurrence date, so the Logbook shows the right thing on the right day rather than a "completed projection" special case. The cursor advances by exactly one period — the same bookkeeping `Create Next Copy` (§6a) and the launch-time spawner perform, so three different triggers converge on one state machine. And the series' **currently pending** occurrence is left byte-identical: completing next Tuesday's copy early does not silently consume today's. Two settle windows and a relaunch later the state is unchanged. A design that instead recorded "occurrence N is done" as template-side metadata would have needed a parallel completion model, a parallel Logbook path, and a reconciliation step; minting the row is strictly simpler and strictly more consistent. Evidence: [lab/repx1-instance-semantics.md](lab/repx1-instance-semantics.md) §1.3. Things 3.23.

### 6e. A bulk repeat action is one transaction, applying the single-target bytes per row

`Items ▸ Repeat ▸ Pause` on a three-template selection writes exactly the bytes a single-target pause writes — `rt1_instanceCreationPaused 0→1`, cursor cleared to NULL, anchor and rule blob untouched — **on each row, with the three `userModificationDate` stamps landing inside 50 µs of one another**. No confirmation, no partial application, no aggregate-specific side effect, and `Resume` inverts it precisely. The multi-selection path is not a re-implementation of the single-item path; it is the same write, looped inside one transaction. (Contrast the reorder family's *aggregate* specifiers, whose list-scope behavior genuinely diverges from their container-scope behavior — §5.) Evidence: [lab/repx1-instance-semantics.md](lab/repx1-instance-semantics.md) §5.3. Things 3.23.

### 6f. The Make-Exception chooser CONSUMES the rule slot — a real one-time exception, and it only offers the branches the rule could actually express

Editing the schedule of a series' **projection row** (the pseudo-row Upcoming renders at the template's cursor day) raises a *Repeating To-Do* alert: `Make Exception` / `Update Rule` / `Cancel`. The craft is in what `Make Exception` then does — not "copy the to-do to the new date", which is what every automation surface produces (oddities §13), but a genuine **move of the occurrence out of the schedule**:

```
INSERTED  status=0  startDate=<the chosen day>  rt1_repeatingTemplate=<template>
CHANGED   template  rt1_nextInstanceStartDate     2026-07-06 -> 2026-07-07   <- the slot is CONSUMED
CHANGED   template  rt1_instanceCreationStartDate 2026-07-06 -> 2026-07-07
CHANGED   template  rt1_instanceCreationCount     1 -> 2
```

When the clock reaches the vacated 07-06 slot, **nothing spawns** — measured against an identically-built series whose chooser was cancelled, which spawns on the same roll. The rule blob is untouched, the pending occurrence is untouched, and the series resumes its ordinary cadence at 07-07. One occurrence was moved; none was duplicated and none was lost. Getting that right needs the cursor and the materialized rows to be reconciled in exactly the way the instance-re-date path fails to (oddities §13) — the app has the machinery, it just does not reach it from the other row.

A second, quieter piece of care: **the chooser's branch set is a function of what the rule could express.** A calendar date offers three buttons ("…make a one-time exception, or update the repeating rule?"); a target the rule cannot name — the `Today` bucket, `Someday` — offers two, with copy that says so ("…make a one-time exception? This will not change its repeating rule."). Time-of-day makes no difference; five arms separate the variables. A dialog that offered `Update Rule` for "move this to Someday" would have had to either refuse on press or invent a meaning; not offering it is the honest design. (For a driver, the consequence is that the buttons must be addressed by title — `Cancel` is `action-button-3` in the three-button sheet and `action-button-2` in the two-button one.) Evidence: [lab/repx2-exception-chooser.md](lab/repx2-exception-chooser.md) §1.3/§1.5/§2.3. Things 3.23.

### 6g. The app's own ⌘Z fully reverses a just-in-time materialization — the cursor included

A projection check-off (§6d) writes in two places: it inserts a completed instance and it advances the series' cursor, watermark and count. Undo puts back **both**:

```
DELETED   the minted instance row                                  <- hard-deleted, not trashed
CHANGED   template  rt1_instanceCreationCount     2 -> 1
CHANGED   template  rt1_instanceCreationStartDate 2026-07-07 -> 2026-07-06
CHANGED   template  rt1_nextInstanceStartDate     2026-07-07 -> 2026-07-06
```

Net delta against the pre-gesture snapshot, after a relaunch: **no field changed on any surviving row**. The compound gesture has a true inverse, and it survives a restart — no tombstone residue, no "uncompleted" orphan sitting on a day the series never scheduled, no permanently skipped slot.

This is the entry with the sharpest lesson for us: it is a capability we structurally **cannot** match. Nothing on any official automation surface hard-deletes a single row (oddities §5i) and nothing writes the cursor columns backwards, so any op we built on this gesture would have to be irreversible and say so. The app can be this clean because it owns its own undo stack; we get to admire it. Evidence: [lab/repx2-exception-chooser.md](lab/repx2-exception-chooser.md) §4.3. Things 3.23.

### 6h. One natural-language date parser, shared by the GUI picker and the URL scheme

The 3.23 `When`/`Deadline` pickers are search fields, not calendars-first: typing filters to a single resolved row that names its own resolution (`in 11 days` → `Thu, Jul 16`), so the user always sees what the phrase became before committing. The same parser is evidently wired behind the URL scheme's `when=`: `things:///add?…&when=second tuesday in november` lands 2026-11-10, and `next thursday`, `in 3 days`, `july 9`, `next week` all resolve correctly — 6 of 6, none documented. A URL handler that accepted only its documented keywords plus ISO dates would have been perfectly defensible; routing it through the same parser the GUI uses means the two surfaces cannot drift. (For a *client* the read-back discipline is still mandatory — the resolution is clock- and locale-relative, and `next thursday` means the following week's, which is not everyone's first guess.) Evidence: [lab/repx2-exception-chooser.md](lab/repx2-exception-chooser.md) §1.2/§6.2. Things 3.23.

### 6i. One re-anchor implementation, reached from the GUI chooser and from the URL scheme — down to the byte

The `Update Rule` branch of the 3.23 repeating chooser and the URL scheme's dated `when=` on a template are not two code paths that agree; they are one. Give a daily series seeded 2026-07-05 a new anchor of 2026-07-09 through either route and the stored `rt1_recurrenceRule` is the **same 627-byte blob** (`sha256:b9a58999d5b4072c`), with the same five-column row delta around it. And "re-anchor" means the whole anchor, not a cursor pointer: a weekly Sunday rule moved to a Thursday becomes a Thursday rule, a monthly rule anchored on the 5th becomes anchored on the 17th, a yearly July-5 rule becomes a September-17 rule — the rule is recomputed from the target date rather than the cursor being nudged out of step with it, which is the difference between a series that has been rescheduled and one that has been left inconsistent. A deadlined rule keeps its deadline mode through the rewrite (the 4001-01-01 sentinel and the start offset both survive). The handler also short-circuits: asked to anchor a series to the date it is already anchored on, it writes nothing at all — no `userModificationDate` bump, no rule rewrite, no sync churn for a no-op edit. (Two things this entry deliberately does not admire: the same code path is *fatal* for a non-future target and for an after-completion rule — [oddities §1](things-app-oddities.md), [§15](things-app-oddities.md) — and the recomputation is destructive on a multi-weekday rule, [§16](things-app-oddities.md). The craft is the shared implementation and the idempotent short-circuit, not the envelope around them.) Evidence: [lab/reanch1-url-reanchor.md](lab/reanch1-url-reanchor.md) §2, §7. Things 3.23.

### 6j. Undo reverses BOTH chooser branches completely — down to restoring the rule's bytes and rewinding `userModificationDate`

§6g measured undo against a just-in-time check-off. Driven against the two branches of the *Repeating To-Do* chooser, it is just as complete, and in the `Update Rule` case it does something an undo very rarely bothers to do:

```
Make Exception, then ⌘Z
  DELETED  the minted exception row                                <- hard-deleted
  CHANGED  template  icCount 2 -> 1 ; watermark and cursor 07-07 -> 07-06 ; todayIndex and its ref date rewound
  and the slot is genuinely UN-consumed: rolling the clock onto it spawns normally,
  reissuing THE SAME uuid the deleted exception row had (instance uuids are slot-derived)

Update Rule, then ⌘Z
  CHANGED  template  rt1_recurrenceRule  sha256:b9a58999… -> sha256:3b34361c…   <- the ORIGINAL bytes, not an equivalent rule
  CHANGED  template  watermark + cursor + todayIndexReferenceDate  07-09 -> 07-06
  CHANGED  template  userModificationDate  1783252904.646 -> 1783252858.644477 <- REWOUND, not re-bumped
```

Both are durable across a relaunch, and both net to *no field changed on any surviving row* against the pre-gesture snapshot. Two details deserve the credit. Restoring the recurrence blob **byte-identically** means undo replays stored state rather than re-deriving a rule that merely behaves the same — the sync layer sees the original record, not a new one. And rewinding `umd` says the app models undo as *this edit did not happen*, rather than as a fresh compensating edit; that is the same lever our TAGMOD capture-and-restore recipe reaches for, applied by the app to itself.

The lesson from §6g still holds and gets sharper: an exception moves **two** independent cursor columns (one of which, `rt1_instanceCreationStartDate`, nothing shipped even reads), hard-deletes are unavailable to us, and no surface lets us restore a rule blob or rewind a template's `umd`. Evidence: [lab/repx3-chooser-residuals.md](lab/repx3-chooser-residuals.md) §4. Things 3.23.

### 6k. Upcoming says "Waiting" instead of inventing a date for a series that has none

An **after-completion** series has no calendar: its next occurrence is a function of a completion that may never happen, so there is genuinely no date to file it under. A list view that insists on sorting by day has to do *something* with such a row, and the tempting answers are all lies — park it on today, guess an interval from the last spawn, or hide it.

Things does none of them. While `rt1_nextInstanceStartDate` is NULL, Upcoming files the series in a trailing section headed **`Repeating To-Dos`**, outside the dated day-blocks entirely, and labels the row **`Waiting`**:

```
[38] AXRow  desc=Repeating To-Dos            <- a section header, not a date
[39] AXRow
       [4]  AXUnknown desc=‎CNCAC1-FRESH
       [10] AXUnknown desc=Waiting
```

The moment that occurrence is resolved the app anchors the series and derives a real cursor, and the same row moves into its proper day-block. So the rendering is a faithful function of the one column that carries the fact, with a distinct visual state for "no answer yet" rather than a fabricated one — the §1 derivation discipline applied to the hardest case it has, where the honest answer is *there isn't one*.

The credit is narrow and worth bounding: the row it draws there still carries a live checkbox, and checking it produces the [oddities §18](things-app-oddities.md) stranded copy. The *state modelling* is exactly right; only the affordance on top of it is not. Evidence: [lab/cncac1-after-completion-checkoff.md](lab/cncac1-after-completion-checkoff.md) §7.1/§7.4. Things 3.23.


### 6l. A future start date on an after-completion rule is expressed by back-dating a completion that never happened

§6k's honesty about a series with no date has a companion problem: what does the app do when a user asks for an after-completion series whose *first* occurrence is a month out? The rule kind has exactly one native concept of time — "one interval after the last completion" — and there is no completion yet, so there is no obvious place to put a requested date. A start-date column on the template would be the straightforward answer, and a second column is exactly the kind of thing that later disagrees with the first.

Things instead writes the anchor it already has, **backwards**. For a weekly after-completion series asked to start on 2026-07-20, the template lands `rt1_afterCompletionReferenceDate = 2026-07-13` — the requested date **minus one interval** — and derives `rt1_nextInstanceStartDate := anchor + interval` straight onto the requested day. Measured 3/3, across both creation shapes and two different intervals:

```
requested 2026-07-20  ->  acRef 2026-07-13  next 2026-07-20   (weekly)
requested 2026-07-10  ->  acRef 2026-07-03  next 2026-07-10
requested 2026-07-11  ->  acRef 2026-07-04  next 2026-07-11
```

The recipe drives no date at all — the dialog has no first-occurrence control in after-completion mode — so this is the app reconciling a request with its own model rather than storing the request verbatim. It invents the completion that *would have* produced the asked-for date, and everything downstream stays a pure function of the one anchor column: no second source of truth, no special-case "but this one is still pending" branch, and a series that behaves identically whether its anchor came from a real check-off or a synthetic one. When the date arrives, the fabricated anchor is consumed exactly as a real one would be — `acRef` and the cursor both return to NULL — leaving the series in precisely §6k's never-completed shape.

That is the §1 derivation discipline solving a modelling problem the hard way and getting it right: the awkward input is normalized into the existing model at write time, instead of being carried alongside it forever. Evidence: [lab/acfut1-after-completion-future-anchor.md](lab/acfut1-after-completion-future-anchor.md) §1–§2; [lab/vmres1-residuals.md](lab/vmres1-residuals.md) §1. Things 3.23.

### 6m. The Repeat dialog derives a whole coherent rule from the one date the row already has

The dialog could reasonably open blank and make the user fill in seven controls. Instead it computes an entire self-consistent cadence from a single fact — the row's own scheduled date (or, when the row has none, today) — and recomputes the whole thing from scratch on every frequency change:

```
a to-do scheduled Thursday 2026-07-09, switched to…
  daily    Next: Thu, Jul 9, 2026                                          every 1 day
  weekly   Next: Thu, Jul 9, 2026   on Thursday                            every 1 week
  monthly  Next: Thu, Jul 9, 2026   on the day 9th                         every 1 month
  yearly   Next: Thu, Jul 9, 2026   in July, on the day 9th                every 1 year
  preview  ",  8/9/26,  9/9/26,  10/9/26,  11/9/26, …"
```

Three details lift this above "it fills in a default":

- **The derivation follows the row's whole scheduling state, not just its date.** A row that also carries a **deadline** anchors the cadence on the *deadline* rather than the start, ticks `Add deadlines`, and pre-fills `and start N days earlier` with the measured gap — the exact geometry a deadlined series needs ([YANCH1](lab/yanch1-derived-anchor.md): `of=` holds the due date, the start is derived as due − N), computed for you. A row carrying a **reminder time** opens with `Add reminders` ticked. Both hold under `after completion` too, which has no first-occurrence control at all and where a lesser implementation would simply have skipped the question.
- **The pre-fill is atomic with the rebuild.** Switching the frequency tears the cadence group down and builds a new one, and the new controls appear — measured at 100 ms resolution over 3 s, four frequencies — **already carrying their final values**. There is no instant at which the group exists and is wrong. (That is a notably stronger guarantee than the `Next:` pop-up's own asynchronous recompute after a *user* anchor change, which is a real race and is filed next door as [oddities §21](things-app-oddities.md).)
- **It shows its work.** The occurrence-preview static beside the row lists the first four dates the derived rule actually produces, so the inference is checkable at a glance rather than taken on trust — and it agreed with the pre-fill in all seventy cells measured.

The payoff is that accepting the defaults is a *correct* action, not a lazy one: committing the dialog untouched after picking only a frequency lands a rule blob equivalent to the one produced by clicking every control by hand (11/11 cells, rule blobs decoded out of SQLite). Our own drive now depends on that: it verifies each pre-filled control by reading it and drives only the residual, and **8/8 traced shapes plus 6/6 dialog states land rule blobs byte-identical to the same drive clicking everything** — which is the derivation being correct often enough to build on, not merely often enough to notice. Two refinements the build had to make to the law as first written: the anchor is `max(scheduled, deadline, today)` rather than `max(scheduled, today)` (the deadline term is what the first bullet above describes, and it has to be IN the expression), and the deadline offset is capped under `after completion` ([oddities §32](things-app-oddities.md)). Evidence: [lab/defaults1-repeat-dialog-defaults.md](lab/defaults1-repeat-dialog-defaults.md) §3–§7, [lab/defaults2-minimal-recipe.md](lab/defaults2-minimal-recipe.md) §3–§5. Things 3.23.

---

### 6n. An after-completion series will not let its occurrences overlap

Under `after completion, every N <unit>`, the "start N days earlier" offset is capped at one day short of the period — a start any further back would fall on or before the previous occurrence's due date, and the series would be due for two occurrences at once. The app knows this and enforces it, scaling the cap with the interval rather than picking a constant (`1 week` → 6, `2 weeks` → 13, `1 month` → 29, `1 year` → 364). That is a real invariant about what a repeating series can mean, held in the one place a user could violate it by accident. The *enforcement* is the problem, not the rule — it substitutes silently, which is oddities §32 — but the constraint itself is the app thinking about its own model. Evidence: [lab/defaults2-minimal-recipe.md](lab/defaults2-minimal-recipe.md) §2. Things 3.23.

### 6o. A schedule write that would change nothing changes nothing — and the reminder that cannot outlive its date goes with it

Two halves of one `update?…&when=` write, decided independently and both decided right.

A row that arrived in Today on its own — a scheduled arrival, a spawned repeat occurrence — sits at `start=2` with an arrived `startDate`, and Things counts it in the "You have N new to-dos" banner until a human acknowledges it ([banner1-research](lab/banner1-research.md) L1/L2). Send that row `when=today` and the app writes **nothing** to its schedule: `start`, `startDate`, `startBucket` and even `userModificationDate` come back byte-identical. The naive implementation would restate the bucket it is already in, materialize the row as a side effect, and silently retire the pip that told the user this thing showed up on its own — a write that "succeeded" by destroying the one bit of state the caller never asked about. Things declines instead, and the banner still says what arrived.

The reminder, though, is not part of the bucket, and it does move: the same call clears `reminderTime` (R07), because a bare `when=` is the app's own reminder-clear spelling. And `when=anytime` — which really does change the bucket, ejecting the row from Today (`start 2→1`, `startDate := NULL`) — clears the reminder as it goes, because a time-of-day reminder on a row with no date is a notification that can never fire. Neither half is inferable from the other, and the app gets both.

Evidence: [provrem1-provisional-reminder.md](lab/provrem1-provisional-reminder.md) X4 (a spawned after-completion occurrence: `reminderTime` and `umd` are the ONLY columns that move) and X6 (`when=anytime` on a row holding a live 12:00 reminder: reminder cleared, date dropped, `start` promoted). Things 3.23, golden-v4. Earlier halves: [sit3-arrival-evening-lists](lab/sit3-arrival-evening-lists.md) BANNERACK, [remrev-stale-reminder-reschedule](lab/remrev-stale-reminder-reschedule.md) RR-SF-TODAY.

## 7. Truncation that respects the reader, not the buffer

Things caps a URL-scheme `notes` value at 10,000 characters and every title/name at 4,000 UTF-16 code units, and it enforces those caps by storing a prefix rather than refusing the write. The *silence* is a real hazard and is filed as such next door ([oddities §2j](things-app-oddities.md)) — but the CUT ITSELF is careful in a way most implementations are not, and the two facts are worth keeping apart.

**The notes cap is counted in user-perceived characters.** Five payload classes whose byte : scalar : UTF-16 : cluster ratios all differ — cycling digits, U+1F600, `e`+U+0301, a regional-indicator flag pair, and an emoji + skin-tone modifier — each land **exactly 10,000 clusters**, at 10,000 / 39,961 / 29,976 / 79,916 / 79,916 bytes respectively. The naive implementations here are a byte cap (which would cut an emoji note to a quarter of an ASCII one) and a UTF-16 cap (half); Things does neither. The flag and skin-tone rows are the sharp ones: Foundation's older `composedCharacterSequence` enumeration splits both into two units, while UAX #29's extended grapheme cluster keeps each whole — and the measurement says ONE, so the app is on the modern segmentation.

**And the cut lands on a cluster boundary.** Every stored tail ends on a complete sequence: a whole `F0 9F 98 80`, an `e` with its combining acute intact, a whole four-scalar flag. A ten-thousand-character limit implemented as `substring(0, 10000)` over UTF-16 would routinely produce a lone surrogate — invalid UTF-8, a replacement character in every downstream reader, and a note that no longer round-trips through sync. Things never does. The truncation is lossy, which is the complaint; it is not *corrupting*, which is the craft.

**Title truncation is the same discipline in a different unit.** The 4,000 there is UTF-16 code units — so an emoji title stops at 1,993 emoji, 3,999 units — but the cut still backs off to a cluster boundary rather than landing mid-pair, which is exactly why a title can come to rest one unit short of its own ceiling.

The one place the care runs out is the notes body's second ceiling, 40,000 UTF-16 units, which only text with unusually wide clusters can reach. A ZWJ emoji family is one cluster but eleven units, and a 40,006-unit family payload was cut at exactly 40,000 — surrogate-safe (it stopped rather than split 👧) but not cluster-safe, leaving a dangling zero-width joiner. That reads like a buffer bound sitting underneath the character-aware path rather than a second deliberate rule, and it is the one case where the cut can produce a sequence the writer did not write. Evidence: [lab/notecap1-notes-ceiling.md](lab/notecap1-notes-ceiling.md) §2–§4, §8. Things 3.23.

## 8. A disclosure state that knows it is not data

Collapsing an area in the sidebar is the kind of thing an app gets subtly wrong all the time — by storing it next to the data, by keying it on a position, or by syncing it. Things gets all three right.

**It is not in the database.** A full-table capture across a collapse — every table, row count and content digest — comes back **byte-identical**. No column moves, no `userModificationDate` bump, nothing for the sync layer to notice. The state lives alone in the group-container preferences plist as `collapsedAreaUUIDs`.

**It is keyed by uuid, not by index.** The stored value is the area's identity, so reordering the sidebar, renaming an area, or adding one above it cannot silently transfer a fold onto a different area. The obvious cheap implementation — remembering "row 4 is collapsed" — breaks the moment the very feature it sits next to (drag-reordering areas) is used.

**And it is per-device on purpose.** Because it is a preference rather than a record, a Mac with a laptop-sized window can keep a big area folded while the same account on another machine shows it open. Collapsing is a statement about *this screen*, and Things treats it as one. The flip side — that it therefore survives a relaunch, silently and locally — is exactly what makes it safe to borrow: a driver can fold a section, do its work, and hand the sidebar back with nothing having reached the user's other devices in between.

The toggle itself is honest too: a persistent AX node with a real 18×18 frame (not a hover-drawn affordance that vanishes when automation looks at it), and a click on it is exactly reversible — a 22-row section to 2 and back, four times running, with no alert beep, no focus change, and no window churn. Evidence: [lab/sbcol1-sidebar-collapse.md](lab/sbcol1-sidebar-collapse.md) §2–§3. Things 3.23.

## The content list virtualizes its accessibility tree; the sidebar deliberately does not

Two lists, two opposite choices, and both are the right one.

Open a project holding **400 to-dos** and ask its `AXTable` for its rows: you get **one**. Open Anytime — every unscheduled item in the database — and you get **27**, roughly a screenful. The content list materializes accessibility rows for what is on screen and nothing more. The **sidebar**, sitting beside it, exposes **all 85 of its rows at once**, including the ones scrolled far out of view, each with a real, correct, off-screen frame (an `AXTable` whose own frame is 1,899 pt tall inside a 613 pt viewport).

That asymmetry is not sloppiness on one side. A content list is unbounded — it is the user's data — so materializing it eagerly would make every assistive client pay for the size of the database. A sidebar is bounded by the number of areas and projects a person keeps, and it is the app's *navigation*: a screen reader needs to know what is in it without scrolling through it, and a drag needs to know where a row will land before it gets there. Things gave each list the treatment its role calls for.

The practical consequence for anything automating Things: **the cost of reading the sidebar is a function of the sidebar, not of what the user happens to have open.** We assumed the opposite and built a campaign cell to prove it — a 400-item project versus a small area view, with `AXEnhancedUserInterface` forced on and off — and the numbers came back flat, because the app had already handled it. Evidence: [lab/sbres1-sidebar-resolution.md](lab/sbres1-sidebar-resolution.md) §5. Things 3.23 / 3.23.1.

## The sidebar exposes every row AND a bounded window onto them — you are not forced to choose

The section above is only half the story, and the missing half is the generous one. Yes, the sidebar materializes all 174 of its accessibility rows including the off-screen ones, because navigation should be readable without scrolling through it. But the same `AXTable` also advertises **`AXVisibleRows`** — and it is honest: asked while 28 rows sit in a 613pt band, it returns **exactly those 28**, with correct frames, against `AXRows`' full 174.

That is a real design decision rather than a freebie. `NSTableView` offers the attribute, but an app that draws its own rows has to keep it truthful as the list scrolls, and plenty do not — they return everything, or nothing, or a stale window. Things keeps both answers correct at once, which lets a client pick the one its job needs: a screen reader that wants the whole structure asks for `AXRows`, and a client that only cares what the user can see right now asks for `AXVisibleRows` and pays for a screenful.

The difference is not small. Harvesting the full sweep at depth 2 costs **862 AX round-trips / 629ms** in a VM; harvesting `AXVisibleRows` the same way costs **78 / 44ms** — and, more importantly, it is O(viewport) instead of O(list), so it stays flat as the user's sidebar grows. On the field host behind #676, where one round-trip costs ~18.6ms against the lab's 0.73ms, that is the difference between a 16-second read and a 1.5-second one.

The same census turned up a second courtesy. Sidebar row heights are **constant per kind** — 24pt for area, project and built-in list rows, 16pt for the spacer rows — with zero variance across 174 rows, including an area holding no projects and an area that is collapsed. And the built-in rows carry **locale-independent** `AXImage` descriptions: `Source Inbox`, `Source Today`, `Source Upcoming`, `Source Anytime`, `Source Someday`, `Source Logbook`, `Source Trash`. Between the two, a client can work out where every row *will* be, and tell the fixed rows from the user's own, without reading one word of localized text. Evidence: [lab/sbchv1-chevron-budget.md](lab/sbchv1-chevron-budget.md) §0, §3, §7. Things 3.23.

## 9. A scroll bar that is hidden from you but never from automation

macOS has hidden scroll bars by default on trackpad Macs for over a decade. The overlay bar fades in when you scroll and disappears again, and a great many apps let their accessibility tree fade with it — the element is gone, or present with a value nothing will accept.

Things' sidebar scroll bar is there the whole time. Under `AppleShowScrollBars` set to `Always`, `Automatic`, or `WhenScrolling` — the laptop default, where the bar is invisible on screen — the `AXScrollBar` is a direct child of the scroll area, reports its position, answers `AXUIElementIsAttributeSettable(AXValue)` with YES, and **accepts a write**. Setting it moves the list, `AXError = 0`, on a mapping that is exactly linear across the whole range: 0.0 → 0.5 and 0.5 → 1.0 each moved the content 1,172pt, and 1.0 → 0.0 returned all 2,344pt of it.

That is the difference between a decoration and a control. A screen-reader user driving Things by keyboard, a switch-control user, and an automation client all need to move a list without a pointer, and the visual treatment of the scroll bar is irrelevant to every one of them. Things kept the two questions separate — *should this be drawn?* and *should this work?* — and answered the second one yes.

It mattered here more than usual. The driver had been scrolling the sidebar with synthesized wheel events, which macOS delivers to whatever the pointer happens to be over; with the cursor anywhere else, six clicks moved the sidebar zero pixels, silently. The app had a better mechanism exposed the entire time. Evidence: [lab/sbscr1-sidebar-scroll.md](lab/sbscr1-sidebar-scroll.md) §2, §4. Things 3.23.

## 10. The accessibility notifications are complete, prompt, and quiet

Everything above is about what Things will *tell you if you ask*. This is about what it tells you **without being asked**, which turns out to be nearly everything, and it is the rarer courtesy.

Register an `AXObserver` on the app, the sidebar table, its scroll area, the Repeat sheet and the sheet's cadence group, for fifteen notification classes. All twenty-three registrations are accepted (`AXError 0`) — no silent `kAXErrorNotificationUnsupported`, which is the usual outcome on an app that draws its own views. Then act, and time what arrives:

| what you do | what the app says, unprompted | how long it takes |
|---|---|---:|
| write the scroll bar's `AXValue` | `AXValueChanged` on the `AXScrollBar` | **6.5 ms** |
| click a disclosure chevron | `AXRowCountChanged` on the table, **one per row folded** (65 of them) | ~62 ms after the gesture |
| open the Repeat dialog | `AXCreated` **and** `AXSheetCreated` on the `AXSheet` | 438 ms (the app's own presentation) |
| press a pop-up button | `AXMenuOpened` on the `AXMenu` | **5.1 ms** |
| set `AXFocused` on a text field | `AXFocusedUIElementChanged` on that field | **27.6 ms** |
| type a digit into it | `AXValueChanged` on the field | **79 ms** |
| type a digit with focus elsewhere | *nothing* | — |

And, armed for three seconds with nothing happening: **zero events**. Not one stray `AXValueChanged` from an animation, a timer, or a background refresh.

Three things are being done well here at once, and each is a decision someone had to make.

**The silence is as engineered as the noise.** An app that posts a notification on every internal tick is technically compliant and practically useless — a screen reader has to filter it, and an automation client cannot tell a state change from a heartbeat. Things says nothing until something a user would notice has happened. That is what makes the 6.5 ms and the 5.1 ms usable numbers rather than lucky ones.

**The fold announces itself per row rather than in aggregate**, which reads at first like chattiness and is not: `AXRowCountChanged` is defined per change, and a client that wants the aggregate gets it by debouncing, while a client that wants to follow the animation can. The information is not thrown away in the name of tidiness.

**The last line of that table is the subtle one.** A keystroke that lands in the focused field is announced; a keystroke that lands nowhere is not. An automation client can therefore learn that its input went astray **without reading anything to find out** — the absence is the signal. Very few apps are careful enough about *when* to post `AXValueChanged` for that inference to be safe.

The practical consequence for us is a whole class of code we did not need to write. Our drivers settle by re-reading a surface until two reads agree, and on the maintainer's Mac each of those reads of the sidebar costs about 115 ms per row realized. The app has been offering to just tell us, in single-digit milliseconds, the entire time — including for the one case our own settle got wrong (a rebuilt field that reports a stable shape before it will take focus: `AXFocusedUIElementChanged` answers exactly that question). Evidence: [lab/vopat1-screen-reader-pattern.md](lab/vopat1-screen-reader-pattern.md) §4. Things 3.23.

The one gap, recorded for completeness rather than as a complaint: **`AXLayoutChanged` never fires**, including when the Repeat dialog's cadence group tears down three controls and builds nine in their place. A client wanting to know that a container finished rebuilding has to assemble it from `AXValueChanged` on the control it set plus the `AXUIElementDestroyed` burst — both of which do arrive, together, at the right instant.

---

---

## 11. The sidebar renders the drop it is about to make — into the accessibility tree

Pick a sidebar area up and hold it. Things does not merely dim the row and wait: it takes the whole group out of the list (the area row and every project row under it) and opens a **48 pt landing gap** where the drop would go — and it *moves that gap* as the pointer moves, so at every instant the list on screen is the list you would get if you let go. It is the ordinary courtesy of a good drag, and Things does it without a stutter.

The part worth the entry is that **all of it is in the accessibility tree.** The gap is real rows with real frames; a client reading `AXRows` mid-gesture sees the same arrangement a sighted user sees, and can therefore answer "where will this land?" *before* committing to the drop. Nothing in AppKit obliges an app to keep its drag preview accessible — a drop indicator drawn straight into a custom view would be invisible to every assistive client, which is what most apps ship — and Things' sidebar is entirely custom-drawn, so this is a choice rather than a freebie.

There is a second, quieter piece of care underneath. The app resolves the pointer against the list **without** the gap — the collapsed layout — and only then draws the gap at the slot it picked. That is the right order: it means the insertion point is a function of where your hand is, not of a layout the app itself just changed, so the gap cannot chase the pointer into an oscillation. Anyone who has written a reordering list knows how easy the other way round is to get wrong.

And a third: when the lift shortens a list that was scrolled to its bottom, the app reduces the scroll offset to keep the content pinned rather than leaving a strip of empty space under the last row.

The measurements, both builds, both group sizes:

```
Things 3.23     group 112 pt (area + 3 projects + spacer):  every row below shifts -64 pt
Things 3.23.3   group  40 pt (area + spacer, no projects):  every row below shifts  +8 pt
                                          derived gap in both cases: 48 pt
```

`static − span + 48` in both directions, including the case where the placeholder is *larger* than what it replaced and the list below moves **down**. Rows above the gap sit at `static − span`, rows below it at `static − span + 48`; the boundary between the two classes is exactly the pointer.

The bounded credit, because this project needed it the hard way: the gap is not *labelled*. It is two ordinary 24 pt rows with no role, subrole or description distinguishing them from any other empty row, so a client can only find it by diffing the live table against the layout it expects — which is what [DRPLC1](lab/drplc1-drop-slot.md) ended up doing. An `AXSubrole` on the placeholder would turn a diff into a read. Evidence: [lab/drplc1-drop-slot.md](lab/drplc1-drop-slot.md) §1–§3 (DRPLC1, 2026-09-04). Things 3.23 (golden-v4) and 3.23.3.

## 12. Adopting Apple's `reminders` schema whole — and refusing, out loud, the two parameters that would have lied

Things 3.24 adopts Apple's `reminders` App Intents schema domain in full: all five actions Apple defines (`createReminder`, `updateReminder`, `deleteReminders`, `createList`, `createSection`), all four entities it needs, three `OpenIntent`s, and the two enums. Adopting a system schema is not a free lunch — it is a signature you must match exactly, including parameters for features your app does not have.

Two of those parameters describe things Things has no model for. `locationTrigger` is a geofence; Things has no geofences. `recurrence` is a `Foundation.Calendar.RecurrenceRule`, an RFC-5545 rule — and Things' repeat vocabulary is *larger* than RFC 5545 in the one direction that matters most to its users: **repeat N days after completion**, which `Calendar.RecurrenceRule` cannot express at all (the type is a pure function of a start date and a calendar pattern; there is no completion anchor, and no `EXDATE` for the exception mechanism Things also has).

The tempting shortcut is to accept the parameter and do something approximately right — drop the rule on the floor, or convert an after-completion series into the nearest fixed schedule. Either would produce a to-do that looks correct in the assistant's confirmation and is quietly wrong in the app forever. Cultured Code did neither. `ThingsCommon` carries a purpose-built error type with exactly three cases —

```
TAIRemindersError: invalidList, locationTriggerUnsupported, recurrenceUnsupported
    "Invalid list."
    "Adding a location trigger is not supported."
    "Adding a recurrence is not supported."
```

— each `CustomLocalizedStringResourceConvertible`, i.e. each written to be *spoken back to the user* by Siri. The app declares the full schema so it can be called at all, and then tells you, in a sentence, the one thing it will not do. That is the honest version of the trade-off, and it is the harder one to ship.

The mapping underneath is its own small piece of modeling. Apple's vocabulary is list / section / reminder; Things' is Inbox / area / project / heading / to-do, with a fourth "belongs to nothing" bucket. Things' answer: a *list* is the Inbox, an area (`area-…`), a project (`project-…`) or a synthetic `noList`; a *section* is a heading; a *reminder* is a to-do. Ten new Spotlight glyphs ship alongside to render each of those cases correctly, including per-status to-do and project artwork — the mapping is not just accepted, it is illustrated.

The bounded credit: Apple's reminder entity has `isCompleted` and nothing else, while Things has three states (`open`, `completed`, `canceled`). The entity carries a non-schema `isCanceled` member and Things ships `Spotlight-ToDo-Canceled` artwork for it, so the app clearly knows the difference — but the schema has no slot to say so, and what the assistant is told about a canceled to-do is ambiguous by construction. That one is Apple's to fix, not Cultured Code's.

Evidence: [lab/ai324-app-intents-catalog.md](lab/ai324-app-intents-catalog.md) §2.3–§4 (AI324, 2026-09-14, static bundle inspection). Things 3.24 build 32400006 vs 3.23.3 build 32303001.

## 13. An MCP tool built by someone who has watched an agent misbehave — a paginated read whose pages are a frozen snapshot, and a description that says so

Things 3.23 quietly shipped an in-process MCP server (off behind an internal flag; [MCPSRV1](lab/mcpsrv1-static-recon.md)). It exposes exactly one tool, `GetTodayList`, and the interesting part is not that it exists — it is that the model-facing copy and the implementation were designed together, against a failure mode you only learn about by watching real agents.

The description, verbatim from the binary:

> Returns the contents of the user's Today list in Things as ThingsJSON. Results are paginated; call repeatedly with the returned cursor until nextCursor is absent to retrieve all items. **Stopping at the first page will likely miss results.** Pagination is an internal detail of this tool — **do not ask the user whether to fetch more pages, just keep calling until done.** Cursors expire after a short time and **must not be stored or reused across separate interactions.**

Every one of those three sentences is a scar. Models stop at page one and answer confidently from a partial list; models surface pagination to the user as a question ("shall I fetch the rest?"), which is noise about an implementation detail; models cache an opaque token and replay it in a later conversation. The tool description is the only place a server gets to push back on any of that, and this one spends most of its 463 bytes doing exactly that, in imperative model-facing language rather than API prose. Compare the parameter description, which is written for the *caller* and not the *user*: "Opaque pagination cursor returned by a previous call. Omit to fetch the first page."

What makes it craft rather than a good comment is that the implementation earns the claims. The session holds a `PaginatedThingsJSONResult` carrying `{toolName, nextCursor, callContext, items, expiryTask}` — the **materialized item list**, not an offset — and the call context (`THCThingsMCPToolCallContext`) pins `todayDate`, `todayDateCurrentTime`, `logDate`, `locale` and `timeZone` at the moment the first page is asked for. So a cursor is a handle into a **frozen answer**, and page 4 of a Today list is consistent with page 1 even if the day rolled over, an occurrence spawned, or the user checked something off in between. In an app whose defining design choice is that lists are *derived at render time from the wall clock* (§1), a paginated read is precisely where that purity would tear — and this is the one place it is deliberately not allowed to. The `expiryTask` is the other half of the bargain: the snapshot reaps itself, which is why the description can promise that a stored cursor will fail rather than quietly return stale rows. It fails with its own sentence, too — "Cursor is invalid or has expired." — instead of an index error.

A smaller note in the same spirit, one layer down. The JSON-RPC stack this rides on (`FoundationAdditions`) ships three interchangeable channels — `FAJSONRPCChannel_StreamSocket`, `FAJSONRPCChannel_FileHandle` (the stdio shape) and `FAJSONRPCChannel_InMemory` — behind one `FAJSONRPCChannel` protocol. The in-memory one exists so the entire server, handshake and all, can be exercised in a unit test with no socket, no file descriptors and no process boundary. That is the difference between a feature-flagged experiment and something built to be maintained.

And a third note, which only a failed attack could establish: **the gate is real.** Shipping an unfinished internal feature inside a public binary is normal; shipping it so that an outsider who has fully reverse-engineered the switch still cannot throw it is not. The flag's activation is an `NSUserDefaults` key derived by XOR from a constant sitting in plain sight in the binary — so the obvious assumption, and the one this project made, is that deriving the key is the whole job. It is not. With the key correctly derived and written into the app's own app-group preferences, where it persists across relaunches beside `uriSchemeEnabled`, Things starts and holds zero unix sockets; the same is true of two other defaults-activated flags. Whatever actually admits a feature — most likely an in-app toggle reachable only from a panel gated on a Cultured Code account — is not something a `defaults write` can reach. The obfuscation is a speed bump, as phase 1 said; the thing behind it is a lock.

Evidence: [lab/mcpsrv1-static-recon.md](lab/mcpsrv1-static-recon.md) §2–§4 (MCPSRV1 phase 1, 2026-09-14, static bundle inspection) and [lab/mcpsrv1-guest-probe.md](lab/mcpsrv1-guest-probe.md) §4–§6 (phase 2, 2026-09-14, golden-v5 guest). Things 3.24 build 32400006; byte-identical in 3.23 build 32300036, where it first shipped.

## 14. The custom-drawn rows learned to say what they are (Things 3.25)

Things draws its list rows and sidebar rows itself rather than out of stock AppKit controls, and through 3.24 that showed in the accessibility tree: almost every leaf inside a row was an `AXUnknown` carrying an `AXDescription` (`Checkbox`, `More. <heading title>`, `Inbox. 2 to-do's.`), which a screen reader can read but cannot classify, and the list header's title was an editable `AXTextArea`. Things 3.25, the release that added touchscreen input, re-roled those leaves. The row checkbox is now an `AXButton` with the VoiceOver hint *"Double-tap to mark as completed."*; the heading's ellipsis is an `AXButton` still titled `More. <title>`; sidebar entries are `AXButton`s whose labels and counts are `AXStaticText`; and the remaining anonymous `AXUnknown` leaves in the main window fell from 133 to 7 at launch.

What makes it worth recording is what did NOT move. The table, its 31 rows and 31 cells, the scroll areas, every element's `AXDescription`, and the frames are the same, so anything that addressed a row by its description or by its position keeps working; and the Repeat and Reschedule dialogs, which were already stock AppKit controls, are untouched to the pixel. The change gives assistive technology real roles without moving any landmark existing automation steers by. It is also the honest shape of a touch release: a double-tap hint is the iOS VoiceOver idiom, now on the Mac rows that a finger can reach.

Evidence: [lab/gv6-325-campaign.md](lab/gv6-325-campaign.md) §5 (GV6AX, the same AX census on golden-v4 / 3.23, golden-v5 / 3.24 and golden-v6 / 3.25 build 32500008, macOS 15.7.7 guests, 2026-11-24).

## 15. A repeating project's repeat bar reads the whole rule aloud, and its popovers say what they are

In a repeating project's template, the bar under the title is labeled with the rule itself, in the words a person would use: `Repeat every week on Friday – Jul 10, Jul 17, Jul 24, …`, `Repeat every week on Friday – Paused`, `Repeat 2 weeks after the previous project has been completed – Waiting`. A screen reader gets the rule, its next dates and its state from one element, without opening anything. The custom popovers the app draws for itself also carry identifiers that name them (`RepeatingTaskPopUpMenuComponent-…`, `ActionGroupPopUpMenu-…` for a heading's `…`, `MovePopUpDialog-…` for the Move… picker). On 3.25 the bar is also a real `AXButton` that opens its popover on `AXPress`. So an assistive client can tell which surface is open without guessing from geometry. things-api's drives use exactly these landmarks: the bar is found by the start of its label, and the picker by its identifier.

Evidence: [lab/uifix1-repeat-bar-and-picker.md](lab/uifix1-repeat-bar-and-picker.md) §1.2–§1.3 (UIFIX1 census, golden-v5 / 3.24 build 32400006 and golden-v6 / 3.25 build 32500008, macOS 15.7.7 guests, 2026-11-24).

## 16. One re-entry rule, kept exactly, across every way a row can arrive (SFORD1, 2026-11-30, golden-v6 / Things 3.25 build 32500008)

Whatever moves a to-do — a URL `list-id=`, an AppleScript `move … to list "Inbox"`, a `when=` change of stage — Things decides where it lands by what KIND of place it lands in, and nothing else: a project root or a heading puts it after the last row, the Inbox, a loose list or an area's direct members put it before the first, always exactly 1000 away (captured through the shipped CLI on 3.25: `1000 → 2000` into a project and under a heading, `−2000 → −3000` into an area, `−2510 → −3510` into the Inbox), and a move into the place the row already is moves nothing. SIT7 measured the same rule on 3.22.11 in July, and the o-suite's O22–O30 rows have re-locked it on every golden since. A rule that simple and that stable is what made it possible to write it into the simulator from six captured numbers and have every order case agree with the real app on the first run after ([lab/sford1-order-and-view-parity.md](lab/sford1-order-and-view-parity.md) §2.1).

## Edge cases this project routed through

Project-side context: the modeling problems the app's craft created for us. Brief by design — the app engineering above is the star; these are where we had to build to match it.

- **Dual-citizen ordering axes.** `index` and `todayIndex` are **independently writable** columns (`todayIndex` relative to `todayIndexReferenceDate`, re-sorted daily; `index` the flat sequence). A single row can be an ordered member of two axes at once — a deadline-forecast someday row carries a distinct non-zero `todayIndex` in its Upcoming day-block *and* a distinct `index` in its container, in opposite directions (oddities §9o). Our reader and reorder planner treat the axis as a function of the view, not the row. See [atlas/schema-v26.md](atlas/schema-v26.md) (`todayIndex`) and [lab/upcdl-deadline-axis.md](lab/upcdl-deadline-axis.md).
- **Heading lifecycle trinary.** A heading is not open-or-closed but **open / archived-unswept / archived-swept**, and the three states reorder, render, and reopen differently (HEADSORT). We model all three rather than collapsing to a boolean. See [lab/headsort-heading-lifecycle-reorder.md](lab/headsort-heading-lifecycle-reorder.md) and oddities §5o.
- **Repeating-template invisibility and the identity-replacement rule.** Templates are invisible to list reads but addressable by id (oddities §5e), their children look plain but are behaviorally template-owned (§8n), and "make repeating"/convert are **identity replacements** that mint a new uuid (§8g). We surface hidden-template content with an explicit marker (the `(↻ Project)` glyph on TTY, a flat `projectIsTemplate` sibling in JSON) so a search hit for the wrong twin is at least distinguishable — the fix oddities §8o asks Cultured Code for. See [lab/rsim-results.md](lab/rsim-results.md).
- **Multi-timezone modeling.** Because every list is derived against the device clock (§1) and no stored stamp satisfies every viewer, we thread the consumer's zone (`THINGS_TZ`/`tz`) through membership *and* label formatting, normalize date-only inputs to **noon in the effective zone** (robust across viewers where midnight slips a day), and fail closed on an invalid zone. See [reference/timezones.md](reference/timezones.md) §2/§6 and [src/model/dates.ts](../src/model/dates.ts).
