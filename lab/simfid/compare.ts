// SIMFID comparator: two NORMALIZED deltas (sim vs app) → an OpVerdict of
// MATCH / TOLERATED(<which>) / DIVERGENT(<detail>). Every field-level difference
// is checked against the declared tolerances (tolerances.ts); a difference no
// tolerance absorbs is a divergence the suite REPORTS — a simulator bug OR
// newly-discovered app behavior. SIMFID never edits the appliers.
//
// ORDER MODE (SFORD1, an order case — cases.ts `order`): the caller has already
// stripped the order columns from both deltas (order.ts); this compares each
// declared container's projected title order instead — the START order first (a
// mismatch there is a FIXTURE error: the sim pre-state does not reproduce the
// app's), then the FINAL order. A row changed on one side only is compared field
// by field (the missing side reads "—") rather than as a bare presence
// difference, so a route-specific side effect on an unnamed sibling reaches the
// tolerance check by name instead of hiding inside "row changed by APP only".

import { matchTolerance } from "./tolerances.ts";
import type {
  CellValue,
  Difference,
  NormalizedChange,
  NormalizedDelta,
  NormalizedRow,
  OpVerdict,
} from "./types.ts";

/** Membership key for a (table, placeholder) pair. Tab-separated — never split back. */
const rowKey = (table: string, placeholder: string): string => `${table}\t${placeholder}`;

export interface CompareOptions {
  /** The case is an order case (its order columns were stripped; projections are judged). */
  orderMode?: boolean;
  /** Order cases: the fixture titles the case's containers order (tolerance scoping). */
  orderTitles?: ReadonlySet<string>;
}

/** Merge sim+app normalized field views for a row (app wins; sim fills gaps). */
function mergeFields(
  sim: Record<string, CellValue> | undefined,
  app: Record<string, CellValue> | undefined,
): Record<string, CellValue> {
  return { ...sim, ...app };
}

const fmt = (v: CellValue | "—"): string => (v === null ? "null" : String(v));

function pushFieldDiff(
  diffs: Difference[],
  cls: Difference["class"],
  table: string,
  placeholder: string,
  field: string,
  sim: CellValue | "—",
  app: CellValue | "—",
  rowFields: Record<string, CellValue>,
  opts: CompareOptions,
): void {
  if (sim === app) return;
  const tol = matchTolerance({
    table,
    placeholder,
    field,
    sim,
    app,
    rowFields,
    orderMode: opts.orderMode === true,
    ...(opts.orderTitles !== undefined && { orderTitles: opts.orderTitles }),
  });
  diffs.push({
    class: cls,
    table,
    placeholder,
    field,
    sim,
    app,
    ...(tol !== null ? { tolerated: tol.name } : {}),
    detail: `${field}: sim=${fmt(sim)} app=${fmt(app)}${tol !== null ? ` [${tol.name}]` : ""}`,
  });
}

function compareInserted(
  sim: NormalizedDelta,
  app: NormalizedDelta,
  diffs: Difference[],
  opts: CompareOptions,
): void {
  const simMap = new Map(sim.inserted.map((r) => [rowKey(r.table, r.placeholder), r]));
  const appMap = new Map(app.inserted.map((r) => [rowKey(r.table, r.placeholder), r]));
  const keys = new Set([...simMap.keys(), ...appMap.keys()]);
  for (const key of [...keys].toSorted()) {
    const s = simMap.get(key);
    const a = appMap.get(key);
    const row = (s ?? a) as NormalizedRow;
    const merged = mergeFields(s?.fields, a?.fields);
    if (s === undefined || a === undefined) {
      // A row inserted on one side only — a presence difference the suite reports.
      diffs.push({
        class: s === undefined ? "row-missing" : "row-extra",
        table: row.table,
        placeholder: row.placeholder,
        sim: s === undefined ? "—" : "present",
        app: a === undefined ? "—" : "present",
        detail:
          s === undefined
            ? `row inserted by APP only: ${row.table} ${row.placeholder}`
            : `row inserted by SIM only: ${row.table} ${row.placeholder}`,
      });
      continue;
    }
    const fields = new Set([...Object.keys(s.fields), ...Object.keys(a.fields)]);
    for (const field of [...fields].toSorted()) {
      pushFieldDiff(
        diffs,
        "inserted",
        row.table,
        row.placeholder,
        field,
        s.fields[field] ?? null,
        a.fields[field] ?? null,
        merged,
        opts,
      );
    }
  }
}

