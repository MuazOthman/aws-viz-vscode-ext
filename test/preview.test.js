// The preview page and its panel.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("path");
const { setTimeout: wait } = require("timers/promises");
const { createFakeVscode, activateExtension, load, library, Uri } = require("./helpers/fake-vscode");
const { makeWorkspace, generatedProject, read, write } = require("./helpers/workspace");

const { engine } = library();
const needsEngine = engine ? false : "needs the 0.1+ engine";
const { previewHtml, prepareSvg, contentSecurityPolicy, escapeHtml } = load("previewHtml");

const hostile = `<img src=x onerror="alert(1)"> & "quoted" 'single' </td><script>alert(2)</script>`;
const model = {
  resources: [
    { id: "r_1", kind: "aws.lambda.function", label: hostile, logicalId: "Fn", settings: {}, shapes: [] },
    { id: 'r_"2', kind: "aws.sqs.queue", label: "Orders", logicalId: "Orders", settings: {}, shapes: [] },
  ],
  connections: [{ id: "c_1", from: "r_1", to: 'r_"2', intent: "send", label: "<b>bold</b>" }],
  diagnostics: [],
};
const diagnostics = [{ code: "AVZ1", severity: "warning", message: `bad <label> ${hostile}`, hint: "<i>hint</i>", shapes: [{ file: "a.drawio", pageId: "p", cellId: 'c"1' }] }];

test("the page has a strict content security policy and loads nothing from outside", () => {
  const nonce = "0123456789abcdef";
  assert.equal(contentSecurityPolicy(nonce), `default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`);
  const html = previewHtml({ title: "app.drawio", nonce, model, diagnostics });
  assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(nonce)}">`));
  assert.doesNotMatch(html, /unsafe-inline|unsafe-eval/);
  assert.doesNotMatch(html, /https?:\/\//, "no remote resources");
  assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["'][^"']*["'][^<]*>/i, "no inline event handlers");
  assert.doesNotMatch(html, /\sstyle="/, "no inline style attributes, which the policy would block");
  // Every style sheet and script carries the nonce.
  assert.deepEqual(html.match(/<style[^>]*>/g), [`<style nonce="${nonce}">`]);
  assert.deepEqual(html.match(/<script[^>]*>/g), [`<script nonce="${nonce}">`]);
});

test("labels, messages and titles are text, never markup", () => {
  const html = previewHtml({ title: `<title> ${hostile}`, nonce: "abc", model, diagnostics });
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<b>bold<\/b>|<i>hint<\/i>|<label>/);
  assert.ok(html.includes(escapeHtml(hostile)));
  assert.ok(html.includes("&lt;b&gt;bold&lt;/b&gt;"));
  assert.ok(html.includes('data-resource-id="r_&quot;2"'), "attribute values are escaped");
  assert.ok(html.includes('data-cell-id="c&quot;1"'));
  assert.equal(escapeHtml(`<&>"'`), "&lt;&amp;&gt;&quot;&#39;");
});

test("without a renderer the page lists resources, connections and problems", () => {
  const html = previewHtml({ title: "app.drawio", nonce: "abc", model, diagnostics });
  assert.match(html, /cannot draw the diagram/);
  assert.match(html, /<h2>Resources \(2\)<\/h2>/);
  assert.match(html, /<h2>Connections \(1\)<\/h2>/);
  assert.match(html, /<h2>Problems \(1\)<\/h2>/);
  assert.match(html, /<li class="warning"[^>]*><strong>AVZ1<\/strong>/);
  assert.doesNotMatch(html, /<svg/);
});

test("SVG from the renderer is shown, its style sheet gets the nonce and scripts are removed", () => {
  const svg = `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><style>.a{fill:red}</style><script>alert(1)</script><g data-resource-id="r_1"><text>Fn</text></g><script href="x"/></svg>`;
  const prepared = prepareSvg(svg, "abc");
  assert.equal(prepared, `<svg xmlns="http://www.w3.org/2000/svg"><style nonce="abc">.a{fill:red}</style><g data-resource-id="r_1"><text>Fn</text></g></svg>`);
  const html = previewHtml({ title: "app.drawio", nonce: "abc", svg, model, diagnostics: [], highlight: 'r_"1' });
  assert.ok(html.includes(`<div class="diagram">${prepared}</div>`));
  assert.doesNotMatch(html, /cannot draw the diagram/);
  assert.ok(html.includes('<body data-highlight="r_&quot;1">'));
});

test("a diagram that cannot be read shows the reason as text", () => {
  const html = previewHtml({ title: "app.drawio", nonce: "abc", diagnostics: [], error: "No diagram <here>" });
  assert.ok(html.includes('<p class="failure">No diagram &lt;here&gt;</p>'));
});

// ---- the panel ----------------------------------------------------------------------------------

function start(root) {
  const fake = createFakeVscode({ folders: [root] });
  activateExtension(fake);
  return fake;
}

