/**
 * Simulator write-vector tests: drive the FULL mutation pipeline end-to-end
 * against a synthetic fixture DB, with the simulator vector applying each write
 * as SQL (no Things app). Mirrors the write-pipeline.test.ts style. Every
 * covered op asserts (a) an "ok" result, (b) the DB post-state by direct SQL,
 * and (c) an audit record appended.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createAuditWriter } from "../../src/audit/log.ts";
import type { AuditRecord } from "../../src/audit/schema.ts";
import type { ThingsApiConfig } from "../../src/config.ts";
import type { FingerprintStatus } from "../../src/db/fingerprint.ts";
import { encodePackedDate, encodeReminderTime } from "../../src/model/dates.ts";
import { decodeRecurrenceRule } from "../../src/model/recurrence.ts";
import { resolveResolutionInstant } from "../../src/write/commands.ts";
import { runAddRepeatingProject } from "../../src/write/promote-clone.ts";
import {
  runCancelWithDate,
  runCompleteWithDate,
  runUpdateDates,
} from "../../src/write/resolution-timestamps.ts";
import { runBatch } from "../../src/write/batch.ts";
import { runMutation, type WriteDeps } from "../../src/write/pipeline.ts";
import type { EnvironmentTracker, EnvironmentTuple } from "../../src/write/environment.ts";
import { runUndo } from "../../src/write/undo.ts";
import { defaultVectors } from "../../src/write/vectors/registry.ts";
import { createSimulatorVector } from "../../src/write/vectors/simulator.ts";
import type { WriteVector } from "../../src/write/vectors/types.ts";
import { openInThings, revealLine } from "../../src/cli/commands/reads.ts";
import { probeAccessibility } from "../../src/write/accessibility-probe.ts";
import { probeAutomation } from "../../src/write/automation-probe.ts";
import { simFenceActive } from "../../src/write/vectors/simulator.ts";
import { buildFixtureDb, type FixtureDb } from "../fixtures/build-db.ts";
import {
  seedArea,
  seedChecklistItem,
  seedHeading,
  seedProject,
  seedSettings,
  seedTag,
  seedTodo,
} from "../fixtures/seed.ts";
import { makeTempDir } from "../fixtures/temp-dir.ts";
import { fakeClockPoller } from "../fixtures/fake-clock-poller.ts";

const NOW = new Date("2026-07-05T12:00:00Z");
const NOW_EPOCH = Math.floor(NOW.getTime() / 1000);
const TODAY = "2026-07-05"; // localToday(NOW) is date-only, tz-invariant for noon-UTC

/** A pinned app-version tracker — the version gates read `thingsVersion` off this. */
function fakeEnvironment(thingsVersion: string | null): EnvironmentTracker {
  const tuple: EnvironmentTuple = {
    thingsVersion,
    macosVersion: "26.0",
    pkgVersion: "0.0.0-test",
    nodeBinary: "/test/node",
  };
  return { capture: () => tuple, load: () => tuple, record: () => {} };
}

/** The exact Unix-epoch second-precision stamp a resolution timestamp materializes. */
const stampEpoch = (iso: string): number =>
  Math.floor(resolveResolutionInstant(iso).getTime() / 1000);

let fixture: FixtureDb;
let auditRecords: AuditRecord[];
let lockSeq = 0;

function okFingerprint(): FingerprintStatus {
  return {
    kind: "ok",
    observation: { databaseVersion: 26, tables: [], fingerprint: "sha256:test" },
  };
}

const CONFIG: ThingsApiConfig = {
  profile: "workstation",
  maxDisruption: 1,
  actor: "test-actor",
  auditEnabled: true,
  acceptedFingerprint: null,
  certifiedAppVersion: null,
  allowExperimental: false,
  experimentalAreaReorder: true,
  bounceEnabled: true,
  bounceMaxItems: 30,
  autoLaunch: true,
  helpersMode: "false",
  ui: { enabled: false },
  host: "test-host",
};

function deps(vector: WriteVector, overrides: Partial<WriteDeps> = {}): WriteDeps {
  return {
    db: fixture.db,
    vectors: [vector],
    config: CONFIG,
    audit: { append: (r) => auditRecords.push(r) },
    fingerprint: okFingerprint,
    lockPath: join(tmpdir(), `things-api-sim-lock-${process.pid}-${lockSeq++}`),
    isAppRunning: () => true,
    ensureRunning: async () => true,
    now: () => NOW,
    // The transport-failure cells' 2 s recovery re-verify elapses on a fake clock.
    poller: fakeClockPoller(),
    ...overrides,
  };
}

beforeEach(() => {
  fixture = buildFixtureDb({ benchMarker: true });
  auditRecords = [];
});
afterEach(() => {
  fixture.close();
});

