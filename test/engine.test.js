// The facade over the library: which version is there, and what it offers.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { load, library, libraryPath } = require("./helpers/fake-vscode");

const { describeLibrary } = load("engine");
class AWSViz {}
const fn = () => undefined;
const newLibrary = { AWSViz, ENGINE_API: 1, planProject: fn, applyPlan: fn, formatChangeSet: fn, applyDiagramEdits: fn, defaultCatalog: fn, loadConfig: fn };

test("a 0.0.x library has no engine", () => {
  const described = describeLibrary({ AWSViz, Diagram: {}, SAMGenerator: {} });
  assert.equal(described.AWSViz, AWSViz);
  assert.equal(described.engine, undefined);
});

test("a library with ENGINE_API has an engine", () => {
  const { engine } = describeLibrary(newLibrary);
  assert.equal(engine.api, 1);
  assert.equal(engine.planProject, fn);
  assert.equal(engine.renderSvg, undefined, "the renderer is optional");
  assert.equal(engine.renderMermaid, undefined);
});

test("the renderer is found when the library has one", () => {
  const renderSvg = () => "<svg/>";
  const renderMermaid = () => "flowchart LR";
  const { engine } = describeLibrary({ ...newLibrary, renderSvg, renderMermaid });
  assert.equal(engine.renderSvg, renderSvg);
  assert.equal(engine.renderMermaid, renderMermaid);
});

test("ENGINE_API without the functions is treated as 0.0.x", () => {
  assert.equal(describeLibrary({ AWSViz, ENGINE_API: 1 }).engine, undefined);
});

test("something that is not the library is refused", () => {
  assert.throws(() => describeLibrary({}), /AWSViz/);
  assert.throws(() => describeLibrary(undefined), /AWSViz/);
});

test(`the library under test loads (${libraryPath})`, (t) => {
  const described = library();
  assert.equal(typeof described.AWSViz, "function");
  t.diagnostic(described.engine ? `0.1+ engine, API ${described.engine.api}, renderSvg: ${typeof described.engine.renderSvg}` : "0.0.x library: the engine tests are skipped");
});
