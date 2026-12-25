/** Finding the diagram a command is about, and the project folder it belongs to. */
import * as fs from "fs";
import * as path from "path";
import type * as vscode from "vscode";
import type { Engine } from "./engine";

export type Vs = typeof vscode;

export const CONFIG_FILE = "aws-viz.config.json";
export const LOCK_FILE = "aws-viz.lock.json";

/** Diagram types every library version reads. */
const LEGACY_EXTENSIONS = [".drawio"];
/** Diagram types the 0.1+ engine reads. */
const ENGINE_EXTENSIONS = [".drawio", ".dio", ".drawio.svg", ".drawio.png"];

export function isDiagramPath(file: string, newEngine: boolean): boolean {
  const lower = file.toLowerCase();
  return (newEngine ? ENGINE_EXTENSIONS : LEGACY_EXTENSIONS).some((e) => lower.endsWith(e));
}

export function isConfigPath(file: string): boolean {
  return path.basename(file) === CONFIG_FILE;
}

export interface Project {
  /** The project folder: where template.yaml and the lock file are. */
  root: string;
  /** Absolute path of the diagram. */
  diagram: string;
  /** Path of the diagram from the project folder, with forward slashes. */
  relative: string;
}

export function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/** The nearest folder from `start` up to `stop` (inclusive) that has an aws-viz config or lock file. */
export function findProjectRoot(start: string, stop: string | undefined): string | undefined {
  let dir = start;
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE)) || fs.existsSync(path.join(dir, LOCK_FILE))) return dir;
    const parent = path.dirname(dir);
    if (dir === stop || parent === dir) return undefined;
    if (stop === undefined) return undefined;
    dir = parent;
  }
}

/**
 * The project of a diagram. The project folder is the nearest folder with an aws-viz config or lock
 * file, looking from the diagram up to its workspace folder; otherwise the workspace folder that
 * contains the diagram (in a multi-root workspace, that one and not the first); otherwise, for a
 * file outside every workspace folder or with no folder open, the diagram's own folder.
 */
export function locateProject(vs: Vs, uri: vscode.Uri): Project {
  const diagram = uri.fsPath;
  const folder = vs.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
  const own = path.dirname(diagram);
  const root = findProjectRoot(own, folder) ?? folder ?? own;
  return { root, diagram, relative: toPosix(path.relative(root, diagram)) };
}

/** The file a command should act on: the one it was given, else the one in the active editor or tab. */
export function targetUri(vs: Vs, given: unknown): vscode.Uri | undefined {
  if (given && typeof (given as vscode.Uri).fsPath === "string") return given as vscode.Uri;
  const editor = vs.window.activeTextEditor?.document.uri;
  if (editor) return editor;
  // Custom editors (the Draw.io extension, image previews) have no text editor; the tab knows the file.
  const input = vs.window.tabGroups?.activeTabGroup?.activeTab?.input as { uri?: vscode.Uri } | undefined;
  return input?.uri;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * The diagrams to plan together with `relative`. A project can be drawn in several files; planning
 * one of them alone would look as if the resources of the others had been removed.
 */
export function diagramsToPlan(engine: Engine, root: string, relative: string): string[] | undefined {
  // The config says which diagrams make up the project today, so it is asked first.
  let configured: string[] = [];
  try {
    configured = engine.loadConfig(root).config.diagrams ?? [];
  } catch {
    // An unreadable config is reported by the plan itself.
  }
  // Undefined lets the engine use the list in the config.
  if (configured.includes(relative)) return undefined;
  if (configured.length > 0) return [relative];
  // With no list in the config, the lock file remembers which diagrams were planned together.
  const lock = readJson(path.join(root, LOCK_FILE)) as { diagrams?: unknown } | undefined;
  const locked = Array.isArray(lock?.diagrams) ? lock.diagrams.filter((d): d is string => typeof d === "string") : [];
  if (locked.length > 1 && locked.includes(relative)) return locked.filter((d) => fs.existsSync(path.join(root, d)));
  return [relative];
}

/** A message for the user from anything that was thrown. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const hint = (error as { hint?: unknown }).hint;
    return typeof hint === "string" && hint !== "" ? `${error.message} ${hint}` : error.message;
  }
  return typeof error === "string" ? error : JSON.stringify(error) ?? String(error);
}

/** Everything known about an error, for the log. */
export function errorDetail(error: unknown): string {
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
  return errorMessage(error);
}
