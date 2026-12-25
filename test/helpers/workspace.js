// Temporary project folders for the tests.
const { mkdtempSync, copyFileSync, rmSync, realpathSync, readFileSync, writeFileSync, mkdirSync } = require("fs");
const { join, dirname } = require("path");
const { tmpdir } = require("os");
const { library } = require("./fake-vscode");

const fixtures = join(__dirname, "..", "fixtures");

/** A new folder that is removed when the test ends. */
function tempDir(t, prefix = "aws-viz-ext-") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Copies a fixture diagram into `dir` (created if needed) and returns its path. */
function addDiagram(dir, fixture, name = fixture) {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  copyFileSync(join(fixtures, fixture), join(dir, name));
  return join(dir, name);
}

function makeWorkspace(t, fixture = "simple-dynamodb-backed-api.drawio") {
  const root = tempDir(t);
  return { root, diagram: addDiagram(root, fixture), relative: fixture };
}

/** A project whose code was already generated with the 0.1+ engine. */
function generatedProject(t, fixture = "simple-dynamodb-backed-api.drawio") {
  const { engine } = library();
  const project = makeWorkspace(t, fixture);
  const plan = engine.planProject({ root: project.root, diagrams: [fixture] });
  engine.applyPlan(project.root, plan);
  return { ...project, engine, plan };
}

const read = (...parts) => readFileSync(join(...parts), "utf8");
const write = (file, text) => writeFileSync(file, text);

module.exports = { tempDir, addDiagram, makeWorkspace, generatedProject, read, write };
