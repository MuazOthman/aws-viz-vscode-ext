// Going from the diagram to the code and back.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("path");
const { mkdirSync } = require("fs");
const { createFakeVscode, activateExtension, load, library, Uri } = require("./helpers/fake-vscode");
const { tempDir, generatedProject, read, write } = require("./helpers/workspace");

const { engine } = library();
const needsEngine = engine ? false : "needs the 0.1+ engine";
const { lineOfLogicalId, logicalIdAtLine, resourceAt, handlerFile, findLock } = load("navigate");

const template = [
  "Parameters:", //            0
  "  Orders:", //              1  not a resource
  "    Type: String", //       2
  "Resources:", //             3
  "  # the queue", //          4
  "  Orders:", //              5
  "    Type: AWS::SQS::Queue", // 6
  "    Properties:", //        7
  "      Tags:", //            8
  "        - Key: GetItems", // 9
  "", //                       10
  '  "GetItems":', //          11
  "    Type: AWS::Serverless::Function", // 12
  "Outputs:", //               13
  "  GetItems:", //            14
  "    Value: x", //           15
].join("\n");

test("a resource is found in the template by its logical ID", () => {
  assert.equal(lineOfLogicalId(template, "Orders"), 5, "the parameter of the same name is not it");
  assert.equal(lineOfLogicalId(template, "GetItems"), 11);
  assert.equal(lineOfLogicalId(template, "Type"), undefined, "nested keys are not resources");
  assert.equal(lineOfLogicalId(template, "Missing"), undefined);
  assert.equal(lineOfLogicalId("Outputs: {}", "Orders"), undefined);
  assert.equal(lineOfLogicalId(template.replace(/\n/g, "\r\n"), "GetItems"), 11);
});

test("a line of the template belongs to the resource it is in", () => {
  assert.equal(logicalIdAtLine(template, 5), "Orders");
  assert.equal(logicalIdAtLine(template, 9), "Orders");
  assert.equal(logicalIdAtLine(template, 12), "GetItems");
  assert.equal(logicalIdAtLine(template, 1), undefined, "before Resources");
  assert.equal(logicalIdAtLine(template, 3), undefined);
  assert.equal(logicalIdAtLine(template, 14), undefined, "after Resources");
});

test("a place in the code is matched to a resource of the lock file", (t) => {
  const root = tempDir(t);
  const lock = {
    root,
    diagrams: ["app.drawio"],
    resources: {
      r_q: { kind: "aws.sqs.queue", label: "Orders", logicalId: "Orders" },
      r_f: { kind: "aws.lambda.function", label: "Get Items", logicalId: "GetItems", handlerDir: "src/handlers/GetItems" },
      r_g: { kind: "aws.lambda.function", label: "Get", logicalId: "Get", handlerDir: "src/handlers/Get" },
    },
  };
  assert.equal(resourceAt(lock, join(root, "src", "handlers", "GetItems", "GetItems.ts"), "", 0), "r_f");
  assert.equal(resourceAt(lock, join(root, "src", "handlers", "Get", "lib", "util.ts"), "", 0), "r_g", "a folder whose name starts the same is another function");
  assert.equal(resourceAt(lock, join(root, "src", "other.ts"), "", 0), undefined);
  assert.equal(resourceAt(lock, join(root, "template.yaml"), template, 6), "r_q");
  assert.equal(resourceAt(lock, join(root, "template.yaml"), template, 12), "r_f");
  assert.equal(resourceAt(lock, join(root, "template.yaml"), template, 0), undefined);

  // The handler to open is the user's file, not the generated or test files.
  const dir = join(root, "src", "handlers", "GetItems");
  mkdirSync(dir, { recursive: true });
  assert.equal(handlerFile(root, lock.resources.r_f), undefined);
  write(join(dir, "GetItems.test.ts"), "");
  write(join(dir, "aws_viz_generated.py"), "");
  assert.equal(handlerFile(root, lock.resources.r_f), undefined);
  write(join(dir, "handler.py"), "");
  assert.equal(handlerFile(root, lock.resources.r_f), join(dir, "handler.py"));
  write(join(dir, "GetItems.ts"), "");
  assert.equal(handlerFile(root, lock.resources.r_f), join(dir, "GetItems.ts"));
  assert.equal(handlerFile(root, lock.resources.r_q), undefined);

  assert.equal(findLock(dir), undefined);
  write(join(root, "aws-viz.lock.json"), JSON.stringify({ diagrams: ["app.drawio"], resources: lock.resources }));
  assert.equal(findLock(dir).root, root);
});

