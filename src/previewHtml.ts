/** The page of the preview. Plain functions: text in, HTML out. */
import type { AppModel, EngineDiagnostic } from "./engine";

export function escapeHtml(value: unknown): string {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Prepares SVG from the engine for the page. The page's policy already stops scripts and remote
 * content; this removes what could never run anyway and lets the SVG's own style sheet load.
 */
export function prepareSvg(svg: string, nonce: string): string {
  return svg
    .replace(/<\?xml[^>]*\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/>/gi, "")
    .replace(/<style\b(?![^>]*\bnonce=)/gi, `<style nonce="${nonce}"`);
}

/** What the preview shows when the engine has no renderer: the model as tables. */
export function summaryHtml(model: AppModel): string {
  const byId = new Map(model.resources.map((r) => [r.id, r]));
  const name = (id: string) => byId.get(id)?.label ?? id;
  const resources = model.resources
    .map((r) => `<tr data-resource-id="${escapeHtml(r.id)}" tabindex="0"><td>${escapeHtml(r.label)}</td><td>${escapeHtml(r.kind)}</td><td>${escapeHtml(r.logicalId)}</td></tr>`)
    .join("");
  const connections = model.connections
    .map((c) => `<tr><td>${escapeHtml(name(c.from))}</td><td>${escapeHtml(c.intent)}</td><td>${escapeHtml(name(c.to))}</td><td>${escapeHtml(c.label)}</td></tr>`)
    .join("");
  return [
    `<p class="note">This version of the aws-viz library cannot draw the diagram, so the preview lists what it read.</p>`,
    `<h2>Resources (${model.resources.length})</h2>`,
    model.resources.length > 0 ? `<table><thead><tr><th>Label</th><th>Kind</th><th>Name in the template</th></tr></thead><tbody>${resources}</tbody></table>` : `<p>None.</p>`,
    `<h2>Connections (${model.connections.length})</h2>`,
    model.connections.length > 0 ? `<table><thead><tr><th>From</th><th>Does</th><th>To</th><th>Label</th></tr></thead><tbody>${connections}</tbody></table>` : `<p>None.</p>`,
  ].join("\n");
}

export function diagnosticsHtml(diagnostics: EngineDiagnostic[]): string {
  if (diagnostics.length === 0) return "";
  const rows = diagnostics
    .map((d) => {
      const target = d.shapes[0]?.cellId;
      return `<li class="${escapeHtml(d.severity)}"${target !== undefined ? ` data-cell-id="${escapeHtml(target)}"` : ""}><strong>${escapeHtml(d.code)}</strong> ${escapeHtml(d.message)}${d.hint ? `<br><span class="hint">${escapeHtml(d.hint)}</span>` : ""}</li>`;
    })
    .join("");
  return `<h2>Problems (${diagnostics.length})</h2><ul class="problems">${rows}</ul>`;
}

export interface PreviewPage {
  title: string;
  nonce: string;
  /** SVG from the engine's renderer, or undefined to show the summary. */
  svg?: string;
  model?: AppModel;
  diagnostics: EngineDiagnostic[];
  /** Shown instead of the diagram when it could not be read. */
  error?: string;
  /** ID of the resource to mark. */
  highlight?: string;
}

const STYLE = `
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 16px 16px; }
h1 { font-size: 1.2em; font-weight: 600; }
h2 { font-size: 1em; font-weight: 600; margin-top: 1.4em; }
.diagram { overflow: auto; background: #fff; border: 1px solid var(--vscode-panel-border); padding: 8px; }
.diagram svg { max-width: 100%; height: auto; }
[data-resource-id] { cursor: pointer; }
[data-resource-id].selected { outline: 2px solid var(--vscode-focusBorder); outline-offset: 2px; }
tr[data-resource-id]:hover { background: var(--vscode-list-hoverBackground); }
table { border-collapse: collapse; }
th, td { text-align: left; padding: 3px 12px 3px 0; border-bottom: 1px solid var(--vscode-panel-border); }
ul.problems { list-style: none; padding: 0; }
ul.problems li { padding: 4px 0 4px 10px; border-left: 3px solid var(--vscode-editorInfo-foreground); margin-bottom: 4px; }
ul.problems li.error { border-left-color: var(--vscode-editorError-foreground); }
ul.problems li.warning { border-left-color: var(--vscode-editorWarning-foreground); }
.hint, .note { color: var(--vscode-descriptionForeground); }
.failure { color: var(--vscode-errorForeground); white-space: pre-wrap; }
`;

// Runs in the page. It sends the ID of a clicked resource to the extension and marks the resource
// the extension names. It never inserts text as HTML.
const SCRIPT = `
(function () {
  const api = acquireVsCodeApi();
  function select(id) {
    let first;
    document.querySelectorAll("[data-resource-id]").forEach(function (el) {
      const on = id !== undefined && el.getAttribute("data-resource-id") === id;
      el.classList.toggle("selected", on);
      if (on && !first) first = el;
    });
    if (first && first.scrollIntoView) first.scrollIntoView({ block: "center", inline: "center" });
  }
  function resourceOf(target) {
    const el = target && target.closest ? target.closest("[data-resource-id]") : null;
    return el ? el.getAttribute("data-resource-id") : undefined;
  }
  document.addEventListener("click", function (event) {
    const id = resourceOf(event.target);
    if (id) { select(id); api.postMessage({ type: "select", id: id }); }
  });
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Enter") return;
    const id = resourceOf(event.target);
    if (id) { select(id); api.postMessage({ type: "select", id: id }); }
  });
  window.addEventListener("message", function (event) {
    const message = event.data;
    if (message && message.type === "highlight") select(typeof message.id === "string" ? message.id : undefined);
  });
  const initial = document.body.getAttribute("data-highlight");
  if (initial) select(initial);
})();
`;

/** No remote content, no inline handlers, and only the style sheet and script with this page's nonce. */
export function contentSecurityPolicy(nonce: string): string {
  return `default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`;
}

export function previewHtml(page: PreviewPage): string {
  const nonce = page.nonce;
  let body: string;
  if (page.error !== undefined) body = `<p class="failure">${escapeHtml(page.error)}</p>`;
  else if (page.svg !== undefined) body = `<div class="diagram">${prepareSvg(page.svg, nonce)}</div>`;
  else if (page.model) body = summaryHtml(page.model);
  else body = "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(nonce)}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(page.title)}</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body${page.highlight !== undefined ? ` data-highlight="${escapeHtml(page.highlight)}"` : ""}>
<h1>${escapeHtml(page.title)}</h1>
${body}
${diagnosticsHtml(page.diagnostics)}
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
}
