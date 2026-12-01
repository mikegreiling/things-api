# SIMFID checked-in goldens

One `<caseId>.json` per case in [`../cases.ts`](../cases.ts): the app-side delta the simulator's output is compared with, in the `FrozenGolden` shape ([`../types.ts`](../types.ts)):

```json
{ "anchor": "app-captured" | "simulator-anchored", "source": "…", "app": "…", "evidence": "…", "delta": { …NormalizedDelta… } }
```

Every file says what it is, and the run output repeats it on every row:

- **`app-captured`** — a real clone capture (`lab/scripts/simfid.sh`), frozen; `source` names the clone run, `app` the Things build and golden. These are app-verified: the six headless CRUD cases and the ten order cases (SFORD1). An order case's delta also carries `order`, the before/after container projections the comparator judges.
- **`simulator-anchored`** — the simulator's own normalized delta (plus, for the recurrence/subtree family, the documented app-only RSIM extras), frozen. A regression anchor against simulator edits — a change that alters one of these deltas reads DIVERGENT — and NOT evidence about the app. The run prints `[sim-anchored]` and "NOT app-verified" for them.

Precedence (highest first): a fresh clone drive's `--app-deltas/<id>.json` → the file here → the banked-evidence derivation in [`../evidence.ts`](../evidence.ts) (reached only by a newly added case before its first freeze).

Write files with [`../freeze.ts`](../freeze.ts), never by hand-editing a delta:

```sh
node lab/simfid/freeze.ts --app-deltas <clone-run>/app-deltas --source <clone-run-id> --app "Things 3.25 (build 32500008) / things-lab-golden-v6" [--filter <id>]
node lab/simfid/freeze.ts --simulator-anchored [--filter <id>]   # never overwrites an app capture
```

Re-freezing a simulator-anchored case erases whatever DIVERGENT it would have reported — do it only on purpose, after reading that divergence. Files are already-normalized deltas (placeholders, date buckets, ranks), the shape [`../ingest-clone.ts`](../ingest-clone.ts) and [`../replay.ts`](../replay.ts) produce — never raw uuids. Fixtures are fully synthetic (`SF *` titles).
