/**
 * project.archive-heading / project.unarchive-heading orchestrators, plus the
 * project.add-heading create-then-place orchestrator.
 *
 * Archive with children: "complete" | "cancel" is ONE mutation — the app's
 * own cascades do the work (P10b-b1 complete, P11c cancel; pre-resolved
 * children untouched, P11d). "reparent" is a compound: each open child moves
 * to the project root (a verified todo.move leg — clears the heading link,
 * P9f), then the empty heading archives. Legs and summary share a txn id so
 * `things undo` reverses the WHOLE sequence as one unit.
 *
 * Unarchive optionally restores cascade-resolved children via the P03-style
 * <2s stopDate window (someday state survives the round-trip — P11a).
 */
import { resolveTaskUuidPrefix } from "../read/queries.ts";
import {
  refusalBeforeGuiLeg,
  runLockedComposite,
  runMutation,
  type MutationResult,
  type WriteDeps,
  type WriteOptions,
} from "./pipeline.ts";
import type {
  ContainerRef,
  HeadingArchiveParams,
  HeadingPlacement,
  HeadingUnarchiveParams,
} from "./operations.ts";
import { CASCADE_WINDOW_SECONDS } from "./reopen.ts";

/**
 * An add-heading whose CREATE landed but whose placement leg did not: the
 * heading exists (its uuid is here, and `created` carries the verified create
 * with its undo token), but it is not at the position the caller asked for.
 * A failure, not a success with a warning — the caller asked for a position.
 */
export interface HeadingPlacementFailed {
  kind: "heading-placement-failed";
  op: "project.add-heading";
  /** The created heading's uuid — the heading exists. */
  uuid: string;
  /** The verified create leg. */
  created: MutationResult;
  /** The `project.move-heading` leg that did not complete. */
  failed: MutationResult;
  detail: string;
}

export type AddHeadingResult = MutationResult | HeadingPlacementFailed;

/**
 * Create a heading, then (when a placement is given) position it among the
 * project's headings with a `project.move-heading` leg — the "create +
 * move-heading leg" compilation of spec §2. Default (no placement) appends.
 *
 * The placement leg drives the GUI, so it needs `ui-enabled` and the caller's
 * `dangerouslyDriveGui` acknowledgement (passed through in `options`). When the
 * leg would be refused for either reason, the WHOLE verb is refused BEFORE the
 * create — nothing is created, and the result is the leg's own refusal (ruling
 * 2026-12-03). Past that point the create lands first and PERSISTS even if the
 * placement leg fails; a failed placement returns a `heading-placement-failed`
 * result naming the created heading's uuid. Where the heading then sits depends
 * on how far the placement leg got: a leg refused before it touched the app
 * leaves it at the end, while a leg that ran part-way can leave it anywhere
 * among the project's headings. Dry-run plans the create only (after the same
 * up-front refusal).
 */
export async function runAddHeading(
  deps: WriteDeps,
  project: ContainerRef,
  title: string,
  placement: HeadingPlacement | undefined,
  options: WriteOptions = {},
): Promise<AddHeadingResult> {
  if (placement !== undefined) {
    // The heading to move does not exist yet; the up-front gates read no rows.
    const refusal = refusalBeforeGuiLeg(
      deps,
      "project.move-heading",
      { project, headings: [], placement },
      options,
    );
    if (refusal !== null) return refusal;
  }
  // The acknowledgement is for the placement leg's GUI drive only: on the create
  // it would also lift the disruption ceiling (runMutation), which nobody asked for.
  const { dangerouslyDriveGui: _placementOnly, ...createOptions } = options;
  const create = await runMutation(deps, "project.add-heading", { project, title }, createOptions);
  if (placement === undefined || create.kind !== "ok" || create.uuid === null) return create;
  const move = await runMutation(
    deps,
    "project.move-heading",
    { project, headings: [create.uuid], placement },
    options,
  );
  if (move.kind === "ok") return create;
  const why =
    move.kind === "blocked" || move.kind === "verify-failed"
      ? `${move.kind}: ${move.detail}`
      : move.kind;
  const where =
    move.kind === "blocked" || move.kind === "unsupported"
      ? "it was left at the end of the project's headings"
      : "it is in the project, but not at the requested position";
  return {
    kind: "heading-placement-failed",
    op: "project.add-heading",
    uuid: create.uuid,
    created: create,
    failed: move,
    detail:
      `the heading "${title}" was created (${create.uuid}), but placing it did not complete ` +
      `(${why}); ${where}`,
  };
}

export interface HeadingArchiveResult {
  heading: MutationResult;
  /** Verified reparent legs (children: "reparent" only). */
  reparented: { uuid: string; title: string; result: MutationResult }[];
}

export interface HeadingUnarchiveResult {
  heading: MutationResult;
  /** Per-child verified reopen results (restoreChildren only). */
  children: { uuid: string; title: string; result: MutationResult }[];
}

function openChildren(deps: WriteDeps, headingUuid: string): { uuid: string; title: string }[] {
  return deps.db
    .prepare(
      `SELECT uuid, title FROM TMTask
       WHERE type = 0 AND trashed = 0 AND status = 0 AND heading = ?`,
    )
    .all(headingUuid) as { uuid: string; title: string }[];
}

function headingProject(deps: WriteDeps, headingUuid: string): string | null {
  const row = deps.db.prepare("SELECT project FROM TMTask WHERE uuid = ?").get(headingUuid) as
    | { project: string | null }
    | undefined;
  return row?.project ?? null;
}

/**
 * ONE composite mutation lock for the whole verb (ruling 2026-09-05, #676): the
 * reparent legs read the heading's open children and move them one at a time
 * before the heading itself is archived, so a child created (or moved) mid-verb
 * is archived by the app's cascade after this verb decided it was not there.
 * A dry run never takes the lock; the legs inside see a reentrant no-op.
 */
