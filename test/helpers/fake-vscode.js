// A small stand-in for the `vscode` module, enough to run the extension's code under `node --test`.
// Every interaction is recorded in `calls`; tests set `answers` to decide what the user "does".
const path = require("path");
const Module = require("module");

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}
class Range {
  constructor(a, b, c, d) {
    if (a instanceof Position) {
      this.start = a;
      this.end = b;
    } else {
      this.start = new Position(a, b);
      this.end = new Position(c, d);
    }
  }
}
class Selection extends Range {}
class Uri {
  constructor(scheme, fsPath, query = "") {
    this.scheme = scheme;
    this.fsPath = fsPath;
    // Like VS Code: `path` always uses forward slashes, and has a leading slash before a drive letter.
    const posix = fsPath.split(path.sep).join("/");
    this.path = /^[A-Za-z]:/.test(posix) ? `/${posix}` : posix;
    this.query = query;
  }
  static file(p) {
    return new Uri("file", p);
  }
  static from(c) {
    return new Uri(c.scheme, c.path, c.query ?? "");
  }
  static joinPath(base, ...parts) {
    return new Uri(base.scheme, path.join(base.fsPath, ...parts));
  }
  with(change) {
    return new Uri(change.scheme ?? this.scheme, change.path ?? this.fsPath, change.query ?? this.query);
  }
  toString() {
    return `${this.scheme}://${this.path}${this.query ? `?${this.query}` : ""}`;
  }
}
class Diagnostic {
  constructor(range, message, severity) {
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}
class CodeAction {
  constructor(title, kind) {
    this.title = title;
    this.kind = kind;
  }
}
class WorkspaceEdit {
  constructor() {
    this.replaced = [];
  }
  replace(uri, range, text) {
    this.replaced.push({ uri, range, text });
  }
}
class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (l) => {
      this.listeners.push(l);
      return { dispose() {} };
    };
  }
  fire(e) {
    for (const l of this.listeners) l(e);
  }
  dispose() {}
}

/**
 * @param {{ folders?: string[], trusted?: boolean }} options
 */
function createFakeVscode(options = {}) {
  const calls = [];
  const answers = {
    /** Called with (kind, message, options, items); returns the button the user presses, or undefined for Escape. */
    message: () => undefined,
    /** Called with (items, options); returns the picked item, or undefined for Escape. */
    quickPick: () => undefined,
    inputBox: () => undefined,
  };
  const commands = new Map();
  const output = [];
  const listeners = { open: [], save: [], close: [], change: [] };
  const collections = [];
  const panels = [];
  const watchers = [];
  const providers = { content: new Map(), codeActions: [] };
  const folders = (options.folders ?? []).map((f, index) => ({ uri: Uri.file(f), name: path.basename(f), index }));
  const documents = [];

  const message = (kind) => async (text, ...rest) => {
    const opts = rest.length > 0 && typeof rest[0] === "object" && rest[0] !== null && !("title" in rest[0]) ? rest.shift() : {};
    calls.push({ api: kind, message: text, options: opts, items: rest });
    return answers.message(kind, text, opts, rest);
  };
  const on = (name) => (listener) => {
    listeners[name].push(listener);
    return { dispose() {} };
  };

  const vscode = {
    Position,
    Range,
    Selection,
    Uri,
    Diagnostic,
    CodeAction,
    WorkspaceEdit,
    EventEmitter,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    CodeActionKind: { QuickFix: "quickfix" },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    TextEditorRevealType: { InCenter: 2 },
    QuickPickItemKind: { Separator: -1, Default: 0 },
    window: {
      activeTextEditor: undefined,
      tabGroups: { activeTabGroup: { activeTab: undefined } },
      createOutputChannel: () => ({
        appendLine: (line) => output.push(line),
        append: (text) => output.push(text),
        show: () => calls.push({ api: "output.show" }),
        dispose() {},
      }),
      showInformationMessage: message("showInformationMessage"),
      showWarningMessage: message("showWarningMessage"),
      showErrorMessage: message("showErrorMessage"),
      showQuickPick: async (items, opts = {}) => {
        const list = await items;
        calls.push({ api: "showQuickPick", items: list, options: opts });
        // VS Code calls onDidSelectItem when an item is highlighted, which happens while the user
        // moves through the list, before (and whether or not) anything is accepted.
        if (answers.highlightAll && opts.onDidSelectItem) for (const item of list) opts.onDidSelectItem(item);
        return answers.quickPick(list, opts);
      },
      showInputBox: async (opts = {}) => {
        calls.push({ api: "showInputBox", options: opts });
        return answers.inputBox(opts);
      },
      showTextDocument: async (target, opts) => {
        const document = target && target.uri ? target : await vscode.workspace.openTextDocument(target);
        const editor = { document, selection: undefined, revealRange: (range) => calls.push({ api: "revealRange", range }) };
        calls.push({ api: "showTextDocument", uri: document.uri, options: opts, editor });
        return editor;
      },
      createWebviewPanel: (viewType, title, column, opts) => {
        const received = new EventEmitter();
        const disposed = new EventEmitter();
        const panel = {
          viewType,
          title,
          column,
          options: opts,
          posted: [],
          webview: {
            html: "",
            cspSource: "vscode-webview://test",
            onDidReceiveMessage: received.event,
            postMessage: async (m) => {
              panel.posted.push(m);
              return true;
            },
          },
          onDidDispose: disposed.event,
          reveal: () => calls.push({ api: "panel.reveal" }),
          dispose: () => disposed.fire(),
          /** Test hook: a message from the page. */
          receive: (m) => received.fire(m),
        };
        panels.push(panel);
        return panel;
      },
    },
    workspace: {
      isTrusted: options.trusted ?? true,
      workspaceFolders: folders.length > 0 ? folders : undefined,
      textDocuments: documents,
      getWorkspaceFolder: (uri) =>
        [...folders]
          .sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)
          .find((f) => uri.fsPath === f.uri.fsPath || uri.fsPath.startsWith(f.uri.fsPath + path.sep)),
      openTextDocument: async (uri) => {
        const fs = require("fs");
        const text = uri.scheme === "file" ? fs.readFileSync(uri.fsPath, "utf8") : await providers.content.get(uri.scheme).provideTextDocumentContent(uri);
        return fakeDocument(uri, text);
      },
      applyEdit: async (edit) => {
        calls.push({ api: "applyEdit", edit });
        return true;
      },
      registerTextDocumentContentProvider: (scheme, provider) => {
        providers.content.set(scheme, provider);
        return { dispose() {} };
      },
      onDidOpenTextDocument: on("open"),
      onDidSaveTextDocument: on("save"),
      onDidCloseTextDocument: on("close"),
      onDidChangeTextDocument: on("change"),
      onDidGrantWorkspaceTrust: () => ({ dispose() {} }),
      createFileSystemWatcher: (pattern) => {
        const watcher = { pattern, onDidChange: () => ({ dispose() {} }), onDidCreate: () => ({ dispose() {} }), onDidDelete: () => ({ dispose() {} }), dispose() {} };
        watchers.push(watcher);
        return watcher;
      },
    },
    languages: {
      createDiagnosticCollection: (name) => {
        const map = new Map();
        const collection = {
          name,
          map,
          set: (uri, list) => map.set(uri.fsPath, list),
          delete: (uri) => map.delete(uri.fsPath),
          get: (uri) => map.get(uri.fsPath),
          clear: () => map.clear(),
          dispose() {},
        };
        collections.push(collection);
        return collection;
      },
      registerCodeActionsProvider: (selector, provider, metadata) => {
        providers.codeActions.push({ selector, provider, metadata });
        return { dispose() {} };
      },
    },
    commands: {
      registerCommand: (id, handler) => {
        commands.set(id, handler);
        return { dispose: () => commands.delete(id) };
      },
      executeCommand: async (id, ...args) => {
        calls.push({ api: "executeCommand", id, args });
        const handler = commands.get(id);
        return handler ? handler(...args) : undefined;
      },
    },
  };

  function fakeDocument(uri, text) {
    return {
      uri,
      fileName: uri.fsPath,
      getText: () => text,
      lineCount: text.split("\n").length,
      positionAt: (offset) => {
        const before = text.slice(0, offset).split("\n");
        return new Position(before.length - 1, before[before.length - 1].length);
      },
      lineAt: (line) => ({ text: text.split("\n")[line] ?? "" }),
      save: async () => {
        calls.push({ api: "document.save", uri });
        return true;
      },
    };
  }

  return { vscode, calls, answers, commands, output, listeners, collections, panels, providers, documents, watchers, fakeDocument, Uri };
}

