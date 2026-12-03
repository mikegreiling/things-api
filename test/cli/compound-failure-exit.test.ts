/**
 * CLI exit codes for writes whose first part landed and whose second part did
 * not. The client's write methods are replaced with canned WRONG outcomes — the
 * CLI's rendering and exit code are the subject, so nothing is dispatched
 * anywhere — and each command must exit 3 (verify-failed), never 0.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildProgram } from "../../src/cli/main.ts";
import type { ThingsClient } from "../../src/client.ts";
import type { MutationResult } from "../../src/write/pipeline.ts";
import { ExitCode } from "../../src/contracts.ts";
import { buildFixtureDb, type FixtureDb } from "../fixtures/build-db.ts";
import { seedHeading, seedProject, seedTodo } from "../fixtures/seed.ts";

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

let fixture: FixtureDb;
let stateDir: string;
let stdout: string[];
let stderr: string[];
const envBackup: Record<string, string | undefined> = {};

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
  stateDir = mkdtempSync(join(tmpdir(), "things-api-cli-compound-"));
  for (const key of ["THINGS_DB", "THINGS_API_STATE_DIR", "THINGS_API_CONFIG_DIR"]) {
    envBackup[key] = process.env[key];
  }
  process.env["THINGS_DB"] = fixture.path;
  process.env["THINGS_API_STATE_DIR"] = stateDir;
  process.env["THINGS_API_CONFIG_DIR"] = join(stateDir, "config");
  for (const key of Object.keys(writeOverrides)) {
    delete (writeOverrides as Record<string, unknown>)[key];
  }
  stdout = [];
  stderr = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  process.exitCode = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const [key, value] of Object.entries(envBackup)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fixture.close();
  rmSync(stateDir, { recursive: true, force: true });
  process.exitCode = undefined;
});

async function run(argv: string[]): Promise<void> {
  const program = buildProgram();
  program.exitOverride();
  await program.parseAsync(["node", "things", ...argv]);
}

describe("CLI exit 3 when the second part of a write did not land", () => {
  it("project unarchive-heading --restore-children exits 3 when a child restore failed", async () => {
    const project = seedProject(fixture.db, { title: "U-Proj" });
    const heading = seedHeading(fixture.db, { title: "Archived", project });
    writeOverrides.unarchiveHeading = async () => ({
      heading: { ...OK_LEG, op: "project.unarchive-heading", uuid: heading },
      children: [
        { uuid: "child-ok", title: "fine", result: OK_LEG },
        { uuid: "child-bad", title: "stuck", result: FAILED_LEG },
      ],
    });
    await run(["project", "unarchive-heading", project, heading, "--restore-children"]);
    expect(process.exitCode).toBe(ExitCode.VerifyFailed);
    expect(stderr.join("")).toContain("restored: stuck (verify-failed)");
  });

  it("project unarchive-heading --restore-children exits 0 when every child came back", async () => {
    const project = seedProject(fixture.db, { title: "U-Proj" });
    const heading = seedHeading(fixture.db, { title: "Archived", project });
    writeOverrides.unarchiveHeading = async () => ({
      heading: { ...OK_LEG, op: "project.unarchive-heading", uuid: heading },
      children: [{ uuid: "child-ok", title: "fine", result: OK_LEG }],
    });
    await run(["project", "unarchive-heading", project, heading, "--restore-children"]);
    expect(process.exitCode).toBe(ExitCode.Ok);
  });

  it("project add-heading exits 3 with the created uuid when its placement failed", async () => {
    const project = seedProject(fixture.db, { title: "A-Proj" });
    writeOverrides.addHeading = async () => ({
      kind: "heading-placement-failed",
      op: "project.add-heading",
      uuid: "head-new",
      created: { ...OK_LEG, op: "project.add-heading", uuid: "head-new" },
      failed: { ...FAILED_LEG, op: "project.move-heading" },
      detail: 'the heading "New" was created (head-new), but placing it did not complete',
    });
    await run(["project", "add-heading", project, "New", "--first", "--json"]);
    expect(process.exitCode).toBe(ExitCode.VerifyFailed);
    const env = JSON.parse(stdout.join("").trim().split("\n").at(-1) ?? "") as {
      ok: boolean;
      error: { code: string; detail: { uuid: string } };
    };
    expect(env.ok).toBe(false);
    expect(env.error.code).toBe("verify-failed:placement");
    expect(env.error.detail.uuid).toBe("head-new");
  });

  it("project add-heading --dangerously-drive-gui hands the acknowledgement to the placement", async () => {
    const project = seedProject(fixture.db, { title: "A-Proj" });
    const seen: { placement: unknown; options: unknown }[] = [];
    writeOverrides.addHeading = async (_p, _t, placement, options) => {
      seen.push({ placement, options });
      return { ...OK_LEG, op: "project.add-heading", uuid: "head-new" };
    };
    await run(["project", "add-heading", project, "New", "--first", "--dangerously-drive-gui"]);
    expect(process.exitCode).toBe(ExitCode.Ok);
    expect(seen[0]?.placement).toEqual({ position: "first" });
    expect(seen[0]?.options).toMatchObject({ dangerouslyDriveGui: true });
  });

  it("project add-heading without a position needs no acknowledgement", async () => {
    const project = seedProject(fixture.db, { title: "A-Proj" });
    const seen: { placement: unknown; options: unknown }[] = [];
    writeOverrides.addHeading = async (_p, _t, placement, options) => {
      seen.push({ placement, options });
      return { ...OK_LEG, op: "project.add-heading", uuid: "head-new" };
    };
    await run(["project", "add-heading", project, "New"]);
    expect(process.exitCode).toBe(ExitCode.Ok);
    expect(seen[0]?.placement).toBeUndefined();
    expect(seen[0]?.options).not.toHaveProperty("dangerouslyDriveGui");
  });

  it("project add-heading refused before the create exits 4 with move-heading's refusal code", async () => {
    const project = seedProject(fixture.db, { title: "A-Proj" });
    writeOverrides.addHeading = async () => ({
      kind: "blocked",
      op: "project.move-heading",
      reason: "hazard",
      hazard: "H-UI-DRIVE",
      detail: "this operation drives the local Things app",
      remediation: "pass dangerouslyDriveGui (--dangerously-drive-gui) to proceed",
    });
    await run(["project", "add-heading", project, "New", "--first", "--json"]);
    expect(process.exitCode).toBe(ExitCode.Blocked);
    const env = JSON.parse(stdout.join("").trim().split("\n").at(-1) ?? "") as {
      ok: boolean;
      error: { code: string };
    };
    expect(env.ok).toBe(false);
    expect(env.error.code).toBe("blocked:H-UI-DRIVE");
  });

  it("todo move exits 3 when the membership landed but the placement did not", async () => {
    const proj = seedProject(fixture.db, { title: "P" });
    const t = seedTodo(fixture.db, { title: "T", start: "inbox" });
    writeOverrides.moveTodos = async () => ({
      kind: "move-placement-failed",
      op: "todo.move",
      movees: [{ uuid: t, title: "T" }],
      membership: [{ ...OK_LEG, op: "todo.move", uuid: t, undoToken: "m-abc" }],
      failed: [{ ...FAILED_LEG, op: "reorder" }],
      detail: "moved 1 item(s) into P, but placing them did not complete",
    });
    await run(["todo", "move", t, "--to-project", proj, "--last"]);
    expect(process.exitCode).toBe(ExitCode.VerifyFailed);
    const err = stderr.join("");
    expect(err).toContain("PLACEMENT FAILED");
    expect(err).not.toContain("allow-experimental");
  });
});
