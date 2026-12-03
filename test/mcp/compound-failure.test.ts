/**
 * MCP failure framing for compound writes whose per-item account says part of
 * the work did not land. Each tool here used to hand back a plain (success)
 * result while the CLI exited nonzero for the same outcome. The client's write
 * methods are replaced with canned WRONG outcomes — the server's mapping is the
 * subject, so nothing is dispatched anywhere — and each call must come back
 * flagged `isError`, with the per-item detail still in the payload.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { ThingsClient } from "../../src/client.ts";
import type { MutationResult } from "../../src/write/pipeline.ts";
import { createThingsMcpServer, type BakedCapability } from "../../src/mcp/server.ts";
import { buildFixtureDb, type FixtureDb } from "../fixtures/build-db.ts";
import { seedHeading, seedProject } from "../fixtures/seed.ts";

/** Per-test overrides of the client's write methods (the canned outcomes). */
const writeOverrides: Partial<ThingsClient["write"]> = {};

vi.mock("../../src/index.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/index.ts")>();
  return {
    ...actual,
    openThings: (options: Parameters<typeof actual.openThings>[0]) => {
      const real = actual.openThings(options);
      Object.assign(real.write, writeOverrides);
      return real;
    },
  };
});

const NOW = new Date("2026-07-05T12:00:00Z");

let fixture: FixtureDb;
let stateDir: string;
let client: Client;
let close: () => Promise<void>;

function grantedCapability(): BakedCapability {
  const host = { bundleId: "test.host", name: "the test host" };
  return {
    read: { mode: "helpers", detail: "reads are served by the reader", remediation: [], host },
    write: { mode: "deputy", detail: "the deputy holds app control", remediation: [], host },
    ui: { mode: "helpers", detail: "the helpers hold GUI-driving", remediation: [], host },
  };
}

