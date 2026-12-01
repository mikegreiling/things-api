#!/bin/bash
# Full regression sweep: every probe suite + the write-layer e2e smoke, each
# against a fresh clone of the golden. One command, zero interaction, exit 0
# only when everything is green (Lab-7 exit criterion).
#
#   npm run lab:regress
#
# Any verdict/tier delta means a Things/macOS update moved the automation
# surface — see docs/lab/drift-runbook.md for the reconciliation workflow.
set -euo pipefail
cd "$(dirname "$0")/../.."
source lab/scripts/env.sh

# --- preflight: the golden's pinned date must sit inside its trial window.
python3 - <<'EOF'
import json, sys
from datetime import datetime, timedelta
meta = json.load(open("docs/lab/golden-v6-metadata.json"))
first = datetime.strptime(meta["trialFirstLaunchIso"], "%Y-%m-%dT%H:%M:%SZ")
pinned = datetime.strptime(meta["pinnedDate"], "%Y-%m-%d")
expiry = first + timedelta(days=15)
margin = (expiry - pinned).days
if margin < 2:
    sys.exit(f"PREFLIGHT FAIL: pinnedDate {meta['pinnedDate']} is within {margin} day(s) of "
             f"trial expiry {expiry:%Y-%m-%d} — rebuild the golden (docs/lab/golden-runbook.md)")
print(f"[regress] trial window ok: pinned {meta['pinnedDate']}, expiry {expiry:%Y-%m-%d} ({margin} days margin)")
EOF

# s-suite drives the Apple Shortcuts proxies; its output-class probes run
# headless on the golden's inherited Always-Allow, and its delete-class probes
# are group:interactive (auto-skipped by lab:run). rc-suite holds the only
# probes for the clear-reminder bounce fallback (RC01–RC03); it joined the gate
# 2026-11-30 after a green run on golden-v6 (docs/lab/gate1-routed-gui-smoke.md).
for suite in u a x o r e p s rc; do
  echo "[regress] === suite: $suite ==="
  npm run lab:run -- --suite "lab/suites/$suite-suite.json"
done

# THE WRITE LAYER RUNS TWICE, ONCE PER IDENTITY (HELPGST1). Which process
# executes a script is a certification dimension, not an implementation detail:
# a golden clone with no helpers runs everything under its own sshd-descended
# identity, while every field host brokers the same primitives through the
# deputy — and two releases shipped green-in-lab and broken-in-field on exactly
# that difference (0.19.2's census, 0.20.7's `do shell script` sidecar). So both
# arms run, and each is reported by name; the routed arm then runs the routed GUI
# smoke, which drives EVERY GUI-driven operation through the broker with a database
# check per step (lab/guest/routed-gui-smoke.sh, GATE1).
#
# The routed arm needs `things-lab-golden-v6h` — the helpers-granted layer over
# v4 (docs/lab/helpgst1-helpers-in-guest.md) — and the host-built helper bundle.
# Both are preconditions, not optional extras: a regress that silently skipped
# the routed arm would certify the wrong half of the surface.
if [ ! -x "deputy/build/Things API Helper.app/Contents/MacOS/things-deputy" ]; then
  echo "[regress] building the helper bundle for the routed arm"
  bash scripts/build-helpers.sh >/dev/null
fi

for arm in direct routed; do
  echo "[regress] === write-layer e2e smoke: $arm arm ==="
  bash lab/scripts/e2e-write-smoke.sh --arm "$arm"
done

# SIMFID + VIEW PARITY (SFORD1 / VIEWPAR1, docs/lab/sford1-order-and-view-parity.md).
# One fresh golden clone: every headless SIMFID case — the CRUD flips and the
# order cases (`todo move` into a project / area / heading / the Inbox, `reorder`
# in Today / Inbox / Someday / Anytime / a project) — driven through the guest CLI
# and compared, final ORDER included, with the simulator; then, in the same guest,
# each built-in list's own AppleScript order against the matching read verb's
# --json. `--gate` fails on a DIVERGENT, a replay error, or a view mismatch no
# commented expectation names. This is what keeps the bench's simulator and the
# read views from drifting away from the app the rest of this gate certifies.
echo "[regress] === SIMFID clone drive + view parity ==="
bash lab/scripts/simfid.sh -- --gate

echo "[regress] ALL GREEN — automation surface unchanged, both arms (direct + routed), simulator + read views in parity"
