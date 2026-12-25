/** Planning with the 0.1+ engine, and the questions a plan can raise before it may be applied. */
import type { Conflict, Engine, Plan, ResourceChange } from "./engine";
import { diagramsToPlan, Project, Vs } from "./project";

/** Answers the user has given so far; each one changes the next plan. */
export interface PlanChoices {
  keepMine: string[];
  acceptDiagram: string[];
  allowRemove: string[];
}

export function noChoices(): PlanChoices {
  return { keepMine: [], acceptDiagram: [], allowRemove: [] };
}

export function makePlan(vs: Vs, engine: Engine, project: Project, choices: PlanChoices = noChoices()): Plan {
  const diagrams = diagramsToPlan(engine, project.root, project.relative);
  return engine.planProject({
    root: project.root,
    ...(diagrams ? { diagrams } : {}),
    // Plugins are code from the workspace, so they run only when the workspace is trusted.
    plugins: vs.workspace.isTrusted === true,
    ...(choices.keepMine.length > 0 ? { keepMine: choices.keepMine } : {}),
    ...(choices.acceptDiagram.length > 0 ? { acceptDiagram: choices.acceptDiagram } : {}),
    ...(choices.allowRemove.length > 0 ? { allowRemove: choices.allowRemove } : {}),
  });
}

const REMOVAL_CODES = new Set(["AVZ403", "AVZ404"]);
/** AVZ402 repeats each conflict as a diagnostic; conflicts are handled on their own. */
const CONFLICT_CODE = "AVZ402";

/** Stateful resources (tables, buckets, queues...) this plan removes or replaces. */
export function statefulRemovals(plan: Plan): ResourceChange[] {
  return plan.changeSet.resources.filter((r) => (r.op === "remove" || r.op === "replace") && r.stateful && r.dataLoss !== "none");
}

export interface Blockers {
  /** Errors that only editing the diagram or the project can fix. */
  errors: number;
  conflicts: Conflict[];
  /** Stateful removals the user has not confirmed yet. */
  removals: ResourceChange[];
}

export function blockersOf(plan: Plan, choices: PlanChoices): Blockers {
  const errors = plan.changeSet.diagnostics.filter((d) => d.severity === "error");
  const waiting = errors.some((d) => REMOVAL_CODES.has(d.code));
  const allowed = new Set(choices.allowRemove.map((n) => n.toLowerCase()));
  return {
    errors: errors.filter((d) => !REMOVAL_CODES.has(d.code) && d.code !== CONFLICT_CODE).length,
    conflicts: plan.changeSet.conflicts,
    removals: waiting ? statefulRemovals(plan).filter((r) => !allowed.has(r.logicalId.toLowerCase())) : [],
  };
}

export function describeRemoval(r: ResourceChange): string {
  const what = r.op === "replace" ? "is replaced" : "is removed";
  const effect = r.dataLoss === "orphaned" ? "the deployed resource is kept but no longer managed" : "its data is deleted on the next deployment";
  return `${r.logicalId} ${what}: ${effect}.`;
}

export function countFiles(plan: Plan): string {
  const files = plan.changeSet.files;
  const count = (op: string) => files.filter((f) => f.op === op).length;
  const parts = [
    count("create") ? `create ${count("create")}` : "",
    count("edit") ? `edit ${count("edit")}` : "",
    count("delete") ? `delete ${count("delete")}` : "",
    count("move") ? `move ${count("move")}` : "",
  ].filter(Boolean);
  return `${parts.join(", ")} file${files.length === 1 ? "" : "s"}`;
}

export function listFiles(paths: string[], limit = 12): string {
  const shown = paths.slice(0, limit);
  const rest = paths.length - shown.length;
  return shown.join("\n") + (rest > 0 ? `\n… and ${rest} more` : "");
}

export const KEEP_MINE = "Keep mine";
export const USE_DIAGRAM = "Use the diagram's";

function short(value: unknown): string {
  if (value === undefined) return "(none)";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/** Asks which side of a conflict wins. Returns false if the user cancelled. */
export async function askConflict(vs: Vs, conflict: Conflict, choices: PlanChoices): Promise<boolean> {
  const answer = await vs.window.showWarningMessage(
    `You and the diagram both changed ${conflict.path} in ${conflict.file}.`,
    { modal: true, detail: `Yours: ${short(conflict.current)}\nThe diagram's: ${short(conflict.desired)}\nBefore: ${short(conflict.base)}` },
    KEEP_MINE,
    USE_DIAGRAM
  );
  if (answer === KEEP_MINE) choices.keepMine.push(conflict.path);
  else if (answer === USE_DIAGRAM) choices.acceptDiagram.push(conflict.path);
  else return false;
  return true;
}

/** Asks to confirm stateful removals. Returns false if the user cancelled. */
export async function askRemovals(vs: Vs, removals: ResourceChange[], choices: PlanChoices): Promise<boolean> {
  const names = removals.map((r) => r.logicalId).join(", ");
  const button = removals.length === 1 ? `Allow removing ${names}` : `Allow removing ${removals.length} resources`;
  const answer = await vs.window.showWarningMessage(
    removals.length === 1 ? `${names} holds data and is no longer in the diagram.` : `${removals.length} resources that hold data are no longer in the diagram: ${names}.`,
    { modal: true, detail: removals.map(describeRemoval).join("\n") },
    button
  );
  if (answer !== button) return false;
  choices.allowRemove.push(...removals.map((r) => r.logicalId));
  return true;
}
