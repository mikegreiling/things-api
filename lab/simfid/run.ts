// SIMFID orchestrator: for every covered-op case, replay the op through the
// simulator (host), normalize the delta, obtain the app-side golden (a fresh
// clone-drive capture when provided, else the checked-in app-golden file, else
// the banked-evidence derivation), and compare with declared tolerances → a
// per-op MATCH / TOLERATED / DIVERGENT verdict. Banks per-case artifacts and
// prints the results table.
//
// Every row names what its golden IS: `app-verified` (a clone capture, fresh or
// checked in — real app truth) or `simulator-anchored` (frozen or derived
// simulator output — a regression anchor that proves nothing about the app).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { SIMFID_CASES, type SimfidCase } from "./cases.ts";
import { compareDeltas } from "./compare.ts";
import { deriveAppGolden, loadCloneDelta } from "./evidence.ts";
import { buildIdentityMap, normalizeDelta } from "./normalize.ts";
import { projectCase, stripOrderColumns } from "./order.ts";
import { replaySimCase } from "./replay.ts";
import type { AppGolden, NormalizedDelta, OpVerdict, Provenance } from "./types.ts";

const REPO_ROOT = new URL("../..", import.meta.url).pathname;

/** Whether a golden is REAL app truth (a clone capture) or simulator output. */
export type Anchor = "app-verified" | "simulator-anchored";

export function anchorOf(p: Provenance): Anchor {
  return p.source === "clone-drive" || p.source === "app-captured"
    ? "app-verified"
    : "simulator-anchored";
}

export interface CaseOutcome {
  caseId: string;
  op: string;
  family: SimfidCase["family"];
  title: string;
  provenance: Provenance;
  anchor: Anchor;
  verdict: OpVerdict;
  simResultKind: string;
  replayError?: string;
  /** Move/reorder entries: the sim side's placement outcome (not judged). */
  simNote?: string;
}

export interface SimfidRunResult {
  runId: string;
  artifactsDir: string;
  outcomes: CaseOutcome[];
  counts: {
    match: number;
    tolerated: number;
    divergent: number;
    error: number;
    appVerified: number;
    simulatorAnchored: number;
  };
}

export interface SimfidRunOptions {
  /** Directory of clone-captured normalized app deltas (<caseId>.json); overrides evidence. */
  appDeltasDir?: string;
  /** Only run cases whose id contains this substring. */
  filter?: string;
}

/** One case's sim side: the normalized delta, with the order projection for an order case. */
export interface SimSide {
  simNorm: NormalizedDelta;
  resultKind: string;
  error?: string;
  note?: string;
}

export async function replayAndNormalize(caseDef: SimfidCase): Promise<SimSide> {
  const replay = await replaySimCase(caseDef);
  const { before, after, delta } = replay.capture;
  const identity = buildIdentityMap(before, after);
  const simNorm = normalizeDelta(delta, identity);
  if (caseDef.order !== undefined) simNorm.order = projectCase(caseDef.order, before, after);
  return {
    simNorm,
    resultKind: replay.resultKind,
    ...(replay.error !== undefined && { error: replay.error }),
    ...(replay.note !== undefined && { note: replay.note }),
  };
}

