#!/usr/bin/env python3
"""VIEWPAR1 guest probe (runs ON a disposable Tart clone, after the SIMFID drive).

For every built-in list the app's AppleScript dictionary exposes, record the
app's OWN ordered ids (`to dos of list "<name>"`, through JXA so the order is the
app's array order) beside the shipped CLI's matching read verb (`things <verb>
--json --all`), raw. Nothing is judged here: the host turns this into a verdict
against the narrow, commented expectations in lab/simfid/view-parity.ts, which
is unit-tested. Read-only apart from the synthetic `VP *` fixture rows it seeds
first (through the same shipped CLI), on top of the golden's own LAB-* seed and
whatever the SIMFID drive left behind.

  python3 view-parity.py --node <node-bin> --app <app-dir> --out <file.json>
"""
import argparse
import glob
import json
import os
import sqlite3
import subprocess
import sys
import time

# (AppleScript list name, CLI read verb). Tomorrow / Later Projects are lists the
# sdef addresses but no read verb mirrors; they are recorded for the census only.
LISTS = [
    ("Inbox", "inbox"),
    ("Today", "today"),
    ("Anytime", "anytime"),
    ("Upcoming", "upcoming"),
    ("Someday", "someday"),
    ("Logbook", "logbook"),
    ("Trash", "trash"),
]

# Synthetic view fixtures — each names the view behaviour it exercises.
SEEDS = [
    (["todo", "add", "VP Evening", "--when", "evening"], None),  # This Evening section
    (["todo", "add", "VP Done Today", "--when", "today"], "complete"),  # completed today (Logbook / unswept)
    (["todo", "add", "VP Canceled Today", "--when", "today"], "cancel"),  # canceled today
    (["todo", "add", "VP Deadline Today", "--when", "anytime", "--deadline", "2026-07-05"], None),  # deadline pull
    (["todo", "add", "VP Deadline Soon", "--when", "someday", "--deadline", "2026-07-08"], None),  # someday + deadline
    (["project", "add", "VP Today Proj", "--area", "LAB-AREA-A", "--when", "today"], None),  # a project in Today
    (["todo", "add", "VP Proj Child Today", "--project", "VP Today Proj", "--when", "today"], None),
    (["todo", "add", "VP Proj Child Anytime", "--project", "VP Today Proj"], None),
    (["todo", "add", "VP Area Someday", "--area", "LAB-AREA-B", "--when", "someday"], None),
    (["todo", "add", "VP Future", "--when", "2026-07-09"], None),  # Upcoming
    (["todo", "add", "VP Trash Me", "--when", "anytime"], "delete"),  # Trash
]


def db_path():
    pat = os.path.expanduser(
        "~/Library/Group Containers/JLMPQHK86H.com.culturedcode.ThingsMac/"
        "ThingsData-*/Things Database.thingsdatabase/main.sqlite"
    )
    hits = glob.glob(pat)
    if not hits:
        raise RuntimeError("Things DB not found")
    return hits[0]


def cli(node, app, args):
    p = subprocess.run([node, f"{app}/dist/cli/main.js", *args], capture_output=True, text=True)
    return p.returncode, p.stdout, p.stderr


JXA = """
function run(argv) {
  const app = Application("Things3");
  const out = {};
  out.__lists = app.lists.name();
  for (const name of argv) {
    try {
      out[name] = app.lists.byName(name).toDos.id();
    } catch (e) {
      out[name] = { error: String(e) };
    }
  }
  return JSON.stringify(out);
}
"""


def applescript_ids(names):
    p = subprocess.run(["osascript", "-l", "JavaScript", "-e", JXA, *names], capture_output=True, text=True)
    if p.returncode != 0:
        raise RuntimeError(f"osascript failed: {p.stderr.strip()}")
    return json.loads(p.stdout)


ROW_COLS = [
    "uuid", "type", "title", "status", "trashed", "start", "startDate", "startBucket",
    "deadline", "stopDate", "index", "todayIndex", "todayIndexReferenceDate", "area",
    "project", "heading", "rt1_repeatingTemplate",
]


def rows_for(ids):
    con = sqlite3.connect(f"file:{db_path()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    out = {}
    cols = ", ".join(f'"{c}"' for c in ROW_COLS)
    for u in ids:
        r = con.execute(f"SELECT {cols}, (rt1_recurrenceRule IS NOT NULL) AS isTemplate FROM TMTask WHERE uuid = ?", (u,)).fetchone()
        if r is not None:
            out[u] = {k: r[k] for k in r.keys()}
    con.close()
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--node", required=True)
    ap.add_argument("--app", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    failed = []
    for args, then in SEEDS:
        code, out, err = cli(a.node, a.app, [*args, "--json"])
        if code != 0:
            failed.append(f"seed {args} exit {code}: {(out + err).strip()[:300]}")
            continue
        if then is not None:
            uuid = json.loads(out)["data"]["uuid"]
            code, out, err = cli(a.node, a.app, ["todo", then, uuid, "--json"])
            if code != 0:
                failed.append(f"seed {then} {args[2]} exit {code}: {(out + err).strip()[:300]}")
    time.sleep(2)

    result = {"failed": failed, "lists": {}}
    names = [n for n, _ in LISTS] + ["Tomorrow", "Later Projects"]
    app_ids = applescript_ids(names)
    result["appListNames"] = app_ids.pop("__lists")
    all_ids = set()
    for name in names:
        entry = {"app": app_ids.get(name)}
        verb = dict(LISTS).get(name)
        if verb is not None:
            code, out, err = cli(a.node, a.app, [verb, "--json", "--all"])
            entry["verb"] = verb
            entry["cliExit"] = code
            try:
                entry["cli"] = json.loads(out)
            except Exception:
                entry["cli"] = None
                entry["cliRaw"] = (out + err)[:2000]
        if isinstance(entry["app"], list):
            all_ids.update(entry["app"])
        result["lists"][name] = entry

    # Every id the CLI side names, too (any "uuid" value anywhere in its data).
    def walk(v):
        if isinstance(v, dict):
            for k, x in v.items():
                if k == "uuid" and isinstance(x, str):
                    all_ids.add(x)
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)

    for e in result["lists"].values():
        walk(e.get("cli"))
    rows = rows_for(sorted(all_ids))
    # The headings those rows sit under (their order is part of a project's order).
    heads = {r["heading"] for r in rows.values() if r.get("heading")}
    rows.update(rows_for(sorted(heads - set(rows))))
    result["rows"] = rows
    json.dump(result, open(a.out, "w"), indent=1)
    print(f"[view-parity] {len(result['lists'])} lists captured, {len(result['rows'])} rows, {len(failed)} seed failure(s)")
    for f in failed:
        print(f"[view-parity]   SEED FAILED: {f}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
