/** The plan view: what would change, a diff per file, and applying it. */
import * as path from "path";
import type * as vscode from "vscode";
import type { Conflict, Engine, FileChange, Plan } from "./engine";
import { diagramProject, reportError, Services } from "./generate";
import { askConflict, askRemovals, blockersOf, countFiles, describeRemoval, listFiles, makePlan, noChoices, PlanChoices, statefulRemovals } from "./planning";
import type { Project } from "./project";

/** The scheme of the read-only documents that hold the two sides of a diff. */
export const PLAN_SCHEME = "aws-viz-plan";

interface Session {
  id: number;
  project: Project;
  plan: Plan;
  choices: PlanChoices;
}

type Item = vscode.QuickPickItem & { action?: "apply" | "log" | "removals"; file?: FileChange; conflict?: Conflict };

const APPLY = "Apply";

export class PlanView implements vscode.TextDocumentContentProvider {
  private session: Session | undefined;
  private nextId = 1;
  /** Called with every plan made here, so that Problems and previews can use it. */
  onPlan: ((project: Project, plan: Plan) => void) | undefined;

  constructor(private readonly services: Services, private readonly engine: Engine) {}

  /** The content of one side of a diff. The session number in the query keeps old diffs from changing. */
  provideTextDocumentContent(uri: vscode.Uri): string {
    const session = this.session;
    if (!session || uri.query !== String(session.id)) return "";
    const match = /^\/(before|after)\/(.*)$/.exec(uri.path);
    if (!match) return "";
    const change = session.plan.changeSet.files.find((f) => f.path === match[2]);
    return (match[1] === "before" ? change?.before : change?.after) ?? "";
  }

  private replan(project: Project, choices: PlanChoices): Session {
    const plan = makePlan(this.services.vs, this.engine, project, choices);
    this.session = { id: this.nextId++, project, plan, choices };
    this.services.log(this.engine.formatChangeSet(plan.changeSet, plan.model, { verbose: true }));
    this.onPlan?.(project, plan);
    return this.session;
  }

  /** The `aws-viz.plan` command. */
  async show(given?: unknown): Promise<void> {
    try {
      const project = diagramProject(this.services, given, true);
      if (!project) return;
      this.replan(project, noChoices());
      this.services.showLog();
      await this.menu();
    } catch (error) {
      reportError(this.services, "Could not plan", error);
    }
  }

  /** Lists the plan. Picking a file opens its diff; picking a question answers it and plans again. */
  private async menu(): Promise<void> {
    const { vs } = this.services;
    for (;;) {
      const session = this.session;
      if (!session) return;
      const { plan, project, choices } = session;
      const blockers = blockersOf(plan, choices);
      const files = plan.changeSet.files;
      const items: Item[] = [];
      if (blockers.errors > 0) {
        items.push({ label: `$(error) ${blockers.errors} error${blockers.errors === 1 ? "" : "s"}: fix the diagram, then plan again`, detail: "Shown in the Problems view and in the AWS-Viz output.", action: "log" });
      }
      for (const conflict of blockers.conflicts) {
        items.push({ label: `$(warning) Conflict: ${conflict.path}`, description: conflict.file, detail: "You and the diagram changed the same value. Pick to choose one.", conflict });
      }
      if (blockers.removals.length > 0) {
        items.push({ label: `$(warning) Confirm removing ${blockers.removals.map((r) => r.logicalId).join(", ")}`, detail: blockers.removals.map(describeRemoval).join(" "), action: "removals" });
      }
      if (!plan.blocked && files.length > 0) {
        items.push({ label: `$(check) Apply: ${countFiles(plan)}`, detail: statefulRemovals(plan).map(describeRemoval).join(" ") || undefined, action: "apply" });
      }
      for (const file of files) {
        items.push({ label: `$(diff) ${file.path}`, description: file.op, file });
      }
      if (files.length === 0 && items.length === 0) {
        void vs.window.showInformationMessage(`AWS-Viz: ${project.relative} and the code already match. Nothing to change.`);
        return;
      }
      const picked = await vs.window.showQuickPick(items, {
        title: `AWS-Viz plan for ${project.relative}`,
        placeHolder: files.length > 0 ? "Pick a file to see its changes" : "Nothing can be written yet",
        matchOnDescription: true,
      });
      if (!picked) return;
      if (picked.file) {
        // The diff editor has the Apply and Show Plan buttons in its title bar.
        await this.openDiff(session, picked.file);
        return;
      }
      if (picked.action === "log") {
        this.services.showLog();
        return;
      }
      if (picked.action === "apply") {
        await this.apply();
        return;
      }
      if (picked.conflict) {
        if (await askConflict(vs, picked.conflict, choices)) this.replan(project, choices);
      } else if (picked.action === "removals") {
        if (await askRemovals(vs, blockers.removals, choices)) this.replan(project, choices);
      }
    }
  }

