// SIMFID host-side replay: drive one covered op through the FULL write pipeline
// with the simulator vector, against a fresh synthetic fixture, capturing the
// row-level DB delta. This is the same end-to-end path
// test/engine/write-simulator.test.ts exercises — guards → plan → execute →
// verified read-after-write → audit — so the captured SIM delta is exactly what
// the appliers produce in production simulation, not a re-derivation.
//
// ORDER cases (cases.ts `entry: "move" | "reorder"`) replay through the
// orchestrators the CLI's `todo move` / `reorder` verbs call, so the sim side
// plans exactly what the guest CLI plans — membership leg, placement leg,
// fallback choice — and only the vector underneath differs.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AuditRecord } from "../../src/audit/schema.ts";
import type { ThingsApiConfig } from "../../src/config.ts";
import type { FingerprintStatus } from "../../src/db/fingerprint.ts";
import { runTodoMove, runUniversalReorder } from "../../src/write/move.ts";
import type { OperationKind } from "../../src/write/operations.ts";
import { runMutation, type WriteDeps } from "../../src/write/pipeline.ts";
import { createSimulatorVector } from "../../src/write/vectors/simulator.ts";
import { buildFixtureDb } from "../../test/fixtures/build-db.ts";
import { diffSnapshots } from "../runner/differ.ts";
import type { SimfidCase } from "./cases.ts";
import { snapshotDb } from "./snapshot.ts";
import type { RawCapture } from "./types.ts";

/** Pinned instant — matches the RSIM campaigns' clock (2026-07-05 12:00, a Sunday). */
const NOW = new Date("2026-07-05T12:00:00Z");

/**
 * The write config the replay runs under. The ordering keys mirror the CLI's
 * SHIPPED DEFAULTS (src/config.ts loadConfig) — allow-experimental on, the bounce
 * enabled with its 30-item cap — because the clone leg drives the guest CLI on a
 * default config and the order cases must plan exactly what it plans. (They were
 * absent/false before SFORD1, which would have made every reorder and placement
 * leg refuse on the sim side before an applier ran.) `ui.enabled` stays on for the
 * recurrence family's GUI ops; the chord vector is unavailable under the
 * simulator fence regardless, so it changes no reorder route.
 */
const CONFIG: ThingsApiConfig = {
  profile: "workstation",
  maxDisruption: 3,
  actor: "simfid",
  auditEnabled: true,
  acceptedFingerprint: null,
  allowExperimental: true,
  bounceEnabled: true,
  bounceMaxItems: 30,
  ui: { enabled: true },
  host: "simfid-host",
};

function okFingerprint(): FingerprintStatus {
  return {
    kind: "ok",
    observation: { databaseVersion: 27, tables: [], fingerprint: "sha256:simfid" },
  };
}

export interface ReplayResult {
  capture: RawCapture;
  resultKind: string;
  error?: string;
  /** For move/reorder entries: the placement outcome, banked beside the case (not judged). */
  note?: string;
}

type AnyResult = { kind: string } & Record<string, unknown>;

/**
 * Replay a case's op through the simulator and capture its row-level delta.
 * Sets the simulator fence env for the duration and restores it after.
 */
export async function replaySimCase(caseDef: SimfidCase): Promise<ReplayResult> {
  const fixture = buildFixtureDb({ benchMarker: true });
  const saved: Record<string, string | undefined> = {};
  const setEnv = (k: string, v: string): void => {
    saved[k] = process.env[k];
    process.env[k] = v;
  };
  setEnv("THINGS_SIM_WRITES", "1");
  setEnv("THINGS_DB", fixture.path);
  setEnv("THINGS_API_STATE_DIR", mkdtempSync(join(tmpdir(), "simfid-state-")));
  setEnv("THINGS_API_CONFIG_DIR", mkdtempSync(join(tmpdir(), "simfid-config-")));

  try {
    const seeded = caseDef.seed(fixture.db);
    const opts = seeded.opts ?? {};
    const auditRecords: AuditRecord[] = [];
    const deps: WriteDeps = {
      db: fixture.db,
      vectors: [createSimulatorVector(fixture.path, { now: () => NOW })],
      config: CONFIG,
      audit: { append: (r) => auditRecords.push(r) },
      fingerprint: okFingerprint,
      lockPath: join(tmpdir(), `simfid-lock-${process.pid}-${caseDef.id}`),
      isAppRunning: () => true,
      ensureRunning: async () => true,
      now: () => NOW,
    };

    const before = snapshotDb(fixture.db);
    const entry = caseDef.entry ?? "mutation";
    let res: AnyResult;
    let okKind: string;
    if (entry === "move") {
      if (seeded.move === undefined) throw new Error(`${caseDef.id}: move entry needs a request`);
      res = (await runTodoMove(deps, seeded.move, opts)) as unknown as AnyResult;
      okKind = "move-ok";
    } else if (entry === "reorder") {
      if (seeded.reorder === undefined)
        throw new Error(`${caseDef.id}: reorder entry needs a request`);
      res = (await runUniversalReorder(deps, seeded.reorder, opts)) as unknown as AnyResult;
      okKind = "move-ok";
    } else {
      res = (await runMutation(
        deps,
        caseDef.op as OperationKind,
        (seeded.params ?? {}) as never,
        opts,
      )) as unknown as AnyResult;
      okKind = "ok";
    }
    const after = snapshotDb(fixture.db);
    const delta = diffSnapshots(before, after);

    return {
      capture: { before, after, delta },
      resultKind: res.kind,
      ...(res.kind !== okKind ? { error: `${entry} ${res.kind}: ${describe(res)}` } : {}),
      ...(entry !== "mutation" ? { note: describeMove(res) } : {}),
    };
  } finally {
    fixture.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** A move result's placement class + note — the route this side took, on record. */
function describeMove(res: AnyResult): string {
  const cls = typeof res["placementClass"] === "string" ? res["placementClass"] : "?";
  const note = typeof res["note"] === "string" ? res["note"] : "";
  return `${res.kind} placementClass=${cls}${note !== "" ? ` — ${note}` : ""}`;
}

function describe(res: AnyResult): string {
  const parts: string[] = [];
  if (typeof res["reason"] === "string") parts.push(res["reason"]);
  if (typeof res["detail"] === "string") parts.push(res["detail"]);
  return parts.join(" — ") || res.kind;
}
