// The bundle that is shipped (dist/extension.js, made by `yarn compile`), with the library inside it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { existsSync } = require("fs");
const { join } = require("path");
const { createFakeVscode, activateBundle, Uri } = require("./helpers/fake-vscode");
const { makeWorkspace } = require("./helpers/workspace");

// AWS_VIZ_BUNDLE names another bundle, for example one built with a newer library.
const bundle = process.env.AWS_VIZ_BUNDLE || join(__dirname, "..", "dist", "extension.js");

test("the bundle activates and generates code", { skip: existsSync(bundle) ? false : "run `yarn compile` first" }, async (t) => {
  const { root, diagram } = makeWorkspace(t, "s3-lambda.drawio");
  const fake = createFakeVscode({ folders: [root] });
  const { context } = activateBundle(fake, bundle);
  assert.ok(context.subscriptions.length > 0);
  for (const id of ["aws-viz.generate", "aws-viz.plan", "aws-viz.showPlan", "aws-viz.applyPlan", "aws-viz.preview", "aws-viz.revealInTemplate", "aws-viz.revealInDiagram", "aws-viz.editSettings"]) {
    assert.ok(fake.commands.has(id), `${id} is registered`);
  }
  fake.answers.message = (kind, message, options, items) => (items.includes("Generate") ? "Generate" : undefined);
  await fake.commands.get("aws-viz.generate")(Uri.file(diagram));
  assert.deepEqual(fake.calls.filter((c) => c.api === "showErrorMessage"), []);
  assert.ok(existsSync(join(root, "template.yaml")));
});

test("every contributed command is registered, and menus name only contributed commands", () => {
  const manifest = require("../package.json");
  const contributed = manifest.contributes.commands.map((c) => c.command).sort();
  const fake = createFakeVscode();
  require("./helpers/fake-vscode").activateExtension(fake);
  assert.deepEqual([...fake.commands.keys()].sort(), contributed);
  for (const entries of Object.values(manifest.contributes.menus)) {
    for (const entry of entries) assert.ok(contributed.includes(entry.command), entry.command);
  }
  assert.equal(manifest.main, "./dist/extension.js");
  assert.equal(manifest.dependencies["@muazothman/aws-viz"], "0.0.19", "the committed dependency is a published version, written exactly");
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, "limited");
});
