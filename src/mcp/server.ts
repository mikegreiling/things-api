/**
 * MCP surface over ThingsClient — the third thin layer (CLI, library, MCP),
 * all consuming the same client. Read tools return the library's JSON objects
 * verbatim; mutation/move tools frame their result the same way the CLI's wire
 * envelope does (docs/contract.md) — a success drops the internal discriminator
 * (via mutationWireData), a dry-run emits the bare plan, and batch lines flatten
 * to the string-`outcome` JSONL shape. Mutation failures surface as MCP tool
 * errors carrying the machine-readable code + the remediation text the guards
 * produce. Nothing here contains Things logic.
 *
 * Tool descriptions and the server instructions follow the consumer-voice
 * contract in docs/design/surface-copy.md: behavior and side effects only,
 * no pipeline/audit/lab vocabulary (enforced by test/mcp/server.test.ts).
 *
 * Serve over stdio with `things mcp`.
 */
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  ALL_DESC,
  AREA_FILTER_DESC,
  AREA_LIMIT_DESC,
  AREA_PREVIEW_LIMIT,
  blockedCode,
  buildUpdatePatch,
  capabilitiesTable,
  DATE_FORMAT,
  DEFAULT_LIST_LIMIT,
  diagnose,
  FILTER_CONTRACT,
  FULL_DESC,
  hasTagPresence,
  isLooseRef,
  isValidTimeZone,
  LIMIT_DESC,
  looseShadowNotice,
  MCP_UPDATE_LABELS,
  MCP_WHEN_LABELS,
  mutationWireData,
  NOTES_FORMAT,
  noUuidMatch,
  omitEmpty,
  OMIT_EMPTY_NOTE,
  OP_ID_RE,
  opResult,
  outcomeFailed,
  rescueStatus,
  OPERATION_KINDS,
  openThings,
  readAllowed,
  readCapability,
  uiAllowed,
  uiCapability,
  writeAllowed,
  writeCapability,
  type ReadCapability,
  type UiCapability,
  type WriteCapability,
  PKG_VERSION,
  PROJECT_LIMIT_DESC,
  PROJECT_PREVIEW_LIMIT,
  REF_FORMAT,
  REF_RULE_NOTE,
  ReferenceResolutionError,
  REMINDER_FORMAT,
  RESOLUTION_DATE_FORMAT,
  schemaWarnings,
  shapeReadPayload,
  withTodayBucketTotals,
  withAreaBucketTotals,
  withSectionTotals,
  withUpcomingBlockTotals,
  splitWhenSugar,
  tagFilterFields,
  tagFlagConflict,
  validateViewArgs,
  verifyFailedCode,
  WHEN_VALUES,
  type BatchItemResult,
  type BatchOp,
  type ChecklistEdit,
  type DisruptionTier,
  type ErrorCode,
  type HeadingPlacement,
  type IsoDate,
  type MonthlyAnchor,
  type MovePosition,
  type MoveResult,
  type MutationResult,
  type OpenOptions,
  type OperationKind,
  type ProjectMoveDestination,
  type ProjectMoveRequest,
  type RepeatFrequency,
  type RepeatRuleParams,
  type ReorderRequest,
  type ReorderResult,
  type TodoMoveDestination,
  type TodoMoveRequest,
  type TagPresence,
  type ThingsClient,
  type Truncation,
  type ViewFilterMeta,
  type ViewName,
  type Weekday,
  type WriteOptions,
  type YearlyAnchor,
} from "../index.ts";

export interface McpServerOptions {
  dbPath?: string;
  /**
   * The disruption ceiling for EVERY write this server makes, fixed for the
   * whole process lifetime (set once by `things mcp`'s startup flags). Caps
   * vector selection exactly like the CLI's per-call --allow-disruptive /
   * --allow-very-disruptive, but there is no per-request escalation over MCP.
   * Undefined leaves the config profile's default in force.
   */
  maxDisruption?: DisruptionTier;
  /**
   * Container scope for this server: a ref (uuid / uuid-prefix / unique area or
   * project name) jailing EVERY tool call to one container. This is the real
   * trust boundary — fixed at daemon spawn by whoever controls the launch, and
   * no tool can unscope. It OUTRANKS `THINGS_API_SCOPE` (an agent that can set
   * env must not override the launcher's flag). Unresolvable → the server
   * refuses to start. See docs/design/container-scope.md.
   */
  scope?: string;
  /** Test seam: forwarded to openThings (fake vectors, pinned clock, env). */
  openOptions?: OpenOptions;
  /**
   * Test seam: the startup capability survey (docs/design/permissions-doctrine.md,
   * Article II). Real servers run the prompt-free survey once at startup; tests
   * substitute a fixed verdict so a cell's outcome never depends on the
   * developer's own macOS grants.
   */
  capability?: BakedCapability;
  /** Where the one startup warning line goes. Default: stderr. */
  onStartupWarning?: (line: string) => void;
}

/**
 * What this server may do, decided ONCE before the first tool call
 * (docs/design/permissions-doctrine.md, Article II).
 *
 * A daemon is exactly the wrong place to discover a missing grant: nobody is
 * watching its stderr, a per-call re-survey would let capability change under
 * an agent mid-conversation, and the grants a daemon holds are its LAUNCHER's,
 * fixed for the process's whole life — a `things setup` run afterwards changes
 * nothing until the daemon is restarted. So the verdict is baked: stated in the
 * server instructions, enforced immediately on tools whose vector class is
 * absent, and remediated with "kill the server, run setup, restart it".
 */
export interface BakedCapability {
  read: ReadCapability;
  write: WriteCapability;
  ui: UiCapability;
}

/**
 * The vector class a tool needs. `none` is the diagnostic set — `doctor`,
 * `capabilities`, `op_result` — which must answer on exactly the broken machine
 * where someone is trying to find out what is wrong, and which touch no live
 * library between them.
 */
type ToolClass = "none" | "read" | "write" | "ui";

/** Tools that mutate through the app. Everything unlisted is a plain read. */
const WRITE_TOOLS = new Set([
  "add_todo",
  "update",
  "set_status",
  "move_todo",
  "set_tags",
  "edit_checklist",
  "delete",
  "restore_item",
  "heading",
  "clear_reminder",
  "duplicate_item",
  "clone_item",
  "add_project",
  "move_project",
  "add_area",
  "add_tag",
  "log_now",
  "run_operation",
  "batch",
  "reorder",
  "undo",
]);

/**
 * Tools with NO headless spelling at all — every path through them drives the
 * Things window. A tool that merely *can* reach a GUI op (`heading`'s promote,
 * `reorder`'s areas) is NOT listed: those have working headless branches, and
 * the pipeline's own Article IV gate refuses the GUI ones per call.
 */
const UI_TOOLS = new Set(["repeat", "convert_to_project"]);

/** The always-available diagnostics. */
// `rescue_status` is diagnostic rather than ui-class DELIBERATELY: it reports
// the GUI capability verdict as data instead of being refused by it, which is
// the only way it can answer the question it exists for — "why did that write
// fail, and can anything be done from here?" — on a machine whose GUI access is
// what broke. Its two ACTION siblings are CLI-only and appear on no MCP surface.
const DIAGNOSTIC_TOOLS = new Set(["doctor", "capabilities", "op_result", "rescue_status"]);

function toolClass(name: string): ToolClass {
  if (DIAGNOSTIC_TOOLS.has(name)) return "none";
  if (UI_TOOLS.has(name)) return "ui";
  if (WRITE_TOOLS.has(name)) return "write";
  return "read";
}

/** The one remediation every baked refusal ends with. */
const RESTART_REMEDIATION =
  "this server surveyed its permissions once at startup and does not re-check them, because a " +
  "grant made now would attach to whoever launched it: stop this server, run the setup command " +
  "above at the machine, then start it again.";

/** The vector classes this server can actually serve, for the instructions. */
function availableClasses(capability: BakedCapability): string[] {
  const available: string[] = [];
  if (readAllowed(capability.read)) available.push("read");
  if (writeAllowed(capability.write)) available.push("write");
  if (uiAllowed(capability.ui)) available.push("gui-driving");
  return available;
}

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

function jsonResult(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

/**
 * A compound outcome whose payload is the full per-item account but where part
 * of the work did not land: the same payload, flagged as an error — the MCP
 * twin of a CLI command that prints its account and exits nonzero.
 */
function failedResult(result: ToolResult): ToolResult {
  return { ...result, isError: true };
}

/** True when any per-child leg of a compound (reopen / unarchive) did not land. */
function anyChildFailed(children: readonly { result: { kind: string } }[]): boolean {
  return children.some((c) => c.result.kind !== "ok" && c.result.kind !== "dry-run");
}

/**
 * A read result: like {@link jsonResult}, but the entity payload passes through
 * the omit-empty transform (docs/design/contracts.md) so an empty optional
 * field is absent, not null/[]. Mutation results keep their own shape and use
 * jsonResult directly.
 */
function readResult(data: unknown): ToolResult {
  return jsonResult(omitEmpty(data));
}

/**
 * A read result carrying truncation metadata: the data (already limited) in
 * the first content block, and a second block with the {@link Truncation}
 * numbers plus a one-line note the agent can read when rows were dropped. `meta`
 * merges extra whole-view metadata into that second block — the today view's
 * `counts` aggregate (the analog of the CLI envelope's `meta.counts`), so `data`
 * stays pure domain rows.
 */
function truncatedResult(
  data: unknown,
  truncation: Truncation,
  meta?: Record<string, unknown>,
): ToolResult {
  const note = truncation.truncated
    ? `showing ${truncation.shown} of ${truncation.total} items — pass limit (or all: true) to see more`
    : undefined;
  return {
    content: [
      { type: "text", text: JSON.stringify(omitEmpty(data)) },
      {
        type: "text",
        text: JSON.stringify({ truncation, ...meta, ...(note !== undefined && { note }) }),
      },
    ],
  };
}

/**
 * Grouped read result (anytime/someday): the per-block-truncated sections (each
 * capped section carrying its inline `total`, R1) plus a second block carrying
 * the WHOLE-VIEW {@link Truncation} rollup and, when anything was hidden, a
 * one-line note the agent can read. The pre-v2 `blocks[]` sidecar is retired —
 * completeness rides each section's inline `total` (doctrine v2 PR 5).
 */
function groupedResult(data: unknown, truncation: Truncation): ToolResult {
  const note = truncation.truncated
    ? "some blocks are previews — raise area_limit/project_limit for more per block, or all: true for every item"
    : undefined;
  return {
    content: [
      { type: "text", text: JSON.stringify(omitEmpty(data)) },
      { type: "text", text: JSON.stringify({ truncation, ...(note !== undefined && { note }) }) },
    ],
  };
}

/**
 * Resolve one MCP cap (limit / area_limit / project_limit) against `all` into a
 * row cap for the client: `null` = every row, `"conflict"` when an explicit
 * value is combined with `all: true` (the tool returns a usage error), else the
 * value or the default. The client re-applies the same semantics on what it
 * receives; this copy owns the conflict detection the MCP surface reports.
 */
function resolveCap(
  value: number | undefined,
  all: boolean | undefined,
  defaultLimit: number,
): number | null | "conflict" {
  if (all === true && value !== undefined) return "conflict";
  if (all === true) return null;
  return value ?? defaultLimit;
}

/**
 * Resolve MCP limit/all (flat read tools) into a row cap (null = every row).
 * all:true wins: it lifts the cap and takes precedence over a limit passed
 * alongside it — an explicit "everything" request resolves the contradiction
 * rather than erroring — so the pair is never a usage error on the flat tools.
 */
function resolveLimit(args: {
  limit?: number | undefined;
  all?: boolean | undefined;
}): number | null {
  if (args.all === true) return null;
  return args.limit ?? DEFAULT_LIST_LIMIT;
}

/** Precedence notes appended to `limit`/`all` wherever a flat tool accepts both. */
const LIMIT_IGNORED_NOTE = "ignored when all is set";
const ALL_WINS_NOTE = "wins over limit if both are set";

/** Shared limit/all input schema fragment for the flat read tools. */
const limitShape = {
  limit: z.number().int().min(1).optional().describe(`${LIMIT_DESC}; ${LIMIT_IGNORED_NOTE}`),
  all: z.boolean().optional().describe(`${ALL_DESC}; ${ALL_WINS_NOTE}`),
};

/**
 * The per-call time-zone knob for date-sensitive tools: an IANA zone that
 * evaluates every date boundary (today/evening/upcoming/logbook/overdue/…) for
 * the consumer's calendar, overriding the server's THINGS_TZ for THIS call.
 */
const TZ_DESC =
  "IANA time zone (e.g. Asia/Tokyo) to evaluate date boundaries in for this call — " +
  "overrides the server default. Reminder times stay wall-clock and are never shifted.";
const tzShape = { tz: z.string().optional().describe(TZ_DESC) };

/** A usage result when `tz` is present but not a recognized IANA zone; null when it is valid/absent. */
function badTz(tz: string | undefined): ToolResult | null {
  if (tz !== undefined && !isValidTimeZone(tz)) {
    return usage(
      `tz is not a valid IANA time zone: "${tz}" — expected e.g. "America/New_York" or "Asia/Tokyo"`,
    );
  }
  return null;
}

function errorResult(error: {
  code: ErrorCode;
  message: string;
  likelyCause?: string;
  remediation?: string;
  /**
   * Machine-readable failure context, mirroring the CLI envelope's `error.detail`:
   * disambiguation candidates / suggestions, and — on a failed GUI drive — the
   * step account (`steps`), which a failure always carries (#632).
   */
  details?: {
    candidates?: unknown[];
    suggestions?: string[];
    steps?: string[];
    [field: string]: unknown;
  };
}): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(error) }], isError: true };
}

function usage(message: string): ToolResult {
  return errorResult({ code: "usage", message });
}

/**
 * Map a mutation outcome to an MCP result (errors carry remediation). Framing
 * mirrors the CLI wire (docs/contract.md, phase-2 alignment): a SUCCESS drops
 * the internal success discriminator via {@link mutationWireData} (call success
 * is the tool result's own not-an-error signal — the payload carries no `kind`),
 * and a dry-run returns the bare plan (the CLI's `mutation-plan` data). Failures
 * stay tool errors carrying the machine-readable code.
 */
function mutationResult(result: MutationResult | ReorderResult): ToolResult {
  switch (result.kind) {
    case "ok":
      return jsonResult(mutationWireData(result));
    case "dry-run":
      return jsonResult(result.plan);
    case "blocked":
      return errorResult({
        code: blockedCode(result),
        message: result.detail,
        ...(result.likelyCause !== undefined && { likelyCause: result.likelyCause }),
        remediation: result.remediation,
      });
    case "verify-failed":
      return errorResult({
        code: verifyFailedCode(result),
        message: result.detail,
        ...(result.likelyCause !== undefined && { likelyCause: result.likelyCause }),
        ...(result.hint !== undefined && { remediation: result.hint }),
        // A FAILURE always carries the drive's step account (#632). A SUCCESS
        // never does over MCP: there is no per-tool `verbose` argument, because
        // adding one to every write tool would cost every agent the schema text
        // on every call — the exact context tax this change removes. An agent
        // that wants the steps of a change that already succeeded reads them
        // from the change history with `op_result`.
        ...(result.steps !== undefined && { details: { steps: result.steps } }),
      });
    case "unsupported":
      return errorResult({
        code: "unsupported",
        message: `${result.op} is not supported`,
        remediation: JSON.stringify(result.considered),
      });
    case "bounce-aborted":
      return errorResult({
        code: "bounce-aborted",
        message: result.detail,
        remediation: `placed: ${result.placed.join(",") || "none"}; remaining: ${result.remaining.join(",")}`,
      });
  }
}

/**
 * Map a move/reorder orchestrator outcome to an MCP result (spec §4/§7). Framing
 * mirrors {@link mutationResult}: a `move-ok` drops the internal discriminator
 * (the placement-honesty `note` and every `membership`/`placement` field — with
 * their own `touched`/`warnings` disclosures — pass through), and a dry-run
 * returns the bare plan.
 */
function moveResult(result: MoveResult): ToolResult {
  switch (result.kind) {
    case "move-ok":
      return jsonResult(mutationWireData(result));
    case "move-dry-run":
      return jsonResult(result.plan);
    case "move-refused":
      return errorResult({
        // A hoisted placement block names its hazard — surface the canonical
        // `blocked:<hazard>` code, matching a direct reorder hazard block.
        code:
          result.hazard !== undefined
            ? blockedCode({ hazard: result.hazard, reason: "hazard" })
            : result.refusal,
        message: result.detail,
        ...(result.remediation !== undefined && { remediation: result.remediation }),
        ...(result.candidates !== undefined && { details: { candidates: result.candidates } }),
      });
    case "move-leg-failed":
      return errorResult({
        code: "verify-failed",
        message: result.detail,
        remediation: `completed ${result.completed.length} leg(s) before the failure`,
      });
    case "move-placement-failed":
      return errorResult({
        code: "verify-failed:placement",
        message: result.detail,
        details: { movees: result.movees, membership: result.membership, failed: result.failed },
      });
  }
}