export function runHeadingArchive(
  deps: WriteDeps,
  params: HeadingArchiveParams,
  options: WriteOptions = {},
): Promise<HeadingArchiveResult> {
  if (options.dryRun === true) return runHeadingArchiveUnlocked(deps, params, options);
  return runLockedComposite(
    deps,
    "project.archive-heading",
    () => runHeadingArchiveUnlocked(deps, params, options),
    (contention) => ({
      heading: {
        kind: "blocked",
        op: "project.archive-heading",
        reason: "lock",
        detail: contention.detail,
        remediation: contention.remediation,
      },
      reparented: [],
    }),
  );
}

async function runHeadingArchiveUnlocked(
  deps: WriteDeps,
  params: HeadingArchiveParams,
  options: WriteOptions = {},
): Promise<HeadingArchiveResult> {
  params = { ...params, uuid: resolveTaskUuidPrefix(deps.db, params.uuid) };
  const reparented: HeadingArchiveResult["reparented"] = [];
  if (params.children !== "reparent") {
    // Single-mutation path: the app's cascade is the policy.
    return {
      heading: await runMutation(deps, "project.archive-heading", params, options),
      reparented,
    };
  }

  const txnId = `txn-${(deps.now?.() ?? new Date()).getTime().toString(36)}-${process.pid.toString(36)}`;
  const project = headingProject(deps, params.uuid);
  const legOptions: WriteOptions = { ...options, txn: { id: txnId, role: "leg" } };
  for (const child of openChildren(deps, params.uuid)) {
    if (options.dryRun === true) break; // the atomic dry-run plan carries the summary
    // reparent legs must land one at a time (mutation lock + create-probe verification must never race); a failure here must stop before the heading archive leg runs
    const result = await runMutation(
      deps,
      "todo.move",
      { uuid: child.uuid, project: { uuid: project ?? "" } },
      legOptions,
    );
    reparented.push({ uuid: child.uuid, title: child.title, result });
    if (result.kind !== "ok") {
      return {
        heading: {
          kind: "blocked",
          op: "project.archive-heading",
          reason: "hazard",
          hazard: "H-HEADING-CHILDREN",
          detail:
            `reparent leg failed for ${child.title} (${child.uuid}) — the heading was NOT ` +
            "archived; already-moved children stay at the project root",
          remediation: "fix the failing child (see its result), then re-run",
        },
        reparented,
      };
    }
  }
  const heading = await runMutation(deps, "project.archive-heading", params, {
    ...options,
    txn: { id: txnId, role: "summary" },
  });
  return { heading, reparented };
}

/**
 * ONE composite mutation lock for the whole verb (ruling 2026-09-05, #676): the
 * child candidates are read BEFORE the unarchive clears the heading's stopDate
 * (the cascade window is what identifies them), and each reopen is its own leg.
 * A concurrent write to one of those rows between the census and its reopen is
 * exactly the interleave the lock exists to exclude. A dry run never takes it.
 */
export function runHeadingUnarchive(
  deps: WriteDeps,
  params: HeadingUnarchiveParams,
  options: WriteOptions = {},
): Promise<HeadingUnarchiveResult> {
  if (options.dryRun === true) return runHeadingUnarchiveUnlocked(deps, params, options);
  return runLockedComposite(
    deps,
    "project.unarchive-heading",
    () => runHeadingUnarchiveUnlocked(deps, params, options),
    (contention) => ({
      heading: {
        kind: "blocked",
        op: "project.unarchive-heading",
        reason: "lock",
        detail: contention.detail,
        remediation: contention.remediation,
      },
      children: [],
    }),
  );
}

async function runHeadingUnarchiveUnlocked(
  deps: WriteDeps,
  params: HeadingUnarchiveParams,
  options: WriteOptions = {},
): Promise<HeadingUnarchiveResult> {
  params = { ...params, uuid: resolveTaskUuidPrefix(deps.db, params.uuid) };
  const { restoreChildren, ...rest } = params as HeadingUnarchiveParams & Record<string, unknown>;
  void rest;
  // Candidates BEFORE the unarchive clears the heading's stopDate.
  const candidates =
    restoreChildren === true
      ? (deps.db
          .prepare(
            `SELECT c.uuid, c.title FROM TMTask c
             JOIN TMTask h ON h.uuid = ?
             WHERE c.trashed = 0 AND c.type = 0 AND c.status != 0 AND c.heading = h.uuid
               AND c.stopDate IS NOT NULL AND h.stopDate IS NOT NULL
               AND abs(c.stopDate - h.stopDate) < ?`,
          )
          .all(params.uuid, CASCADE_WINDOW_SECONDS) as { uuid: string; title: string }[])
      : [];

  const txnId = `txn-${(deps.now?.() ?? new Date()).getTime().toString(36)}-${process.pid.toString(36)}`;
  const heading = await runMutation(
    deps,
    "project.unarchive-heading",
    { uuid: params.uuid },
    candidates.length > 0 ? { ...options, txn: { id: txnId, role: "summary" } } : options,
  );
  const children: HeadingUnarchiveResult["children"] = [];
  if (heading.kind === "ok") {
    for (const child of candidates) {
      // child reopens must land one at a time (mutation lock + create-probe verification must never race); an early failure also needs to stop the remaining legs
      const result = await runMutation(
        deps,
        "todo.reopen",
        { uuid: child.uuid },
        { ...options, txn: { id: txnId, role: "leg" } },
      );
      children.push({ uuid: child.uuid, title: child.title, result });
      if (result.kind !== "ok") break;
    }
  }
  return { heading, children };
}