export async function runSimfid(options: SimfidRunOptions = {}): Promise<SimfidRunResult> {
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const runId = `simfid-${stamp.slice(0, 8)}-${stamp.slice(8)}`;
  const artifactsDir = join(REPO_ROOT, "lab/artifacts", runId);
  mkdirSync(join(artifactsDir, "cases"), { recursive: true });

  const cases = SIMFID_CASES.filter(
    (c) => options.filter === undefined || c.id.includes(options.filter),
  );
  const outcomes: CaseOutcome[] = [];

  for (const caseDef of cases) {
    const sim = await replayAndNormalize(caseDef);
    const simNorm = sim.simNorm;

    // App-side ground truth: a fresh clone capture wins; else the checked-in
    // golden; else banked evidence.
    const cloneDelta = loadCloneDelta(options.appDeltasDir, caseDef.id);
    let golden: AppGolden;
    if (cloneDelta !== null) {
      golden = {
        caseId: caseDef.id,
        op: caseDef.op,
        provenance: { source: "clone-drive", runId, note: "fresh guest-CLI capture" },
        delta: cloneDelta,
      };
    } else {
      golden = deriveAppGolden(caseDef, simNorm);
    }

    const orderMode = caseDef.order !== undefined;
    const verdict = orderMode
      ? compareDeltas(stripOrderColumns(simNorm), stripOrderColumns(golden.delta), {
          orderMode: true,
          orderTitles: new Set((caseDef.order ?? []).flatMap((s) => s.titles)),
        })
      : compareDeltas(simNorm, golden.delta);
    outcomes.push({
      caseId: caseDef.id,
      op: caseDef.op,
      family: caseDef.family,
      title: caseDef.title,
      provenance: golden.provenance,
      anchor: anchorOf(golden.provenance),
      verdict,
      simResultKind: sim.resultKind,
      ...(sim.error !== undefined ? { replayError: sim.error } : {}),
      ...(sim.note !== undefined ? { simNote: sim.note } : {}),
    });

    writeFileSync(
      join(artifactsDir, "cases", `${caseDef.id}.json`),
      JSON.stringify(
        {
          caseDef: { id: caseDef.id, op: caseDef.op, title: caseDef.title },
          simNorm,
          golden,
          verdict,
          replay: { resultKind: sim.resultKind, error: sim.error, note: sim.note },
        },
        null,
        2,
      ),
    );
  }

  const counts = {
    match: outcomes.filter((o) => o.verdict.verdict === "MATCH").length,
    tolerated: outcomes.filter((o) => o.verdict.verdict === "TOLERATED").length,
    divergent: outcomes.filter((o) => o.verdict.verdict === "DIVERGENT").length,
    error: outcomes.filter((o) => o.replayError !== undefined).length,
    appVerified: outcomes.filter((o) => o.anchor === "app-verified").length,
    simulatorAnchored: outcomes.filter((o) => o.anchor === "simulator-anchored").length,
  };

  const table = renderTable(outcomes);
  writeFileSync(join(artifactsDir, "results.md"), table);
  writeFileSync(
    join(artifactsDir, "summary.json"),
    JSON.stringify({ runId, counts, outcomes }, null, 2),
  );

  return { runId, artifactsDir, outcomes, counts };
}

function provTag(p: Provenance): string {
  switch (p.source) {
    case "clone-drive":
      return `clone-drive (${p.runId})`;
    case "app-captured":
      return `app-captured (${p.ref})`;
    case "simulator-anchored":
      return `simulator-anchored, NOT app-verified (${p.ref})`;
    case "rsim-evidence":
      return `rsim-evidence (${p.ref})`;
    case "suite-evidence":
      return `suite-evidence (${p.ref})`;
  }
}

/** Render the per-op verdict table (MATCH / TOLERATED(<which>) / DIVERGENT(<detail>)). */
export function renderTable(outcomes: CaseOutcome[]): string {
  const lines: string[] = [];
  lines.push("| Case | Op | Family | Verdict | Anchor | App-side provenance |");
  lines.push("|---|---|---|---|---|---|");
  for (const o of outcomes) {
    const v =
      o.verdict.verdict === "TOLERATED"
        ? `TOLERATED(${o.verdict.tolerances.join(", ")})`
        : o.verdict.verdict === "DIVERGENT"
          ? o.verdict.summary
          : "MATCH";
    const err = o.replayError !== undefined ? ` ⚠️ ${o.replayError}` : "";
    lines.push(
      `| \`${o.caseId}\` | \`${o.op}\` | ${o.family} | ${v}${err} | ${o.anchor} | ${provTag(o.provenance)} |`,
    );
  }
  return lines.join("\n") + "\n";
}
