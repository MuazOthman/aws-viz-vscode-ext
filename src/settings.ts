/** Editing the settings of a shape: pick a resource, pick a setting, type a value. */
import * as fs from "fs";
import type * as vscode from "vscode";
import type { Engine, Resource, SettingSpec } from "./engine";
import { diagramProject, reportError, Services } from "./generate";
import { makePlan } from "./planning";
import { wholeDocument } from "./problems";

const DURATION = /^\s*\d+(\.\d+)?\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hours?|d|days?|w|weeks?)?\s*$/i;
const UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };

/** Says what is wrong with a value for a setting, or undefined if it can be used. */
export function checkSetting(spec: SettingSpec, raw: string): string | undefined {
  const text = raw.trim();
  if (text === "") return "Type a value.";
  switch (spec.type) {
    case "string":
      if (spec.enum && !spec.enum.includes(text)) return `Must be one of: ${spec.enum.join(", ")}.`;
      if (spec.pattern && !new RegExp(spec.pattern).test(text)) return `Must match ${spec.pattern}.`;
      return undefined;
    case "number": {
      const n = Number(text);
      if (!Number.isFinite(n)) return "Must be a number.";
      if (spec.integer && !Number.isInteger(n)) return "Must be a whole number.";
      if (spec.min !== undefined && n < spec.min) return `Must be at least ${spec.min}.`;
      if (spec.max !== undefined && n > spec.max) return `Must be at most ${spec.max}.`;
      return undefined;
    }
    case "boolean":
      return /^(true|false|yes|no|on|off|1|0)$/i.test(text) ? undefined : "Must be true or false.";
    case "duration": {
      const m = DURATION.exec(text);
      if (!m) return "Must be a length of time, such as 90, 90s, 5m, 2h or 14d.";
      const seconds = Math.round(parseFloat(text) * UNITS[(m[2] ?? "s")[0].toLowerCase()]);
      if (spec.min !== undefined && seconds < spec.min) return `Must be at least ${spec.min} seconds.`;
      if (spec.max !== undefined && seconds > spec.max) return `Must be at most ${spec.max} seconds.`;
      return undefined;
    }
    case "booleanOrName":
    case "map":
      return undefined;
  }
}

/** Names that draw.io or aws-viz keep for themselves in a shape's properties. */
const PROPERTY_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function show(value: unknown): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

const REMOVE = "$(trash) Remove this setting";

/** Asks for the value of a setting. Returns undefined if cancelled, and `{ value: undefined }` to remove it. */
async function askValue(vs: typeof vscode, key: string, spec: SettingSpec, current: unknown): Promise<{ value: string | undefined } | undefined> {
  const options = spec.type === "boolean" ? ["true", "false"] : spec.type === "string" && spec.enum ? spec.enum : undefined;
  if (options) {
    const picked = await vs.window.showQuickPick(
      [...options.map((o) => ({ label: o, description: show(current) === o ? "current" : undefined })), ...(current !== undefined ? [{ label: REMOVE, description: undefined }] : [])],
      { title: `AWS-Viz: ${key}`, placeHolder: spec.doc }
    );
    if (!picked) return undefined;
    return { value: picked.label === REMOVE ? undefined : picked.label };
  }
  const typed = await vs.window.showInputBox({
    title: `AWS-Viz: ${key}`,
    prompt: `${spec.doc}${spec.example ? ` Example: ${spec.example}` : ""} Leave empty to remove the setting.`,
    value: show(current),
    validateInput: (text) => (text.trim() === "" ? undefined : checkSetting(spec, text)),
  });
  if (typed === undefined) return undefined;
  const text = typed.trim();
  if (text !== "" && checkSetting(spec, text) !== undefined) return undefined;
  return { value: text === "" ? undefined : text };
}

