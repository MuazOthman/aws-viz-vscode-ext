/**
 * The only place that touches `@muazothman/aws-viz`.
 *
 * The extension is built against the published 0.0.x library, and also runs with the rewritten
 * engine (0.1 and later). The engine is detected at run time by its `ENGINE_API` export; the types
 * below describe the parts of it the extension uses, because 0.0.x has no types for them.
 */
import type { AWSViz, AWSVizOptions } from "@muazothman/aws-viz";

export interface ShapeRef {
  file: string;
  pageId: string;
  cellId: string;
  pageName?: string;
}

export interface DiagramEdit {
  op: "setProperty" | "setLabel" | "setParent" | "addShape" | "addEdge";
  shape?: ShapeRef;
  key?: string;
  value?: string;
}

export interface EngineDiagnostic {
  code: string;
  severity: "error" | "warning" | "info";
  message: string;
  hint?: string;
  shapes: ShapeRef[];
  fix?: { title: string; edits: DiagramEdit[] };
  line?: number;
  file?: string;
}

export interface Resource {
  id: string;
  kind: string;
  label: string;
  logicalId: string;
  settings: Record<string, unknown>;
  shapes: ShapeRef[];
}

export interface Connection {
  id: string;
  from: string;
  to: string;
  intent: string;
  label: string;
}

export interface AppModel {
  resources: Resource[];
  connections: Connection[];
  diagnostics: EngineDiagnostic[];
}

export interface Conflict {
  path: string;
  file: string;
  base: unknown;
  current: unknown;
  desired: unknown;
  message: string;
}

export interface ResourceChange {
  op: "add" | "update" | "remove" | "relabel" | "replace";
  resourceId: string;
  logicalId: string;
  label: string;
  kind: string;
  stateful: boolean;
  dataLoss: "none" | "orphaned" | "destroyed";
}

export interface FileChange {
  path: string;
  op: "create" | "edit" | "delete" | "move";
  before?: string;
  after?: string;
}

export interface ChangeSet {
  resources: ResourceChange[];
  files: FileChange[];
  conflicts: Conflict[];
  diagnostics: EngineDiagnostic[];
  summary: { resources: number; connections: number; diagrams: string[] };
}

export interface LockResource {
  kind: string;
  label: string;
  logicalId: string;
  handlerDir?: string;
  shapes?: Array<{ file?: string }>;
}

export interface Plan {
  model: AppModel;
  changeSet: ChangeSet;
  writes: Record<string, string>;
  deletes: string[];
  lock: { diagrams: string[]; resources: Record<string, LockResource> };
  blocked: boolean;
}

export interface ProjectOptions {
  root: string;
  diagrams?: string[];
  /** Load the plugins named in the config. Plugins are code: only for trusted workspaces. */
  plugins?: boolean;
  allowRemove?: string[];
  acceptDiagram?: string[];
  keepMine?: string[];
}

export type SettingSpec = {
  type: "string" | "number" | "boolean" | "duration" | "booleanOrName" | "map";
  doc: string;
  enum?: string[];
  pattern?: string;
  min?: number;
  max?: number;
  integer?: boolean;
  example?: string;
};

export interface KindDefinition {
  kind: string;
  title: string;
  settings: Record<string, SettingSpec>;
}

export interface RenderOptions {
  file?: string;
  pageId?: string;
  changeSet?: ChangeSet;
  showDiagnostics?: boolean;
}

export interface Engine {
  api: number;
  planProject(options: ProjectOptions): Plan;
  applyPlan(root: string, plan: Plan): { written: string[]; deleted: string[] };
  formatChangeSet(changeSet: ChangeSet, model: AppModel, options?: { verbose?: boolean }): string;
  applyDiagramEdits(text: string, edits: DiagramEdit[], file?: string): string;
  defaultCatalog(): { kind(kind: string): KindDefinition | undefined };
  loadConfig(root: string): { config: { diagrams: string[]; template: string } };
  /** Present only in engines that include the renderer. */
  renderSvg?: (model: AppModel, options?: RenderOptions) => string;
  renderMermaid?: (model: AppModel, options?: RenderOptions) => string;
}

export interface Library {
  /** The 0.0.x class; present in every version. */
  AWSViz: new (options?: AWSVizOptions) => AWSViz;
  /** The 0.1+ engine, or undefined with 0.0.x. */
  engine?: Engine;
}

export type { AWSVizOptions };

const ENGINE_FUNCTIONS = ["planProject", "applyPlan", "formatChangeSet", "applyDiagramEdits", "defaultCatalog", "loadConfig"] as const;

/** Looks at a loaded library and says what it offers. */
export function describeLibrary(lib: unknown): Library {
  const module = (lib ?? {}) as Record<string, unknown>;
  if (typeof module["AWSViz"] !== "function") {
    throw new Error("The aws-viz library could not be loaded: it has no AWSViz export.");
  }
  const library: Library = { AWSViz: module["AWSViz"] as Library["AWSViz"] };
  if (typeof module["ENGINE_API"] === "number" && ENGINE_FUNCTIONS.every((name) => typeof module[name] === "function")) {
    const pick = <T>(name: string) => module[name] as T;
    library.engine = {
      api: module["ENGINE_API"],
      planProject: pick("planProject"),
      applyPlan: pick("applyPlan"),
      formatChangeSet: pick("formatChangeSet"),
      applyDiagramEdits: pick("applyDiagramEdits"),
      defaultCatalog: pick("defaultCatalog"),
      loadConfig: pick("loadConfig"),
      ...(typeof module["renderSvg"] === "function" ? { renderSvg: pick("renderSvg") } : {}),
      ...(typeof module["renderMermaid"] === "function" ? { renderMermaid: pick("renderMermaid") } : {}),
    };
  }
  return library;
}

let loaded: Library | undefined;

/** Loads the library the first time it is needed. */
export function loadLibrary(): Library {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  loaded ??= describeLibrary(require("@muazothman/aws-viz"));
  return loaded;
}