test("the preview opens beside the diagram, with scripts but no file access", { skip: needsEngine }, (t) => {
  const { root, diagram } = makeWorkspace(t);
  const fake = start(root);
  fake.commands.get("aws-viz.preview")(Uri.file(diagram));
  assert.equal(fake.panels.length, 1);
  const [panel] = fake.panels;
  assert.equal(panel.column.viewColumn, fake.vscode.ViewColumn.Beside);
  assert.deepEqual(panel.options, { enableScripts: true, localResourceRoots: [] });
  assert.match(panel.webview.html, /Content-Security-Policy/);
  assert.match(panel.webview.html, /data-resource-id="r_/);
  assert.match(panel.webview.html, /AVZ306/, "the diagnostics are shown");
  assert.equal(fake.collections[0].get(Uri.file(diagram)).length, 1, "the Problems view is filled from the same plan");

  // A second call shows the same panel again.
  fake.commands.get("aws-viz.preview")(Uri.file(diagram));
  assert.equal(fake.panels.length, 1);
  assert.ok(fake.calls.some((c) => c.api === "panel.reveal"));
});

test("each rendering gets a new nonce", { skip: needsEngine }, (t) => {
  const { root, diagram } = makeWorkspace(t);
  const fake = start(root);
  const nonceOf = (html) => /script-src 'nonce-([0-9a-f]{32})'/.exec(html)[1];
  fake.commands.get("aws-viz.preview")(Uri.file(diagram));
  const first = nonceOf(fake.panels[0].webview.html);
  fake.commands.get("aws-viz.preview")(Uri.file(diagram));
  assert.notEqual(nonceOf(fake.panels[0].webview.html), first);
});

test("the preview is redrawn after a save, once for a burst of saves", { skip: needsEngine }, async (t) => {
  const { root, diagram } = makeWorkspace(t);
  const fake = start(root);
  fake.commands.get("aws-viz.preview")(Uri.file(diagram));
  const [panel] = fake.panels;
  let renders = 0;
  let html = panel.webview.html;
  Object.defineProperty(panel.webview, "html", { get: () => html, set: (value) => ((html = value), renders++) });

  const save = () => fake.listeners.save.forEach((listener) => listener(fake.fakeDocument(Uri.file(diagram), read(diagram))));
  write(diagram, read(diagram).replace('value="GetData"', 'value="ReadData"'));
  save();
  save();
  save();
  assert.equal(renders, 0, "not redrawn at once");
  await wait(load("preview").REFRESH_DELAY_MS + 150);
  assert.equal(renders, 1);
  assert.match(html, />ReadData</);

  // A closed panel is not redrawn.
  panel.dispose();
  save();
  await wait(load("preview").REFRESH_DELAY_MS + 150);
  assert.equal(renders, 1);
});

test("the engine's renderer is used when it exists, and a failing one falls back to the summary", { skip: needsEngine }, (t) => {
  const { root, diagram, relative } = makeWorkspace(t);
  const { Preview } = load("preview");
  const fake = createFakeVscode({ folders: [root] });
  const log = [];
  const services = { vs: fake.vscode, library: () => ({ engine }), log: (m) => log.push(m), showLog: () => undefined };
  const seen = [];
  const drawing = { ...engine, renderSvg: (m, options) => (seen.push(options), `<svg><g data-resource-id="${m.resources[0].id}"><text>drawn</text></g></svg>`) };
  new Preview(services, drawing).show(Uri.file(diagram));
  assert.match(fake.panels[0].webview.html, /<div class="diagram"><svg><g data-resource-id="r_[0-9a-f]+"><text>drawn<\/text><\/g><\/svg><\/div>/);
  assert.equal(seen[0].file, relative);
  assert.equal(seen[0].showDiagnostics, true);
  assert.ok(Array.isArray(seen[0].changeSet.files));

  const failing = { ...engine, renderSvg: () => { throw new Error("cannot draw"); } };
  new Preview(services, failing).show(Uri.file(diagram));
  assert.match(fake.panels[1].webview.html, /<h2>Resources \(4\)<\/h2>/);
  assert.match(log.join("\n"), /Error: cannot draw/);
});

test("clicking a function opens its handler; clicking another resource opens the template there", { skip: needsEngine }, async (t) => {
  const project = generatedProject(t);
  const fake = start(project.root);
  fake.commands.get("aws-viz.preview")(Uri.file(project.diagram));
  const [panel] = fake.panels;
  const id = (kind) => project.plan.model.resources.find((r) => r.kind === kind).id;

  panel.receive({ type: "select", id: id("aws.lambda.function") });
  await wait(20);
  const opened = fake.calls.filter((c) => c.api === "showTextDocument");
  assert.equal(opened.at(-1).uri.fsPath, join(project.root, "src", "handlers", "GetData", "GetData.ts"));

  panel.receive({ type: "select", id: id("aws.dynamodb.table") });
  await wait(20);
  const template = fake.calls.filter((c) => c.api === "showTextDocument").at(-1);
  assert.equal(template.uri.fsPath, join(project.root, "template.yaml"));
  const line = fake.calls.filter((c) => c.api === "revealRange").at(-1).range.start.line;
  assert.equal(read(project.root, "template.yaml").split("\n")[line], "  DataStore:");

  // Anything else from the page is ignored.
  const before = fake.calls.length;
  for (const message of [undefined, "select", { type: "select" }, { type: "select", id: 5 }, { type: "open", id: "x" }, { type: "select", id: "no-such-resource" }]) panel.receive(message);
  await wait(20);
  assert.equal(fake.calls.length, before);
});

test("a diagram that cannot be planned shows the reason in the panel", { skip: needsEngine }, (t) => {
  const { root, diagram } = makeWorkspace(t);
  const { Preview } = load("preview");
  const fake = createFakeVscode({ folders: [root] });
  const services = { vs: fake.vscode, library: () => ({ engine }), log: () => undefined, showLog: () => undefined };
  new Preview(services, { ...engine, planProject: () => { throw new Error("it <broke>"); } }).show(Uri.file(diagram));
  assert.ok(fake.panels[0].webview.html.includes('<p class="failure">it &lt;broke&gt;</p>'));
});