/**
 * The library under test. By default the one in node_modules (the published version the extension
 * depends on). Set AWS_VIZ_LIBRARY to the folder of another build to run the same tests against it:
 *   AWS_VIZ_LIBRARY=/path/to/aws-viz yarn test
 */
const libraryPath = process.env.AWS_VIZ_LIBRARY ? path.resolve(process.env.AWS_VIZ_LIBRARY) : "@muazothman/aws-viz";

// `vscode` exists only inside VS Code: give the compiled extension the fake instead, and the library
// chosen above. This stays in place for the whole test process, because the library is loaded late.
let currentFake;
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "vscode" && currentFake) return currentFake;
  if (request === "@muazothman/aws-viz" && libraryPath !== request) return originalLoad.call(this, libraryPath, ...rest);
  return originalLoad.call(this, request, ...rest);
};

const out = path.join(__dirname, "..", "..", "out");

/** Loads a compiled module of the extension (out/<name>.js). */
function load(name) {
  return require(path.join(out, `${name}.js`));
}

/** The library as the extension sees it: `{ AWSViz, engine }`, where `engine` is undefined for 0.0.x. */
function library() {
  return load("engine").describeLibrary(require("@muazothman/aws-viz"));
}

/** Loads a fresh copy of the compiled extension with the fake in place of `vscode`, and activates it. */
function activateExtension(fake) {
  for (const key of Object.keys(require.cache)) if (key.startsWith(out + path.sep)) delete require.cache[key];
  currentFake = fake.vscode;
  const extension = load("extension");
  const context = { subscriptions: [], extensionUri: Uri.file(path.join(out, "..")) };
  extension.activate(context);
  return { extension, context };
}

/** Loads and activates a bundle of the extension, which has the library inside it. */
function activateBundle(fake, file) {
  delete require.cache[require.resolve(file)];
  currentFake = fake.vscode;
  const extension = require(file);
  const context = { subscriptions: [], extensionUri: Uri.file(path.dirname(path.dirname(file))) };
  extension.activate(context);
  return { extension, context };
}

module.exports = { createFakeVscode, activateExtension, activateBundle, load, library, libraryPath, Uri, Range, Position };
