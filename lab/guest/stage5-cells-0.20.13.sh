#!/bin/bash
# Stage 5 cells — the v0.20.13 batch (#739–#771). Run ON THE GUEST by
# lab/scripts/stage5-rc-run.sh, on a routed golden-v6h clone (Things 3.25,
# helpers 1.4.0 installed + granted, `helpers-enabled true`).
#
# HOW THIS LIST IS BUILT. The batch's own campaigns already wrote and ran their
# cells routed — CHORD3/CHORD4, ORD-5, CHORDMH1, PTRGD1, UIFIX1 and GV6 — so this
# file COMPOSES them rather than re-deriving them: each campaign script is
# embedded below VERBATIM (its output directory moved to a per-section folder,
# nothing else touched), written to the guest and run as one SECTION, and its
# failure count is summed. The RC13 section adds the cells for what no campaign
# ran: #768's move / add-heading WITH a position, reorder by NAME, heading order
# through the generic verb, `things undo` of a Today BOUNCE reorder, every
# {observer} x {prefill} quadrant of the Repeat drives the batch changed
# (make-repeating, a FREQUENCY-changing reschedule for to-do and project, and
# undo of a rule change), and one op of each vector class through the broker
# (scripts/build-helpers.sh is deputy-facing).
#
#   section    source                               what it certifies
#   chord      stage5-cells-chord.sh                to-do arrow-chord vector: anytime,
#                                                   area-someday, today, evening; the
#                                                   entry-cohort fence; filtered view;
#                                                   fallback bounce; undo (CHORD3/4)
#   ord5       ord5-anytime-cells.sh                sequential anytime + heading bounce,
#                                                   the whole-column verify (ORD-5)
#   hreveal    stage5-cells-heading-reveal.sh       move-heading's background reveal
#   ptrgd1     stage5-ptrgd1-text.sh                area reorder through a scrolled
#                                                   sidebar; the identity leg's TEXT
#   rc13       (new — written for this release)     see above
#   uifix1     uifix1-cells.sh                      todo pause/resume back to back,
#                                                   project pause/resume/reschedule,
#                                                   move-heading-to-project — ALL FOUR
#                                                   quadrants, 3 reps each
#   gv6ui      gv6-ui-cells.sh                      every other ui-vector op once
#                                                   (convert, promote, dissolve FIRST
#                                                   heading, area reorder, rescue)
#   gv6b       gv6-ui-cells-b.sh                    the GV6 discriminator cells
#
# EXCLUDED, with reason: gv6-bounce-cells.sh — its P2/P3 hand-build things:///
# URLs (a probe of the APP's placement, not an operation) and its P1 is the
# shape ord5 cells 02–06 already run; the dissolve-heading of a NON-first
# heading, `project make-repeating --after-completion` with a future seed and a
# bare `todo move --to-heading` — open, known defects in docs/up-next.md, so no
# cell here asks for them.
#
# ORDER IS LOAD-BEARING. `chord` runs first: its cells 13/13c need the clone's
# baked multi-cohort Today list, which every later Today bounce collapses.
# `gv6ui` relaunches Things (rescue relaunch), so it runs after everything that
# would trip over a relaunch.
#
# BASH 3.2. Never write a `{...}` brace expression inside a `$( )` inside a
# double-quoted string — the guest's shell brace-expands the inner text at its
# commas.
#
# R3 and R5 were rewritten after the first gate run (2026-12-03) went red on
# both: `project add-heading` with a position offered no GUI-drive
# acknowledgement, and `things reorder` of headings dropped the one it was given
# (mg/heading-placement-gui-ack). R3 now asserts the fixed contract — with the
# acknowledgement the heading lands; without it, or with ui-enabled off, the add
# is refused before anything is created, with move-heading's own refusal.
#
# Usage: stage5-cells-0.20.13.sh <node-binary> <app-dir>
set -u
NODE="$1"
APP_DIR="$2"
LAB="$HOME/things-lab"
DEPUTY_LOG="$HOME/.local/state/things-api/deputy/deputy.log"
TOTAL=0
SUMMARY=""

BEEP_SENTINEL="$(dirname "$0")/beep-sentinel.sh"
export BEEP_MARKS="$LAB/stage5-0.20.13-beep-marks.tsv"
beep() { [ -f "$BEEP_SENTINEL" ] || return 0; bash "$BEEP_SENTINEL" "$@"; }
beep reset; beep mark "stage5 0.20.13 start"
LOG_MARK=$(wc -l <"$DEPUTY_LOG" 2>/dev/null | tr -d ' ')

# run_section <name> — the embedded script was written to $LAB/s5-<name>.sh;
# point its output at its own folder and run it beside the beep sentinel.
#
# STAGE5_SECTIONS (optional, space-separated) runs only the named sections, in
# file order — for re-running one family without the ~hour of the rest. Unset =
# every section. RC13_CELLS does the same for the R-blocks inside rc13 (R1, the
# identity + opt-ins, always runs). Both reach the guest through the runner's
# CELLS_ENV.
run_section() {
  local name="$1" f="$LAB/s5-$1.sh" code t0
  case " ${STAGE5_SECTIONS:-$name} " in
    *" $name "*) ;;
    *) echo "## SECTION $name — skipped (STAGE5_SECTIONS='$STAGE5_SECTIONS')"; return 0 ;;
  esac
  sed -i '' "s|^OUT=\"\$HOME/things-lab/out\"$|OUT=\"\$HOME/things-lab/out/$name\"|" "$f"
  chmod +x "$f"
  echo ""
  echo "################################################################"
  echo "## SECTION $name"
  echo "################################################################"
  t0=$SECONDS
  bash "$f" "$NODE" "$APP_DIR"
  code=$?
  echo "## SECTION $name — exit $code ($((SECONDS - t0))s)"
  TOTAL=$((TOTAL + code))
  SUMMARY="$SUMMARY
  $name: $code failure(s), $((SECONDS - t0))s"
}

# ================================================================
# SECTION chord — verbatim from lab/guest/stage5-cells-chord.sh
# ================================================================
cat >"$LAB/s5-chord.sh" <<'S5_EOF_chord'
#!/bin/bash
# CHORD3 + CHORD4 cells — the to-do arrow-chord reorder vector, run ON THE
# GUEST on a routed golden-v4h clone (helpers installed + granted,
# `helpers-enabled true`).
#
# Cells 0-11 are the `index` columns PR 1 migrated (`area-someday`, `anytime`).
# Cells 12-19 are the DAY axis PR 2 adds (`today`, `evening`), including the
# pre-flight entry-cohort fence and the reminder the evening bounce used to
# strip. Both batches share the fixtures, the beep sentinel and the oracles.
#
# NORMAL CLI syntax for everything under test: no direct driver invocation, no
# hand-built things:/// URL for an operation, no osascript standing in for a
# verb. Three deliberate lab escapes are marked LAB-ESCAPE and are all
# PRECONDITIONS or ORACLES, never the thing being measured: reading which app is
# frontmost, putting a different app in front before a drive (both feed the
# tier-0 claim), and applying a tag filter to a view (the fence's precondition).
#
# `things reorder` addresses its movees by UUID or partial-UUID only — never by
# title — so every cell resolves its fixture's uuid from the database first.
#
# Usage: stage5-cells-chord.sh <node-binary> <app-dir>
set -u
NODE="$1"
APP="$2/dist/cli/main.js"
OUT="$HOME/things-lab/out"
mkdir -p "$OUT"
DEPUTY_LOG="$HOME/.local/state/things-api/deputy/deputy.log"
AUDIT_DIR="$HOME/.local/state/things-api/audit"
FAILURES=0
STEP=0
TAG="CH3"

BEEP_SENTINEL="$(dirname "$0")/beep-sentinel.sh"
export BEEP_MARKS="$HOME/things-lab/chord-beep-marks.tsv"
beep() { [ -f "$BEEP_SENTINEL" ] || return 0; bash "$BEEP_SENTINEL" "$@"; }
beep reset; beep mark "chord cells start"

things() { "$NODE" "$APP" "$@"; }

fail() { echo "FAIL $*"; FAILURES=$((FAILURES + 1)); }
pass() { echo "ok   $*"; }

# One read-only SQLite query against the live database (the DB oracle).
dbq() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
for row in c.execute(sys.argv[1]).fetchall():
    print('|'.join('' if v is None else str(v) for v in row))
" "$1"
}

# The area-less loose ANYTIME column, in index order (the `anytime` scope's
# member predicate, transcribed).
anytime_order() {
  dbq "SELECT title FROM TMTask WHERE type=0 AND trashed=0 AND status=0
       AND project IS NULL AND area IS NULL AND heading IS NULL
       AND start=1 AND startDate IS NULL AND title LIKE '$TAG-A%'
       ORDER BY \"index\"" | tr '\n' ' '
}

# One area's SOMEDAY column, in index order (the `area-someday` predicate).
someday_order() {
  dbq "SELECT t.title FROM TMTask t JOIN TMArea a ON t.area=a.uuid
       WHERE t.type=0 AND t.trashed=0 AND t.status=0 AND t.heading IS NULL
       AND t.start=2 AND t.startDate IS NULL AND a.title='$TAG-AREA'
       ORDER BY t.\"index\"" | tr '\n' ' '
}

# Every umd in the fixture set — the crossing tripwire (CHORD2 §6a: a pure rank
# move stamps none of them).
umd_digest() {
  dbq "SELECT title || ':' || COALESCE(userModificationDate,'') FROM TMTask
       WHERE trashed=0 AND title LIKE '$TAG-%' ORDER BY title" | tr '\n' ' '
}

uuid_of() { dbq "SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 LIMIT 1" | head -1; }

# LAB-ESCAPE (oracle): which app has the focus.
frontmost() {
  osascript -e 'tell application "System Events" to name of first application process whose frontmost is true' 2>/dev/null
}
# LAB-ESCAPE (precondition): put an app that is NOT Things in front, so a drive
# that steals focus is visible as a change rather than hidden by Things already
# being frontmost.
front_finder() { osascript -e 'tell application "Finder" to activate' >/dev/null 2>&1; sleep 2; }

# The vector + result the audit trail records for the LAST write.
last_audit() {
  python3 -c "
import glob, json, os, sys
files = sorted(glob.glob(os.path.expanduser('$AUDIT_DIR/*.jsonl')))
rec = None
for f in files:
    for line in open(f):
        line = line.strip()
        if not line:
            continue
        try:
            d = json.loads(line)
        except Exception:
            continue
        if d.get('op') == 'reorder' and d.get('result') != 'intent':
            rec = d
print('' if rec is None else '%s %s' % (rec.get('vector',''), rec.get('result','')))
"
}

# run_cell <expected-exit> <name> -- <cli args...>
run_cell() {
  local expect="$1" name="$2"; shift 2
  STEP=$((STEP + 1))
  beep mark "[$STEP] $name"
  local t0 t1 out code
  t0=$(python3 -c 'import time;print(int(time.time()*1000))')
  out=$(things "$@" --json 2>/dev/null); code=$?
  t1=$(python3 -c 'import time;print(int(time.time()*1000))')
  LAST_OUT="$out"; LAST_CODE=$code; LAST_WALL=$((t1 - t0))
  printf '%s\n' "$out" >"$OUT/$name.json"
  if [ "$code" -ne "$expect" ]; then
    fail "[$STEP] $name — exit $code (expected $expect) wall=${LAST_WALL}ms"
    echo "     output: $(head -c 900 <<<"$out")"
    return 1
  fi
  pass "[$STEP] $name — exit $code wall=${LAST_WALL}ms"
  return 0
}

echo "############################################################"
echo "# CHORD3 + CHORD4 — the to-do arrow-chord reorder vector, routed guest"
echo "# clock: $(date)"
echo "############################################################"

########################################################################
echo ""
echo "===== CELL 0 — routed identity + the GUI opt-in ====="
########################################################################
things helpers status 2>/dev/null | tee "$OUT/00-helpers-status.txt" | sed 's/^/     | /'
things config set ui-enabled true >/dev/null && pass "ui-enabled on" || fail "could not set ui-enabled"

########################################################################
echo ""
echo "===== CELL 1 — seed the two columns (synthetic) ====="
########################################################################
for n in 1 2 3 4 5; do
  things todo add "$TAG-A$n" --when anytime >/dev/null 2>&1
done
things area add "$TAG-AREA" >/dev/null 2>&1
for n in 1 2 3 4; do
  things todo add "$TAG-S$n" --area "$TAG-AREA" --when someday >/dev/null 2>&1
done
A1=$(uuid_of "$TAG-A1"); A2=$(uuid_of "$TAG-A2"); A3=$(uuid_of "$TAG-A3")
A4=$(uuid_of "$TAG-A4"); A5=$(uuid_of "$TAG-A5")
S1=$(uuid_of "$TAG-S1"); S4=$(uuid_of "$TAG-S4")
echo "     anytime column: $(anytime_order)"
echo "     someday column: $(someday_order)"
[ -n "$A5" ] && pass "anytime column seeded (A5=$A5)" || fail "anytime column is empty"
[ -n "$S4" ] && pass "area-someday column seeded (S4=$S4)" || fail "area-someday column is empty"

########################################################################
echo ""
echo "===== CELL 2 — MOVE UP N (anytime): the last row to the front ====="
########################################################################
UMD_BEFORE=$(umd_digest)
front_finder
FRONT_BEFORE=$(frontmost)
echo "     frontmost before the drive: $FRONT_BEFORE"
# The seed order is A5 A4 A3 A2 A1 (each add front-inserts), so A1 is LAST and
# --start is a genuine four-slot climb.
run_cell 0 "02-anytime-up-n" reorder "$A1" --in anytime --start
FRONT_AFTER=$(frontmost)
echo "     order after: $(anytime_order)"
echo "     audit:       $(last_audit)"
echo "     frontmost:   $FRONT_BEFORE -> $FRONT_AFTER"
case "$(anytime_order)" in
  "$TAG-A1 "*) pass "A1 climbed four slots to the front";;
  *) fail "A1 did not land at the front — $(anytime_order)";;
esac
case "$(last_audit)" in
  "ui ok") pass "the audit trail records vector=ui, result=ok";;
  *) fail "audit says '$(last_audit)', expected 'ui ok'";;
esac
[ "$FRONT_BEFORE" = "$FRONT_AFTER" ] && pass "no focus steal (frontmost stayed $FRONT_BEFORE)" \
  || fail "the drive changed the frontmost app: $FRONT_BEFORE -> $FRONT_AFTER"

########################################################################
echo ""
echo "===== CELL 3 — MOVE DOWN N (anytime): the front row to the end ====="
########################################################################
front_finder
run_cell 0 "03-anytime-down-n" reorder "$A1" --in anytime --end
echo "     order after: $(anytime_order)"
echo "     audit:       $(last_audit)"
echo "     frontmost:   $(frontmost)"
case "$(anytime_order)" in
  *" $TAG-A1 ") pass "A1 descended four slots to the end";;
  *) fail "A1 did not land at the end — $(anytime_order)";;
esac

########################################################################
echo ""
echo "===== CELL 4 — TO TOP / TO BOTTOM (area-someday) ====="
########################################################################
front_finder
run_cell 0 "04a-someday-to-top" reorder "$S4" --in "$TAG-AREA" --start
echo "     order after: $(someday_order)"
echo "     audit:       $(last_audit)"
case "$(someday_order)" in
  "$TAG-S4 "*) pass "S4 landed at the top of the area's someday order";;
  *) fail "S4 did not land at the top — $(someday_order)";;
esac
run_cell 0 "04b-someday-to-bottom" reorder "$S4" --in "$TAG-AREA" --end
echo "     order after: $(someday_order)"
echo "     audit:       $(last_audit)"
case "$(someday_order)" in
  *" $TAG-S4 ") pass "S4 landed at the bottom";;
  *) fail "S4 did not land at the bottom — $(someday_order)";;
esac

########################################################################
echo ""
echo "===== CELL 5 — the umd tripwire: a pure reorder stamps nothing ====="
########################################################################
UMD_AFTER=$(umd_digest)
if [ "$UMD_BEFORE" = "$UMD_AFTER" ]; then
  pass "no fixture row's modification date changed across four reorders (CHORD2 §6a)"
else
  fail "a modification date moved — a chord did more than re-rank"
  echo "     before: $UMD_BEFORE"
  echo "     after:  $UMD_AFTER"
fi

########################################################################
echo ""
echo "===== CELL 6 — a CROSS-BUCKET request is REFUSED ====="
########################################################################
# One area-someday row and one area-less anytime row are members of two
# different columns; no single reorder reaches both.
run_cell 2 "06a-cross-bucket-in-area" reorder "$S1" "$A1" --in "$TAG-AREA"
echo "     detail: $(head -c 400 <<<"$LAST_OUT")"
run_cell 4 "06b-cross-bucket-bare" reorder "$S1" "$A1"
echo "     detail: $(head -c 400 <<<"$LAST_OUT")"

########################################################################
echo ""
echo "===== CELL 7 — a REPEATING TEMPLATE is REFUSED ====="
########################################################################
front_finder
things todo add-repeating "$TAG-TMPL" --frequency weekly --interval 1 --when 2026-07-10 \
  --dangerously-drive-gui --verify-timeout 90000 >/dev/null 2>&1
TMPL=$(dbq "SELECT uuid FROM TMTask WHERE title='$TAG-TMPL' AND rt1_recurrenceRule IS NOT NULL LIMIT 1" | head -1)
if [ -z "$TMPL" ]; then
  echo "     (no template minted — the repeat drive did not land; cell skipped)"
else
  echo "     template: $TMPL  (start=$(dbq "SELECT start FROM TMTask WHERE uuid='$TMPL'"))"
  # Named onto the anytime axis: refused at the axis check, before any scope.
  run_cell 2 "07a-template-wrong-axis" reorder "$TMPL" --in anytime
  echo "     detail: $(head -c 400 <<<"$LAST_OUT")"
  # Named onto its OWN index axis: refused as a non-member (the same
  # NOT_TEMPLATE_ROW predicate the chord columns are built on).
  run_cell 4 "07b-template-refused" reorder "$TMPL" --in someday
  echo "     detail: $(head -c 400 <<<"$LAST_OUT")"
fi

########################################################################
echo ""
echo "===== CELL 8 — a FILTERED view ====="
########################################################################
things tag add "$TAG-T" >/dev/null 2>&1
things todo set-tags "$TAG-A2" "$TAG-T" >/dev/null 2>&1
# LAB-ESCAPE (precondition): apply a tag filter to the Anytime view the way
# CHORD2 §4bf did. This is the state the fence exists for, not the operation.
osascript -e "open location \"things:///show?id=anytime&filter=$TAG-T\"" >/dev/null 2>&1
sleep 3
front_finder
BEFORE_FILTER=$(anytime_order)
run_cell 0 "08-filtered-probe" reorder "$A1" --in anytime --start
echo "     exit=$LAST_CODE"
echo "     order before: $BEFORE_FILTER"
echo "     order after:  $(anytime_order)"
echo "     detail: $(head -c 600 <<<"$LAST_OUT")"
echo "     (VERDICT RECORDED EITHER WAY: refusing is the fence working; landing"
echo "      correctly means the recipe's own reveal clears the filter first.)"