/** The `aws-viz.editSettings` command. `resourceId` skips the first question. */
export async function editSettings(services: Services, engine: Engine, given?: unknown, resourceId?: string): Promise<void> {
  const { vs } = services;
  try {
    const project = diagramProject(services, given, true);
    if (!project) return;
    if (/\.png$/i.test(project.diagram)) {
      void vs.window.showErrorMessage("AWS-Viz: settings cannot be written to a .drawio.png file. Edit the diagram in draw.io.");
      return;
    }
    const plan = makePlan(vs, engine, project);
    // Only shapes that are in this file can be changed here.
    const here = plan.model.resources.filter((r) => r.shapes.some((s) => s.file === project.relative));
    if (here.length === 0) {
      void vs.window.showInformationMessage(`AWS-Viz: no resources were found in ${project.relative}.`);
      return;
    }
    let resource: Resource | undefined = typeof resourceId === "string" ? here.find((r) => r.id === resourceId) : undefined;
    if (!resource) {
      const picked = await vs.window.showQuickPick(
        here.map((r) => ({ label: r.label || r.logicalId, description: r.logicalId, detail: r.kind, resource: r })),
        { title: "AWS-Viz: Edit Settings", placeHolder: "Pick a resource", matchOnDescription: true, matchOnDetail: true }
      );
      if (!picked) return;
      resource = picked.resource;
    }
    const schema = engine.defaultCatalog().kind(resource.kind)?.settings ?? {};
    const keys = Object.keys(schema).sort();
    if (keys.length === 0) {
      void vs.window.showInformationMessage(`AWS-Viz: ${resource.kind} has no settings.`);
      return;
    }
    const chosen = resource;
    const setting = await vs.window.showQuickPick(
      keys.map((key) => {
        const current = chosen.settings[key];
        return { label: key, description: current !== undefined ? show(current) : schema[key].type, detail: schema[key].doc, key };
      }),
      { title: `AWS-Viz: settings of ${chosen.label || chosen.logicalId}`, placeHolder: "Pick a setting", matchOnDetail: true }
    );
    if (!setting) return;
    const spec = schema[setting.key];
    let key = setting.key;
    let current: unknown = chosen.settings[key];
    if (spec.type === "map") {
      // A group such as tags is written one entry at a time: tags.team=payments.
      const name = await vs.window.showInputBox({
        title: `AWS-Viz: ${key}`,
        prompt: `${spec.doc} Type the name of the entry.`,
        validateInput: (text) => (PROPERTY_NAME.test(text.trim()) ? undefined : "Use letters, digits, - and _, starting with a letter."),
      });
      if (name === undefined || !PROPERTY_NAME.test(name.trim())) return;
      const group = current && typeof current === "object" ? (current as Record<string, unknown>) : {};
      current = group[name.trim()];
      key = `${key}.${name.trim()}`;
    }
    const answer = await askValue(vs, key, spec, current);
    if (!answer) return;

    const shape = chosen.shapes.find((s) => s.file === project.relative);
    if (!shape) return;
    const uri = vs.Uri.file(project.diagram);
    const open = vs.workspace.textDocuments.find((d) => d.uri.scheme === "file" && d.uri.fsPath === project.diagram);
    const text = open ? open.getText() : fs.readFileSync(project.diagram, "utf8");
    const changed = engine.applyDiagramEdits(text, [{ op: "setProperty", shape, key, ...(answer.value !== undefined ? { value: answer.value } : {}) }], project.relative);
    if (changed === text) {
      void vs.window.showInformationMessage(`AWS-Viz: ${key} of ${chosen.logicalId} is unchanged.`);
      return;
    }
    // Through a workspace edit, so that an open editor shows the change and Undo works.
    const document = open ?? (await vs.workspace.openTextDocument(uri));
    const edit = new vs.WorkspaceEdit();
    edit.replace(uri, wholeDocument(vs, document), changed);
    if (!(await vs.workspace.applyEdit(edit))) throw new Error(`${project.relative} could not be changed.`);
    await document.save();
    services.log(`${project.relative}: ${chosen.logicalId} ${key} ${answer.value === undefined ? "removed" : `= ${answer.value}`}`);
    services.changed?.(project);
    void vs.window.showInformationMessage(`AWS-Viz: ${answer.value === undefined ? `removed ${key} from` : `set ${key}=${answer.value} on`} ${chosen.logicalId}. Generate the code to apply it.`);
  } catch (error) {
    reportError(services, "Could not change the setting", error);
  }
}