function compareChanged(
  sim: NormalizedDelta,
  app: NormalizedDelta,
  diffs: Difference[],
  opts: CompareOptions,
): void {
  const simMap = new Map(sim.changed.map((r) => [rowKey(r.table, r.placeholder), r]));
  const appMap = new Map(app.changed.map((r) => [rowKey(r.table, r.placeholder), r]));
  const keys = new Set([...simMap.keys(), ...appMap.keys()]);
  for (const key of [...keys].toSorted()) {
    const s = simMap.get(key);
    const a = appMap.get(key);
    const row = (s ?? a) as NormalizedChange;
    if ((s === undefined || a === undefined) && opts.orderMode !== true) {
      diffs.push({
        class: s === undefined ? "row-missing" : "row-extra",
        table: row.table,
        placeholder: row.placeholder,
        sim: s === undefined ? "—" : "changed",
        app: a === undefined ? "—" : "changed",
        detail:
          s === undefined
            ? `row changed by APP only: ${row.table} ${row.placeholder}`
            : `row changed by SIM only: ${row.table} ${row.placeholder}`,
      });
      continue;
    }
    const simAfter = new Map((s?.fields ?? []).map((f) => [f.field, f.after]));
    const appAfter = new Map((a?.fields ?? []).map((f) => [f.field, f.after]));
    const merged = mergeFields(Object.fromEntries(simAfter), Object.fromEntries(appAfter));
    const fields = new Set([...simAfter.keys(), ...appAfter.keys()]);
    for (const field of [...fields].toSorted()) {
      // A field changed on one side only → the other side's after-value is its
      // (unchanged) value, which we do not have here; treat absence as "—".
      pushFieldDiff(
        diffs,
        "changed",
        row.table,
        row.placeholder,
        field,
        simAfter.has(field) ? (simAfter.get(field) ?? null) : "—",
        appAfter.has(field) ? (appAfter.get(field) ?? null) : "—",
        merged,
        opts,
      );
    }
  }
}

function compareDeleted(sim: NormalizedDelta, app: NormalizedDelta, diffs: Difference[]): void {
  const simMap = new Map(sim.deleted.map((r) => [rowKey(r.table, r.placeholder), r]));
  const appMap = new Map(app.deleted.map((r) => [rowKey(r.table, r.placeholder), r]));
  const keys = new Set([...simMap.keys(), ...appMap.keys()]);
  for (const key of [...keys].toSorted()) {
    const s = simMap.get(key);
    const a = appMap.get(key);
    if ((s === undefined) === (a === undefined)) continue; // both deleted, or neither → agree
    const row = (s ?? a)!;
    diffs.push({
      class: s !== undefined ? "row-extra" : "row-missing",
      table: row.table,
      placeholder: row.placeholder,
      sim: s !== undefined ? "deleted" : "—",
      app: a !== undefined ? "deleted" : "—",
      detail:
        s !== undefined
          ? `row deleted by SIM only: ${row.table} ${row.placeholder}`
          : `row deleted by APP only: ${row.table} ${row.placeholder}`,
    });
  }
}

const list = (xs: string[]): string => `[${xs.join(", ")}]`;

/** Order mode: the start orders must agree (fixture check), then the final orders (the fidelity fact). */
function compareOrder(sim: NormalizedDelta, app: NormalizedDelta, diffs: Difference[]): void {
  const simOrder = sim.order ?? {};
  const appOrder = app.order;
  if (appOrder === undefined) {
    diffs.push({
      class: "order",
      table: "TMTask",
      placeholder: "*",
      sim: "projected",
      app: "—",
      detail: "app capture carries no order projection (re-ingest the clone run)",
    });
    return;
  }
  for (const label of [
    ...new Set([...Object.keys(simOrder), ...Object.keys(appOrder)]),
  ].toSorted()) {
    const s = simOrder[label];
    const a = appOrder[label];
    if (s === undefined || a === undefined) {
      diffs.push({
        class: "order",
        table: "TMTask",
        placeholder: label,
        sim: s === undefined ? "—" : "projected",
        app: a === undefined ? "—" : "projected",
        detail: `order[${label}]: projected on one side only`,
      });
      continue;
    }
    if (list(s.before) !== list(a.before)) {
      diffs.push({
        class: "order-pre",
        table: "TMTask",
        placeholder: label,
        sim: list(s.before),
        app: list(a.before),
        detail: `FIXTURE order[${label}] start: sim=${list(s.before)} app=${list(a.before)} — the sim pre-state does not reproduce the app's (harness, not a divergence)`,
      });
    }
    if (list(s.after) !== list(a.after)) {
      diffs.push({
        class: "order",
        table: "TMTask",
        placeholder: label,
        sim: list(s.after),
        app: list(a.after),
        detail: `order[${label}]: sim=${list(s.after)} app=${list(a.after)}`,
      });
    }
  }
}

export function compareDeltas(
  sim: NormalizedDelta,
  app: NormalizedDelta,
  options: CompareOptions = {},
): OpVerdict {
  const orderMode = options.orderMode === true;
  const differences: Difference[] = [];
  compareInserted(sim, app, differences, options);
  compareChanged(sim, app, differences, options);
  compareDeleted(sim, app, differences);
  if (orderMode) compareOrder(sim, app, differences);

  const untolerated = differences.filter((d) => d.tolerated === undefined);
  const tolerances = [
    ...new Set(differences.map((d) => d.tolerated).filter((t): t is string => t !== undefined)),
  ];

  let verdict: OpVerdict["verdict"];
  let summary: string;
  if (differences.length === 0) {
    verdict = "MATCH";
    summary = "MATCH";
  } else if (untolerated.length === 0) {
    verdict = "TOLERATED";
    summary = `TOLERATED(${tolerances.join(", ")})`;
  } else {
    verdict = "DIVERGENT";
    const heads = untolerated.slice(0, 3).map((d) => d.detail);
    summary = `DIVERGENT(${heads.join("; ")}${untolerated.length > 3 ? `; +${untolerated.length - 3} more` : ""})`;
  }
  return { verdict, tolerances, differences, summary };
}
