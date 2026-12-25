import * as vscode from "vscode";
import { Engine, Library, loadLibrary } from "./engine";
import { generate, reportError, Services } from "./generate";
import { PLAN_SCHEME, PlanView } from "./planView";
import { Preview, revealInTemplate } from "./preview";
import { Problems } from "./problems";
import { isConfigPath, isDiagramPath } from "./project";
import { editSettings } from "./settings";

/** How long after a save a change reported by the file watcher is taken to be that same save. */
const SAME_CHANGE_MS = 1000;
const WATCH_DELAY_MS = 300;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("AWS-Viz");
  context.subscriptions.push(output);

  const services: Services = {
    vs: vscode,
    library: loadLibrary,
    log: (message) => output.appendLine(message),
    showLog: () => output.show(true),
  };

  // The generate command works with every version of the library.
  context.subscriptions.push(vscode.commands.registerCommand("aws-viz.generate", (uri?: unknown) => generate(services, uri)));

  let library: Library | undefined;
  try {
    library = loadLibrary();
  } catch (error) {
    reportError(services, "The aws-viz library could not be loaded", error);
  }
  const engine = library?.engine;
  // Menus for the commands and file types that need the 0.1+ engine are shown only when it is there.
  void vscode.commands.executeCommand("setContext", "awsViz.newEngine", engine !== undefined);

  if (!engine) {
    const needsEngine = () => {
      void vscode.window.showInformationMessage("AWS-Viz: this command needs version 0.1 or later of the aws-viz library, which this build of the extension does not include.");
    };
    for (const id of ["aws-viz.plan", "aws-viz.showPlan", "aws-viz.applyPlan", "aws-viz.preview", "aws-viz.revealInTemplate", "aws-viz.revealInDiagram", "aws-viz.editSettings"]) {
      context.subscriptions.push(vscode.commands.registerCommand(id, needsEngine));
    }
    return;
  }
  activateEngine(context, services, engine);
}

function activateEngine(context: vscode.ExtensionContext, services: Services, engine: Engine): void {
  const problems = new Problems(vscode, engine, services.log);
  const planView = new PlanView(services, engine);
  const preview = new Preview(services, engine);
  planView.onPlan = (project, plan) => problems.show(project, plan);
  preview.onPlan = (project, plan) => problems.show(project, plan);

  const relevant = (uri: vscode.Uri) => uri.scheme === "file" && (isDiagramPath(uri.fsPath, true) || isConfigPath(uri.fsPath));
  const lastRefresh = new Map<string, number>();
  const refresh = (uri: vscode.Uri) => {
    lastRefresh.set(uri.fsPath, Date.now());
    problems.refresh(uri);
  };
  services.changed = (project) => {
    refresh(vscode.Uri.file(project.diagram));
    preview.fileChanged(project.diagram);
  };

  context.subscriptions.push(
    problems,
    preview,
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (relevant(document.uri)) refresh(document.uri);
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (relevant(document.uri)) refresh(document.uri);
      if (document.uri.scheme === "file") preview.fileChanged(document.uri.fsPath);
    }),
    vscode.languages.registerCodeActionsProvider({ scheme: "file", pattern: "**/*.{drawio,dio,drawio.svg}" }, problems, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.workspace.registerTextDocumentContentProvider(PLAN_SCHEME, planView),
    vscode.commands.registerCommand("aws-viz.plan", (uri?: unknown) => planView.show(uri)),
    vscode.commands.registerCommand("aws-viz.showPlan", () => planView.reopen()),
    vscode.commands.registerCommand("aws-viz.applyPlan", () => planView.apply()),
    vscode.commands.registerCommand("aws-viz.preview", (uri?: unknown, highlight?: unknown) => preview.show(uri, typeof highlight === "string" ? highlight : undefined)),
    vscode.commands.registerCommand("aws-viz.revealInTemplate", (uri?: unknown, logicalId?: unknown) => revealInTemplate(services, engine, uri, typeof logicalId === "string" ? logicalId : undefined)),
    vscode.commands.registerCommand("aws-viz.revealInDiagram", () => preview.revealFromEditor()),
    vscode.commands.registerCommand("aws-viz.editSettings", (uri?: unknown, resourceId?: unknown) => editSettings(services, engine, uri, typeof resourceId === "string" ? resourceId : undefined)),
    // Plugins are loaded only in a trusted workspace, so plan again when trust is given.
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      for (const document of vscode.workspace.textDocuments) if (relevant(document.uri)) refresh(document.uri);
    })
  );

  // Diagrams are often saved by another program (draw.io) or a custom editor: watch the files too.
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const onDisk = (uri: vscode.Uri) => {
    if (!relevant(uri)) return;
    const file = uri.fsPath;
    const pending = timers.get(file);
    if (pending) clearTimeout(pending);
    timers.set(
      file,
      setTimeout(() => {
        timers.delete(file);
        if (Date.now() - (lastRefresh.get(file) ?? 0) < SAME_CHANGE_MS) return;
        refresh(uri);
        preview.fileChanged(file);
      }, WATCH_DELAY_MS)
    );
  };
  const watcher = vscode.workspace.createFileSystemWatcher("**/{*.drawio,*.dio,*.drawio.svg,*.drawio.png,aws-viz.config.json}");
  context.subscriptions.push(watcher, watcher.onDidChange(onDisk), watcher.onDidCreate(onDisk), { dispose: () => timers.forEach((t) => clearTimeout(t)) });

  for (const document of vscode.workspace.textDocuments) if (relevant(document.uri)) refresh(document.uri);
}

export function deactivate(): void {
  // Everything is disposed through the extension context.
}
