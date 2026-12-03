#!/bin/bash
# The ROUTED GUI smoke (HELPGST1). Runs ON THE GUEST, on a clone that carries
# the granted helper pair (golden-v6h) with `helpers-enabled` true.
#
# Usage: routed-gui-smoke.sh <node-binary> <app-dir>   (app-dir has dist/)
#
# WHAT THIS COVERS THAT THE WRITE-LAYER E2E DOES NOT. The e2e keeps `ui-enabled`
# off in both arms on purpose, so its 130-odd steps are byte-comparable between
# them — which means it never actually DRIVES the Things window. A GUI drive is
# the one place where "which identity runs this script" changes the script
# itself: the deputy's broker LINTS every script it is handed and refuses
# `do shell script` outright (`scriptGuard`, deputy/src/server.swift), so a
# generator that shells out is fine direct and dead routed. That is exactly how
# 0.20.7 shipped: the AX settle sidecar spawned itself through `do shell script`,
# every lab arm executed it direct and passed, and every helpers-routed Mac
# failed in ~2 s with nothing driven (#695, fixed in #698, then hosted inside the
# deputy by DEPOBS1).
#
# EVERY GUI-DRIVEN OPERATION, ONCE PER GATE (GATE1, docs/lab/gate1-routed-gui-smoke.md).
# Five shipped GUI verbs were broken for months on 3.23–3.25 because no gate
# drove them (UIFIX1), so this smoke drives every member of UI_DRIVE_OPS
# (src/write/operations.ts), the composites built on them (`add-repeating`,
# `complete`/`cancel` on a series and `update --exception`, which mint through
# `Create Next Copy`), the to-do reorder's arrow-chord vector in all four of its
# columns, `things undo` of a rule change (which re-drives the dialog) and the
# `rescue` verbs — through the deputy, with normal CLI syntax, against synthetic
# fixtures. Every step is judged by an INDEPENDENT read of the database in the
# guest, never by the exit code alone, and a step whose fixture already sits in
# the target state fails rather than passing on nothing.
#
# It is also the acceptance test for the routed arm: run against the v0.20.7
# dist it MUST go red on the broker refusal.
set -u
NODE="$1"
APP="$2/dist/cli/main.js"
SMOKE_START=$SECONDS

# NO ESCAPES. A routed host does not need them, and exporting one here would
# restore the direct path and hide the very difference this smoke measures.
FAILURES=0
STEP=0
DEPUTY_LOG="$HOME/.local/state/things-api/deputy/deputy.log"
TRACE_DIR="$HOME/.local/state/things-api/trace"
# Every CLI call writes its own trace; the quadrant steps read their machinery
# out of it (the DEFAULTS3 quadrant law: prove the quadrant from the drive's own
# trace, never from the environment the step set).
export THINGS_API_TRACE=1

BEEP_SENTINEL="$(dirname "$0")/beep-sentinel.sh"
export BEEP_MARKS="$HOME/things-lab/gui-beep-marks.tsv"
if [ ! -f "$BEEP_SENTINEL" ]; then
  echo "FAIL beep sentinel missing at $BEEP_SENTINEL — it must ship beside this script"
  FAILURES=$((FAILURES + 1))
fi
beep() {
  [ -f "$BEEP_SENTINEL" ] || return 0
  bash "$BEEP_SENTINEL" "$@"
}
beep reset
beep mark "routed gui smoke start"

things() {
  "$NODE" "$APP" "$@"
}

