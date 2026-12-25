/** The live preview, and the commands that go from it to the code and back. */
import { randomBytes } from "crypto";
import * as fs from "fs";
import * as path from "path";
import type * as vscode from "vscode";
import type { Engine, Plan } from "./engine";
import { diagramProject, reportError, Services } from "./generate";
import { findLock, handlerFile, lineOfLogicalId, resourceAt } from "./navigate";
import { makePlan } from "./planning";
import { previewHtml } from "./previewHtml";
import { errorDetail, errorMessage, Project, targetUri } from "./project";

interface Entry {
  panel: vscode.WebviewPanel;
  project: Project;
  plan?: Plan;
  highlight?: string;
  timer?: ReturnType<typeof setTimeout>;
}

export const REFRESH_DELAY_MS = 300;

export class Preview {
  private readonly entries = new Map<string, Entry>();
  /** Called with every plan made here, so that Problems can use it. */
  onPlan: ((project: Project, plan: Plan) => void) | undefined;

  constructor(private readonly services: Services, private readonly engine: Engine) {}

  /** The `aws-viz.preview` command. `highlight` is the ID of a resource to mark. */
  show(given?: unknown, highlight?: string): void {
    const { vs } = this.services;
    try {
      const project = diagramProject(this.services, given, true);
      if (!project) return;
      let entry = this.entries.get(project.diagram);
      if (entry) {
        entry.panel.reveal(vs.ViewColumn.Beside, true);
      } else {
        const panel = vs.window.createWebviewPanel(
          "aws-viz.preview",
          `Preview ${path.basename(project.diagram)}`,
          { viewColumn: vs.ViewColumn.Beside, preserveFocus: true },
          // The page needs its own script for clicks. It gets no access to files.
          { enableScripts: true, localResourceRoots: [] }
        );
        const created: Entry = { panel, project };
        entry = created;
        this.entries.set(project.diagram, created);
        panel.onDidDispose(() => {
          if (created.timer) clearTimeout(created.timer);
          this.entries.delete(project.diagram);
        });
        panel.webview.onDidReceiveMessage((message: unknown) => this.receive(created, message));
      }
      if (highlight !== undefined) entry.highlight = highlight;
      this.render(entry);
    } catch (error) {
      reportError(this.services, "Could not open the preview", error);
    }
  }

  /** A file was saved or changed on disk: redraw the previews of its project, after a short wait. */
  fileChanged(file: string): void {
    for (const entry of this.entries.values()) {
      const inside = file === entry.project.diagram || file.startsWith(entry.project.root + path.sep);
      if (!inside) continue;
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {
        entry.timer = undefined;
        this.render(entry);
      }, REFRESH_DELAY_MS);
    }
  }

  private render(entry: Entry): void {
    const { project, panel } = entry;
    const nonce = randomBytes(16).toString("hex");
    const title = path.basename(project.diagram);
    let plan: Plan;
    try {
      plan = makePlan(this.services.vs, this.engine, project);
    } catch (error) {
      this.services.log(`Preview of ${project.relative}: ${errorDetail(error)}`);
      panel.webview.html = previewHtml({ title, nonce, diagnostics: [], error: errorMessage(error) });
      return;
    }
    entry.plan = plan;
    this.onPlan?.(project, plan);
    let svg: string | undefined;
    if (this.engine.renderSvg) {
      try {
        svg = this.engine.renderSvg(plan.model, { file: project.relative, changeSet: plan.changeSet, showDiagnostics: true });
      } catch (error) {
        this.services.log(`The diagram could not be drawn, so the preview shows a summary: ${errorDetail(error)}`);
      }
    }
    panel.webview.html = previewHtml({
      title,
      nonce,
      diagnostics: plan.changeSet.diagnostics,
      model: plan.model,
      ...(svg !== undefined ? { svg } : {}),
      ...(entry.highlight !== undefined ? { highlight: entry.highlight } : {}),
    });
  }

  /** A message from the page. Only "a resource was clicked" is understood. */
  private receive(entry: Entry, message: unknown): void {
    const m = message as { type?: unknown; id?: unknown } | undefined;
    if (!m || m.type !== "select" || typeof m.id !== "string") return;
    entry.highlight = m.id;
    void this.openResource(entry, m.id).catch((error: unknown) => reportError(this.services, "Could not open the code of the resource", error));
  }

  /** Opens the handler of a function, or the place of any other resource in the template. */
  private async openResource(entry: Entry, id: string): Promise<void> {
    const { vs } = this.services;
    const locked = entry.plan?.lock.resources[id];
    const resource = entry.plan?.model.resources.find((r) => r.id === id);
    if (!locked && !resource) return;
    const handler = locked ? handlerFile(entry.project.root, locked) : undefined;
    if (handler) {
      await vs.window.showTextDocument(vs.Uri.file(handler), { viewColumn: vs.ViewColumn.One, preview: true });
      return;
    }
    const logicalId = locked?.logicalId ?? resource?.logicalId;
    if (logicalId === undefined) return;
    const opened = await openTemplateAt(this.services, this.engine, entry.project.root, logicalId, true);
    if (!opened && locked?.handlerDir) {
      void vs.window.showInformationMessage(`AWS-Viz: ${logicalId} has no handler file yet. Generate the code first.`);
    }
  }

  /** The `aws-viz.revealInDiagram` command: from a handler or a line of the template to the preview. */
  revealFromEditor(): void {
    const { vs } = this.services;
    const editor = vs.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") {
      void vs.window.showErrorMessage("AWS-Viz: open a handler file or the template first.");
      return;
    }
    try {
      const file = editor.document.uri.fsPath;
      const lock = findLock(path.dirname(file));
      if (!lock) {
        void vs.window.showErrorMessage("AWS-Viz: this file is not in a project with an aws-viz.lock.json. Generate the code first.");
        return;
      }
      const id = resourceAt(lock, file, editor.document.getText(), editor.selection.active.line, templateName(this.engine, lock.root));
      const own = id !== undefined ? lock.resources[id]?.shapes?.find((s) => typeof s.file === "string")?.file : undefined;
      const diagram = [own, ...lock.diagrams].find((d): d is string => d !== undefined && fs.existsSync(path.join(lock.root, d)));
      if (diagram === undefined) {
        void vs.window.showErrorMessage("AWS-Viz: the diagram of this project was not found.");
        return;
      }
      if (id === undefined) void vs.window.showInformationMessage("AWS-Viz: no resource of the diagram was found at this place. Showing the whole diagram.");
      this.show(vs.Uri.file(path.join(lock.root, diagram)), id);
    } catch (error) {
      reportError(this.services, "Could not find the resource in the diagram", error);
    }
  }

  dispose(): void {
    for (const entry of [...this.entries.values()]) entry.panel.dispose();
  }
}

