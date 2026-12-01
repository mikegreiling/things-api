/**
 * SIMFID ORDER MODE (SFORD1) unit tests: the container projection, the order-
 * column strip, and the order-mode comparator — start-order fixture check, final-
 * order divergence, one-sided changed rows judged field by field, and the
 * `reorder-route-umd` tolerance's narrowness. Synthetic snapshots only.
 */
import { describe, expect, it } from "vitest";

import { compareDeltas } from "../../lab/simfid/compare.ts";
import { projectCase, projectOrder, stripOrderColumns } from "../../lab/simfid/order.ts";
import type { CellValue, DbSnapshot, NormalizedDelta } from "../../lab/simfid/types.ts";

const task = (title: string, f: Record<string, CellValue>): Record<string, CellValue> => ({
  type: 0,
  title,
  status: 0,
  trashed: 0,
  start: 1,
  startBucket: 0,
  index: 0,
  todayIndex: 0,
  todayIndexReferenceDate: null,
  ...f,
});

const snap = (rows: Record<string, Record<string, CellValue>>): DbSnapshot => ({ TMTask: rows });

describe("projectOrder", () => {
  it("sorts the named rows on index and ignores everything else", () => {
    const s = snap({
      u1: task("A", { index: 10 }),
      u2: task("B", { index: -5 }),
      u3: task("Other", { index: -99 }),
      u4: task("C", { index: 3, trashed: 1 }),
    });
    expect(projectOrder(s, { label: "x", axis: "index", titles: ["A", "B", "C"] })).toEqual([
      "B",
      "A",
    ]);
  });

  it("reports a TIE as one group rather than resolving it by title", () => {
    const s = snap({
      u1: task("B", { index: 0 }),
      u2: task("A", { index: 0 }),
      u3: task("C", { index: 1 }),
    });
    expect(projectOrder(s, { label: "x", axis: "index", titles: ["A", "B", "C"] })).toEqual([
      "A = B",
      "C",
    ]);
  });

  it("the today axis is the Today comparator: startBucket, then tiRef DESC, then todayIndex", () => {
    const s = snap({
      e: task("Eve", { startBucket: 1, todayIndex: -999, todayIndexReferenceDate: 9 }),
      old: task("Old", { todayIndex: -500, todayIndexReferenceDate: 5 }),
      new1: task("New1", { todayIndex: 3, todayIndexReferenceDate: 9 }),
      new2: task("New2", { todayIndex: 1, todayIndexReferenceDate: 9 }),
    });
    expect(
      projectOrder(s, { label: "t", axis: "today", titles: ["Eve", "Old", "New1", "New2"] }),
    ).toEqual(["New2", "New1", "Old", "Eve"]);
  });

  it("projectCase projects before AND after per label", () => {
    const before = snap({ a: task("A", { index: 1 }), b: task("B", { index: 2 }) });
    const after = snap({ a: task("A", { index: 3 }), b: task("B", { index: 2 }) });
    expect(projectCase([{ label: "p", axis: "index", titles: ["A", "B"] }], before, after)).toEqual(
      { p: { before: ["A", "B"], after: ["B", "A"] } },
    );
  });
});

describe("stripOrderColumns", () => {
  it("drops index/todayIndex/tiRef from inserts and changes, and drops rows left with no change", () => {
    const d: NormalizedDelta = {
      inserted: [
        {
          placeholder: "todo:X#0",
          table: "TMTask",
          fields: { title: "X", index: "rank:0", todayIndexReferenceDate: 7 },
        },
      ],
      deleted: [],
      changed: [
        {
          placeholder: "todo:A#0",
          table: "TMTask",
          fields: [{ field: "index", before: 1, after: 2 }],
        },
        {
          placeholder: "todo:B#0",
          table: "TMTask",
          fields: [
            { field: "todayIndex", before: 1, after: 2 },
            { field: "start", before: 0, after: 1 },
          ],
        },
      ],
    };
    const s = stripOrderColumns(d);
    expect(s.inserted[0]?.fields).toEqual({ title: "X" });
    expect(s.changed.map((c) => c.placeholder)).toEqual(["todo:B#0"]);
    expect(s.changed[0]?.fields.map((f) => f.field)).toEqual(["start"]);
  });
});

