// The plan view: the list, the diffs, applying, and conflicts.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, readdirSync } = require("fs");
const { join } = require("path");
const { createFakeVscode, activateExtension, library, Uri } = require("./helpers/fake-vscode");
const { makeWorkspace, read, write } = require("./helpers/workspace");

const { engine } = library();
const needsEngine = engine ? false : "needs the 0.1+ engine";
const picks = (fake) => fake.calls.filter((c) => c.api === "showQuickPick");
const find = (items, text) => items.find((i) => i.label.includes(text));

function start(root) {
  const fake = createFakeVscode({ folders: [root] });
  activateExtension(fake);
  return fake;
}

test("the plan lists the files, and picking one opens a diff of before and after", { skip: needsEngine }, async (t) => {
  const { root, diagram, relative } = makeWorkspace(t);
  const fake = start(root);
  fake.answers.quickPick = (items) => find(items, "template.yaml");
  await fake.commands.get("aws-viz.plan")(Uri.file(diagram));

  assert.match(fake.output.join("\n"), new RegExp(`${relative}: 4 resources, 3 connections`), "the plan is written to the output");
  assert.ok(fake.calls.some((c) => c.api === "output.show"));
  const [list] = picks(fake);
  assert.match(list.options.title, /AWS-Viz plan for simple-dynamodb-backed-api\.drawio/);
  // The count follows the library: it is whatever the plan lists.
  const count = list.items.filter((i) => i.file).length;
  assert.ok(count >= 10);
  assert.equal(list.items[0].label.includes(`Apply: create ${count} files`), true);
  assert.deepEqual(find(list.items, "template.yaml").description, "create");

  const diff = fake.calls.find((c) => c.api === "executeCommand" && c.id === "vscode.diff");
  const [before, after, title] = diff.args;
  assert.equal(before.scheme, "aws-viz-plan");
  assert.equal(after.scheme, "aws-viz-plan");
  assert.match(title, /template\.yaml \(AWS-Viz plan: create\)/);
  const provider = fake.providers.content.get("aws-viz-plan");
  assert.equal(provider.provideTextDocumentContent(before), "", "a new file has nothing before");
  assert.match(provider.provideTextDocumentContent(after), /Transform: AWS::Serverless-2016-10-31/);
  assert.deepEqual(readdirSync(root), [relative], "looking at a plan writes nothing");
});

test("Apply asks in a modal dialog, and writes only when its button is pressed", { skip: needsEngine }, async (t) => {
  const { root, diagram, relative } = makeWorkspace(t);
  const fake = start(root);
  fake.answers.highlightAll = true;
  fake.answers.quickPick = (items) => find(items, "Apply:");
  fake.answers.message = () => undefined; // Escape
  await fake.commands.get("aws-viz.plan")(Uri.file(diagram));
  const question = fake.calls.find((c) => c.api === "showInformationMessage");
  assert.equal(question.options.modal, true);
  assert.deepEqual(question.items, ["Apply"]);
  assert.match(question.message, /AWS-Viz will create \d+ files in /);
  assert.deepEqual(readdirSync(root), [relative]);

  // The plan that was shown can still be applied from the diff editor's title bar.
  fake.answers.message = (kind, message, options, items) => items[0];
  await fake.commands.get("aws-viz.applyPlan")();
  assert.ok(existsSync(join(root, "template.yaml")));
  assert.ok(existsSync(join(root, "aws-viz.lock.json")));
  assert.match(fake.calls.at(-1).message, /wrote \d+ files/);

  // It is applied once.
  fake.calls.length = 0;
  await fake.commands.get("aws-viz.applyPlan")();
  assert.match(fake.calls[0].message, /there is no plan to apply/);
});

test("a plan is not applied if a file changed after it was made", { skip: needsEngine }, async (t) => {
  const { root, diagram } = makeWorkspace(t);
  const fake = start(root);
  fake.answers.quickPick = () => undefined;
  await fake.commands.get("aws-viz.plan")(Uri.file(diagram));
  write(diagram, read(diagram).replace('value="GetData"', 'value="ReadData"'));
  fake.answers.message = (kind, message, options, items) => items[0];
  await fake.commands.get("aws-viz.applyPlan")();
  const error = fake.calls.find((c) => c.api === "showErrorMessage");
  assert.match(error.message, /Could not apply the plan\. .*changed since the plan was made, so nothing was written/);
  assert.ok(!existsSync(join(root, "template.yaml")));
});

test("a conflict is listed; Keep mine and Use the diagram's plan again with that answer", { skip: needsEngine }, async (t) => {
  for (const [answer, expected] of [["Keep mine", "Timeout: 55"], ["Use the diagram's", "Timeout: 30"]]) {
    const { root, diagram, relative } = makeWorkspace(t);
    const setTimeoutTo = (value) => {
      const plan = engine.planProject({ root, diagrams: [relative] });
      const fn = plan.model.resources.find((r) => r.kind === "aws.lambda.function");
      write(diagram, engine.applyDiagramEdits(read(diagram), [{ op: "setProperty", shape: fn.shapes[0], key: "timeout", value }], relative));
    };
    setTimeoutTo("20");
    engine.applyPlan(root, engine.planProject({ root, diagrams: [relative] }));
    setTimeoutTo("30");
    write(join(root, "template.yaml"), read(root, "template.yaml").replace("Timeout: 20", "Timeout: 55"));

    const fake = start(root);
    fake.answers.quickPick = (items) => find(items, "Conflict:") ?? find(items, "Apply:");
    fake.answers.message = (kind, message, options, items) => (items.includes(answer) ? answer : items[0]);
    await fake.commands.get("aws-viz.plan")(Uri.file(diagram));

    const [first, second] = picks(fake);
    assert.match(find(first.items, "Conflict:").label, /Conflict: \/Resources\/GetData\/Properties\/Timeout/);
    assert.equal(find(first.items, "Apply:"), undefined, "a plan with a conflict cannot be applied");
    assert.equal(find(second.items, "Conflict:"), undefined, "after the answer the conflict is gone");
    const question = fake.calls.find((c) => c.api === "showWarningMessage");
    assert.deepEqual(question.items, ["Keep mine", "Use the diagram's"]);
    assert.ok(read(root, "template.yaml").includes(expected), `${answer} gives ${expected}`);
  }
});

test("a plan with nothing to do says so", { skip: needsEngine }, async (t) => {
  const { root, diagram, relative } = makeWorkspace(t);
  engine.applyPlan(root, engine.planProject({ root, diagrams: [relative] }));
  const fake = start(root);
  await fake.commands.get("aws-viz.plan")(Uri.file(diagram));
  assert.equal(picks(fake).length, 0);
  assert.match(fake.calls.find((c) => c.api === "showInformationMessage").message, /already match/);
});