########################################################################
echo ""
echo "===== CELL 9 — the FALLBACK: ui off, the bounce lands it ====="
########################################################################
things config set ui-enabled false >/dev/null
A3NOW=$(anytime_order)
run_cell 0 "09-fallback-bounce" reorder "$A3" --in anytime --start
echo "     order before: $A3NOW"
echo "     order after:  $(anytime_order)"
echo "     audit:        $(last_audit)"
case "$(anytime_order)" in
  "$TAG-A3 "*) pass "the bounce landed the same order with the chord vector off";;
  *) fail "the fallback did not land the order — $(anytime_order)";;
esac
case "$(last_audit)" in
  "url-scheme ok") pass "the audit trail records vector=url-scheme";;
  *) fail "fallback audit says '$(last_audit)', expected 'url-scheme ok'";;
esac
things config set ui-enabled true >/dev/null

########################################################################
echo ""
echo "===== CELL 10 — UNDO a chord reorder ====="
########################################################################
front_finder
BEFORE_MOVE=$(anytime_order)
run_cell 0 "10a-undo-seed" reorder "$A4" --in anytime --start
AFTER_MOVE=$(anytime_order)
TOKEN=$(python3 -c "
import json,sys
d=json.loads(sys.stdin.read())
print(((d.get('data') or {}).get('placement') or {}).get('undoToken',''))
" <<<"$LAST_OUT")
echo "     before the move: $BEFORE_MOVE"
echo "     after the move:  $AFTER_MOVE"
echo "     undo token:      $TOKEN"
echo "     audit:           $(last_audit)"
if [ -z "$TOKEN" ]; then
  fail "the chord reorder returned no undo token"
else
  run_cell 0 "10b-undo" undo --txn "$TOKEN"
  echo "     after the undo:  $(anytime_order)"
  if [ "$(anytime_order)" = "$BEFORE_MOVE" ]; then
    pass "undo restored the order the move started from"
  elif [ "$(anytime_order)" = "$AFTER_MOVE" ]; then
    fail "undo changed nothing"
  else
    fail "undo landed a third order: $(anytime_order)"
  fi
fi

########################################################################
echo ""
echo "===== CELL 11 — latency: one chord op, warm ====="
########################################################################
front_finder
run_cell 0 "11a-latency-one-slot" reorder "$A2" --in anytime --end
echo "     one-slot reorder wall: ${LAST_WALL}ms  order: $(anytime_order)"
run_cell 0 "11b-latency-four-slots" reorder "$A2" --in anytime --start
echo "     four-slot reorder wall: ${LAST_WALL}ms  order: $(anytime_order)"

########################################################################
#  THE DAY AXIS — CHORD4's `today` / `evening` columns (PR 2)
#
#  The clock is pinned to 2026-07-05 and the golden's own baked Today rows
#  entered Today on EARLIER days, so the clone arrives with a genuine
#  multi-cohort Today list — which is what cell 13 needs. The synthetic
#  `CH3-T*` / `CH3-EV*` rows all enter today, forming the newest cohort.
#
#  CELL ORDER MATTERS HERE. Every cell that lets the BOUNCE run on the today
#  axis re-stamps the named rows' entry cohorts forward to today (TODWIRE), so
#  the cells that assert the cohort structure run FIRST and the two that let the
#  bounce have it run last.
########################################################################

# The rendered Today-PROPER section, in the VISIBLE comparator's order (the
# column the chord counts slots in — `todayOrderBy`, not the rank column).
TODAY_ORDER_BY="startBucket ASC, COALESCE(todayIndexReferenceDate, startDate, deadline) DESC, todayIndex ASC, uuid ASC"
today_column() {
  dbq "SELECT title FROM TMTask WHERE trashed=0 AND status=0 AND type IN (0,1)
       AND rt1_recurrenceRule IS NULL AND repeater IS NULL
       AND ((startDate IS NOT NULL AND startDate <= 132805248 AND start IN (1,2))
            OR (deadline IS NOT NULL AND deadline <= 132805248 AND startDate IS NULL
                AND (deadlineSuppressionDate IS NULL OR deadlineSuppressionDate < deadline)))
       AND NOT (startBucket = 1 AND startDate = 132805248)
       ORDER BY $TODAY_ORDER_BY" | tr '\n' ' '
}
# The LIVE This Evening section, same comparator.
evening_column() {
  dbq "SELECT title FROM TMTask WHERE trashed=0 AND status=0 AND type IN (0,1)
       AND rt1_recurrenceRule IS NULL AND repeater IS NULL
       AND startBucket = 1 AND startDate = 132805248 AND start IN (1,2)
       ORDER BY $TODAY_ORDER_BY" | tr '\n' ' '
}
# Every day-axis row's entry cohort — the fence's subject. Ordered by UUID, not
# by the comparator: this digest answers "did any row's entry group change?",
# and a reorder is supposed to change the display order.
cohorts() {
  dbq "SELECT uuid || '/' || title || '=' || COALESCE(todayIndexReferenceDate, startDate, deadline, 'null')
       FROM TMTask WHERE trashed=0 AND status=0 AND type IN (0,1)
       AND rt1_recurrenceRule IS NULL AND repeater IS NULL
       AND ((startDate IS NOT NULL AND startDate <= 132805248 AND start IN (1,2))
            OR (deadline IS NOT NULL AND deadline <= 132805248 AND startDate IS NULL))
       ORDER BY uuid" | tr '\n' ' '
}
# How many distinct entry cohorts the Today-proper section holds right now.
cohort_count() {
  dbq "SELECT COUNT(DISTINCT COALESCE(todayIndexReferenceDate, startDate, deadline))
       FROM TMTask WHERE trashed=0 AND status=0 AND type IN (0,1)
       AND rt1_recurrenceRule IS NULL AND repeater IS NULL AND startBucket = 0
       AND startDate IS NOT NULL AND startDate <= 132805248 AND start IN (1,2)" | head -1
}
# One row's reminderTime — the column R07 says the evening bounce's away leg
# strips and the chord does not touch.
reminder_of() { dbq "SELECT COALESCE(reminderTime,'none') FROM TMTask WHERE uuid='$1'" | head -1; }
# The first row of an OLDER Today cohort — the cross-cohort fence's subject.
older_cohort_row() {
  dbq "SELECT uuid FROM TMTask WHERE trashed=0 AND status=0 AND type IN (0,1)
       AND rt1_recurrenceRule IS NULL AND repeater IS NULL AND startBucket = 0
       AND startDate IS NOT NULL AND startDate <= 132805248 AND start IN (1,2)
       AND COALESCE(todayIndexReferenceDate, startDate, deadline) <
           (SELECT MAX(COALESCE(todayIndexReferenceDate, startDate, deadline)) FROM TMTask
            WHERE trashed=0 AND status=0 AND type IN (0,1) AND startBucket = 0
            AND startDate IS NOT NULL AND startDate <= 132805248 AND start IN (1,2))
       ORDER BY $TODAY_ORDER_BY LIMIT 1" | head -1
}
title_of() { dbq "SELECT title FROM TMTask WHERE uuid='$1'" | head -1; }
has_disclosure() {
  grep -qi 'keyboard-shortcut reorder could not run here' <<<"$LAST_OUT" && echo yes || echo no
}

########################################################################
echo ""
echo "===== CELL 12 — seed the Today / This Evening columns ====="
########################################################################
for n in 1 2 3 4; do
  things todo add "$TAG-T$n" --when today >/dev/null 2>&1
done
things todo add "$TAG-EV1" --when evening --reminder 20:00 >/dev/null 2>&1
things todo add "$TAG-EV2" --when evening --reminder 21:30 >/dev/null 2>&1
T1=$(uuid_of "$TAG-T1"); T2=$(uuid_of "$TAG-T2"); T3=$(uuid_of "$TAG-T3"); T4=$(uuid_of "$TAG-T4")
EV1=$(uuid_of "$TAG-EV1"); EV2=$(uuid_of "$TAG-EV2")
echo "     Today column:   $(today_column)"
echo "     Evening column: $(evening_column)"
echo "     cohorts:        $(cohorts)"
echo "     distinct Today entry cohorts: $(cohort_count)"
[ -n "$T4" ] && pass "Today column seeded (T4=$T4)" || fail "Today column is empty"
[ -n "$EV2" ] && pass "This Evening column seeded (EV2=$EV2)" || fail "evening column is empty"
[ "$(cohort_count)" -ge 2 ] && pass "the clone's Today list spans $(cohort_count) entry cohorts (the fence has something to fence)" \
  || fail "only one entry cohort — cells 13/13c cannot exercise the boundary"
REM_EV1_SEED=$(reminder_of "$EV1"); REM_EV2_SEED=$(reminder_of "$EV2")
echo "     reminders: EV1=$REM_EV1_SEED EV2=$REM_EV2_SEED"

########################################################################
echo ""
echo "===== CELL 13 — a CROSS-COHORT position is REFUSED PRE-FLIGHT ====="
########################################################################
# Runs FIRST of the day-axis cells: it is the only one that needs the clone's
# multi-cohort Today list intact, and every bounce below collapses it.
OLD=$(older_cohort_row)
ORDER_BEFORE=$(today_column); COHORTS_BEFORE=$(cohorts)
if [ -z "$OLD" ]; then
  fail "no older-cohort Today row in this clone — cell 13 measured nothing"
else
  echo "     older-group row: $(title_of "$OLD") ($OLD)"
  # (a) with the schedule round-trip OFF there is nothing to fall back to: the
  #     refusal stands, names the group, and NOTHING is moved.
  things config set bounce-enabled false >/dev/null
  front_finder
  run_cell 4 "13a-cross-cohort-refused" reorder "$OLD" --in today --start
  echo "     detail: $(head -c 700 <<<"$LAST_OUT")"
  grep -qi 'entry group' <<<"$LAST_OUT" && pass "the refusal names the Today entry group" \
    || fail "the refusal does not name the entry group"
  [ "$(today_column)" = "$ORDER_BEFORE" ] && pass "nothing moved (zero chords)" \
    || fail "the refused request still changed the order — $(today_column)"
  [ "$(cohorts)" = "$COHORTS_BEFORE" ] && pass "no row was re-dated on a refused request" \
    || fail "a row's entry group changed on a REFUSED request"
  things config set bounce-enabled true >/dev/null
fi

########################################################################
echo ""
echo "===== CELL 13c — --end on a multi-cohort Today list is the SAME refusal ====="
########################################################################
# "put this row at the bottom of Today" means "below the rows that entered
# Today earlier", which is a cross-group position by construction. Recorded
# because it is the shape a caller is most likely to type into it.
things config set bounce-enabled false >/dev/null
ORDER_BEFORE=$(today_column)
front_finder
run_cell 4 "13c-today-end-crosses-groups" reorder "$T1" --in today --end
echo "     detail: $(head -c 500 <<<"$LAST_OUT")"
[ "$(today_column)" = "$ORDER_BEFORE" ] && pass "nothing moved" || fail "the refusal still moved something"
things config set bounce-enabled true >/dev/null

########################################################################
echo ""
echo "===== CELL 14 — MOVE within TODAY's own entry group ====="
########################################################################
UMD_T_BEFORE=$(umd_digest)
COHORTS_BEFORE=$(cohorts)
front_finder
FRONT_BEFORE=$(frontmost)
# The seed front-inserts, so the column reads T4 T3 T2 T1 …: T1 is the last of
# the new cohort and --start is a genuine three-slot climb INSIDE it.
run_cell 0 "14a-today-up-n" reorder "$T1" --in today --start
FRONT_AFTER=$(frontmost)
echo "     order after: $(today_column)"
echo "     audit:       $(last_audit)"
echo "     frontmost:   $FRONT_BEFORE -> $FRONT_AFTER"
case "$(today_column)" in
  "$TAG-T1 "*) pass "T1 climbed to the top of Today";;
  *) fail "T1 did not land at the top — $(today_column)";;
esac
case "$(last_audit)" in
  "ui ok") pass "the audit trail records vector=ui, result=ok";;
  *) fail "audit says '$(last_audit)', expected 'ui ok'";;
esac
[ "$FRONT_BEFORE" = "$FRONT_AFTER" ] && pass "no focus steal (frontmost stayed $FRONT_BEFORE)" \
  || fail "the drive changed the frontmost app: $FRONT_BEFORE -> $FRONT_AFTER"

# …and back down, anchored on a row in the SAME group (`--end` would ask for a
# position below an older group — cell 13c).
front_finder
run_cell 0 "14b-today-after-anchor" reorder "$T1" --in today --after "$T3"
echo "     order after: $(today_column)"
echo "     audit:       $(last_audit)"
case "$(today_column)" in
  *"$TAG-T3 $TAG-T1 "*) pass "T1 landed immediately after T3, inside the group";;
  *) fail "T1 did not land after T3 — $(today_column)";;
esac
case "$(last_audit)" in
  "ui ok") pass "the anchored placement also ran on the chord";;
  *) fail "audit says '$(last_audit)', expected 'ui ok'";;
esac

echo "     cohorts:     $(cohorts)"
if [ "$(cohorts)" = "$COHORTS_BEFORE" ]; then
  pass "no row's Today entry group changed across two chord reorders (CHORD4)"
else
  fail "an entry group moved — a chord re-dated a row"
  echo "     before: $COHORTS_BEFORE"
  echo "     after:  $(cohorts)"
fi
UMD_T_AFTER=$(umd_digest)
[ "$UMD_T_BEFORE" = "$UMD_T_AFTER" ] && pass "no fixture row's modification date changed" \
  || { fail "a modification date moved on the day axis"; echo "     before: $UMD_T_BEFORE"; echo "     after:  $UMD_T_AFTER"; }

########################################################################
echo ""
echo "===== CELL 15 — the This Evening TOP edge is REFUSED ====="
########################################################################
# A ⌘↑ from the first evening row clears startBucket and carries the row into
# the daytime section (CHORD2 §4be2, reconfirmed by CHORD4). The only request
# that asks for it is "put this evening row in Today proper", and that is
# refused at the scope's own membership check — before any vector is chosen.
ORDER_BEFORE=$(today_column); EVE_BEFORE=$(evening_column)
front_finder
things reorder "$EV1" --in today --start --json >"$OUT/15-evening-top-edge.json" 2>/dev/null
EDGE_CODE=$?
LAST_OUT=$(cat "$OUT/15-evening-top-edge.json")
echo "     exit: $EDGE_CODE"
echo "     detail: $(head -c 500 <<<"$LAST_OUT")"
if [ "$EDGE_CODE" -eq 0 ]; then
  fail "an evening row was accepted onto the Today axis — the section edge is unfenced"
else
  pass "refused (exit $EDGE_CODE)"
fi
grep -qi 'evening' <<<"$LAST_OUT" && pass "the refusal names the evening section" || fail "the refusal does not mention evening"
[ "$(evening_column)" = "$EVE_BEFORE" ] && [ "$(today_column)" = "$ORDER_BEFORE" ] \
  && pass "neither section moved" || fail "the refused request changed a section"

########################################################################
echo ""
echo "===== CELL 16 — an evening reorder on the chord, reminders asserted ====="
########################################################################
front_finder
EVE_BEFORE=$(evening_column)
# The seed front-inserts, so EV2 is first and EV1 last: --start is a real chord.
run_cell 0 "16a-evening-chord" reorder "$EV1" --in evening --start
echo "     evening before: $EVE_BEFORE"
echo "     evening after:  $(evening_column)"
echo "     audit:          $(last_audit)"
case "$(evening_column)" in
  "$TAG-EV1 "*) pass "EV1 moved to the top of This Evening";;
  *) fail "EV1 did not move — $(evening_column)";;
esac
case "$(last_audit)" in
  "ui ok") pass "the audit trail records vector=ui";;
  *) fail "audit says '$(last_audit)', expected 'ui ok'";;
esac
REM_EV1_CHORD=$(reminder_of "$EV1"); REM_EV2_CHORD=$(reminder_of "$EV2")
echo "     reminders after the chord: EV1=$REM_EV1_CHORD EV2=$REM_EV2_CHORD"
if [ "$REM_EV1_SEED" = "$REM_EV1_CHORD" ] && [ "$REM_EV2_SEED" = "$REM_EV2_CHORD" ]; then
  pass "reminderTime byte-identical on both evening rows after the chord"
else
  fail "the chord changed a reminder: EV1 $REM_EV1_SEED->$REM_EV1_CHORD, EV2 $REM_EV2_SEED->$REM_EV2_CHORD"
fi

# THE R07 QUESTION, measured rather than assumed: does the evening BOUNCE still
# strip reminderTime on this build? Same move, same rows, chord vector off.
things config set ui-enabled false >/dev/null
front_finder
run_cell 0 "16b-evening-bounce-contrast" reorder "$EV2" --in evening --start
REM_EV1_BOUNCE=$(reminder_of "$EV1"); REM_EV2_BOUNCE=$(reminder_of "$EV2")
echo "     evening after:  $(evening_column)"
echo "     audit:          $(last_audit)"
echo "     reminders after the BOUNCE: EV1=$REM_EV1_BOUNCE EV2=$REM_EV2_BOUNCE"
if [ "$REM_EV2_CHORD" = "$REM_EV2_BOUNCE" ]; then
  echo "     *** R07 DID NOT REPRODUCE: the evening bounce PRESERVED the moved row's reminder ***"
else
  echo "     *** R07 REPRODUCED: the evening bounce cleared the moved row's reminder ***"
fi
echo "     (MEASUREMENT, not an assertion — the verdict is recorded either way.)"
things config set ui-enabled true >/dev/null

########################################################################
echo ""
echo "===== CELL 17 — the day-axis FALLBACK: ui off, the bounce lands it ====="
########################################################################
things config set ui-enabled false >/dev/null
BEFORE=$(today_column)
run_cell 0 "17-today-fallback-bounce" reorder "$T2" --in today --start
echo "     order before: $BEFORE"
echo "     order after:  $(today_column)"
echo "     audit:        $(last_audit)"
case "$(today_column)" in
  "$TAG-T2 "*) pass "the bounce landed the same order with the chord vector off";;
  *) fail "the fallback did not land the order — $(today_column)";;
esac
case "$(last_audit)" in
  "url-scheme ok") pass "the audit trail records vector=url-scheme";;
  *) fail "fallback audit says '$(last_audit)', expected 'url-scheme ok'";;
esac
things config set ui-enabled true >/dev/null

