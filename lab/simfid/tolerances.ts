// SIMFID declared tolerances — the probe-proven app nondeterminism that must NOT
// count as a fidelity failure. Each is a named predicate over a single field
// difference plus the row's merged (sim∪app) normalized fields, so a tolerance
// can tell, e.g., a subtree CHILD row from the top-level instance row.
//
// Adding a tolerance is a deliberate act: it declares "the real app is
// nondeterministic here (evidence ref), so present-or-absent both pass." Never
// add one to paper over a genuine applier divergence — that is a DIVERGENT the
// suite must report.

import type { CellValue } from "./types.ts";

export interface ToleranceContext {
  table: string;
  placeholder: string;
  field: string;
  sim: CellValue | "—";
  app: CellValue | "—";
  /** The row's merged normalized fields (app wins; sim fills gaps) — role context. */
  rowFields: Record<string, CellValue>;
  /** The case is an order case (cases.ts `order`), whose routes differ by design on ≥3.23. */
  orderMode?: boolean;
  /** Order cases: the fixture titles of the rows the case's containers order. */
  orderTitles?: ReadonlySet<string>;
}

/** The fixture title a `todo:<title>#<n>` placeholder names, or null for any other kind. */
const todoTitleOf = (placeholder: string): string | null => {
  const m = /^todo:(.*)#\d+$/.exec(placeholder);
  return m === null ? null : (m[1] ?? null);
};

export interface Tolerance {
  name: string;
  /** Probe evidence that justifies tolerating this. */
  evidence: string;
  applies(ctx: ToleranceContext): boolean;
}

const isTemplatePlaceholder = (v: CellValue | "—"): boolean =>
  typeof v === "string" && (v.startsWith("project:") || v.startsWith("todo:"));

/**
 * Whether a normalized wall-clock cell actually CARRIES a timestamp. Wall-clock
 * columns normalize to either `date:<iso>` (present) or `null` (absent); a field
 * changed on one side only surfaces as `"—"` (absent). Only a value-vs-value
 * bucket difference is clock jitter — a present-vs-absent difference is
 * structural and must NOT be tolerated.
 */
const isTimestampPresent = (v: CellValue | "—"): boolean =>
  typeof v === "string" && v.startsWith("date:");

/** Whether the row is an INSTANCE (carries a template back-link) — not a plain child. */
const rowIsInstance = (f: Record<string, CellValue>): boolean =>
  f["rt1_repeatingTemplate"] !== null && f["rt1_repeatingTemplate"] !== undefined;

/** Whether the row is a subtree CHILD (filed under a project/heading). */
const rowIsChild = (f: Record<string, CellValue>): boolean =>
  (f["project"] !== null && f["project"] !== undefined) ||
  (f["heading"] !== null && f["heading"] !== undefined);

