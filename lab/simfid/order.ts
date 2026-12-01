// SIMFID order mode (SFORD1). Outside order mode the normalizer ranks/masks the
// order columns, because an order FACT needs a container to be meaningful and a
// single row's index carries none. An order case declares its containers
// (cases.ts `OrderSpec`); for each, both sides' before- and after-snapshots are
// projected to the ORDERED LIST OF FIXTURE TITLES the container's rows sort to,
// and those lists are what is compared. The order columns then leave the
// field-by-field delta entirely (`stripOrderColumns`), so a route that re-ranks
// with different numbers but lands the same order is not a difference, and a
// route that lands a different order always is.

import type { OrderSpec } from "./cases.ts";
import { INDEX_COLUMNS } from "./normalize.ts";
import type { CellValue, DbSnapshot, NormalizedDelta, OrderProjection } from "./types.ts";

const num = (v: CellValue | undefined): number => (typeof v === "number" ? v : 0);

/** Sort key per axis; `today` is the Today view's comparator (startBucket, tiRef DESC, todayIndex). */
function keyOf(axis: OrderSpec["axis"], f: Record<string, CellValue>): number[] {
  if (axis === "index") return [num(f["index"])];
  const tiRef = f["todayIndexReferenceDate"];
  // tiRef DESC with NULL last → negate, NULL = +Infinity.
  return [
    num(f["startBucket"]),
    typeof tiRef === "number" ? -tiRef : Number.POSITIVE_INFINITY,
    num(f["todayIndex"]),
  ];
}

const cmp = (a: number[], b: number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

/**
 * Project one container of a snapshot to its ordered title list. Rows are the
 * spec's titles among untrashed TMTask rows; rows whose keys TIE collapse into one
 * `A = B` entry (members sorted by title), so a tie is visible, never resolved.
 */
export function projectOrder(snap: DbSnapshot, spec: OrderSpec): string[] {
  const want = new Set(spec.titles);
  const rows = Object.values(snap["TMTask"] ?? {})
    .filter((f) => typeof f["title"] === "string" && want.has(f["title"]) && f["trashed"] !== 1)
    .map((f) => ({ title: f["title"] as string, key: keyOf(spec.axis, f) }))
    .toSorted((a, b) => cmp(a.key, b.key) || (a.title < b.title ? -1 : 1));
  const out: string[] = [];
  let group: { key: number[]; titles: string[] } | null = null;
  for (const r of rows) {
    if (group !== null && cmp(group.key, r.key) === 0) {
      group.titles.push(r.title);
      continue;
    }
    if (group !== null) out.push(group.titles.join(" = "));
    group = { key: r.key, titles: [r.title] };
  }
  if (group !== null) out.push(group.titles.join(" = "));
  return out;
}

/** Both sides' projections for every declared container. */
export function projectCase(
  specs: OrderSpec[],
  before: DbSnapshot,
  after: DbSnapshot,
): OrderProjection {
  const out: OrderProjection = {};
  for (const s of specs) {
    out[s.label] = { before: projectOrder(before, s), after: projectOrder(after, s) };
  }
  return out;
}

/** Remove the order columns from a normalized delta (order mode judges them by projection). */
export function stripOrderColumns(delta: NormalizedDelta): NormalizedDelta {
  const inserted = delta.inserted.map((r) => ({
    ...r,
    fields: Object.fromEntries(Object.entries(r.fields).filter(([k]) => !INDEX_COLUMNS.has(k))),
  }));
  const changed = delta.changed
    .map((c) => ({ ...c, fields: c.fields.filter((f) => !INDEX_COLUMNS.has(f.field)) }))
    .filter((c) => c.fields.length > 0);
  return {
    inserted,
    deleted: delta.deleted,
    changed,
    ...(delta.order !== undefined && { order: delta.order }),
  };
}
