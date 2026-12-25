/** Moving between the diagram, the template and the handlers. */
import * as fs from "fs";
import * as path from "path";
import type { LockResource } from "./engine";
import { LOCK_FILE, toPosix } from "./project";

/** The line (from 0) where a resource starts in a SAM template, or undefined. */
export function lineOfLogicalId(template: string, logicalId: string): number | undefined {
  const lines = template.split(/\r?\n/);
  const start = lines.findIndex((l) => /^Resources:\s*(#.*)?$/.test(l));
  if (start < 0) return undefined;
  let indent: number | undefined;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const depth = line.length - line.trimStart().length;
    if (depth === 0) return undefined; // the next top-level section
    indent ??= depth;
    if (depth !== indent) continue;
    const key = /^\s+(?:"([^"]+)"|'([^']+)'|([^\s:#]+))\s*:/.exec(line);
    if (key && (key[1] ?? key[2] ?? key[3]) === logicalId) return i;
  }
  return undefined;
}

/** The logical ID of the resource that a line of a SAM template belongs to, or undefined. */
export function logicalIdAtLine(template: string, line: number): string | undefined {
  const lines = template.split(/\r?\n/);
  const start = lines.findIndex((l) => /^Resources:\s*(#.*)?$/.test(l));
  if (start < 0 || line <= start) return undefined;
  let indent: number | undefined;
  let current: string | undefined;
  for (let i = start + 1; i < lines.length && i <= line; i++) {
    const text = lines[i];
    if (text.trim() === "" || text.trim().startsWith("#")) continue;
    const depth = text.length - text.trimStart().length;
    if (depth === 0) return undefined;
    indent ??= depth;
    if (depth !== indent) continue;
    const key = /^\s+(?:"([^"]+)"|'([^']+)'|([^\s:#]+))\s*:/.exec(text);
    current = key ? key[1] ?? key[2] ?? key[3] : undefined;
  }
  return current;
}

/** The file to open for a function: its handler, not the generated or test files beside it. */
export function handlerFile(root: string, resource: LockResource): string | undefined {
  if (!resource.handlerDir) return undefined;
  const dir = path.join(root, resource.handlerDir);
  const candidates = [`${resource.logicalId}.ts`, "handler.py", `${resource.logicalId}.js`, `${resource.logicalId}.mjs`, "index.ts", "index.js", "app.py"];
  for (const name of candidates) {
    if (fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  try {
    const other = fs
      .readdirSync(dir)
      .sort()
      .find((f) => /\.(ts|js|mjs|py)$/.test(f) && !/(\.test\.|^test_|generated)/.test(f));
    return other ? path.join(dir, other) : undefined;
  } catch {
    return undefined;
  }
}

export interface LockInfo {
  root: string;
  diagrams: string[];
  resources: Record<string, LockResource>;
}

/** Reads the lock file of the nearest project at or above `start`. */
export function findLock(start: string): LockInfo | undefined {
  let dir = start;
  for (;;) {
    const file = path.join(dir, LOCK_FILE);
    if (fs.existsSync(file)) {
      try {
        const lock = JSON.parse(fs.readFileSync(file, "utf8")) as { diagrams?: unknown; resources?: unknown };
        return {
          root: dir,
          diagrams: Array.isArray(lock.diagrams) ? lock.diagrams.filter((d): d is string => typeof d === "string") : [],
          resources: lock.resources && typeof lock.resources === "object" ? (lock.resources as Record<string, LockResource>) : {},
        };
      } catch {
        return undefined;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * The resource a place in the code belongs to: the function whose handler folder holds the file, or
 * the resource of the template that the line is in. Returns the aws-viz ID of the resource.
 */
export function resourceAt(lock: LockInfo, file: string, text: string, line: number, templateName = "template.yaml"): string | undefined {
  const relative = toPosix(path.relative(lock.root, file));
  const entries = Object.entries(lock.resources);
  if (relative === templateName || /^template\.ya?ml$/.test(relative)) {
    const logicalId = logicalIdAtLine(text, line);
    return entries.find(([, r]) => r.logicalId === logicalId)?.[0];
  }
  return entries.find(([, r]) => r.handlerDir !== undefined && (relative === r.handlerDir || relative.startsWith(`${r.handlerDir}/`)))?.[0];
}