########################################################################
echo ""
echo "===== CELL 18 — UNDO a Today chord reorder ====="
########################################################################
front_finder
BEFORE_MOVE=$(today_column)
run_cell 0 "18a-undo-seed" reorder "$T4" --in today --start
AFTER_MOVE=$(today_column)
TOKEN=$(python3 -c "
import json,sys
d=json.loads(sys.stdin.read())
print(((d.get('data') or {}).get('placement') or {}).get('undoToken',''))
" <<<"$LAST_OUT")
echo "     before the move: $BEFORE_MOVE"
echo "     after the move:  $AFTER_MOVE"
echo "     undo token:      $TOKEN"
echo "     audit:           $(last_audit)"
if [ -z "$TOKEN" ]; then
  fail "the Today chord reorder returned no undo token"
else
  run_cell 0 "18b-undo" undo --txn "$TOKEN"
  echo "     after the undo:  $(today_column)"
  if [ "$(today_column)" = "$BEFORE_MOVE" ]; then
    pass "undo restored the Today order the move started from"
  elif [ "$(today_column)" = "$AFTER_MOVE" ]; then
    fail "undo changed nothing"
  else
    fail "undo landed a third order: $(today_column)"
  fi
fi

########################################################################
echo ""
echo "===== CELL 19 — the cross-cohort request FALLS BACK to the bounce ====="
########################################################################
# LAST of the day-axis cells: the bounce expresses a cross-group move by
# re-dating the rows it names FORWARD to today, which collapses the clone's
# cohort structure — so nothing after this can assert it.
OLD=$(older_cohort_row)
if [ -z "$OLD" ]; then
  echo "     (no older cohort left in this clone — cell skipped)"
else
  echo "     older-group row: $(title_of "$OLD") ($OLD)"
  front_finder
  run_cell 0 "19-cross-cohort-falls-back" reorder "$OLD" --in today --start
  echo "     audit:       $(last_audit)"
  echo "     disclosure:  $(has_disclosure)"
  echo "     order after: $(today_column)"
  echo "     cohorts:     $(cohorts)"
  [ "$(has_disclosure)" = "yes" ] && pass "the result discloses reorder-chord-unavailable" \
    || fail "the fallback did not disclose which transport ran"
  case "$(last_audit)" in
    "url-scheme ok") pass "the audit trail records vector=url-scheme";;
    *) fail "audit says '$(last_audit)', expected 'url-scheme ok'";;
  esac
fi

########################################################################
echo ""
echo "===== BEEPS ====="
########################################################################
# `report` is not a sentinel verb — the CHORD3 script called it and the section
# printed nothing on every run. `assert` is the verb, and it FAILS the arm on a
# beep: a certification suite is exactly where an unallowed alert tone is red.
beep assert --name chord-cells 2>&1 | sed 's/^/     | /'
BEEPS=${PIPESTATUS[0]}
[ "${BEEPS:-0}" -eq 0 ] && pass "no unallowed alert beeps in the arm" || fail "alert beep(s) in the arm"
tail -n 60 "$DEPUTY_LOG" 2>/dev/null | grep -i 'reject\|error' | sed 's/^/     deputy| /'

echo ""
echo "############################################################"
if [ "$FAILURES" -eq 0 ]; then
  echo "# CHORD3 + CHORD4 cells GREEN"
else
  echo "# CHORD3 + CHORD4 cells RED — $FAILURES failure(s)"
fi
echo "############################################################"
exit "$FAILURES"
S5_EOF_chord
run_section chord

# ================================================================
# SECTION ord5 — verbatim from lab/guest/ord5-anytime-cells.sh
# ================================================================
cat >"$LAB/s5-ord5.sh" <<'S5_EOF_ord5'
#!/bin/bash
# ORD-5 field-shaped cells — `things reorder … --in anytime` (and the heading
# bounce that took the same ruling) THROUGH THE DEPUTY with NORMAL CLI syntax,
# GUI off (the sequential bounce) and GUI on (the chord vector). Run ON THE GUEST
# by lab/scripts/stage5-rc-run.sh on a routed golden (helpers installed + granted).
#
# No hand-built wire anywhere: every write is a `things …` command. The oracles
# are read-only SQLite queries, and every cell compares the WHOLE loose Anytime
# column (not just this script's rows), because the bounce must land the moved
# block at the edge of the whole column — the exact claim ORD-5's column verify
# now makes before it exits 0.
#
# Timings (wall, ms) are printed per cell; the ruling traded the json collapse's
# speed away, so the N=1 and N=5 GUI-off numbers are the ones to record.
#
# Usage: ord5-anytime-cells.sh <node-binary> <app-dir>
set -u
NODE="$1"
APP="$2/dist/cli/main.js"
OUT="$HOME/things-lab/out"
mkdir -p "$OUT"
AUDIT_DIR="$HOME/.local/state/things-api/audit"
FAILURES=0
STEP=0
TAG="O5"

BEEP_SENTINEL="$(dirname "$0")/beep-sentinel.sh"
export BEEP_MARKS="$HOME/things-lab/ord5-beep-marks.tsv"
beep() { [ -f "$BEEP_SENTINEL" ] || return 0; bash "$BEEP_SENTINEL" "$@"; }
beep reset; beep mark "ord5 cells start"

things() { "$NODE" "$APP" "$@"; }
fail() { echo "FAIL $*"; FAILURES=$((FAILURES + 1)); }
pass() { echo "ok   $*"; }

dbq() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
for row in c.execute(sys.argv[1]).fetchall():
    print('|'.join('' if v is None else str(v) for v in row))
" "$1"
}
uuid_of() { dbq "SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 LIMIT 1" | head -1; }

# The WHOLE area-less loose Anytime column (the `anytime` scope's predicate).
column() {
  dbq "SELECT title FROM TMTask WHERE type=0 AND trashed=0 AND status=0
       AND project IS NULL AND area IS NULL AND heading IS NULL
       AND start=1 AND startDate IS NULL AND rt1_recurrenceRule IS NULL
       ORDER BY \"index\"" | tr '\n' ' '
}
# One heading's anytime children, in index order.
heading_column() {
  dbq "SELECT title FROM TMTask WHERE type=0 AND trashed=0 AND status=0 AND start=1
       AND startDate IS NULL AND heading='$1' ORDER BY \"index\"" | tr '\n' ' '
}

last_audit() {
  python3 -c "
import glob, json, os
rec = None
for f in sorted(glob.glob(os.path.expanduser('$AUDIT_DIR/*.jsonl'))):
    for line in open(f):
        try:
            d = json.loads(line)
        except Exception:
            continue
        if d.get('op') == 'reorder' and d.get('result') != 'intent' and (d.get('txn') or {}).get('role') != 'leg':
            rec = d
print('' if rec is None else '%s %s' % (rec.get('vector',''), rec.get('result','')))
"
}

# run_cell <expected-exit> <name> <cli args...>
run_cell() {
  local expect="$1" name="$2"; shift 2
  STEP=$((STEP + 1))
  beep mark "[$STEP] $name"
  local t0 t1 out code
  t0=$(python3 -c 'import time;print(int(time.time()*1000))')
  out=$(things "$@" --json 2>/dev/null); code=$?
  t1=$(python3 -c 'import time;print(int(time.time()*1000))')
  LAST_OUT="$out"; LAST_WALL=$((t1 - t0))
  printf '%s\n' "$out" >"$OUT/$name.json"
  if [ "$code" -ne "$expect" ]; then
    fail "[$STEP] $name — exit $code (expected $expect) wall=${LAST_WALL}ms"
    echo "     output: $(head -c 900 <<<"$out")"
    return 1
  fi
  pass "[$STEP] $name — exit $code wall=${LAST_WALL}ms"
  return 0
}

# expect_column <label> <expected column string> <actual column string>
expect_column() {
  if [ "$2" = "$3" ]; then pass "$1 — column as planned"; else
    fail "$1 — column differs"; echo "     expected: $2"; echo "     actual:   $3"; fi
}

# The planned column for `<movees…> --start` / `--after <anchor>` / `--before`, from a before-column.
plan() {
  python3 - "$@" <<'PY'
import sys
mode, before, rest = sys.argv[1], sys.argv[2].split(), sys.argv[3:]
if mode == "start":
    print(" ".join(rest + [t for t in before if t not in rest]) + " ")
elif mode in ("after", "before"):
    anchor, movees = rest[0], rest[1:]
    out = [t for t in before if t not in movees]
    k = out.index(anchor) + (1 if mode == "after" else 0)
    print(" ".join(out[:k] + movees + out[k:]) + " ")
elif mode == "end":
    print(" ".join([t for t in before if t not in rest] + rest) + " ")
PY
}

echo "############################################################"
echo "# ORD-5 — anytime / heading reorder through the deputy, normal CLI syntax"
echo "# Things $(defaults read /Applications/Things3.app/Contents/Info CFBundleShortVersionString) ($(defaults read /Applications/Things3.app/Contents/Info CFBundleVersion))  clock: $(date)"
echo "############################################################"
things helpers status 2>/dev/null | tee "$OUT/00-helpers-status.txt" | sed 's/^/     | /'

echo ""
echo "===== SEED (synthetic) ====="
for n in 1 2 3 4 5 6; do things todo add "$TAG-A$n" --when anytime >/dev/null 2>&1; done
things project add "$TAG-P" >/dev/null 2>&1
things project add-heading "$TAG-P" "$TAG-H" >/dev/null 2>&1
HEAD_UUID=$(dbq "SELECT uuid FROM TMTask WHERE title='$TAG-H' AND type=2 AND trashed=0 LIMIT 1")
for n in 1 2 3 4 5; do things todo add "$TAG-c$n" --project "$TAG-P" --heading "$TAG-H" >/dev/null 2>&1; done
echo "     loose column:   $(column)"
echo "     heading column: $(heading_column "$HEAD_UUID")"
[ -n "$(uuid_of "$TAG-A6")" ] && pass "loose column seeded" || fail "loose column not seeded"
[ "$(heading_column "$HEAD_UUID" | wc -w | tr -d ' ')" = 5 ] && pass "heading seeded with 5 children" || fail "heading not seeded"

########################################################################
echo ""
echo "===== GUI OFF — the sequential bounce (ORD-5) ====="
########################################################################
things config set ui-enabled false >/dev/null

run_cell 0 "01-dry-run" reorder "$(uuid_of "$TAG-A3")" --in anytime --start --dry-run
case "$LAST_OUT" in
  *json-collapse*) fail "dry-run still plans a json collapse";;
  *"bounce ×1"*) pass "dry-run plans the sequential bounce (bounce ×1, 2 legs)";;
  *) fail "dry-run plan not recognised: $(head -c 300 <<<"$LAST_OUT")";;
esac

B=$(column); W=$(plan start "$B" "$TAG-A3")
run_cell 0 "02-off-single-start" reorder "$(uuid_of "$TAG-A3")" --in anytime --start
echo "     N=1 wall: ${LAST_WALL}ms  audit: $(last_audit)"
expect_column "02 single --start" "$W" "$(column)"
[ "$(last_audit)" = "url-scheme ok" ] && pass "02 audit url-scheme ok" || fail "02 audit '$(last_audit)'"

B=$(column); W=$(plan start "$B" "$TAG-A1" "$TAG-A5" "$TAG-A2")
run_cell 0 "03-off-multi-start" reorder "$(uuid_of "$TAG-A1")" "$(uuid_of "$TAG-A5")" "$(uuid_of "$TAG-A2")" --in anytime --start
echo "     N=3 wall: ${LAST_WALL}ms"
expect_column "03 multi --start" "$W" "$(column)"

B=$(column); W=$(plan after "$B" "$TAG-A5" "$TAG-A6")
run_cell 0 "04-off-anchored-after" reorder "$(uuid_of "$TAG-A6")" --after "$(uuid_of "$TAG-A5")" --in anytime
echo "     anchored wall: ${LAST_WALL}ms  touched: $(python3 -c 'import json,sys;d=json.loads(sys.stdin.read());print(len(((d.get("data") or {}).get("placement") or d.get("data") or {}).get("touched") or []))' <<<"$LAST_OUT" 2>/dev/null)"
expect_column "04 anchored --after" "$W" "$(column)"

B=$(column); W=$(plan before "$B" "$TAG-A1" "$TAG-A4")
run_cell 0 "05-off-anchored-before" reorder "$(uuid_of "$TAG-A4")" --before "$(uuid_of "$TAG-A1")" --in anytime
expect_column "05 anchored --before" "$W" "$(column)"

B=$(column); W=$(plan start "$B" "$TAG-A6" "$TAG-A5" "$TAG-A4" "$TAG-A3" "$TAG-A2")
run_cell 0 "06-off-n5-start" reorder "$(uuid_of "$TAG-A6")" "$(uuid_of "$TAG-A5")" "$(uuid_of "$TAG-A4")" "$(uuid_of "$TAG-A3")" "$(uuid_of "$TAG-A2")" --in anytime --start
echo "     N=5 wall: ${LAST_WALL}ms"
expect_column "06 N=5 --start" "$W" "$(column)"

B=$(heading_column "$HEAD_UUID"); W=$(plan end "$B" "$TAG-c1")
run_cell 0 "07-off-heading-end" reorder "$(uuid_of "$TAG-c1")" --in "$HEAD_UUID" --end
echo "     heading N=1 wall: ${LAST_WALL}ms"
expect_column "07 heading single --end" "$W" "$(heading_column "$HEAD_UUID")"

B=$(heading_column "$HEAD_UUID"); W=$(plan before "$B" "$TAG-c2" "$TAG-c5")
run_cell 0 "08-off-heading-anchored" reorder "$(uuid_of "$TAG-c5")" --before "$(uuid_of "$TAG-c2")" --in "$HEAD_UUID"
echo "     heading anchored wall: ${LAST_WALL}ms"
expect_column "08 heading anchored --before" "$W" "$(heading_column "$HEAD_UUID")"

########################################################################
echo ""
echo "===== GUI ON — the chord vector ====="
########################################################################
things config set ui-enabled true >/dev/null
osascript -e 'tell application "Finder" to activate' >/dev/null 2>&1; sleep 2

B=$(column); W=$(plan start "$B" "$TAG-A4")
run_cell 0 "09-on-single-start" reorder "$(uuid_of "$TAG-A4")" --in anytime --start
echo "     GUI-on N=1 wall: ${LAST_WALL}ms  audit: $(last_audit)"
expect_column "09 GUI-on single --start" "$W" "$(column)"

B=$(column); W=$(plan start "$B" "$TAG-A2" "$TAG-A6")
run_cell 0 "10-on-multi-start" reorder "$(uuid_of "$TAG-A2")" "$(uuid_of "$TAG-A6")" --in anytime --start
echo "     GUI-on N=2 wall: ${LAST_WALL}ms  audit: $(last_audit)"
expect_column "10 GUI-on multi --start" "$W" "$(column)"
things config set ui-enabled false >/dev/null

beep assert --name ord5-cells 2>&1 | sed 's/^/     | /'
BEEPS=${PIPESTATUS[0]}
[ "${BEEPS:-0}" -eq 0 ] && pass "no unallowed alert beeps in the arm" || fail "alert beep(s) in the arm"
echo ""
echo "ORD-5 cells: $FAILURES failure(s)"
exit "$FAILURES"
S5_EOF_ord5
run_section ord5

# ================================================================
# SECTION hreveal — verbatim from lab/guest/stage5-cells-heading-reveal.sh
# ================================================================
cat >"$LAB/s5-hreveal.sh" <<'S5_EOF_hreveal'
#!/bin/bash
# CHORDMH1 §7 — ONE routed cell: the heading chord op's reveal must NOT bring
# Things forward. Run ON THE GUEST on a routed golden-v4h clone (helpers
# installed + granted, `helpers-enabled true`).
#
# WHY. `moveHeadingChordRecipe` documented the CHORDMH1 measurement — background
# `open -g`, Finder frontmost at every stage, Things never activated — but the
# shipped `reveal` primitive ran a plain `open`, which activates the handler app.
# The `backgroundReveal` step flag that carries the shape arrived with CHORD3 and
# was set on the to-do chord recipe only. This cell re-certifies the heading
# recipe with the flag set: the frontmost app is read BEFORE, sampled DURING the
# drive, and read AFTER, and the heading is asserted to have landed.
#
# NORMAL CLI syntax for the operation under test (`things project move-heading`,
# the field-shaped path). Two LAB-ESCAPES, both preconditions/oracles and never
# the thing measured: reading which app is frontmost, and putting Finder in front
# so a focus steal is visible as a change. The heading FIXTURES are seeded with
# the json URL because that is the only headless heading-create path (HX0), the
# same way lab/guest/e2e-write-smoke.sh seeds its heading fixtures.
#
# Usage: stage5-cells-heading-reveal.sh <node-binary> <app-dir>
set -u
NODE="$1"
APP="$2/dist/cli/main.js"
OUT="$HOME/things-lab/out"
mkdir -p "$OUT"
AUDIT_DIR="$HOME/.local/state/things-api/audit"
FAILURES=0
TAG="MHR"

things() { "$NODE" "$APP" "$@"; }
fail() { echo "FAIL $*"; FAILURES=$((FAILURES + 1)); }
pass() { echo "ok   $*"; }

# One read-only SQLite query against the live database (the DB oracle).
dbq() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
for row in c.execute(sys.argv[1]).fetchall():
    print('|'.join('' if v is None else str(v) for v in row))
" "$1"
}

# The project's LIVE heading order — index order, open rows only (what the
# project view renders, CHORD2 cell 7a').
heading_order() {
  dbq "SELECT h.title FROM TMTask h JOIN TMTask p ON h.project = p.uuid
       WHERE h.type=2 AND h.trashed=0 AND h.status=0 AND p.title='$TAG-PROJ'
       ORDER BY h.\"index\"" | tr '\n' ' '
}

uuid_of() { dbq "SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 LIMIT 1" | head -1; }

# LAB-ESCAPE (oracle): which app has the focus.
frontmost() {
  osascript -e 'tell application "System Events" to name of first application process whose frontmost is true' 2>/dev/null
}
# LAB-ESCAPE (precondition): put an app that is NOT Things in front, so a drive
# that steals focus is visible as a change rather than hidden by Things already
# being frontmost.
front_finder() { osascript -e 'tell application "Finder" to activate' >/dev/null 2>&1; sleep 2; }

# The vector + result the audit trail records for the LAST move-heading write.
last_audit() {
  python3 -c "
import glob, json, os
files = sorted(glob.glob(os.path.expanduser('$AUDIT_DIR/*.jsonl')))
rec = None
for f in files:
    for line in open(f):
        line = line.strip()
        if not line:
            continue
        try:
            d = json.loads(line)
        except Exception:
            continue
        if d.get('op') == 'project.move-heading' and d.get('result') != 'intent':
            rec = d
print('' if rec is None else '%s %s' % (rec.get('vector',''), rec.get('result','')))
"
}

echo "############################################################"
echo "# CHORDMH1 §7 — the heading reveal stays in the background"
echo "# clock: $(date)"
echo "############################################################"

########################################################################
echo ""
echo "===== CELL 0 — routed identity + the GUI opt-in ====="
########################################################################
things helpers status 2>/dev/null | tee "$OUT/00-helpers-status.txt" | sed 's/^/     | /'
things config set ui-enabled true >/dev/null && pass "ui-enabled on" || fail "could not set ui-enabled"

