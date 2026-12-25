/** The "Generate/Update Code" command. */
import * as fs from "fs";
import * as path from "path";
import type { AWSVizOptions, Engine, Library } from "./engine";
import { askConflict, askRemovals, blockersOf, countFiles, describeRemoval, listFiles, makePlan, noChoices, statefulRemovals } from "./planning";
import { CONFIG_FILE, errorDetail, errorMessage, isDiagramPath, locateProject, Project, targetUri, Vs } from "./project";

export interface Services {
  vs: Vs;
  library: () => Library;
  log: (message: string) => void;
  showLog: () => void;
  /** Called after files were written, so that open views can catch up. */
  changed?: (project: Project) => void;
}

/** Shows an error with its real message, and writes the stack to the log. */
export function reportError(services: Services, what: string, error: unknown): void {
  services.log(`${what}: ${errorDetail(error)}`);
  void services.vs.window.showErrorMessage(`AWS-Viz: ${what}. ${errorMessage(error)}`, "Show Log").then((answer) => {
    if (answer === "Show Log") services.showLog();
  });
}

/** Finds the diagram a command was called for, or tells the user why there is none. */
export function diagramProject(services: Services, given: unknown, newEngine: boolean): Project | undefined {
  const { vs } = services;
  const uri = targetUri(vs, given);
  if (!uri) {
    void vs.window.showErrorMessage("AWS-Viz: open or select a diagram file first.");
    return undefined;
  }
  if (uri.scheme !== "file") {
    void vs.window.showErrorMessage("AWS-Viz: the diagram must be a file on disk.");
    return undefined;
  }
  if (!isDiagramPath(uri.fsPath, newEngine)) {
    const types = newEngine ? ".drawio, .dio, .drawio.svg or .drawio.png" : ".drawio";
    void vs.window.showErrorMessage(`AWS-Viz: ${path.basename(uri.fsPath)} is not a diagram (${types}).`);
    return undefined;
  }
  return locateProject(vs, uri);
}

export async function generate(services: Services, given?: unknown): Promise<void> {
  let project: Project | undefined;
  try {
    const library = services.library();
    project = diagramProject(services, given, library.engine !== undefined);
    if (!project) return;
    services.log(`Project folder: ${project.root}`);
    services.log(`Diagram: ${project.relative}`);
    if (library.engine) await generateWithEngine(services, library.engine, project);
    else await generateLegacy(services, library, project);
  } catch (error) {
    reportError(services, project ? `Could not generate code from ${project.relative}` : "Could not generate code", error);
  }
}

const GENERATE = "Generate";

async function generateWithEngine(services: Services, engine: Engine, project: Project): Promise<void> {
  const { vs, log } = services;
  const choices = noChoices();
  let plan = makePlan(vs, engine, project, choices);
  // Each answer changes the plan, so plan again and look at what is left.
  for (;;) {
    log(engine.formatChangeSet(plan.changeSet, plan.model));
    const blockers = blockersOf(plan, choices);
    if (blockers.errors > 0) {
      services.showLog();
      void vs.window.showErrorMessage(
        `AWS-Viz: ${blockers.errors} error${blockers.errors === 1 ? "" : "s"} in ${project.relative}, so nothing was written. See the Problems view or the AWS-Viz output.`
      );
      return;
    }
    if (blockers.conflicts.length > 0) {
      if (!(await askConflict(vs, blockers.conflicts[0], choices))) return;
    } else if (blockers.removals.length > 0) {
      if (!(await askRemovals(vs, blockers.removals, choices))) return;
    } else if (plan.blocked) {
      throw new Error("The plan cannot be applied. See the AWS-Viz output.");
    } else {
      break;
    }
    plan = makePlan(vs, engine, project, choices);
  }

  const files = plan.changeSet.files;
  if (files.length === 0) {
    void vs.window.showInformationMessage(`AWS-Viz: ${project.relative} and the code already match. Nothing to write.`);
    return;
  }
  const removals = statefulRemovals(plan);
  const detail = [
    listFiles(files.map((f) => `${f.op} ${f.path}`)),
    ...(removals.length > 0 ? ["", ...removals.map(describeRemoval)] : []),
    "",
    "The full plan is in the AWS-Viz output.",
  ].join("\n");
  const message = `AWS-Viz will ${countFiles(plan)} in ${project.root}.`;
  // Only the awaited answer counts: closing the dialog or pressing Escape gives undefined.
  const answer =
    removals.length > 0
      ? await vs.window.showWarningMessage(message, { modal: true, detail }, GENERATE)
      : await vs.window.showInformationMessage(message, { modal: true, detail }, GENERATE);
  if (answer !== GENERATE) {
    log("Cancelled. Nothing was written.");
    return;
  }
  const result = engine.applyPlan(project.root, plan);
  log(`Wrote ${result.written.length} file(s), deleted ${result.deleted.length}.`);
  services.changed?.(project);
  void vs.window.showInformationMessage(`AWS-Viz: wrote ${result.written.length} file${result.written.length === 1 ? "" : "s"}${result.deleted.length > 0 ? `, deleted ${result.deleted.length}` : ""}.`);
}

/** The flow for aws-viz 0.0.x, which can list the files it would write and then write them. */
async function generateLegacy(services: Services, library: Library, project: Project): Promise<void> {
  const { vs, log } = services;
  const configPath = path.join(project.root, CONFIG_FILE);
  let config: AWSVizOptions = {};
  if (fs.existsSync(configPath)) {
    try {
      config = JSON.parse(fs.readFileSync(configPath, "utf8")) as AWSVizOptions;
    } catch (error) {
      throw new Error(`${CONFIG_FILE} is not valid JSON: ${errorMessage(error)}`, { cause: error });
    }
  }
  config.afterAppCompiled = (scenario, app) => {
    if (scenario !== "listFilesToBeUpdated") return;
    for (const c of app.components) {
      log(`${c.toString()}: (${Object.keys(c.properties).map((p) => `${p}: ${c.properties[p]}`).join(", ")})`);
      for (const connection of c.outboundConnections) {
        log(`\t=> ${connection.target}${connection.label ? ` labeled: "${connection.label}"` : ""}`);
      }
    }
  };

  const awsViz = new library.AWSViz(config);
  const files = awsViz.listFilesToBeUpdated(project.diagram, project.root);
  if (files.length === 0) {
    void vs.window.showInformationMessage("AWS-Viz: no files to create or update. To regenerate a file, delete it and run the command again.");
    return;
  }
  log(`Files to create or update:\n${files.map((f) => `  ${f}`).join("\n")}`);
  const answer = await vs.window.showInformationMessage(
    `AWS-Viz will create or update ${files.length} file${files.length === 1 ? "" : "s"} in ${project.root}.`,
    { modal: true, detail: listFiles(files) },
    GENERATE
  );
  if (answer !== GENERATE) {
    log("Cancelled. Nothing was written.");
    return;
  }
  awsViz.updateWorkspace(project.diagram, project.root);
  log(`Created or updated ${files.length} file(s).`);
  services.changed?.(project);
  void vs.window.showInformationMessage(`AWS-Viz: created or updated ${files.length} file${files.length === 1 ? "" : "s"}.`);
}
