// Editing the settings of a shape.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createFakeVscode, activateExtension, load, library, Uri } = require("./helpers/fake-vscode");
const { tempDir, addDiagram, makeWorkspace, read } = require("./helpers/workspace");

const { engine } = library();
const needsEngine = engine ? false : "needs the 0.1+ engine";
const { checkSetting } = load("settings");

test("values are checked against the type of the setting", () => {
  const ok = undefined;
  assert.equal(checkSetting({ type: "string", doc: "" }, "anything"), ok);
  assert.equal(checkSetting({ type: "string", doc: "" }, "  "), "Type a value.");
  assert.equal(checkSetting({ type: "string", doc: "", enum: ["arm64", "x86_64"] }, "arm64"), ok);
  assert.match(checkSetting({ type: "string", doc: "", enum: ["arm64", "x86_64"] }, "arm"), /one of: arm64, x86_64/);
  assert.equal(checkSetting({ type: "string", doc: "", pattern: "^[A-Z][a-z]*$" }, "Orders"), ok);
  assert.match(checkSetting({ type: "string", doc: "", pattern: "^[A-Z][a-z]*$" }, "orders"), /Must match/);
  assert.equal(checkSetting({ type: "number", doc: "", min: 128, max: 10240, integer: true }, "512"), ok);
  assert.match(checkSetting({ type: "number", doc: "", min: 128 }, "64"), /at least 128/);
  assert.match(checkSetting({ type: "number", doc: "", max: 10 }, "11"), /at most 10/);
  assert.match(checkSetting({ type: "number", doc: "", integer: true }, "1.5"), /whole number/);
  assert.match(checkSetting({ type: "number", doc: "" }, "many"), /Must be a number/);
  assert.equal(checkSetting({ type: "boolean", doc: "" }, "true"), ok);
  assert.match(checkSetting({ type: "boolean", doc: "" }, "maybe"), /true or false/);
  assert.equal(checkSetting({ type: "duration", doc: "", min: 1, max: 900 }, "5m"), ok);
  assert.equal(checkSetting({ type: "duration", doc: "" }, "90"), ok);
  assert.match(checkSetting({ type: "duration", doc: "", max: 900 }, "1h"), /at most 900 seconds/);
  assert.match(checkSetting({ type: "duration", doc: "", min: 60 }, "5s"), /at least 60 seconds/);
  assert.match(checkSetting({ type: "duration", doc: "" }, "soon"), /length of time/);
  assert.equal(checkSetting({ type: "booleanOrName", doc: "" }, "DeadLetters"), ok);
});

function start(root) {
  const fake = createFakeVscode({ folders: [root] });
  activateExtension(fake);
  return fake;
}

/** Answers the quick picks in order by label, and the input boxes in order. */
function script(fake, picks, inputs = []) {
  fake.answers.quickPick = (items) => {
    const wanted = picks.shift();
    return items.find((i) => i.label === wanted);
  };
  fake.answers.inputBox = () => inputs.shift();
}

test("a setting is picked from the schema of the kind, checked, and written to the diagram", { skip: needsEngine }, async (t) => {
  const { root, diagram, relative } = makeWorkspace(t);
  const fake = start(root);
  script(fake, ["GetData", "timeout"], ["45"]);
  await fake.commands.get("aws-viz.editSettings")(Uri.file(diagram));

  const [resources, settings] = fake.calls.filter((c) => c.api === "showQuickPick");
  assert.deepEqual(resources.items.map((i) => i.detail).sort(), ["aws.apigateway.endpoint", "aws.dynamodb.table", "aws.lambda.function", "client"]);
  const schema = engine.defaultCatalog().kind("aws.lambda.function").settings;
  assert.deepEqual(settings.items.map((i) => i.label), Object.keys(schema).sort());
  assert.equal(settings.items.find((i) => i.label === "timeout").detail, schema.timeout.doc);

  const input = fake.calls.find((c) => c.api === "showInputBox");
  assert.ok(input.options.prompt.startsWith(schema.timeout.doc));
  assert.equal(input.options.validateInput("45"), undefined);
  assert.match(input.options.validateInput("soon"), /length of time/);

  const { edit } = fake.calls.find((c) => c.api === "applyEdit");
  const [replacement] = edit.replaced;
  assert.equal(replacement.uri.fsPath, diagram);
  assert.match(replacement.text, /<object label="GetData" id="[^"]+" timeout="45">/);
  assert.ok(fake.calls.some((c) => c.api === "document.save"));
  // The engine reads the value back from the changed diagram.
  const plan = engine.planProject({ root, diagrams: [relative], diagramText: { [relative]: replacement.text } });
  assert.equal(plan.model.resources.find((r) => r.logicalId === "GetData").settings.timeout, 45);
  assert.equal(read(diagram).includes("timeout="), false, "the file itself is changed by VS Code, through the edit");
});

test("a value that is not valid is not written", { skip: needsEngine }, async (t) => {
  const { root, diagram } = makeWorkspace(t);
  const fake = start(root);
  // The input box would not accept this; even if something returned it, nothing is written.
  script(fake, ["GetData", "timeout"], ["soon"]);
  await fake.commands.get("aws-viz.editSettings")(Uri.file(diagram));
  assert.equal(fake.calls.filter((c) => c.api === "applyEdit").length, 0);
});

test("a setting with fixed values is picked from a list; a group asks for the entry's name", { skip: needsEngine }, async (t) => {
  const { root, diagram } = makeWorkspace(t);
  const fake = start(root);
  const schema = engine.defaultCatalog().kind("aws.lambda.function").settings;
  const [key, spec] = Object.entries(schema).find(([, s]) => s.type === "string" && s.enum);
  script(fake, ["GetData", key, spec.enum[0]]);
  await fake.commands.get("aws-viz.editSettings")(Uri.file(diagram));
  assert.deepEqual(fake.calls.filter((c) => c.api === "showQuickPick")[2].items.map((i) => i.label), spec.enum);
  assert.ok(fake.calls.find((c) => c.api === "applyEdit").edit.replaced[0].text.includes(` ${key}="${spec.enum[0]}"`));

  fake.calls.length = 0;
  script(fake, ["GetData", "tags"], ["team", "payments & billing"]);
  await fake.commands.get("aws-viz.editSettings")(Uri.file(diagram));
  const [name] = fake.calls.filter((c) => c.api === "showInputBox");
  assert.match(name.options.validateInput("not valid"), /letters, digits/);
  assert.ok(fake.calls.find((c) => c.api === "applyEdit").edit.replaced[0].text.includes(' tags.team="payments &amp; billing"'));
});

test("cancelling at any step changes nothing", { skip: needsEngine }, async (t) => {
  const { root, diagram } = makeWorkspace(t);
  for (const [picks, inputs] of [[[], []], [["GetData"], []], [["GetData", "timeout"], []]]) {
    const fake = start(root);
    script(fake, [...picks], [...inputs]);
    await fake.commands.get("aws-viz.editSettings")(Uri.file(diagram));
    assert.equal(fake.calls.filter((c) => c.api === "applyEdit").length, 0);
    assert.equal(fake.calls.filter((c) => c.api === "showErrorMessage").length, 0);
  }
});

test("a diagram image cannot be edited, and says so", { skip: needsEngine }, async (t) => {
  const root = tempDir(t);
  const diagram = addDiagram(root, "s3-lambda.drawio", "app.drawio.png");
  const fake = start(root);
  await fake.commands.get("aws-viz.editSettings")(Uri.file(diagram));
  assert.match(fake.calls.find((c) => c.api === "showErrorMessage").message, /cannot be written to a \.drawio\.png/);
});
