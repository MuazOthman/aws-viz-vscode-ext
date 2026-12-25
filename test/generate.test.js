// The generate command, run through the compiled extension with a fake `vscode`.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, readdirSync, mkdirSync } = require("fs");
const { join } = require("path");
const { createFakeVscode, activateExtension, load, library, Uri } = require("./helpers/fake-vscode");
const { tempDir, addDiagram, makeWorkspace, generatedProject, read, write } = require("./helpers/workspace");

const fixture = "s3-lambda.drawio";
const { engine } = library();
const needsEngine = engine ? false : "needs the 0.1+ engine";
const pressGenerate = (kind, message, options, items) => (items.includes("Generate") ? "Generate" : undefined);
const messages = (fake, api) => fake.calls.filter((c) => c.api === api);

function start(options) {
  const fake = createFakeVscode(options);
  activateExtension(fake);
  return { fake, run: (...args) => fake.commands.get("aws-viz.generate")(...args) };
}

// D-32: files were written from showQuickPick's onDidSelectItem, which VS Code calls when an item is
// highlighted. Moving over "Yes" and then pressing Escape still wrote the files.
test("D-32: highlighting the confirmation and pressing Escape writes nothing", async (t) => {
  const { root, diagram } = makeWorkspace(t, fixture);
  const { fake, run } = start({ folders: [root] });
  fake.answers.highlightAll = true; // the user moves over every item of any quick pick...
  fake.answers.quickPick = () => undefined; // ...then presses Escape
  fake.answers.message = () => undefined; // and dismisses any dialog

  await run(Uri.file(diagram));

  assert.deepEqual(readdirSync(root), [fixture], "nothing may be written unless the user accepts");
  assert.ok(!existsSync(join(root, "template.yaml")));
});

test("D-32: the confirmation is a modal dialog with an explicit button, and only that button writes", async (t) => {
  const { root, diagram } = makeWorkspace(t, fixture);
  const { fake, run } = start({ folders: [root] });
  // Any answer other than the button itself must not write.
  fake.answers.message = () => "Cancel";
  await run(Uri.file(diagram));
  assert.deepEqual(readdirSync(root), [fixture]);

  fake.calls.length = 0;
  fake.answers.message = pressGenerate;
  await run(Uri.file(diagram));

  assert.equal(messages(fake, "showQuickPick").length, 0, "no quick pick is used to confirm");
  const confirm = fake.calls.find((c) => c.items && c.items.includes("Generate"));
  assert.equal(confirm.options.modal, true);
  assert.match(confirm.message, /\d+ files? in /, "the confirmation names the number of files");
  assert.match(confirm.options.detail, /template\.yaml/, "the confirmation lists the files");
  assert.ok(existsSync(join(root, "template.yaml")));
  assert.equal(messages(fake, "showErrorMessage").length, 0);
});

test("the plan is shown in the output before the confirmation", async (t) => {
  const { root, diagram } = makeWorkspace(t, fixture);
  const { fake, run } = start({ folders: [root] });
  let logAtConfirmation;
  fake.answers.message = () => {
    logAtConfirmation = fake.output.join("\n");
    return undefined;
  };
  await run(Uri.file(diagram));
  assert.match(logAtConfirmation, /template\.yaml|Files: \d+ new/);
  if (engine) assert.match(logAtConfirmation, /s3-lambda\.drawio: \d+ resources, \d+ connection/, "formatChangeSet output");
});

// D-33: the diagram path came from uri.path, which is not a file path on Windows (/c:/Users/...).
test("D-33: the diagram is read from uri.fsPath, not uri.path", async (t) => {
  const { root, diagram } = makeWorkspace(t, fixture);
  const { fake, run } = start({ folders: [root] });
  fake.answers.message = pressGenerate;
  const uri = Uri.file(diagram);
  uri.path = `/c:/not/a/real/place/${fixture}`; // what uri.path looks like for a Windows file
  await run(uri);
  assert.equal(messages(fake, "showErrorMessage").length, 0);
  assert.ok(existsSync(join(root, "template.yaml")));
});

// D-34: the first workspace folder was always used, and no folder at all crashed.
test("D-34: in a multi-root workspace the code goes to the folder that contains the diagram", async (t) => {
  const first = tempDir(t);
  const second = tempDir(t);
  const diagram = addDiagram(second, fixture);
  const { fake, run } = start({ folders: [first, second] });
  fake.answers.message = pressGenerate;
  await run(Uri.file(diagram));
  assert.deepEqual(readdirSync(first), [], "the first workspace folder is not touched");
  assert.ok(existsSync(join(second, "template.yaml")));
});