function templateName(engine: Engine, root: string): string {
  try {
    return engine.loadConfig(root).config.template || "template.yaml";
  } catch {
    return "template.yaml";
  }
}

/** Opens the template with the cursor on a resource. Returns false if the resource is not in it. */
export async function openTemplateAt(services: Services, engine: Engine, root: string, logicalId: string, quiet = false): Promise<boolean> {
  const { vs } = services;
  const file = path.join(root, templateName(engine, root));
  if (!fs.existsSync(file)) {
    if (!quiet) void vs.window.showInformationMessage(`AWS-Viz: ${path.basename(file)} does not exist yet. Generate the code first.`);
    return false;
  }
  const document = await vs.workspace.openTextDocument(vs.Uri.file(file));
  const line = lineOfLogicalId(document.getText(), logicalId);
  const editor = await vs.window.showTextDocument(document, { viewColumn: vs.ViewColumn.One, preview: true });
  if (line === undefined) {
    void vs.window.showInformationMessage(`AWS-Viz: ${logicalId} is not in ${path.basename(file)} yet. Generate the code first.`);
    return false;
  }
  const range = new vs.Range(line, 0, line, 0);
  editor.selection = new vs.Selection(range.start, range.start);
  editor.revealRange(range, vs.TextEditorRevealType.InCenter);
  return true;
}

/** The `aws-viz.revealInTemplate` command: pick a resource of the diagram and open the template there. */
export async function revealInTemplate(services: Services, engine: Engine, given?: unknown, logicalId?: string): Promise<void> {
  const { vs } = services;
  try {
    let root: string;
    let wanted = typeof logicalId === "string" ? logicalId : undefined;
    const uri = targetUri(vs, given);
    const lock = uri && uri.scheme === "file" ? findLock(path.dirname(uri.fsPath)) : undefined;
    if (wanted !== undefined && lock) {
      root = lock.root;
    } else {
      const project = diagramProject(services, given, true);
      if (!project) return;
      root = project.root;
      if (wanted === undefined) {
        const plan = makePlan(vs, engine, project);
        const picked = await vs.window.showQuickPick(
          plan.model.resources.map((r) => ({ label: r.label || r.logicalId, description: r.logicalId, detail: r.kind })),
          { title: "AWS-Viz: Reveal in Template", placeHolder: "Pick a resource", matchOnDescription: true, matchOnDetail: true }
        );
        if (!picked) return;
        wanted = picked.description;
      }
    }
    await openTemplateAt(services, engine, root, wanted);
  } catch (error) {
    reportError(services, "Could not open the template", error);
  }
}
