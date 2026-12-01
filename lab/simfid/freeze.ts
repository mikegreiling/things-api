// SIMFID golden freezer (SFORD1). Writes lab/simfid/app-golden/<id>.json in the
// FrozenGolden shape, labelled by what it is — never one posing as the other:
//
//   node lab/simfid/freeze.ts --app-deltas <dir> --source <clone-run-id> --app "<version / golden>"
//       freeze each case the clone run captured as `app-captured` (real app truth)
//
//   node lab/simfid/freeze.ts --simulator-anchored
//       freeze every case that has NO app-captured file as `simulator-anchored`:
//       today's banked-evidence derivation (the simulator's own delta, plus the
//       documented recurrence extras). A regression anchor against simulator
//       edits — it proves nothing about the app, and the run output says so.
//
// --filter <substr> scopes either mode. An app-captured file is never
// overwritten by a simulator-anchored freeze.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Command } from "commander";

import { SIMFID_CASES } from "./cases.ts";
import { APP_GOLDEN_DIR, deriveFromEvidence, loadCloneDelta } from "./evidence.ts";
import { replayAndNormalize } from "./run.ts";
import type { FrozenGolden } from "./types.ts";

function existingAnchor(id: string): FrozenGolden["anchor"] | null {
  const p = join(APP_GOLDEN_DIR, `${id}.json`);
  if (!existsSync(p)) return null;
  return (JSON.parse(readFileSync(p, "utf8")) as FrozenGolden).anchor;
}

function write(id: string, golden: FrozenGolden): void {
  mkdirSync(APP_GOLDEN_DIR, { recursive: true });
  writeFileSync(join(APP_GOLDEN_DIR, `${id}.json`), `${JSON.stringify(golden, null, 2)}\n`);
}

const program = new Command();
program
  .name("simfid-freeze")
  .option("--app-deltas <dir>", "a clone run's ingested app deltas — freeze them as app-captured")
  .option("--source <runId>", "the clone run id the app deltas came from")
  .option("--app <label>", 'the app version + golden, e.g. "Things 3.25 (32500008) / golden-v6"')
  .option("--simulator-anchored", "freeze every case without an app capture as simulator-anchored")
  .option("--filter <substr>", "only cases whose id contains this substring")
  .action(
    async (opts: {
      appDeltas?: string;
      source?: string;
      app?: string;
      simulatorAnchored?: boolean;
      filter?: string;
    }) => {
      const cases = SIMFID_CASES.filter(
        (c) => opts.filter === undefined || c.id.includes(opts.filter),
      );
      if (opts.appDeltas !== undefined) {
        if (opts.source === undefined || opts.app === undefined) {
          throw new Error("--app-deltas needs --source and --app (provenance is not optional)");
        }
        for (const c of cases) {
          const delta = loadCloneDelta(opts.appDeltas, c.id);
          if (delta === null) continue;
          write(c.id, {
            anchor: "app-captured",
            source: opts.source,
            app: opts.app,
            evidence: c.evidence,
            delta,
          });
          console.log(`app-captured       ${c.id}`);
        }
      }
      if (opts.simulatorAnchored === true) {
        for (const c of cases) {
          if (existingAnchor(c.id) === "app-captured") continue;
          const sim = await replayAndNormalize(c);
          if (sim.error !== undefined) {
            throw new Error(`${c.id}: the sim side failed to replay (${sim.error}) — not freezing`);
          }
          const derived = deriveFromEvidence(c, sim.simNorm);
          write(c.id, {
            anchor: "simulator-anchored",
            source: `simulator output + ${derived.provenance.source} derivation`,
            evidence: c.evidence,
            delta: derived.delta,
          });
          console.log(`simulator-anchored ${c.id}`);
        }
      }
    },
  );

await program.parseAsync(process.argv);