test("D-34: with no folder open the diagram's own folder is used", async (t) => {
  const dir = tempDir(t);
  const diagram = addDiagram(dir, fixture);
  const { fake, run } = start({ folders: [] });
  fake.answers.message = pressGenerate;
  await run(Uri.file(diagram));
  assert.equal(messages(fake, "showErrorMessage").length, 0);
  assert.ok(existsSync(join(dir, "template.yaml")));
});

test("D-34: a diagram outside every workspace folder uses its own folder", async (t) => {
  const workspace = tempDir(t);
  const elsewhere = tempDir(t);
  const diagram = addDiagram(elsewhere, fixture);
  const { fake, run } = start({ folders: [workspace] });
  fake.answers.message = pressGenerate;
  await run(Uri.file(diagram));
  assert.deepEqual(readdirSync(workspace), []);
  assert.ok(existsSync(join(elsewhere, "template.yaml")));
});

test("a project folder inside the workspace folder is found by its config file", async (t) => {
  const workspace = tempDir(t);
  const service = join(workspace, "services", "orders");
  const diagram = addDiagram(service, fixture);
  write(join(service, "aws-viz.config.json"), "{}");
  const { fake, run } = start({ folders: [workspace] });
  fake.answers.message = pressGenerate;
  await run(Uri.file(diagram));
  assert.ok(existsSync(join(service, "template.yaml")));
  assert.ok(!existsSync(join(workspace, "template.yaml")));
});

test("without an argument the command uses the active editor, then the active tab", async (t) => {
  const { root, diagram } = makeWorkspace(t, fixture);
  const { fake, run } = start({ folders: [root] });
  fake.answers.message = pressGenerate;
  // A custom editor (the Draw.io extension) has no text editor, only a tab.
  fake.vscode.window.tabGroups.activeTabGroup.activeTab = { input: { uri: Uri.file(diagram) } };
  await run();
  assert.ok(existsSync(join(root, "template.yaml")));
});

test("no diagram selected, or another kind of file, is an error message and not a crash", async (t) => {
  const root = tempDir(t);
  write(join(root, "notes.txt"), "hello");
  const { fake, run } = start({ folders: [root] });
  await run();
  await run(Uri.file(join(root, "notes.txt")));
  const errors = messages(fake, "showErrorMessage");
  assert.equal(errors.length, 2);
  assert.match(errors[0].message, /open or select a diagram/);
  assert.match(errors[1].message, /notes\.txt is not a diagram/);
});

// D-35: errors were logged as "{}" (JSON.stringify of an Error) and shown as information.
test("D-35: a failure is shown as an error with the real message, and the stack is logged", async (t) => {
  const { root, diagram } = makeWorkspace(t, fixture);
  const fake = createFakeVscode({ folders: [root] });
  const log = [];
  class Failing {
    listFilesToBeUpdated() {
      return ["template.yaml"];
    }
    updateWorkspace() {
      throw new TypeError("the disk is full");
    }
  }
  fake.answers.message = pressGenerate;
  const services = { vs: fake.vscode, library: () => ({ AWSViz: Failing }), log: (m) => log.push(m), showLog: () => undefined };
  await load("generate").generate(services, Uri.file(diagram));

  const errors = messages(fake, "showErrorMessage");
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /Could not generate code from s3-lambda\.drawio\. the disk is full/);
  assert.ok(!messages(fake, "showInformationMessage").some((c) => /Failed|created or updated/i.test(c.message)), "a failure is not reported as information or success");
  const logged = log.join("\n");
  assert.match(logged, /TypeError: the disk is full\n\s+at /, "the stack is in the log");
  assert.doesNotMatch(logged, /Error: \{\}/);
});

test("D-35: a library that cannot be loaded is reported, not thrown", async (t) => {
  const { root, diagram } = makeWorkspace(t, fixture);
  const fake = createFakeVscode({ folders: [root] });
  const services = { vs: fake.vscode, library: () => { throw new Error("Cannot find module"); }, log: () => undefined, showLog: () => undefined };
  await load("generate").generate(services, Uri.file(diagram));
  assert.match(messages(fake, "showErrorMessage")[0].message, /Cannot find module/);
});