function start(root) {
  const fake = createFakeVscode({ folders: [root] });
  activateExtension(fake);
  return fake;
}

function editorAt(fake, file, line) {
  fake.vscode.window.activeTextEditor = { document: fake.fakeDocument(Uri.file(file), read(file)), selection: { active: { line } } };
}

test("Reveal Resource in Template asks for a resource and opens the template at it", { skip: needsEngine }, async (t) => {
  const project = generatedProject(t);
  const fake = start(project.root);
  fake.answers.quickPick = (items) => items.find((i) => i.description === "GetData");
  await fake.commands.get("aws-viz.revealInTemplate")(Uri.file(project.diagram));

  const pick = fake.calls.find((c) => c.api === "showQuickPick");
  assert.deepEqual(pick.items.map((i) => i.description).sort(), ["Client", "DataStore", "GETabc", "GetData"]);
  const shown = fake.calls.find((c) => c.api === "showTextDocument");
  assert.equal(shown.uri.fsPath, join(project.root, "template.yaml"));
  const line = fake.calls.find((c) => c.api === "revealRange").range.start.line;
  assert.equal(read(project.root, "template.yaml").split("\n")[line], "  GetData:");
  assert.equal(shown.editor.selection.start.line, line);

  // A resource that makes nothing in the template says so and does not fail.
  fake.calls.length = 0;
  fake.answers.quickPick = (items) => items.find((i) => i.description === "Client");
  await fake.commands.get("aws-viz.revealInTemplate")(Uri.file(project.diagram));
  assert.match(fake.calls.find((c) => c.api === "showInformationMessage").message, /Client is not in template\.yaml yet/);
  assert.equal(fake.calls.filter((c) => c.api === "showErrorMessage").length, 0);
});

test("Show in Diagram Preview opens the preview with the resource of the handler or template line marked", { skip: needsEngine }, (t) => {
  const project = generatedProject(t);
  const fake = start(project.root);
  const idOf = (logicalId) => project.plan.model.resources.find((r) => r.logicalId === logicalId).id;

  editorAt(fake, join(project.root, "src", "handlers", "GetData", "GetData.ts"), 0);
  fake.commands.get("aws-viz.revealInDiagram")();
  assert.equal(fake.panels.length, 1);
  assert.ok(fake.panels[0].webview.html.includes(`<body data-highlight="${idOf("GetData")}">`));

  const lines = read(project.root, "template.yaml").split("\n");
  editorAt(fake, join(project.root, "template.yaml"), lines.indexOf("  DataStore:") + 2);
  fake.commands.get("aws-viz.revealInDiagram")();
  assert.equal(fake.panels.length, 1, "the same panel is used");
  assert.ok(fake.panels[0].webview.html.includes(`<body data-highlight="${idOf("DataStore")}">`));

  // A file that belongs to no resource still opens the preview, and says so.
  editorAt(fake, join(project.root, "package.json"), 0);
  fake.commands.get("aws-viz.revealInDiagram")();
  assert.match(fake.calls.at(-2).message + fake.calls.at(-1).message, /no resource of the diagram was found/);
});

test("Show in Diagram Preview outside a generated project is an error message", { skip: needsEngine }, (t) => {
  const root = tempDir(t);
  write(join(root, "a.ts"), "");
  const fake = start(root);
  fake.commands.get("aws-viz.revealInDiagram")();
  editorAt(fake, join(root, "a.ts"), 0);
  fake.commands.get("aws-viz.revealInDiagram")();
  const errors = fake.calls.filter((c) => c.api === "showErrorMessage");
  assert.match(errors[0].message, /open a handler file or the template first/);
  assert.match(errors[1].message, /not in a project with an aws-viz\.lock\.json/);
  assert.equal(fake.panels.length, 0);
});
