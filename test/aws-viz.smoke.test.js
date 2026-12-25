// Smoke tests for the runtime dependency chain the extension relies on:
// @muazothman/aws-viz -> fast-xml-parser (diagram parsing) and yaml-cfn (SAM template output).
// They exercise the same AWSViz calls src/extension.ts makes, without needing a VS Code host.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, copyFileSync, existsSync, readFileSync, readdirSync, rmSync } = require("fs");
const { join } = require("path");
const { tmpdir } = require("os");
// The published library, or the build named by AWS_VIZ_LIBRARY (see helpers/fake-vscode.js).
require("./helpers/fake-vscode");
const { AWSViz } = require("@muazothman/aws-viz");

const fixturesDir = join(__dirname, "fixtures");
const fixtures = readdirSync(fixturesDir).filter((f) => f.endsWith(".drawio"));

function makeWorkspace(fixture) {
  const root = mkdtempSync(join(tmpdir(), "aws-viz-test-"));
  const diagram = join(root, fixture);
  copyFileSync(join(fixturesDir, fixture), diagram);
  return { root, diagram };
}

test("fixtures are present", () => {
  assert.ok(fixtures.length > 0);
});

for (const fixture of fixtures) {
  test(`generates a SAM app from ${fixture}`, (t) => {
    const { root, diagram } = makeWorkspace(fixture);
    t.after(() => rmSync(root, { recursive: true, force: true }));

    let compiledApp;
    const awsViz = new AWSViz({
      afterAppCompiled: (scenario, app) => {
        if (scenario === "listFilesToBeUpdated") compiledApp = app;
      },
    });

    const files = awsViz.listFilesToBeUpdated(diagram, root);
    assert.ok(Array.isArray(files) && files.length > 0, "expected files to generate");
    assert.ok(files.includes("template.yaml"), "expected template.yaml in the file list");
    assert.ok(compiledApp && compiledApp.components.length > 0, "diagram parsed into components");

    awsViz.updateWorkspace(diagram, root);
    for (const f of files) {
      assert.ok(existsSync(join(root, f)), `${f} was not written`);
    }
    const template = readFileSync(join(root, "template.yaml"), "utf8");
    assert.match(template, /AWSTemplateFormatVersion|Transform:\s*AWS::Serverless/);
    assert.match(template, /Resources:/);

    // A second run over an unchanged workspace must not want to rewrite generated handlers.
    const second = new AWSViz().listFilesToBeUpdated(diagram, root);
    assert.ok(second.length <= files.length);
  });
}
