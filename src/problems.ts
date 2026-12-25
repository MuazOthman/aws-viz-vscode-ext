/** Diagnostics of the engine in the Problems view, with quick fixes. */
import * as fs from "fs";
import * as path from "path";
import type * as vscode from "vscode";
import type { Engine, EngineDiagnostic, Plan } from "./engine";
import { makePlan } from "./planning";
import { CONFIG_FILE, errorDetail, isConfigPath, isDiagramPath, locateProject, Project, toPosix, Vs } from "./project";

export const SOURCE = "aws-viz";

const escapeAttribute = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The line (from 0) of a shape in the text of a diagram, found by its `id="..."` attribute.
 * Compressed diagrams and images have no such text; they give line 0.
 */
export function lineOfCell(text: string | undefined, cellId: string): number {
  if (text === undefined) return 0;
  const at = text.indexOf(` id="${escapeAttribute(cellId)}"`);
  if (at < 0) return 0;
  let line = 0;
  for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) line++;
  return line;
}

export interface LocatedDiagnostic {
  /** Path from the project folder. */
  file: string;
  line: number;
  diagnostic: EngineDiagnostic;
}

/**
 * Says where each diagnostic belongs: at its shape (one entry per file it has shapes in), at its
 * own file and line, or at the top of the first diagram.
 */
export function locateDiagnostics(diagnostics: EngineDiagnostic[], fallbackFile: string, read: (file: string) => string | undefined): LocatedDiagnostic[] {
  const texts = new Map<string, string | undefined>();
  const textOf = (file: string) => {
    if (!texts.has(file)) texts.set(file, /\.png$/i.test(file) ? undefined : read(file));
    return texts.get(file);
  };
  const out: LocatedDiagnostic[] = [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.shapes.length > 0) {
      const seen = new Set<string>();
      for (const shape of diagnostic.shapes) {
        if (seen.has(shape.file)) continue;
        seen.add(shape.file);
        out.push({ file: shape.file, line: lineOfCell(textOf(shape.file), shape.cellId), diagnostic });
      }
    } else if (diagnostic.file !== undefined) {
      // The engine counts lines from 1.
      out.push({ file: diagnostic.file, line: Math.max(0, (diagnostic.line ?? 1) - 1), diagnostic });
    } else {
      out.push({ file: fallbackFile, line: 0, diagnostic });
    }
  }
  return out;
}

interface Entry {
  shown: vscode.Diagnostic;
  diagnostic: EngineDiagnostic;
  project: Project;
  /** Path of the file from the project folder. */
  file: string;
}

export class Problems {
  readonly collection: vscode.DiagnosticCollection;
  /** What is shown, by file path: needed to offer the fixes again. */
  private readonly entries = new Map<string, Entry[]>();
  /** The files each project put diagnostics on, so that they can be cleared. */
  private readonly filesOfProject = new Map<string, Set<string>>();

  constructor(private readonly vs: Vs, private readonly engine: Engine, private readonly log: (message: string) => void) {
    this.collection = vs.languages.createDiagnosticCollection(SOURCE);
  }

  /** Plans the project of a diagram or config file again and shows what the plan found. */
  refresh(uri: vscode.Uri): void {
    if (uri.scheme !== "file") return;
    const file = uri.fsPath;
    try {
      if (isDiagramPath(file, true)) {
        const project = locateProject(this.vs, uri);
        this.show(project, makePlan(this.vs, this.engine, project));
      } else if (isConfigPath(file)) {
        const root = path.dirname(file);
        const project: Project = { root, diagram: file, relative: CONFIG_FILE };
        // No diagram named: the engine plans the ones in the config, or every diagram in the folder.
        this.show(project, this.engine.planProject({ root, plugins: this.vs.workspace.isTrusted === true }));
      }
    } catch (error) {
      // For example a config file in a folder without diagrams. Nothing to show; keep a trace.
      this.log(`Problems were not updated for ${file}: ${errorDetail(error)}`);
    }
  }

  /** Shows the diagnostics of a plan that was made elsewhere. */
  show(project: Project, plan: Plan): void {
    const vs = this.vs;
    const read = (relative: string) => {
      try {
        return fs.readFileSync(path.join(project.root, relative), "utf8");
      } catch {
        return undefined;
      }
    };
    const fallback = plan.changeSet.summary.diagrams[0] ?? project.relative;
    const byFile = new Map<string, Entry[]>();
    for (const located of locateDiagnostics(plan.changeSet.diagnostics, fallback, read)) {
      const d = located.diagnostic;
      const range = new vs.Range(located.line, 0, located.line, Number.MAX_SAFE_INTEGER);
      const shown = new vs.Diagnostic(range, d.hint ? `${d.message}\n${d.hint}` : d.message, severityOf(vs, d.severity));
      shown.source = SOURCE;
      shown.code = d.code;
      const full = path.join(project.root, located.file);
      const list = byFile.get(full) ?? [];
      list.push({ shown, diagnostic: d, project, file: toPosix(located.file) });
      byFile.set(full, list);
    }
    const before = this.filesOfProject.get(project.root) ?? new Set<string>();
    for (const full of before) {
      if (byFile.has(full)) continue;
      this.collection.delete(vs.Uri.file(full));
      this.entries.delete(full);
    }
    for (const [full, list] of byFile) {
      this.collection.set(vs.Uri.file(full), list.map((e) => e.shown));
      this.entries.set(full, list);
    }
    this.filesOfProject.set(project.root, new Set(byFile.keys()));
  }

  /** Quick fixes for the diagnostics at a place in a diagram that is open as text. */
  provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    const vs = this.vs;
    const entries = this.entries.get(document.uri.fsPath) ?? [];
    const actions: vscode.CodeAction[] = [];
    for (const wanted of context.diagnostics) {
      if (wanted.source !== SOURCE) continue;
      const entry = entries.find((e) => e.shown === wanted) ?? entries.find((e) => e.shown.code === wanted.code && e.shown.message === wanted.message && e.shown.range.start.line === wanted.range.start.line);
      const fix = entry?.diagnostic.fix;
      if (!entry || !fix || fix.edits.length === 0) continue;
      // A fix is offered only if all of it is in this file and the engine can make it.
      if (fix.edits.some((e) => e.shape !== undefined && e.shape.file !== entry.file)) continue;
      const text = document.getText();
      let fixed: string;
      try {
        fixed = this.engine.applyDiagramEdits(text, fix.edits, entry.file);
      } catch {
        continue;
      }
      if (fixed === text) continue;
      const action = new vs.CodeAction(fix.title, vs.CodeActionKind.QuickFix);
      action.diagnostics = [wanted];
      action.edit = new vs.WorkspaceEdit();
      action.edit.replace(document.uri, wholeDocument(vs, document), fixed);
      actions.push(action);
    }
    return actions;
  }

  dispose(): void {
    this.collection.dispose();
  }
}

export function wholeDocument(vs: Vs, document: vscode.TextDocument): vscode.Range {
  return new vs.Range(new vs.Position(0, 0), document.positionAt(document.getText().length));
}

function severityOf(vs: Vs, severity: EngineDiagnostic["severity"]): vscode.DiagnosticSeverity {
  if (severity === "error") return vs.DiagnosticSeverity.Error;
  if (severity === "warning") return vs.DiagnosticSeverity.Warning;
  return vs.DiagnosticSeverity.Information;
}
