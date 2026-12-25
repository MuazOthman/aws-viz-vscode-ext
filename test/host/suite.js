// Runs inside a real VS Code extension host (see run.js). Quick picks and modal dialogs cannot be
// answered from here, so the flows that use them are covered by the tests one folder up.
const vscode = require("vscode");
const assert = require("assert");
const path = require("path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, check, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

exports.run = async () => {
  const newEngine = process.env.AWS_VIZ_EXPECT_ENGINE === "new";
  const extension = vscode.extensions.getExtension("MuazOthman.aws-viz-vscode-ext");
  assert.ok(extension, "the extension is installed");
  // workspaceContains activation: do not call activate() ourselves.
  await until("activation by workspaceContains", () => extension.isActive);
  console.log("HOST: activated by workspaceContains; VS Code", vscode.version);

  const commands = await vscode.commands.getCommands(true);
  for (const c of extension.packageJSON.contributes.commands) assert.ok(commands.includes(c.command), c.command);
  console.log("HOST: all", extension.packageJSON.contributes.commands.length, "commands registered");

  const folder = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const diagram = vscode.Uri.file(path.join(folder, "simple-dynamodb-backed-api.drawio"));
  const document = await vscode.workspace.openTextDocument(diagram);
  await vscode.window.showTextDocument(document);

  if (!newEngine) {
    await sleep(1500);
    assert.deepEqual(vscode.languages.getDiagnostics(diagram), [], "no Problems with 0.0.x");
    // The command of the new engine answers with a message instead of failing.
    await vscode.commands.executeCommand("aws-viz.preview", diagram);
    assert.equal(vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview).length, 0);
    console.log("HOST: 0.0.x: no diagnostics, no preview panel");
    return;
  }

  const problems = await until("diagnostics", () => {
    const d = vscode.languages.getDiagnostics(diagram);
    return d.length > 0 ? d : undefined;
  });
  assert.equal(problems[0].code, "AVZ306");
  assert.equal(problems[0].source, "aws-viz");
  assert.equal(problems[0].severity, vscode.DiagnosticSeverity.Information);
  assert.match(document.lineAt(problems[0].range.start.line).text, /id="y5HxkgjPUPNUoISsHOnR-8"/);
  console.log("HOST: Problems has", problems[0].code, "on line", problems[0].range.start.line + 1);

  const actions = await vscode.commands.executeCommand("vscode.executeCodeActionProvider", diagram, problems[0].range, vscode.CodeActionKind.QuickFix.value);
  const fix = actions.find((a) => a.title === "Make this arrow read-only");
  assert.ok(fix, `quick fix offered (got: ${actions.map((a) => a.title).join(", ")})`);
  assert.ok(await vscode.workspace.applyEdit(fix.edit));
  assert.match(document.getText(), /id="y5HxkgjPUPNUoISsHOnR-8"[^>]* value="read"/);
  await document.save();
  await until("the problem to go away after the save", () => vscode.languages.getDiagnostics(diagram).length === 0);
  console.log("HOST: quick fix applied through a WorkspaceEdit; problem cleared on save");

  await vscode.commands.executeCommand("aws-viz.preview", diagram);
  const tab = await until("the preview tab", () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.input instanceof vscode.TabInputWebview));
  assert.match(tab.label, /Preview simple-dynamodb-backed-api\.drawio/);
  assert.match(tab.input.viewType, /aws-viz\.preview/);
  assert.ok(tab.group.viewColumn > 1, "beside the diagram");
  console.log("HOST: preview webview opened in column", tab.group.viewColumn);

  // The plan's virtual documents, through the registered content provider.
  // (The quick pick and the modal dialogs cannot be answered from a test.)
  const none = await vscode.workspace.openTextDocument(vscode.Uri.from({ scheme: "aws-viz-plan", path: "/after/template.yaml", query: "0" }));
  assert.equal(none.getText(), "");
  console.log("HOST: aws-viz-plan documents are served");
};
