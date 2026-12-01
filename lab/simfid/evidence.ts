// SIMFID app-side ground truth. The strongest source is a FRESH clone drive
// (lab/scripts/simfid.sh → a normalized app delta per case in the run artifact
// dir); until that runs for a case, the app golden is derived here from the
// BANKED probe evidence:
//
//   - CRUD ops: the app behaviour is the modeled behaviour — the a/e/o/u/r/p/s
//     suites already certified the real app does exactly this. The golden equals
//     the normalized sim delta (a regression anchor; provenance suite-evidence).
//     These rows are NOT independent re-captures this run; a clone drive
//     upgrades them.
//   - recurrence / subtree ops: the golden is the modeled delta PLUS the
//     documented app-only extras RSIM/RSIM-R/RSIM-S observed but the simulator
//     deliberately does not emit — the junk instance `rt1_nextInstanceStartDate`
//     sentinel and the nondeterministic per-child instance→template back-link.
//     Layering these in is what exercises the declared tolerances end-to-end,
//     and reflects the real app's observed shape (provenance rsim-evidence).
//
// A checked-in golden file (lab/simfid/app-golden/<id>.json, a FrozenGolden) or
// the run's --app-deltas dir OVERRIDES the derivation entirely. Since SFORD1
// every case has a checked-in file, labelled by what it is: `app-captured` (a
// real clone capture, frozen) or `simulator-anchored` (this derivation, frozen —
// a regression anchor against simulator edits that proves NOTHING about the app).
// The derivation below is now only what `freeze.ts` freezes, and the fallback
// for a newly added case before its first freeze.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { SimfidCase } from "./cases.ts";
import type {
  AppGolden,
  CellValue,
  FrozenGolden,
  NormalizedDelta,
  NormalizedRow,
  Provenance,
} from "./types.ts";

const REPO_ROOT = new URL("../..", import.meta.url).pathname;

/**
 * The app's uninitialized junk value on a minted instance's next-start column.
 *
 * ≤3.22-derived (RSIM). Under Things 3.23 the 26→27 migration NULLs this column on
 * every non-template row (GV4 §2.1), but nothing has measured what 3.23 writes on a
 * FRESHLY minted instance — and the rows this constant is layered onto are the
 * rsim-evidence recurrence/subtree family, all captured under ≤3.22. It is layered
 * in to keep those goldens honest to the evidence they came from; an AX-capable
 * 3.23 clone drive is what would replace it.
 */
const INSTANCE_NEXT_SENTINEL = 69760;

function clone(delta: NormalizedDelta): NormalizedDelta {
  return JSON.parse(JSON.stringify(delta)) as NormalizedDelta;
}

const isTemplateRef = (v: CellValue): boolean =>
  typeof v === "string" && (v.startsWith("project:") || v.startsWith("todo:"));

/** A top-level INSTANCE row: carries a template back-link, not filed under a container. */
function isTopLevelInstance(row: NormalizedRow): boolean {
  const f = row.fields;
  return (
    isTemplateRef(f["rt1_repeatingTemplate"] ?? null) &&
    (f["project"] ?? null) === null &&
    (f["heading"] ?? null) === null
  );
}

/**
 * Layer the documented app-only recurrence extras onto a modeled delta:
 *  (1) every top-level instance row gets the junk `rt1_nextInstanceStartDate`
 *      sentinel (RSIM);
 *  (2) if the delta mints an instance PROJECT with subtree children, stamp the
 *      FIRST direct instance-side child's `rt1_repeatingTemplate` with the
 *      template — modelling ONE draw of the app's nondeterministic per-child
 *      stamping (RSIM-R C2 / RSIM-S S1d) so the tolerance is exercised.
 */
function layerRecurrenceExtras(delta: NormalizedDelta): void {
  for (const row of delta.inserted) {
    if (row.table === "TMTask" && isTopLevelInstance(row)) {
      row.fields["rt1_nextInstanceStartDate"] = INSTANCE_NEXT_SENTINEL;
    }
  }
  // Find the instance project (type=1 row with a template back-link).
  const instanceProject = delta.inserted.find(
    (r) =>
      r.table === "TMTask" &&
      r.fields["type"] === 1 &&
      isTemplateRef(r.fields["rt1_repeatingTemplate"] ?? null),
  );
  if (instanceProject === undefined) return;
  const templateRef = instanceProject.fields["rt1_repeatingTemplate"] ?? null;
  const firstChild = delta.inserted.find(
    (r) =>
      r.table === "TMTask" &&
      r.fields["type"] === 0 &&
      (r.fields["project"] ?? null) === instanceProject.placeholder,
  );
  if (firstChild !== undefined) firstChild.fields["rt1_repeatingTemplate"] = templateRef;
}

export const APP_GOLDEN_DIR = join(REPO_ROOT, "lab/simfid/app-golden");

/** The checked-in golden for a case, if one exists (app-golden/<id>.json). */
export function loadFrozenGolden(caseDef: SimfidCase): AppGolden | null {
  const filePath = join(APP_GOLDEN_DIR, `${caseDef.id}.json`);
  if (!existsSync(filePath)) return null;
  const frozen = JSON.parse(readFileSync(filePath, "utf8")) as FrozenGolden;
  if (frozen.anchor !== "app-captured" && frozen.anchor !== "simulator-anchored") {
    throw new Error(`${filePath}: anchor must be "app-captured" or "simulator-anchored"`);
  }
  return {
    caseId: caseDef.id,
    op: caseDef.op,
    provenance:
      frozen.anchor === "app-captured"
        ? {
            source: "app-captured",
            ref: `${frozen.source}${frozen.app !== undefined ? `, ${frozen.app}` : ""}`,
            note: "checked-in app capture",
          }
        : {
            source: "simulator-anchored",
            ref: frozen.source,
            note: "frozen simulator output — a regression anchor, NOT app-verified",
          },
    delta: frozen.delta,
  };
}

/** Build the app golden for a case: a checked-in file wins, else the banked-evidence derivation. */
export function deriveAppGolden(caseDef: SimfidCase, simNorm: NormalizedDelta): AppGolden {
  return loadFrozenGolden(caseDef) ?? deriveFromEvidence(caseDef, simNorm);
}

/**
 * The banked-evidence derivation alone (ignoring any checked-in file): the
 * normalized sim delta, plus the documented app-only recurrence extras for the
 * recurrence/subtree family. This is what `freeze.ts` freezes for the
 * simulator-anchored cases — which is exactly why those files are labelled as
 * simulator output and never as app truth.
 */
export function deriveFromEvidence(caseDef: SimfidCase, simNorm: NormalizedDelta): AppGolden {
  const delta = clone(simNorm);
  let provenance: Provenance;
  if (caseDef.family === "crud") {
    provenance = {
      source: "suite-evidence",
      ref: caseDef.evidence,
      note: "modeled == suite-certified app behaviour",
    };
  } else {
    layerRecurrenceExtras(delta);
    provenance = {
      source: "rsim-evidence",
      ref: caseDef.evidence,
      note: "modeled + documented app-only extras",
    };
  }
  return { caseId: caseDef.id, op: caseDef.op, provenance, delta };
}

/** Load a clone-captured normalized app delta from a run's --app-deltas dir, if present. */
export function loadCloneDelta(
  appDeltasDir: string | undefined,
  caseId: string,
): NormalizedDelta | null {
  if (appDeltasDir === undefined) return null;
  const path = join(appDeltasDir, `${caseId}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as NormalizedDelta;
}
