// VIEWPAR1 host judge (docs/lab/sford1-order-and-view-parity.md §3). Reads the
// guest capture lab/guest/view-parity.py wrote — for every built-in list, the
// app's OWN ordered ids (`to dos of list "<name>"`) and the shipped read verb's
// `--json` — and requires the two to agree EXACTLY, after a short list of NAMED,
// list-scoped expectations each of which states what it is:
//
//   - `applescript-not-gui`: the AppleScript list is a different shape from the
//     GUI the read verb mirrors; our view is right, the expectation reshapes ours
//     into the AppleScript shape for comparison.
//   - `ours-wrong`: the app orders differently from our view and the app is the
//     authority; the expectation reproduces the APP's rule on our rows, so the
//     probe stays green AND says, every run, that our view still differs. Each
//     names the docs/up-next.md item that owns the fix. When the view is fixed
//     the expectation stops firing and the judge says so (stale expectation).
//
// There is no blanket tolerance: any other difference — a row missing, an extra
// row, a different order — fails the gate.
//
//   node lab/simfid/view-parity.ts <view-parity.json> [--gate]

import { readFileSync } from "node:fs";

export interface CapturedRow {
  uuid: string;
  type: number;
  title: string;
  status: number;
  index: number;
  project: string | null;
  heading: string | null;
  area: string | null;
}

export interface ListCapture {
  /** The app's ordered ids, or the JXA error. */
  app: string[] | { error: string } | null;
  verb?: string;
  cliExit?: number;
  cli?: { data?: unknown } | null;
}

export interface ViewCapture {
  failed: string[];
  appListNames: string[];
  lists: Record<string, ListCapture>;
  rows: Record<string, CapturedRow>;
}

/**
 * The read verb's ordered item ids: every object with a `uuid` that is an
 * element of an `items` array, depth-first in document order — the rows the
 * verb lists, not its section headers (an Anytime/Someday area header is
 * `sections[].area`, never an item).
 */
export function cliOrderedIds(data: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown, inItems: boolean): void => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x, inItems);
      return;
    }
    if (v === null || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    if (inItems && typeof o["uuid"] === "string") out.push(o["uuid"]);
    for (const [k, x] of Object.entries(o)) walk(x, k === "items");
  };
  walk(data, false);
  return out;
}

export interface Expectation {
  name: string;
  list: string;
  kind: "applescript-not-gui" | "ours-wrong";
  why: string;
  /** docs/up-next.md item that owns the fix (ours-wrong only). */
  upNext?: string;
  apply(ids: string[], rows: Record<string, CapturedRow>): string[];
}

const effectiveProject = (r: CapturedRow | undefined, rows: Record<string, CapturedRow>) =>
  r === undefined
    ? null
    : (r.project ?? (r.heading !== null ? (rows[r.heading]?.project ?? null) : null));

/** Re-sort each maximal run of consecutive ids that share `keyOf` (non-null) by `cmp`. */
function resortRuns(
  ids: string[],
  keyOf: (u: string) => string | null,
  cmp: (a: string, b: string) => number,
): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < ids.length) {
    const k = keyOf(ids[i] as string);
    let j = i + 1;
    if (k !== null) while (j < ids.length && keyOf(ids[j] as string) === k) j++;
    const run = ids.slice(i, j);
    out.push(...(k !== null ? run.toSorted(cmp) : run));
    i = j;
  }
  return out;
}

export const EXPECTATIONS: Expectation[] = [
  {
    name: "anytime-projects-are-headers",
    list: "Anytime",
    kind: "applescript-not-gui",
    why:
      "The app's `to dos of list \"Anytime\"` holds TO-DOS only (Today's holds projects too). The " +
      "GUI's Anytime draws each project as the header of its group, which `things anytime` emits " +
      "as a row in its own right — so project rows are set aside before comparing. Our view is right.",
    apply: (ids, rows) => ids.filter((u) => rows[u]?.type !== 1),
  },
  {
    name: "anytime-project-heading-order",
    list: "Anytime",
    kind: "ours-wrong",
    why:
      "Inside a project's group the app lists the project's OWN order — the unheaded to-dos " +
      "first, then each heading's to-dos, heading by heading — where `things anytime` sorts the " +
      "project's to-dos by raw `index` across headings (golden-v6 / 3.25: LAB-H-A1 at index -609 " +
      "under heading Alpha is listed before the unheaded LAB-H-FLAT at 0).",
    upNext: "Anytime orders a project's to-dos by raw index across headings",
    apply: (ids, rows) => {
      const pos = new Map(ids.map((u, i) => [u, i]));
      const headKey = (u: string): [number, number, string] => {
        const h = rows[u]?.heading ?? null;
        if (h === null) return [0, 0, ""];
        return [1, rows[h]?.index ?? 0, h];
      };
      return resortRuns(
        ids,
        (u) => effectiveProject(rows[u], rows),
        (a, b) => {
          const [ga, ia, ha] = headKey(a);
          const [gb, ib, hb] = headKey(b);
          if (ga !== gb) return ga - gb;
          if (ia !== ib) return ia - ib;
          if (ha !== hb) return ha < hb ? -1 : 1;
          return (pos.get(a) ?? 0) - (pos.get(b) ?? 0);
        },
      );
    },
  },
  {
    name: "anytime-index-tie-uuid",
    list: "Anytime",
    kind: "ours-wrong",
    why:
      "Rows that TIE on `index` in the same container are listed by the app in uuid order (the " +
      "(index, uuid) law ORD-14 measured for areas holds here too: three daily repeat instances " +
      "sharing index -940 come back 11NN…, QKbe…, RAAM…). `things anytime` sorts on `index` " +
      "alone, so a tie falls back to SQLite's row order (creation order) — unspecified, and here " +
      "different.",
    upNext: "Anytime breaks index ties by row order, not uuid",
    apply: (ids, rows) =>
      resortRuns(
        ids,
        (u) => {
          const r = rows[u];
          return r === undefined
            ? null
            : `${r.index}|${r.project ?? ""}|${r.heading ?? ""}|${r.area ?? ""}`;
        },
        (a, b) => (a < b ? -1 : a > b ? 1 : 0),
      ),
  },
  {
    name: "logbook-logged-project-children",
    list: "Logbook",
    kind: "ours-wrong",
    why:
      "A to-do that belongs to a project the Logbook itself lists (logged together with it) is " +
      "not a Logbook entry of its own in the app's list — the project is the entry. `things " +
      "logbook` lists such to-dos as separate rows after their project (LAB-C-1/LAB-C-2 under " +
      "LAB-PROJ-COMPLETED). Recorded as ours to reconcile; the GUI was not screen-checked here.",
    upNext: "Logbook lists a logged project's own to-dos as separate entries",
    apply: (ids, rows) => {
      const listed = new Set(ids);
      return ids.filter((u) => {
        const p = effectiveProject(rows[u], rows);
        return !(rows[u]?.type === 0 && p !== null && listed.has(p));
      });
    },
  },
];