########################################################################
echo ""
echo "===== CELL 1 — seed a synthetic project with three headings ====="
########################################################################
# HX0: heading items inside a NEW project's json payload create real type=2 rows
# — the only headless heading-create path (same seed shape as e2e-write-smoke).
open -g 'things:///json?data=%5B%7B%22type%22%3A%22project%22%2C%22attributes%22%3A%7B%22title%22%3A%22MHR-PROJ%22%2C%22items%22%3A%5B%7B%22type%22%3A%22heading%22%2C%22attributes%22%3A%7B%22title%22%3A%22MHR-H1%22%7D%7D%2C%7B%22type%22%3A%22heading%22%2C%22attributes%22%3A%7B%22title%22%3A%22MHR-H2%22%7D%7D%2C%7B%22type%22%3A%22heading%22%2C%22attributes%22%3A%7B%22title%22%3A%22MHR-H3%22%7D%7D%5D%7D%7D%5D'
sleep 4
PROJ=$(uuid_of "$TAG-PROJ")
H3=$(uuid_of "$TAG-H3")
echo "     heading order: $(heading_order)"
if [ -n "$PROJ" ] && [ -n "$H3" ]; then
  pass "fixtures seeded (project=$PROJ, H3=$H3)"
else
  fail "heading fixtures did not appear"
  exit 1
fi
case "$(heading_order)" in
  "$TAG-H1 $TAG-H2 $TAG-H3 ") pass "seed order is H1 H2 H3";;
  *) fail "unexpected seed order — $(heading_order)"; exit 1;;
esac

########################################################################
echo ""
echo "===== CELL 2 — move H3 to the front, watching the frontmost app ====="
########################################################################
front_finder
FRONT_BEFORE=$(frontmost)
echo "     frontmost before the drive: $FRONT_BEFORE"

SAMPLES="$OUT/frontmost-samples.txt"
: >"$SAMPLES"
# A foreground-owned sampler: it is killed and reaped by this same script, so it
# never outlives the run.
( while :; do frontmost >>"$SAMPLES"; sleep 1; done ) &
POLLER=$!

t0=$(python3 -c 'import time;print(int(time.time()*1000))')
OUT_JSON=$(things project move-heading "$PROJ" "$H3" --first --dangerously-drive-gui --json 2>/dev/null)
CODE=$?
t1=$(python3 -c 'import time;print(int(time.time()*1000))')
kill "$POLLER" 2>/dev/null
wait "$POLLER" 2>/dev/null
printf '%s\n' "$OUT_JSON" >"$OUT/02-move-heading.json"

FRONT_AFTER=$(frontmost)
SAMPLE_COUNT=$(wc -l <"$SAMPLES" | tr -d ' ')
DISTINCT=$(sort -u "$SAMPLES" | tr '\n' ',')
echo "     exit:        $CODE  wall=$((t1 - t0))ms"
echo "     order after: $(heading_order)"
echo "     audit:       $(last_audit)"
echo "     frontmost:   $FRONT_BEFORE -> [$SAMPLE_COUNT samples: $DISTINCT] -> $FRONT_AFTER"

[ "$CODE" -eq 0 ] && pass "the drive exited 0" || { fail "the drive exited $CODE"; echo "     output: $(head -c 900 <<<"$OUT_JSON")"; }
case "$(heading_order)" in
  "$TAG-H3 "*) pass "H3 landed at the front (DB oracle)";;
  *) fail "H3 did not land at the front — $(heading_order)";;
esac
case "$(last_audit)" in
  "ui ok") pass "the audit trail records vector=ui, result=ok";;
  *) fail "audit says '$(last_audit)', expected 'ui ok'";;
esac
[ "$FRONT_BEFORE" = "Finder" ] && pass "Finder was frontmost before the drive" \
  || fail "the precondition failed: $FRONT_BEFORE was frontmost, not Finder"
[ "$FRONT_AFTER" = "Finder" ] && pass "Finder is still frontmost after the drive" \
  || fail "the drive changed the frontmost app: $FRONT_BEFORE -> $FRONT_AFTER"
if [ "$SAMPLE_COUNT" -lt 2 ]; then
  fail "only $SAMPLE_COUNT frontmost sample(s) taken during the drive — inconclusive"
elif [ "$DISTINCT" = "Finder," ]; then
  pass "every one of the $SAMPLE_COUNT samples DURING the drive read Finder"
else
  fail "the frontmost app changed mid-drive: $DISTINCT"
fi

echo ""
if [ "$FAILURES" -eq 0 ]; then
  echo "GREEN — the heading reveal never brought Things forward"
else
  echo "RED — $FAILURES failure(s)"
fi
exit "$FAILURES"
S5_EOF_hreveal
run_section hreveal

# ================================================================
# SECTION ptrgd1 — verbatim from lab/guest/stage5-ptrgd1-text.sh
# ================================================================
cat >"$LAB/s5-ptrgd1.sh" <<'S5_EOF_ptrgd1'
#!/bin/bash
# PTRGD1 TEXT LEG — cells for the identity leg's text compare, run ON THE GUEST
# on a routed golden-v4h clone. NORMAL CLI syntax for every drive; the one
# osascript in here is the NEGATIVE cell's leg probe, generated from the RC's own
# dist so it interrogates exactly the guard the gestures carry.
#
# Usage (through lab/scripts/stage5-rc-run.sh): stage5-ptrgd1-text.sh <node> <app-dir>
set -u
NODE="$1"
APPDIR="$2"
APP="$APPDIR/dist/cli/main.js"
OUT="$HOME/things-lab/out"
mkdir -p "$OUT"
FAILURES=0
TAG="PTX"

things() { "$NODE" "$APP" "$@"; }
fail() { echo "FAIL $*"; FAILURES=$((FAILURES + 1)); }
pass() { echo "ok   $*"; }

db() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
r = c.execute(sys.argv[1]).fetchone()
print('' if r is None else ('' if r[0] is None else r[0]))
" "$1"
}

order() {
  db "SELECT group_concat(title,',') FROM (SELECT title FROM TMArea WHERE title LIKE '$TAG-AREA-%' ORDER BY \"index\")"
}

things config set ui-enabled true >/dev/null
things config set experimental-area-reorder true >/dev/null

echo "===== SEED — 12 synthetic areas, enough sidebar to force a wheel scroll ====="
for n in 01 02 03 04 05 06 07 08 09 10 11 12; do
  things area add "$TAG-AREA-$n" --json >/dev/null 2>&1
done
# Projects under three of them, so the sidebar overflows its viewport and the
# drives must scroll to reach their grab points and their drop boundaries.
for n in 02 06 11; do
  for p in 1 2 3 4 5 6; do
    things project add "$TAG-P$n-$p" --area "$TAG-AREA-$n" --json >/dev/null 2>&1
  done
done
echo "     seeded: $(order)"
osascript -e 'tell application "Things3" to activate' >/dev/null 2>&1; sleep 3

# reorder_cell <name> <area> <flag...> — drive, then read the DB oracle.
reorder_cell() {
  local name="$1" area="$2"; shift 2
  local before after out code t0 t1
  before=$(order)
  t0=$(python3 -c 'import time;print(int(time.time()*1000))')
  out=$(env THINGS_API_TRACE=1 "$NODE" "$APP" area reorder "$area" "$@" \
        --dangerously-drive-gui --verify-timeout 180000 --json 2>/dev/null)
  code=$?
  t1=$(python3 -c 'import time;print(int(time.time()*1000))')
  after=$(order)
  printf '%s\n' "$out" >"$OUT/$name.json"
  echo "--- $name: $area $* ---"
  echo "     before: $before"
  echo "     after:  $after"
  echo "     exit=$code wall=$((t1 - t0))ms"
  echo "     $(head -c 400 <<<"$out")"
  if [ "$code" -eq 0 ] && [ "$before" != "$after" ]; then
    pass "$name — drove and the DB order changed (the text leg passed silently)"
  elif [ "$code" -eq 0 ]; then
    fail "$name — reported ok but the DB order did not change"
  else
    fail "$name — exit $code"
  fi
}

echo ""
echo "===== CELL T1 — top -> bottom (the drive scrolls the whole list) ====="
reorder_cell "t1-top-to-bottom" "$TAG-AREA-01" --last

echo ""
echo "===== CELL T2 — bottom -> top ====="
reorder_cell "t2-bottom-to-top" "$TAG-AREA-12" --first

echo ""
echo "===== CELL T3 — middle -> middle (a short move, mid-list offsets) ====="
reorder_cell "t3-middle" "$TAG-AREA-07" --before "$TAG-AREA-04"

echo ""
echo "===== CELL T4 — middle -> bottom ====="
reorder_cell "t4-middle-to-bottom" "$TAG-AREA-05" --last