describe("simulator write vector — covered operations", () => {
  let savedSim: string | undefined;
  let savedDb: string | undefined;
  let vector: WriteVector;

  let savedState: string | undefined;
  let savedConfig: string | undefined;

  beforeEach(() => {
    savedSim = process.env["THINGS_SIM_WRITES"];
    savedDb = process.env["THINGS_DB"];
    savedState = process.env["THINGS_API_STATE_DIR"];
    savedConfig = process.env["THINGS_API_CONFIG_DIR"];
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    process.env["THINGS_API_STATE_DIR"] = makeTempDir("sim-state");
    process.env["THINGS_API_CONFIG_DIR"] = makeTempDir("sim-config");
    vector = createSimulatorVector(fixture.path, { now: () => NOW });
  });
  afterEach(() => {
    restoreEnv("THINGS_SIM_WRITES", savedSim);
    restoreEnv("THINGS_DB", savedDb);
    restoreEnv("THINGS_API_STATE_DIR", savedState);
    restoreEnv("THINGS_API_CONFIG_DIR", savedConfig);
  });

  const row = (uuid: string): Record<string, unknown> =>
    fixture.db.prepare("SELECT * FROM TMTask WHERE uuid = ?").get(uuid) as Record<string, unknown>;

  it("todo.add: creates a scheduled, tagged, checklisted to-do", async () => {
    seedTag(fixture.db, "focus");
    const res = await runMutation(deps(vector), "todo.add", {
      title: "Write report",
      notes: "draft first",
      when: "today",
      reminder: "09:30",
      deadline: "2026-07-10",
      tags: ["focus"],
      checklistItems: ["outline", "prose"],
    });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok with uuid");
    const r = row(res.uuid);
    expect(r["title"]).toBe("Write report");
    expect(r["notes"]).toBe("draft first");
    expect(r["start"]).toBe(1);
    expect(r["startDate"]).toBe(encodePackedDate(TODAY));
    expect(r["startBucket"]).toBe(0);
    expect(r["reminderTime"]).toBe(encodeReminderTime("09:30"));
    expect(r["deadline"]).toBe(encodePackedDate("2026-07-10"));
    const tags = fixture.db
      .prepare(
        "SELECT t.title FROM TMTaskTag tt JOIN TMTag t ON tt.tags = t.uuid WHERE tt.tasks = ?",
      )
      .all(res.uuid) as { title: string }[];
    expect(tags.map((t) => t.title)).toEqual(["focus"]);
    const items = fixture.db
      .prepare(`SELECT title FROM TMChecklistItem WHERE task = ? ORDER BY "index"`)
      .all(res.uuid) as { title: string }[];
    expect(items.map((i) => i.title)).toEqual(["outline", "prose"]);
    expect(auditRecords.some((a) => a.result === "ok")).toBe(true);
  });

  it("todo.add: evening/someday buckets", async () => {
    const evening = await runMutation(deps(vector), "todo.add", { title: "Ev", when: "evening" });
    const someday = await runMutation(deps(vector), "todo.add", { title: "Sd", when: "someday" });
    expect(evening.kind).toBe("ok");
    expect(someday.kind).toBe("ok");
    if (evening.kind === "ok" && evening.uuid) {
      const r = row(evening.uuid);
      expect(r["startBucket"]).toBe(1);
      expect(r["startDate"]).toBe(encodePackedDate(TODAY));
    }
    if (someday.kind === "ok" && someday.uuid) {
      expect(row(someday.uuid)["start"]).toBe(2);
    }
  });

  it("todo.update: title/notes-append/when/deadline", async () => {
    const uuid = seedTodo(fixture.db, { title: "Old", notes: "line1" });
    const res = await runMutation(deps(vector), "todo.update", {
      uuid,
      title: "New",
      appendNotes: "line2",
      when: "today",
      deadline: "2026-08-01",
    });
    expect(res.kind).toBe("ok");
    const r = row(uuid);
    expect(r["title"]).toBe("New");
    expect(r["notes"]).toBe("line1\nline2");
    expect(r["startDate"]).toBe(encodePackedDate(TODAY));
    expect(r["deadline"]).toBe(encodePackedDate("2026-08-01"));
    expect(r["userModificationDate"]).toBe(NOW_EPOCH);
  });

  it("todo.complete / cancel / reopen", async () => {
    const done = seedTodo(fixture.db, { title: "A" });
    const canc = seedTodo(fixture.db, { title: "B" });
    const reop = seedTodo(fixture.db, { title: "C", status: "completed" });
    expect((await runMutation(deps(vector), "todo.complete", { uuid: done })).kind).toBe("ok");
    expect((await runMutation(deps(vector), "todo.cancel", { uuid: canc })).kind).toBe("ok");
    expect((await runMutation(deps(vector), "todo.reopen", { uuid: reop })).kind).toBe("ok");
    expect(row(done)["status"]).toBe(3);
    expect(row(canc)["status"]).toBe(2);
    expect(row(reop)["status"]).toBe(0);
    expect(row(reop)["stopDate"]).toBeNull();
  });

  it("complete/cancel (and the single-item family) echo the mutated item's title (additive)", async () => {
    const done = seedTodo(fixture.db, { title: "Ship the release" });
    const canc = seedTodo(fixture.db, { title: "Abandoned idea" });
    const upd = seedTodo(fixture.db, { title: "Rename me", start: "active" });

    const completed = await runMutation(deps(vector), "todo.complete", { uuid: done });
    expect(completed.kind).toBe("ok");
    if (completed.kind === "ok") expect(completed.title).toBe("Ship the release");

    const canceled = await runMutation(deps(vector), "todo.cancel", { uuid: canc });
    expect(canceled.kind).toBe("ok");
    if (canceled.kind === "ok") expect(canceled.title).toBe("Abandoned idea");

    // The echo is uniform across the single-item family — here, a plain update —
    // and carries the PRE-write title (captured before the change is applied).
    const updated = await runMutation(deps(vector), "todo.update", {
      uuid: upd,
      title: "Renamed",
    });
    expect(updated.kind).toBe("ok");
    if (updated.kind === "ok") expect(updated.title).toBe("Rename me");
  });

  // ------------------------------------------------ completion-context (HINTS1)

  it("HINTS1: completing a project's direct child reports the project's remaining open count", async () => {
    const proj = seedProject(fixture.db, { title: "Launch" });
    const a = seedTodo(fixture.db, { title: "A", project: proj });
    seedTodo(fixture.db, { title: "B", project: proj });
    const res = await runMutation(deps(vector), "todo.complete", { uuid: a });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") throw new Error("expected ok");
    expect(res.context?.project).toEqual({ uuid: proj, title: "Launch", remainingOpen: 1 });
    expect(res.context?.today).toBeUndefined();
  });

  it("HINTS1: a heading-nested child flattens into its project's count (heading rows never count)", async () => {
    const proj = seedProject(fixture.db, { title: "Book" });
    const head = seedHeading(fixture.db, { title: "Chapter 1", project: proj });
    const nested1 = seedTodo(fixture.db, { title: "para1", heading: head });
    seedTodo(fixture.db, { title: "para2", heading: head });
    seedTodo(fixture.db, { title: "direct", project: proj });
    const res = await runMutation(deps(vector), "todo.complete", { uuid: nested1 });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") throw new Error("expected ok");
    // remaining = para2 (heading child) + direct (direct child) = 2; the heading
    // row itself is not a to-do and is never counted.
    expect(res.context?.project).toEqual({ uuid: proj, title: "Book", remainingOpen: 2 });
  });

  it("HINTS1: completing the last open child reports remainingOpen 0 (completed siblings excluded)", async () => {
    const proj = seedProject(fixture.db, { title: "Wrap up" });
    const last = seedTodo(fixture.db, { title: "last open", project: proj });
    seedTodo(fixture.db, { title: "already done", project: proj, status: "completed" });
    const res = await runMutation(deps(vector), "todo.complete", { uuid: last });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") throw new Error("expected ok");
    expect(res.context?.project?.remainingOpen).toBe(0);
  });

  it("HINTS1: a repeating-template row in the project is excluded from the remaining count", async () => {
    const proj = seedProject(fixture.db, { title: "Chores" });
    const open = seedTodo(fixture.db, { title: "one-off", project: proj });
    // A hidden repeating TEMPLATE row parked in the project must not count.
    seedTodo(fixture.db, { title: "recurring", project: proj, recurrenceRule: true });
    const res = await runMutation(deps(vector), "todo.complete", { uuid: open });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") throw new Error("expected ok");
    expect(res.context?.project?.remainingOpen).toBe(0);
  });

  it("HINTS1: a to-do in no project and not in Today carries no context", async () => {
    const loose = seedTodo(fixture.db, { title: "loose", start: "active" });
    const res = await runMutation(deps(vector), "todo.complete", { uuid: loose });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") throw new Error("expected ok");
    expect(res.context).toBeUndefined();
  });

  it("HINTS1: completing a Today member reports remaining open Today members; a non-member carries none", async () => {
    // TODAY = 2026-07-05; scheduled-arm membership (start active, startDate today).
    const member = seedTodo(fixture.db, { title: "today A", start: "active", startDate: TODAY });
    seedTodo(fixture.db, { title: "today B", start: "active", startDate: TODAY });
    const memberRes = await runMutation(deps(vector), "todo.complete", { uuid: member });
    expect(memberRes.kind).toBe("ok");
    if (memberRes.kind !== "ok") throw new Error("expected ok");
    // The just-completed member is no longer open; one other open member remains.
    expect(memberRes.context?.today).toEqual({ remainingOpen: 1 });
    expect(memberRes.context?.project).toBeUndefined();

    // A future-scheduled to-do is NOT a Today member — no today context.
    const future = seedTodo(fixture.db, {
      title: "later",
      start: "active",
      startDate: "2026-08-01",
    });
    const futureRes = await runMutation(deps(vector), "todo.complete", { uuid: future });
    expect(futureRes.kind).toBe("ok");
    if (futureRes.kind !== "ok") throw new Error("expected ok");
    expect(futureRes.context).toBeUndefined();
  });

  it("HINTS1: both project and today arms populate when the to-do is in a project AND in Today", async () => {
    const proj = seedProject(fixture.db, { title: "Sprint" });
    const both = seedTodo(fixture.db, {
      title: "scheduled child",
      project: proj,
      start: "active",
      startDate: TODAY,
    });
    seedTodo(fixture.db, { title: "sibling", project: proj });
    const res = await runMutation(deps(vector), "todo.complete", { uuid: both });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") throw new Error("expected ok");
    expect(res.context?.project).toEqual({ uuid: proj, title: "Sprint", remainingOpen: 1 });
    expect(res.context?.today).toEqual({ remainingOpen: 0 });
  });

  it("HINTS1: the cancel path attaches context too", async () => {
    const proj = seedProject(fixture.db, { title: "Abandon" });
    const a = seedTodo(fixture.db, { title: "give up", project: proj });
    seedTodo(fixture.db, { title: "keep", project: proj });
    const res = await runMutation(deps(vector), "todo.cancel", { uuid: a });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") throw new Error("expected ok");
    expect(res.context?.project).toEqual({ uuid: proj, title: "Abandon", remainingOpen: 1 });
  });

  it("HINTS1: batch completes carry per-op context, each reflecting the running project state", async () => {
    const proj = seedProject(fixture.db, { title: "Batch proj" });
    const a = seedTodo(fixture.db, { title: "a", project: proj });
    const b = seedTodo(fixture.db, { title: "b", project: proj });
    seedTodo(fixture.db, { title: "c", project: proj });
    const { results } = await runBatch(deps(vector), [
      { op: "todo.complete", params: { uuid: a } },
      { op: "todo.complete", params: { uuid: b } },
    ]);
    expect(results.map((r) => r.outcome.kind)).toEqual(["ok", "ok"]);
    const first = results[0]?.outcome;
    const second = results[1]?.outcome;
    if (first?.kind !== "ok" || second?.kind !== "ok") throw new Error("expected ok outcomes");
    // Sequential: after completing a, b and c remain (2); after completing b, only c (1).
    expect(first.context?.project?.remainingOpen).toBe(2);
    expect(second.context?.project?.remainingOpen).toBe(1);
  });

  it("HINTS1: reopen does NOT attach context (scope guard — complete/cancel only)", async () => {
    const proj = seedProject(fixture.db, { title: "Reopen proj" });
    const done = seedTodo(fixture.db, { title: "was done", project: proj, status: "completed" });
    const res = await runMutation(deps(vector), "todo.reopen", { uuid: done });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") throw new Error("expected ok");
    expect(res.context).toBeUndefined();
  });

  it("todo.delete (trash) and todo.restore", async () => {
    const uuid = seedTodo(fixture.db, { title: "T", start: "active" });
    expect((await runMutation(deps(vector), "todo.delete", { uuid })).kind).toBe("ok");
    expect(row(uuid)["trashed"]).toBe(1);
    expect((await runMutation(deps(vector), "todo.restore", { uuid })).kind).toBe("ok");
    expect(row(uuid)["trashed"]).toBe(0);
    expect(row(uuid)["start"]).toBe(0);
  });

  it("todo.delete of a repeating TEMPLATE: ok, NO undo token, discloses series-stop + left-behind instance + Put Back", async () => {
    const template = seedTodo(fixture.db, {
      title: "Daily standup",
      recurrenceRule: true,
      start: "someday",
    });
    // The series' live current occurrence — left in place by the shallow trash.
    const instance = seedTodo(fixture.db, {
      title: "Daily standup",
      start: "active",
      startDate: "2026-07-05",
      repeatingTemplate: template,
    });
    const res = await runMutation(deps(vector), "todo.delete", { uuid: template });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok") throw new Error("expected ok");
    // The template is trashed; the instance is NOT co-trashed (shallow, SERDEL S1).
    expect(row(template)["trashed"]).toBe(1);
    expect(row(instance)["trashed"]).toBe(0);
    // Irreversible headlessly — no undo token is emitted (log-now precedent).
    expect(res.undoToken).toBeUndefined();
    // The three disclosures ride the warnings, naming the current instance uuid.
    const w = (res.warnings ?? []).join(" ");
    expect(w).toContain("no longer generate new occurrences");
    expect(w).toContain(instance);
    expect(w).toContain("Put Back");
  });

  it("todo.move: into a project, into an area, to inbox", async () => {
    const proj = seedProject(fixture.db, { title: "Proj" });
    const area = seedArea(fixture.db, "Area");
    const t1 = seedTodo(fixture.db, { title: "m1" });
    const t2 = seedTodo(fixture.db, { title: "m2" });
    const t3 = seedTodo(fixture.db, { title: "m3", project: proj });
    expect(
      (await runMutation(deps(vector), "todo.move", { uuid: t1, project: { uuid: proj } })).kind,
    ).toBe("ok");
    expect(row(t1)["project"]).toBe(proj);
    expect(
      (await runMutation(deps(vector), "todo.move", { uuid: t2, area: { uuid: area } })).kind,
    ).toBe("ok");
    expect(row(t2)["area"]).toBe(area);
    expect(row(t2)["project"]).toBeNull();
    expect((await runMutation(deps(vector), "todo.move", { uuid: t3, inbox: true })).kind).toBe(
      "ok",
    );
    expect(row(t3)["start"]).toBe(0);
    expect(row(t3)["project"]).toBeNull();
  });

  it("todo.move: filing an INBOX item into a container promotes it to Anytime; someday start survives", async () => {
    const area = seedArea(fixture.db, "FileArea");
    const proj = seedProject(fixture.db, { title: "FileProj" });
    const inboxTodo = seedTodo(fixture.db, { title: "from-inbox", start: "inbox" });
    const somedayTodo = seedTodo(fixture.db, { title: "keep-someday", start: "someday" });
    expect(
      (await runMutation(deps(vector), "todo.move", { uuid: inboxTodo, area: { uuid: area } }))
        .kind,
    ).toBe("ok");
    expect(row(inboxTodo)["start"]).toBe(1); // inbox → anytime on filing
    expect(
      (await runMutation(deps(vector), "todo.move", { uuid: somedayTodo, project: { uuid: proj } }))
        .kind,
    ).toBe("ok");
    expect(row(somedayTodo)["start"]).toBe(2); // someday is preserved
  });

  it("todo.move {detach}: clears container but PRESERVES the schedule", async () => {
    const proj = seedProject(fixture.db, { title: "Proj" });
    const t = seedTodo(fixture.db, {
      title: "keep-when",
      project: proj,
      start: "active",
      startDate: "2026-07-09",
    });
    const res = await runMutation(deps(vector), "todo.move", { uuid: t, loose: true });
    expect(res.kind).toBe("ok");
    const r = row(t);
    expect(r["project"]).toBeNull();
    expect(r["area"]).toBeNull();
    expect(r["heading"]).toBeNull();
    // Schedule is untouched by a detach (start / startDate preserved).
    expect(r["start"]).toBe(1);
    expect(r["startDate"]).toBe(encodePackedDate("2026-07-09"));
  });

  it("todo.move to a heading: reaches the project via the heading (project NULL)", async () => {
    const proj = seedProject(fixture.db, { title: "Book" });
    const head = seedHeading(fixture.db, { title: "Chapter 1", project: proj });
    const t = seedTodo(fixture.db, { title: "para" });
    const res = await runMutation(deps(vector), "todo.move", {
      uuid: t,
      project: { uuid: proj },
      heading: "Chapter 1",
    });
    expect(res.kind).toBe("ok");
    const r = row(t);
    expect(r["heading"]).toBe(head);
    expect(r["project"]).toBeNull();
    expect(r["area"]).toBeNull();
  });

  // SFORD1 (docs/lab/sford1-order-and-view-parity.md) — the app's index re-entry
  // geometry, captured on golden-v6 / Things 3.25 (clone run
  // simfid-clone-20261130-172909): a container BACK-inserts past its max, a
  // loose-like bucket FRONT-inserts below its min, in steps of 1000. Before this the
  // simulator left `index` as it was on every move and every when= leg.
  describe("index re-entry placement (SFORD1)", () => {
    const idx = (u: string): number => row(u)["index"] as number;

    it("into a project: BACK of the project root (move-order-today-project: 1000 → 2000)", async () => {
      const proj = seedProject(fixture.db, { title: "P" });
      seedTodo(fixture.db, { title: "a", project: proj, index: 0 });
      seedTodo(fixture.db, { title: "b", project: proj, index: 1000 });
      const m = seedTodo(fixture.db, { title: "m", startDate: TODAY, index: -3871 });
      expect(
        (await runMutation(deps(vector), "todo.move", { uuid: m, project: { uuid: proj } })).kind,
      ).toBe("ok");
      expect(idx(m)).toBe(2000);
      // The Today slot is untouched by a membership move (MOVPLC step 3).
      expect(row(m)["startDate"]).toBe(encodePackedDate(TODAY));
    });

    it("under a heading: BACK of the heading (move-order-heading: 1000 → 2000)", async () => {
      const proj = seedProject(fixture.db, { title: "P" });
      const head = seedHeading(fixture.db, { title: "H", project: proj });
      seedTodo(fixture.db, { title: "a", heading: head, index: 0 });
      seedTodo(fixture.db, { title: "b", heading: head, index: 1000 });
      const m = seedTodo(fixture.db, { title: "m", index: -3871 });
      await runMutation(deps(vector), "todo.move", {
        uuid: m,
        project: { uuid: proj },
        heading: "H",
      });
      expect(idx(m)).toBe(2000);
    });

    it("into an area: FRONT of its direct members (move-order-area: −2000 → −3000)", async () => {
      const area = seedArea(fixture.db, "A");
      seedTodo(fixture.db, { title: "a", area, index: 0 });
      seedTodo(fixture.db, { title: "c", area, index: -2000 });
      const m = seedTodo(fixture.db, { title: "m", start: "inbox", index: -1510 });
      await runMutation(deps(vector), "todo.move", { uuid: m, area: { uuid: area } });
      expect(idx(m)).toBe(-3000);
      expect(row(m)["start"]).toBe(1);
    });

    it("to the Inbox: FRONT of the Inbox (move-order-inbox: −2510 → −3510)", async () => {
      seedTodo(fixture.db, { title: "i1", start: "inbox", index: -1510 });
      seedTodo(fixture.db, { title: "i2", start: "inbox", index: -2510 });
      const proj = seedProject(fixture.db, { title: "P" });
      const m = seedTodo(fixture.db, { title: "m", project: proj, index: 0 });
      await runMutation(deps(vector), "todo.move", { uuid: m, inbox: true });
      expect(idx(m)).toBe(-3510);
    });

    it("a move into the bucket the row already occupies is index-inert; an empty bucket keeps the index", async () => {
      const proj = seedProject(fixture.db, { title: "P" });
      const empty = seedProject(fixture.db, { title: "E" });
      seedTodo(fixture.db, { title: "a", project: proj, index: 5000 });
      const m = seedTodo(fixture.db, { title: "m", project: proj, index: -40 });
      await runMutation(deps(vector), "todo.move", { uuid: m, project: { uuid: proj } });
      expect(idx(m)).toBe(-40);
      await runMutation(deps(vector), "todo.move", { uuid: m, project: { uuid: empty } });
      expect(idx(m)).toBe(-40);
    });

    it("when= legs: a loose row FRONT-inserts into its new stage; a project child back-inserts into Anytime and keeps its index into Someday", async () => {
      seedTodo(fixture.db, { title: "s1", start: "someday", index: -100 });
      const loose = seedTodo(fixture.db, { title: "l", index: 50 });
      await runMutation(deps(vector), "todo.update", { uuid: loose, when: "someday" });
      expect(idx(loose)).toBe(-1100);
      const proj = seedProject(fixture.db, { title: "P" });
      seedTodo(fixture.db, { title: "c1", project: proj, index: 700 });
      const child = seedTodo(fixture.db, { title: "c", project: proj, index: -872 });
      await runMutation(deps(vector), "todo.update", { uuid: child, when: "someday" });
      expect(idx(child)).toBe(-872); // SIT7 arm 3b: unchanged on the someday leg
      await runMutation(deps(vector), "todo.update", { uuid: child, when: "anytime" });
      expect(idx(child)).toBe(1700); // back of the project's anytime bucket
      // A when= that does not change the stage does not re-insert.
      await runMutation(deps(vector), "todo.update", { uuid: child, when: "anytime" });
      expect(idx(child)).toBe(1700);
    });
  });

  it("todo.update: explicit reminder clear (reminder null) with when today", async () => {
    const uuid = seedTodo(fixture.db, {
      title: "T",
      start: "active",
      startDate: "2026-07-01",
      reminder: "08:00",
    });
    expect(row(uuid)["reminderTime"]).toBe(encodeReminderTime("08:00"));
    const res = await runMutation(deps(vector), "todo.update", {
      uuid,
      when: "today",
      reminder: null,
    });
    expect(res.kind).toBe("ok");
    const r = row(uuid);
    expect(r["reminderTime"]).toBeNull();
    // The ARRIVED-DATE law: `when=today` aimed at a row that is already a flat
    // arrived Today member leaves the schedule bytes exactly as it found them —
    // only the reminder is cleared (R07). This assertion used to expect the byte
    // rewritten to today, which is the state the simulator produced and NOT the
    // one the app does: it is why `arrived-on-or-before` exists on the verify
    // side, and PROVREM1 X4 re-measured the zero-write under Things 3.23 (#699).
    expect(r["startDate"]).toBe(encodePackedDate("2026-07-01"));
    expect(r["start"]).toBe(1);
  });

  it("todo.add into an area", async () => {
    const area = seedArea(fixture.db, "Errands");
    const res = await runMutation(deps(vector), "todo.add", {
      title: "buy milk",
      area: { uuid: area },
    });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok with uuid");
    const r = row(res.uuid);
    expect(r["area"]).toBe(area);
    expect(r["project"]).toBeNull();
    expect(r["start"]).toBe(1); // Anytime under a container
  });

  it("project.add into an area", async () => {
    const area = seedArea(fixture.db, "Work");
    const res = await runMutation(deps(vector), "project.add", {
      title: "Q3 Launch",
      area: { uuid: area },
    });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok with uuid");
    const r = row(res.uuid);
    expect(r["type"]).toBe(1);
    expect(r["area"]).toBe(area);
  });

  it("area.update: tags branch replaces the area's tag set", async () => {
    const area = seedArea(fixture.db, "Home");
    const keep = seedTag(fixture.db, "keep");
    seedTag(fixture.db, "add1");
    seedTag(fixture.db, "add2");
    // Pre-existing tag that the replacement must drop.
    fixture.db.prepare("INSERT INTO TMAreaTag (areas, tags) VALUES (?, ?)").run(area, keep);
    const res = await runMutation(deps(vector), "area.update", {
      target: area,
      tags: ["add1", "add2"],
    });
    expect(res.kind).toBe("ok");
    const tags = fixture.db
      .prepare(
        "SELECT t.title FROM TMAreaTag at JOIN TMTag t ON at.tags = t.uuid WHERE at.areas = ? ORDER BY t.title",
      )
      .all(area) as { title: string }[];
    expect(tags.map((t) => t.title)).toEqual(["add1", "add2"]);
  });

  it("todo.set-tags: full replacement", async () => {
    const uuid = seedTodo(fixture.db, { title: "T" });
    const old = seedTag(fixture.db, "old");
    fixture.db.prepare("INSERT INTO TMTaskTag (tasks, tags) VALUES (?, ?)").run(uuid, old);
    seedTag(fixture.db, "new1");
    seedTag(fixture.db, "new2");
    const res = await runMutation(deps(vector), "todo.set-tags", {
      uuid,
      tags: ["new1", "new2"],
    });
    expect(res.kind).toBe("ok");
    const tags = fixture.db
      .prepare(
        "SELECT t.title FROM TMTaskTag tt JOIN TMTag t ON tt.tags = t.uuid WHERE tt.tasks = ? ORDER BY t.title",
      )
      .all(uuid) as { title: string }[];
    expect(tags.map((t) => t.title)).toEqual(["new1", "new2"]);
  });

  it("todo.replace-checklist", async () => {
    const uuid = seedTodo(fixture.db, { title: "T" });
    seedChecklistItem(fixture.db, uuid, "stale", { index: 0 });
    const res = await runMutation(
      deps(vector),
      "todo.replace-checklist",
      { uuid, items: ["a", { title: "b", completed: true }] },
      { acknowledgeChecklistReset: true },
    );
    expect(res.kind).toBe("ok");
    const items = fixture.db
      .prepare(`SELECT title, status FROM TMChecklistItem WHERE task = ? ORDER BY "index"`)
      .all(uuid) as { title: string; status: number }[];
    expect(items).toEqual([
      { title: "a", status: 0 },
      { title: "b", status: 3 },
    ]);
  });

  it("project.add / project.update / project.complete with child cascade", async () => {
    const add = await runMutation(deps(vector), "project.add", {
      title: "Launch",
      notes: "goals",
      when: "someday",
    });
    expect(add.kind).toBe("ok");
    if (add.kind !== "ok" || add.uuid === null) throw new Error("expected project uuid");
    expect(row(add.uuid)["type"]).toBe(1);
    expect(row(add.uuid)["start"]).toBe(2);

    const upd = await runMutation(deps(vector), "project.update", {
      uuid: add.uuid,
      title: "Launch v2",
    });
    expect(upd.kind).toBe("ok");
    expect(row(add.uuid)["title"]).toBe("Launch v2");

    const open = seedTodo(fixture.db, { title: "child", project: add.uuid });
    const done = seedTodo(fixture.db, { title: "child2", project: add.uuid, status: "completed" });
    const comp = await runMutation(deps(vector), "project.complete", {
      uuid: add.uuid,
      children: "auto-complete",
    });
    expect(comp.kind).toBe("ok");
    expect(row(add.uuid)["status"]).toBe(3);
    expect(row(open)["status"]).toBe(3);
    expect(row(done)["status"]).toBe(3); // already completed, untouched
  });

  it("area.add / area.update", async () => {
    seedTag(fixture.db, "deep");
    const add = await runMutation(deps(vector), "area.add", { title: "Work", tags: ["deep"] });
    expect(add.kind).toBe("ok");
    if (add.kind !== "ok" || add.uuid === null) throw new Error("expected area uuid");
    const areaRow = fixture.db.prepare("SELECT title FROM TMArea WHERE uuid = ?").get(add.uuid) as {
      title: string;
    };
    expect(areaRow.title).toBe("Work");
    const upd = await runMutation(deps(vector), "area.update", {
      target: add.uuid,
      title: "Deep Work",
    });
    expect(upd.kind).toBe("ok");
    expect(
      (
        fixture.db.prepare("SELECT title FROM TMArea WHERE uuid = ?").get(add.uuid) as {
          title: string;
        }
      ).title,
    ).toBe("Deep Work");
  });

  it("tag.add: root and nested", async () => {
    const root = await runMutation(deps(vector), "tag.add", { title: "home" });
    expect(root.kind).toBe("ok");
    const nested = await runMutation(deps(vector), "tag.add", { title: "kitchen", parent: "home" });
    expect(nested.kind).toBe("ok");
    const kitchen = fixture.db
      .prepare("SELECT parent FROM TMTag WHERE title = 'kitchen'")
      .get() as { parent: string | null };
    const home = fixture.db.prepare("SELECT uuid FROM TMTag WHERE title = 'home'").get() as {
      uuid: string;
    };
    expect(kitchen.parent).toBe(home.uuid);
  });

  it("project.add-heading", async () => {
    const proj = seedProject(fixture.db, { title: "Book" });
    const res = await runMutation(deps(vector), "project.add-heading", {
      project: { uuid: proj },
      title: "Chapter 1",
    });
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected heading uuid");
    const r = row(res.uuid);
    expect(r["type"]).toBe(2);
    expect(r["project"]).toBe(proj);
  });

  it("multi-step: project → heading → to-do under heading → complete (read-back consistent)", async () => {
    const proj = await runMutation(deps(vector), "project.add", { title: "MS Project" });
    expect(proj.kind).toBe("ok");
    const head = await runMutation(deps(vector), "project.add-heading", {
      project: { title: "MS Project" },
      title: "Phase A",
    });
    expect(head.kind).toBe("ok");
    if (head.kind !== "ok" || head.uuid === null) throw new Error("expected heading uuid");
    const todo = await runMutation(deps(vector), "todo.add", {
      title: "step one",
      project: { title: "MS Project" },
      heading: "Phase A",
    });
    expect(todo.kind).toBe("ok");
    if (todo.kind !== "ok" || todo.uuid === null) throw new Error("expected to-do uuid");
    // The to-do is reached through the heading (project column NULL).
    expect(row(todo.uuid)["heading"]).toBe(head.uuid);
    expect(row(todo.uuid)["project"]).toBeNull();
    const done = await runMutation(deps(vector), "todo.complete", { uuid: todo.uuid });
    expect(done.kind).toBe("ok");
    expect(row(todo.uuid)["status"]).toBe(3);
  });

  it("undo round-trip: forward todo.update, then undo restores the prior title", async () => {
    // The undo executor replays an INVERSE mutation through the same pipeline
    // (and the same simulator vector) from the on-disk audit trail — so it needs
    // a real audit writer, not the in-memory array.
    const auditDir = makeTempDir("sim-audit");
    const writer = createAuditWriter({ dir: auditDir, secrets: [], enabled: true });
    const d = deps(vector, { audit: writer });
    const uuid = seedTodo(fixture.db, { title: "Before" });

    const fwd = await runMutation(d, "todo.update", { uuid, title: "After" });
    expect(fwd.kind).toBe("ok");
    expect(row(uuid)["title"]).toBe("After");

    const items = await runUndo(d, auditDir, { last: 1 });
    expect(items).toHaveLength(1);
    expect(row(uuid)["title"]).toBe("Before");
  });

  // ---------------------------------------------------------- recurrence
  // These reproduce the RSIM campaign row shapes (docs/lab/rsim-results.md).
  // The pinned NOW (2026-07-05, a Sunday) matches the RSIM clock, so a default
  // weekly rule anchors on Sunday (wd 0) and the next weekly occurrence is
  // 2026-07-12 — exactly the packed dates RSIM recorded.

  const GUI = { dangerouslyDriveGui: true } as const;
  const decodeTemplate = (uuid: string) =>
    decodeRecurrenceRule(row(uuid)["rt1_recurrenceRule"] as Uint8Array);
  const instancesOf = (templateUuid: string): Record<string, unknown>[] =>
    fixture.db
      .prepare("SELECT * FROM TMTask WHERE rt1_repeatingTemplate = ?")
      .all(templateUuid) as Record<string, unknown>[];

  it("todo.make-repeating FIXED weekly (RSIM1): source deleted, hidden template + one instance", async () => {
    const area = seedArea(fixture.db, "Garden");
    const tag = seedTag(fixture.db, "chores");
    const src = seedTodo(fixture.db, {
      title: "Water the plants",
      notes: "back porch first",
      area,
      start: "active",
      startDate: "2026-07-01",
    });
    fixture.db.prepare("INSERT INTO TMTaskTag (tasks, tags) VALUES (?, ?)").run(src, tag);

    const res = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "weekly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok with template uuid");

    // Source DELETED (identity replacement), not merely trashed.
    expect(fixture.db.prepare("SELECT 1 FROM TMTask WHERE uuid = ?").get(src)).toBeUndefined();

    // Template: hidden (start=someday), deadline-less, next occurrence 2026-07-12.
    const tmpl = row(res.uuid);
    expect(tmpl["type"]).toBe(0);
    expect(tmpl["title"]).toBe("Water the plants");
    expect(tmpl["notes"]).toBe("back porch first");
    expect(tmpl["area"]).toBe(area);
    expect(tmpl["start"]).toBe(2);
    expect(tmpl["startDate"]).toBeNull();
    expect(tmpl["deadline"]).toBeNull();
    expect(tmpl["rt1_instanceCreationCount"]).toBe(1);
    expect(tmpl["rt1_instanceCreationStartDate"]).toBe(encodePackedDate("2026-07-12"));
    expect(tmpl["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-12"));
    const rule = decodeTemplate(res.uuid);
    expect(rule).toMatchObject({
      type: "fixed",
      unit: "weekly",
      interval: 1,
      offsets: [{ weekday: 0 }],
    });

    // EXACTLY one instance, dated at the current occurrence (today).
    const inst = instancesOf(res.uuid);
    expect(inst).toHaveLength(1);
    expect(inst[0]?.["rt1_recurrenceRule"]).toBeNull();
    expect(inst[0]?.["startDate"]).toBe(encodePackedDate("2026-07-05"));
    expect(inst[0]?.["start"]).toBe(2);
    expect(inst[0]?.["deadline"]).toBeNull();

    // Title/tags/area copied onto BOTH new rows.
    for (const uuid of [res.uuid, inst[0]?.["uuid"] as string]) {
      const tags = fixture.db.prepare("SELECT tags FROM TMTaskTag WHERE tasks = ?").all(uuid) as {
        tags: string;
      }[];
      expect(tags.map((t) => t.tags)).toEqual([tag]);
    }
  });

  it("todo.make-repeating FIXED weekly, explicit weekday NOT today (ANCH1 #476): future first occurrence → template + cursor, ZERO instances", async () => {
    // NOW is Sunday 2026-07-05; a weekly/2 Wednesday rule anchors its first
    // occurrence to Wed 2026-07-08 (future), so NO instance spawns — the template
    // carries a cursor at 07-08 (interval-INDEPENDENT first occurrence).
    const src = seedTodo(fixture.db, {
      title: "Alt Wed",
      start: "active",
      startDate: "2026-07-08",
    });
    const res = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "weekly", interval: 2, weekdays: ["wednesday"] },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok with template uuid");
    const tmpl = row(res.uuid);
    expect(tmpl["rt1_instanceCreationCount"]).toBe(0);
    expect(tmpl["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-08"));
    expect(decodeTemplate(res.uuid)).toMatchObject({
      unit: "weekly",
      interval: 2,
      offsets: [{ weekday: 3 }],
    });
    expect(instancesOf(res.uuid)).toHaveLength(0); // future first occurrence → no instance yet
  });

  it("todo.make-repeating FIXED weekly, target weekday IS today (ANCH1 #476): instance today, cursor next cycle", async () => {
    // A weekly/2 SUNDAY rule on a Sunday: today is the occurrence → one instance at
    // today, cursor at +2 weeks (2026-07-19).
    const src = seedTodo(fixture.db, {
      title: "Alt Sun",
      start: "active",
      startDate: "2026-07-05",
    });
    const res = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "weekly", interval: 2, weekdays: ["sunday"] },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok");
    const tmpl = row(res.uuid);
    expect(tmpl["rt1_instanceCreationCount"]).toBe(1);
    expect(tmpl["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-19"));
    const inst = instancesOf(res.uuid);
    expect(inst).toHaveLength(1);
    expect(inst[0]?.["startDate"]).toBe(encodePackedDate("2026-07-05"));
  });

  it("todo.make-repeating FIXED with a DEADLINE (RSIM-T): source PRESERVED as the instance, only the template minted", async () => {
    const tag = seedTag(fixture.db, "billing");
    // A deadline is the SOLE to-do fixed-preserve trigger (RSIM-T: deadline 1/1
    // preserve vs bare/notes/tag/checklist 4/4 delete).
    const src = seedTodo(fixture.db, {
      title: "File the quarterly report",
      start: "active",
      startDate: "2026-07-01",
      deadline: "2026-08-01",
    });
    fixture.db.prepare("INSERT INTO TMTaskTag (tasks, tags) VALUES (?, ?)").run(src, tag);

    const res = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "weekly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok with template uuid");

    // Source-fate resolves generically from the FK: PRESERVED → replacedUuid null.
    expect(res.repeating?.replacedUuid).toBeNull();
    expect(res.repeating?.instanceUuid).toBe(src);
    expect(res.repeating?.templateUuid).toBe(res.uuid);

    // Source PRESERVED and relinked in place as the current-occurrence instance.
    const preserved = row(src);
    expect(preserved["rt1_repeatingTemplate"]).toBe(res.uuid);
    expect(preserved["start"]).toBe(2); // someday, pending maintenance promotion
    expect(preserved["startDate"]).toBe(encodePackedDate("2026-07-05"));
    expect(preserved["rt1_recurrenceRule"]).toBeNull();
    // The preserved source-instance KEEPS its own deadline (the template drops it).
    expect(preserved["deadline"]).toBe(encodePackedDate("2026-08-01"));

    // Template only: RSIM6 fixed shape, deadline dropped, next occurrence 2026-07-12.
    const tmpl = row(res.uuid);
    expect(tmpl["type"]).toBe(0);
    expect(tmpl["start"]).toBe(2);
    expect(tmpl["startDate"]).toBeNull();
    expect(tmpl["deadline"]).toBeNull();
    expect(tmpl["rt1_instanceCreationCount"]).toBe(1);
    expect(tmpl["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-12"));
    expect(decodeTemplate(res.uuid)).toMatchObject({ type: "fixed", unit: "weekly", interval: 1 });

    // NO fresh instance minted — the preserved source is the only instance.
    const inst = instancesOf(res.uuid);
    expect(inst).toHaveLength(1);
    expect(inst[0]?.["uuid"]).toBe(src);
    // Template inherited the tag; the source keeps its own.
    expect(tagsOf(res.uuid)).toEqual([tag]);
    expect(tagsOf(src)).toEqual([tag]);
  });

  it("todo.make-repeating FIXED deadlined with a FUTURE first occurrence (DBLSPAWN1): preserved as a future instance, cursor collides at icCount=0", async () => {
    // The DBLSPAWN1 double-book: a deadlined source preserved at a FUTURE occurrence
    // leaves the template cursor pointing at that SAME date with icCount=0 (the cursor
    // "does not know" it is materialized) — which spawns a DUPLICATE on the date
    // (docs/lab/dblspawn1-preserved-instance.md cell A/C). The prior model forced
    // icCount=1 on any preserve; the observed at-rest state is 0 for a future occurrence.
    const src = seedTodo(fixture.db, {
      title: "Future filing",
      start: "active",
      startDate: "2026-07-20", // future (NOW = 2026-07-05)
      deadline: "2026-08-03",
    });
    const res = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "yearly", interval: 1, next: "2026-07-20" },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok with template uuid");

    // Source PRESERVED and relinked as a FUTURE-dated instance (start=2, future date).
    const preserved = row(src);
    expect(preserved["rt1_repeatingTemplate"]).toBe(res.uuid);
    expect(preserved["startDate"]).toBe(encodePackedDate("2026-07-20"));
    // Template cursor collides with the preserved instance at icCount=0 (the double-book).
    const tmpl = row(res.uuid);
    expect(tmpl["rt1_instanceCreationCount"]).toBe(0);
    expect(tmpl["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-20"));
    expect(tmpl["rt1_instanceCreationStartDate"]).toBe(encodePackedDate("2026-07-20"));
    // The preserved future instance already exists (materialized) — one linked row.
    expect(instancesOf(res.uuid)).toHaveLength(1);
  });

  it("todo.make-repeating FIXED bare (RSIM-T control): NO deadline → source DELETED, replacedUuid = source", async () => {
    // Bare (deadline-less) is the delete-default; the deadline branch must not fire.
    const src = seedTodo(fixture.db, { title: "Take out the recycling", start: "active" });

    const res = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "weekly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok with template uuid");

    // Source DELETED (identity replacement); the FK-derived fate reports it replaced.
    expect(fixture.db.prepare("SELECT 1 FROM TMTask WHERE uuid = ?").get(src)).toBeUndefined();
    expect(res.repeating?.replacedUuid).toBe(src);
    expect(res.repeating?.instanceUuid).not.toBe(src);
    // A fresh instance was minted (not the source).
    expect(instancesOf(res.uuid)).toHaveLength(1);
  });

  it("todo.make-repeating AFTER-COMPLETION weekly (RSIM2): source preserved as the sole instance", async () => {
    const src = seedTodo(fixture.db, {
      title: "Refill the water filter",
      start: "active",
      startDate: "2026-07-05",
    });
    const res = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "weekly", interval: 1, afterCompletion: true },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok with template uuid");

    // Source PRESERVED and relinked as the instance (identity kept).
    const preserved = row(src);
    expect(preserved["rt1_repeatingTemplate"]).toBe(res.uuid);
    expect(preserved["startDate"]).toBe(encodePackedDate("2026-07-05"));
    expect(preserved["start"]).toBe(1);
    expect(preserved["rt1_recurrenceRule"]).toBeNull();

    // Template only: tp=1, no next/reference dates until a completion.
    const tmpl = row(res.uuid);
    expect(tmpl["rt1_instanceCreationCount"]).toBe(0);
    expect(tmpl["rt1_nextInstanceStartDate"]).toBeNull();
    expect(tmpl["rt1_afterCompletionReferenceDate"]).toBeNull();
    expect(decodeTemplate(res.uuid)).toMatchObject({
      type: "after-completion",
      unit: "weekly",
      interval: 1,
      offsets: [{ weekday: 0 }],
    });

    // No FRESH instance minted — the preserved source is the only instance.
    const inst = instancesOf(res.uuid);
    expect(inst).toHaveLength(1);
    expect(inst[0]?.["uuid"]).toBe(src);
  });

  it("todo.complete an after-completion instance (RSIM4): stamps the template, no new instance", async () => {
    const src = seedTodo(fixture.db, {
      title: "Rotate the compost",
      start: "active",
      startDate: "2026-07-05",
    });
    const made = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "weekly", interval: 1, afterCompletion: true },
      GUI,
    );
    if (made.kind !== "ok" || made.uuid === null) throw new Error("expected template uuid");
    const templateUuid = made.uuid;

    const done = await runMutation(deps(vector), "todo.complete", { uuid: src });
    expect(done.kind).toBe("ok");

    expect(row(src)["status"]).toBe(3);
    const tmpl = row(templateUuid);
    expect(tmpl["rt1_afterCompletionReferenceDate"]).toBe(encodePackedDate("2026-07-05"));
    expect(tmpl["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-12"));
    // The next occurrence is future-dated and NOT materialized — still one instance.
    expect(instancesOf(templateUuid)).toHaveLength(1);
  });

  it("todo.reschedule-repeat (RSIM5): identity preserved, rule replaced in place", async () => {
    const src = seedTodo(fixture.db, { title: "Sweep the deck", start: "active" });
    const made = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "weekly", interval: 1 },
      GUI,
    );
    if (made.kind !== "ok" || made.uuid === null) throw new Error("expected template uuid");
    const templateUuid = made.uuid;

    const res = await runMutation(
      deps(vector),
      "todo.reschedule-repeat",
      { uuid: templateUuid, frequency: "daily", interval: 2 },
      GUI,
    );
    expect(res.kind).toBe("ok");

    // Same template uuid, rule rewritten to the TARGET (daily/2 — the app's
    // interval-entry bug is NOT modeled), creation date advanced.
    expect(
      fixture.db.prepare("SELECT title FROM TMTask WHERE uuid = ?").get(templateUuid),
    ).toBeDefined();
    expect(decodeTemplate(templateUuid)).toMatchObject({
      type: "fixed",
      unit: "daily",
      interval: 2,
    });
    expect(row(templateUuid)["rt1_instanceCreationStartDate"]).toBe(encodePackedDate("2026-07-07"));
  });

  it("todo.reschedule-repeat RE-ANCHOR (REANCH1): rule kept, both cursors moved, no GUI ack", async () => {
    const src = seedTodo(fixture.db, { title: "Sweep the deck", start: "active" });
    const made = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "weekly", interval: 1, weekdays: ["sunday"], next: "2026-07-12" },
      GUI,
    );
    if (made.kind !== "ok" || made.uuid === null) throw new Error("expected template uuid");
    const templateUuid = made.uuid;

    const instancesBefore = instancesOf(templateUuid).length;
    // 2026-07-16 is a THURSDAY — the re-anchor moves the recurring day with it.
    const res = await runMutation(
      deps(vector, { environment: fakeEnvironment("3.23") }),
      "todo.reschedule-repeat",
      { uuid: templateUuid, next: "2026-07-16" },
      // NO dangerouslyDriveGui: the re-anchor is one url dispatch.
    );
    expect(res.kind).toBe("ok");

    const tmpl = row(templateUuid);
    expect(tmpl["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-16"));
    expect(tmpl["rt1_instanceCreationStartDate"]).toBe(encodePackedDate("2026-07-16"));
    expect(decodeTemplate(templateUuid)).toMatchObject({ type: "fixed", unit: "weekly" });
    // The calendar anchor followed the date: Sunday (0) → Thursday (4).
    expect(decodeTemplate(templateUuid).offsets).toEqual([{ weekday: 4 }]);
    // Its instances are untouched — the skipped slots are simply never minted.
    expect(instancesOf(templateUuid)).toHaveLength(instancesBefore);
    // All three consequences are disclosed on the result.
    const said = res.kind === "ok" ? [...(res.warnings ?? []), ...(res.notes ?? [])].join(" ") : "";
    expect(said).toContain("2026-07-16");
    expect(said).toContain("cannot be undone");
  });

  it("the re-anchor is REFUSED below Things 3.23 (where the same url kills the app)", async () => {
    const src = seedTodo(fixture.db, { title: "Rinse the filter", start: "active" });
    const made = await runMutation(
      deps(vector),
      "todo.make-repeating",
      { uuid: src, frequency: "daily", interval: 1, next: "2026-07-12" },
      GUI,
    );
    if (made.kind !== "ok" || made.uuid === null) throw new Error("expected template uuid");

    const res = await runMutation(
      deps(vector, { environment: fakeEnvironment("3.22.14") }),
      "todo.reschedule-repeat",
      { uuid: made.uuid, next: "2026-07-16" },
    );
    expect(res.kind).toBe("blocked");
    if (res.kind === "blocked") {
      expect(res.reason).toBe("environment");
      expect(res.detail).toContain("3.23");
      expect(res.remediation).toContain("--frequency");
    }
    // Nothing moved.
    expect(row(made.uuid)["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-12"));
  });

  it("undo REFUSES a re-anchor (its old date is by then in the past — REANCH1 §8)", async () => {
    const auditDir = makeTempDir("sim-audit-reanchor");
    const writer = createAuditWriter({ dir: auditDir, secrets: [], enabled: true });
    const d = deps(vector, { audit: writer, environment: fakeEnvironment("3.23") });
    const src = seedTodo(fixture.db, { title: "Change the water", start: "active" });
    const made = await runMutation(
      d,
      "todo.make-repeating",
      { uuid: src, frequency: "daily", interval: 1, next: "2026-07-12" },
      GUI,
    );
    if (made.kind !== "ok" || made.uuid === null) throw new Error("expected template uuid");
    const res = await runMutation(d, "todo.reschedule-repeat", {
      uuid: made.uuid,
      next: "2026-07-16",
    });
    expect(res.kind).toBe("ok");

    const items = await runUndo(d, auditDir, { last: 1 });
    expect(items).toHaveLength(1);
    expect(items[0]?.outcome).toBe("irreversible");
    expect(items[0]?.plan.kind === "irreversible" ? items[0].plan.reason : "").toContain(
      "cannot be undone",
    );
    // The series stayed where the re-anchor put it.
    expect(row(made.uuid)["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-16"));
  });

  it("project.make-repeating FIXED (RSIM6): area preserved, start normalized to Someday", async () => {
    const area = seedArea(fixture.db, "Home Ops");
    const proj = seedProject(fixture.db, {
      title: "Weekly review",
      area,
      start: "active",
    });
    const res = await runMutation(
      deps(vector),
      "project.make-repeating",
      { uuid: proj, frequency: "weekly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected template uuid");

    expect(fixture.db.prepare("SELECT 1 FROM TMTask WHERE uuid = ?").get(proj)).toBeUndefined();
    const tmpl = row(res.uuid);
    expect(tmpl["type"]).toBe(1);
    expect(tmpl["area"]).toBe(area); // area PRESERVED
    expect(tmpl["start"]).toBe(2); // normalized to Someday
    expect(decodeTemplate(res.uuid)).toMatchObject({ type: "fixed", unit: "weekly", interval: 1 });

    const inst = instancesOf(res.uuid);
    expect(inst).toHaveLength(1);
    expect(inst[0]?.["type"]).toBe(1);
    expect(inst[0]?.["area"]).toBe(area);
    expect(inst[0]?.["startDate"]).toBe(encodePackedDate("2026-07-05"));
  });

  it("project.add-repeating (RSIM3) via the orchestrator: template + one instance, area kept", async () => {
    const area = seedArea(fixture.db, "Operations");
    const res = await runAddRepeatingProject(
      deps(vector),
      { title: "Monthly finances", area: { uuid: area }, frequency: "monthly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected template uuid");
    expect(res.op).toBe("project.add-repeating");

    // Net effect: exactly the template + its one instance carry the title; the
    // intermediate added project was consumed by the make-repeating replacement.
    const titled = fixture.db
      .prepare("SELECT uuid, rt1_recurrenceRule AS rule FROM TMTask WHERE title = ? AND type = 1")
      .all("Monthly finances") as { uuid: string; rule: unknown }[];
    expect(titled).toHaveLength(2);
    const tmpl = row(res.uuid);
    expect(tmpl["rt1_recurrenceRule"]).not.toBeNull();
    expect(tmpl["area"]).toBe(area);
    expect(tmpl["start"]).toBe(2);
    expect(decodeTemplate(res.uuid)).toMatchObject({ type: "fixed", unit: "monthly", interval: 1 });

    const inst = instancesOf(res.uuid);
    expect(inst).toHaveLength(1);
    expect(inst[0]?.["area"]).toBe(area);
  });

  it("make-repeating with the marquee last-Sunday-of-December rule (yearly mo/wd/wdo)", async () => {
    const src = seedTodo(fixture.db, { title: "Year-end backup", start: "active" });
    const res = await runMutation(
      deps(vector),
      "todo.make-repeating",
      {
        uuid: src,
        frequency: "yearly",
        interval: 1,
        yearly: { month: 12, weekday: "sunday", ordinal: "last" },
      },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected template uuid");

    // The complex anchor round-trips through the real decoder.
    expect(decodeTemplate(res.uuid)).toMatchObject({
      type: "fixed",
      unit: "yearly",
      interval: 1,
      offsets: [{ month: 12, weekday: 0, weekdayOrdinal: -1 }],
    });
  });

  // ------------------------------------------------ project subtree (RSIM-P / RSIM-R)
  // These reproduce the RSIM-P verdicts (docs/lab/rsim-results.md §RSIM-P) as
  // RECONCILED by §RSIM-R: making a plain-subtree PROJECT repeat deep-duplicates
  // its whole child subtree under BOTH the hidden template and the instance and
  // hard-deletes the source subtree. Two §RSIM-R corrections apply here:
  //   - after-completion instance-side children are PLAIN (no per-child link —
  //     P4's links do not reproduce; A5/R7/R8 = 3/3 plain);
  //   - a FIXED project whose subtree contains a NESTED repeater PRESERVES the
  //     source (relinked as the instance) and FLATTENS the nested repeater in
  //     place, minting ONLY the template project (no separate instance project).

  /** The heading + to-do rows currently hanging (directly or via a heading) off a project. */
  const subtreeOf = (
    projectUuid: string,
  ): { headings: Record<string, unknown>[]; todos: Record<string, unknown>[] } => {
    const headings = fixture.db
      .prepare(`SELECT * FROM TMTask WHERE type = 2 AND project = ?`)
      .all(projectUuid) as Record<string, unknown>[];
    const hIds = headings.map((h) => h["uuid"] as string);
    const ph = hIds.map(() => "?").join(", ");
    const todos = fixture.db
      .prepare(
        `SELECT * FROM TMTask WHERE type = 0 AND (project = ?${hIds.length ? ` OR heading IN (${ph})` : ""})`,
      )
      .all(projectUuid, ...hIds) as Record<string, unknown>[];
    return { headings, todos };
  };
  const count = (sql: string): number => (fixture.db.prepare(sql).get() as { n: number }).n;
  const checklistTitlesOf = (taskUuid: string): string[] =>
    (
      fixture.db
        .prepare(`SELECT title FROM TMChecklistItem WHERE task = ? ORDER BY "index"`)
        .all(taskUuid) as { title: string }[]
    ).map((r) => r.title);
  const tagsOf = (taskUuid: string): string[] =>
    (
      fixture.db.prepare("SELECT tags FROM TMTaskTag WHERE tasks = ?").all(taskUuid) as {
        tags: string;
      }[]
    ).map((r) => r.tags);

  it("project.make-repeating FIXED (RSIM-P P1): children deep-duplicated, source subtree deleted, copies plain", async () => {
    const area = seedArea(fixture.db, "Zone A");
    const tag = seedTag(fixture.db, "AlphaTag");
    const proj = seedProject(fixture.db, { title: "Proj Alpha", area, start: "active" });
    const head = seedHeading(fixture.db, { title: "Phase 1", project: proj, index: 0 });
    const taskA1 = seedTodo(fixture.db, { title: "Task A1", heading: head, index: 0 });
    fixture.db.prepare("INSERT INTO TMTaskTag (tasks, tags) VALUES (?, ?)").run(taskA1, tag);
    seedChecklistItem(fixture.db, taskA1, "Sub 1", { index: 0 });
    seedChecklistItem(fixture.db, taskA1, "Sub 2", { index: 1 });
    const taskA2 = seedTodo(fixture.db, { title: "Task A2", project: proj, index: 1 });

    const res = await runMutation(
      deps(vector),
      "project.make-repeating",
      { uuid: proj, frequency: "weekly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected template uuid");

    // Source project AND every descendant hard-DELETED.
    for (const uuid of [proj, head, taskA1, taskA2]) {
      expect(fixture.db.prepare("SELECT 1 FROM TMTask WHERE uuid = ?").get(uuid)).toBeUndefined();
    }

    // Template project (RSIM6 shape) + exactly ONE instance PROJECT.
    const tmpl = res.uuid;
    expect(row(tmpl)["type"]).toBe(1);
    expect(row(tmpl)["area"]).toBe(area);
    expect(row(tmpl)["start"]).toBe(2);
    expect(row(tmpl)["rt1_instanceCreationCount"]).toBe(1);
    expect(row(tmpl)["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-12"));
    const projInstances = fixture.db
      .prepare("SELECT uuid FROM TMTask WHERE type = 1 AND rt1_repeatingTemplate = ?")
      .all(tmpl) as { uuid: string }[];
    expect(projInstances).toHaveLength(1);
    const instProj = projInstances[0]!.uuid;
    expect(row(instProj)["startDate"]).toBe(encodePackedDate("2026-07-05"));

    // Two mirrored 4-row subtrees (heading + Task A1 + Task A2, per side).
    for (const side of [tmpl, instProj]) {
      const sub = subtreeOf(side);
      expect(sub.headings).toHaveLength(1);
      expect(sub.todos).toHaveLength(2);
      const h = sub.headings[0]!;
      expect(h["title"]).toBe("Phase 1");
      expect(h["start"]).toBe(1); // RSIM-P P1: children are start=1
      // Template-side (and fixed instance-side) children are COMPLETELY PLAIN.
      expect(h["rt1_recurrenceRule"]).toBeNull();
      expect(h["rt1_repeatingTemplate"]).toBeNull();

      const a1 = sub.todos.find((t) => t["title"] === "Task A1")!;
      // Headed child: project NULL, heading points at the COPIED heading.
      expect(a1["project"]).toBeNull();
      expect(a1["heading"]).toBe(h["uuid"]);
      expect(a1["start"]).toBe(1);
      expect(a1["rt1_recurrenceRule"]).toBeNull();
      expect(a1["rt1_repeatingTemplate"]).toBeNull();
      expect(tagsOf(a1["uuid"] as string)).toEqual([tag]);
      expect(checklistTitlesOf(a1["uuid"] as string)).toEqual(["Sub 1", "Sub 2"]);

      const a2 = sub.todos.find((t) => t["title"] === "Task A2")!;
      // Direct child: project points at the new project, no heading.
      expect(a2["project"]).toBe(side);
      expect(a2["heading"]).toBeNull();
      expect(a2["rt1_repeatingTemplate"]).toBeNull();
    }

    // Tags + checklist duplicated per copy: 2 Task A1 copies → 2 tag rows, 4 items.
    expect(count("SELECT COUNT(*) AS n FROM TMTaskTag")).toBe(2);
    expect(count("SELECT COUNT(*) AS n FROM TMChecklistItem")).toBe(4);
  });

  it("project.make-repeating FIXED (RSIM-S S-R1): a pre-trashed child is hard-deleted with the source, absent from both copies", async () => {
    const area = seedArea(fixture.db, "Zone SR");
    const proj = seedProject(fixture.db, { title: "SR Proj", area, start: "active" });
    const keep = seedTodo(fixture.db, { title: "SR Keep", project: proj, index: 0 });
    // Trashed WHILE PLAIN, before the conversion (S-R1).
    const gone = seedTodo(fixture.db, { title: "SR Gone", project: proj, index: 1, trashed: true });

    const res = await runMutation(
      deps(vector),
      "project.make-repeating",
      { uuid: proj, frequency: "weekly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected template uuid");
    const tmpl = res.uuid;

    // DELETION includes the trashed child: source project, live child AND the
    // pre-trashed child are all hard-deleted — no dangling row survives.
    for (const uuid of [proj, keep, gone]) {
      expect(fixture.db.prepare("SELECT 1 FROM TMTask WHERE uuid = ?").get(uuid)).toBeUndefined();
    }
    // S-R1: "SR Gone" exists NOWHERE — neither copied nor left orphaned in Trash.
    expect(count("SELECT COUNT(*) AS n FROM TMTask WHERE title = 'SR Gone'")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM TMTask WHERE trashed = 1")).toBe(0);

    // COPYING still excludes the trashed child: both copies carry ONLY "SR Keep".
    const projInstances = fixture.db
      .prepare("SELECT uuid FROM TMTask WHERE type = 1 AND rt1_repeatingTemplate = ?")
      .all(tmpl) as { uuid: string }[];
    expect(projInstances).toHaveLength(1);
    const instProj = projInstances[0]!.uuid;
    for (const side of [tmpl, instProj]) {
      const kids = subtreeOf(side).todos;
      expect(kids).toHaveLength(1);
      expect(kids[0]?.["title"]).toBe("SR Keep");
    }
  });

  it("project.make-repeating AFTER-COMPLETION (RSIM-R, was P4): source deleted, instance-side children PLAIN", async () => {
    const area = seedArea(fixture.db, "Zone B");
    const proj = seedProject(fixture.db, {
      title: "Beta Proj",
      area,
      start: "active",
      startDate: "2026-07-05",
    });
    const b1 = seedTodo(fixture.db, { title: "Task B1", project: proj, index: 0 });
    const b2 = seedTodo(fixture.db, { title: "Task B2", project: proj, index: 1 });

    const res = await runMutation(
      deps(vector),
      "project.make-repeating",
      { uuid: proj, frequency: "weekly", interval: 1, afterCompletion: true },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected template uuid");

    // Source deleted (contrast the after-completion TO-DO, which is preserved).
    for (const uuid of [proj, b1, b2]) {
      expect(fixture.db.prepare("SELECT 1 FROM TMTask WHERE uuid = ?").get(uuid)).toBeUndefined();
    }

    // Template: tp=1 after-completion rule, icCount=1, NO next/reference dates.
    const tmpl = res.uuid;
    expect(decodeTemplate(tmpl)).toMatchObject({ type: "after-completion", unit: "weekly" });
    expect(row(tmpl)["start"]).toBe(2);
    expect(row(tmpl)["rt1_instanceCreationCount"]).toBe(1); // RSIM-P P4
    expect(row(tmpl)["rt1_nextInstanceStartDate"]).toBeNull();
    expect(row(tmpl)["rt1_afterCompletionReferenceDate"]).toBeNull();

    // Exactly one instance PROJECT, its own startDate = the source's.
    const projInstances = fixture.db
      .prepare("SELECT uuid FROM TMTask WHERE type = 1 AND rt1_repeatingTemplate = ?")
      .all(tmpl) as { uuid: string }[];
    expect(projInstances).toHaveLength(1);
    const instProj = projInstances[0]!.uuid;
    expect(row(instProj)["startDate"]).toBe(encodePackedDate("2026-07-05"));

    // RSIM-R: BOTH sides' children are PLAIN — no per-child instance→template
    // link (P4's links do not reproduce; only the project row carries the link).
    const tmplKids = subtreeOf(tmpl).todos;
    const instKids = subtreeOf(instProj).todos;
    expect(tmplKids).toHaveLength(2);
    expect(instKids).toHaveLength(2);
    for (const k of [...tmplKids, ...instKids]) {
      expect(k["rt1_repeatingTemplate"]).toBeNull();
      expect(k["rt1_recurrenceRule"]).toBeNull();
    }
    // 6 inserted rows total (template + 2 kids, instance + 2 kids).
    expect(count("SELECT COUNT(*) AS n FROM TMTask WHERE trashed = 0")).toBe(6);
  });

  it("project.make-repeating FIXED with a NESTED repeater (RSIM-R flatten): source PRESERVED, nested repeater flattened, only the template minted", async () => {
    const tag = seedTag(fixture.db, "GammaTag");
    // Someday (area-less) renders a selectable row, so the pure-AX drive applies
    // directly (an area-less Anytime project would refuse, UIC4-d).
    const proj = seedProject(fixture.db, { title: "Gamma Proj", start: "someday" });
    // A plain sibling to-do (survives as a plain copy on the template side).
    const plain = seedTodo(fixture.db, { title: "Plain Task", project: proj, index: 0 });
    fixture.db.prepare("INSERT INTO TMTaskTag (tasks, tags) VALUES (?, ?)").run(plain, tag);
    // A NESTED repeater living inside the project: a hidden template child plus
    // its instance child. Its presence flips make-repeating to the flatten path.
    const nestedTmpl = seedTodo(fixture.db, {
      title: "Nested Repeater",
      project: proj,
      index: 1,
      start: "someday",
      recurrenceRule: true,
    });
    const nestedInst = seedTodo(fixture.db, {
      title: "Nested Repeater",
      project: proj,
      index: 2,
      startDate: "2026-07-05",
      repeatingTemplate: nestedTmpl,
    });

    const res = await runMutation(
      deps(vector),
      "project.make-repeating",
      { uuid: proj, frequency: "weekly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected template uuid");
    const tmpl = res.uuid;

    // Source project PRESERVED and relinked as the current-occurrence instance.
    const src = row(proj);
    expect(src["start"]).toBe(2); // someday
    expect(src["startDate"]).toBe(encodePackedDate("2026-07-05"));
    expect(src["rt1_repeatingTemplate"]).toBe(tmpl);

    // Exactly ONE new project row — the template. No separate instance project.
    const projRows = fixture.db.prepare("SELECT uuid FROM TMTask WHERE type = 1").all() as {
      uuid: string;
    }[];
    expect(projRows.map((r) => r.uuid).toSorted()).toEqual([proj, tmpl].toSorted());
    // No project instance was minted OTHER than the preserved source.
    const projInstances = fixture.db
      .prepare("SELECT uuid FROM TMTask WHERE type = 1 AND rt1_repeatingTemplate = ?")
      .all(tmpl) as { uuid: string }[];
    expect(projInstances.map((r) => r.uuid)).toEqual([proj]);

    // Nested repeater FLATTENED in the preserved source: the hidden template
    // child is hard-deleted; the instance child is demoted to a plain to-do.
    expect(
      fixture.db.prepare("SELECT 1 FROM TMTask WHERE uuid = ?").get(nestedTmpl),
    ).toBeUndefined();
    const demoted = row(nestedInst);
    expect(demoted["rt1_repeatingTemplate"]).toBeNull();
    expect(demoted["rt1_recurrenceRule"]).toBeNull();

    // Source subtree now: the plain sibling + the demoted (flattened) instance.
    const srcKids = subtreeOf(proj).todos;
    expect(srcKids.map((t) => t["title"]).toSorted()).toEqual(["Nested Repeater", "Plain Task"]);

    // Template project holds a PLAIN copy of the FLATTENED subtree (2 to-dos,
    // both plain — the nested hidden template row is NOT copied).
    const tmplKids = subtreeOf(tmpl).todos;
    expect(tmplKids).toHaveLength(2);
    expect(tmplKids.map((t) => t["title"]).toSorted()).toEqual(["Nested Repeater", "Plain Task"]);
    for (const k of tmplKids) {
      expect(k["start"]).toBe(1);
      expect(k["rt1_recurrenceRule"]).toBeNull();
      expect(k["rt1_repeatingTemplate"]).toBeNull();
      expect(k["project"]).toBe(tmpl);
    }
    // The plain sibling's tag is duplicated onto its template-side copy.
    const tmplPlain = tmplKids.find((t) => t["title"] === "Plain Task")!;
    expect(tagsOf(tmplPlain["uuid"] as string)).toEqual([tag]);

    // Template row is the RSIM6 fixed shape.
    expect(row(tmpl)["type"]).toBe(1);
    expect(row(tmpl)["start"]).toBe(2);
    expect(row(tmpl)["rt1_instanceCreationCount"]).toBe(1);
    expect(row(tmpl)["rt1_nextInstanceStartDate"]).toBe(encodePackedDate("2026-07-12"));
  });

  it("project.make-repeating FIXED with ALL-TERMINAL children (RSIM-U): source PRESERVED, children ride along, only the template minted", async () => {
    const tag = seedTag(fixture.db, "DeltaTag");
    // A plain project (no nested repeater) whose every child is terminal
    // (completed and/or canceled) preserves its source (RSIM-U: U-both).
    const proj = seedProject(fixture.db, { title: "Delta Proj", start: "someday" });
    const doneKid = seedTodo(fixture.db, {
      title: "Completed Child",
      project: proj,
      index: 0,
      status: "completed",
    });
    fixture.db.prepare("INSERT INTO TMTaskTag (tasks, tags) VALUES (?, ?)").run(doneKid, tag);
    const cancKid = seedTodo(fixture.db, {
      title: "Canceled Child",
      project: proj,
      index: 1,
      status: "canceled",
    });

    const res = await runMutation(
      deps(vector),
      "project.make-repeating",
      { uuid: proj, frequency: "weekly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected template uuid");
    const tmpl = res.uuid;

    // Source-fate resolves from the FK: PRESERVED → replacedUuid null,
    // childrenReplaced 0 (the terminal children ride along under the instance).
    expect(res.repeating?.replacedUuid).toBeNull();
    expect(res.repeating?.instanceUuid).toBe(proj);
    expect(res.repeating?.childrenReplaced).toBe(0);

    // Source project PRESERVED and relinked as the current-occurrence instance.
    const src = row(proj);
    expect(src["start"]).toBe(2); // someday
    expect(src["startDate"]).toBe(encodePackedDate("2026-07-05"));
    expect(src["rt1_repeatingTemplate"]).toBe(tmpl);

    // Exactly ONE new project row — the template. No separate instance project.
    const projRows = fixture.db.prepare("SELECT uuid FROM TMTask WHERE type = 1").all() as {
      uuid: string;
    }[];
    expect(projRows.map((r) => r.uuid).toSorted()).toEqual([proj, tmpl].toSorted());

    // The ORIGINAL terminal children ride along UNCHANGED under the preserved
    // instance (still present, same uuids, terminal status intact).
    expect(row(doneKid)["status"]).toBe(3);
    expect(row(cancKid)["status"]).toBe(2);
    const srcKids = subtreeOf(proj).todos;
    expect(srcKids.map((t) => t["uuid"]).toSorted()).toEqual([doneKid, cancKid].toSorted());

    // Template project holds a fresh PLAIN copy of both children (status preserved).
    const tmplKids = subtreeOf(tmpl).todos;
    expect(tmplKids).toHaveLength(2);
    expect(tmplKids.map((t) => t["title"]).toSorted()).toEqual([
      "Canceled Child",
      "Completed Child",
    ]);
    for (const k of tmplKids) {
      expect(k["project"]).toBe(tmpl);
      expect(k["rt1_repeatingTemplate"]).toBeNull();
      expect(k["uuid"]).not.toBe(doneKid);
      expect(k["uuid"]).not.toBe(cancKid);
    }
    // Template row is the RSIM6 fixed shape.
    expect(row(tmpl)["type"]).toBe(1);
    expect(row(tmpl)["start"]).toBe(2);
    expect(row(tmpl)["rt1_instanceCreationCount"]).toBe(1);
  });

  it("project.make-repeating FIXED with an OPEN child (RSIM-U control): source DELETED, replacedUuid = source, childrenReplaced counts it", async () => {
    // A single OPEN child keeps the delete-default (U-open) — the all-terminal
    // preserve trigger must not fire.
    const proj = seedProject(fixture.db, { title: "Epsilon Proj", start: "someday" });
    const openKid = seedTodo(fixture.db, { title: "Open Child", project: proj, index: 0 });
    const doneKid = seedTodo(fixture.db, {
      title: "Done Child",
      project: proj,
      index: 1,
      status: "completed",
    });

    const res = await runMutation(
      deps(vector),
      "project.make-repeating",
      { uuid: proj, frequency: "weekly", interval: 1 },
      GUI,
    );
    expect(res.kind).toBe("ok");
    if (res.kind !== "ok" || res.uuid === null) throw new Error("expected template uuid");
    const tmpl = res.uuid;

    // Source + its whole subtree hard-DELETED; the FK-derived fate reports it replaced.
    for (const uuid of [proj, openKid, doneKid]) {
      expect(fixture.db.prepare("SELECT 1 FROM TMTask WHERE uuid = ?").get(uuid)).toBeUndefined();
    }
    expect(res.repeating?.replacedUuid).toBe(proj);
    expect(res.repeating?.childrenReplaced).toBe(2);

    // A SEPARATE instance project was minted (not the source).
    const projInstances = fixture.db
      .prepare("SELECT uuid FROM TMTask WHERE type = 1 AND rt1_repeatingTemplate = ?")
      .all(tmpl) as { uuid: string }[];
    expect(projInstances).toHaveLength(1);
    expect(projInstances[0]!.uuid).not.toBe(proj);
  });

  it("project.complete (RSIM-P P2): cascades to HEADING rows, promotes instance start 2→1", async () => {
    const template = seedProject(fixture.db, {
      title: "Repeating Ops",
      start: "someday",
      recurrenceRule: true,
    });
    const instProj = seedProject(fixture.db, {
      title: "Repeating Ops",
      start: "someday",
      repeatingTemplate: template,
    });
    const head = seedHeading(fixture.db, { title: "Phase 1", project: instProj });
    const headed = seedTodo(fixture.db, { title: "under heading", heading: head });
    const direct = seedTodo(fixture.db, { title: "direct child", project: instProj });

    const res = await runMutation(deps(vector), "project.complete", {
      uuid: instProj,
      children: "auto-complete",
    });
    expect(res.kind).toBe("ok");

    // Heading row (type=2) cascaded to completed — the RSIM-P P2 fix.
    expect(row(head)["status"]).toBe(3);
    expect(row(headed)["status"]).toBe(3);
    expect(row(direct)["status"]).toBe(3);
    // Instance project completed AND promoted start 2→1.
    expect(row(instProj)["status"]).toBe(3);
    expect(row(instProj)["start"]).toBe(1);
    // The template row is untouched (only the instance was completed).
    expect(row(template)["status"]).toBe(0);
    expect(row(template)["start"]).toBe(2);
  });

  it("project.complete on a PLAIN project leaves its start untouched (promotion is instance-only)", async () => {
    const proj = seedProject(fixture.db, { title: "One-off", start: "someday" });
    const res = await runMutation(deps(vector), "project.complete", {
      uuid: proj,
      children: "auto-complete",
    });
    expect(res.kind).toBe("ok");
    expect(row(proj)["status"]).toBe(3);
    expect(row(proj)["start"]).toBe(2); // RSIM-P P2 promotion does NOT fire for non-instances
  });

  it("reschedule-repeat refuses a non-template target", async () => {
    const plain = seedTodo(fixture.db, { title: "not repeating", start: "active" });
    const res = await runMutation(
      deps(vector),
      "todo.reschedule-repeat",
      { uuid: plain, frequency: "daily", interval: 1 },
      { ...GUI, verifyTimeoutMs: 250 },
    );
    // The applier throws (no rule blob); the pipeline surfaces it as a failure,
    // and nothing is written.
    expect(res.kind).not.toBe("ok");
    expect(row(plain)["rt1_recurrenceRule"]).toBeNull();
  });

  it("keeps pause/resume OUT of the simulator matrix (no RSIM-proven shape)", () => {
    for (const op of [
      "todo.pause-repeat",
      "todo.resume-repeat",
      "project.pause-repeat",
      "project.resume-repeat",
    ] as const) {
      expect(vector.matrix[op]).toBeUndefined();
    }
  });
});

describe("simulator fence", () => {
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = {
      THINGS_SIM_WRITES: process.env["THINGS_SIM_WRITES"],
      THINGS_DB: process.env["THINGS_DB"],
      THINGS_API_STATE_DIR: process.env["THINGS_API_STATE_DIR"],
      THINGS_API_CONFIG_DIR: process.env["THINGS_API_CONFIG_DIR"],
    };
    process.env["THINGS_API_STATE_DIR"] = makeTempDir("sim-state");
    process.env["THINGS_API_CONFIG_DIR"] = makeTempDir("sim-config");
  });
  afterEach(() => {
    for (const key of Object.keys(saved)) restoreEnv(key, saved[key]);
  });

  it("no env gate + unmarked/absent THINGS_DB → defaultVectors returns real transports", () => {
    delete process.env["THINGS_SIM_WRITES"];
    delete process.env["THINGS_DB"];
    const vectors = defaultVectors(CONFIG);
    expect(vectors).toHaveLength(4);
    expect(vectors.map((v) => v.id)).toEqual(["url-scheme", "applescript", "shortcuts", "ui"]);
    // None of the real transports is the simulator.
    expect(vectors.some((v) => v.simulates === true)).toBe(false);
  });

  // Marker backstop (2026-07-17 incident): a marked fixture in use WITHOUT the
  // env gate must refuse real transports — this is the exact escape that fired
  // real url-scheme adds at a live app while verification read the fixture.
  it("no env gate but THINGS_DB is a MARKED fixture → defaultVectors throws", () => {
    delete process.env["THINGS_SIM_WRITES"];
    process.env["THINGS_DB"] = fixture.path;
    expect(() => defaultVectors(CONFIG)).toThrow(/bench fixture.*fence is not active/s);
  });

  it("no env gate but the client OPENED a marked fixture (--db) → defaultVectors throws", () => {
    delete process.env["THINGS_SIM_WRITES"];
    delete process.env["THINGS_DB"];
    expect(() => defaultVectors(CONFIG, {}, fixture.path, true)).toThrow(
      /bench fixture.*fence is not active/s,
    );
  });

  it("gate set but scratch state/config dirs unset → defaultVectors throws (audit-pollution guard)", () => {
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    delete process.env["THINGS_API_STATE_DIR"];
    expect(() => defaultVectors(CONFIG, {}, fixture.path)).toThrow(
      /fence is unsatisfied: THINGS_API_STATE_DIR is not set/,
    );
  });

  it("gate set + valid fence → defaultVectors returns ONLY the simulator", () => {
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    const vectors = defaultVectors(CONFIG, {}, fixture.path);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]?.simulates).toBe(true);
  });

  // Fail-closed: once THINGS_SIM_WRITES=1 is set, an unsatisfied fence must THROW
  // rather than fall through to the real transports (which would touch a real app).
  it("gate set but THINGS_DB unset → defaultVectors throws (fail-closed)", () => {
    process.env["THINGS_SIM_WRITES"] = "1";
    delete process.env["THINGS_DB"];
    expect(() => defaultVectors(CONFIG)).toThrow(/fence is unsatisfied: THINGS_DB is not set/);
  });

  it("gate set but no benchFixture marker → defaultVectors throws (fail-closed)", () => {
    fixture.db.prepare("DELETE FROM Meta WHERE key = 'benchFixture'").run();
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    expect(() => defaultVectors(CONFIG, {}, fixture.path)).toThrow(
      /fence is unsatisfied:.*benchFixture/,
    );
  });

  it("gate set but fixture databaseVersion drifted → defaultVectors throws (schema tripwire)", () => {
    // The fixture stamps the modeled generation (27); a STALE 26 fixture — the
    // generation the appliers no longer model — must trip the tripwire, exactly as
    // a future 28 would.
    fixture.db.prepare("UPDATE Meta SET value = '26' WHERE key = 'databaseVersion'").run();
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    expect(() => defaultVectors(CONFIG, {}, fixture.path)).toThrow(
      /fence is unsatisfied:.*databaseVersion 26.*re-modeled in lockstep/s,
    );
  });

  it("gate set but THINGS_DB is a production-container path → defaultVectors throws", () => {
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] =
      "/Users/x/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-XYZ/Things Database.thingsdatabase/main.sqlite";
    expect(() => defaultVectors(CONFIG)).toThrow(/fence is unsatisfied:.*production/);
  });

  it("gate set but client-opened DB != THINGS_DB → defaultVectors throws (split-brain guard)", () => {
    // The applier would write THINGS_DB while the verifier reads the --db path:
    // the fence must reject the mismatch outright.
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    expect(() => defaultVectors(CONFIG, {}, "/some/other/database.sqlite")).toThrow(
      /fence is unsatisfied: the database the client opened .* does not equal THINGS_DB/,
    );
  });

  it("gate set + client-opened DB equals THINGS_DB after normalization → ok", () => {
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    // A non-normalized but equivalent path (extra `/./`) must still satisfy the
    // equality check — resolve() normalizes both sides before comparing.
    const dir = fixture.path.slice(0, fixture.path.lastIndexOf("/"));
    const base = fixture.path.slice(fixture.path.lastIndexOf("/") + 1);
    const vectors = defaultVectors(CONFIG, {}, `${dir}/./${base}`);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]?.simulates).toBe(true);
  });

  it("env set but no benchFixture marker → createSimulatorVector refuses", () => {
    fixture.db.prepare("DELETE FROM Meta WHERE key = 'benchFixture'").run();
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    expect(() => createSimulatorVector(fixture.path)).toThrow(/benchFixture/);
  });

  it("THINGS_DB unset → createSimulatorVector refuses", () => {
    process.env["THINGS_SIM_WRITES"] = "1";
    delete process.env["THINGS_DB"];
    expect(() => createSimulatorVector(fixture.path)).toThrow(/THINGS_DB/);
  });

  it("live env change after creation → execute refuses defensively", async () => {
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    const vector = createSimulatorVector(fixture.path, { now: () => NOW });
    const uuid = seedTodo(fixture.db, { title: "x" });
    // Pull the fence out from under the live instance, then attempt a write.
    delete process.env["THINGS_SIM_WRITES"];
    const res = await runMutation(
      deps(vector),
      "todo.update",
      { uuid, title: "y" },
      { verifyTimeoutMs: 250 },
    );
    expect(res.kind).toBe("verify-failed");
    expect(
      (fixture.db.prepare("SELECT title FROM TMTask WHERE uuid = ?").get(uuid) as { title: string })
        .title,
    ).toBe("x"); // nothing was written
  });
});

