// Diagnostics in the Problems view, and their quick fixes.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("path");
const { createFakeVscode, activateExtension, load, library, Uri, Range } = require("./helpers/fake-vscode");
const { makeWorkspace, generatedProject, read, write } = require("./helpers/workspace");

const { engine } = library();
const needsEngine = engine ? false : "needs the 0.1+ engine";
const { lineOfCell, locateDiagnostics } = load("problems");

test("the line of a shape is found by its id attribute", () => {
  const text = '<mxfile>\n<diagram id="p">\n<mxCell id="0"/>\n<mxCell id="a&amp;b" value="x"/>\n<object label="y" id="c-1">\n';
  assert.equal(lineOfCell(text, "0"), 2);
  assert.equal(lineOfCell(text, "a&b"), 3, "the id is matched as it is written in XML");
  assert.equal(lineOfCell(text, "c-1"), 4);
  assert.equal(lineOfCell(text, "missing"), 0);
  assert.equal(lineOfCell(text, "c"), 0, "part of an id does not match");
  assert.equal(lineOfCell(undefined, "0"), 0, "compressed diagrams and images give line 0");
});

test("diagnostics go to their shape, their file and line, or the first diagram", () => {
  const shape = (file, cellId) => ({ file, pageId: "p", cellId });
  const texts = { "a.drawio": 'x\ny\n<mxCell id="k"/>', "b.drawio": '<mxCell id="m"/>' };
  const located = locateDiagnostics(
    [
      { code: "A", severity: "error", message: "on a shape", shapes: [shape("a.drawio", "k"), shape("a.drawio", "other"), shape("b.drawio", "m")] },
      { code: "B", severity: "warning", message: "in a file", shapes: [], file: "aws-viz.config.json", line: 3 },
      { code: "C", severity: "info", message: "in a file, no line", shapes: [], file: "template.yaml" },
      { code: "D", severity: "info", message: "nowhere", shapes: [] },
      { code: "E", severity: "info", message: "in an image", shapes: [shape("c.drawio.png", "k")] },
    ],
    "a.drawio",
    (file) => texts[file]
  );
  assert.deepEqual(
    located.map((l) => [l.diagnostic.code, l.file, l.line]),
    [["A", "a.drawio", 2], ["A", "b.drawio", 0], ["B", "aws-viz.config.json", 2], ["C", "template.yaml", 0], ["D", "a.drawio", 0], ["E", "c.drawio.png", 0]]
  );
});

function open(fake, file) {
  const document = fake.fakeDocument(Uri.file(file), read(file));
  for (const listener of fake.listeners.open) listener(document);
  return document;
}

test("opening a diagram fills the Problems view", { skip: needsEngine }, (t) => {
  const { root, diagram } = makeWorkspace(t);
  const fake = createFakeVscode({ folders: [root] });
  activateExtension(fake);
  assert.equal(fake.collections[0].name, "aws-viz");
  open(fake, diagram);

  const shown = fake.collections[0].get(Uri.file(diagram));
  assert.equal(shown.length, 1);
  const [problem] = shown;
  assert.equal(problem.code, "AVZ306");
  assert.equal(problem.source, "aws-viz");
  assert.equal(problem.severity, fake.vscode.DiagnosticSeverity.Information);
  assert.match(problem.message, /gets read and write access[^\n]*\nLabel the arrow/, "the hint follows the message");
  const lines = read(diagram).split("\n");
  assert.match(lines[problem.range.start.line], /<mxCell id="y5HxkgjPUPNUoISsHOnR-8"/, "the problem is on the line of the arrow");
});