echo ""
echo "===== CELL T5 (NEGATIVE) — the text leg FIRES on a wrong expected title ====="
# The probe is generated from the RC's own dist: the SHIPPED guard, asked the
# same question the drag script asks it, with the expected title swapped for one
# the row under the pointer does not carry. Nothing is posted either way — the
# guard returns a sentence, it does not gesture.
"$NODE" -e "
  import('$APPDIR/dist/write/vectors/ui-pointer-guard.js').then(m => {
    process.stdout.write(m.POINTER_GUARD_STANDALONE + '\n' + \`
var ARG = \\\$.NSProcessInfo.processInfo.arguments;
function argv(i){ return ObjC.unwrap(ARG.objectAtIndex(i + 4)) }
var x = Number(argv(0)), y = Number(argv(1)), right = argv(2), wrong = argv(3);
var front = ptrFrontApp();
var chain = front === null ? [] : ptrChainAt(front.pid, x, y);
function legs(title){ return ptrGuard('drag the area row', [{x:x,y:y}], { identity: function(c){
  return ptrTitleMismatch(c, ['AXRow','AXTableRow'], title) } }) }
JSON.stringify({
  point: [x, y],
  chain: ptrChainRoles(chain),
  rowText: ptrChainText(chain, ['AXRow','AXTableRow']),
  sentence_right: legs(right),
  sentence_wrong: legs(wrong),
  ops: PTR_OPS
}, null, 1)
\`);
  });
" > "$HOME/things-lab/textleg.jxa.js"

# A real sidebar row point, read out of the SHIPPED snapshot script.
"$NODE" -e "
  import('$APPDIR/dist/write/vectors/ui-drag.js').then(m => process.stdout.write(
    m.jxaSidebarSnapshotScript(['$TAG-AREA-01','$TAG-AREA-03','$TAG-AREA-12'])));
" > "$HOME/things-lab/snap.jxa.js"
osascript -e 'tell application "Things3" to activate' >/dev/null 2>&1; sleep 2
SNAP=$(osascript -l JavaScript "$HOME/things-lab/snap.jxa.js" 2>/dev/null)
printf '%s\n' "$SNAP" >"$OUT/t5-snapshot.json"
read -r PX PY WANT <<<"$(python3 -c "
import json, sys
try: s = json.loads('''$SNAP''')
except Exception: print(''); sys.exit()
vp = s.get('viewport') or {}
rows = [r for r in s.get('rows', []) if r.get('y') is not None and (r.get('text') or '')]
def visible(r):
    return not vp or (r['y'] >= vp['y'] and r['y'] + r['h'] <= vp['y'] + vp['h'])
for r in sorted(rows, key=lambda r: r['y']):
    segs = [t for t in (r.get('text') or '').split('|') if t.startswith('$TAG-AREA-')]
    if segs and visible(r):
        print('%d %d %s' % (round(r['x'] + r['w'] * 0.7), round(r['y'] + r['h'] / 2), segs[0].rstrip('.')))
        break
")"
if [ -z "${PX:-}" ]; then
  fail "t5 — no visible $TAG area row in the snapshot, cannot site the probe"
else
  echo "     probing at ($PX, $PY); the row there is \"$WANT\""
  osascript -l JavaScript "$HOME/things-lab/textleg.jxa.js" "$PX" "$PY" "$WANT" "$TAG-AREA-NOT-HERE" \
    2>&1 | tee "$OUT/t5-textleg.json"
  RIGHT=$(python3 -c "
import json
d = json.load(open('$OUT/t5-textleg.json'))
print('null' if d.get('sentence_right') is None else d['sentence_right'])
" 2>/dev/null)
  WRONGS=$(python3 -c "
import json
d = json.load(open('$OUT/t5-textleg.json'))
print('null' if d.get('sentence_wrong') is None else d['sentence_wrong'])
" 2>/dev/null)
  [ "$RIGHT" = "null" ] && pass "t5a — the true title passes every leg (no refusal)" \
    || fail "t5a — the true title was refused: $RIGHT"
  case "$WRONGS" in
    *"expected area \"$TAG-AREA-NOT-HERE\" under the pointer, found \"$WANT\""*)
      pass "t5b — the text leg fired and named BOTH titles" ;;
    *) fail "t5b — the text leg did not name both titles: $WRONGS" ;;
  esac
fi

echo ""
echo "===== final area order ====="
order

echo ""
if [ "$FAILURES" -eq 0 ]; then echo "PTRGD1-TEXT GREEN"; else echo "PTRGD1-TEXT RED ($FAILURES)"; fi
exit "$FAILURES"
S5_EOF_ptrgd1
run_section ptrgd1

# ================================================================
# SECTION rc13 — new for v0.20.13
# ================================================================
cat >"$LAB/s5-rc13.sh" <<'S5_EOF_rc13'
#!/bin/bash
# RC13 — the cells the v0.20.13 batch needs that no campaign script already ran.
# Run ON THE GUEST (a routed golden-v6h clone) by stage5-cells-0.20.13.sh.
#
#   R1  routed identity + the versions the record names
#   R2  #768 — `todo move` / `project move` WITH a position: the success path
#   R3  #768 — `project add-heading` WITH a position
#   R4  CHORD3 #748 — `things reorder` takes NAMES (anytime, today, a heading
#       column), and an ambiguous name is refused with nothing moved
#   R5  heading order through the generic `things reorder` verb (by name)
#   R6  ORD-5 #763 — `things undo` of a Today reorder on the bounce route
#   R7  the Repeat drives whose recipe/driver changed (#762 shape manifest,
#       GATE1 raw-AX re-resolve), in EVERY {observer} x {prefill} quadrant:
#       make-repeating, a FREQUENCY-changing reschedule-repeat (to-do and
#       project), and `things undo` of a rule change — each quadrant proven
#       from the drive's own trace, each rule DECODED from the app's plist
#   R8  one op of each vector class through the broker (scripts/build-helpers.sh
#       is deputy-facing), the vector read from the audit trail, plus an
#       `op-result` read-back
#
# NORMAL CLI syntax for every operation under test. The json URL seeds HEADINGS
# only (HX0, the one headless heading-create path), as every heading cell does.
# Every claim is judged by a read-only database oracle, a parsed envelope field,
# a parsed trace record or a parsed audit record — never a grep.
#
# Usage: rc13-cells.sh <node-binary> <app-dir>
set -u
NODE="$1"
APP="$2/dist/cli/main.js"
OUT="$HOME/things-lab/out"
mkdir -p "$OUT"
TRACE_DIR="$HOME/.local/state/things-api/trace"
AUDIT_DIR="$HOME/.local/state/things-api/audit"
DEPUTY_LOG="$HOME/.local/state/things-api/deputy/deputy.log"
FAILURES=0
STEP=0
T="RC13"
export THINGS_API_TRACE=1

BEEP_SENTINEL="$(dirname "$0")/beep-sentinel.sh"
export BEEP_MARKS="$HOME/things-lab/rc13-beep-marks.tsv"
beep() { [ -f "$BEEP_SENTINEL" ] || return 0; bash "$BEEP_SENTINEL" "$@"; }
beep reset; beep mark "rc13 start"

things() { "$NODE" "$APP" "$@"; }
fail() { echo "FAIL $*"; FAILURES=$((FAILURES + 1)); }
pass() { echo "ok   $*"; }
check() { # check <actual> <expected> <what>
  if [ "$1" = "$2" ]; then pass "$3"; else fail "$3 — got '$1', expected '$2'"; fi
}
now_ms() { python3 -c 'import time;print(int(time.time()*1000))'; }

DB_GLOB='~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite'
dbq() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('$DB_GLOB'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
for row in c.execute(sys.argv[1]).fetchall():
    print('|'.join('' if v is None else str(v) for v in row))
" "$1"
}
uuid_of() { dbq "SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 ORDER BY creationDate DESC LIMIT 1" | head -1; }
wait_uuid() {
  local u i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    u=$(uuid_of "$1"); [ -n "$u" ] && { echo "$u"; return 0; }
    sleep 1
  done
  return 1
}
template_of() { dbq "SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1" | head -1; }
# The rule DECODED from the app's own plist: "<frequency> <interval> <type>".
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
# A field of the saved envelope LAST_OUT: jf data placementClass
jf() {
  python3 -c "
import json, sys
try: d = json.loads(sys.stdin.read() or '{}')
except Exception: d = {}
for k in sys.argv[1:]:
    d = d.get(k) if isinstance(d, dict) else None
print('' if d is None else (json.dumps(d) if isinstance(d, (dict, list)) else d))
" "$@" <<<"$LAST_OUT"
}
# The machinery a drive used, from its OWN trace: "<observer><prefill>" as 0/1.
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
print('%d%d' % (obs, pf))
" "$1" 2>/dev/null || echo "??"
}
# The LAST audit record (not an intent, not a compound leg) matching an op name
# or a target uuid: "<op> <vector> <result>". Parsed, never grepped.
audit_last() { # audit_last op <name> | audit_last uuid <uuid>
  python3 - "$AUDIT_DIR" "$1" "$2" <<'PY'
import glob, json, os, sys
d, key, want = sys.argv[1], sys.argv[2], sys.argv[3]
rec = None
for f in sorted(glob.glob(os.path.join(d, '*.jsonl'))):
    for line in open(f, errors='ignore'):
        try: r = json.loads(line)
        except Exception: continue
        if r.get('result') == 'intent' or (r.get('txn') or {}).get('role') == 'leg':
            continue
        if r.get(key) == want:
            rec = r
print('' if rec is None else '%s %s %s' % (rec.get('op'), rec.get('vector'), rec.get('result')))
PY
}

# run_cell <expected-exit> <name> <cli args...> — stdout only (the runtime warns
# on stderr), envelope banked, trace banked. STEP_OBS/STEP_PF ride one call.
STEP_OBS=""
STEP_PF=""
run_cell() {
  local expect="$1" name="$2"; shift 2
  STEP=$((STEP + 1))
  beep mark "[$STEP] $name"
  local t0 t1 out code
  t0=$(now_ms)
  out=$(env ${STEP_OBS:+THINGS_API_AX_OBSERVER=$STEP_OBS} ${STEP_PF:+THINGS_API_PREFILL=$STEP_PF} \
    "$NODE" "$APP" "$@" --json 2>"$OUT/$name.err"); code=$?
  t1=$(now_ms)
  LAST_OUT="$out"; LAST_CODE=$code; LAST_WALL=$((t1 - t0))
  LAST_TRACE=$(ls -t "$TRACE_DIR"/*.jsonl 2>/dev/null | head -1)
  [ -n "$LAST_TRACE" ] && cp "$LAST_TRACE" "$OUT/$name.trace.jsonl" 2>/dev/null
  printf '%s\n' "$out" >"$OUT/$name.json"
  if [ "$code" -ne "$expect" ]; then
    fail "[$STEP] $name — exit $code (expected $expect) wall=${LAST_WALL}ms"
    echo "     output: $(head -c 900 <<<"$out")"
    return 1
  fi
  pass "[$STEP] $name — exit $code wall=${LAST_WALL}ms"
  return 0
}

# Orders the oracles read.
root_order() { dbq "SELECT title FROM TMTask WHERE project='$1' AND heading IS NULL AND type=0 AND trashed=0 AND status=0 ORDER BY \"index\"" | tr '\n' ' '; }
area_projects() { dbq "SELECT title FROM TMTask WHERE area='$1' AND type=1 AND trashed=0 AND status=0 AND start=1 ORDER BY \"index\"" | tr '\n' ' '; }
heading_order() { dbq "SELECT title FROM TMTask WHERE project='$1' AND type=2 AND trashed=0 AND status=0 ORDER BY \"index\"" | tr '\n' ' '; }
heading_kids() { dbq "SELECT title FROM TMTask WHERE heading='$1' AND type=0 AND trashed=0 AND status=0 ORDER BY \"index\"" | tr '\n' ' '; }
anytime_mine() {
  dbq "SELECT title FROM TMTask WHERE type=0 AND trashed=0 AND status=0 AND project IS NULL
       AND area IS NULL AND heading IS NULL AND start=1 AND startDate IS NULL
       AND rt1_recurrenceRule IS NULL AND title LIKE '$1%' ORDER BY \"index\"" | tr '\n' ' '
}
TODAY_PK=$(python3 -c 'import datetime as d;t=d.date.today();print(t.year<<16|t.month<<12|t.day<<7)')
today_column() {
  dbq "SELECT title FROM TMTask WHERE trashed=0 AND status=0 AND type IN (0,1)
       AND rt1_recurrenceRule IS NULL AND startDate IS NOT NULL AND startDate<=$TODAY_PK
       AND start IN (1,2) AND NOT (startBucket=1 AND startDate=$TODAY_PK)
       ORDER BY startBucket, COALESCE(todayIndexReferenceDate,startDate,deadline) DESC, todayIndex, uuid" | tr '\n' ' '
}
# Keep only the words of a column that start with a prefix (fixture-relative order).
only() { tr ' ' '\n' <<<"$2" | grep "^$1" | tr '\n' ' '; }
# HX0 fixture: a project with three headings, one child to-do under each.
seed_hproj() {
  local P="$1" js enc
  js='[{"type":"project","attributes":{"title":"'"$P"'","items":[{"type":"heading","attributes":{"title":"'"$P"'-H1"}},{"type":"to-do","attributes":{"title":"'"$P"'-H1-C"}},{"type":"heading","attributes":{"title":"'"$P"'-H2"}},{"type":"to-do","attributes":{"title":"'"$P"'-H2-C"}},{"type":"heading","attributes":{"title":"'"$P"'-H3"}},{"type":"to-do","attributes":{"title":"'"$P"'-H3-C"}}]}}]'
  enc=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$js")
  open -g "things:///json?data=$enc"
  wait_uuid "$P-H3-C" >/dev/null && wait_uuid "$P" >/dev/null
}
dismiss_any() { things rescue dismiss --dangerously-dismiss-dialog --json >/dev/null 2>&1; true; }
# want <R-block> — true unless RC13_CELLS is set and does not name the block.
want() {
  [ -z "${RC13_CELLS:-}" ] && return 0
  case " $RC13_CELLS " in *" $1 "*) return 0 ;; *) echo "     ($1 skipped: RC13_CELLS='$RC13_CELLS')"; return 1 ;; esac
}

LOG_MARK=$(wc -l <"$DEPUTY_LOG" 2>/dev/null | tr -d ' ')

echo "############################################################"
echo "# RC13 — the v0.20.13 batch's own cells, routed guest"
echo "# clock: $(date)"
echo "############################################################"

########################################################################
echo ""
echo "===== R1 — routed identity + the versions this run certifies ====="
########################################################################
things helpers status --json >"$OUT/r1-helpers-status.json" 2>/dev/null
ROUTED=$(python3 -c "
import json
d = json.load(open('$OUT/r1-helpers-status.json'))['data']
hello = d['deputy']['hello'] or {}
auto = hello.get('automation') or {}
print(d['mode'], d['deputy']['running'], auto.get('things'), hello.get('axTrusted'), auto.get('systemEvents'))
" 2>/dev/null)
check "$ROUTED" "true True granted True granted" "routed through the deputy with the GUI tier (mode/running/things/ax/system-events)"
HVER=$(python3 -c "
import json
d = json.load(open('$OUT/r1-helpers-status.json'))['data']
hello = d['deputy']['hello'] or {}
print('%s (deputy %s)' % (d.get('installedVersion'), hello.get('deputyVersion')))
" 2>/dev/null)
echo "     VERSIONS: Things $(defaults read /Applications/Things3.app/Contents/Info CFBundleShortVersionString) ($(defaults read /Applications/Things3.app/Contents/Info CFBundleVersion)) | macOS $(sw_vers -productVersion) ($(sw_vers -buildVersion)) | helpers $HVER | package $("$NODE" "$APP" --version 2>/dev/null)"
things config set ui-enabled true >/dev/null && pass "ui-enabled on" || fail "could not set ui-enabled"
things config set bounce-enabled true >/dev/null && pass "bounce-enabled on" || fail "could not set bounce-enabled"
things config set experimental-area-reorder true >/dev/null && pass "experimental-area-reorder on" || fail "could not set experimental-area-reorder"

########################################################################
echo ""
echo "===== R2 — #768: a move WITH a position lands it and says so ====="
########################################################################
if want R2; then
things project add "$T-MP" --todo "$T-MP-C1" --todo "$T-MP-C2" --todo "$T-MP-C3" --json >/dev/null 2>&1
MP=$(wait_uuid "$T-MP")
things todo add "$T-MV1" --when anytime --json >/dev/null 2>&1
things todo add "$T-MV2" --when anytime --json >/dev/null 2>&1
MV1=$(wait_uuid "$T-MV1"); MV2=$(wait_uuid "$T-MV2"); C2=$(uuid_of "$T-MP-C2")
echo "     project root before: $(root_order "$MP")"
run_cell 0 "r2a-todo-move-first" todo move "$MV1" --to-project "$MP" --first
check "$(jf data placementClass)" "guaranteed" "r2a the envelope states placementClass=guaranteed"
echo "     project root after:  $(root_order "$MP")"
case "$(root_order "$MP")" in "$T-MV1 "*) pass "r2a $T-MV1 is FIRST among the project's root to-dos";; *) fail "r2a order $(root_order "$MP")";; esac
run_cell 0 "r2b-todo-move-after" todo move "$MV2" --to-project "$MP" --after "$C2"
check "$(jf data placementClass)" "guaranteed" "r2b the envelope states placementClass=guaranteed"
echo "     project root after:  $(root_order "$MP")"
check "$(root_order "$MP")" "$T-MV1 $T-MP-C1 $T-MP-C2 $T-MV2 $T-MP-C3 " "r2b $T-MV2 sits immediately after C2 (whole root order)"

things area add "$T-PA" --json >/dev/null 2>&1
PA=$(dbq "SELECT uuid FROM TMArea WHERE title='$T-PA'" | head -1)
for n in 1 2 3; do things project add "$T-PA-P$n" --area "$T-PA" --json >/dev/null 2>&1; done
things project add "$T-PX" --json >/dev/null 2>&1
things project add "$T-PY" --json >/dev/null 2>&1
wait_uuid "$T-PA-P3" >/dev/null; PX=$(wait_uuid "$T-PX"); PY=$(wait_uuid "$T-PY"); P2=$(uuid_of "$T-PA-P2")
echo "     area projects before: $(area_projects "$PA")"
run_cell 0 "r2c-project-move-first" project move "$PX" --to-area "$PA" --first
check "$(jf data placementClass)" "guaranteed" "r2c the envelope states placementClass=guaranteed"
echo "     area projects after:  $(area_projects "$PA")"
case "$(area_projects "$PA")" in "$T-PX "*) pass "r2c $T-PX is FIRST among the area's projects";; *) fail "r2c order $(area_projects "$PA")";; esac
BEFORE=$(area_projects "$PA")
run_cell 0 "r2d-project-move-before" project move "$PY" --to-area "$PA" --before "$P2"
check "$(jf data placementClass)" "guaranteed" "r2d the envelope states placementClass=guaranteed"
echo "     area projects after:  $(area_projects "$PA")"
WANT=$(python3 -c "
import sys
b = sys.argv[1].split(); k = b.index(sys.argv[2])
print(' '.join(b[:k] + [sys.argv[3]] + b[k:]) + ' ')" "$BEFORE" "$T-PA-P2" "$T-PY")
check "$(area_projects "$PA")" "$WANT" "r2d $T-PY sits immediately before P2 (whole area order)"

fi

########################################################################
echo ""
echo "===== R3 — #768: add-heading WITH a position ====="
########################################################################
if want R3; then
seed_hproj "$T-AH"
AH=$(uuid_of "$T-AH")
echo "     headings before: $(heading_order "$AH")"
# The placement is a GUI drive (the move-heading chords), so it takes the
# acknowledgement; with it, the heading is created AND lands, exit 0.
run_cell 0 "r3a-add-heading-first" project add-heading "$AH" "$T-AH-NEW1" --first --dangerously-drive-gui
echo "     headings after:  $(heading_order "$AH")"
check "$(heading_order "$AH")" "$T-AH-NEW1 $T-AH-H1 $T-AH-H2 $T-AH-H3 " "r3a the new heading is FIRST (whole heading order)"
check "$(jf data uuid)" "$(uuid_of "$T-AH-NEW1")" "r3a the envelope names the created heading's uuid"
dismiss_any
run_cell 0 "r3b-add-heading-after" project add-heading "$AH" "$T-AH-NEW2" --after-heading "$T-AH-H1" --dangerously-drive-gui
echo "     headings after:  $(heading_order "$AH")"
check "$(heading_order "$AH")" "$T-AH-NEW1 $T-AH-H1 $T-AH-NEW2 $T-AH-H2 $T-AH-H3 " "r3b the new heading sits right after H1"
dismiss_any
# WITHOUT the acknowledgement: refused BEFORE the create — nothing is created,
# and the refusal is the one `project move-heading` gives for the same cause.
heading_count() { dbq "SELECT count(*) FROM TMTask WHERE project='$1' AND type=2 AND trashed=0"; }
# refusal_of — "<exit> <code> <remediation>" of the saved envelope, parsed.
refusal_of() { echo "$LAST_CODE $(jf error code) $(jf error remediation)"; }
HC0=$(heading_count "$AH"); ORDER0=$(heading_order "$AH")
run_cell 4 "r3c-add-heading-no-ack" project add-heading "$AH" "$T-AH-NOACK" --first
R3C=$(refusal_of)
check "$(jf error code)" "blocked:H-UI-DRIVE" "r3c refused with blocked:H-UI-DRIVE"
check "$(heading_count "$AH")" "$HC0" "r3c the project's heading count is unchanged"
check "$(dbq "SELECT count(*) FROM TMTask WHERE title='$T-AH-NOACK'")" "0" "r3c no row titled $T-AH-NOACK exists, trashed or not"
check "$(heading_order "$AH")" "$ORDER0" "r3c the heading order is unchanged"
run_cell 4 "r3c-control-move-heading-no-ack" project move-heading "$AH" "$T-AH-H3" --first
check "$R3C" "$(refusal_of)" "r3c the refusal (exit, code, remediation) is move-heading's own"
# ui-enabled OFF, acknowledgement given: the same — refused before the create,
# with move-heading's own refusal for that cause.
things config set ui-enabled false >/dev/null
run_cell 6 "r3d-add-heading-ui-off" project add-heading "$AH" "$T-AH-UIOFF" --first --dangerously-drive-gui
R3D=$(refusal_of)
check "$(heading_count "$AH")" "$HC0" "r3d the project's heading count is unchanged"
check "$(dbq "SELECT count(*) FROM TMTask WHERE title='$T-AH-UIOFF'")" "0" "r3d no row titled $T-AH-UIOFF exists, trashed or not"
run_cell 6 "r3d-control-move-heading-ui-off" project move-heading "$AH" "$T-AH-H3" --first --dangerously-drive-gui
check "$R3D" "$(refusal_of)" "r3d the refusal (exit, code, remediation) is move-heading's own"
things config set ui-enabled true >/dev/null
# WITHOUT a position nothing changes: no acknowledgement needed, appended last.
run_cell 0 "r3e-add-heading-no-position" project add-heading "$AH" "$T-AH-LAST"
check "$(heading_order "$AH")" "$ORDER0$T-AH-LAST " "r3e appended at the end, no acknowledgement needed"
dismiss_any

fi

########################################################################
echo ""
echo "===== R4 — CHORD3 #748: reorder by NAME ====="
########################################################################
if want R4; then
things todo add "$T-N1" "$T-N2" "$T-N3" "$T-N4" --when anytime --json >/dev/null 2>&1
wait_uuid "$T-N4" >/dev/null
B=$(anytime_mine "$T-N")
echo "     $T-N column before: $B"
# Two named movees, by title, to the front of the loose Anytime list (chord route).
run_cell 0 "r4a-names-anytime-start" reorder "$T-N1" "$T-N2" --in anytime --start
check "$(jf data placement vector)" "ui" "r4a ran on the arrow-chord vector"
check "$(anytime_mine "$T-N")" "$T-N1 $T-N2 $(only "$T-N" "$B" | tr ' ' '\n' | grep -v "^$T-N1\$" | grep -v "^$T-N2\$" | tr '\n' ' ')" "r4a the named block leads the fixture column in argument order"
# An ANCHOR by name too.
run_cell 0 "r4b-name-anchor-before" reorder "$T-N4" --before "$T-N1" --in anytime
case "$(anytime_mine "$T-N")" in "$T-N4 $T-N1 $T-N2 "*) pass "r4b $T-N4 landed right before $T-N1 (anchor by name)";; *) fail "r4b order $(anytime_mine "$T-N")";; esac
# A name that matches two open to-dos is REFUSED, nothing moved.
things todo add "$T-DUP" --when anytime --json >/dev/null 2>&1
things todo add "$T-DUP" --when anytime --json >/dev/null 2>&1
sleep 2
DUPS=$(dbq "SELECT uuid FROM TMTask WHERE title='$T-DUP' AND trashed=0" | tr '\n' ' ')
B=$(anytime_mine "$T-")
STEP=$((STEP + 1))
LAST_OUT=$(things reorder "$T-DUP" --in anytime --start --json 2>/dev/null); LAST_CODE=$?
printf '%s\n' "$LAST_OUT" >"$OUT/r4c-ambiguous.json"
echo "     exit=$LAST_CODE  message: $(jf error message | head -c 400)"
[ "$LAST_CODE" -ne 0 ] && pass "[$STEP] r4c an ambiguous name is refused (exit $LAST_CODE)" || fail "[$STEP] r4c an ambiguous name was ACCEPTED"
MSG=$(jf error message)
# The candidate list prints each match as a short ref (the uuid's first 8 chars).
NAMED=0; for u in $DUPS; do p=$(cut -c1-8 <<<"$u"); case "$MSG" in *"[$p]"*) NAMED=$((NAMED + 1));; esac; done
check "$NAMED" "2" "r4c the refusal lists both matches by their own refs"
check "$(anytime_mine "$T-")" "$B" "r4c nothing moved"
# Today, by name (chord route, one entry cohort).
things todo add "$T-TN1" "$T-TN2" "$T-TN3" --when today --json >/dev/null 2>&1
wait_uuid "$T-TN3" >/dev/null
run_cell 0 "r4d-name-today" reorder "$T-TN3" --in today --after "$T-TN1"
check "$(jf data placement vector)" "ui" "r4d ran on the arrow-chord vector"
case "$(only "$T-TN" "$(today_column)")" in *"$T-TN1 $T-TN3 "*) pass "r4d $T-TN3 landed right after $T-TN1 in Today";; *) fail "r4d today order $(only "$T-TN" "$(today_column)")";; esac
# A heading column, the heading itself named by title in --in (ORD-5 bounce shape).
things project add "$T-RH" --json >/dev/null 2>&1
wait_uuid "$T-RH" >/dev/null
things project add-heading "$T-RH" "$T-RH-H" --json >/dev/null 2>&1
for n in 1 2 3; do things todo add "$T-RH-c$n" --project "$T-RH" --heading "$T-RH-H" --json >/dev/null 2>&1; done
RHH=$(dbq "SELECT uuid FROM TMTask WHERE title='$T-RH-H' AND type=2 AND trashed=0 LIMIT 1" | head -1)
echo "     heading column before: $(heading_kids "$RHH")"
run_cell 0 "r4e-name-heading-column" reorder "$T-RH-c3" "$T-RH-c1" --in "$T-RH-H" --start
echo "     heading column after:  $(heading_kids "$RHH")"
case "$(heading_kids "$RHH")" in "$T-RH-c3 $T-RH-c1 "*) pass "r4e the named block leads the heading's column";; *) fail "r4e order $(heading_kids "$RHH")";; esac

fi

########################################################################
echo ""
echo "===== R5 — heading order through the generic reorder verb, by name ====="
########################################################################
if want R5; then
seed_hproj "$T-HR"
HR=$(uuid_of "$T-HR")
echo "     headings before: $(heading_order "$HR")"
run_cell 0 "r5a-reorder-heading-start" reorder "$T-HR-H3" --start --dangerously-drive-gui
check "$(heading_order "$HR")" "$T-HR-H3 $T-HR-H1 $T-HR-H2 " "r5a H3 is first (whole heading order)"
run_cell 0 "r5b-reorder-heading-after" reorder "$T-HR-H1" --after "$T-HR-H2" --dangerously-drive-gui
check "$(heading_order "$HR")" "$T-HR-H3 $T-HR-H2 $T-HR-H1 " "r5b H1 sits right after H2"
check "$(dbq "SELECT h.title FROM TMTask c JOIN TMTask h ON h.uuid=c.heading WHERE c.title='$T-HR-H3-C' AND c.trashed=0")" "$T-HR-H3" "r5 the moved heading's to-do followed it"

fi

########################################################################
echo ""
echo "===== R6 — ORD-5: undo of a Today reorder on the BOUNCE route ====="
########################################################################
if want R6; then
things todo add "$T-U1" "$T-U2" "$T-U3" --when today --json >/dev/null 2>&1
wait_uuid "$T-U3" >/dev/null
things config set ui-enabled false >/dev/null
# Every Today row's ordering columns + modification date — so a row that moves in
# the column without being named can be told apart from an oracle tie-break.
today_rows() {
  dbq "SELECT title, uuid, startBucket, COALESCE(todayIndexReferenceDate,startDate,deadline), todayIndex, COALESCE(userModificationDate,'') FROM TMTask
       WHERE trashed=0 AND status=0 AND type IN (0,1) AND rt1_recurrenceRule IS NULL
       AND startDate IS NOT NULL AND startDate<=$TODAY_PK AND start IN (1,2)
       ORDER BY startBucket, COALESCE(todayIndexReferenceDate,startDate,deadline) DESC, todayIndex, uuid"
}
today_rows >"$OUT/r6-rows-0-before.txt"
FULL_BEFORE=$(today_column); MINE_BEFORE=$(only "$T-U" "$FULL_BEFORE")
echo "     fixtures before: $MINE_BEFORE"
LASTU=$(awk '{print $NF}' <<<"$MINE_BEFORE")
run_cell 0 "r6a-today-bounce" reorder "$LASTU" --in today --start
check "$(jf data placement vector)" "url-scheme" "r6a ran on the bounce (url-scheme) route"
TOKEN=$(jf data placement undoToken)
today_rows >"$OUT/r6-rows-1-after-move.txt"
echo "     fixtures after the move: $(only "$T-U" "$(today_column)")   undo token: $TOKEN"
case "$(only "$T-U" "$(today_column)")" in "$LASTU "*) pass "r6a $LASTU moved to the front of the fixtures";; *) fail "r6a did not move";; esac
if [ -z "$TOKEN" ]; then
  fail "r6b no undo token on the bounce reorder"
else
  run_cell 0 "r6b-undo-today-bounce" undo --txn "$TOKEN"
  today_rows >"$OUT/r6-rows-2-after-undo.txt"
  echo "     rows whose ordering columns or modification date changed across move + undo (not named by the reorder):"
  python3 - "$OUT/r6-rows-0-before.txt" "$OUT/r6-rows-1-after-move.txt" "$OUT/r6-rows-2-after-undo.txt" "$T-U" <<'PY2'
import sys
def load(p):
    return {l.split('|')[1]: l.rstrip('\n') for l in open(p) if '|' in l}
a, b, c, tag = load(sys.argv[1]), load(sys.argv[2]), load(sys.argv[3]), sys.argv[4]
for u in a:
    if a[u].startswith(tag):
        continue
    if a[u] != b.get(u) or a[u] != c.get(u):
        print('       ' + a[u]); print('    -> ' + str(b.get(u))); print('    -> ' + str(c.get(u)))
PY2
  check "$(only "$T-U" "$(today_column)")" "$MINE_BEFORE" "r6b the undo restored the fixtures' Today order"
  FULL_AFTER=$(today_column)
  [ "$FULL_AFTER" = "$FULL_BEFORE" ] && echo "     (the WHOLE Today column is back to its pre-move order too)" \
    || { echo "     (whole column differs outside the fixtures — recorded, not asserted:)"; echo "       before: $FULL_BEFORE"; echo "       after:  $FULL_AFTER"; }
fi
things config set ui-enabled true >/dev/null

fi

########################################################################
echo ""
echo "===== R7 — the Repeat drives, every optional-machinery quadrant ====="
########################################################################
if want R7; then
# mr_cell <obs> <pf> <q> <seed-when-or-empty> <freq1> <n1> <freq2> <n2> <freq3> <n3> <undo yes|no>
# make-repeating (freq1) -> reschedule (freq2, a FREQUENCY change) -> reschedule
# (freq3) [-> undo of the last change]; then one PROJECT: make-repeating
# weekly 1 -> reschedule to daily 2 (a frequency change through the repeat bar).
quad_check() { # quad_check <name> <obs> <pf> <exact yes|no>
  local m; m=$(machinery_of "$OUT/$1.trace.jsonl")
  local want_o want_p
  want_o=$([ "$2" = "0" ] && echo 0 || echo 1); want_p=$([ "$3" = "0" ] && echo 0 || echo 1)
  if [ "$4" = "yes" ]; then
    check "$m" "$want_o$want_p" "$1 — its own trace shows observer/prefill = $want_o$want_p"
  elif { [ "$2" = "0" ] && [ "${m:0:1}" = "1" ]; } || { [ "$3" = "0" ] && [ "${m:1:1}" = "1" ]; }; then
    fail "$1 — machinery switched off but present in its trace ($m)"
  else
    pass "$1 — no switched-off machinery in its trace ($m)"
  fi
}
mr_cell() {
  local obs="$1" pf="$2" q="$3" when="$4" f1="$5" n1="$6" f2="$7" n2="$8" f3="$9" n3="${10}" undo="${11}"
  local title="$T-$q-TD" seed tmpl tok pj pt
  echo "  -- quadrant $q (observer=${obs:-on} prefill=${pf:-on})"
  if [ -n "$when" ]; then things todo add "$title" --when "$when" --json >/dev/null 2>&1
  else things todo add "$title" --json >/dev/null 2>&1; fi
  seed=$(wait_uuid "$title")
  STEP_OBS="$obs" STEP_PF="$pf"
  run_cell 0 "r7-$q-make" todo make-repeating "$seed" --frequency "$f1" --interval "$n1" --dangerously-drive-gui
  quad_check "r7-$q-make" "$obs" "$pf" yes
  tmpl=$(template_of "$title")
  check "$(rule_of "${tmpl:-none}")" "$f1 $n1 fixed" "r7-$q make-repeating landed $f1 every $n1 (decoded)"
  run_cell 0 "r7-$q-resched1" todo reschedule-repeat "${tmpl:-none}" --frequency "$f2" --interval "$n2" --dangerously-drive-gui
  quad_check "r7-$q-resched1" "$obs" "$pf" no
  check "$(rule_of "${tmpl:-none}")" "$f2 $n2 fixed" "r7-$q reschedule $f1 -> $f2 every $n2 (decoded, same template)"
  run_cell 0 "r7-$q-resched2" todo reschedule-repeat "${tmpl:-none}" --frequency "$f3" --interval "$n3" --dangerously-drive-gui
  tok=$(jf data undoToken)
  quad_check "r7-$q-resched2" "$obs" "$pf" no
  check "$(rule_of "${tmpl:-none}")" "$f3 $n3 fixed" "r7-$q reschedule $f2 -> $f3 every $n3 (decoded, same template)"
  if [ "$undo" = "yes" ]; then
    if [ -z "$tok" ]; then fail "r7-$q no undo token on the reschedule"; else
      run_cell 0 "r7-$q-undo" undo --txn "$tok"
      check "$(rule_of "${tmpl:-none}")" "$f2 $n2 fixed" "r7-$q undo re-drove the dialog back to $f2 every $n2"
    fi
  fi
  # the project repeat bar, across a frequency change
  things area add "$T-$q-AREA" --json >/dev/null 2>&1
  things project add "$T-$q-PJ" --area "$T-$q-AREA" --when 2026-07-10 --todo "$T-$q-PJ-C" --json >/dev/null 2>&1
  pj=$(wait_uuid "$T-$q-PJ")
  run_cell 0 "r7-$q-pj-make" project make-repeating "${pj:-none}" --frequency weekly --interval 1 --dangerously-drive-gui
  pt=$(dbq "SELECT uuid FROM TMTask WHERE title='$T-$q-PJ' AND type=1 AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1" | head -1)
  check "$(rule_of "${pt:-none}")" "weekly 1 fixed" "r7-$q project make-repeating landed weekly every 1"
  run_cell 0 "r7-$q-pj-resched" project reschedule-repeat "${pt:-none}" --frequency daily --interval 2 --dangerously-drive-gui
  quad_check "r7-$q-pj-resched" "$obs" "$pf" no
  check "$(rule_of "${pt:-none}")" "daily 2 fixed" "r7-$q project reschedule weekly -> daily every 2 (decoded, same template)"
  STEP_OBS="" STEP_PF=""
  dismiss_any
}
mr_cell ""  ""  q1 2026-07-10 weekly 1  daily 2   weekly 1  yes
mr_cell ""  0   q2 2026-07-10 monthly 1 weekly 2  daily 1   no
mr_cell 0   ""  q3 ""         daily 1   weekly 1  monthly 1 no
mr_cell 0   0   q4 2026-07-12 monthly 1 daily 3   weekly 2  yes

fi

########################################################################
echo ""
echo "===== R8 — one op of each vector class through the broker ====="
########################################################################
if want R8; then
run_cell 0 "r8a-url-scheme-add" todo add "$T-VEC" --when 2026-07-10 --reminder 09:00 --op-id rc-0_20_13-1
VU=$(wait_uuid "$T-VEC")
check "$(audit_last uuid "${VU:-none}" | awk '{print $2}')" "url-scheme" "r8a the audit trail records vector=url-scheme for the add"
STEP=$((STEP + 1))
LAST_OUT=$(things op-result rc-0_20_13-1 --json 2>/dev/null); LAST_CODE=$?
printf '%s\n' "$LAST_OUT" >"$OUT/r8a-op-result.json"
check "$LAST_CODE/$(jf ok)" "0/True" "[$STEP] r8a op-result replays the recorded outcome (exit 0, ok)"
run_cell 0 "r8b-shortcuts-clear-reminder" todo clear-reminder "${VU:-none}"
check "$(dbq "SELECT coalesce(reminderTime,'none') FROM TMTask WHERE uuid='${VU:-none}'")" "none" "r8b the reminder is cleared (DB)"
check "$(audit_last uuid "${VU:-none}" | awk '{print $2}')" "shortcuts" "r8b the audit trail records vector=shortcuts"
run_cell 0 "r8c-applescript-tag-add" tag add "$T-tag"
check "$(audit_last op tag.add | awk '{print $2}')" "applescript" "r8c the audit trail records vector=applescript for tag.add"
run_cell 0 "r8d-applescript-delete" todo delete "${VU:-none}"
check "$(dbq "SELECT trashed FROM TMTask WHERE uuid='${VU:-none}'")" "1" "r8d the to-do is in the Trash (DB)"
check "$(audit_last op todo.delete | awk '{print $2}')" "applescript" "r8d the audit trail records vector=applescript for todo.delete"
check "$(audit_last op todo.make-repeating | awk '{print $2}')" "ui" "r8e (ui) the audit trail records vector=ui for the make-repeating drives above"

fi

########################################################################
echo ""
echo "===== the broker's verdict + beeps ====="
########################################################################
DENIED=$(tail -n "+$((${LOG_MARK:-0} + 1))" "$DEPUTY_LOG" 2>/dev/null | grep -c 'rejected-script' || true)
check "${DENIED:-0}" "0" "the deputy refused no script in this section"
beep mark "rc13 end"
if ! beep assert --name "rc13" --json "$HOME/things-lab/rc13-beeps.json"; then
  fail "alert beep(s) in the RC13 section"
fi

echo ""
if [ "$FAILURES" -eq 0 ]; then echo "RC13 GREEN — $STEP cells"; else echo "RC13 RED — $FAILURES failure(s) in $STEP cells"; fi
exit "$FAILURES"
S5_EOF_rc13
run_section rc13

# ================================================================
# SECTION uifix1 — verbatim from lab/guest/uifix1-cells.sh
# ================================================================
cat >"$LAB/s5-uifix1.sh" <<'S5_EOF_uifix1'
#!/bin/bash
# UIFIX1 — certification cells for the four GUI-driven verbs GV6 §5.3 found
# refusing on every version (docs/lab/uifix1-repeat-bar-and-picker.md). Run ON
# THE GUEST by lab/scripts/stage5-rc-run.sh: a ROUTED clone (golden-v6h for
# Things 3.25, -v5h for 3.24), NORMAL CLI syntax, read-only DB oracles. The one
# hand-built things:/// URL is FIXTURE management (heading seeds, as the e2e
# does); no operation under test is ever driven by anything but the CLI.
#
# For each optional-machinery quadrant {observer on/off} x {prefill on/off}
# (DEFAULTS3), REPS times:
#   T  todo pause-repeat then resume-repeat BACK TO BACK (the toggle-title lag)
#   P  project pause-repeat, resume-repeat, reschedule-repeat (the repeat bar)
#   M  project move-heading-to-project into a destination whose title is a
#      prefix of another project's (the Move… picker + its dialog guard)
# Every verb is checked against the database, timed, and its quadrant read
# back out of its own trace (a switch is only one reason machinery is absent).
#
# Usage: uifix1-cells.sh <node-binary> <app-dir>
set -u
NODE="$1"
APP="$2/dist/cli/main.js"
OUT="$HOME/things-lab/out"
mkdir -p "$OUT"
FAILURES=0
STEP=0
REPS="${UIFIX1_REPS:-3}"
TRACE_DIR="$HOME/.local/state/things-api/trace"
DEPUTY_LOG="$HOME/.local/state/things-api/deputy/deputy.log"
LATENCY="$OUT/latency.tsv"
: >"$LATENCY"
export THINGS_API_TRACE=1

BEEP_SENTINEL="$(dirname "$0")/beep-sentinel.sh"
export BEEP_MARKS="$HOME/things-lab/uifix1-beep-marks.tsv"
beep() {
  [ -f "$BEEP_SENTINEL" ] || return 0
  bash "$BEEP_SENTINEL" "$@"
}
beep reset
beep mark "uifix1 start"

things() { "$NODE" "$APP" "$@"; }
pass() { echo "ok   $*"; }
fail() {
  echo "FAIL $*"
  FAILURES=$((FAILURES + 1))
}
now_ms() { python3 -c 'import time;print(int(time.time()*1000))'; }
newest_trace() { ls -t "$TRACE_DIR"/*.jsonl 2>/dev/null | head -1; }
db() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
for row in c.execute(sys.argv[1]).fetchall():
    print('|'.join('' if v is None else str(v) for v in row))
" "$1"
}
uuid_of() { db "SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 ORDER BY creationDate DESC LIMIT 1"; }
wait_uuid() {
  local u i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    u=$(uuid_of "$1")
    [ -n "$u" ] && { echo "$u"; return 0; }
    sleep 1
  done
  return 1
}
paused_of() { db "SELECT rt1_instanceCreationPaused FROM TMTask WHERE uuid='$1'"; }
rule_of() { db "SELECT hex(rt1_recurrenceRule) FROM TMTask WHERE uuid='$1' AND trashed=0"; }

# drive <name> <obs> <pf> <args...> — one CLI call in the given quadrant; exit
# code in $LAST_CODE, wall time recorded; the trace is kept beside the output.
drive() {
  local name="$1" obs="$2" pf="$3"
  shift 3
  local t0 t1 tr
  STEP=$((STEP + 1))
  beep mark "[$STEP] $name"
  t0=$(now_ms)
  env ${obs:+THINGS_API_AX_OBSERVER=$obs} ${pf:+THINGS_API_PREFILL=$pf} \
    "$NODE" "$APP" "$@" --dangerously-drive-gui --json >"$OUT/$name.json" 2>"$OUT/$name.err"
  LAST_CODE=$?
  t1=$(now_ms)
  LAST_WALL=$((t1 - t0))
  tr=$(newest_trace)
  [ -n "$tr" ] && cp "$tr" "$OUT/$name.trace.jsonl" 2>/dev/null
  printf '%s\t%s\t%s\n' "$name" "$LAST_CODE" "$LAST_WALL" >>"$LATENCY"
  if [ "$LAST_CODE" -ne 0 ]; then
    python3 -c "import json,sys
try:
  d=json.load(open(sys.argv[1])); e=d.get('error') or {}; print('     | '+(e.get('code') or '')+' — '+(e.get('message') or '')[:700])
except Exception: print('     | (unparseable)')" "$OUT/$name.json"
  fi
}
# The machinery the drive actually used, read from its own trace: "<observer><prefill>".
machinery() {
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
print('%d%d' % (obs, pf))
" "$OUT/$1.trace.jsonl" 2>/dev/null || echo "??"
}
# A switched-OFF machine must be absent from the trace; a switched-ON one is
# reported (not every verb exercises either — only the Repeat dialog does both).
check_quadrant() {
  local name="$1" obs="$2" pf="$3" m
  m=$(machinery "$name")
  if { [ "$obs" = "0" ] && [ "${m:0:1}" = "1" ]; } || { [ "$pf" = "0" ] && [ "${m:1:1}" = "1" ]; }; then
    fail "[$name] machinery switched off but present in the trace (observer/prefill = $m)"
  else
    echo "     [$name] trace machinery observer/prefill = $m"
  fi
}
expect() { # expect <actual> <expected> <what>
  if [ "$1" = "$2" ]; then pass "$3"; else fail "$3 — got '$1', expected '$2'"; fi
}

echo "############################################################"
echo "# UIFIX1 cells — Things $(defaults read /Applications/Things3.app/Contents/Info CFBundleShortVersionString) ($(defaults read /Applications/Things3.app/Contents/Info CFBundleVersion))"
echo "# clock: $(date)   reps per quadrant: $REPS"
echo "############################################################"
things config set ui-enabled true >/dev/null && pass "ui-enabled on" || fail "could not switch ui-enabled on"
things helpers status --json >"$OUT/helpers-status.json" 2>/dev/null
ROUTED=$(python3 -c "
import json
d = json.load(open('$OUT/helpers-status.json'))['data']
hello = d['deputy']['hello'] or {}
auto = hello.get('automation') or {}
print(d['mode'], d['deputy']['running'], auto.get('things'), hello.get('axTrusted'), auto.get('systemEvents'))
" 2>/dev/null)
expect "$ROUTED" "true True granted True granted" "routed through the deputy with the GUI tier (mode/running/things/ax/system-events)"
LOG_MARK=$(wc -l <"$DEPUTY_LOG" 2>/dev/null | tr -d ' ')

Q=0
for OBS in "" 0; do
  for PF in "" 0; do
    Q=$((Q + 1))
    QN="q$Q-o${OBS:-on}-p${PF:-on}"
    echo ""
    echo "===== quadrant $QN (observer=${OBS:-on} prefill=${PF:-on}) ====="
    # ---- fixtures for this quadrant
    TAG="UFX1-$Q"
    things todo add "$TAG-TD" --when 2026-07-10 --json >/dev/null
    TD=$(wait_uuid "$TAG-TD")
    things todo make-repeating "$TD" --frequency weekly --interval 1 --dangerously-drive-gui --json >/dev/null
    TT=$(db "SELECT uuid FROM TMTask WHERE title='$TAG-TD' AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1")
    things area add "$TAG-AREA" --json >/dev/null
    things project add "$TAG-PJ" --area "$TAG-AREA" --when 2026-07-10 --todo "$TAG-PJ-C" --json >/dev/null
    PJ=$(wait_uuid "$TAG-PJ")
    things project make-repeating "$PJ" --frequency weekly --interval 1 --dangerously-drive-gui --json >/dev/null
    PT=$(db "SELECT uuid FROM TMTask WHERE title='$TAG-PJ' AND type=1 AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1")
    things project add "$TAG-DEST" --json >/dev/null
    things project add "$TAG-DEST-2" --json >/dev/null
    HD=$(wait_uuid "$TAG-DEST")
    if [ -z "$TT" ] || [ -z "$PT" ] || [ -z "$HD" ]; then
      fail "[$QN] fixtures did not land (todo template '$TT', project template '$PT', destination '$HD')"
      continue
    fi
    echo "     todo template=$TT  project template=$PT  destination=$HD"

    for R in $(seq 1 "$REPS"); do
      echo "  -- rep $R"
      # T: the to-do toggle, back to back
      drive "$QN-r$R-td-pause" "$OBS" "$PF" todo pause-repeat "$TT"
      expect "$LAST_CODE/$(paused_of "$TT")" "0/1" "[$QN r$R] todo pause-repeat exit 0, paused=1 (${LAST_WALL}ms)"
      check_quadrant "$QN-r$R-td-pause" "$OBS" "$PF"
      drive "$QN-r$R-td-resume" "$OBS" "$PF" todo resume-repeat "$TT"
      expect "$LAST_CODE/$(paused_of "$TT")" "0/0" "[$QN r$R] todo resume-repeat straight after, exit 0, paused=0 (${LAST_WALL}ms)"
      check_quadrant "$QN-r$R-td-resume" "$OBS" "$PF"

      # P: the project repeat bar
      drive "$QN-r$R-pj-pause" "$OBS" "$PF" project pause-repeat "$PT"
      expect "$LAST_CODE/$(paused_of "$PT")" "0/1" "[$QN r$R] project pause-repeat exit 0, paused=1 (${LAST_WALL}ms)"
      check_quadrant "$QN-r$R-pj-pause" "$OBS" "$PF"
      drive "$QN-r$R-pj-resume" "$OBS" "$PF" project resume-repeat "$PT"
      expect "$LAST_CODE/$(paused_of "$PT")" "0/0" "[$QN r$R] project resume-repeat exit 0, paused=0 (${LAST_WALL}ms)"
      check_quadrant "$QN-r$R-pj-resume" "$OBS" "$PF"
      B=$(rule_of "$PT")
      drive "$QN-r$R-pj-resched" "$OBS" "$PF" project reschedule-repeat "$PT" --frequency weekly --interval $((R + 1))
      A=$(rule_of "$PT")
      if [ "$LAST_CODE" -eq 0 ] && [ -n "$A" ] && [ "$A" != "$B" ]; then
        pass "[$QN r$R] project reschedule-repeat every $((R + 1)) weeks — exit 0, rule changed in place (${LAST_WALL}ms)"
      else
        fail "[$QN r$R] project reschedule-repeat — exit $LAST_CODE, rule changed: $([ "$A" != "$B" ] && echo yes || echo no)"
      fi
      check_quadrant "$QN-r$R-pj-resched" "$OBS" "$PF"

      # M: the Move… picker, a fresh heading each rep, into the prefix-colliding destination
      HPT="$TAG-R$R-HP"
      js='[{"type":"project","attributes":{"title":"'"$HPT"'","items":[{"type":"heading","attributes":{"title":"'"$HPT"'-H1"}},{"type":"to-do","attributes":{"title":"'"$HPT"'-H1-C"}},{"type":"heading","attributes":{"title":"'"$HPT"'-H2"}}]}}]'
      enc=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$js")
      open -g "things:///json?data=$enc"
      HC=$(wait_uuid "$HPT-H1-C")
      HP=$(wait_uuid "$HPT")
      H1=$(uuid_of "$HPT-H1")
      NPROJ=$(db "SELECT count(*) FROM TMTask WHERE type=1 AND trashed=0")
      drive "$QN-r$R-mv" "$OBS" "$PF" project move-heading-to-project "$HP" "$HPT-H1" --to "$HD"
      expect "$LAST_CODE/$(db "SELECT project FROM TMTask WHERE uuid='$H1'")/$(db "SELECT heading FROM TMTask WHERE uuid='$HC'")" \
        "0/$HD/$H1" "[$QN r$R] move-heading-to-project exit 0, heading in the destination, its to-do followed (${LAST_WALL}ms)"
      expect "$(db "SELECT count(*) FROM TMTask WHERE type=1 AND trashed=0")" "$NPROJ" "[$QN r$R] no project was created by the picker"
      check_quadrant "$QN-r$R-mv" "$OBS" "$PF"
    done
    things rescue dismiss --dangerously-dismiss-dialog --json >/dev/null 2>&1 || true
  done
done

echo ""
echo "===== the broker's verdict ====="
DENIED=$(tail -n "+$((${LOG_MARK:-0} + 1))" "$DEPUTY_LOG" 2>/dev/null | grep -c 'rejected-script' || true)
expect "${DENIED:-0}" "0" "the deputy refused no script this run"

echo ""
echo "===== latency (ms, wall per CLI call, routed) ====="
python3 - "$LATENCY" <<'EOF'
import sys, statistics, collections
rows = [l.rstrip("\n").split("\t") for l in open(sys.argv[1]) if l.strip()]
by = collections.defaultdict(list)
for name, code, wall in rows:
    op = name
    if name.endswith("td-pause"): op = "todo pause-repeat"
    elif name.endswith("td-resume"): op = "todo resume-repeat"
    elif name.endswith("pj-pause"): op = "project pause-repeat"
    elif name.endswith("pj-resume"): op = "project resume-repeat"
    elif name.endswith("pj-resched"): op = "project reschedule-repeat"
    elif name.endswith("-mv"): op = "project move-heading-to-project"
    if code == "0": by[op].append(int(wall))
for op, w in sorted(by.items()):
    print(f"  {op:34s} n={len(w):2d}  median={int(statistics.median(w))}  min={min(w)}  max={max(w)}")
EOF

echo ""
echo "===== alert beeps ====="
beep mark "uifix1 end"
if ! beep assert --name "uifix1" --json "$HOME/things-lab/uifix1-beeps.json"; then
  FAILURES=$((FAILURES + 1))
fi

echo ""
if [ "$FAILURES" -eq 0 ]; then echo "GREEN — UIFIX1, $STEP drives"; else echo "RED — $FAILURES failure(s) in $STEP drives"; fi
exit "$FAILURES"
S5_EOF_uifix1
run_section uifix1

# ================================================================
# SECTION gv6ui — verbatim from lab/guest/gv6-ui-cells.sh
# ================================================================
cat >"$LAB/s5-gv6ui.sh" <<'S5_EOF_gv6ui'
#!/bin/bash
# GV6 — every ui-vector operation, end to end, through the deputy, on Things
# 3.25. Run ON THE GUEST by lab/scripts/stage5-rc-run.sh on a routed
# golden-v6h clone (helpers installed + granted, `helpers-enabled true`).
#
# WHY. 3.25 is the touch-input release (roomier menus and dialogs "when opened
# via touch", sidebar resizing, larger tap targets), and the GUI-driven op kinds
# are not in the recurring suites (suite-audit § ui-vector ops), so a green
# `lab:regress` says nothing about them. The v0.20.12 cell list already
# certifies the Repeat drive's quadrants, `area reorder` and the mutation lock;
# this list covers every OTHER entry of UI_DRIVE_OPS (src/write/operations.ts)
# once, so that together the two runs touch the whole set:
#
#   1  todo make-repeating · pause-repeat · resume-repeat · reschedule-repeat
#   2  todo convert-to-project
#   3  project make-repeating · pause-repeat · resume-repeat · reschedule-repeat
#   4  project promote-heading · move-heading (chord) · move-heading-to-project
#      · dissolve-heading
#   5  area reorder --first
#   6  rescue status · dismiss · relaunch
#
# NORMAL CLI syntax for every operation under test. Fixtures are seeded through
# the CLI where a verb exists, and through the json URL only for headings (the
# one headless heading-create path, HX0). Cell 6 opens a Repeat dialog with a
# System Events menu click as its FIXTURE (something has to be stranded for
# `rescue` to rescue); that click is never the thing measured. Every claim is
# judged by a read-only database oracle, never by the CLI's own say-so alone.
#
# Usage: gv6-ui-cells.sh <node-binary> <app-dir>
set -u
NODE="$1"
APP="$2/dist/cli/main.js"
OUT="$HOME/things-lab/out"
mkdir -p "$OUT"
FAILURES=0
T="GV6"
TRACE_DIR="$HOME/.local/state/things-api/trace"
export THINGS_API_TRACE=1
newest_trace() { ls -t "$TRACE_DIR"/*.jsonl 2>/dev/null | head -1; }

things() { "$NODE" "$APP" "$@"; }
fail() { echo "FAIL $*"; FAILURES=$((FAILURES + 1)); }
pass() { echo "ok   $*"; }

dbq() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
for row in c.execute(sys.argv[1]).fetchall():
    print('|'.join('' if v is None else str(v) for v in row))
" "$1"
}
uuid_of() { dbq "SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 ORDER BY creationDate DESC LIMIT 1" | head -1; }
# Retry the read-back: the URL scheme returns before Things commits the row.
wait_uuid() {
  local u i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    u=$(uuid_of "$1"); [ -n "$u" ] && { echo "$u"; return 0; }
    sleep 1
  done
  return 1
}
jget() { python3 -c "import json,sys
d=json.load(sys.stdin)
for k in sys.argv[1:]:
    d = d.get(k) if isinstance(d, dict) else None
print('' if d is None else (json.dumps(d) if isinstance(d,(dict,list)) else d))" "$@"; }

# run <name> -- <cli args...> : runs, banks stdout/stderr, echoes the exit code.
run() {
  local name="$1"; shift; [ "$1" = "--" ] && shift
  local t0 t1 code
  t0=$(python3 -c 'import time;print(int(time.time()*1000))')
  things "$@" >"$OUT/$name.json" 2>"$OUT/$name.err"
  code=$?
  t1=$(python3 -c 'import time;print(int(time.time()*1000))')
  echo "$code" >"$OUT/$name.exit"
  local tr; tr=$(newest_trace); [ -n "$tr" ] && cp "$tr" "$OUT/$name.trace.jsonl" 2>/dev/null
  echo "     [$name] exit=$code wall=$((t1 - t0))ms"
  if [ "$code" -ne 0 ]; then
    head -c 900 "$OUT/$name.json" | sed 's/^/     | /'
    tail -5 "$OUT/$name.err" | sed 's/^/     ! /'
  fi
  return "$code"
}
expect0() { local n="$1"; shift; if run "$n" "$@"; then pass "[$n] exit 0"; return 0; else fail "[$n] exit $(cat "$OUT/$n.exit")"; return 1; fi; }

rule_hex() { dbq "SELECT hex(rt1_recurrenceRule) FROM TMTask WHERE uuid='$1'"; }
paused() { dbq "SELECT rt1_instanceCreationPaused FROM TMTask WHERE uuid='$1'"; }

echo "############################################################"
echo "# GV6 ui-vector cells — Things $(defaults read /Applications/Things3.app/Contents/Info CFBundleShortVersionString) ($(defaults read /Applications/Things3.app/Contents/Info CFBundleVersion))"
echo "# clock: $(date)"
echo "############################################################"

echo ""
echo "===== CELL 0 — routed identity + the GUI opt-ins ====="
things helpers status --json >"$OUT/00-helpers-status.json" 2>/dev/null
DEPUTY_RUNNING=$(jget data deputy running <"$OUT/00-helpers-status.json")
AXT=$(jget data deputy hello axTrusted <"$OUT/00-helpers-status.json")
[ "$DEPUTY_RUNNING" = "True" ] || [ "$DEPUTY_RUNNING" = "true" ] && pass "deputy running" || fail "deputy not running ($DEPUTY_RUNNING)"
[ "$AXT" = "True" ] || [ "$AXT" = "true" ] && pass "deputy axTrusted" || fail "deputy not axTrusted ($AXT)"
things doctor --json >"$OUT/00-doctor.json" 2>/dev/null
WMODE=$(jget data capability write mode <"$OUT/00-doctor.json")
[ "$WMODE" = "deputy" ] && pass "doctor: write mode = deputy" || fail "doctor: write mode = $WMODE (not routed)"
DBV=$(jget meta dbVersion <"$OUT/00-doctor.json"); FP=$(jget data fingerprint status <"$OUT/00-doctor.json")
echo "     doctor: dbVersion=$DBV fingerprint=$FP"
things config set ui-enabled true >/dev/null && pass "ui-enabled on" || fail "could not set ui-enabled"
things config set experimental-area-reorder true >/dev/null && pass "experimental-area-reorder on" || fail "could not set experimental-area-reorder"
UIMODE=$(things doctor --json 2>/dev/null | jget data capability ui mode)
echo "     doctor: ui mode=$UIMODE"

echo ""
echo "===== CELL 1 — to-do repeat family ====="
expect0 01a-seed -- todo add "$T-TODO-R" --json
TR=$(wait_uuid "$T-TODO-R") || fail "seed to-do never appeared"
if [ -n "${TR:-}" ] && expect0 01b-make-repeating -- todo make-repeating "$TR" --frequency weekly --interval 1 --dangerously-drive-gui --json; then
  TMPL=$(dbq "SELECT uuid FROM TMTask WHERE title='$T-TODO-R' AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1")
  [ -n "$TMPL" ] && pass "make-repeating: a template with a rule exists ($TMPL)" || fail "make-repeating: no template with a rule"
  if [ -n "$TMPL" ]; then
    expect0 01c-pause -- todo pause-repeat "$TMPL" --dangerously-drive-gui --json
    [ "$(paused "$TMPL")" = "1" ] && pass "pause-repeat: rt1_instanceCreationPaused=1" || fail "pause-repeat: paused=$(paused "$TMPL")"
    expect0 01d-resume -- todo resume-repeat "$TMPL" --dangerously-drive-gui --json
    [ "$(paused "$TMPL")" = "0" ] && pass "resume-repeat: rt1_instanceCreationPaused=0" || fail "resume-repeat: paused=$(paused "$TMPL")"
    BEFORE=$(rule_hex "$TMPL")
    expect0 01e-reschedule -- todo reschedule-repeat "$TMPL" --frequency weekly --interval 2 --dangerously-drive-gui --json
    AFTER=$(rule_hex "$TMPL")
    [ -n "$AFTER" ] && [ "$AFTER" != "$BEFORE" ] && pass "reschedule-repeat: the rule blob changed in place (same uuid)" || fail "reschedule-repeat: rule unchanged"
  fi
fi

echo ""
echo "===== CELL 2 — todo convert-to-project ====="
expect0 02a-seed -- todo add "$T-CONVERT" --notes "gv6 synthetic note" --json
TC=$(wait_uuid "$T-CONVERT") || fail "convert seed never appeared"
if [ -n "${TC:-}" ] && expect0 02b-convert -- todo convert-to-project "$TC" --dangerously-drive-gui --json; then
  P=$(dbq "SELECT uuid FROM TMTask WHERE title='$T-CONVERT' AND type=1 AND trashed=0 LIMIT 1")
  [ -n "$P" ] && pass "convert-to-project: a project titled $T-CONVERT exists ($P)" || fail "convert-to-project: no project row"
  N=$(dbq "SELECT notes FROM TMTask WHERE uuid='$P'")
  case "$N" in *"gv6 synthetic note"*) pass "convert-to-project: notes kept";; *) fail "convert-to-project: notes lost ($N)";; esac
fi

echo ""
echo "===== CELL 3 — project repeat family ====="
expect0 03a-area -- area add "$T-AREA-P" --json
expect0 03b-seed -- project add "$T-PROJ-R" --area "$T-AREA-P" --todo "$T-PROJ-R-CHILD" --json
PR=$(wait_uuid "$T-PROJ-R") || fail "project seed never appeared"
if [ -n "${PR:-}" ] && expect0 03c-make-repeating -- project make-repeating "$PR" --frequency monthly --interval 1 --dangerously-drive-gui --json; then
  PT=$(dbq "SELECT uuid FROM TMTask WHERE title='$T-PROJ-R' AND type=1 AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1")
  [ -n "$PT" ] && pass "project make-repeating: a project template with a rule ($PT)" || fail "project make-repeating: no template"
  if [ -n "$PT" ]; then
    expect0 03d-pause -- project pause-repeat "$PT" --dangerously-drive-gui --json
    [ "$(paused "$PT")" = "1" ] && pass "project pause-repeat: paused=1" || fail "project pause-repeat: paused=$(paused "$PT")"
    expect0 03e-resume -- project resume-repeat "$PT" --dangerously-drive-gui --json
    [ "$(paused "$PT")" = "0" ] && pass "project resume-repeat: paused=0" || fail "project resume-repeat: paused=$(paused "$PT")"
    BEFORE=$(rule_hex "$PT")
    expect0 03f-reschedule -- project reschedule-repeat "$PT" --frequency monthly --interval 2 --dangerously-drive-gui --json
    AFTER=$(rule_hex "$PT")
    [ -n "$AFTER" ] && [ "$AFTER" != "$BEFORE" ] && pass "project reschedule-repeat: rule changed in place" || fail "project reschedule-repeat: rule unchanged"
  fi
fi

echo ""
echo "===== CELL 4 — the heading verbs (each on its OWN fresh project) ====="
# HX0 fixture: a project carrying three headings, each with one child to-do.
# Every verb gets its own project so a refusal that strands a dialog cannot
# contaminate the next cell. url-encoded json, titles parameterised by $1.
seed_hproj() {
  local P="$1" js enc
  js='[{"type":"project","attributes":{"title":"'"$P"'","items":[{"type":"heading","attributes":{"title":"'"$P"'-H1"}},{"type":"to-do","attributes":{"title":"'"$P"'-H1-CHILD"}},{"type":"heading","attributes":{"title":"'"$P"'-H2"}},{"type":"to-do","attributes":{"title":"'"$P"'-H2-CHILD"}},{"type":"heading","attributes":{"title":"'"$P"'-H3"}},{"type":"to-do","attributes":{"title":"'"$P"'-H3-CHILD"}}]}}]'
  enc=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$js")
  open -g "things:///json?data=$enc"
  wait_uuid "$P-H3-CHILD" >/dev/null || return 1
  wait_uuid "$P" >/dev/null || return 1
}
horder() { dbq "SELECT title FROM TMTask WHERE project='$1' AND type=2 AND trashed=0 AND status=0 ORDER BY \"index\"" | tr '\n' ' '; }
rowstate() { dbq "SELECT coalesce(heading,'NULL')||'/'||coalesce(project,'NULL')||'/'||trashed||'/'||\"index\" FROM TMTask WHERE uuid='$1'"; }
dismiss_any() { things rescue dismiss --dangerously-dismiss-dialog --json >/dev/null 2>&1; true; }

# 4a move-heading (the chord route)
seed_hproj "$T-HA" && HA=$(uuid_of "$T-HA")
if [ -n "${HA:-}" ]; then
  echo "     $T-HA heading order: $(horder "$HA")"
  expect0 04a-move-heading -- project move-heading "$HA" "$T-HA-H3" --first --dangerously-drive-gui --json
  case "$(horder "$HA")" in "$T-HA-H3 "*) pass "move-heading: H3 is first — $(horder "$HA")";; *) fail "move-heading: order $(horder "$HA")";; esac
else fail "4a fixture did not appear"; fi
dismiss_any

# 4b move-heading-to-project
seed_hproj "$T-HB" && HB=$(uuid_of "$T-HB")
expect0 04b-dest -- project add "$T-HB-DEST" --json
HBD=$(wait_uuid "$T-HB-DEST")
if [ -n "${HB:-}" ] && [ -n "$HBD" ]; then
  H2=$(uuid_of "$T-HB-H2"); C2=$(uuid_of "$T-HB-H2-CHILD")
  echo "     H2=$H2 child=$C2 dest=$HBD; child before: $(rowstate "$C2")"
  expect0 04b-move-to-project -- project move-heading-to-project "$HB" "$T-HB-H2" --to "$HBD" --dangerously-drive-gui --json
  sleep 2
  NEWP=$(dbq "SELECT project FROM TMTask WHERE uuid='$H2'")
  [ "$NEWP" = "$HBD" ] && pass "move-heading-to-project: H2 now lives in the destination" || fail "move-heading-to-project: H2 project=$NEWP (want $HBD)"
  echo "     child after: $(rowstate "$C2")"
else fail "4b fixture did not appear"; fi
dismiss_any

# 4c dissolve-heading — children must become direct project children (DISS1)
seed_hproj "$T-HC" && HC=$(uuid_of "$T-HC")
if [ -n "${HC:-}" ]; then
  H1=$(uuid_of "$T-HC-H1"); C1=$(uuid_of "$T-HC-H1-CHILD")
  echo "     H1=$H1 child=$C1; child before: $(rowstate "$C1")"
  expect0 04c-dissolve -- project dissolve-heading "$HC" "$T-HC-H1" --dangerously-drive-gui --json
  GONE=""; CH=""
  for i in 1 2 3 4 5 6 7 8 9 10; do
    GONE=$(dbq "SELECT count(*) FROM TMTask WHERE uuid='$H1'"); CH=$(rowstate "$C1")
    case "$CH" in NULL/"$HC"/0/*) break;; esac
    sleep 1
  done
  echo "     after (polled ${i}s): heading rows=$GONE  child=$CH"
  [ "$GONE" = "0" ] && pass "dissolve-heading: the heading row is hard-deleted" || fail "dissolve-heading: heading row count=$GONE"
  case "$CH" in NULL/"$HC"/0/*) pass "dissolve-heading: child re-homed as a direct project child, not trashed";; *) fail "dissolve-heading: child = $CH (heading/project/trashed/index; want NULL/$HC/0/*)";; esac
else fail "4c fixture did not appear"; fi
dismiss_any

# 4d promote-heading
seed_hproj "$T-HD" && HDP=$(uuid_of "$T-HD")
if [ -n "${HDP:-}" ]; then
  expect0 04d-promote -- project promote-heading "$HDP" "$T-HD-H3" --dangerously-drive-gui --json
  PP=$(dbq "SELECT uuid FROM TMTask WHERE title='$T-HD-H3' AND type=1 AND trashed=0 LIMIT 1")
  [ -n "$PP" ] && pass "promote-heading: a project titled $T-HD-H3 exists ($PP)" || fail "promote-heading: no project"
else fail "4d fixture did not appear"; fi
dismiss_any

echo ""
echo "===== CELL 5 — area reorder --first ====="
expect0 05a-area -- area add "$T-AREA-LAST" --json
sleep 2
aorder() { dbq "SELECT title FROM TMArea ORDER BY \"index\"" | tr '\n' ' '; }
echo "     area order before: $(aorder)"
expect0 05b-reorder -- area reorder "$T-AREA-LAST" --first --dangerously-drive-gui --json
case "$(aorder)" in "$T-AREA-LAST "*) pass "area reorder: $T-AREA-LAST is first — $(aorder)";; *) fail "area reorder: order $(aorder)";; esac

echo ""
echo "===== CELL 6 — rescue: status, dismiss, relaunch ====="
expect0 06a-status-clear -- rescue status --json
S0=$(jget data state sheetOpen <"$OUT/06a-status-clear.json")
[ "$S0" = "False" ] || [ "$S0" = "false" ] && pass "rescue status: no dialog open" || fail "rescue status: sheetOpen=$S0 before the fixture"
# FIXTURE: strand a Repeat dialog on a plain to-do.
expect0 06b-seed -- todo add "$T-RESCUE" --json
TRS=$(wait_uuid "$T-RESCUE")
open -g "things:///show?id=$TRS"; sleep 3
osascript -e 'tell application "Things3" to activate' >/dev/null 2>&1; sleep 2
osascript -e 'tell application "System Events" to tell process "Things3" to click menu item "Repeat…" of menu "Items" of menu bar 1' >/dev/null 2>&1
sleep 4
expect0 06c-status-open -- rescue status --json
S1=$(jget data state sheetOpen <"$OUT/06c-status-open.json"); K1=$(jget data state sheetKind <"$OUT/06c-status-open.json"); C1=$(jget data state sheetControls <"$OUT/06c-status-open.json")
echo "     rescue status with the fixture dialog: sheetOpen=$S1 kind=$K1 controls=$C1"
[ "$S1" = "True" ] || [ "$S1" = "true" ] && pass "rescue status sees the stranded dialog (kind=$K1)" || fail "rescue status does not see the dialog"
run 06d-dismiss -- rescue dismiss --dangerously-dismiss-dialog --json
DO=$(jget data outcome <"$OUT/06d-dismiss.json")
[ "$DO" = "dismissed" ] && pass "rescue dismiss: dismissed" || fail "rescue dismiss: outcome=$DO"
expect0 06e-status-after -- rescue status --json
S2=$(jget data state sheetOpen <"$OUT/06e-status-after.json")
[ "$S2" = "False" ] || [ "$S2" = "false" ] && pass "rescue status: clear after dismiss" || fail "rescue status: sheetOpen=$S2 after dismiss"
PID0=$(pgrep -x Things3 | head -1)
run 06f-relaunch -- rescue relaunch --yes --dangerously-force-quit --json
RO=$(jget data outcome <"$OUT/06f-relaunch.json"); EB=$(jget data endedBy <"$OUT/06f-relaunch.json")
sleep 3
PID1=$(pgrep -x Things3 | head -1)
echo "     relaunch: outcome=$RO endedBy=$EB pid $PID0 -> $PID1"
[ -n "$PID1" ] && [ "$PID1" != "$PID0" ] && pass "rescue relaunch: Things is running again under a new pid" || fail "rescue relaunch: pid $PID0 -> $PID1 (outcome=$RO)"

echo ""
echo "===== CELL 7 — the deputy's own verdict ====="
DLOG="$HOME/.local/state/things-api/deputy/deputy.log"
REJ=$(grep -c 'rejected-script' "$DLOG" 2>/dev/null || true)
[ "${REJ:-0}" = "0" ] && pass "deputy log: no rejected-script" || fail "deputy log: $REJ rejected-script line(s)"

echo ""
if [ "$FAILURES" -eq 0 ]; then echo "GREEN — every GV6 ui-vector cell passed"; else echo "RED — $FAILURES failure(s)"; fi
exit "$FAILURES"
S5_EOF_gv6ui
run_section gv6ui

# ================================================================
# SECTION gv6b — verbatim from lab/guest/gv6-ui-cells-b.sh
# ================================================================
cat >"$LAB/s5-gv6b.sh" <<'S5_EOF_gv6b'
#!/bin/bash
# GV6 — the DISCRIMINATOR cells: run identically on golden-v6h (3.25), -v5h
# (3.24) and -v4h (3.23) to decide whether each red in gv6-ui-cells.sh is the
# app version or not. Run ON THE GUEST by lab/scripts/stage5-rc-run.sh.
#
#   A  a DATED to-do: make-repeating → pause → resume → reschedule (interval 2)
#   B  a fresh, UNSCHEDULED Inbox to-do: make-repeating --interval 1 vs 2
#      (is the "interval field did not take keyboard focus" refusal tied to
#      the typed interval, i.e. to the dialog-defaults gate?)
#   C  a DATED project in an area: make-repeating → pause → resume → reschedule,
#      plus an AX dump of the project's header row (the repeat bar the project
#      verbs click) — the evidence for the 3.25 AXTextArea removal
#   D  move-heading-to-project on a fresh fixture
#
# NORMAL CLI syntax for every operation under test; read-only DB oracles; the
# one JXA call is an ORACLE (an AX read of the header row), never a drive.
#
# Usage: gv6-ui-cells-b.sh <node-binary> <app-dir>
set -u
NODE="$1"
APP="$2/dist/cli/main.js"
OUT="$HOME/things-lab/out"
mkdir -p "$OUT"
FAILURES=0
T="GV6B"
TRACE_DIR="$HOME/.local/state/things-api/trace"
export THINGS_API_TRACE=1
newest_trace() { ls -t "$TRACE_DIR"/*.jsonl 2>/dev/null | head -1; }

things() { "$NODE" "$APP" "$@"; }
fail() { echo "FAIL $*"; FAILURES=$((FAILURES + 1)); }
pass() { echo "ok   $*"; }
dbq() {
  python3 -c "
import glob, os, sqlite3, sys
db = glob.glob(os.path.expanduser('~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/ThingsData-*/Things Database.thingsdatabase/main.sqlite'))[0]
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
for row in c.execute(sys.argv[1]).fetchall():
    print('|'.join('' if v is None else str(v) for v in row))
" "$1"
}
uuid_of() { dbq "SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 ORDER BY creationDate DESC LIMIT 1" | head -1; }
wait_uuid() {
  local u i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    u=$(uuid_of "$1"); [ -n "$u" ] && { echo "$u"; return 0; }
    sleep 1
  done
  return 1
}
tmpl_of() { dbq "SELECT uuid FROM TMTask WHERE title='$1' AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1"; }
rule_hex() { dbq "SELECT hex(rt1_recurrenceRule) FROM TMTask WHERE uuid='$1'"; }
paused() { dbq "SELECT rt1_instanceCreationPaused FROM TMTask WHERE uuid='$1'"; }
run() {
  local name="$1"; shift; [ "$1" = "--" ] && shift
  local t0 t1 code tr
  t0=$(python3 -c 'import time;print(int(time.time()*1000))')
  things "$@" >"$OUT/$name.json" 2>"$OUT/$name.err"
  code=$?
  t1=$(python3 -c 'import time;print(int(time.time()*1000))')
  echo "$code" >"$OUT/$name.exit"
  tr=$(newest_trace); [ -n "$tr" ] && cp "$tr" "$OUT/$name.trace.jsonl" 2>/dev/null
  echo "     [$name] exit=$code wall=$((t1 - t0))ms"
  if [ "$code" -ne 0 ]; then
    python3 -c "import json,sys
try:
  d=json.load(open(sys.argv[1])); e=d.get('error') or {}; print('     | '+(e.get('code') or '')+' — '+(e.get('message') or '')[:600])
except Exception as x: print('     | (unparseable)')" "$OUT/$name.json"
  fi
  return "$code"
}
expect0() { local n="$1"; shift; if run "$n" "$@"; then pass "[$n] exit 0"; return 0; else fail "[$n] exit $(cat "$OUT/$n.exit")"; return 1; fi; }
dismiss_any() { things rescue dismiss --dangerously-dismiss-dialog --json >/dev/null 2>&1; true; }

# ORACLE: the content table's first row, as AX sees it (role/desc/value, 4 deep).
lab_axrow1() {
  osascript -l JavaScript -e '
ObjC.import("ApplicationServices")
function attr(el,n){var o=Ref();if($.AXUIElementCopyAttributeValue(el,$(n),o)!==0)return null;return ObjC.castRefToObject(o[0])}
function sv(el,n){var v=attr(el,n);try{return v?String(v.js):""}catch(e){return ""}}
function kids(el){var c=attr(el,"AXChildren");if(!c)return[];var a=[];for(var i=0;i<c.count;i++)a.push(c.objectAtIndex(i));return a}
var pid=Application("System Events").processes.byName("Things3").unixId()
var app=$.AXUIElementCreateApplication(pid), out=[]
var w=kids(app).filter(function(x){return sv(x,"AXSubrole")==="AXStandardWindow"})[0]
var sa=kids(w).filter(function(x){return sv(x,"AXRole")==="AXScrollArea"})[0]
var tb=kids(sa)[0], r1=kids(tb).filter(function(x){return sv(x,"AXRole")==="AXRow"})[0]
function walk(el,d){out.push(Array(d+1).join("  ")+sv(el,"AXRole")+(sv(el,"AXDescription")?" desc="+sv(el,"AXDescription"):"")+(sv(el,"AXValue")?" val="+sv(el,"AXValue").slice(0,40):"")); if(d<4) kids(el).forEach(function(k){walk(k,d+1)})}
walk(r1,0); out.join("\n")' 2>&1
}

echo "############################################################"
echo "# GV6 discriminator cells — Things $(defaults read /Applications/Things3.app/Contents/Info CFBundleShortVersionString) ($(defaults read /Applications/Things3.app/Contents/Info CFBundleVersion))"
echo "# clock: $(date)"
echo "############################################################"
things config set ui-enabled true >/dev/null && pass "ui-enabled on" || fail "could not set ui-enabled"

echo ""
echo "===== A — a DATED to-do: the to-do repeat family ====="
expect0 A0-seed -- todo add "$T-TD" --when 2026-07-10 --json
TD=$(wait_uuid "$T-TD")
if [ -n "$TD" ] && expect0 A1-make -- todo make-repeating "$TD" --frequency weekly --interval 1 --dangerously-drive-gui --json; then
  TT=$(tmpl_of "$T-TD"); echo "     template=$TT"
  expect0 A2-pause -- todo pause-repeat "$TT" --dangerously-drive-gui --json
  [ "$(paused "$TT")" = "1" ] && pass "todo pause-repeat: paused=1" || fail "todo pause-repeat: paused=$(paused "$TT")"
  expect0 A3-resume -- todo resume-repeat "$TT" --dangerously-drive-gui --json
  [ "$(paused "$TT")" = "0" ] && pass "todo resume-repeat: paused=0" || fail "todo resume-repeat: paused=$(paused "$TT")"
  B=$(rule_hex "$TT")
  expect0 A4-reschedule -- todo reschedule-repeat "$TT" --frequency weekly --interval 2 --dangerously-drive-gui --json
  [ "$(rule_hex "$TT")" != "$B" ] && pass "todo reschedule-repeat: rule changed in place" || fail "todo reschedule-repeat: rule unchanged"
fi
dismiss_any

echo ""
echo "===== B — a fresh UNSCHEDULED Inbox to-do: interval 1 vs interval 2 ====="
expect0 B0-seed1 -- todo add "$T-IN1" --json
expect0 B0-seed2 -- todo add "$T-IN2" --json
I1=$(wait_uuid "$T-IN1"); I2=$(wait_uuid "$T-IN2")
run B1-interval1 -- todo make-repeating "$I1" --frequency weekly --interval 1 --dangerously-drive-gui --json
echo "     interval 1 → exit $(cat "$OUT/B1-interval1.exit")  template=$(tmpl_of "$T-IN1")"
dismiss_any
run B2-interval2 -- todo make-repeating "$I2" --frequency weekly --interval 2 --dangerously-drive-gui --json
echo "     interval 2 → exit $(cat "$OUT/B2-interval2.exit")  template=$(tmpl_of "$T-IN2")"
dismiss_any

echo ""
echo "===== C — a DATED project in an area: the project repeat family ====="
expect0 C0-area -- area add "$T-AREA" --json
expect0 C0-seed -- project add "$T-PJ" --area "$T-AREA" --when 2026-07-10 --todo "$T-PJ-CHILD" --json
PJ=$(wait_uuid "$T-PJ")
if [ -n "$PJ" ] && expect0 C1-make -- project make-repeating "$PJ" --frequency weekly --interval 1 --dangerously-drive-gui --json; then
  PT=$(dbq "SELECT uuid FROM TMTask WHERE title='$T-PJ' AND type=1 AND trashed=0 AND rt1_recurrenceRule IS NOT NULL LIMIT 1"); echo "     project template=$PT"
  open -g "things:///show?id=$PT"; sleep 3
  echo "     AX of the project view's first content row (the header):"
  lab_axrow1 | sed 's/^/     | /' | tee "$OUT/C-header-row.txt" | head -40
  expect0 C2-pause -- project pause-repeat "$PT" --dangerously-drive-gui --json
  [ "$(paused "$PT")" = "1" ] && pass "project pause-repeat: paused=1" || fail "project pause-repeat: paused=$(paused "$PT")"
  dismiss_any
  # resume needs a paused series to be meaningful; pause it headlessly if the drive did not
  expect0 C3-resume -- project resume-repeat "$PT" --dangerously-drive-gui --json
  [ "$(paused "$PT")" = "0" ] && pass "project resume-repeat: paused=0" || fail "project resume-repeat: paused=$(paused "$PT")"
  dismiss_any
  B=$(rule_hex "$PT")
  expect0 C4-reschedule -- project reschedule-repeat "$PT" --frequency weekly --interval 2 --dangerously-drive-gui --json
  [ "$(rule_hex "$PT")" != "$B" ] && pass "project reschedule-repeat: rule changed in place" || fail "project reschedule-repeat: rule unchanged"
fi
dismiss_any

echo ""
echo "===== D — move-heading-to-project ====="
js='[{"type":"project","attributes":{"title":"'"$T"'-HP","items":[{"type":"heading","attributes":{"title":"'"$T"'-HP-H1"}},{"type":"to-do","attributes":{"title":"'"$T"'-HP-H1-CHILD"}},{"type":"heading","attributes":{"title":"'"$T"'-HP-H2"}}]}}]'
enc=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$js")
open -g "things:///json?data=$enc"
wait_uuid "$T-HP-H1-CHILD" >/dev/null
expect0 D0-dest -- project add "$T-HP-DEST" --json
HP=$(wait_uuid "$T-HP"); HD=$(wait_uuid "$T-HP-DEST"); H1=$(uuid_of "$T-HP-H1")
expect0 D1-move -- project move-heading-to-project "$HP" "$T-HP-H1" --to "$HD" --dangerously-drive-gui --json
sleep 2
[ "$(dbq "SELECT project FROM TMTask WHERE uuid='$H1'")" = "$HD" ] && pass "move-heading-to-project: H1 lives in the destination" || fail "move-heading-to-project: H1 project=$(dbq "SELECT project FROM TMTask WHERE uuid='$H1'")"
dismiss_any

echo ""
if [ "$FAILURES" -eq 0 ]; then echo "GREEN — every discriminator cell passed"; else echo "RED — $FAILURES failure(s)"; fi
exit "$FAILURES"
S5_EOF_gv6b
run_section gv6b

echo ""
echo "################################################################"
echo "## the whole run: the broker's verdict and the beep sentinel"
echo "################################################################"
DENIED=$(tail -n "+$((${LOG_MARK:-0} + 1))" "$DEPUTY_LOG" 2>/dev/null | grep -c 'rejected-script' || true)
if [ "${DENIED:-0}" -eq 0 ]; then
  echo "ok   the deputy refused no script in the whole run"
else
  echo "FAIL the deputy refused $DENIED script(s)"
  TOTAL=$((TOTAL + 1))
fi
beep mark "stage5 0.20.13 end"
if ! beep assert --name "stage5-0.20.13" --json "$LAB/stage5-0.20.13-beeps.json"; then
  echo "FAIL alert beep(s) in the whole run"
  TOTAL=$((TOTAL + 1))
fi

echo ""
echo "################################################################"
echo "STAGE 5 (0.20.13) SECTIONS:$SUMMARY"
echo "STAGE 5 (0.20.13) RESULT: $TOTAL failure(s)"
echo "################################################################"
exit "$TOTAL"