const base = (
  order: NormalizedDelta["order"],
  changed: NormalizedDelta["changed"] = [],
): NormalizedDelta => ({
  inserted: [],
  deleted: [],
  changed,
  ...(order !== undefined && { order }),
});
const umd = (ph: string): NormalizedDelta["changed"][number] => ({
  placeholder: ph,
  table: "TMTask",
  fields: [{ field: "userModificationDate", before: "date:2026-07-05", after: "date:2026-07-05" }],
});

describe("compareDeltas — order mode", () => {
  const titles = new Set(["A", "B", "C"]);

  it("MATCH when the final orders agree, whatever numbers each route used", () => {
    const o = { c: { before: ["C", "B", "A"], after: ["B", "C", "A"] } };
    expect(compareDeltas(base(o), base(o), { orderMode: true, orderTitles: titles }).verdict).toBe(
      "MATCH",
    );
  });

  it("DIVERGENT when the final orders differ", () => {
    const sim = { c: { before: ["C", "B", "A"], after: ["C", "B", "A"] } };
    const app = { c: { before: ["C", "B", "A"], after: ["B", "C", "A"] } };
    const v = compareDeltas(base(sim), base(app), { orderMode: true, orderTitles: titles });
    expect(v.verdict).toBe("DIVERGENT");
    expect(v.differences.map((d) => d.class)).toEqual(["order"]);
  });

  it("a START-order mismatch is reported as a FIXTURE error (class order-pre)", () => {
    const sim = { c: { before: ["A", "B", "C"], after: ["B", "C", "A"] } };
    const app = { c: { before: ["C", "B", "A"], after: ["B", "C", "A"] } };
    const v = compareDeltas(base(sim), base(app), { orderMode: true, orderTitles: titles });
    expect(v.verdict).toBe("DIVERGENT");
    expect(v.summary).toContain("FIXTURE");
    expect(v.differences.map((d) => d.class)).toEqual(["order-pre"]);
  });

  it("DIVERGENT when the app capture carries no projection", () => {
    const o = { c: { before: ["A"], after: ["A"] } };
    expect(compareDeltas(base(o), base(undefined), { orderMode: true }).verdict).toBe("DIVERGENT");
  });

  it("TOLERATED(reorder-route-umd): an ordered row the APP re-stamped and the sim left alone", () => {
    const o = { c: { before: ["A", "B"], after: ["B", "A"] } };
    const v = compareDeltas(base(o), base(o, [umd("todo:A#0")]), {
      orderMode: true,
      orderTitles: titles,
    });
    expect(v.verdict).toBe("TOLERATED");
    expect(v.tolerances).toEqual(["reorder-route-umd"]);
  });

  it("is NOT tolerated the other way round (the sim re-stamps a row the app left alone)", () => {
    const o = { c: { before: ["A", "B"], after: ["B", "A"] } };
    const v = compareDeltas(base(o, [umd("todo:A#0")]), base(o), {
      orderMode: true,
      orderTitles: titles,
    });
    expect(v.verdict).toBe("DIVERGENT");
  });

  it("is NOT tolerated on a row the case does not order, nor outside order mode", () => {
    const o = { c: { before: ["A"], after: ["A"] } };
    expect(
      compareDeltas(base(o), base(o, [umd("todo:Stranger#0")]), {
        orderMode: true,
        orderTitles: titles,
      }).verdict,
    ).toBe("DIVERGENT");
    // Outside order mode a one-sided changed row stays a bare presence difference.
    const v = compareDeltas(base(undefined), base(undefined, [umd("todo:A#0")]));
    expect(v.verdict).toBe("DIVERGENT");
    expect(v.differences[0]?.class).toBe("row-missing");
  });
});
