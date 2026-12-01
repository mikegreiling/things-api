/**
 * VIEWPAR1 judge unit tests (lab/simfid/view-parity.ts): the read verb's id
 * extraction, each named expectation doing exactly its one reshaping, and an
 * unexpected difference failing. Synthetic captures only.
 */
import { describe, expect, it } from "vitest";

import {
  type CapturedRow,
  cliOrderedIds,
  judgeCapture,
  judgeList,
} from "../../lab/simfid/view-parity.ts";

const row = (uuid: string, f: Partial<CapturedRow> = {}): CapturedRow => ({
  uuid,
  type: 0,
  title: uuid,
  status: 0,
  index: 0,
  project: null,
  heading: null,
  area: null,
  ...f,
});

const rowsOf = (...rs: CapturedRow[]): Record<string, CapturedRow> =>
  Object.fromEntries(rs.map((r) => [r.uuid, r]));

const items = (...ids: string[]) => ids.map((uuid) => ({ uuid, title: uuid }));

describe("cliOrderedIds", () => {
  it("takes item rows in document order and skips section headers", () => {
    const data = {
      sections: [
        { area: { uuid: "AREA" }, items: items("a", "b") },
        { items: [{ uuid: "c", children: { items: items("d") } }] },
      ],
      children: { evening: { items: items("e") } },
    };
    expect(cliOrderedIds(data)).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("judgeList", () => {
  it("AGREE when the verb lists the app's ids in the app's order", () => {
    const v = judgeList(
      "Inbox",
      { app: ["a", "b"], verb: "inbox", cliExit: 0, cli: { data: { items: items("a", "b") } } },
      rowsOf(row("a"), row("b")),
    );
    expect(v.ok).toBe(true);
    expect(v.fired).toEqual([]);
  });

  it("DIFFER on any unexpected order difference — Inbox has no expectations", () => {
    const v = judgeList(
      "Inbox",
      { app: ["a", "b"], verb: "inbox", cliExit: 0, cli: { data: { items: items("b", "a") } } },
      rowsOf(row("a"), row("b")),
    );
    expect(v.ok).toBe(false);
    expect(v.detail).toContain("position 0");
  });

  it("DIFFER when the verb is missing a row the app lists", () => {
    const v = judgeList(
      "Today",
      { app: ["a", "b"], verb: "today", cliExit: 0, cli: { data: { items: items("a") } } },
      rowsOf(row("a"), row("b")),
    );
    expect(v.ok).toBe(false);
    expect(v.detail).toContain("missing from the verb");
  });

  it("Anytime: project rows are set aside (the app's list is to-dos only)", () => {
    const rows = rowsOf(row("P", { type: 1 }), row("a", { project: "P" }));
    const v = judgeList(
      "Anytime",
      {
        app: ["a"],
        verb: "anytime",
        cliExit: 0,
        cli: { data: { sections: [{ items: items("P", "a") }] } },
      },
      rows,
    );
    expect(v.ok).toBe(true);
    expect(v.fired).toEqual(["anytime-projects-are-headers"]);
  });

  it("Anytime: a project's unheaded to-dos come first, then heading by heading (ours-wrong, reproduced)", () => {
    const rows = rowsOf(
      row("P", { type: 1 }),
      row("H1", { type: 2, project: "P", index: 0 }),
      row("H2", { type: 2, project: "P", index: 5 }),
      row("h2a", { heading: "H2", index: -50 }),
      row("h1a", { heading: "H1", index: -10 }),
      row("flat", { project: "P", index: 0 }),
    );
    const v = judgeList(
      "Anytime",
      {
        app: ["flat", "h1a", "h2a"],
        verb: "anytime",
        cliExit: 0,
        cli: { data: { sections: [{ items: items("P", "h2a", "h1a", "flat") }] } },
      },
      rows,
    );
    expect(v.ok).toBe(true);
    expect(v.fired).toContain("anytime-project-heading-order");
  });

  it("Anytime: index ties in one container go to uuid order — and ONLY ties", () => {
    const rows = rowsOf(
      row("Rb", { index: -940 }),
      row("Ra", { index: -940 }),
      row("z", { index: 7 }),
    );
    const tie = judgeList(
      "Anytime",
      {
        app: ["Ra", "Rb", "z"],
        verb: "anytime",
        cliExit: 0,
        cli: { data: { items: items("Rb", "Ra", "z") } },
      },
      rows,
    );
    expect(tie.ok).toBe(true);
    expect(tie.fired).toEqual(["anytime-index-tie-uuid"]);
    // A genuine order difference between rows that do NOT tie still fails.
    const notTie = judgeList(
      "Anytime",
      {
        app: ["z", "Ra", "Rb"],
        verb: "anytime",
        cliExit: 0,
        cli: { data: { items: items("Ra", "Rb", "z") } },
      },
      rows,
    );
    expect(notTie.ok).toBe(false);
  });

  it("Logbook: a logged project's own to-dos are not entries of their own; other project to-dos stay", () => {
    const rows = rowsOf(
      row("P", { type: 1, status: 3 }),
      row("c1", { project: "P", status: 3 }),
      row("Q", { type: 1 }),
      row("q1", { project: "Q", status: 3 }),
    );
    const v = judgeList(
      "Logbook",
      {
        app: ["P", "q1"],
        verb: "logbook",
        cliExit: 0,
        cli: { data: { items: items("P", "c1", "q1") } },
      },
      rows,
    );
    expect(v.ok).toBe(true);
    expect(v.fired).toEqual(["logbook-logged-project-children"]);
  });

  it("a non-zero verb exit or an unreadable app list fails", () => {
    expect(judgeList("Trash", { app: ["a"], verb: "trash", cliExit: 1, cli: null }, {}).ok).toBe(
      false,
    );
    expect(judgeList("Trash", { app: { error: "boom" }, verb: "trash" }, {}).ok).toBe(false);
  });
});

describe("judgeCapture", () => {
  it("a failed seed turns the whole capture red", () => {
    const r = judgeCapture({ failed: ["seed x exit 4"], appListNames: [], lists: {}, rows: {} });
    expect(r.ok).toBe(false);
  });
});