export interface ListVerdict {
  list: string;
  verb: string | null;
  ok: boolean;
  fired: string[];
  notFired: string[];
  detail: string;
  appCount: number;
  cliCount: number;
}

const short = (u: string, rows: Record<string, CapturedRow>): string =>
  `${rows[u]?.title ?? "?"} (${u.slice(0, 6)})`;

export function judgeList(
  name: string,
  e: ListCapture,
  rows: Record<string, CapturedRow>,
): ListVerdict {
  const verb = e.verb ?? null;
  const base = { list: name, verb, fired: [] as string[], notFired: [] as string[] };
  if (!Array.isArray(e.app)) {
    return {
      ...base,
      ok: false,
      detail: `app list unreadable: ${JSON.stringify(e.app)}`,
      appCount: 0,
      cliCount: 0,
    };
  }
  if (verb === null) {
    return {
      ...base,
      ok: true,
      detail: `census only (no read verb): ${e.app.length} rows`,
      appCount: e.app.length,
      cliCount: 0,
    };
  }
  if (e.cliExit !== 0 || e.cli === null || e.cli === undefined) {
    return {
      ...base,
      ok: false,
      detail: `\`things ${verb} --json\` exited ${e.cliExit}`,
      appCount: e.app.length,
      cliCount: 0,
    };
  }
  let ids = cliOrderedIds(e.cli.data);
  const cliCount = ids.length;
  for (const x of EXPECTATIONS.filter((exp) => exp.list === name)) {
    const next = x.apply(ids, rows);
    (next.join() !== ids.join() ? base.fired : base.notFired).push(x.name);
    ids = next;
  }
  const app = e.app;
  if (ids.join() === app.join()) {
    return {
      ...base,
      ok: true,
      detail: `${app.length} rows agree`,
      appCount: app.length,
      cliCount,
    };
  }
  const i = ids.findIndex((u, k) => app[k] !== u);
  const at = i === -1 ? Math.min(ids.length, app.length) : i;
  const missing = app.filter((u) => !ids.includes(u)).map((u) => short(u, rows));
  const extra = ids.filter((u) => !app.includes(u)).map((u) => short(u, rows));
  return {
    ...base,
    ok: false,
    appCount: app.length,
    cliCount,
    detail:
      `first difference at position ${at}: app=${app[at] !== undefined ? short(app[at], rows) : "—"} ` +
      `cli=${ids[at] !== undefined ? short(ids[at], rows) : "—"}` +
      (missing.length > 0 ? `; missing from the verb: ${missing.join(", ")}` : "") +
      (extra.length > 0 ? `; only in the verb: ${extra.join(", ")}` : ""),
  };
}

export function judgeCapture(cap: ViewCapture): { verdicts: ListVerdict[]; ok: boolean } {
  const verdicts = Object.entries(cap.lists).map(([n, e]) => judgeList(n, e, cap.rows));
  return { verdicts, ok: cap.failed.length === 0 && verdicts.every((v) => v.ok) };
}

async function main(): Promise<void> {
  const file = process.argv[2];
  if (file === undefined) {
    console.error("usage: node lab/simfid/view-parity.ts <view-parity.json> [--gate]");
    process.exitCode = 2;
    return;
  }
  const gate = process.argv.includes("--gate");
  const cap = JSON.parse(readFileSync(file, "utf8")) as ViewCapture;
  const { verdicts, ok } = judgeCapture(cap);
  console.log("\nVIEW PARITY (app `to dos of list` vs the shipped read verb)\n");
  for (const v of verdicts) {
    const tag = v.ok ? "AGREE" : "DIFFER";
    const fired = v.fired.length > 0 ? ` [expected: ${v.fired.join(", ")}]` : "";
    console.log(
      `  ${v.list.padEnd(15)} ${(v.verb ?? "—").padEnd(9)} ${tag.padEnd(7)} ${v.detail}${fired}`,
    );
    for (const n of v.notFired) {
      const x = EXPECTATIONS.find((e) => e.name === n);
      if (x?.kind === "ours-wrong") {
        console.log(
          `  ${"".padEnd(26)} note: expectation ${n} did not fire — fixed? then delete it and its up-next item`,
        );
      }
    }
  }
  for (const f of cap.failed) console.log(`  SEED FAILED: ${f}`);
  console.log(
    `\nview parity: ${ok ? "GREEN" : "RED"} (${verdicts.filter((v) => v.ok).length}/${verdicts.length} lists agree)`,
  );
  if (gate && !ok) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