test("D-35: a config file that is not JSON is an error that names the problem", async (t) => {
  const { root, diagram } = makeWorkspace(t, fixture);
  write(join(root, "aws-viz.config.json"), "{ not json");
  const { fake, run } = start({ folders: [root] });
  fake.answers.message = pressGenerate;
  await run(Uri.file(diagram));
  const errors = messages(fake, "showErrorMessage");
  assert.equal(errors.length, 1);
  if (engine) assert.match(errors[0].message, /1 error in s3-lambda\.drawio, so nothing was written/);
  else assert.match(errors[0].message, /aws-viz\.config\.json is not valid JSON/);
  assert.match(fake.output.join("\n"), /not valid JSON/);
  assert.ok(!existsSync(join(root, "template.yaml")));
});

test("the other diagram types are offered only with the 0.1+ engine", async (t) => {
  const root = tempDir(t);
  const diagram = addDiagram(root, fixture, "app.dio");
  const { fake, run } = start({ folders: [root] });
  fake.answers.message = pressGenerate;
  await run(Uri.file(diagram));
  if (engine) assert.ok(existsSync(join(root, "template.yaml")));
  else assert.match(messages(fake, "showErrorMessage")[0].message, /app\.dio is not a diagram \(\.drawio\)/);
  const context = fake.calls.find((c) => c.api === "executeCommand" && c.id === "setContext");
  assert.deepEqual(context.args, ["awsViz.newEngine", engine !== undefined]);
});

test("with 0.0.x the commands of the new engine say what they need", { skip: engine ? "this is the 0.1+ engine" : false }, async () => {
  const { fake } = start({ folders: [] });
  for (const id of ["aws-viz.plan", "aws-viz.preview", "aws-viz.editSettings", "aws-viz.revealInTemplate", "aws-viz.revealInDiagram", "aws-viz.applyPlan"]) {
    await fake.commands.get(id)();
  }
  const shown = messages(fake, "showInformationMessage");
  assert.equal(shown.length, 6);
  assert.match(shown[0].message, /needs version 0\.1 or later of the aws-viz library/);
  assert.equal(fake.collections.length, 0, "no Problems collection without the engine");
});

// ---- 0.1+ engine --------------------------------------------------------------------------------

function removeTable(project) {
  const table = project.plan.model.resources.find((r) => r.kind === "aws.dynamodb.table");
  const text = read(project.diagram);
  const changed = text.replace(new RegExp(`<mxCell id="${table.shapes[0].cellId}"[\\s\\S]*?</mxCell>`), "");
  assert.notEqual(changed, text);
  write(project.diagram, changed);
  return table;
}

test("a stateful removal is asked about by name, and named again in the confirmation", { skip: needsEngine }, async (t) => {
  const project = generatedProject(t);
  removeTable(project);
  const { fake, run } = start({ folders: [project.root] });
  fake.answers.message = (kind, message, options, items) => items[0];
  await run(Uri.file(project.diagram));

  const warnings = messages(fake, "showWarningMessage");
  assert.equal(warnings.length, 2);
  assert.match(warnings[0].message, /DataStore holds data and is no longer in the diagram/);
  assert.deepEqual(warnings[0].items, ["Allow removing DataStore"]);
  assert.equal(warnings[0].options.modal, true);
  assert.deepEqual(warnings[1].items, ["Generate"]);
  assert.match(warnings[1].message, /AWS-Viz will edit \d+ files in /);
  assert.match(warnings[1].options.detail, /DataStore is removed: the deployed resource is kept but no longer managed\./);
  assert.doesNotMatch(read(project.root, "template.yaml"), /^ {2}DataStore:/m);
});

test("declining a stateful removal writes nothing", { skip: needsEngine }, async (t) => {
  const project = generatedProject(t);
  removeTable(project);
  const before = read(project.root, "template.yaml");
  const { fake, run } = start({ folders: [project.root] });
  fake.answers.message = () => undefined;
  await run(Uri.file(project.diagram));
  assert.equal(messages(fake, "showWarningMessage").length, 1, "only the removal question was asked");
  assert.equal(read(project.root, "template.yaml"), before);
});