  private async openDiff(session: Session, file: FileChange): Promise<void> {
    const { vs } = this.services;
    const side = (name: string) => vs.Uri.from({ scheme: PLAN_SCHEME, path: `/${name}/${file.path}`, query: String(session.id) });
    await vs.commands.executeCommand("vscode.diff", side("before"), side("after"), `${path.posix.basename(file.path)} (AWS-Viz plan: ${file.op})`, { preview: true });
  }

  /** The `aws-viz.showPlan` command: back from a diff to the list. */
  async reopen(): Promise<void> {
    if (!this.session) {
      void this.services.vs.window.showInformationMessage('AWS-Viz: there is no plan yet. Run "AWS-Viz: Show Plan" on a diagram.');
      return;
    }
    try {
      await this.menu();
    } catch (error) {
      reportError(this.services, "Could not show the plan", error);
    }
  }

  /** The `aws-viz.applyPlan` command: writes the plan that was shown, after a confirmation. */
  async apply(): Promise<void> {
    const { vs, log } = this.services;
    const session = this.session;
    if (!session) {
      void vs.window.showInformationMessage('AWS-Viz: there is no plan to apply. Run "AWS-Viz: Show Plan" on a diagram.');
      return;
    }
    const { plan, project } = session;
    try {
      if (plan.blocked) {
        void vs.window.showErrorMessage("AWS-Viz: the plan has errors, conflicts or unconfirmed removals, so it cannot be applied yet.");
        return;
      }
      if (plan.changeSet.files.length === 0) {
        void vs.window.showInformationMessage("AWS-Viz: the plan changes no files.");
        return;
      }
      const removals = statefulRemovals(plan);
      const detail = [listFiles(plan.changeSet.files.map((f) => `${f.op} ${f.path}`)), ...(removals.length > 0 ? ["", ...removals.map(describeRemoval)] : [])].join("\n");
      const message = `AWS-Viz will ${countFiles(plan)} in ${project.root}.`;
      const answer =
        removals.length > 0
          ? await vs.window.showWarningMessage(message, { modal: true, detail }, APPLY)
          : await vs.window.showInformationMessage(message, { modal: true, detail }, APPLY);
      if (answer !== APPLY) {
        log("Cancelled. Nothing was written.");
        return;
      }
      // The engine refuses if a file changed since the plan was made, and writes all files or none.
      const result = this.engine.applyPlan(project.root, plan);
      this.session = undefined;
      log(`Wrote ${result.written.length} file(s), deleted ${result.deleted.length}.`);
      this.services.changed?.(project);
      void vs.window.showInformationMessage(`AWS-Viz: wrote ${result.written.length} file${result.written.length === 1 ? "" : "s"}${result.deleted.length > 0 ? `, deleted ${result.deleted.length}` : ""}.`);
    } catch (error) {
      reportError(this.services, "Could not apply the plan", error);
    }
  }
}