/**
 * Flatten one batch line to the wire shape (docs/contract.md — the JSONL grammar
 * shared with the CLI): the internal `outcome` union object collapses to one
 * level. `outcome` becomes its tag as a plain string (`"ok"`, `"blocked"`,
 * `"dry-run"`, `"already-applied"`, …), and every variant field (uuid, detail,
 * plan, expected, observed, …) sits as a sibling of the line-level keys. The
 * outcome's own `op` duplicates the line-level `op`, so it is dropped — no
 * variant field name collides with a line-level key.
 */
function flattenBatchLine(r: BatchItemResult): Record<string, unknown> {
  const { index, op, outcome, tempId, boundUuid, opId } = r;
  const { kind, op: _outcomeOp, ...variant } = outcome;
  return {
    index,
    op,
    outcome: kind,
    ...variant,
    ...(tempId !== undefined && { tempId }),
    ...(boundUuid !== undefined && { boundUuid }),
    ...(opId !== undefined && { opId }),
  };
}

/** Build a MovePosition from the shared MCP position args (null when none). */
function movePositionArgs(args: {
  first?: boolean | undefined;
  last?: boolean | undefined;
  before?: string | undefined;
  after?: string | undefined;
}): MovePosition | undefined | "conflict" {
  const chosen = [
    args.first === true,
    args.last === true,
    args.before !== undefined,
    args.after !== undefined,
  ].filter(Boolean).length;
  if (chosen > 1) return "conflict";
  if (args.first === true) return { at: "first" };
  if (args.last === true) return { at: "last" };
  if (args.before !== undefined) return { before: args.before };
  if (args.after !== undefined) return { after: args.after };
  return undefined;
}

/** The universal-reorder anchor grammar (start/end/before/after → MovePosition). */
function reorderPositionArgs(args: {
  start?: boolean | undefined;
  end?: boolean | undefined;
  before?: string | undefined;
  after?: string | undefined;
}): MovePosition | undefined | "conflict" {
  const chosen = [
    args.start === true,
    args.end === true,
    args.before !== undefined,
    args.after !== undefined,
  ].filter(Boolean).length;
  if (chosen > 1) return "conflict";
  if (args.start === true) return { at: "first" };
  if (args.end === true) return { at: "last" };
  if (args.before !== undefined) return { before: args.before };
  if (args.after !== undefined) return { after: args.after };
  return undefined;
}

/** The shared position input schema for the move tools. */
const positionShape = {
  first: z.boolean().optional().describe("place the block at the top of its bucket"),
  last: z.boolean().optional().describe("place the block at the bottom of its bucket"),
  before: z
    .string()
    .optional()
    .describe("place the block immediately before this item (same bucket)"),
  after: z
    .string()
    .optional()
    .describe("place the block immediately after this item (same bucket)"),
};

const READ_ONLY = { readOnlyHint: true } as const;
const NON_DESTRUCTIVE = { destructiveHint: false } as const;
const DESTRUCTIVE = { destructiveHint: true } as const;

/**
 * The three tag-filter inputs shared by every tag-accepting tool. `tag` is an
 * ARRAY — repeat a tag to AND several together (both keep hierarchy-descendant
 * expansion, which `exact_tag` disables). In FLAT views (read_view, search, and
 * the projects list of list_collections) `tag` honors container inheritance; in
 * the SINGLE-CONTAINER tools (get_project, get_area) it matches a tag carried
 * DIRECTLY on the item — that container's own inherited tags are ignored (every
 * child inherits them, so an inheritance-inclusive match would be vacuous).
 */
const tagOnlyShape = {
  tag: z
    .array(z.string())
    .optional()
    .describe(
      `Filter by tag (${REF_FORMAT}); repeat to AND several tags. Matches a direct, ` +
        "container-inherited, or descendant tag (in a container tool the container's own " +
        "inherited tags are ignored — the tag must be on the item itself)",
    ),
  exact_tag: z
    .boolean()
    .optional()
    .describe("Match only the named tag(s), not their nested children"),
  untagged: z
    .boolean()
    .optional()
    .describe(
      "Only items with no tag (direct or inherited); not combinable with tag/exact_tag " +
        "(in a container tool: no tag on the item itself, ignoring inherited tags)",
    ),
};

const tagFilterShape = {
  ...tagOnlyShape,
  overdue: z
    .boolean()
    .optional()
    .describe("Only open items past their deadline (due today is not overdue)"),
};

/** The parsed shape of the three tag-filter inputs on any tag-accepting tool. */
interface TagArgs {
  tag?: string[] | undefined;
  exact_tag?: boolean | undefined;
  untagged?: boolean | undefined;
}

/**
 * Map the MCP tool's snake_case tag inputs onto the shared {@link TagPresence}
 * shape (canonical CLI-flag spelling) so the one set of contract predicates —
 * {@link hasTagPresence}, {@link tagFlagConflict}, {@link tagFilterFields},
 * {@link validateViewArgs} — serves both surfaces. The only difference is
 * `exact_tag` → `exactTag`.
 */
function tagPresence(args: TagArgs): TagPresence {
  return {
    ...(args.tag !== undefined && { tag: args.tag }),
    ...(args.exact_tag !== undefined && { exactTag: args.exact_tag }),
    ...(args.untagged !== undefined && { untagged: args.untagged }),
  };
}

/** The MCP-voiced usage copy for the tag-filter mutual-exclusivity conflict. */
const MCP_UNTAGGED_CONFLICT = "untagged does not combine with tag/exact_tag";

const dryRunShape = {
  dry_run: z.boolean().optional().describe("Preview the planned change without applying anything"),
};

const preserveModifiedShape = {
  preserve_modified: z
    .boolean()
    .optional()
    .describe(
      "Keep this change off the modification-date timeline: capture each pre-existing edited " +
        "item's modification date and restore it (to the whole second) after the change, so a " +
        "changes/watch query keyed on it does not surface the edit. A no-op on a pure create. " +
        "Safe with Things Cloud: the restored date syncs to your other devices and stays put, so " +
        "the item stays off the timeline everywhere — unless another device edits the same item " +
        "at nearly the same time, which re-dates it.",
    ),
};

/**
 * The per-call idempotency key for a single write tool — the analogue of a batch
 * line's op_id. A resubmission carrying the same key is recognized as already
 * applied (a prior change recorded under that key) and is not re-run. Spread
 * into every write tool whose call records ONE result — the single mutations,
 * and the multi-step verbs that record one summary (the repeating-series tool,
 * the template-target status/exception writes) — but not the variadic
 * move/reorder tools, whose idempotency is the batch-shaped per-line op_id.
 */
const opIdShape = {
  op_id: z
    .string()
    .optional()
    .describe(
      "Idempotency key: a resubmission with the same key is recognized as already applied " +
        "and not re-run (matches [A-Za-z0-9_-], 1-64 chars). Pass one on any write you might " +
        "retry. If the call times out, do NOT read the item and guess and do NOT re-send it — " +
        "call op_result with this key. A resubmission sent while the first is still running is " +
        "refused, not executed",
    ),
};

/**
 * The per-call opt-in for the tools that reach a change only by driving the
 * local Things app's accessibility interface. Shared by `repeat`, the
 * `convert_to_project` tool, the heading tool's `promote_heading` action, and
 * the `areas` reorder scope.
 */
const driveGuiShape = {
  dangerously_drive_gui: z
    .boolean()
    .optional()
    .describe(
      "Required: this drives the local Things app through its accessibility interface to " +
        "make a change the app offers nowhere else. It briefly interacts with the app's UI " +
        "on the machine running this server, and must be turned on first with `things config " +
        "set ui-enabled true`. Intended for a dedicated always-on Mac.",
    ),
};

/** How a tag value may be expressed on any tag-accepting tool. */
const TAG_REF_FORMAT =
  "each a tag name or a parent/child path; must exist unless create_tags is set";

/** create_tags param, shared by every tag-accepting write tool. */
const createTagsShape = {
  create_tags: z
    .boolean()
    .optional()
    .describe(
      "Create any named tag that does not exist yet (nesting parent/child) before applying, " +
        "instead of stopping on an unknown tag",
    ),
};

const containerRef = (ref: string): { uuid: string; title: string } => ({ uuid: ref, title: ref });

/**
 * The `loose` reserved-word disclosure for the area-filtered read tools
 * (read_view, search — the same advisory the CLI surfaces, #333/#346). `loose`
 * ALWAYS addresses the null area; when a real area named "Loose" shadows the
 * reserved word this names it (by uuid) so it stays targetable. Returns
 * undefined when the ref is not the reserved word, or nothing shadows it.
 * (get_area reads its disclosure from the area-view result's own `notice`.)
 */
function looseAreaWarnings(c: ThingsClient, areaRef: string | undefined): string[] | undefined {
  if (areaRef === undefined || !isLooseRef(areaRef)) return undefined;
  const shadow = c.read.areas().find((a) => isLooseRef(a.title));
  return shadow !== undefined ? [looseShadowNotice(shadow.uuid)] : undefined;
}

/** Cap on project titles inlined into the server instructions. */
const INSTRUCTIONS_MAX_PROJECTS = 100;

/** A tag's display label: nested tags show `parent > child`. */
const tagLabel = (t: { title: string; parent: string | null }): string =>
  t.parent === null ? t.title : `${t.parent} > ${t.title}`;

/**
 * Live-inventory preamble: conventions plus the user's actual areas, tags,
 * and open projects, read once at server start so models can reference real
 * names without a discovery round-trip. Degrades to conventions-only when
 * the database is not readable.
 */
function buildInstructions(getClient: () => ThingsClient, capability: BakedCapability): string {
  const lines = [
    "This server reads and modifies the user's Things 3 data: to-dos, projects, areas, and tags.",
    "",
    "Conventions:",
    "- Items are identified by uuid (returned by every read tool); uuid parameters accept " +
      "unique prefixes of at least 6 characters (ambiguity returns an error listing the " +
      "candidates); a Things share link (things:///show?id=<uuid>) is also accepted and " +
      "stripped to its id. Where a parameter says " +
      `"${REF_FORMAT}", projects, areas, and tags may also be referenced by exact name.`,
    "- References must name existing items; unknown or ambiguous references return an error " +
      "rather than being guessed at. Create missing tags/areas/projects first (add_tag, " +
      "add_area, add_project).",
    `- Scheduling vocabulary: when = ${WHEN_VALUES}; deadlines are ${DATE_FORMAT}; reminders ` +
      `are ${REMINDER_FORMAT}. Resolve relative calendar phrases against the Calendar context ` +
      `below (or a date-sensitive read result's meta.clock.today), then pass the explicit date.`,
    `- Notes vocabulary: the notes field is ${NOTES_FORMAT}. Newlines are kept as written, so ` +
      `pass a multi-line body directly rather than flattening it into one line.`,
    "- Every write tool accepts dry_run: true to preview the change without applying it. " +
      "A preview creates no state, so later calls cannot reference an item that only appeared in " +
      "a dry-run result. Operations with cascading or permanent effects require the explicit " +
      "confirmation parameter named in their description; refused calls return an error saying " +
      "what to pass.",
    "- Read-result semantics: an item's tags are its direct tags; its effective tags also include " +
      "tags inherited from its containing project and area. The today and evening markers are " +
      "present only for an item in Today (evening implies today); an unscheduled start=active item " +
      "is in Anytime and carries neither. Completing an item makes it findable in Logbook.",
    "- For capped reads, pass limit to cap rows or all: true for everything; if both are set, all wins.",
    `- Read results are compact: ${OMIT_EMPTY_NOTE}`,
  ];
  // What this server may do, decided once at startup and true for its whole
  // life (permissions doctrine, Article II). Stated up front so an agent plans
  // around the real surface instead of discovering it one refusal at a time.
  const available = availableClasses(capability);
  const missing: string[] = [];
  if (!readAllowed(capability.read)) missing.push(`reads — ${capability.read.detail}`);
  if (!writeAllowed(capability.write)) missing.push(`changes — ${capability.write.detail}`);
  if (!uiAllowed(capability.ui)) missing.push(`GUI-driven operations — ${capability.ui.detail}`);
  lines.push(
    "",
    "Permissions (checked once at server start, fixed for this server's lifetime):",
    `- Available here: ${available.length > 0 ? available.join(", ") : "nothing — every tool below refuses"}.`,
    ...(missing.length > 0
      ? [
          `- Unavailable here: ${missing.join("; ")}.`,
          "- Tools needing an unavailable capability refuse immediately rather than trying and " +
            "raising a macOS permission dialog nobody is present to answer. Remediation for each " +
            "is in its refusal. These grants attach to whichever process launched this server, so " +
            "they cannot change while it runs: the fix is always stop the server, run the named " +
            "setup command at the machine, start it again.",
        ]
      : ["- Nothing is missing; no tool will refuse for want of a permission."]),
  );
  try {
    const c = getClient();
    // Under a container scope the inventory below is already limited to in-scope
    // containers (the client filters areas/projects), so out-of-scope names are
    // never embedded here. State the scope plainly so the agent knows its bounds.
    if (c.scope !== undefined) {
      lines.push(
        "",
        `Scope: this server is limited to the ${c.scope.kind} "${c.scope.title}". Only items ` +
          "within it are readable, and every change is confined to it; a reference naming anything " +
          "outside it returns not-found, exactly as a nonexistent reference does.",
      );
    }
    const areas = c.read.areas();
    const tags = c.read.tags();
    const projects = c.read.projects();
    const clock = c.clockMeta();
    const shown = projects.slice(0, INSTRUCTIONS_MAX_PROJECTS);
    const overflow = projects.length - shown.length;
    lines.push(
      "",
      "Current inventory (read at server start — refresh with list_collections):",
      ...(clock !== undefined
        ? [`- Calendar context at server start: ${JSON.stringify(clock)}`]
        : []),
      `- Areas (${areas.length}): ${areas.map((a) => a.title).join(", ") || "none"}`,
      `- Tags (${tags.length}): ${tags.map(tagLabel).join(", ") || "none"}`,
      `- Open projects (${projects.length}): ${shown.map((p) => p.title).join("; ") || "none"}` +
        (overflow > 0 ? `; …and ${overflow} more (list_collections for all)` : ""),
    );
  } catch {
    lines.push(
      "",
      "The Things database was not readable when this server started, so no area/tag/project " +
        "inventory is included. Run the doctor tool to diagnose, then list_collections for " +
        "the live inventory.",
    );
  }
  return lines.join("\n");
}

/** Build a checklist edit target from MCP args (index wins over title). */
function checklistTarget(args: { item?: string | undefined; index?: number | undefined }): {
  item?: string;
  index?: number;
} {
  return args.index !== undefined ? { index: args.index } : { item: args.item ?? "" };
}

/**
 * Derive the audit author for a client's writes from the MCP initialize
 * handshake's clientInfo.name: lowercased, every run of non-alphanumerics
 * collapsed to a single "-", leading/trailing dashes trimmed, capped at 32
 * characters. An absent (or empty-after-sanitizing) client name falls back to
 * the bare "mcp". The result is never caller-settable — it is the connecting
 * client's own identity, so each client's writes are attributed to it.
 */