describe("simulator fence — host-escape guards (no live app under the fence)", () => {
  let saved: Record<string, string | undefined>;
  let vector: WriteVector;
  beforeEach(() => {
    saved = {
      THINGS_SIM_WRITES: process.env["THINGS_SIM_WRITES"],
      THINGS_DB: process.env["THINGS_DB"],
      THINGS_API_STATE_DIR: process.env["THINGS_API_STATE_DIR"],
      THINGS_API_CONFIG_DIR: process.env["THINGS_API_CONFIG_DIR"],
    };
    process.env["THINGS_SIM_WRITES"] = "1";
    process.env["THINGS_DB"] = fixture.path;
    process.env["THINGS_API_STATE_DIR"] = makeTempDir("sim-state");
    process.env["THINGS_API_CONFIG_DIR"] = makeTempDir("sim-config");
    vector = createSimulatorVector(fixture.path, { now: () => NOW });
  });
  afterEach(() => {
    for (const key of Object.keys(saved)) restoreEnv(key, saved[key]);
  });

  const row = (uuid: string): Record<string, unknown> =>
    fixture.db.prepare("SELECT * FROM TMTask WHERE uuid = ?").get(uuid) as Record<string, unknown>;

  it("simFenceActive reflects the ambient THINGS_DB fence", () => {
    expect(simFenceActive()).toBe(true);
    delete process.env["THINGS_SIM_WRITES"];
    expect(simFenceActive()).toBe(false);
  });

  it("`open` (reveal) does NOT spawn `open` — returns the URI marked simulated", () => {
    // If this touched the host it would call execFileSync('/usr/bin/open', …);
    // under the fence it must return without opening.
    const res = openInThings("ABC123");
    expect(res.simulated).toBe(true);
    expect(res.uri).toBe("things:///show?id=ABC123");
    expect(revealLine(res)).toMatch(/would open .* \(simulated/);
  });

  it("the doctor Automation probe reports itself simulated (no osascript)", () => {
    // A run seam that throws proves the osascript path is never entered.
    const res = probeAutomation({
      isAppRunning: () => true,
      run: () => {
        throw new Error("osascript must not run under the fence");
      },
    });
    expect(res.status).toBe("simulated");
  });

  it("the doctor Accessibility probe reports itself simulated (no osascript)", () => {
    const res = probeAccessibility({
      isAppRunning: () => true,
      run: () => {
        throw new Error("osascript must not run under the fence");
      },
    });
    expect(res.status).toBe("simulated");
  });

  it("fence inactive → the reveal would open for real (simulated=false)", () => {
    delete process.env["THINGS_SIM_WRITES"];
    // We do NOT actually invoke openInThings here (it would spawn `open`); we
    // only assert the guard predicate flips, which is what gates the exec.
    expect(simFenceActive()).toBe(false);
  });

  // ----------------------------------------------------- reorder (ORD-*)
  describe("reorder applier (ORD-1 native-wire re-rank)", () => {
    it("ORD-1 native forward: re-ranks a project's unheaded children into the sent index order", async () => {
      const proj = seedProject(fixture.db, { title: "Proj" });
      const a = seedTodo(fixture.db, { title: "A", project: proj, index: 0 });
      const b = seedTodo(fixture.db, { title: "B", project: proj, index: 1 });
      const c = seedTodo(fixture.db, { title: "C", project: proj, index: 2 });
      const res = await runMutation(deps(vector), "reorder", {
        scope: "project",
        container: { uuid: proj },
        uuids: [c, a, b],
      });
      expect(res.kind).toBe("ok");
      const idx = (u: string) => row(u)["index"] as number;
      expect(idx(c)).toBeLessThan(idx(a));
      expect(idx(a)).toBeLessThan(idx(b));
    });

    it("ORD-1 partial subset: the requested block lands on top, the unrequested tail keeps its order", async () => {
      const proj = seedProject(fixture.db, { title: "Proj" });
      const a = seedTodo(fixture.db, { title: "A", project: proj, index: 0 });
      const b = seedTodo(fixture.db, { title: "B", project: proj, index: 1 });
      const c = seedTodo(fixture.db, { title: "C", project: proj, index: 2 });
      const d = seedTodo(fixture.db, { title: "D", project: proj, index: 3 });
      // Request only [d, b] → wire = [d, b, a, c] (requested first, tail in order).
      const res = await runMutation(deps(vector), "reorder", {
        scope: "project",
        container: { uuid: proj },
        uuids: [d, b],
      });
      expect(res.kind).toBe("ok");
      const idx = (u: string) => row(u)["index"] as number;
      expect(idx(d)).toBeLessThan(idx(b));
      expect(idx(b)).toBeLessThan(idx(a));
      expect(idx(a)).toBeLessThan(idx(c));
    });

    it("ORD-2 today intermix (O12): re-ranks to-dos AND projects on the shared todayIndex axis", async () => {
      const t1 = seedTodo(fixture.db, { title: "T1", startDate: TODAY, todayIndex: 0 });
      const p1 = seedProject(fixture.db, { title: "P1", startDate: TODAY, todayIndex: 1 });
      const t2 = seedTodo(fixture.db, { title: "T2", startDate: TODAY, todayIndex: 2 });
      const res = await runMutation(deps(vector), "reorder", {
        scope: "today",
        uuids: [t2, p1, t1],
      });
      expect(res.kind).toBe("ok");
      const ti = (u: string) => row(u)["todayIndex"] as number;
      expect(ti(t2)).toBeLessThan(ti(p1));
      expect(ti(p1)).toBeLessThan(ti(t1));
    });

    it("ORD-18 axis-isolation: the today scope re-ranks todayIndex only, leaving index untouched", async () => {
      const t1 = seedTodo(fixture.db, { title: "T1", startDate: TODAY, todayIndex: 0, index: 5 });
      const t2 = seedTodo(fixture.db, { title: "T2", startDate: TODAY, todayIndex: 1, index: 6 });
      const res = await runMutation(deps(vector), "reorder", { scope: "today", uuids: [t2, t1] });
      expect(res.kind).toBe("ok");
      expect(row(t1)["index"]).toBe(5); // index axis untouched (ORD-18)
      expect(row(t2)["index"]).toBe(6);
      expect(row(t2)["todayIndex"] as number).toBeLessThan(row(t1)["todayIndex"] as number);
    });

    it("LOGSORT ORD-13 byte-lock: an unswept-resolved movee re-ranks index-only (status/stopDate/umd unchanged)", async () => {
      // Hold the log boundary far in the past so a recently-completed child stays UNSWEPT.
      seedSettings(fixture.db, { logInterval: 4, manualLogDate: 1_000_000_000 });
      const proj = seedProject(fixture.db, { title: "Proj" });
      const open1 = seedTodo(fixture.db, { title: "Open1", project: proj, index: 0 });
      const doneStop = NOW_EPOCH; // > boundary → unswept, so the permit admits it
      const done = seedTodo(fixture.db, {
        title: "Done",
        project: proj,
        index: 1,
        status: "completed",
        stopDate: doneStop,
        modificationDate: 1_780_000_000,
      });
      const preUmd = row(done)["userModificationDate"];
      const res = await runMutation(deps(vector), "reorder", {
        scope: "project",
        container: { uuid: proj },
        uuids: [done, open1],
      });
      expect(res.kind).toBe("ok");
      expect(row(done)["status"]).toBe(3); // still completed (no reopen)
      expect(row(done)["stopDate"]).toBe(doneStop); // stopDate intact
      expect(row(done)["userModificationDate"]).toBe(preUmd); // umd-silent
      expect(row(done)["index"] as number).toBeLessThan(row(open1)["index"] as number);
    });
  });

  // ------------------------------------ resolution timestamps (BACKDT / WG-7)
  describe("resolution-timestamp appliers (BACKDT / WG-7)", () => {
    it("BACKDT complete --completed-at: the to-do lands completed with the exact backdated stopDate", async () => {
      const t = seedTodo(fixture.db, { title: "Ship it", status: "open" });
      const res = await runCompleteWithDate(deps(vector), "todo", t, { completedAt: "2026-06-01" });
      expect(res.kind).toBe("ok");
      expect(row(t)["status"]).toBe(3);
      expect(row(t)["stopDate"]).toBe(stampEpoch("2026-06-01"));
    });

    it("WG-7 flip-preserves-stopDate: cancel --completed-at ends canceled with the backdated stop intact", async () => {
      const t = seedTodo(fixture.db, { title: "Drop it", status: "open" });
      const res = await runCancelWithDate(deps(vector), "todo", t, { completedAt: "2026-05-15" });
      expect(res.kind).toBe("ok");
      expect(row(t)["status"]).toBe(2); // canceled
      // The flip-dance's closing cancel leg must NOT clobber the backdated stopDate.
      expect(row(t)["stopDate"]).toBe(stampEpoch("2026-05-15"));
    });

    it("BACKDT idempotent re-resolve: update --completed-at on a completed row sets the exact stamp and re-applying is stable", async () => {
      const t = seedTodo(fixture.db, { title: "Done", status: "completed", stopDate: NOW_EPOCH });
      const first = await runUpdateDates(deps(vector), "todo", t, { completedAt: "2026-04-01" });
      expect(first.kind).toBe("ok");
      expect(row(t)["stopDate"]).toBe(stampEpoch("2026-04-01"));
      const again = await runUpdateDates(deps(vector), "todo", t, { completedAt: "2026-04-01" });
      expect(again.kind).toBe("ok");
      expect(row(t)["stopDate"]).toBe(stampEpoch("2026-04-01")); // stable
      expect(row(t)["status"]).toBe(3); // still completed
    });

    it("B-PROJ-JSON born-resolved: add --completed-at creates a completed to-do with backdated stop + creation", async () => {
      const res = await runMutation(deps(vector), "todo.add", {
        title: "Logged already",
        createdAt: "2026-03-01",
        completedAt: "2026-03-10",
      });
      expect(res.kind).toBe("ok");
      if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok uuid");
      expect(row(res.uuid)["status"]).toBe(3);
      expect(row(res.uuid)["stopDate"]).toBe(stampEpoch("2026-03-10"));
      expect(row(res.uuid)["creationDate"]).toBe(stampEpoch("2026-03-01"));
    });

    it("born-backdated: add --created-at sets the creation stamp; the item stays open", async () => {
      const res = await runMutation(deps(vector), "todo.add", {
        title: "Old idea",
        createdAt: "2025-01-15",
      });
      expect(res.kind).toBe("ok");
      if (res.kind !== "ok" || res.uuid === null) throw new Error("expected ok uuid");
      expect(row(res.uuid)["status"]).toBe(0); // open
      expect(row(res.uuid)["creationDate"]).toBe(stampEpoch("2025-01-15"));
    });

    it("todo.set-dates exact stamp: update --created-at is status-safe on an open row", async () => {
      const t = seedTodo(fixture.db, { title: "Keep open", status: "open" });
      const res = await runUpdateDates(deps(vector), "todo", t, { createdAt: "2024-12-25" });
      expect(res.kind).toBe("ok");
      expect(row(t)["status"]).toBe(0); // still open
      expect(row(t)["creationDate"]).toBe(stampEpoch("2024-12-25"));
    });
  });
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