# run_step <expected-exit> <description> <cli args...>
# Optional machinery switches for ONE call ride in STEP_OBS / STEP_PF ("" = the
# default, "0" = off), the same variables the field host would set.
STEP_OBS=""
STEP_PF=""
run_step() {
  local expect="$1" desc="$2"
  shift 2
  STEP=$((STEP + 1))
  beep mark "[$STEP] $desc"
  local out t0
  t0=$SECONDS
  # stdout ONLY: the runtime prints an experimental-SQLite warning on stderr and
  # LAST_OUT is parsed as JSON by the caller.
  out=$(env ${STEP_OBS:+THINGS_API_AX_OBSERVER=$STEP_OBS} ${STEP_PF:+THINGS_API_PREFILL=$STEP_PF} \
    "$NODE" "$APP" "$@" --json 2>/dev/null)
  local code=$?
  LAST_OUT="$out"
  LAST_TRACE=$(ls -t "$TRACE_DIR"/*.jsonl 2>/dev/null | head -1)
  if [ "$code" -ne "$expect" ]; then
    echo "FAIL [$STEP] $desc — exit $code (expected $expect)"
    echo "     output: $(head -c 600 <<<"$out")"
    FAILURES=$((FAILURES + 1))
    return 1
  fi
  echo "ok   [$STEP] $desc ($((SECONDS - t0))s)"
  return 0
}

DB_GLOB='~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite'
# db_query <sql> — the first column of the first row (the historic one-value form).
db_query() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('$DB_GLOB'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
print(c.execute(sys.argv[1]).fetchone()[0])
" "$1"
}
# db_rows <sql> — every row, columns joined by '|', NULL as ''.
db_rows() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('$DB_GLOB'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
for row in c.execute(sys.argv[1]).fetchall():
    print('|'.join('' if v is None else str(v) for v in row))
" "$1"
}
# rule_of <uuid> — the template's rule DECODED from the app's own plist, by
# plistlib rather than by anything in this package: "<frequency> <interval> <type>".
rule_of() {
  python3 -c "
import glob, os, sqlite3, sys, plistlib
db = glob.glob(os.path.expanduser('$DB_GLOB'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
row = c.execute('SELECT rt1_recurrenceRule FROM TMTask WHERE uuid=? AND trashed=0', (sys.argv[1],)).fetchone()
if row is None or row[0] is None: print('none'); sys.exit()
b = row[0] if isinstance(row[0], bytes) else row[0].encode()
r = plistlib.loads(b)
unit = {16: 'daily', 256: 'weekly', 8: 'monthly', 4: 'yearly'}.get(r.get('fu'), 'fu=%s' % r.get('fu'))
print(unit, r.get('fa'), 'after-completion' if r.get('tp') == 1 else 'fixed')
" "$1"
}
# A packed Things date (y<<16 | m<<12 | d<<7) as YYYY-MM-DD, and the reverse.
iso_of_packed() {
  python3 -c "
import sys
p = sys.argv[1]
print('' if p in ('', 'None') else '%d-%02d-%02d' % (int(p) >> 16, (int(p) >> 12) & 15, (int(p) >> 7) & 31))
" "$1"
}
cursor_of() { iso_of_packed "$(db_query "SELECT rt1_nextInstanceStartDate FROM TMTask WHERE uuid='$1'")"; }
days_after() { python3 -c "import datetime,sys;print(datetime.date.fromisoformat(sys.argv[1])+datetime.timedelta(days=int(sys.argv[2])))" "$1" "$2"; }

# The deputy log is append-only; remember where it stood so the assertions below
# read only THIS run's lines.
LOG_MARK=$(wc -l <"$DEPUTY_LOG" 2>/dev/null | tr -d ' ')
LOG_MARK=${LOG_MARK:-0}
deputy_log_since_mark() {
  tail -n "+$((LOG_MARK + 1))" "$DEPUTY_LOG" 2>/dev/null
}

uuid_of() { db_query "SELECT coalesce((SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 ORDER BY creationDate DESC LIMIT 1), '')"; }
wait_uuid() {
  local u i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    u=$(uuid_of "$1")
    [ -n "$u" ] && { echo "$u"; return 0; }
    sleep 1
  done
  return 1
}
template_of() { db_query "SELECT coalesce((SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1), '')"; }
paused_of() { db_query "SELECT rt1_instanceCreationPaused FROM TMTask WHERE uuid='$1'"; }
check() { # check <actual> <expected> <what>
  if [ "$1" = "$2" ]; then echo "ok   $3"; else
    echo "FAIL $3 — got '$1', expected '$2'"
    FAILURES=$((FAILURES + 1))
  fi
}
# check_poll <expected> <what> <command…> — re-read until it matches (≤ 10 s):
# the app commits a GUI-driven delete/re-home a beat after the drive returns.
check_poll() {
  local want="$1" what="$2" got="" i
  shift 2
  for i in 1 2 3 4 5 6 7 8 9 10; do
    got=$("$@")
    [ "$got" = "$want" ] && break
    sleep 1
  done
  check "$got" "$want" "$what"
}
# A json-envelope field out of LAST_OUT: jfield data placement vector
jfield() {
  python3 -c "
import json, sys
d = json.loads(sys.stdin.read() or '{}')
for k in sys.argv[1:]:
    d = d.get(k) if isinstance(d, dict) else None
print('' if d is None else d)
" "$@" <<<"$LAST_OUT"
}
# The machinery a drive actually used, from its own trace: "observer=<0|1> prefill=<0|1>".
machinery_of() {
  python3 -c "
import json, sys
obs = pf = False
for line in open(sys.argv[1], errors='ignore'):
    try: r = json.loads(line)
    except Exception: continue
    ph, ev = r.get('phase'), r.get('event')
    if ph == 'ui-observer' and ev == 'armed': obs = True
    elif ph == 'ui-prefill' and ev == 'verify': pf = True
    elif ph == 'ui-rawax' and r.get('op') == 'verify-prefill': pf = True
print('observer=%d prefill=%d' % (obs, pf))
" "$1" 2>/dev/null || echo "observer=? prefill=?"
}
# HX0 fixture: a project carrying three headings, each with one child to-do —
# the json import is the one headless heading-create path, so it is FIXTURE
# management here, never the operation under test.
seed_hproj() {
  local P="$1" js enc
  js='[{"type":"project","attributes":{"title":"'"$P"'","items":[{"type":"heading","attributes":{"title":"'"$P"'-H1"}},{"type":"to-do","attributes":{"title":"'"$P"'-H1-C"}},{"type":"heading","attributes":{"title":"'"$P"'-H2"}},{"type":"to-do","attributes":{"title":"'"$P"'-H2-C"}},{"type":"heading","attributes":{"title":"'"$P"'-H3"}},{"type":"to-do","attributes":{"title":"'"$P"'-H3-C"}}]}}]'
  enc=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$js")
  open -g "things:///json?data=$enc"
  wait_uuid "$P-H3-C" >/dev/null && wait_uuid "$P" >/dev/null
}
heading_order() { db_rows "SELECT title FROM TMTask WHERE project='$1' AND type=2 AND trashed=0 AND status=0 ORDER BY \"index\"" | tr '\n' ' ' | sed 's/ $//'; }
# A to-do's placement: "<project uuid or -> <heading title or -> <trashed>"
placement_of() { db_query "SELECT coalesce(t.project,'-')||' '||coalesce((SELECT h.title FROM TMTask h WHERE h.uuid=t.heading),'-')||' '||t.trashed FROM TMTask t WHERE t.uuid='$1'"; }

echo "== routed GUI smoke: identity check =="
run_step 0 "helpers status" helpers status
ROUTED=$(python3 -c "
import json, sys
d = json.loads(sys.stdin.read())['data']
hello = d['deputy']['hello'] or {}
auto = hello.get('automation') or {}
print(d['mode'], d['deputy']['running'], auto.get('things'), hello.get('axTrusted'), auto.get('systemEvents'))
" <<<"$LAST_OUT")
echo "     mode/running/things/ax/system-events: $ROUTED"
if [ "$ROUTED" = "true True granted True granted" ]; then
  echo "ok   the deputy holds the full GUI tier and is carrying traffic"
else
  echo "FAIL not routed with the GUI tier — refusing to call anything below a drive"
  FAILURES=$((FAILURES + 1))
fi
echo "     Things $(defaults read /Applications/Things3.app/Contents/Info CFBundleShortVersionString) ($(defaults read /Applications/Things3.app/Contents/Info CFBundleVersion))"

echo "== enable GUI-driving =="
# `config set` takes no --json, so it is called bare rather than through run_step.
if things config set ui-enabled true >/dev/null; then
  echo "ok   ui-enabled on"
else
  echo "FAIL could not switch ui-enabled on"
  FAILURES=$((FAILURES + 1))
fi
# area reorder is the one GUI verb behind its own opt-in (it needs the app to itself).
if things config set experimental-area-reorder true >/dev/null; then
  echo "ok   experimental-area-reorder on"
else
  echo "FAIL could not switch experimental-area-reorder on"
  FAILURES=$((FAILURES + 1))
fi

echo "== the drive: a repeating series through the deputy =="
BEFORE=$(db_query "SELECT count(*) FROM TMTask WHERE rt1_recurrenceRule IS NOT NULL")
echo "     repeating templates before: $BEFORE"
START=$(date +%s)
run_step 0 "todo add-repeating (drives the Repeat dialog, brokered)" \
  todo add-repeating "E2E-ROUTED-WEEKLY" --when 2026-07-10 --frequency weekly --interval 1 \
  --dangerously-drive-gui
ELAPSED=$(($(date +%s) - START))
echo "     drive wall time: ${ELAPSED}s"
AFTER=$(db_query "SELECT count(*) FROM TMTask WHERE rt1_recurrenceRule IS NOT NULL")
echo "     repeating templates after: $AFTER"
if [ "$AFTER" -eq "$((BEFORE + 1))" ]; then
  echo "ok   the series landed in the database (one new template)"
else
  echo "FAIL no new repeating template ($BEFORE -> $AFTER) — the drive did not land"
  FAILURES=$((FAILURES + 1))
fi
TT=$(template_of "E2E-ROUTED-WEEKLY")
check "$(rule_of "${TT:-none}")" "weekly 1 fixed" "E2E-ROUTED-WEEKLY carries the rule asked for (decoded: weekly, every 1, fixed)"
check "$(cursor_of "${TT:-none}")" "2026-07-10" "its first occurrence is the requested 2026-07-10 (the template's cursor)"

echo "== the repeat toggles, the project repeat bar and the Move… picker (UIFIX1) =="
# Four shipped GUI-driven verbs refused on Things 3.23, 3.24 AND 3.25 for weeks
# (GV6 §5.3) because no gate ever drove them: the e2e keeps ui-enabled off, and
# this leg drove only the to-do Repeat dialog. Each is driven here through the
# deputy with normal CLI syntax and checked against the database
# (docs/lab/uifix1-repeat-bar-and-picker.md).

# (a) to-do pause then resume, BACK TO BACK — the menu item's title lags the
# write, so resume right after pause is exactly the case that used to refuse.
run_step 0 "todo pause-repeat (Items ▸ Repeat ▸ Pause)" todo pause-repeat "$TT" --dangerously-drive-gui
check "$(paused_of "$TT")" "1" "the to-do series is paused"
run_step 0 "todo resume-repeat straight after the pause" todo resume-repeat "$TT" --dangerously-drive-gui
check "$(paused_of "$TT")" "0" "the to-do series is running again"

# (b) a repeating PROJECT: pause, resume, then edit the rule — all through the
# repeat bar's popover.
run_step 0 "area add (project fixture)" area add "E2E-ROUTED-AREA"
run_step 0 "project add (project fixture)" \
  project add "E2E-ROUTED-PJ" --area "E2E-ROUTED-AREA" --when 2026-07-10 --todo "E2E-ROUTED-PJ-CHILD"
PJ=$(wait_uuid "E2E-ROUTED-PJ")
run_step 0 "project make-repeating" project make-repeating "$PJ" --frequency weekly --interval 1 \
  --dangerously-drive-gui
PT=$(db_query "SELECT coalesce((SELECT uuid FROM TMTask WHERE title='E2E-ROUTED-PJ' AND type=1 AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1), '')")
check "$(rule_of "${PT:-none}")" "weekly 1 fixed" "the project template carries the rule asked for (decoded)"
check "$(db_query "SELECT trashed FROM TMTask WHERE uuid='$PJ'")" "1" "the original project went to the Trash (promote-via-clone)"
run_step 0 "project pause-repeat (repeat bar ▸ Pause)" project pause-repeat "$PT" --dangerously-drive-gui
check "$(paused_of "$PT")" "1" "the project series is paused"
run_step 0 "project resume-repeat (repeat bar ▸ Resume)" project resume-repeat "$PT" --dangerously-drive-gui
check "$(paused_of "$PT")" "0" "the project series is running again"
# The rule is DECODED, not merely compared: "bytes changed" would pass a drive
# that landed the wrong interval (the #589 class).
run_step 0 "project reschedule-repeat (repeat bar ▸ Edit Rule…, every 2 weeks)" \
  project reschedule-repeat "$PT" --frequency weekly --interval 2 --dangerously-drive-gui
check "$(rule_of "$PT")" "weekly 2 fixed" "the project's rule is every 2 weeks, in place on the same template uuid"
# A FREQUENCY change rebuilds the dialog's cadence group under the drive (GATE1 §2.1).
run_step 0 "project reschedule-repeat across a frequency change (weekly → monthly)" \
  project reschedule-repeat "$PT" --frequency monthly --interval 1 --dangerously-drive-gui
check "$(rule_of "$PT")" "monthly 1 fixed" "the project's rule is monthly, every 1, in place"

# (c) move a heading to another project, with a destination whose title is a
# PREFIX of another project's (HXPC1 §B3): the row is committed by exact title.
open -g 'things:///json?data=%5B%7B%22type%22%3A%22project%22%2C%22attributes%22%3A%7B%22title%22%3A%22E2E-ROUTED-HP%22%2C%22items%22%3A%5B%7B%22type%22%3A%22heading%22%2C%22attributes%22%3A%7B%22title%22%3A%22E2E-ROUTED-H1%22%7D%7D%2C%7B%22type%22%3A%22to-do%22%2C%22attributes%22%3A%7B%22title%22%3A%22E2E-ROUTED-H1-CHILD%22%7D%7D%2C%7B%22type%22%3A%22heading%22%2C%22attributes%22%3A%7B%22title%22%3A%22E2E-ROUTED-H2%22%7D%7D%5D%7D%7D%5D'
HCHILD=$(wait_uuid "E2E-ROUTED-H1-CHILD")
run_step 0 "project add (destination)" project add "E2E-ROUTED-DEST"
run_step 0 "project add (a project whose title extends the destination's)" project add "E2E-ROUTED-DEST-2"
HP=$(wait_uuid "E2E-ROUTED-HP")
HD=$(wait_uuid "E2E-ROUTED-DEST")
H1=$(uuid_of "E2E-ROUTED-H1")
run_step 0 "project move-heading-to-project (… ▸ Move… ▸ the destination row)" \
  project move-heading-to-project "$HP" "E2E-ROUTED-H1" --to "$HD" --dangerously-drive-gui
check "$(db_query "SELECT project FROM TMTask WHERE uuid='$H1'")" "$HD" "the heading lives in the destination"
check "$(db_query "SELECT heading FROM TMTask WHERE uuid='$HCHILD'")" "$H1" "its to-do followed it"
check "$(db_query "SELECT count(*) FROM TMTask WHERE title='E2E-ROUTED-DEST' AND type=1 AND trashed=0")" "1" \
  "no new project was created by the picker"

echo "== make-repeating on its own, once in each optional-machinery quadrant (DEFAULTS3) =="
# `todo make-repeating` is the representative Repeat-dialog drive: it opens the
# dialog the observer settles and the prefill reads. Each quadrant is PROVEN from
# the drive's own trace. Two seeds are dated, two are unscheduled Inbox rows (the
# seed that refused on 3.24/3.25 until the shape manifest covered them, GV6 §5.2).
# make_repeating_q <obs> <pf> <title> <when-or-empty> <frequency> <interval>
make_repeating_q() {
  local obs="$1" pf="$2" title="$3" when="$4" freq="$5" n="$6" seed tmpl want
  if [ -n "$when" ]; then
    run_step 0 "todo add (seed $title, dated $when)" todo add "$title" --when "$when"
  else
    run_step 0 "todo add (seed $title, unscheduled Inbox)" todo add "$title"
  fi
  seed=$(wait_uuid "$title")
  STEP_OBS="$obs" STEP_PF="$pf"
  run_step 0 "todo make-repeating $title — every $n ($freq), observer ${obs:-on} / prefill ${pf:-on}" \
    todo make-repeating "$seed" --frequency "$freq" --interval "$n" --dangerously-drive-gui
  STEP_OBS="" STEP_PF=""
  want="observer=$([ "$obs" = "0" ] && echo 0 || echo 1) prefill=$([ "$pf" = "0" ] && echo 0 || echo 1)"
  check "$(machinery_of "$LAST_TRACE")" "$want" "$title: the drive's own trace shows the quadrant it was asked for"
  tmpl=$(template_of "$title")
  check "$(rule_of "${tmpl:-none}")" "$freq $n fixed" "$title: a template with the decoded rule $freq every $n"
  check "$(db_query "SELECT trashed FROM TMTask WHERE uuid='$seed'")" "1" "$title: the seed went to the Trash"
  MR_TEMPLATE="$tmpl"
}
make_repeating_q "" "" "E2E-ROUTED-MR-Q1" 2026-07-10 daily 3
MR_Q1="$MR_TEMPLATE"
check "$(cursor_of "${MR_Q1:-none}")" "2026-07-10" "E2E-ROUTED-MR-Q1: first occurrence on the seed's date"
make_repeating_q "" 0 "E2E-ROUTED-MR-Q2" "" weekly 2
make_repeating_q 0 "" "E2E-ROUTED-MR-Q3" 2026-07-12 weekly 1
check "$(cursor_of "${MR_TEMPLATE:-none}")" "2026-07-12" "E2E-ROUTED-MR-Q3: first occurrence on the seed's date"
make_repeating_q 0 0 "E2E-ROUTED-MR-Q4" "" daily 2

echo "== todo reschedule-repeat (the dialog), and undo re-driving it =="
# daily → weekly is a FREQUENCY change: the cadence group is rebuilt under the
# drive, which refused on every routed host before GATE1 §2.1.
check "$(rule_of "${MR_Q1:-none}")" "daily 3 fixed" "the series starts every 3 days (so the change below is a change)"
run_step 0 "todo reschedule-repeat every 2 weeks (Edit Rule…, daily → weekly)" \
  todo reschedule-repeat "$MR_Q1" --frequency weekly --interval 2 --dangerously-drive-gui
RS_TOKEN=$(jfield data undoToken)
check "$(rule_of "$MR_Q1")" "weekly 2 fixed" "the to-do's rule is every 2 weeks, in place on the same template uuid"
run_step 0 "things undo of that reschedule (re-drives the dialog with the captured rule)" undo --txn "$RS_TOKEN"
check "$(rule_of "$MR_Q1")" "daily 3 fixed" "the undo put the previous rule back (every 3 days)"

echo "== complete / cancel / update --exception on a series (Create Next Copy) =="
# E2E-ROUTED-WEEKLY's first occurrence is in the future, so nothing is
# materialized yet: each of these must MINT the pending occurrence through
# `Items ▸ Repeat ▸ Create Next Copy` and then write it (CNC1).
occ_count() { db_query "SELECT count(*) FROM TMTask WHERE rt1_repeatingTemplate='$1'"; }
newest_occ() { db_query "SELECT coalesce((SELECT uuid FROM TMTask WHERE rt1_repeatingTemplate='$1' ORDER BY creationDate DESC LIMIT 1), '')"; }
occ_state() { db_query "SELECT status||' '||coalesce(startDate,'')||' '||trashed FROM TMTask WHERE uuid='$1'"; }
C0=$(cursor_of "$TT")
N0=$(occ_count "$TT")
check "$N0" "0" "the series has no materialized occurrence yet (so the complete below must mint one)"
run_step 0 "todo complete aimed at the series" todo complete "$TT"
O1=$(newest_occ "$TT")
check "$(occ_count "$TT")" "$((N0 + 1))" "exactly one occurrence was minted"
check "$(iso_of_packed "$(db_query "SELECT startDate FROM TMTask WHERE uuid='${O1:-none}'")")/$(db_query "SELECT status FROM TMTask WHERE uuid='${O1:-none}'")" \
  "$C0/3" "the minted occurrence is the pending one ($C0) and it is completed"
C1=$(cursor_of "$TT")
check "$C1" "$(days_after "$C0" 7)" "the series moved on one week"
check "$(db_query "SELECT status FROM TMTask WHERE uuid='$TT'")/$(rule_of "$TT")" "0/weekly 1 fixed" "the template is still open with its rule unchanged"
run_step 0 "todo cancel aimed at the series" todo cancel "$TT"
O2=$(newest_occ "$TT")
check "$(occ_count "$TT")" "$((N0 + 2))" "exactly one more occurrence was minted"
check "$(iso_of_packed "$(db_query "SELECT startDate FROM TMTask WHERE uuid='${O2:-none}'")")/$(db_query "SELECT status FROM TMTask WHERE uuid='${O2:-none}'")" \
  "$C1/2" "the minted occurrence is the next pending one ($C1) and it is canceled"
C2=$(cursor_of "$TT")
check "$C2" "$(days_after "$C1" 7)" "the series moved on another week"
# 2026-07-30 is a Thursday — not a slot of this Friday rule, so it cannot double-book.
run_step 0 "todo update --exception --when 2026-07-30 (only the next occurrence)" \
  todo update "$TT" --exception --when 2026-07-30
O3=$(newest_occ "$TT")
check "$(occ_count "$TT")" "$((N0 + 3))" "exactly one more occurrence was minted"
check "$(iso_of_packed "$(db_query "SELECT startDate FROM TMTask WHERE uuid='${O3:-none}'")")/$(db_query "SELECT status FROM TMTask WHERE uuid='${O3:-none}'")" \
  "2026-07-30/0" "the minted occurrence is open and moved to 2026-07-30"
check "$(cursor_of "$TT")/$(rule_of "$TT")" "$(days_after "$C2" 7)/weekly 1 fixed" "the series skipped that slot and kept its rule"

echo "== todo convert-to-project =="
run_step 0 "todo add (convert fixture, with notes)" todo add "E2E-ROUTED-CONVERT" --notes "gate1 synthetic note"
CV=$(wait_uuid "E2E-ROUTED-CONVERT")
check "$(db_query "SELECT type FROM TMTask WHERE uuid='$CV'")" "0" "the fixture starts as a to-do"
run_step 0 "todo convert-to-project" todo convert-to-project "$CV" --dangerously-drive-gui
CVP=$(db_query "SELECT coalesce((SELECT uuid FROM TMTask WHERE title='E2E-ROUTED-CONVERT' AND type=1 AND trashed=0 LIMIT 1), '')")
check "$([ -n "$CVP" ] && echo yes)" "yes" "a project titled E2E-ROUTED-CONVERT exists"
check "$(db_query "SELECT notes FROM TMTask WHERE uuid='${CVP:-none}'")" "gate1 synthetic note" "the project kept the to-do's notes"
check "$(db_query "SELECT count(*) FROM TMTask WHERE uuid='$CV' AND type=0 AND trashed=0")" "0" "the to-do is gone (its identity was replaced)"

echo "== the heading verbs: promote, dissolve, reorder (each on its own project) =="
# promote-heading: the MIDDLE heading becomes a project holding its to-do.
seed_hproj "E2E-ROUTED-PROM"
PRP=$(uuid_of "E2E-ROUTED-PROM")
PR2=$(uuid_of "E2E-ROUTED-PROM-H2")
PR2C=$(uuid_of "E2E-ROUTED-PROM-H2-C")
PR1C=$(uuid_of "E2E-ROUTED-PROM-H1-C")
run_step 0 "project promote-heading (the middle heading)" \
  project promote-heading "$PRP" "E2E-ROUTED-PROM-H2" --dangerously-drive-gui
PRN=$(db_query "SELECT coalesce((SELECT uuid FROM TMTask WHERE title='E2E-ROUTED-PROM-H2' AND type=1 AND trashed=0 LIMIT 1), '')")
check "$([ -n "$PRN" ] && echo yes)" "yes" "a project titled E2E-ROUTED-PROM-H2 exists"
check "$(db_query "SELECT count(*) FROM TMTask WHERE uuid='$PR2' AND trashed=0")" "0" "the heading row is gone"
check "$(placement_of "$PR2C")" "${PRN:-none} - 0" "its to-do now lives in the new project (no heading), untrashed"
check "$(placement_of "$PR1C")" "- E2E-ROUTED-PROM-H1 0" "the other headings' to-dos did not move"
check "$(heading_order "$PRP")" "E2E-ROUTED-PROM-H1 E2E-ROUTED-PROM-H3" "the parent keeps its other two headings"

# dissolve-heading: the FIRST heading, whose to-dos become direct project children.
# (A later heading's to-dos join the heading ABOVE it instead — GATE1 §3.2, open.)
seed_hproj "E2E-ROUTED-DISS"
DSP=$(uuid_of "E2E-ROUTED-DISS")
DS1=$(uuid_of "E2E-ROUTED-DISS-H1")
DS1C=$(uuid_of "E2E-ROUTED-DISS-H1-C")
DS2C=$(uuid_of "E2E-ROUTED-DISS-H2-C")
run_step 0 "project dissolve-heading (the first heading)" \
  project dissolve-heading "$DSP" "E2E-ROUTED-DISS-H1" --dangerously-drive-gui
check_poll "0" "the heading row is gone" db_query "SELECT count(*) FROM TMTask WHERE uuid='$DS1' AND trashed=0"
check_poll "$DSP - 0" "its to-do is a direct child of the project, NOT trashed" placement_of "$DS1C"
check "$(placement_of "$DS2C")" "- E2E-ROUTED-DISS-H2 0" "the next heading's to-do did not move"
check "$(heading_order "$DSP")" "E2E-ROUTED-DISS-H2 E2E-ROUTED-DISS-H3" "the other two headings remain, in order"

# move-heading: the arrow chords on a heading row (the CHORDMH1 vector).
seed_hproj "E2E-ROUTED-MH"
MHP=$(uuid_of "E2E-ROUTED-MH")
MH3C=$(uuid_of "E2E-ROUTED-MH-H3-C")
check "$(heading_order "$MHP")" "E2E-ROUTED-MH-H1 E2E-ROUTED-MH-H2 E2E-ROUTED-MH-H3" "the headings start in seed order"
run_step 0 "project move-heading H3 --first (⌘⌥↑ on the heading row)" \
  project move-heading "$MHP" "E2E-ROUTED-MH-H3" --first --dangerously-drive-gui
check "$(heading_order "$MHP")" "E2E-ROUTED-MH-H3 E2E-ROUTED-MH-H1 E2E-ROUTED-MH-H2" "the full heading order is H3 H1 H2"
check "$(placement_of "$MH3C")" "- E2E-ROUTED-MH-H3 0" "the moved heading's to-do is still under it"

# reorder of headings: the universal verb's heading re-rank rides the same chord
# drive, and until 2026-12-03 it was refused although the caller acknowledged.
run_step 0 "reorder H2 --start (the universal verb's heading re-rank)" \
  reorder "E2E-ROUTED-MH-H2" --start --dangerously-drive-gui
check "$(heading_order "$MHP")" "E2E-ROUTED-MH-H2 E2E-ROUTED-MH-H3 E2E-ROUTED-MH-H1" "the full heading order is H2 H3 H1"

# add-heading with a position: the create, then the chord drive places it.
seed_hproj "E2E-ROUTED-AH"
AHP=$(uuid_of "E2E-ROUTED-AH")
check "$(heading_order "$AHP")" "E2E-ROUTED-AH-H1 E2E-ROUTED-AH-H2 E2E-ROUTED-AH-H3" "the headings start in seed order"
run_step 0 "project add-heading NEW --after-heading H1 (create, then ⌘↑ on the new row)" \
  project add-heading "$AHP" "E2E-ROUTED-AH-NEW" --after-heading "E2E-ROUTED-AH-H1" --dangerously-drive-gui
check "$(heading_order "$AHP")" "E2E-ROUTED-AH-H1 E2E-ROUTED-AH-NEW E2E-ROUTED-AH-H2 E2E-ROUTED-AH-H3" \
  "the new heading sits right after H1, the rest in seed order"

echo "== area reorder (sidebar drag) =="
run_step 0 "area add (lands last in the sidebar)" area add "E2E-ROUTED-AREA-LAST"
area_order() { db_rows "SELECT title FROM TMArea ORDER BY \"index\"" | tr '\n' '|' | sed 's/|$//'; }
AO_BEFORE=$(area_order)
AO_WANT="E2E-ROUTED-AREA-LAST|$(sed 's/|*E2E-ROUTED-AREA-LAST//' <<<"$AO_BEFORE" | sed 's/^|//')"
echo "     area order before: $AO_BEFORE"
if [ "$AO_BEFORE" = "$AO_WANT" ]; then
  echo "FAIL the new area is already first — the reorder below could not prove anything"
  FAILURES=$((FAILURES + 1))
fi
run_step 0 "area reorder E2E-ROUTED-AREA-LAST --first" area reorder "E2E-ROUTED-AREA-LAST" --first --dangerously-drive-gui
check "$(area_order)" "$AO_WANT" "the full area order has the new area first and everything else unchanged"

echo "== project add-repeating =="
run_step 0 "project add-repeating (area, dated, one child, monthly)" \
  project add-repeating "E2E-ROUTED-PAR" --area "E2E-ROUTED-AREA" --when 2026-07-10 --todo "E2E-ROUTED-PAR-C" \
  --frequency monthly --interval 1 --dangerously-drive-gui
PAR=$(db_query "SELECT coalesce((SELECT uuid FROM TMTask WHERE title='E2E-ROUTED-PAR' AND type=1 AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1), '')")
check "$(rule_of "${PAR:-none}")" "monthly 1 fixed" "a project template with the decoded rule monthly every 1"
check "$(cursor_of "${PAR:-none}")" "2026-07-10" "its first occurrence is 2026-07-10"
check "$(db_query "SELECT coalesce((SELECT title FROM TMArea WHERE uuid=(SELECT area FROM TMTask WHERE uuid='${PAR:-none}')), '')")" \
  "E2E-ROUTED-AREA" "the template lives in the requested area"
check "$(db_query "SELECT count(*) FROM TMTask WHERE title='E2E-ROUTED-PAR-C' AND project='${PAR:-none}' AND trashed=0")" "1" \
  "its child to-do is in the template"

echo "== to-do reorder through the arrow chords (ui.enabled makes it the primary route) =="
# One column per chord scope: today, evening (the day axis, todayIndex), anytime
# and an area's someday (the index axis). The ORACLE is the full column as this
# smoke reads it from the database, ordered the way the app renders it; the
# target is the REVERSE of where the three fixtures start, so it always differs.
TODAY_PK=$(python3 -c 'import datetime as d;t=d.date.today();print(t.year<<16|t.month<<12|t.day<<7)')
column_sql() { # column_sql <today|evening|anytime|area-someday> [area uuid]
  local day="type IN (0,1) AND trashed=0 AND status=0 AND rt1_recurrenceRule IS NULL AND startDate IS NOT NULL AND startDate<=$TODAY_PK AND start IN (1,2)"
  local dayorder="ORDER BY startBucket, COALESCE(todayIndexReferenceDate,startDate,deadline) DESC, todayIndex, uuid"
  case "$1" in
    today) echo "SELECT uuid FROM TMTask WHERE $day AND NOT (startBucket=1 AND startDate=$TODAY_PK) $dayorder" ;;
    evening) echo "SELECT uuid FROM TMTask WHERE $day AND startBucket=1 $dayorder" ;;
    anytime) echo "SELECT uuid FROM TMTask WHERE type=0 AND trashed=0 AND status=0 AND project IS NULL AND area IS NULL AND heading IS NULL AND start=1 AND startDate IS NULL ORDER BY \"index\", uuid" ;;
    area-someday) echo "SELECT uuid FROM TMTask WHERE type=0 AND trashed=0 AND status=0 AND area='$2' AND heading IS NULL AND start=2 AND startDate IS NULL ORDER BY \"index\", uuid" ;;
  esac
}
# chord_cell <scope> <--in value> <todo add args…> — three fixtures, reversed.
chord_cell() {
  local scope="$1" inval="$2" area_uuid=""
  shift 2
  local p="E2E-ROUTED-CH-$scope"
  run_step 0 "todo add (three $scope fixtures)" todo add "$p-1" "$p-2" "$p-3" "$@"
  wait_uuid "$p-3" >/dev/null
  [ "$scope" = "area-someday" ] && area_uuid=$(db_query "SELECT uuid FROM TMArea WHERE title='E2E-ROUTED-CH-AREA'")
  local sql pre target expected
  sql=$(column_sql "$scope" "$area_uuid")
  pre=$(db_rows "$sql" | tr '\n' ' ')
  local u1 u2 u3
  u1=$(uuid_of "$p-1") u2=$(uuid_of "$p-2") u3=$(uuid_of "$p-3")
  # The target is the reverse of the fixtures' starting order; the expected full
  # column applies the documented bare-reorder law (the named block lands at the
  # earliest named slot, unnamed rows keep their order).
  read -r target expected < <(python3 -c "
import sys
pre = sys.argv[1].split(); fx = sys.argv[2:5]
start = [u for u in pre if u in fx]
if len(start) != 3: print('MISSING MISSING'); sys.exit()
tgt = list(reversed(start))
first = min(pre.index(u) for u in fx)
rest = [u for u in pre if u not in fx]
k = len([u for u in pre[:first] if u not in fx])
print(','.join(tgt), ','.join(rest[:k] + tgt + rest[k:]))
" "$pre" "$u1" "$u2" "$u3")
  if [ "$target" = "MISSING" ]; then
    echo "FAIL [$scope] the three fixtures are not all in the $scope column as read — fixture or oracle wrong"
    FAILURES=$((FAILURES + 1))
    return
  fi
  local pre_csv
  pre_csv=$(tr ' ' ',' <<<"$pre" | sed 's/,$//')
  if [ "$pre_csv" = "$expected" ]; then
    echo "FAIL [$scope] the column already sits in the target order — the reorder could not prove anything"
    FAILURES=$((FAILURES + 1))
  fi
  run_step 0 "reorder the three $scope fixtures (--in $inval)" reorder $(tr ',' ' ' <<<"$target") --in "$inval"
  check "$(jfield data placement vector)" "ui" "[$scope] the reorder ran on the arrow-chord vector, not a fallback"
  check "$(db_rows "$sql" | tr '\n' ',' | sed 's/,$//')" "$expected" "[$scope] the full column is in the expected order"
}
chord_cell today today --when today
chord_cell evening evening --when evening
chord_cell anytime anytime --when anytime
run_step 0 "area add (someday column fixture)" area add "E2E-ROUTED-CH-AREA"
chord_cell area-someday someday --when someday --area "E2E-ROUTED-CH-AREA"

echo "== rescue: a stranded dialog, seen, dismissed; then a relaunch =="
run_step 0 "rescue status (nothing open)" rescue status
check "$(jfield data state sheetOpen)" "False" "rescue status reports no dialog open"
run_step 0 "todo add (rescue fixture)" todo add "E2E-ROUTED-RESCUE"
RSU=$(wait_uuid "E2E-ROUTED-RESCUE")
# FIXTURE, not the thing measured: strand a Repeat dialog with a System Events click.
open -g "things:///show?id=$RSU"
sleep 2
osascript -e 'tell application "Things3" to activate' >/dev/null 2>&1
sleep 1
osascript -e 'tell application "System Events" to tell process "Things3" to click menu item "Repeat…" of menu "Items" of menu bar 1' >/dev/null 2>&1
sleep 3
run_step 0 "rescue status (with the stranded dialog)" rescue status
check "$(jfield data state sheetOpen)" "True" "rescue status sees the stranded dialog"
run_step 0 "rescue dismiss" rescue dismiss --dangerously-dismiss-dialog
check "$(jfield data outcome)" "dismissed" "rescue dismiss closed it"
run_step 0 "rescue status (after the dismiss)" rescue status
check "$(jfield data state sheetOpen)" "False" "no dialog is open any more"
check "$(db_query "SELECT rt1_recurrenceRule IS NULL FROM TMTask WHERE uuid='$RSU'")" "1" "the dismissed dialog changed nothing"
PID0=$(pgrep -x Things3 | head -1)
run_step 0 "rescue relaunch" rescue relaunch --yes --dangerously-force-quit
PID1=""
for i in 1 2 3 4 5 6 7 8 9 10; do
  PID1=$(pgrep -x Things3 | head -1)
  [ -n "$PID1" ] && [ "$PID1" != "$PID0" ] && break
  sleep 1
done
check "$([ -n "$PID1" ] && [ "$PID1" != "$PID0" ] && echo relaunched)" "relaunched" "Things is running again under a new pid ($PID0 -> $PID1)"

echo "== the broker's own verdict =="
# The client sees a refused script as a failed drive; the DEPUTY records WHY.
# Reading its log is what turns "the drive failed" into "the broker refused the
# script we generated", which is the finding 0.20.7 needed and nothing had.
DENIED=$(deputy_log_since_mark | grep -c 'rejected-script' || true)
if [ "${DENIED:-0}" -eq 0 ]; then
  echo "ok   the deputy refused no script this run"
else
  echo "FAIL the deputy refused $DENIED script(s) — the generator emitted something the broker bans:"
  deputy_log_since_mark | grep 'rejected-script' | head -3
  FAILURES=$((FAILURES + 1))
fi

echo "== alert beeps =="
beep mark "routed gui smoke end"
if ! beep assert --name "routed-gui-smoke" --json "$HOME/things-lab/gui-beeps.json"; then
  FAILURES=$((FAILURES + 1))
fi

echo ""
echo "ROUTED GUI SMOKE RESULT: $STEP steps, $FAILURES failures, $((SECONDS - SMOKE_START))s"
exit $((FAILURES > 0 ? 1 : 0))