test("saving a diagram or the config file updates the Problems view; severities are mapped", { skip: needsEngine }, (t) => {
  const { root, diagram } = makeWorkspace(t);
  const fake = createFakeVscode({ folders: [root] });
  activateExtension(fake);
  const collection = fake.collections[0];
  const config = join(root, "aws-viz.config.json");
  const save = (file) => fake.listeners.save.forEach((listener) => listener(fake.fakeDocument(Uri.file(file), read(file))));

  write(config, "{ not json");
  save(config);
  const onConfig = collection.get(Uri.file(config));
  assert.equal(onConfig.length, 1);
  assert.equal(onConfig[0].code, "AVZ411");
  assert.equal(onConfig[0].severity, fake.vscode.DiagnosticSeverity.Error);
  assert.equal(collection.get(Uri.file(diagram)).length, 1, "the diagrams of the project are checked with the config");

  write(config, JSON.stringify({ plugins: ["./no-such-plugin"] }));
  save(diagram);
  const warning = collection.get(Uri.file(config));
  assert.equal(warning[0].code, "AVZ412");
  assert.equal(warning[0].severity, fake.vscode.DiagnosticSeverity.Error, "a plugin that cannot be loaded is an error");

  write(config, "{}");
  save(config);
  assert.equal(collection.get(Uri.file(config)), undefined, "fixed problems are cleared");
});

test("in an untrusted workspace plugins are not loaded, and Problems says so", { skip: needsEngine }, (t) => {
  const { root, diagram } = makeWorkspace(t);
  write(join(root, "plugin.js"), "require('fs').writeFileSync(require('path').join(__dirname, 'ran.txt'), 'x'); module.exports = { name: 'p' };");
  write(join(root, "aws-viz.config.json"), JSON.stringify({ plugins: ["./plugin.js"] }));
  const untrusted = createFakeVscode({ folders: [root], trusted: false });
  activateExtension(untrusted);
  open(untrusted, diagram);
  const shown = untrusted.collections[0].get(Uri.file(join(root, "aws-viz.config.json")));
  assert.equal(shown[0].code, "AVZ412");
  assert.equal(shown[0].severity, untrusted.vscode.DiagnosticSeverity.Warning);
  assert.throws(() => read(root, "ran.txt"), /ENOENT/, "the plugin's code did not run");

  const trusted = createFakeVscode({ folders: [root], trusted: true });
  activateExtension(trusted);
  open(trusted, diagram);
  assert.equal(read(root, "ran.txt"), "x", "in a trusted workspace it does");
});

test("a quick fix changes the diagram through a workspace edit", { skip: needsEngine }, (t) => {
  const { root, diagram } = makeWorkspace(t);
  const fake = createFakeVscode({ folders: [root] });
  activateExtension(fake);
  const document = open(fake, diagram);
  const { provider, metadata } = fake.providers.codeActions[0];
  assert.deepEqual(metadata.providedCodeActionKinds, ["quickfix"]);
  const diagnostics = fake.collections[0].get(Uri.file(diagram));

  const actions = provider.provideCodeActions(document, diagnostics[0].range, { diagnostics });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].title, "Make this arrow read-only");
  assert.equal(actions[0].kind, "quickfix");
  const [replacement] = actions[0].edit.replaced;
  assert.equal(replacement.uri.fsPath, diagram);
  assert.equal(replacement.range.start.line, 0);
  assert.equal(replacement.range.end.line, document.lineCount - 1);
  assert.match(replacement.text, /<mxCell id="y5HxkgjPUPNUoISsHOnR-8"[^>]* value="read"/);

  // Applied, the problem is gone.
  write(diagram, replacement.text);
  open(fake, diagram);
  assert.equal(fake.collections[0].get(Uri.file(diagram)), undefined);

  // Diagnostics of other extensions get no fix from this one.
  const foreign = new fake.vscode.Diagnostic(new Range(0, 0, 0, 1), "other", 0);
  assert.deepEqual(provider.provideCodeActions(document, foreign.range, { diagnostics: [foreign] }), []);
});

test("problems of the template are shown on the template", { skip: needsEngine }, (t) => {
  const project = generatedProject(t);
  write(join(project.root, "template.yaml"), "Resources: [not: valid");
  const fake = createFakeVscode({ folders: [project.root] });
  activateExtension(fake);
  open(fake, project.diagram);
  const shown = fake.collections[0].get(Uri.file(join(project.root, "template.yaml")));
  assert.equal(shown[0].code, "AVZ408");
  assert.equal(shown[0].severity, fake.vscode.DiagnosticSeverity.Error);
});