export const TOLERANCES: Tolerance[] = [
  {
    // The headline tolerance. RSIM-R C2 / RSIM-S S1d: at BOTH convert and
    // next-occurrence spawn, the app stamps a per-child instance→template
    // `rt1_repeatingTemplate` link on a NONDETERMINISTIC subset of subtree
    // children (6/7, 5/7, 6/6 across consecutive spawns of one series; headings
    // never linked). The simulator emits PLAIN instance-side children (link
    // absent). So on a subtree CHILD row, this field being present on one side
    // and absent on the other is expected — never assert it.
    name: "rt1-child-backlink",
    evidence: "RSIM-R C2 / RSIM-S S1d (docs/lab/rsim-results.md)",
    applies(ctx) {
      if (ctx.field !== "rt1_repeatingTemplate") return false;
      if (!rowIsChild(ctx.rowFields)) return false; // only subtree children, not the top-level instance
      const oneNull = ctx.sim === null || ctx.app === null;
      const oneTemplate = isTemplatePlaceholder(ctx.sim) || isTemplatePlaceholder(ctx.app);
      return oneNull && oneTemplate;
    },
  },
  {
    // RSIM: a minted INSTANCE row carries a junk uninitialized
    // `rt1_nextInstanceStartDate=69760` sentinel; only the TEMPLATE's next-date
    // drives generation. The simulator leaves the instance's value NULL/0.
    // Ignore this column's value on any instance row.
    //
    // KEPT UNDER v27, deliberately (2026-08-22 re-certification). Things 3.23's
    // 26→27 migration NULLs `rt1_nextInstanceStartDate` on every non-template row
    // (GV4 §2.1), so a MIGRATED instance carries NULL on both sides. But that is a
    // statement about the migration, not about what 3.23 writes when it mints a
    // FRESH instance — nothing has measured that, and every app-side golden this
    // tolerance currently fires against (the rsim-evidence recurrence/subtree
    // family) was captured under ≤3.22, where the sentinel is real. Removing it
    // would silently re-classify those five rows as DIVERGENT against their own
    // banked evidence. It is retired only when an AX-capable 3.23 clone drive
    // shows a freshly minted instance carrying NULL.
    name: "instance-next-sentinel",
    evidence:
      "RSIM (docs/lab/rsim-results.md — instance junk next=69760); still ≤3.22-derived under v27 (GV4 §2.1)",
    applies(ctx) {
      return ctx.field === "rt1_nextInstanceStartDate" && rowIsInstance(ctx.rowFields);
    },
  },
  {
    // Ordering indexes are compared as ranks; a residual rank difference (the app
    // assigns real list positions, the simulator hardcodes 0) is not a fidelity
    // fact. Normalization already ranks inserts / masks changes; this absorbs any
    // remainder.
    name: "index-rank",
    evidence: "SIMFID spec (indexes compared as ranks)",
    applies(ctx) {
      return ctx.field === "index" || ctx.field === "todayIndex";
    },
  },
  {
    // Creation/modification/stop timestamps are bucketed to the local date, not
    // compared exactly (the app backdates a minted instance to occurrence
    // midnight; the simulator stamps write-time — same pinned day, different
    // seconds). Absorb a residual bucket difference ONLY when BOTH sides carry a
    // timestamp — a present-vs-absent difference (one side has a stop/creation
    // date the other lacks) is a STRUCTURAL fidelity fact the suite must report,
    // not clock jitter (e.g. a completed pre-state whose stopDate one side never
    // clears — see simfid-results §finding).
    name: "wallclock-bucket",
    evidence: "SIMFID spec (timestamp bucket jitter, present-on-both-sides only)",
    applies(ctx) {
      const isWallclock =
        ctx.field === "creationDate" ||
        ctx.field === "userModificationDate" ||
        ctx.field === "stopDate";
      return isWallclock && isTimestampPresent(ctx.sim) && isTimestampPresent(ctx.app);
    },
  },
  {
    // ROUTE-DEPENDENT modification stamp on an order case (SFORD1). Under the
    // simulator fence the reorder planner treats the private native reorder as
    // available (src/write/reorder.ts `nativeReorderAvailable` — deliberate, so the
    // bench is host-independent) and the simulator's native re-rank is
    // userModificationDate-SILENT, the measured native law (ORD-13, LOGSORT). On
    // Things ≥3.23 that command is inert, so the real CLI runs the SIT7 fallback
    // (PROJROOT / INBOXBACK / SOMEBACK) or the when= bounce, and every one of those
    // legs is a URL field-write or an AppleScript move that bumps the stamp (SIT7,
    // ORD-15/16). So an ordered row the APP re-stamped and the SIMULATOR left alone
    // is the route, not the applier. Narrow on purpose: order cases only, this one
    // column, only rows the case's containers order, only app-bumped-to-a-date vs
    // sim-unchanged. The reverse (the sim bumping a row the app left alone) is a
    // DIVERGENT, and so is any difference in the order itself.
    name: "reorder-route-umd",
    evidence:
      "SFORD1 (docs/lab/sford1-order-and-view-parity.md); ORD-13 native umd-silent vs SIT7/ORD-15/16 fallback legs",
    applies(ctx) {
      if (ctx.orderMode !== true || ctx.field !== "userModificationDate") return false;
      const title = todoTitleOf(ctx.placeholder);
      if (title === null || ctx.orderTitles?.has(title) !== true) return false;
      return ctx.sim === "—" && isTimestampPresent(ctx.app);
    },
  },
];

/** The first tolerance that absorbs this difference, or null. */
export function matchTolerance(ctx: ToleranceContext): Tolerance | null {
  return TOLERANCES.find((t) => t.applies(ctx)) ?? null;
}