async function connect(): Promise<void> {
  const env = {
    ...process.env,
    THINGS_DB: fixture.path,
    THINGS_API_STATE_DIR: stateDir,
    THINGS_API_CONFIG_DIR: join(stateDir, "config"),
  };
  const server = createThingsMcpServer({
    dbPath: fixture.path,
    capability: grantedCapability(),
    onStartupWarning: () => {},
    openOptions: {
      env,
      vectors: [],
      now: () => NOW,
      writeOverrides: { isAppRunning: () => true, ensureRunning: async () => true },
    },
  });
  client = new Client({ name: "test-client", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  close = async () => {
    await client.close();
    await server.close();
  };
}

function textOf(result: unknown): unknown {
  const content = (result as { content: { type: string; text: string }[] }).content;
  return JSON.parse(content[0]?.text ?? "null");
}

const OK_LEG: Extract<MutationResult, { kind: "ok" }> = {
  kind: "ok",
  op: "todo.reopen",
  uuid: "child-ok",
  observed: null,
  vector: "applescript",
  tier: 0,
};

const FAILED_LEG: Extract<MutationResult, { kind: "verify-failed" }> = {
  kind: "verify-failed",
  op: "todo.reopen",
  reason: "timeout",
  expected: { mode: "update", uuid: "child-bad", assert: [] },
  observed: null,
  detail: "the reopen did not show up",
};

beforeEach(() => {
  fixture = buildFixtureDb();
  stateDir = mkdtempSync(join(tmpdir(), "things-api-mcp-compound-"));
  for (const key of Object.keys(writeOverrides)) {
    delete (writeOverrides as Record<string, unknown>)[key];
  }
});
afterEach(async () => {
  await close();
  fixture.close();
  rmSync(stateDir, { recursive: true, force: true });
});

describe("MCP compound writes with a failed part are tool errors", () => {
  it("batch: a failed line makes the call an error, keeping every line's outcome", async () => {
    writeOverrides.batch = async () => ({
      results: [
        {
          index: 0,
          op: "todo.add",
          outcome: { ...OK_LEG, op: "todo.add", uuid: "new-1" },
        },
        { index: 1, op: "todo.add", outcome: { ...FAILED_LEG, op: "todo.add" } },
      ],
      tempIdMapping: {},
    });
    await connect();
    const result = await client.callTool({
      name: "batch",
      arguments: {
        ops: [
          { op: "todo.add", params: { title: "one" } },
          { op: "todo.add", params: { title: "two" } },
        ],
      },
    });
    expect(result.isError).toBe(true);
    const lines = textOf(result) as { outcome: string }[];
    expect(lines.map((l) => l.outcome)).toEqual(["ok", "verify-failed"]);
  });

  it("batch: an all-ok batch is not an error", async () => {
    writeOverrides.batch = async () => ({
      results: [{ index: 0, op: "todo.add", outcome: { ...OK_LEG, op: "todo.add" } }],
      tempIdMapping: {},
    });
    await connect();
    const result = await client.callTool({
      name: "batch",
      arguments: { ops: [{ op: "todo.add", params: { title: "one" } }] },
    });
    expect(result.isError).not.toBe(true);
  });

  for (const outcome of ["failed", "partial"] as const) {
    it(`undo: a ${outcome} inverse makes the call an error, keeping the per-item account`, async () => {
      writeOverrides.undo = async () => [
        {
          plan: { kind: "irreversible", reason: "test", target: null } as never,
          results: [FAILED_LEG],
          outcome,
        },
      ];
      await connect();
      const result = await client.callTool({ name: "undo", arguments: {} });
      expect(result.isError).toBe(true);
      const items = textOf(result) as { outcome: string }[];
      expect(items[0]?.outcome).toBe(outcome);
    });
  }

  it("set_status open (reopen project) with a failed child restore is an error", async () => {
    const proj = seedProject(fixture.db, { title: "P", status: "completed" });
    writeOverrides.reopenProject = async () => ({
      project: { ...OK_LEG, op: "project.reopen", uuid: proj },
      children: [
        { uuid: "child-ok", title: "fine", result: OK_LEG },
        { uuid: "child-bad", title: "stuck", result: FAILED_LEG },
      ],
    });
    await connect();
    const result = await client.callTool({
      name: "set_status",
      arguments: { scope: "project", uuid: proj, status: "open", restore_children: true },
    });
    expect(result.isError).toBe(true);
    const outcome = textOf(result) as { project: { kind: string }; children: unknown[] };
    expect(outcome.project.kind).toBe("ok");
    expect(outcome.children).toHaveLength(2);
  });

  it("heading unarchive_heading with a failed child restore is an error", async () => {
    const project = seedProject(fixture.db, { title: "U-Proj" });
    const heading = seedHeading(fixture.db, { title: "Archived", project });
    writeOverrides.unarchiveHeading = async () => ({
      heading: { ...OK_LEG, op: "project.unarchive-heading", uuid: heading },
      children: [{ uuid: "child-bad", title: "stuck", result: FAILED_LEG }],
    });
    await connect();
    const result = await client.callTool({
      name: "heading",
      arguments: { action: "unarchive_heading", project, heading, restore_children: true },
    });
    expect(result.isError).toBe(true);
    const outcome = textOf(result) as { heading: { kind: string }; children: unknown[] };
    expect(outcome.heading.kind).toBe("ok");
    expect(outcome.children).toHaveLength(1);
  });

  it("heading add_heading whose placement failed is an error naming the created heading", async () => {
    const project = seedProject(fixture.db, { title: "A-Proj" });
    writeOverrides.addHeading = async () => ({
      kind: "heading-placement-failed",
      op: "project.add-heading",
      uuid: "head-new",
      created: { ...OK_LEG, op: "project.add-heading", uuid: "head-new" },
      failed: { ...FAILED_LEG, op: "project.move-heading" },
      detail: 'the heading "New" was created (head-new), but placing it did not complete',
    });
    await connect();
    const result = await client.callTool({
      name: "heading",
      arguments: { action: "add_heading", project, title: "New", first: true },
    });
    expect(result.isError).toBe(true);
    const error = textOf(result) as { code: string; details: { uuid: string } };
    expect(error.code).toBe("verify-failed:placement");
    expect(error.details.uuid).toBe("head-new");
  });

  it("heading add_heading hands dangerously_drive_gui to the placement", async () => {
    const project = seedProject(fixture.db, { title: "A-Proj" });
    const seen: unknown[] = [];
    writeOverrides.addHeading = async (_p, _t, _placement, options) => {
      seen.push(options);
      return { ...OK_LEG, op: "project.add-heading", uuid: "head-new" };
    };
    await connect();
    const result = await client.callTool({
      name: "heading",
      arguments: {
        action: "add_heading",
        project,
        title: "New",
        first: true,
        dangerously_drive_gui: true,
      },
    });
    expect(result.isError).not.toBe(true);
    expect(seen[0]).toMatchObject({ dangerouslyDriveGui: true });
  });

  it("move_todo whose placement failed after the membership landed is an error", async () => {
    writeOverrides.moveTodos = async () => ({
      kind: "move-placement-failed",
      op: "todo.move",
      movees: [{ uuid: "t1", title: "T" }],
      membership: [{ ...OK_LEG, op: "todo.move", uuid: "t1", undoToken: "m-abc" }],
      failed: [{ ...FAILED_LEG, op: "reorder" }],
      detail: "moved 1 item(s) into P, but placing them did not complete",
    });
    const proj = seedProject(fixture.db, { title: "P" });
    await connect();
    const result = await client.callTool({
      name: "move_todo",
      arguments: { uuids: ["t1"], to_project: proj },
    });
    expect(result.isError).toBe(true);
    const error = textOf(result) as {
      code: string;
      details: { membership: { undoToken: string }[] };
    };
    expect(error.code).toBe("verify-failed:placement");
    expect(error.details.membership[0]?.undoToken).toBe("m-abc");
  });
});