const MCP_ACTOR_PREFIX = "mcp";
function deriveMcpActor(clientName: string | undefined): string {
  const slug = (clientName ?? "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 32)
    .replaceAll(/-+$/g, "");
  return slug === "" ? MCP_ACTOR_PREFIX : `${MCP_ACTOR_PREFIX}:${slug}`;
}

/** Validate an op_id (throwing RangeError → mapped to a `usage` tool error by `guard`). */
function assertOpId(opId: string): string {
  if (!OP_ID_RE.test(opId)) {
    throw new RangeError("op_id must match [A-Za-z0-9_-] and be 1-64 characters");
  }
  return opId;
}

/** The shape of the shared MCP write-tool args mapped into WriteOptions. */
interface WriteOptionArgs {
  dry_run?: boolean | undefined;
  verify_timeout_ms?: number | undefined;
  acknowledge_checklist_reset?: boolean | undefined;
  acknowledge_project_reopen?: boolean | undefined;
  dangerously_permanent?: boolean | undefined;
  acknowledge_tag_subtree?: boolean | undefined;
  allow_non_empty_area?: boolean | undefined;
  dangerously_drive_gui?: boolean | undefined;
  create_tags?: boolean | undefined;
  /** Keep the change off the modification-date timeline (restore each edited row's umd). */
  preserve_modified?: boolean | undefined;
  /** Per-call IANA zone (write tools that accept `when`): normalizes today/evening to the zone. */
  tz?: string | undefined;
  /** Single-op idempotency key (the single-mutation write tools). */
  op_id?: string | undefined;
}

export function createThingsMcpServer(options: McpServerOptions = {}): McpServer {
  // One lazily-opened client for the server's lifetime; SQLite read
  // snapshots are per-statement, so fresh reads see external commits.
  let client: ThingsClient | null = null;
  const getClient = (): ThingsClient => {
    client ??= openThings({
      ...(options.dbPath !== undefined && { dbPath: options.dbPath }),
      ...(options.scope !== undefined && { scope: options.scope }),
      ...options.openOptions,
    });
    return client;
  };

  // THE STARTUP BAKE (permissions doctrine, Article II). One prompt-free survey
  // before the transport is connected; the verdict then shapes the instructions
  // and gates the tools, and is never re-taken.
  const capability: BakedCapability = options.capability ?? {
    read: readCapability(options.dbPath !== undefined ? { dbPath: options.dbPath } : {}),
    // SURVEY: starting a server must never start the user's app as a side
    // effect. A closed Things reads as the liveness state; the write gate wakes
    // it when a change is actually dispatched (#617).
    write: writeCapability(),
    ui: uiCapability(),
  };
  const warn = options.onStartupWarning ?? ((line: string) => process.stderr.write(`${line}\n`));
  const unavailable = [
    ...(readAllowed(capability.read) ? [] : ["reads"]),
    ...(writeAllowed(capability.write) ? [] : ["changes"]),
    ...(uiAllowed(capability.ui) ? [] : ["GUI-driven operations"]),
  ];
  if (unavailable.length > 0) {
    warn(
      `things-api MCP: ${unavailable.join(", ")} unavailable on this machine — ` +
        `${capability.read.detail}; ${capability.write.detail}; ${capability.ui.detail}. ` +
        "Tools needing them refuse; restart this server after running setup.",
    );
  }

  const server = new McpServer(
    { name: "things-api", version: PKG_VERSION },
    { instructions: buildInstructions(getClient, capability) },
  );

  /**
   * The baked refusal for one tool class, or null when the class is served.
   * Article II in one function: the answer is the STARTUP verdict, quoted, with
   * the setup command and the restart rule — never a fresh probe, and never a
   * dispatch that could put a dialog on screen.
   */
  const bakedRefusal = (name: string): ToolResult | null => {
    switch (toolClass(name)) {
      case "none":
        return null;
      case "read":
        return readAllowed(capability.read)
          ? null
          : errorResult({
              code: "environment",
              message: `this tool reads the Things database, and ${capability.read.detail}`,
              remediation: [...capability.read.remediation, RESTART_REMEDIATION].join("; "),
            });
      case "write":
        // A write read-verifies, so it needs both classes; name the one that
        // is actually missing rather than a generic "cannot write".
        if (!readAllowed(capability.read)) {
          return errorResult({
            code: "environment",
            message: `this tool changes Things data and verifies the result by reading it back, and ${capability.read.detail}`,
            remediation: [...capability.read.remediation, RESTART_REMEDIATION].join("; "),
          });
        }
        return writeAllowed(capability.write)
          ? null
          : errorResult({
              code: "environment",
              message: `this tool changes Things data by driving the app, and ${capability.write.detail}`,
              remediation: [...capability.write.remediation, RESTART_REMEDIATION].join("; "),
            });
      case "ui":
        return uiAllowed(capability.ui)
          ? null
          : errorResult({
              code: "environment",
              message: `this tool is delivered by driving the Things window, and ${capability.ui.detail}`,
              remediation: [...capability.ui.remediation, RESTART_REMEDIATION].join("; "),
            });
    }
  };

  /**
   * `server.registerTool` with the baked gate in front of every callback. Every
   * registration below goes through this, so a tool cannot be added without a
   * class — {@link toolClass} defaults an unlisted name to `read`, the weakest
   * useful assumption, rather than to ungated.
   */
  const registerTool = ((name: string, config: never, cb: never) =>
    server.registerTool(name, config, ((...args: unknown[]) => {
      const refusal = bakedRefusal(name);
      if (refusal !== null) return refusal;
      return (cb as unknown as (...a: unknown[]) => unknown)(...args);
    }) as never)) as unknown as McpServer["registerTool"];

  // The audit author for every write on this connection, derived once from the
  // client's handshake identity (clientInfo.name). Read per call: clientInfo is
  // populated when the initialize handshake completes, before any tool can run.
  // Not caller-settable — no tool argument overrides it.
  const mcpActor = (): string => deriveMcpActor(server.server.getClientVersion()?.name);

  /** Translate the shared MCP write-tool args into pipeline WriteOptions. */
  const writeOptions = (args: WriteOptionArgs): WriteOptions => ({
    actor: mcpActor(),
    ...(options.maxDisruption !== undefined && { maxDisruption: options.maxDisruption }),
    ...(args.dry_run === true && { dryRun: true }),
    ...(args.verify_timeout_ms !== undefined && { verifyTimeoutMs: args.verify_timeout_ms }),
    ...(args.acknowledge_checklist_reset === true && { acknowledgeChecklistReset: true }),
    ...(args.acknowledge_project_reopen === true && { acknowledgeProjectReopen: true }),
    ...(args.dangerously_permanent === true && { dangerouslyPermanent: true }),
    ...(args.acknowledge_tag_subtree === true && { acknowledgeTagSubtree: true }),
    ...(args.allow_non_empty_area === true && { allowNonEmptyArea: true }),
    ...(args.dangerously_drive_gui === true && { dangerouslyDriveGui: true }),
    ...(args.create_tags === true && { createTags: true }),
    ...(args.preserve_modified === true && { preserveModified: true }),
    ...(args.tz !== undefined && { zone: args.tz }),
    ...(args.op_id !== undefined && { opId: assertOpId(args.op_id) }),
  });

  /** Run a handler, mapping environment/usage throws to tool errors. */
  const guard = async (fn: () => Promise<ToolResult> | ToolResult): Promise<ToolResult> => {
    try {
      return await fn();
    } catch (err) {
      // An unresolved reference (ambiguous or not-found uuid/partial-uuid/name)
      // carries machine-readable candidates so a consumer can disambiguate as
      // data, not by re-parsing the prose message.
      if (err instanceof ReferenceResolutionError) {
        return errorResult({
          code: err.code,
          message: err.message,
          details: { candidates: err.candidates },
        });
      }
      const message = err instanceof Error ? err.message : String(err);
      const code = err instanceof RangeError ? "usage" : "environment";
      return errorResult({ code, message });
    }
  };

  /**
   * A read handler wrapper: run through {@link guard}, then — on a successful
   * result — append a meta block carrying any non-blocking schema warning (the
   * same note the CLI prints), so a consumer sees when the Things database no
   * longer matches the validated schema and its data may be incomplete. No
   * block is added when the schema checks out or the read itself errored.
   *
   * `extraWarnings` folds in the read's own advisories (the `loose` reserved-word
   * shadow disclosure, an area-view's placement `notice`) so they reach the
   * consumer in the SAME `meta.warnings` array the CLI surfaces — schema warnings
   * first, then the read-specific notices.
   */
  const readGuard = async (
    fn: () => Promise<ToolResult> | ToolResult,
    tz?: string,
    extraMeta?: () => Record<string, unknown> | undefined,
    extraWarnings?: () => string[] | undefined,
  ): Promise<ToolResult> => {
    const result = await guard(fn);
    if (result.isError === true) return result;
    let warnings: string[] = [];
    let clock: ReturnType<ThingsClient["clockMeta"]>;
    try {
      const c = getClient();
      warnings = schemaWarnings(c.schemaStatus());
      // The clock honesty field for this call's effective zone (the per-call
      // tz over the server default) — present only when a consumer zone /
      // pinned now is in effect.
      clock = c.clockMeta(tz);
    } catch {
      warnings = [];
    }
    // Read-specific advisories the handler resolved (loose-shadow / area notice)
    // — merged AFTER the schema warnings, defensive against a DB read throwing.
    let readNotices: string[] = [];
    try {
      readNotices = extraWarnings?.() ?? [];
    } catch {
      readNotices = [];
    }
    const allWarnings = [...warnings, ...readNotices];
    // Extra additive meta the handler resolved during the read (e.g. the active
    // `area` filter) — evaluated AFTER fn ran, so a value it populated is seen.
    const extra = extraMeta?.() ?? {};
    const meta = {
      ...(allWarnings.length > 0 && { warnings: allWarnings }),
      ...(clock !== undefined && { clock }),
      ...extra,
    };
    if (Object.keys(meta).length === 0) return result;
    return {
      ...result,
      content: [...result.content, { type: "text", text: JSON.stringify({ meta }) }],
    };
  };

  /** Resolve a uuid to to-do/project for the type-generic item tools. */
  const itemType = (uuid: string): "to-do" | "project" => {
    const item = getClient().read.byUuid(uuid);
    if (item === null) throw new RangeError(`no item with uuid ${uuid}`);
    if (item.type === "heading") {
      throw new RangeError(`${uuid} is a heading — only to-dos and projects can be targeted`);
    }
    return item.type;
  };

  // ------------------------------------------------------------------ reads

  registerTool(
    "read_view",
    {
      description:
        "Read a Things list as the app presents it: today (two children buckets — " +
        "children.today and children.evening, evening expires daily; the whole-view " +
        "count due/overdue vs. other rides the result's second block), inbox, anytime, " +
        "upcoming, someday, logbook, trash, or deadlines (a flat items list of everything " +
        "carrying a deadline — to-dos and projects — in deadline order, most-overdue first; " +
        "repeating items appear at their next occurrence's projected deadline; scope with " +
        "today/overdue/project/area/tag), or repeaters (every repeating series in the " +
        "library — to-dos and projects — each carrying its decoded rule under " +
        "repeating.rule; series appear in no other view, which show the occurrences a " +
        "series spawns instead; paused and ended series are included; ordered by next " +
        "occurrence, the ones with none last). For upcoming, " +
        "horizon > 1 also includes future occurrences of repeating items (up to 10 each). " +
        "anytime/someday return sections in canonical order (area + items; null area = the " +
        "top-level block); children of someday/future-scheduled projects are excluded " +
        "from anytime — the project row represents them; someday lists each group's " +
        "project rows before its to-dos. Row-capped views (today/inbox/upcoming/logbook/trash) " +
        `return at most ${DEFAULT_LIST_LIMIT} items by default (raise with limit); ` +
        "anytime/someday always return every group and cap per block instead — " +
        `area_limit (default ${AREA_PREVIEW_LIMIT}) per area block, and on anytime ` +
        `project_limit (default ${PROJECT_PREVIEW_LIMIT}) per project block. ` +
        "all: true lifts every cap; the result's second block reports the counts. " +
        OMIT_EMPTY_NOTE +
        " " +
        REF_RULE_NOTE,
      inputSchema: {
        view: z.enum([
          "today",
          "inbox",
          "anytime",
          "upcoming",
          "someday",
          "logbook",
          "trash",
          "deadlines",
          "repeaters",
        ]),
        ...tagFilterShape,
        ...tzShape,
        area: z
          .string()
          .optional()
          .describe(`today/anytime/someday/upcoming/logbook/deadlines only: ${AREA_FILTER_DESC}`),
        today: z
          .boolean()
          .optional()
          .describe("deadlines only: keep only current Today members (This Evening included)"),
        project: z
          .string()
          .optional()
          .describe("deadlines only: restrict to one project's children (uuid or unique name)"),
        evening: z.boolean().optional().describe("today only: show only the This Evening section"),
        show_active_project_items: z
          .union([z.boolean(), z.number().int().min(1)])
          .optional()
          .describe(
            "someday only: include someday to-dos inside active projects, clustered per " +
              "project after each group; a number caps each project's list (true: every item)",
          ),
        active_project_items: z
          .union([z.boolean(), z.number().int().min(1)])
          .optional()
          .describe("compatibility alias for show_active_project_items"),
        horizon: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe("upcoming only: occurrences shown per repeating item (default 1)"),
        limit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(`flat views only (not anytime/someday): ${LIMIT_DESC}; ${LIMIT_IGNORED_NOTE}`),
        area_limit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(`anytime/someday only: ${AREA_LIMIT_DESC}`),
        project_limit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(`anytime only: ${PROJECT_LIMIT_DESC}`),
        all: z
          .boolean()
          .optional()
          .describe(
            "show everything (flat views: no row limit; anytime/someday: no per-block caps); " +
              ALL_WINS_NOTE,
          ),
        full: z.boolean().optional().describe(FULL_DESC),
      },
      annotations: READ_ONLY,
    },
    async (args) => {
      // The active `area` scope, resolved during the read and surfaced as the
      // additive `meta.filter` (the readGuard extra-meta thunk reads it after fn).
      let filterMeta: ViewFilterMeta | undefined;
      const full = args.full === true;
      return readGuard(
        () => {
          const badZone = badTz(args.tz);
          if (badZone !== null) return badZone;
          // Tag-conflict AND overdue-applicability both derive from the shared
          // contract: read_view honors overdue only on today/inbox/anytime/someday
          // (the current-work views), matching FILTER_CONTRACT.
          const validated = validateViewArgs(
            args.view as ViewName,
            { ...tagPresence(args), overdue: args.overdue },
            {
              untaggedConflict: MCP_UNTAGGED_CONFLICT,
              overdueRejected: `overdue applies to today/inbox/anytime/someday/deadlines, not ${args.view}`,
              overdueStatusWiden: "",
            },
          );
          if (!validated.ok) return usage(validated.message);
          // show_active_project_items is the preferred name; active_project_items
          // stays accepted as a compatibility alias.
          const showActiveProjectItems =
            args.show_active_project_items ?? args.active_project_items;
          const isGrouped = args.view === "anytime" || args.view === "someday";
          if (isGrouped && args.limit !== undefined) {
            return usage(
              `limit does not apply to ${args.view} — cap blocks with area_limit` +
                `${args.view === "anytime" ? "/project_limit" : ""}, or pass all: true`,
            );
          }
          if (!isGrouped && (args.area_limit !== undefined || args.project_limit !== undefined)) {
            return usage(
              `area_limit/project_limit apply only to anytime/someday, not ${args.view}`,
            );
          }
          if (args.view !== "someday" && showActiveProjectItems !== undefined) {
            return usage("show_active_project_items applies only to someday");
          }
          if (args.view !== "today" && args.evening === true) {
            return usage(`evening applies only to today, not ${args.view}`);
          }
          // The two deadlines-only scopes. `area`/`tag`/`overdue`/`limit` are
          // shared with the other flat views; `today`/`project` are not.
          if (args.view !== "deadlines" && args.today === true) {
            return usage(`today applies only to deadlines, not ${args.view}`);
          }
          if (args.view !== "deadlines" && args.project !== undefined) {
            return usage(`project applies only to deadlines, not ${args.view}`);
          }
          // The `area` filter applies to the area-carrying views only; inbox
          // (area-less captures) and trash have no area to scope by.
          if ((args.view === "inbox" || args.view === "trash") && args.area !== undefined) {
            return usage(
              `area applies to today/anytime/someday/upcoming/logbook, not ${args.view}`,
            );
          }
          if (args.view === "someday" && args.project_limit !== undefined) {
            return usage(
              "project_limit does not apply to someday — pass a number as show_active_project_items " +
                "to cap that section's project lists",
            );
          }
          const limit = resolveLimit(args);
          const areaLimit = resolveCap(args.area_limit, args.all, AREA_PREVIEW_LIMIT);
          const projectLimit = resolveCap(args.project_limit, args.all, PROJECT_PREVIEW_LIMIT);
          if (areaLimit === "conflict" || projectLimit === "conflict") {
            return usage("pass at most one of area_limit/project_limit / all");
          }
          const c = getClient();
          const filter = validated.filter;
          const zone = args.tz !== undefined ? { zone: args.tz } : {};
          // The `area` scope, threaded into the area-carrying views; the client
          // resolves it, applies the post-filter, and hands back the target for
          // the `meta.filter` annotation (captured into `filterMeta`).
          const area = args.area !== undefined ? { area: args.area } : {};
          switch (args.view) {
            case "today": {
              const {
                view,
                truncation,
                totals,
                filter: fm,
              } = c.read.today({
                ...filter,
                ...zone,
                ...area,
                ...(args.evening === true && { eveningOnly: true }),
                limit,
              });
              filterMeta = fm;
              // The data block is the two `children` bucket records (each with its
              // inline `total` when capped); the whole-view `counts` aggregate
              // rides the metadata block (the CLI meta.counts analog).
              return truncatedResult(
                withTodayBucketTotals(
                  shapeReadPayload("today", view, full, c.refPromoter()),
                  totals,
                ),
                truncation,
                { counts: view.counts },
              );
            }
            case "inbox": {
              const { items, truncation } = c.read.inbox({ ...filter, ...zone, limit });
              return truncatedResult(
                shapeReadPayload("inbox", items, full, c.refPromoter()),
                truncation,
              );
            }
            case "anytime": {
              const {
                view,
                truncation,
                sectionTotals,
                filter: fm,
              } = c.read.anytime({
                ...filter,
                ...zone,
                ...area,
                areaLimit,
                projectLimit,
              });
              filterMeta = fm;
              return groupedResult(
                withSectionTotals(
                  shapeReadPayload("anytime", view, full, c.refPromoter()),
                  sectionTotals,
                ),
                truncation,
              );
            }
            case "upcoming": {
              const {
                items,
                truncation,
                upcomingTotals,
                filter: fm,
              } = c.read.upcoming({
                ...filter,
                ...zone,
                ...area,
                ...(args.horizon !== undefined && { horizon: args.horizon }),
                limit,
              });
              filterMeta = fm;
              // The data block is the day-block `sections` array, each capped block
              // carrying its inline `total` (R1); the flat rollup rides truncation.
              return truncatedResult(
                withUpcomingBlockTotals(
                  shapeReadPayload("upcoming", items, full, c.refPromoter()),
                  upcomingTotals,
                ),
                truncation,
              );
            }
            case "someday": {
              const active = showActiveProjectItems;
              if (typeof active === "number" && args.all === true) {
                return usage("pass at most one of a numeric show_active_project_items / all");
              }
              const {
                view,
                truncation,
                sectionTotals,
                filter: fm,
              } = c.read.someday({
                ...filter,
                ...zone,
                ...area,
                ...((active === true || typeof active === "number") && {
                  activeProjectItems: true,
                }),
                areaLimit,
                // true = every item per project; a number caps each list.
                projectLimit: typeof active === "number" ? active : null,
              });
              filterMeta = fm;
              return groupedResult(
                withSectionTotals(
                  shapeReadPayload("someday", view, full, c.refPromoter()),
                  sectionTotals,
                ),
                truncation,
              );
            }
            case "logbook": {
              const {
                items,
                truncation,
                logging,
                filter: fm,
              } = c.read.logbook({
                ...filter,
                ...zone,
                ...area,
                limit,
              });
              filterMeta = fm;
              // The log-move cadence fact rides the metadata block (the CLI
              // meta.logging analog, exactly as today's counts do).
              return truncatedResult(
                shapeReadPayload("logbook", items, full, c.refPromoter()),
                truncation,
                { logging },
              );
            }
            case "trash": {
              const { items, truncation } = c.read.trash({ ...zone, limit });
              return truncatedResult(
                shapeReadPayload("trash", items, full, c.refPromoter()),
                truncation,
              );
            }
            case "deadlines": {
              // `project`/`area` scope inside the view (SQL), not the shared
              // area post-filter — so no `meta.filter` here (parity with search).
              const { items, truncation } = c.read.deadlines({
                ...filter,
                ...zone,
                ...(args.today === true && { todayOnly: true }),
                ...(args.project !== undefined && { project: args.project }),
                ...(args.area !== undefined && { area: args.area }),
                limit,
              });
              return truncatedResult(
                shapeReadPayload("deadlines", items, full, c.refPromoter()),
                truncation,
              );
            }
            case "repeaters": {
              const { items, truncation } = c.read.repeaters({ ...filter, ...zone, limit });
              return truncatedResult(
                shapeReadPayload("repeaters", items, full, c.refPromoter()),
                truncation,
              );
            }
          }
        },
        args.tz,
        () => (filterMeta !== undefined ? { filter: filterMeta } : undefined),
        () => looseAreaWarnings(getClient(), args.area),
      );
    },
  );

  registerTool(
    "search",
    {
      description:
        "Find items by title/notes substring. Returns open, untrashed items by default; " +
        "include more with logged/trashed/all. Scope with project/area/tag — scope " +
        "references must name existing items. " +
        OMIT_EMPTY_NOTE +
        " " +
        REF_RULE_NOTE,
      inputSchema: {
        query: z.string(),
        ...tagFilterShape,
        ...tzShape,
        project: z
          .string()
          .optional()
          .describe(`Restrict to one project's children (${REF_FORMAT})`),
        area: z
          .string()
          .optional()
          .describe(
            `Restrict to one area's subtree — its direct items plus its projects' children (${REF_FORMAT}, or \`loose\` for area-less)`,
          ),
        type: z.enum(["to-do", "project"]).optional(),
        logged: z.boolean().optional().describe("Also include completed/canceled items"),
        trashed: z.boolean().optional().describe("Also include trashed items"),
        all: z
          .boolean()
          .optional()
          .describe(
            `Everything, unbounded: open + logged + trashed, no row limit; ${ALL_WINS_NOTE}`,
          ),
        limit: z.number().int().min(1).optional().describe(`${LIMIT_DESC}; ${LIMIT_IGNORED_NOTE}`),
        full: z.boolean().optional().describe(FULL_DESC),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      readGuard(
        () => {
          const badZone = badTz(args.tz);
          if (badZone !== null) return badZone;
          // Tag-conflict AND the overdue/status-widening incompatibility both
          // derive from the shared contract (search: statusWidening = true).
          const validated = validateViewArgs(
            "search",
            {
              ...tagPresence(args),
              overdue: args.overdue,
              logged: args.logged,
              trashed: args.trashed,
              all: args.all,
            },
            {
              untaggedConflict: MCP_UNTAGGED_CONFLICT,
              overdueRejected: "overdue does not apply to search",
              overdueStatusWiden:
                "overdue lists open items; it does not combine with logged/trashed/all",
            },
          );
          if (!validated.ok) return usage(validated.message);
          const limit = resolveLimit(args);
          const { items, truncation } = getClient().read.search(args.query, {
            limit,
            ...validated.filter,
            ...(args.tz !== undefined && { zone: args.tz }),
            ...(args.project !== undefined && { project: args.project }),
            ...(args.area !== undefined && { area: args.area }),
            ...(args.type !== undefined && { type: args.type }),
            ...(args.logged === true && { logged: true }),
            ...(args.trashed === true && { trashed: true }),
            ...(args.all === true && { all: true }),
          });
          return truncatedResult(
            shapeReadPayload("search", items, args.full === true, getClient().refPromoter()),
            truncation,
          );
        },
        args.tz,
        undefined,
        () => looseAreaWarnings(getClient(), args.area),
      ),
  );

  registerTool(
    "changes_since",
    {
      description:
        "List items created or modified since a moment — including trashed, logged, and " +
        "repeating items (inspect each item's fields to tell them apart). Edits to tags, " +
        "areas, and checklist items do not mark the containing item as modified. " +
        OMIT_EMPTY_NOTE +
        " " +
        REF_RULE_NOTE,
      inputSchema: {
        since: z.string().describe("ISO date-time, e.g. 2026-07-06T08:00:00"),
        ...limitShape,
        ...tzShape,
        full: z.boolean().optional().describe(FULL_DESC),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      readGuard(() => {
        const badZone = badTz(args.tz);
        if (badZone !== null) return badZone;
        const limit = resolveLimit(args);
        const since = new Date(args.since);
        if (Number.isNaN(since.getTime())) {
          return usage(`since is not a parseable date: ${args.since}`);
        }
        const { items, truncation } = getClient().read.changes({
          since,
          limit,
          ...(args.tz !== undefined && { zone: args.tz }),
        });
        return truncatedResult(
          shapeReadPayload("changes", items, args.full === true, getClient().refPromoter()),
          truncation,
        );
      }, args.tz),
  );

  registerTool(
    "get_item",
    {
      description:
        "Full detail for one item by uuid: notes, schedule, reminder, deadline, tags " +
        "(direct and inherited), checklist with per-item state, repeat schedule, and its " +
        "project/area/heading. " +
        OMIT_EMPTY_NOTE +
        " " +
        REF_RULE_NOTE,
      inputSchema: { uuid: z.string() },
      annotations: READ_ONLY,
    },
    async (args) =>
      readGuard(() => {
        const item = getClient().read.byUuid(args.uuid);
        return item === null
          ? errorResult({ code: "not-found", message: noUuidMatch("item", args.uuid) })
          : readResult(shapeReadPayload("detail", item, false, getClient().refPromoter()));
      }),
  );

  registerTool(
    "get_project",
    {
      description:
        "One project's full contents: metadata plus its to-dos grouped under their headings. " +
        "Open headings (and archived ones not yet swept to the logbook) stay live, carrying " +
        "archived once archived; a swept archived heading moves into the logged region as a " +
        "group with its children. The tag filters keep only the child to-dos matching by their " +
        "own tags (a heading left with none is dropped). " +
        OMIT_EMPTY_NOTE +
        " " +
        REF_RULE_NOTE,
      inputSchema: {
        uuid: z.string().describe("Project uuid or unique name"),
        ...tagOnlyShape,
        ...tzShape,
        overdue: z
          .boolean()
          .optional()
          .describe(
            "Keep only child to-dos past their deadline (due today is not overdue); headings left empty are dropped",
          ),
        full: z.boolean().optional().describe(FULL_DESC),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      readGuard(() => {
        const badZone = badTz(args.tz);
        if (badZone !== null) return badZone;
        if (tagFlagConflict(tagPresence(args))) return usage(MCP_UNTAGGED_CONFLICT);
        return readResult(
          shapeReadPayload(
            "project-view",
            getClient().read.projectView(args.uuid, {
              overdue: args.overdue === true,
              ...tagFilterFields(tagPresence(args)),
              ...(args.tz !== undefined && { zone: args.tz }),
            }),
            args.full === true,
            getClient().refPromoter(),
          ),
        );
      }, args.tz),
  );

  registerTool(
    "get_area",
    {
      description:
        "One area's contents: metadata plus its direct to-dos (active first), its " +
        "projects in canonical order, and later (scheduled/repeating/someday). The area " +
        "logbook is not returned here — read it with read_view logbook + area; trashed " +
        "rows live in read_view trash. " +
        `The project-rows and direct-to-dos sections are capped at ${AREA_PREVIEW_LIMIT} each ` +
        "by default (project_limit / area_limit adjust them; all: true lifts both); the " +
        "second result block reports the counts. " +
        OMIT_EMPTY_NOTE +
        " " +
        REF_RULE_NOTE,
      inputSchema: {
        ref: z.string().describe("Area uuid or unique name"),
        ...tagOnlyShape,
        ...tzShape,
        area_limit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(`maximum direct to-dos to return (default ${AREA_PREVIEW_LIMIT})`),
        project_limit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(`maximum project rows to return (default ${AREA_PREVIEW_LIMIT})`),
        overdue: z
          .boolean()
          .optional()
          .describe(
            "Keep only rows (loose to-dos AND child projects) whose own deadline is past (due today is not overdue); no descent into project contents",
          ),
        all: z.boolean().optional().describe("return both sections in full (no caps)"),
        full: z.boolean().optional().describe(FULL_DESC),
      },
      annotations: READ_ONLY,
    },
    async (args) => {
      // The `loose` pseudo-area shadow disclosure the area-view read resolves —
      // captured after fn runs and folded into meta.warnings (parity with the
      // CLI's `area show loose` notice).
      let areaNotice: string | undefined;
      return readGuard(
        () => {
          const badZone = badTz(args.tz);
          if (badZone !== null) return badZone;
          if (tagFlagConflict(tagPresence(args))) return usage(MCP_UNTAGGED_CONFLICT);
          const areaLimit = resolveCap(args.area_limit, args.all, AREA_PREVIEW_LIMIT);
          const projectLimit = resolveCap(args.project_limit, args.all, AREA_PREVIEW_LIMIT);
          if (areaLimit === "conflict" || projectLimit === "conflict") {
            return usage("pass at most one of area_limit/project_limit / all");
          }
          const { view, truncation, totals, notice } = getClient().read.areaView(args.ref, {
            overdue: args.overdue === true,
            ...tagFilterFields(tagPresence(args)),
            ...(args.tz !== undefined && { zone: args.tz }),
            areaLimit,
            projectLimit,
          });
          areaNotice = notice;
          // Each capped scope's completeness rides its inline `total` (R1, PR 3);
          // the whole-view rollup rides `truncation` (no `blocks[]` sidecar).
          return groupedResult(
            withAreaBucketTotals(
              shapeReadPayload("area-view", view, args.full === true, getClient().refPromoter()),
              totals,
            ),
            truncation,
          );
        },
        args.tz,
        undefined,
        () => (areaNotice !== undefined ? [areaNotice] : undefined),
      );
    },
  );

  registerTool(
    "list_collections",
    {
      description:
        "List every project, area, or tag (tags include their parent-tag nesting). Use to " +
        "refresh the inventory summarized in the server instructions. The tag filters scope " +
        "the projects list by each project's own tags (areas/tags reject them). " +
        OMIT_EMPTY_NOTE +
        " " +
        REF_RULE_NOTE,
      inputSchema: {
        kind: z.enum(["projects", "areas", "tags"]),
        ...tagOnlyShape,
        ...tzShape,
        overdue: z
          .boolean()
          .optional()
          .describe(
            "projects only: keep only projects past their deadline (due today is not overdue); areas/tags carry no deadline and reject it",
          ),
        full: z.boolean().optional().describe(`projects only: ${FULL_DESC}`),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      readGuard(() => {
        const badZone = badTz(args.tz);
        if (badZone !== null) return badZone;
        const c = getClient();
        // areas/tags are not dated entities and have no per-row tag list to
        // filter — overdue and the tag filters are vacuous there, rejected
        // fail-closed (the same style read_view uses for the wrong views). The
        // decision derives from the contract: only the `projects` list carries
        // a deadline (overdue) and per-row (inheritance-inclusive) tags; the
        // `areas` list rejects both, and `tags` has no contract row.
        const kindSpec =
          args.kind === "projects"
            ? FILTER_CONTRACT.projects
            : args.kind === "areas"
              ? FILTER_CONTRACT.areas
              : null;
        if (args.overdue === true && (kindSpec === null || !kindSpec.overdue)) {
          return usage(`overdue applies only to projects, not ${args.kind}`);
        }
        if (
          (kindSpec === null || kindSpec.tag === "rejected") &&
          (hasTagPresence(tagPresence(args)) || args.untagged === true)
        ) {
          return usage(`the tag filters apply only to projects, not ${args.kind}`);
        }
        if (tagFlagConflict(tagPresence(args))) return usage(MCP_UNTAGGED_CONFLICT);
        return readResult(
          shapeReadPayload(
            args.kind,
            args.kind === "projects"
              ? c.read.projects({
                  overdue: args.overdue === true,
                  ...tagFilterFields(tagPresence(args)),
                  ...(args.tz !== undefined && { zone: args.tz }),
                })
              : args.kind === "areas"
                ? c.read.areas()
                : c.read.tags(),
            args.full === true,
            c.refPromoter(),
          ),
        );
      }, args.tz),
  );

  // ---------------------------------------------------------------- to-dos

  const whenSchema = z.string().optional().describe(WHEN_VALUES);

  registerTool(
    "add_todo",
    {
      description:
        "Create a to-do and return its uuid. Optionally schedule it, set a reminder or " +
        "deadline, tag it, give it a checklist, and place it in a project or area " +
        "(optionally under a heading within that project). A reminder " +
        "requires when = today, evening, or a date. Adding into a completed or canceled " +
        "project reopens that project — pass acknowledge_project_reopen to confirm.",
      inputSchema: {
        title: z.string(),
        notes: z.string().optional().describe(`Notes body — ${NOTES_FORMAT}`),
        when: whenSchema,
        reminder: z.string().optional().describe(REMINDER_FORMAT),
        deadline: z.string().optional().describe(DATE_FORMAT),
        tags: z.array(z.string()).optional().describe(`Tags — ${TAG_REF_FORMAT}`),
        checklist_items: z.array(z.string()).optional(),
        project: z.string().optional().describe(`Destination project (${REF_FORMAT})`),
        area: z.string().optional().describe(`Destination area (${REF_FORMAT})`),
        heading: z.string().optional().describe("Existing heading in the destination project"),
        acknowledge_project_reopen: z
          .boolean()
          .optional()
          .describe("Confirm adding into a completed/canceled project (this reopens it)"),
        created_at: z
          .string()
          .optional()
          .describe(`Born with this creation timestamp (${RESOLUTION_DATE_FORMAT})`),
        completed_at: z
          .string()
          .optional()
          .describe(
            `Born completed, in the Logbook, with this completion timestamp ` +
              `(${RESOLUTION_DATE_FORMAT}); drop when/reminder`,
          ),
        ...createTagsShape,
        ...tzShape,
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const badZone = badTz(args.tz);
        if (badZone !== null) return badZone;
        const sugar = splitWhenSugar(args.when, args.reminder !== undefined, MCP_WHEN_LABELS);
        if (sugar.kind === "error") return usage(sugar.message);
        const when = sugar.kind === "split" ? sugar.when : args.when;
        const reminder = sugar.kind === "split" ? sugar.reminder : args.reminder;
        return mutationResult(
          await getClient().write.addTodo(
            {
              title: args.title,
              ...(args.notes !== undefined && { notes: args.notes }),
              ...(when !== undefined && { when: when as never }),
              ...(reminder !== undefined && { reminder }),
              ...(args.deadline !== undefined && { deadline: args.deadline }),
              ...(args.tags !== undefined && { tags: args.tags }),
              ...(args.checklist_items !== undefined && { checklistItems: args.checklist_items }),
              ...(args.project !== undefined && { project: containerRef(args.project) }),
              ...(args.area !== undefined && { area: containerRef(args.area) }),
              ...(args.heading !== undefined && { heading: args.heading }),
              ...(args.created_at !== undefined && { createdAt: args.created_at }),
              ...(args.completed_at !== undefined && { completedAt: args.completed_at }),
            },
            writeOptions(args),
          ),
        );
      }),
  );

  registerTool(
    "update",
    {
      description:
        "Edit an existing to-do, project, area, or tag — kind selects which. " +
        "kind todo/project: title, notes (or append_notes/prepend_notes to add a line to the " +
        "existing body, exclusive with notes), schedule (when), reminder/clear_reminder, and " +
        "deadline/clear_deadline; changing the schedule keeps an existing reminder unless a new " +
        "one is set, schedule and deadline changes are unavailable for repeating items, and " +
        "clear_reminder needs the same call to set when to today, this evening, or anytime (a " +
        "reminder on a future date can only be changed, not cleared). created_at/completed_at rewrite the " +
        "resolution timestamps of an already-resolved item; created_at is status-safe, but " +
        "completed_at on an open item is refused — resolving it is set_status's boundary, not " +
        "update's. kind area: title and/or tags (the full " +
        "replacement set). kind tag: title, parent (nest under it) or unnest (to the top level; " +
        "exclusive), and shortcut or clear_shortcut (exclusive). Tags must exist unless " +
        "create_tags is set.",
      inputSchema: {
        kind: z.enum(["todo", "project", "area", "tag"]),
        uuid: z
          .string()
          .describe(
            "The item to update — a to-do by uuid; a project, area, or tag also accepts a " +
              "unique name",
          ),
        title: z.string().optional().describe("New title (any kind)"),
        notes: z
          .string()
          .optional()
          .describe(`todo/project: replaces the whole notes body — ${NOTES_FORMAT}`),
        append_notes: z.string().optional().describe("todo/project: add a line after the notes"),
        prepend_notes: z.string().optional().describe("todo/project: add a line before the notes"),
        when: whenSchema,
        reminder: z.string().optional().describe(`todo/project: ${REMINDER_FORMAT}`),
        clear_reminder: z.boolean().optional().describe("todo/project: remove the reminder"),
        deadline: z.string().optional().describe(`todo/project: ${DATE_FORMAT}`),
        clear_deadline: z.boolean().optional().describe("todo/project: remove the deadline"),
        created_at: z
          .string()
          .optional()
          .describe(
            `todo/project: rewrite the creation timestamp (${RESOLUTION_DATE_FORMAT}); status-safe`,
          ),
        completed_at: z
          .string()
          .optional()
          .describe(
            "todo/project: rewrite the completion timestamp of an already-resolved item " +
              `(${RESOLUTION_DATE_FORMAT}; a canceled one stays canceled); an open item is ` +
              "refused — use set_status to resolve it",
          ),
        tags: z
          .array(z.string())
          .optional()
          .describe(`area: replace the tag set (full) — ${TAG_REF_FORMAT}`),
        exception: z
          .boolean()
          .optional()
          .describe(
            "todo, repeating only: change just the NEXT occurrence and leave the series alone " +
              "(the occurrence is created if it has not appeared yet). Refused when the series " +
              "already lands on the requested day, and when the series names no next date at " +
              "all (a paused one — resume it first). The result's occurrence field names both the occurrence " +
              "and the series. Each call takes another occurrence out of the series, so pass " +
              "op_id when retrying: a resubmission with the same key replays the first result " +
              "instead of creating a second occurrence. Undo restores the occurrence's own " +
              "change but cannot remove the occurrence or rewind the series",
          ),
        parent: z.string().optional().describe("tag: existing tag to nest under"),
        unnest: z.boolean().optional().describe("tag: move the tag to the top level"),
        shortcut: z.string().optional().describe("tag: keyboard shortcut character"),
        clear_shortcut: z.boolean().optional().describe("tag: remove the keyboard shortcut"),
        ...createTagsShape,
        ...tzShape,
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const badZone = badTz(args.tz);
        if (badZone !== null) return badZone;
        const opts = writeOptions(args);
        const c = getClient();
        if (args.kind === "todo" || args.kind === "project") {
          // The patch — and every exclusive pair in the vocabulary, the `@time`
          // sugar included — comes from the ONE builder the CLI shares, so the two
          // surfaces cannot drift on which flags they accept (#491 doctrine).
          const built = buildUpdatePatch(args, MCP_UPDATE_LABELS);
          if (built.kind === "error") return usage(built.message);
          if (args.exception === true) {
            if (args.kind !== "todo") return usage("exception applies to kind todo");
            if (args.created_at !== undefined || args.completed_at !== undefined) {
              return usage("exception cannot be combined with created_at/completed_at");
            }
            return mutationResult(await c.write.updateTodoOccurrence(args.uuid, built.patch, opts));
          }
          return mutationResult(
            args.kind === "todo"
              ? await c.write.updateTodo(args.uuid, built.patch, opts)
              : await c.write.updateProject(args.uuid, built.patch, opts),
          );
        }
        if (args.kind === "area") {
          if (args.title === undefined && args.tags === undefined) {
            return usage("kind area requires title and/or tags");
          }
          return mutationResult(
            await c.write.updateArea(
              args.uuid,
              {
                ...(args.title !== undefined && { title: args.title }),
                ...(args.tags !== undefined && { tags: args.tags }),
              },
              opts,
            ),
          );
        }
        // kind tag
        if (
          args.title === undefined &&
          args.parent === undefined &&
          args.unnest === undefined &&
          args.shortcut === undefined &&
          args.clear_shortcut === undefined
        ) {
          return usage("kind tag requires title, parent, unnest, shortcut, and/or clear_shortcut");
        }
        if (args.parent !== undefined && args.unnest === true) {
          return usage("parent and unnest are exclusive");
        }
        if (args.shortcut !== undefined && args.clear_shortcut === true) {
          return usage("shortcut and clear_shortcut are exclusive");
        }
        return mutationResult(
          await c.write.updateTag(
            args.uuid,
            {
              ...(args.title !== undefined && { title: args.title }),
              ...(args.parent !== undefined && { parent: args.parent }),
              ...(args.unnest === true && { unnest: true }),
              ...(args.shortcut !== undefined && { shortcut: args.shortcut }),
              ...(args.clear_shortcut === true && { clearShortcut: true }),
            },
            opts,
          ),
        );
      }),
  );

  registerTool(
    "set_status",
    {
      description:
        "Set a to-do's or project's status (scope selects which): completed, canceled, or open " +
        "(reopening a completed/canceled item). scope todo, a REPEATING to-do: completed/canceled " +
        "resolves the series' CURRENT occurrence — the unfinished one if there is one, otherwise " +
        "the next one, created for the purpose — and leaves the series running; the result's " +
        "occurrence field names both uuids and says which of the two was created. Each call is a " +
        "new resolution that takes the FOLLOWING occurrence, so pass op_id when retrying: a " +
        "resubmission with the same key replays the first result instead of creating a second " +
        "occurrence. Reopening a repeating to-do is not available. " +
        "scope project, completing or canceling requires a children policy: 'require-resolved' " +
        "errors if open to-dos remain; 'auto-complete'/'auto-cancel' resolves them together with " +
        "the project (canceling never alters already-completed children). scope project, status " +
        "open, restore_children also reopens the to-dos that were resolved with the project. " +
        "completed_at (status completed or canceled) sets the completion timestamp — also the " +
        '"Completed on" stamp for a canceled item — backdating it; reaching a backdated canceled ' +
        "item is a multi-leg, non-atomic sequence, disclosed in the result and in dry_run.",
      inputSchema: {
        scope: z.enum(["todo", "project"]),
        uuid: z
          .string()
          .describe("The item — a to-do by uuid; a project also accepts a unique name"),
        status: z.enum(["completed", "canceled", "open"]),
        children: z
          .enum(["require-resolved", "auto-complete", "auto-cancel"])
          .optional()
          .describe("scope project, completed/canceled: what to do with the project's open to-dos"),
        restore_children: z
          .boolean()
          .optional()
          .describe("scope project, open only: also reopen the to-dos resolved with the project"),
        completed_at: z
          .string()
          .optional()
          .describe(
            `status completed or canceled: the completion timestamp (${RESOLUTION_DATE_FORMAT})`,
          ),
        ...tzShape,
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const badZone = badTz(args.tz);
        if (badZone !== null) return badZone;
        const c = getClient();
        const opts = writeOptions(args);
        if (args.completed_at !== undefined && args.status === "open") {
          return usage("completed_at applies only to status 'completed' or 'canceled'");
        }
        const resolution =
          args.completed_at !== undefined ? { completedAt: args.completed_at } : {};
        if (args.scope === "todo") {
          if (args.children !== undefined || args.restore_children !== undefined) {
            return usage("children/restore_children apply only to scope project");
          }
          return mutationResult(
            args.status === "completed"
              ? await c.write.completeTodo(args.uuid, resolution, opts)
              : args.status === "canceled"
                ? await c.write.cancelTodo(args.uuid, resolution, opts)
                : await c.write.reopenTodo(args.uuid, opts),
          );
        }
        // scope project
        if (args.status !== "open" && args.restore_children !== undefined) {
          return usage("restore_children applies only to status 'open'");
        }
        if (args.status === "completed") {
          if (args.children !== "require-resolved" && args.children !== "auto-complete") {
            return usage(
              "status 'completed' requires children: 'require-resolved' or 'auto-complete'",
            );
          }
          return mutationResult(
            await c.write.completeProject(
              args.uuid,
              { children: args.children, ...resolution },
              opts,
            ),
          );
        }
        if (args.status === "canceled") {
          if (args.children !== "require-resolved" && args.children !== "auto-cancel") {
            return usage(
              "status 'canceled' requires children: 'require-resolved' or 'auto-cancel'",
            );
          }
          return mutationResult(
            await c.write.cancelProject(
              args.uuid,
              { children: args.children, ...resolution },
              opts,
            ),
          );
        }
        if (args.children !== undefined) {
          return usage("children applies only to status 'completed' or 'canceled'");
        }
        // Reopening a project is a multi-leg compound — single-op idempotency
        // (op_id) does not apply to it in phase 1 (every other set_status path
        // is a single mutation). Refuse rather than silently drop the key.
        if (args.op_id !== undefined) {
          return usage(
            "op_id is not available when reopening a project (a multi-leg compound in phase 1) — " +
              "use the batch tool with a per-line op_id",
          );
        }
        const outcome = await c.write.reopenProject(args.uuid, {
          ...opts,
          ...(args.restore_children === true && { restoreChildren: true }),
        });
        if (outcome.project.kind !== "ok" && outcome.project.kind !== "dry-run") {
          return mutationResult(outcome.project);
        }
        // The project reopened but a child restore did not land: the CLI exits 3.
        return anyChildFailed(outcome.children)
          ? failedResult(jsonResult(outcome))
          : jsonResult(outcome);
      }),
  );

  registerTool(
    "move_todo",
    {
      description:
        "Move one or more to-dos as an ordered block (spec §4). MOVE changes WHAT a to-do " +
        "belongs to (membership somewhere); to REARRANGE to-dos that already share a container " +
        "without changing membership, call this with a position (first/last/before/after) and " +
        "NO destination — that is an in-place reorder, anchored at the earliest movee's slot, " +
        "and unmentioned siblings keep their order. The uuids order is the order they land " +
        "(name them backwards to reverse). Pass at most one destination: to_project, to_heading " +
        "(within to_project, or the movees' shared project), to_area, no_heading (leave the " +
        "heading, stay in the project), loose (leave heading, project, AND area), or to_inbox. " +
        "An anchor (before/after) positions but never migrates — an anchor-only move that would " +
        "cross containers is refused, as is a --before/--after whose movees span buckets. " +
        "Membership always succeeds; top-of-bucket placement is guaranteed only where a reorder " +
        "protocol exists (the result's placementClass states which). Moving into a " +
        "completed/canceled project reopens it — pass acknowledge_project_reopen.",
      inputSchema: {
        uuids: z.array(z.string()).describe("The to-dos to move, in the order they should land"),
        to_project: z.string().optional().describe(`Destination project (${REF_FORMAT})`),
        to_heading: z
          .string()
          .optional()
          .describe(
            "Destination heading (exact title or uuid; within to_project or the shared project)",
          ),
        to_area: z.string().optional().describe(`Destination area (${REF_FORMAT})`),
        no_heading: z
          .boolean()
          .optional()
          .describe("Leave the heading but stay in the current project (unheaded block)"),
        loose: z
          .boolean()
          .optional()
          .describe("Detach from heading, project, AND area, keeping the schedule"),
        to_inbox: z.boolean().optional().describe("Move back to the Inbox (removes any schedule)"),
        ...positionShape,
        acknowledge_project_reopen: z
          .boolean()
          .optional()
          .describe("Confirm moving into a completed/canceled project (this reopens it)"),
        ...dryRunShape,
        ...preserveModifiedShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const dests: TodoMoveDestination[] = [];
        if (args.to_heading !== undefined) {
          dests.push({
            kind: "heading",
            sel: args.to_heading,
            ...(args.to_project !== undefined && { project: containerRef(args.to_project) }),
          });
        } else if (args.to_project !== undefined) {
          dests.push({ kind: "project", ref: containerRef(args.to_project) });
        }
        if (args.to_area !== undefined)
          dests.push({ kind: "area", ref: containerRef(args.to_area) });
        if (args.no_heading === true) dests.push({ kind: "no-heading" });
        if (args.loose === true) dests.push({ kind: "loose" });
        if (args.to_inbox === true) dests.push({ kind: "inbox" });
        if (dests.length > 1) {
          return usage(
            "pass at most one destination (to_project/to_heading/to_area/no_heading/loose/to_inbox)",
          );
        }
        const position = movePositionArgs(args);
        if (position === "conflict") return usage("pass at most one of first/last/before/after");
        const request: TodoMoveRequest = {
          uuids: args.uuids,
          ...(dests[0] !== undefined && { destination: dests[0] }),
          ...(position !== undefined && { position }),
        };
        return moveResult(await getClient().write.moveTodos(request, writeOptions(args)));
      }),
  );

  registerTool(
    "set_tags",
    {
      description:
        "Replace or extend a to-do's or project's tags. mode 'replace' (default) sets exactly " +
        "the given list — an empty list removes all tags; mode 'add' merges with the current " +
        "tags. Tags must exist unless create_tags is set (or create them first with add_tag).",
      inputSchema: {
        uuid: z.string(),
        tags: z.array(z.string()).describe(`Tags — ${TAG_REF_FORMAT}`),
        mode: z.enum(["replace", "add"]).optional().describe("Default: replace"),
        ...createTagsShape,
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const c = getClient();
        const isProject = itemType(args.uuid) === "project";
        const opts = writeOptions(args);
        if (args.mode === "add") {
          return mutationResult(
            isProject
              ? await c.write.addProjectTags(args.uuid, args.tags, opts)
              : await c.write.addTags(args.uuid, args.tags, opts),
          );
        }
        return mutationResult(
          isProject
            ? await c.write.setProjectTags(args.uuid, args.tags, opts)
            : await c.write.setTags(args.uuid, args.tags, opts),
        );
      }),
  );

  registerTool(
    "edit_checklist",
    {
      description:
        "Edit a to-do's checklist. The single-item actions add / remove / check / uncheck " +
        "/ rename / move change one item — targeted by title or 1-based index — and leave " +
        "every other item and its checked state untouched (duplicate titles resolve " +
        "best-effort). The replace action swaps in a whole new " +
        "list (items), discarding the existing items and their checked states — pass " +
        "acknowledge_checklist_reset to confirm when items already exist; entries may be " +
        "strings or {title, completed} objects to create items pre-checked. Positions are " +
        "1-based.",
      inputSchema: {
        uuid: z.string(),
        action: z.enum(["add", "remove", "check", "uncheck", "rename", "move", "replace"]),
        title: z.string().optional().describe("add: the new item's title; rename: the new title"),
        item: z
          .string()
          .optional()
          .describe("remove/check/uncheck/rename/move: the existing item's title"),
        index: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe(
            "remove/check/uncheck/rename/move: target by 1-based position instead of title",
          ),
        at: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("add: 1-based insert position (default: end)"),
        to: z.number().int().min(1).optional().describe("move: 1-based target position"),
        items: z
          .array(
            z.union([
              z.string(),
              z.object({ title: z.string(), completed: z.boolean().optional() }),
            ]),
          )
          .optional()
          .describe("replace: the full new checklist, in order"),
        acknowledge_checklist_reset: z
          .boolean()
          .optional()
          .describe("replace: confirm discarding the existing items and their checked states"),
        ...dryRunShape,
        ...preserveModifiedShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const c = getClient();
        if (args.action === "replace") {
          if (args.items === undefined) return usage('action "replace" requires items');
          const items = args.items.map((i) =>
            typeof i === "string"
              ? i
              : { title: i.title, ...(i.completed !== undefined && { completed: i.completed }) },
          );
          return mutationResult(
            await c.write.run(
              "todo.replace-checklist",
              { uuid: args.uuid, items },
              writeOptions(args),
            ),
          );
        }
        let edit: ChecklistEdit;
        switch (args.action) {
          case "add":
            if (args.title === undefined) return usage('action "add" requires title');
            edit = {
              action: "add",
              title: args.title,
              ...(args.at !== undefined && { at: args.at }),
            };
            break;
          case "remove":
          case "check":
          case "uncheck":
            if (args.item === undefined && args.index === undefined) {
              return usage(`action "${args.action}" requires item or index`);
            }
            edit = { action: args.action, ...checklistTarget(args) };
            break;
          case "rename":
            if (args.title === undefined || (args.item === undefined && args.index === undefined)) {
              return usage('action "rename" requires title and (item or index)');
            }
            edit = { action: "rename", ...checklistTarget(args), title: args.title };
            break;
          case "move":
            if (args.to === undefined || (args.item === undefined && args.index === undefined)) {
              return usage('action "move" requires to and (item or index)');
            }
            edit = { action: "move", ...checklistTarget(args), to: args.to };
            break;
        }
        return mutationResult(await c.write.editChecklist(args.uuid, edit, writeOptions(args)));
      }),
  );

  // ------------------------------------------------- to-dos AND projects

  registerTool(
    "delete",
    {
      description:
        "Delete a to-do/project (kind item), an area, or a tag — kind selects which. " +
        "kind item: moves a to-do or project to the Trash (recoverable via restore_item until " +
        "the Trash is emptied; a deleted project takes its to-dos with it). Deleting a repeating " +
        "series' TEMPLATE is allowed and ends the series: it stops generating new occurrences and " +
        "its existing occurrences are left in place (the result names how many, and the current " +
        "one). That one cannot be undone — neither undo nor restore_item brings a template back, " +
        "so no undo token is returned; the series returns only via Put Back in the Things app's " +
        "Trash. Deleting a single occurrence leaves the series running. kind area: PERMANENT — " +
        "areas do not go to the Trash, so this cannot " +
        "be undone and requires dangerously_permanent; deleting an area moves its to-dos and " +
        "projects to the Trash, so a non-empty area is refused unless you pass " +
        "allow_non_empty_area (empty it first to keep its contents). kind tag: PERMANENT — requires " +
        "dangerously_permanent; the tag is removed from every item, and if it has nested child " +
        "tags they are ALL permanently deleted with it — pass acknowledge_tag_subtree to confirm.",
      inputSchema: {
        kind: z.enum(["item", "area", "tag"]),
        uuid: z
          .string()
          .describe("The target — an item by uuid; an area or tag also accepts a unique name"),
        dangerously_permanent: z
          .boolean()
          .optional()
          .describe("kind area/tag: confirm permanent, unrecoverable deletion"),
        allow_non_empty_area: z
          .boolean()
          .optional()
          .describe(
            "kind area: delete a non-empty area together with its contents (its to-dos and projects move to the Trash)",
          ),
        acknowledge_tag_subtree: z
          .boolean()
          .optional()
          .describe("kind tag: confirm permanent deletion of ALL nested child tags too"),
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const c = getClient();
        const opts = writeOptions(args);
        switch (args.kind) {
          case "item":
            return mutationResult(
              itemType(args.uuid) === "to-do"
                ? await c.write.deleteTodo(args.uuid, opts)
                : await c.write.deleteProject(args.uuid, opts),
            );
          case "area":
            return mutationResult(await c.write.deleteArea(args.uuid, opts));
          case "tag":
            return mutationResult(await c.write.deleteTag(args.uuid, opts));
        }
      }),
  );

  registerTool(
    "restore_item",
    {
      description:
        "Restore a trashed to-do or project. A to-do returns to the Inbox without its " +
        "previous schedule or project/area. A project is restored in place: its schedule, " +
        "area, and children come back exactly as they were.",
      inputSchema: { uuid: z.string(), ...dryRunShape, ...preserveModifiedShape, ...opIdShape },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const c = getClient();
        return mutationResult(
          itemType(args.uuid) === "to-do"
            ? await c.write.restoreTodo(args.uuid, writeOptions(args))
            : await c.write.restoreProject(args.uuid, writeOptions(args)),
        );
      }),
  );

  // NB: the bespoke backdate_todo / add_logged_todo tools were removed with the
  // engine ops (plan PR A). MCP parity for the resolution-timestamp surface is
  // restored (PR B) as created_at/completed_at params folded onto the existing
  // write tools: add_todo / add_project (Logbook import), update (rewrite an
  // already-resolved item's timestamps), and set_status (backdate on
  // complete/cancel) — matching the CLI's --created-at/--completed-at flags.

  registerTool(
    "heading",
    {
      description:
        "Manage a project's headings — action selects which; project is always required, and a " +
        "heading is selected by its exact title or its uuid (never an ordinal). add_heading: a " +
        "new heading in the project (project + title; returns its uuid; uses the Things proxy " +
        "shortcuts, set up once with `things setup`); else it appends. A placement flag " +
        "positions it, which drives the app like move_heading and so requires " +
        "dangerously_drive_gui — without it a positioned add is refused before anything is " +
        "created; a heading created but then not positioned is an error that carries its uuid. " +
        "rename_heading: rename in place (project + heading + title; works on " +
        "archived headings). archive_heading: retire a heading so it leaves the active project " +
        "view (reversible with unarchive_heading); with open children pass children — complete " +
        "or cancel resolve them with the heading in one cascade, reparent moves them to the " +
        "project root keeping them open. unarchive_heading: bring an archived heading back; " +
        "restore_children also reopens the children the archive resolved with it. " +
        "promote_heading: promote a heading into a new project — this REPLACES the heading and " +
        "cannot be undone (its to-dos move under the new project), and requires " +
        "dangerously_drive_gui. move_heading: reposition headings as an ordered block (children " +
        "follow); pass exactly one placement flag. GUI-only (requires dangerously_drive_gui) — " +
        "Things offers heading order as keyboard shortcuts on a selected heading row and nowhere " +
        "else, so this moves one heading one slot at a time and re-reads the order after each " +
        "step; it refuses when the project holds a completed or canceled heading. " +
        "move_heading_to_project: relocate ONE heading (with its to-dos) to a DIFFERENT project " +
        "(project + heading + to_project) — the cross-project move, distinct from move_heading's " +
        "within-project reorder; GUI-only (requires dangerously_drive_gui), fails closed on a " +
        "source-heading or destination-project title collision and on a completed or canceled " +
        "destination project (reopen it first), and has no undo (move it back). " +
        "dissolve_heading: remove a heading but KEEP its to-dos as direct project children (NOT " +
        "trashed — the opposite of a delete cascade); GUI-only (requires dangerously_drive_gui), " +
        "fails closed on a title collision, no undo.",
      inputSchema: {
        action: z.enum([
          "add_heading",
          "rename_heading",
          "archive_heading",
          "unarchive_heading",
          "promote_heading",
          "move_heading",
          "move_heading_to_project",
          "dissolve_heading",
        ]),
        project: z.string().describe(`the heading's project (${REF_FORMAT})`),
        heading: z
          .string()
          .optional()
          .describe("rename/archive/unarchive/promote: the heading selector (exact title or uuid)"),
        headings: z
          .array(z.string())
          .optional()
          .describe("move_heading: heading selectors in the order they should land"),
        to_project: z
          .string()
          .optional()
          .describe(`move_heading_to_project: the destination project (${REF_FORMAT})`),
        title: z
          .string()
          .optional()
          .describe("add_heading: the new heading; rename_heading: the new title"),
        children: z
          .enum(["complete", "cancel", "reparent"])
          .optional()
          .describe("archive_heading: required when the heading has open children"),
        restore_children: z
          .boolean()
          .optional()
          .describe("unarchive_heading: also reopen the children archived with the heading"),
        first: z
          .boolean()
          .optional()
          .describe("add/move: place first among the project's headings"),
        last: z.boolean().optional().describe("add/move: place last among the project's headings"),
        before_heading: z
          .string()
          .optional()
          .describe("add/move: place immediately before this heading (title or uuid)"),
        after_heading: z
          .string()
          .optional()
          .describe("add/move: place immediately after this heading (title or uuid)"),
        ...driveGuiShape,
        ...dryRunShape,
        ...preserveModifiedShape,
      },
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const c = getClient();
        const opts = writeOptions(args);
        const proj = c.resolve.project(args.project);
        const placementCount = [
          args.first === true,
          args.last === true,
          args.before_heading !== undefined,
          args.after_heading !== undefined,
        ].filter(Boolean).length;
        const placement = (): HeadingPlacement | undefined => {
          if (args.first === true) return { position: "first" };
          if (args.last === true) return { position: "last" };
          if (args.before_heading !== undefined) {
            return { before: c.resolve.heading(proj.uuid, args.before_heading).uuid };
          }
          if (args.after_heading !== undefined) {
            return { after: c.resolve.heading(proj.uuid, args.after_heading).uuid };
          }
          return undefined;
        };
        switch (args.action) {
          case "add_heading": {
            if (args.title === undefined) return usage('action "add_heading" requires title');
            if (placementCount > 1) {
              return usage("pass at most one of first/last/before_heading/after_heading");
            }
            const added = await c.write.addHeading(
              { uuid: proj.uuid },
              args.title,
              placement(),
              opts,
            );
            if (added.kind === "heading-placement-failed") {
              // The heading exists; its position is not the requested one.
              return errorResult({
                code: "verify-failed:placement",
                message: added.detail,
                details: { uuid: added.uuid, created: added.created, failed: added.failed },
              });
            }
            return mutationResult(added);
          }
          case "rename_heading": {
            if (args.heading === undefined || args.title === undefined) {
              return usage('action "rename_heading" requires heading and title');
            }
            const h = c.resolve.heading(proj.uuid, args.heading);
            return mutationResult(await c.write.renameHeading(h.uuid, args.title, opts));
          }
          case "archive_heading": {
            if (args.heading === undefined)
              return usage('action "archive_heading" requires heading');
            const h = c.resolve.heading(proj.uuid, args.heading);
            const r = await c.write.archiveHeading(
              h.uuid,
              args.children !== undefined ? { children: args.children } : {},
              opts,
            );
            return r.heading.kind === "ok" || r.heading.kind === "dry-run"
              ? jsonResult(r)
              : mutationResult(r.heading);
          }
          case "unarchive_heading": {
            if (args.heading === undefined) {
              return usage('action "unarchive_heading" requires heading');
            }
            const h = c.resolve.heading(proj.uuid, args.heading);
            const r = await c.write.unarchiveHeading(
              h.uuid,
              args.restore_children === true ? { restoreChildren: true } : {},
              opts,
            );
            if (r.heading.kind !== "ok" && r.heading.kind !== "dry-run") {
              return mutationResult(r.heading);
            }
            // The heading came back but a child restore did not land: the CLI exits 3.
            return anyChildFailed(r.children) ? failedResult(jsonResult(r)) : jsonResult(r);
          }
          case "promote_heading": {
            if (args.heading === undefined)
              return usage('action "promote_heading" requires heading');
            const h = c.resolve.heading(proj.uuid, args.heading);
            return mutationResult(
              await c.write.run("project.promote-heading", { uuid: h.uuid }, opts),
            );
          }
          case "move_heading": {
            if (args.headings === undefined || args.headings.length === 0) {
              return usage('action "move_heading" requires headings');
            }
            if (placementCount !== 1) {
              return usage(
                "move_heading requires exactly one of first/last/before_heading/after_heading",
              );
            }
            const headings = args.headings.map((s) => c.resolve.heading(proj.uuid, s).uuid);
            return mutationResult(
              await c.write.moveHeading(
                { uuid: proj.uuid },
                headings,
                placement() as HeadingPlacement,
                opts,
              ),
            );
          }
          case "move_heading_to_project": {
            if (args.heading === undefined || args.to_project === undefined) {
              return usage('action "move_heading_to_project" requires heading and to_project');
            }
            const dest = c.resolve.project(args.to_project);
            return mutationResult(
              await c.write.moveHeadingToProject(
                { uuid: proj.uuid },
                args.heading,
                { uuid: dest.uuid },
                opts,
              ),
            );
          }
          case "dissolve_heading": {
            if (args.heading === undefined)
              return usage('action "dissolve_heading" requires heading');
            const h = c.resolve.heading(proj.uuid, args.heading);
            return mutationResult(await c.write.dissolveHeading(h.uuid, opts));
          }
        }
      }),
  );

  registerTool(
    "convert_to_project",
    {
      description:
        "Promote a to-do into a project. This REPLACES the to-do with a new project (its notes " +
        "are kept); the to-do's identity is gone and it cannot be undone. Requires " +
        "dangerously_drive_gui. The new project's uuid is on the result. (To promote a HEADING, " +
        "use the heading tool's promote_heading action.)",
      inputSchema: {
        uuid: z.string().describe("the to-do's uuid"),
        ...driveGuiShape,
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      guard(async () =>
        mutationResult(
          await getClient().write.run(
            "todo.convert-to-project",
            { uuid: args.uuid },
            writeOptions(args),
          ),
        ),
      ),
  );

  registerTool(
    "clear_reminder",
    {
      description:
        "Clear a to-do's time-of-day reminder while keeping its scheduled date. Uses the " +
        "Things proxy shortcuts when installed (in place, and the only path for a repeating " +
        "to-do); otherwise a non-repeating dated to-do falls back to a URL re-schedule that " +
        "briefly moves it to Today and back. Reversible with the undo tool.",
      inputSchema: { uuid: z.string(), ...dryRunShape, ...preserveModifiedShape },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () =>
        mutationResult(await getClient().write.clearReminder(args.uuid, writeOptions(args))),
      ),
  );

  // -------------------------------------------- GUI-driven (Accessibility)

  const WEEKDAY_ENUM = z.enum([
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
  ]);
  // The base rule (also used by the repeat tool's create action, which stays minimal —
  // its own `deadline` is the project's due DATE, not the repeat's Add-deadlines).
  const baseRepeatShape = {
    frequency: z.enum(["daily", "weekly", "monthly", "yearly"]).describe("How often it repeats"),
    interval: z.number().int().min(1).max(99).describe("Every N units (1–99)"),
  };
  const repeatRuleShape = {
    ...baseRepeatShape,
    after_completion: z
      .boolean()
      .optional()
      .describe(
        "Repeat N units AFTER each occurrence is completed, instead of on a fixed schedule",
      ),
    weekdays: z.array(WEEKDAY_ENUM).optional().describe("Weekly only: the weekdays it repeats on"),
    monthly_day: z
      .union([z.number().int(), z.literal("last")])
      .optional()
      .describe('Monthly/yearly only: a day of the month (1–31, or "last")'),
    monthly_weekday: WEEKDAY_ENUM.optional().describe(
      "Monthly/yearly only: a weekday for an nth-weekday rule (with monthly_ordinal)",
    ),
    monthly_ordinal: z
      .union([z.number().int(), z.literal("last")])
      .optional()
      .describe('Monthly/yearly only: which weekday (1–5, or "last") with monthly_weekday'),
    yearly_month: z
      .number()
      .int()
      .min(1)
      .max(12)
      .optional()
      .describe("Yearly only: the month (1–12)"),
    ends_after: z.number().int().optional().describe("Stop after N occurrences"),
    ends_on: z.string().optional().describe("YYYY-MM-DD — stop after this date"),
    reminder: z.string().optional().describe("HH:mm — a reminder time on each occurrence"),
    deadline: z.boolean().optional().describe("Give each occurrence a deadline"),
    start_days_earlier: z
      .number()
      .int()
      .optional()
      .describe(
        "With deadline: start each occurrence N days before its deadline (on add, an " +
          "alternative spelling of project_deadline — give one or the other, both must agree)",
      ),
  };

  /** Map the flat repeat-rule args to the extended fields (present keys only). */
  type RepeatArgs = {
    after_completion?: boolean | undefined;
    weekdays?: Weekday[] | undefined;
    monthly_day?: number | "last" | undefined;
    monthly_weekday?: Weekday | undefined;
    monthly_ordinal?: number | "last" | undefined;
    yearly_month?: number | undefined;
    ends_after?: number | undefined;
    ends_on?: string | undefined;
    reminder?: string | undefined;
    deadline?: boolean | undefined;
    start_days_earlier?: number | undefined;
  };
  // oxlint-disable-next-line consistent-function-scoping -- kept beside repeatRuleShape it mirrors
  const repeatExtras = (
    a: RepeatArgs,
    frequency: RepeatFrequency,
  ): Omit<RepeatRuleParams, "uuid" | "frequency" | "interval"> => {
    const fields: Omit<RepeatRuleParams, "uuid" | "frequency" | "interval"> = {};
    if (a.after_completion === true) fields.afterCompletion = true;
    if (a.weekdays !== undefined) fields.weekdays = a.weekdays;
    const anchor: MonthlyAnchor | undefined =
      a.monthly_day !== undefined
        ? { day: a.monthly_day }
        : a.monthly_weekday !== undefined || a.monthly_ordinal !== undefined
          ? ({ weekday: a.monthly_weekday, ordinal: a.monthly_ordinal } as MonthlyAnchor)
          : undefined;
    if (frequency === "monthly" && anchor !== undefined) fields.monthly = anchor;
    if (frequency === "yearly" && (a.yearly_month !== undefined || anchor !== undefined)) {
      fields.yearly = { month: a.yearly_month, ...anchor } as YearlyAnchor;
    }
    if (a.ends_after !== undefined) fields.ends = { kind: "after", count: a.ends_after };
    else if (a.ends_on !== undefined) fields.ends = { kind: "on-date", date: a.ends_on };
    if (a.reminder !== undefined) fields.reminder = a.reminder;
    if (a.deadline === true) fields.deadline = true;
    if (a.start_days_earlier !== undefined) fields.startDaysEarlier = a.start_days_earlier;
    return fields;
  };

  registerTool(
    "repeat",
    {
      description:
        "Manage recurrence on a to-do or project (scope) by driving the local Things app's " +
        "interface — every action needs dangerously_drive_gui EXCEPT reschedule with when alone " +
        "(see below). action start: turn a plain item " +
        "into a repeating one (promote-via-clone: a disposable copy is promoted and the ORIGINAL " +
        "is moved to the Trash, so undo reverses it — it removes the new series and restores the " +
        "original); give frequency + interval and optionally the weekday set, monthly/yearly day, " +
        "end bound, or per-occurrence deadline; returns a repeating block with instanceUuid (the " +
        "visible occurrence), templateUuid (the rule), and replacedUuid. A project holding a " +
        "nested repeating template is refused. action reschedule: change a repeating item's rule " +
        "in place, keeping the same item (undoable — it restores the previous rule) — or, with " +
        "when alone and no frequency/interval, MOVE the series to that date keeping its rule: no " +
        "dangerously_drive_gui, but the whole series moves (a weekly item moved to a Thursday " +
        "repeats on Thursdays), occurrences due before that date never appear, and it cannot be " +
        "undone. Moving needs a date after today, a series that is not paused, does not repeat " +
        "after completion, and does not repeat on several weekdays; Things 3.23 or later. action " +
        "pause/resume: stop or restart its new occurrences, keeping the rule. action add: create " +
        "an item and make it repeating in one call — it is created first and PERSISTS even if the " +
        "promote refuses (give a title; for a project give an area to place it or omit it to " +
        "create in Someday); undo removes the created series. Returns the new template's uuid. " +
        "Every start/add re-run makes ANOTHER series, so pass op_id when retrying: a resubmission " +
        "with the same key replays the first result instead of making a second series.",
      inputSchema: {
        scope: z.enum(["todo", "project"]),
        action: z.enum(["start", "reschedule", "pause", "resume", "add"]),
        uuid: z
          .string()
          .optional()
          .describe(
            "start/reschedule/pause/resume: the item (a project also accepts a unique name)",
          ),
        title: z.string().optional().describe("add: the new item's title"),
        notes: z.string().optional().describe(`add: notes — ${NOTES_FORMAT}`),
        area: z.string().optional().describe(`add (project): destination area (${REF_FORMAT})`),
        project_deadline: z
          .string()
          .optional()
          .describe(
            `add: due date (${DATE_FORMAT}). It deadlines EVERY occurrence — each starts ` +
              `(deadline − when) days before its own deadline, so it needs a concrete when on or ` +
              `before it. For a to-do it is an alternative spelling of start_days_earlier (give ` +
              `one or the other, both must agree). Not available with after_completion on a ` +
              `project, whose occurrences are created without a deadline.`,
          ),
        todos: z.array(z.string()).optional().describe("add (project): initial child to-do titles"),
        frequency: z
          .enum(["daily", "weekly", "monthly", "yearly"])
          .optional()
          .describe("start/reschedule/add: how often it repeats"),
        interval: z
          .number()
          .int()
          .min(1)
          .max(99)
          .optional()
          .describe("start/reschedule/add: every N units (1–99)"),
        after_completion: repeatRuleShape.after_completion,
        weekdays: repeatRuleShape.weekdays,
        monthly_day: repeatRuleShape.monthly_day,
        monthly_weekday: repeatRuleShape.monthly_weekday,
        monthly_ordinal: repeatRuleShape.monthly_ordinal,
        yearly_month: repeatRuleShape.yearly_month,
        ends_after: repeatRuleShape.ends_after,
        ends_on: repeatRuleShape.ends_on,
        reminder: repeatRuleShape.reminder,
        deadline: repeatRuleShape.deadline,
        start_days_earlier: repeatRuleShape.start_days_earlier,
        when: z
          .string()
          .optional()
          .describe(
            `start/reschedule: ${DATE_FORMAT} — the first occurrence. Given WITH frequency and ` +
              "interval it starts the rule on that date; given ALONE (reschedule) it MOVES the " +
              "series to that date, keeping the rule and needing no dangerously_drive_gui",
          ),
        ...driveGuiShape,
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const c = getClient();
        const opts = writeOptions(args);
        const { frequency, interval } = args;
        if (args.action === "add") {
          if (args.title === undefined) return usage('action "add" requires title');
          if (frequency === undefined || interval === undefined) {
            return usage('action "add" requires frequency and interval');
          }
          // add-repeating carries only the calendar-anchor rule fields here; the rule
          // reminder is set with a follow-up reschedule. A concrete `project_deadline`
          // maps to the RULE on BOTH scopes (DBLSPAWN1 — each occurrence deadlined,
          // the created item deadline-free). For a to-do, `start_days_earlier` is the
          // alternative spelling of that deadline geometry (the two must AGREE when
          // both are given — enforced in the library).
          const {
            reminder: _reminder,
            deadline: _deadline,
            startDaysEarlier,
            ...ruleExtras
          } = repeatExtras(args, frequency);
          if (args.scope === "todo") {
            return mutationResult(
              await c.write.addRepeatingTodo(
                {
                  title: args.title,
                  ...(args.notes !== undefined && { notes: args.notes }),
                  ...(args.project_deadline !== undefined && { deadline: args.project_deadline }),
                  ...(startDaysEarlier !== undefined && { startDaysEarlier }),
                  frequency,
                  interval,
                  ...ruleExtras,
                },
                opts,
              ),
            );
          }
          return mutationResult(
            await c.write.addRepeatingProject(
              {
                title: args.title,
                ...(args.notes !== undefined && { notes: args.notes }),
                ...(args.area !== undefined && { area: containerRef(args.area) }),
                ...(args.project_deadline !== undefined && { deadline: args.project_deadline }),
                ...(args.todos !== undefined && { todos: args.todos }),
                frequency,
                interval,
                ...ruleExtras,
              },
              opts,
            ),
          );
        }
        if (args.uuid === undefined) return usage(`action "${args.action}" requires uuid`);
        if (args.action === "pause" || args.action === "resume") {
          const op =
            args.scope === "todo"
              ? args.action === "pause"
                ? "todo.pause-repeat"
                : "todo.resume-repeat"
              : args.action === "pause"
                ? "project.pause-repeat"
                : "project.resume-repeat";
          return mutationResult(await c.write.run(op, { uuid: args.uuid }, opts));
        }
        // start | reschedule
        if (frequency === undefined && interval === undefined && args.action === "reschedule") {
          // The RE-ANCHOR spelling: a date alone moves the series and keeps its
          // rule (no GUI drive, so no acknowledgement). Every other rule field is
          // refused by the library — it cannot be expressed on this path.
          if (args.when === undefined) {
            return usage('action "reschedule" requires frequency and interval, or when');
          }
          return mutationResult(
            await c.write.run(
              args.scope === "todo" ? "todo.reschedule-repeat" : "project.reschedule-repeat",
              { uuid: args.uuid, next: args.when as IsoDate },
              opts,
            ),
          );
        }
        if (frequency === undefined || interval === undefined) {
          return usage(`action "${args.action}" requires frequency and interval`);
        }
        const extras = {
          ...repeatExtras(args, frequency),
          ...(args.when !== undefined && { next: args.when as IsoDate }),
        };
        if (args.scope === "todo") {
          if (args.action === "start") {
            return mutationResult(
              await c.write.makeRepeatingTodo(args.uuid, { frequency, interval, ...extras }, opts),
            );
          }
          return mutationResult(
            await c.write.run(
              "todo.reschedule-repeat",
              { uuid: args.uuid, frequency, interval, ...extras },
              opts,
            ),
          );
        }
        // scope project
        if (args.action === "reschedule") {
          return mutationResult(
            await c.write.run(
              "project.reschedule-repeat",
              { uuid: args.uuid, frequency, interval, ...extras },
              opts,
            ),
          );
        }
        // scope project, action start → the dedicated make-repeating method
        return mutationResult(
          await c.write.makeRepeatingProject(args.uuid, { frequency, interval, ...extras }, opts),
        );
      }),
  );

  registerTool(
    "duplicate_item",
    {
      description:
        "Duplicate a to-do or project and return the copy's uuid; a duplicated project " +
        "includes its children. Not available for repeating items.",
      inputSchema: { uuid: z.string(), ...dryRunShape, ...preserveModifiedShape, ...opIdShape },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const c = getClient();
        return mutationResult(
          itemType(args.uuid) === "to-do"
            ? await c.write.duplicateTodo(args.uuid, writeOptions(args))
            : await c.write.duplicateProject(args.uuid, writeOptions(args)),
        );
      }),
  );

  registerTool(
    "clone_item",
    {
      description:
        "Clone a to-do or project — a faithful content copy through official write surfaces and " +
        "return the clone's uuid. Copies title, notes, tags, when, reminder, deadline, checklist " +
        "items and their checked state, container, and completed/canceled state with the exact " +
        "original timestamp; a project also copies its area, headings, and children. The clone is " +
        "a new capture (a new uuid, created now, at its container's usual position). Refuses a " +
        "trashed source and a project holding a nested repeating template. A repeating template is " +
        "cloned as a NEW repeating series (its content plus the source's rule, minted fresh — no " +
        "instances copied); this drives the app (requires dangerously_drive_gui) and refuses a " +
        "rule the Repeat dialog cannot express. Undo trashes the clone (a template clone trashes " +
        "the new series). Not the same as duplicate_item (Things' own native copy).",
      inputSchema: {
        uuid: z.string(),
        title: z
          .string()
          .optional()
          .describe("Give the clone a different title (default: the source's title)"),
        preserve_created: z
          .boolean()
          .optional()
          .describe("Copy the source's creation date onto the clone (minute resolution)"),
        ...driveGuiShape,
        ...dryRunShape,
        ...opIdShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const c = getClient();
        const clone = {
          ...(args.title !== undefined && { title: args.title }),
          ...(args.preserve_created === true && { preserveCreated: true }),
        };
        return mutationResult(
          itemType(args.uuid) === "to-do"
            ? await c.write.cloneTodo(args.uuid, clone, writeOptions(args))
            : await c.write.cloneProject(args.uuid, clone, writeOptions(args)),
        );
      }),
  );

  // -------------------------------------------------------------- projects

  registerTool(
    "add_project",
    {
      description:
        "Create a project and return its uuid. Optionally place it in an area, schedule " +
        "it, set a deadline, and seed it with initial to-dos.",
      inputSchema: {
        title: z.string(),
        notes: z.string().optional().describe(`Notes body — ${NOTES_FORMAT}`),
        area: z.string().optional().describe(`Destination area (${REF_FORMAT})`),
        when: whenSchema,
        deadline: z.string().optional().describe(DATE_FORMAT),
        todos: z.array(z.string()).optional().describe("Initial child to-do titles"),
        created_at: z
          .string()
          .optional()
          .describe(`Born with this creation timestamp (${RESOLUTION_DATE_FORMAT})`),
        completed_at: z
          .string()
          .optional()
          .describe(
            `Born completed, in the Logbook, with this completion timestamp ` +
              `(${RESOLUTION_DATE_FORMAT}); cannot seed open child to-dos`,
          ),
        ...tzShape,
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const badZone = badTz(args.tz);
        if (badZone !== null) return badZone;
        return mutationResult(
          await getClient().write.addProject(
            {
              title: args.title,
              ...(args.notes !== undefined && { notes: args.notes }),
              ...(args.area !== undefined && { area: containerRef(args.area) }),
              ...(args.when !== undefined && { when: args.when as never }),
              ...(args.deadline !== undefined && { deadline: args.deadline }),
              ...(args.todos !== undefined && { todos: args.todos }),
              ...(args.created_at !== undefined && { createdAt: args.created_at }),
              ...(args.completed_at !== undefined && { completedAt: args.completed_at }),
            },
            writeOptions(args),
          ),
        );
      }),
  );

  registerTool(
    "move_project",
    {
      description:
        "Move one or more projects as an ordered block (spec §4/§5). Pass at most one " +
        "destination: to_area, or no_area (leave the area — a project's complete detach). To " +
        "REORDER projects among their siblings without changing area, pass a position " +
        "(first/last/before/after) and NO destination. An anchor positions but never migrates. " +
        "The project's status and schedule are unaffected; the result's placementClass states " +
        "whether top-of-bucket placement was guaranteed.",
      inputSchema: {
        uuids: z.array(z.string()).describe(`The projects to move (${REF_FORMAT}), in order`),
        to_area: z.string().optional().describe(`Destination area (${REF_FORMAT})`),
        no_area: z.boolean().optional().describe("Leave the current area (a project's detach)"),
        ...positionShape,
        ...dryRunShape,
        ...preserveModifiedShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const dests: ProjectMoveDestination[] = [];
        if (args.to_area !== undefined)
          dests.push({ kind: "area", ref: containerRef(args.to_area) });
        if (args.no_area === true) dests.push({ kind: "no-area" });
        if (dests.length > 1) return usage("pass at most one of to_area / no_area");
        const position = movePositionArgs(args);
        if (position === "conflict") return usage("pass at most one of first/last/before/after");
        const request: ProjectMoveRequest = {
          uuids: args.uuids,
          ...(dests[0] !== undefined && { destination: dests[0] }),
          ...(position !== undefined && { position }),
        };
        return moveResult(await getClient().write.moveProjects(request, writeOptions(args)));
      }),
  );

  // ----------------------------------------------------------------- areas

  registerTool(
    "add_area",
    {
      description: "Create an area, optionally tagged. Tags must exist unless create_tags is set.",
      inputSchema: {
        title: z.string(),
        tags: z.array(z.string()).optional().describe(`Tags — ${TAG_REF_FORMAT}`),
        ...createTagsShape,
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () =>
        mutationResult(
          await getClient().write.addArea(
            { title: args.title, ...(args.tags !== undefined && { tags: args.tags }) },
            writeOptions(args),
          ),
        ),
      ),
  );

  // ------------------------------------------------------------------ tags

  registerTool(
    "add_tag",
    {
      description: "Create a tag, optionally nested under an existing parent tag.",
      inputSchema: {
        title: z.string(),
        parent: z.string().optional().describe("Existing parent tag name"),
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () =>
        mutationResult(
          await getClient().write.addTag(
            { title: args.title, ...(args.parent !== undefined && { parent: args.parent }) },
            writeOptions(args),
          ),
        ),
      ),
  );

  registerTool(
    "log_now",
    {
      description:
        "Move completed items to the Logbook now. The result discloses how many items were moved " +
        "(observed.logged); when none are waiting it logs nothing — a clean no-op, not an error. " +
        "This cannot be undone.",
      inputSchema: { ...dryRunShape, ...preserveModifiedShape, ...opIdShape },
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => mutationResult(await getClient().write.logNow(writeOptions(args)))),
  );

  // -------------------------------------------------- generic + discovery

  registerTool(
    "run_operation",
    {
      description:
        "Run any cataloged operation by kind — the generic entry for operations without a " +
        "dedicated tool (e.g. trash.empty). Call capabilities first for the catalog of " +
        "operation kinds and their parameter shapes (each entry carries a params list naming " +
        "every field, whether it is optional, and the shape it accepts). A malformed params " +
        "bag — an unknown field, a wrong type, a bare string where a container reference " +
        "object belongs — is refused before anything runs.",
      inputSchema: {
        op: z.enum(OPERATION_KINDS as unknown as [string, ...string[]]),
        params: z
          .record(z.string(), z.unknown())
          .describe('Operation params, e.g. {"uuid": "..."} — shapes per `capabilities`'),
        acknowledge_checklist_reset: z.boolean().optional(),
        acknowledge_project_reopen: z.boolean().optional(),
        acknowledge_tag_subtree: z
          .boolean()
          .optional()
          .describe("tag.delete: confirm permanent deletion of ALL nested child tags"),
        dangerously_permanent: z
          .boolean()
          .optional()
          .describe("Required for area/tag delete and trash.empty (PERMANENT, no Trash)"),
        allow_non_empty_area: z
          .boolean()
          .optional()
          .describe("area.delete: delete a non-empty area together with its contents"),
        ...dryRunShape,
        ...preserveModifiedShape,
        ...opIdShape,
      },
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      guard(async () =>
        mutationResult(
          await getClient().write.run(
            args.op as OperationKind,
            args.params as never,
            writeOptions(args),
          ),
        ),
      ),
  );

  registerTool(
    "batch",
    {
      description:
        "Run several operations in order, each independently — there are no transactions, " +
        "and a failure does not roll back earlier operations. A statically-invalid operation " +
        "(unknown op, an unknown or wrongly-typed param, a $ref to an undeclared/forward " +
        "temp_id, a duplicate temp_id) refuses the WHOLE batch before anything runs, naming " +
        "every bad operation and the field it names. A container param takes an object " +
        '({"project": {"uuid": "…"}}), never a bare string. Otherwise ' +
        "per-operation results return in order. By DEFAULT a runtime failure STOPS the batch " +
        "(later operations reported not-run, with resume guidance in the summary); " +
        "continue_on_error runs past failures. " +
        "CHAINING: an operation that creates something may carry temp_id (a handle); a LATER " +
        'operation references that new uuid as "$handle" in any id/container field (dotted ' +
        '"$handle.instance"/"$handle.replaced" reach a repeating op\'s spawned instance / ' +
        "replaced source). A temp_id is valid only on a creating operation (not tag.add — " +
        "reference a tag by title) and unique per batch. IDEMPOTENCY: op_id makes resubmission " +
        "safe — an operation matching an earlier success is reported already-applied, not " +
        "re-created (put an op_id on EVERY operation so a stopped batch can be resubmitted " +
        "verbatim to resume). TIMELINE: preserve_modified applies to EVERY operation (an " +
        "operation may override it with its own options.preserve_modified), so a bulk re-tag " +
        "stays off the modification-date timeline under one undo token. The result adds " +
        "temp_id_mapping (handle → uuid) and undo_token, which reverses the whole batch as one " +
        "unit via the undo tool.",
      inputSchema: {
        ops: z
          .array(
            z.object({
              op: z.enum(OPERATION_KINDS as unknown as [string, ...string[]]),
              params: z.record(z.string(), z.unknown()),
              temp_id: z
                .string()
                .optional()
                .describe('Handle for this op\'s new uuid, referenced later as "$handle"'),
              op_id: z
                .string()
                .optional()
                .describe(
                  "Idempotency id — a resubmitted op matching an earlier success is skipped",
                ),
              options: z
                .object({
                  acknowledge_checklist_reset: z.boolean().optional(),
                  acknowledge_project_reopen: z.boolean().optional(),
                  dangerously_permanent: z.boolean().optional(),
                  acknowledge_tag_subtree: z.boolean().optional(),
                  allow_non_empty_area: z.boolean().optional(),
                  dangerously_drive_gui: z.boolean().optional(),
                  preserve_modified: z
                    .boolean()
                    .optional()
                    .describe(
                      "Keep THIS operation off the modification-date timeline; overrides the " +
                        "run-level preserve_modified (false opts one operation back on)",
                    ),
                })
                .optional(),
            }),
          )
          .describe("Ops in execution order"),
        continue_on_error: z
          .boolean()
          .optional()
          .describe("Run past a failed op instead of stopping (default: stop on failure)"),
        ...dryRunShape,
        ...preserveModifiedShape,
      },
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        // Map each op's snake_case acknowledgements into the batch engine's
        // option names, and apply the process-wide disruption ceiling — batch
        // takes it per-op, and MCP exposes no per-op override, so it is uniform.
        const ceiling = options.maxDisruption;
        const ops: BatchOp[] = args.ops.map((op) => {
          const o = op.options;
          const opts: NonNullable<BatchOp["options"]> = {
            ...(o?.acknowledge_checklist_reset === true && { acknowledgeChecklistReset: true }),
            ...(o?.acknowledge_project_reopen === true && { acknowledgeProjectReopen: true }),
            ...(o?.dangerously_permanent === true && { dangerouslyPermanent: true }),
            ...(o?.acknowledge_tag_subtree === true && { acknowledgeTagSubtree: true }),
            ...(o?.allow_non_empty_area === true && { allowNonEmptyArea: true }),
            ...(o?.dangerously_drive_gui === true && { dangerouslyDriveGui: true }),
            // Per-op override of the run-level preserve_modified; passed through
            // when EXPLICIT (including false, which opts one op back onto the
            // timeline) so the batch engine's `??` precedence sees it.
            ...(o?.preserve_modified !== undefined && {
              preserveModified: o.preserve_modified,
            }),
            ...(ceiling !== undefined && { maxDisruption: ceiling }),
          };
          return {
            op: op.op as OperationKind,
            params: op.params,
            ...(op.temp_id !== undefined && { tempId: op.temp_id }),
            ...(op.op_id !== undefined && { opId: op.op_id }),
            ...(Object.keys(opts).length > 0 && { options: opts }),
          };
        });
        const batchResult = await getClient().write.batch(ops, {
          ...(args.dry_run === true && { dryRun: true }),
          ...(args.continue_on_error === true && { continueOnError: true }),
          ...(args.preserve_modified === true && { preserveModified: true }),
          actor: mcpActor(),
        });
        // First block: the per-op results, each FLATTENED to the wire shape (a
        // string `outcome` with the variant fields hoisted — parity with the CLI
        // JSONL stream, docs/contract.md). Second block (additive): the batch
        // chaining/undo summary, present only when the batch minted a token or
        // bound temp ids.
        const lines = batchResult.results.map(flattenBatchLine);
        // Any failed line makes the call an error (the CLI exits nonzero for the
        // same input); the per-line account stays the payload either way.
        const flag = batchResult.results.some((r) => outcomeFailed(r.outcome))
          ? failedResult
          : (r: ToolResult) => r;
        const hasSummary =
          batchResult.undoToken !== undefined ||
          batchResult.resumption !== undefined ||
          Object.keys(batchResult.tempIdMapping).length > 0;
        if (!hasSummary) return flag(jsonResult(lines));
        return flag({
          content: [
            { type: "text", text: JSON.stringify(lines) },
            {
              type: "text",
              text: JSON.stringify({
                tempIdMapping: batchResult.tempIdMapping,
                ...(batchResult.undoToken !== undefined && { undoToken: batchResult.undoToken }),
                // Resume guidance when a runtime failure stopped the batch (Change 2).
                ...(batchResult.resumption !== undefined && {
                  resumption: batchResult.resumption,
                }),
              }),
            },
          ],
        });
      }),
  );

  registerTool(
    "reorder",
    {
      description:
        "The ONE reorder tool — rearrange a single-KIND set IN PLACE: to-dos, projects, headings, " +
        "OR sidebar areas. This REARRANGES, never changes what an item belongs to (to change " +
        "membership use move_todo / move_project). All refs must be one kind; only to-dos and " +
        "projects may intermix, and only on the shared Today/Evening/day axes. A mixed-kind set, " +
        "a cross-container set, and a non-member anchor each get one precise refusal. The refs " +
        "order is the resulting order; unmentioned siblings keep theirs. Bare (no position) " +
        "assembles the named items as a block at the EARLIEST one's current slot; start/end/" +
        "before/after position the block. A Today or This Evening member also holds a slot in its " +
        "container, so a set coherent on BOTH axes is ambiguous — pass `in` to name the axis. " +
        "HEADINGS: same-project heading re-ranking drives the local Things app (keyboard " +
        "shortcuts on the heading row; children follow) and must be turned on the same way as " +
        "areas below. It covers the open headings only — a completed or canceled heading is not " +
        "shown in the project view, so it is stepped over and cannot be moved or used as an " +
        "anchor. AREAS: this drives the local Things app (sidebar drag) and " +
        "must be turned on with `things config set ui-enabled true` plus dangerously_drive_gui, " +
        "and additionally with `things config set experimental-area-reorder true` — it reads the " +
        "sidebar through the Accessibility API between gestures and needs the app to itself while " +
        "it runs, so a far move can take about a minute and every other change from this package " +
        "waits for it; the areas' projects and to-dos are untouched. Ordering the Today, Inbox, or Someday " +
        "lists, or a project's to-dos, must first be enabled once via `things config set " +
        "allow-experimental true`.",
      inputSchema: {
        refs: z
          .array(z.string())
          .describe(
            "The items to rearrange (one kind: to-dos, projects, headings, or areas), in the " +
              "order they should land (may be a subset). Each is a uuid, partial-uuid, or unique " +
              "name; a name matching several items is refused with the matches listed.",
          ),
        start: z.boolean().optional().describe("place the block at the start of its scope"),
        end: z.boolean().optional().describe("place the block at the end of its scope"),
        before: z
          .string()
          .optional()
          .describe(
            "place the block immediately before this item (uuid, partial-uuid, or unique name)",
          ),
        after: z
          .string()
          .optional()
          .describe(
            "place the block immediately after this item (uuid, partial-uuid, or unique name)",
          ),
        in: z
          .string()
          .optional()
          .describe(
            "to-dos/projects only — name the axis to reorder on: today | evening | anytime | " +
              "someday | inbox, a project/area/heading ref (uuid or unique title), upcoming (the " +
              "one future day the set shares), or a YYYY-MM-DD day-block. A stage-list or " +
              "container axis sorts one KIND at a time; only today | evening | upcoming | a " +
              "day-block intermix both kinds.",
          ),
        ...driveGuiShape,
        ...dryRunShape,
        ...preserveModifiedShape,
      },
      annotations: NON_DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        const position = reorderPositionArgs(args);
        if (position === "conflict") return usage("pass at most one of start/end/before/after");
        const request: ReorderRequest = {
          uuids: args.refs,
          ...(position !== undefined && { position }),
          ...(args.in !== undefined && { in: args.in }),
        };
        return moveResult(await getClient().write.reorderAny(request, writeOptions(args)));
      }),
  );

  registerTool(
    "undo",
    {
      description:
        "Undo the last N changes, newest first (changes made directly in the Things app " +
        "cannot be undone here). By default this undoes only changes made through THIS " +
        "connection — this client's own writes; it will not touch the user's own edits, or " +
        'another client\'s, unless you pass by="*" (all authors) or a specific author name; ' +
        "pass a txn token to undo one exact change. last/by select the N newest NOT-YET-undone " +
        "changes: a change already undone is SKIPPED, so repeating undo with last:N walks " +
        "progressively deeper into history instead of re-selecting the same changes. An " +
        "irreversible change is NOT skipped — it still counts toward N and is reported every " +
        "pass, so you see it rather than silently reaching past it. Some changes cannot be " +
        "reversed — permanent deletions, or changes whose prior state is unknown — and are " +
        "reported as irreversible; a to-do brought back from an undone delete returns to the " +
        "Inbox " +
        "without its schedule. Undoing the creation of an area or tag deletes it " +
        "permanently — requires dangerously_permanent. An undo is refused when the item " +
        "changed outside this interface since (its list or project, status, schedule, " +
        "trashed state, or a field like the title moved) — pass " +
        "acknowledge_out_of_band_changes to overwrite it anyway.",
      inputSchema: {
        last: z.number().int().min(1).optional().describe("How many to unwind (default 1)"),
        by: z
          .string()
          .optional()
          .describe(
            'Whose changes to undo: an exact author name, or "*" for everyone. Defaults to ' +
              "this client's own writes (only changes made through this connection). Matches " +
              "exactly. Selects WHICH changes to undo, and never a change already undone. Not " +
              "combinable with txn.",
          ),
        txn: z
          .string()
          .optional()
          .describe(
            "Undo exactly the one change with this undo token (the undoToken field returned " +
              "by the mutation); immune to interleaving. Not combinable with last/by.",
          ),
        dangerously_permanent: z.boolean().optional(),
        acknowledge_out_of_band_changes: z
          .boolean()
          .optional()
          .describe(
            "Proceed even when the item changed outside this interface since (in the Things app " +
              "or by another tool) — overwrites whatever the out-of-band change left, instead of " +
              "refusing.",
          ),
        ...dryRunShape,
        ...preserveModifiedShape,
      },
      annotations: DESTRUCTIVE,
    },
    async (args) =>
      guard(async () => {
        if (args.txn !== undefined && (args.last !== undefined || args.by !== undefined)) {
          return usage("txn cannot be combined with last or by");
        }
        const items = await getClient().write.undo({
          ...(args.last !== undefined && { last: args.last }),
          ...(args.txn !== undefined && { txn: args.txn }),
          // Asymmetric default: agents must not clobber the user's own edits (or
          // another client's) without explicitly opting in via by:"*". Scoped to
          // this client's own handshake identity, so each session undoes its own.
          ...(args.txn === undefined && { by: args.by ?? mcpActor() }),
          ...(args.dry_run === true && { dryRun: true }),
          ...(args.dangerously_permanent === true && { dangerouslyPermanent: true }),
          ...(args.acknowledge_out_of_band_changes === true && {
            acknowledgeOutOfBandChanges: true,
          }),
          actor: mcpActor(),
        });
        // A failed or partial inverse makes the call an error (the CLI exits 3);
        // the per-item account stays the payload.
        return items.some((i) => i.outcome === "failed" || i.outcome === "partial")
          ? failedResult(jsonResult(items))
          : jsonResult(items);
      }),
  );

  registerTool(
    "capabilities",
    {
      description:
        "Support reference for every operation kind usable with run_operation and batch: " +
        "whether it is available, its caveats, and the confirmation parameters it needs.",
      inputSchema: {
        op: z
          .enum(OPERATION_KINDS as unknown as [string, ...string[]])
          .optional()
          .describe("Limit to one operation kind"),
      },
      annotations: READ_ONLY,
    },
    async (args) => guard(() => jsonResult(capabilitiesTable(args.op as OperationKind))),
  );

  registerTool(
    "doctor",
    {
      description:
        "Check the environment: whether the Things app and its database are reachable, " +
        "whether changes can be made, any one-time setup still needed (macOS permissions, " +
        "the app's 'Enable Things URLs' setting), whether the environment changed since " +
        "the last successful write, and a sync-health summary (whether the app is running, how " +
        "recently the data changed, and — when a Things Cloud account is attached — the last " +
        "sync attempt), with steps to fix.",
      inputSchema: {
        probe_automation: z
          .boolean()
          .optional()
          .describe(
            "Also actively test whether automation of Things is authorized. May show a " +
              "one-time macOS consent prompt on the machine; skipped when Things is not " +
              "running.",
          ),
      },
      annotations: READ_ONLY,
    },
    async (args) =>
      guard(() => {
        const { report, error } = diagnose(options.dbPath, {
          ...(args.probe_automation === true && { probeAutomation: true }),
        });
        return report !== null
          ? jsonResult(report)
          : errorResult(error ?? { code: "unexpected", message: "no report" });
      }),
  );

  registerTool(
    "op_result",
    {
      description:
        "Look up what happened to a write you dispatched with op_id, from the local change history " +
        "alone (opens no database, changes nothing). Use it to recover the outcome when the write " +
        "call was interrupted before it returned — call this instead of re-reading the item and " +
        "guessing. Reports FOUND (the final result + target + observation), IN-FLIGHT (still " +
        "running — call again in a few seconds; do not re-send the write), ORPHANED (it started " +
        "and its process ended without recording an outcome, so the outcome is UNCERTAIN — " +
        "re-read the target, do not blind-retry), or UNKNOWN (no such op_id in history).",
      inputSchema: { op_id: z.string().describe("the op_id the original write carried") },
      annotations: READ_ONLY,
    },
    async (args) => guard(() => readResult(opResult(assertOpId(args.op_id)))),
  );

  registerTool(
    "rescue_status",
    {
      description:
        "Report why Things is unresponsive to commands, when one is failing in a way the data " +
        "does not explain. A dialog left open in Things stops the app sending changes to Things " +
        "Cloud and makes it answer that items you can plainly see are not there, so writes fail " +
        "as if the item were missing. Reports whether a dialog is open and which one, how many " +
        "are stacked, which application owns the keyboard, and whether another command is " +
        "holding the change lock and for how long. Reads only — nothing is clicked, closed or " +
        "quit. Closing a dialog and restarting Things are available on the command line as " +
        "`things rescue dismiss` and `things rescue relaunch`; tell the user to run one of those.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => guard(async () => jsonResult(await rescueStatus())),
  );

  return server;
}