function makeConflict(t) {
  const project = makeWorkspace(t);
  const file = project.relative;
  const setTimeoutTo = (value) => {
    const plan = engine.planProject({ root: project.root, diagrams: [file] });
    const fn = plan.model.resources.find((r) => r.kind === "aws.lambda.function");
    write(project.diagram, engine.applyDiagramEdits(read(project.diagram), [{ op: "setProperty", shape: fn.shapes[0], key: "timeout", value }], file));
  };
  setTimeoutTo("20");
  engine.applyPlan(project.root, engine.planProject({ root: project.root, diagrams: [file] }));
  setTimeoutTo("30");
  write(join(project.root, "template.yaml"), read(project.root, "template.yaml").replace("Timeout: 20", "Timeout: 55"));
  return project;
}

test("a conflict offers Keep mine and Use the diagram's, and plans again with the answer", { skip: needsEngine }, async (t) => {
  for (const [answer, expected] of [["Keep mine", "Timeout: 55"], ["Use the diagram's", "Timeout: 30"]]) {
    const project = makeConflict(t);
    const { fake, run } = start({ folders: [project.root] });
    fake.answers.message = (kind, message, options, items) => (items.includes(answer) ? answer : items.includes("Generate") ? "Generate" : undefined);
    await run(Uri.file(project.diagram));
    const question = messages(fake, "showWarningMessage")[0];
    assert.match(question.message, /You and the diagram both changed \/Resources\/GetData\/Properties\/Timeout in template\.yaml/);
    assert.deepEqual(question.items, ["Keep mine", "Use the diagram's"]);
    assert.match(question.options.detail, /Yours: 55\nThe diagram's: 30\nBefore: 20/);
    assert.equal(messages(fake, "showErrorMessage").length, 0);
    assert.ok(read(project.root, "template.yaml").includes(expected), `${answer} gives ${expected}`);
  }
});

test("errors in the diagram stop generation with an error message", { skip: needsEngine }, async (t) => {
  const project = generatedProject(t);
  write(join(project.root, "template.yaml"), "Resources: [not: valid");
  const { fake, run } = start({ folders: [project.root] });
  fake.answers.message = pressGenerate;
  await run(Uri.file(project.diagram));
  assert.match(messages(fake, "showErrorMessage")[0].message, /1 error in .*so nothing was written/);
  assert.equal(read(project.root, "template.yaml"), "Resources: [not: valid");
});

test("plugins are loaded only in a trusted workspace", () => {
  const { makePlan } = load("planning");
  const seen = [];
  const stub = { loadConfig: () => ({ config: { diagrams: [] } }), planProject: (options) => (seen.push(options), {}) };
  const project = { root: "/nowhere", diagram: "/nowhere/a.drawio", relative: "a.drawio" };
  makePlan(createFakeVscode({ trusted: true }).vscode, stub, project);
  makePlan(createFakeVscode({ trusted: false }).vscode, stub, project);
  assert.deepEqual(seen.map((o) => o.plugins), [true, false]);
  assert.deepEqual(seen[0].diagrams, ["a.drawio"]);
});

test("a project drawn in several diagrams is planned as a whole", { skip: needsEngine }, (t) => {
  const { diagramsToPlan } = load("project");
  const root = tempDir(t);
  addDiagram(root, fixture, "a.drawio");
  addDiagram(root, "sns-sqs-lambda.drawio", "b.drawio");
  assert.deepEqual(diagramsToPlan(engine, root, "a.drawio"), ["a.drawio"]);
  write(join(root, "aws-viz.lock.json"), JSON.stringify({ diagrams: ["a.drawio", "b.drawio", "gone.drawio"] }));
  assert.deepEqual(diagramsToPlan(engine, root, "a.drawio"), ["a.drawio", "b.drawio"]);
  mkdirSync(join(root, "sub"));
  write(join(root, "sub", "aws-viz.config.json"), JSON.stringify({ diagrams: ["x.drawio", "y.drawio"] }));
  assert.equal(diagramsToPlan(engine, join(root, "sub"), "x.drawio"), undefined, "the engine reads the list from the config");
  // The config wins over what the lock file remembers: a diagram added to it is planned,
  // and one taken out of it is not, even while its file is still there.
  write(join(root, "aws-viz.config.json"), JSON.stringify({ version: 1, diagrams: ["a.drawio", "c.drawio"] }));
  assert.equal(diagramsToPlan(engine, root, "a.drawio"), undefined);
  assert.deepEqual(diagramsToPlan(engine, root, "b.drawio"), ["b.drawio"]);
});
