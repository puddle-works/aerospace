/**
 * Line-level editing of an AeroSpace config (`aerospace.toml`) that assigns
 * apps to workspaces. The file is never re-serialised: edits insert or delete
 * whole lines, so every other setting, comment and blank line stays as it was.
 * The file is parsed as TOML only to read it reliably.
 *
 * An assignment is an `[[on-window-detected]]` rule whose only condition is
 * `if.app-id` and whose `run` contains one `move-node-to-workspace <W>`.
 *
 * @module
 */
import { parse } from "jsr:@std/toml@1.0.11";

/** One app → workspace rule found in the config. */
export interface Assignment {
  /** The rule's `if.app-id`. */
  appId: string;
  /** The workspace the rule moves the app's windows to. */
  workspace: string;
  /** Conditions besides `app-id`. Rules with any are listed but never edited. */
  extraConditions: string[];
}

/** The result of an edit: the new file text and what changed. */
export interface Edit {
  text: string;
  /** One line per change made, empty when the config already matched. */
  changes: string[];
  /** Things that were requested but deliberately not done. */
  warnings: string[];
}

/** A rule that moves windows to a workspace but isn't keyed by one app-id. */
export interface UnreadRule {
  workspace: string;
  /** The rule's condition as written, such as `if.app-name-regex-substring = 'Slack'`. */
  condition: string;
}

interface Rule {
  /** A table of conditions, or AeroSpace's `if = '…'` string form. */
  if?: Record<string, unknown> | string;
  run?: unknown;
}

interface Block {
  /** Line index of the `[[on-window-detected]]` header. */
  header: number;
  /** Line index of the rule's last key line. */
  end: number;
}

const RULES = "on-window-detected";
const BINDINGS = "mode.main.binding";
const MOVE = /^move-node-to-workspace(?:\s+--[\w-]+)*\s+(\S+)$/;
const GENERATED_COMMENT = /\blives on workspace \S+\s*$/i;

/** Upper-case a workspace letter (or digit), rejecting anything else. */
export function normalizeWorkspace(ws: string): string {
  if (!/^[A-Za-z0-9]$/.test(ws)) {
    throw new Error(
      `Workspace must be one letter or digit, got ${JSON.stringify(ws)}`,
    );
  }
  return ws.toUpperCase();
}

function commands(run: unknown): string[] {
  if (typeof run === "string") return [run.trim()];
  if (Array.isArray(run)) {
    return run.filter((c) => typeof c === "string").map((c) => c.trim());
  }
  return [];
}

function workspaceOf(run: unknown): string | undefined {
  for (const c of commands(run)) {
    const m = c.match(MOVE);
    if (m) return m[1];
  }
  return undefined;
}

/** The rule's conditions as a table; none for the `if = '…'` string form. */
function conditions(r: Rule): Record<string, unknown> {
  return typeof r.if === "object" && r.if !== null ? r.if : {};
}

function appIdOf(r: Rule): string | undefined {
  const id = conditions(r)["app-id"];
  return typeof id === "string" ? id : undefined;
}

function isSimple(r: Rule): boolean {
  return Object.keys(conditions(r)).length === 1 && appIdOf(r) !== undefined;
}

/** A rule's condition as written, for warnings and `unreadRules`. */
function conditionText(r: Rule): string {
  if (typeof r.if === "string") return `if = ${quote(r.if)}`;
  const parts = Object.entries(conditions(r)).map(([k, v]) =>
    `if.${k} = ${typeof v === "string" ? quote(v) : JSON.stringify(v)}`
  );
  return parts.length ? parts.join(", ") : "no if";
}

function headerOf(line: string): { name: string; array: boolean } | undefined {
  const m = line.match(/^\s*(\[\[?)\s*([^\[\]]+?)\s*\]\]?\s*(?:#.*)?$/);
  return m ? { name: m[2], array: m[1] === "[[" } : undefined;
}

const isBlankOrComment = (l: string) => /^\s*(#.*)?$/.test(l);
const isComment = (l: string) => /^\s*#/.test(l);

/** Where each `[[on-window-detected]]` rule sits, in file order. */
function ruleBlocks(ls: string[]): Block[] {
  const blocks: Block[] = [];
  for (let i = 0; i < ls.length; i++) {
    const h = headerOf(ls[i]);
    if (!h?.array || h.name !== RULES) continue;
    let j = i + 1;
    for (; j < ls.length; j++) {
      const next = headerOf(ls[j]);
      // `[on-window-detected.if]` sub-tables belong to the rule above them.
      if (next && !(!next.array && next.name.startsWith(`${RULES}.`))) break;
    }
    let end = j - 1;
    // Blank lines and comments before the next header belong to what follows.
    while (end > i && isBlankOrComment(ls[end])) end--;
    blocks.push({ header: i, end });
    i = end;
  }
  return blocks;
}

function section(ls: string[], name: string): Block | undefined {
  const start = ls.findIndex((l) => {
    const h = headerOf(l);
    return h && !h.array && h.name === name;
  });
  if (start < 0) return undefined;
  let end = start + 1;
  while (end < ls.length && !headerOf(ls[end])) end++;
  return { header: start, end: end - 1 };
}

function read(text: string) {
  const cfg = parse(text) as Record<string, unknown>;
  const rules = (cfg[RULES] ?? []) as Rule[];
  const ls = text.split("\n");
  const blocks = ruleBlocks(ls);
  if (blocks.length !== rules.length) {
    throw new Error(
      `Found ${rules.length} on-window-detected rules but could only locate ${blocks.length} in the text; the file layout is not one this tool can edit safely`,
    );
  }
  const mode = cfg.mode as Record<string, Record<string, unknown>> | undefined;
  const binding = (mode?.main?.binding ?? {}) as Record<string, unknown>;
  return { rules, ls, blocks, binding };
}

/** Every app → workspace rule in the config, in file order. */
export function listAssignments(text: string): Assignment[] {
  const out: Assignment[] = [];
  for (const r of read(text).rules) {
    const appId = appIdOf(r);
    const workspace = workspaceOf(r.run);
    if (appId === undefined || !workspace) continue;
    out.push({
      appId,
      workspace,
      extraConditions: Object.keys(conditions(r)).filter((k) => k !== "app-id"),
    });
  }
  return out;
}

/**
 * Every rule that moves windows to a workspace but has no `if.app-id`, such as
 * `if.app-name-regex-substring` or the `if = 'test …'` form. `listAssignments`
 * can't name an app for these, and no method edits them.
 */
export function unreadRules(text: string): UnreadRule[] {
  return read(text).rules.flatMap((r) => {
    const workspace = workspaceOf(r.run);
    return workspace && appIdOf(r) === undefined
      ? [{ workspace, condition: conditionText(r) }]
      : [];
  });
}

function quote(s: string): string {
  return s.includes("'") ? JSON.stringify(s) : `'${s}'`;
}

function indentOf(line: string | undefined, fallback = "    "): string {
  const m = line?.match(/^(\s+)\S/);
  return m ? m[1] : fallback;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches a binding line whose whole value is `<verb> <workspace>`. */
function bindingLine(verb: string, ws = "(?!(?:next|prev)\\b)[^\\s'\"]+") {
  return new RegExp(
    `^\\s*[\\w-]+\\s*=\\s*['"]${verb}\\s+${ws}['"]\\s*(?:#.*)?$`,
  );
}

function addBinding(
  ls: string[],
  binding: Record<string, unknown>,
  key: string,
  verb: string,
  ws: string,
  edit: Edit,
): void {
  const cmd = `${verb} ${ws}`;
  if (Object.values(binding).some((v) => commands(v).includes(cmd))) return;
  if (key in binding) {
    edit.warnings.push(
      `${key} is already bound to ${
        JSON.stringify(binding[key])
      }, so no key was added for '${cmd}'`,
    );
    return;
  }
  const sec = section(ls, BINDINGS);
  if (!sec) {
    edit.warnings.push(`No [${BINDINGS}] section, so ${key} was not added`);
    return;
  }
  // After the last existing binding of the same kind, so it joins its group.
  const sameKind = bindingLine(verb);
  let anchor = -1;
  for (let i = sec.header + 1; i <= sec.end; i++) {
    if (sameKind.test(ls[i])) anchor = i;
  }
  if (anchor < 0) {
    anchor = sec.end;
    while (anchor > sec.header && isBlankOrComment(ls[anchor])) anchor--;
  }
  const indent = indentOf(
    anchor > sec.header ? ls[anchor] : ls[sec.header + 1],
  );
  ls.splice(anchor + 1, 0, `${indent}${key} = ${quote(cmd)}`);
  edit.changes.push(`added binding ${key} = '${cmd}'`);
}

/** Point one rule's move at `ws` instead of `current`, with its "lives on workspace" comment. */
function retarget(
  ls: string[],
  { header, end }: Block,
  current: string,
  ws: string,
): void {
  const re = new RegExp(
    `(move-node-to-workspace(?:\\s+--[\\w-]+)*\\s+)${
      escapeRe(current)
    }(?=['"])`,
  );
  for (let i = header + 1; i <= end; i++) {
    ls[i] = ls[i].replace(re, `$1${ws}`);
  }
  if (header > 0 && GENERATED_COMMENT.test(ls[header - 1])) {
    ls[header - 1] = ls[header - 1].replace(/\S+(\s*)$/, `${ws}$1`);
  }
}

/**
 * Assign an app to a workspace: add (or retarget) its on-window-detected rule
 * and, when `bindings` is set, the `alt-<w>` / `alt-shift-<w>` keys for the
 * workspace unless some key already runs those commands.
 */
export function addAssignment(
  text: string,
  opts: {
    appId: string;
    appName: string;
    workspace: string;
    bindings: boolean;
    tile: boolean;
  },
): Edit {
  const ws = normalizeWorkspace(opts.workspace);
  const { rules, ls, blocks, binding } = read(text);
  const edit: Edit = { text, changes: [], warnings: [] };

  const idx = rules.findIndex((r) => isSimple(r) && appIdOf(r) === opts.appId);
  if (idx >= 0) {
    const current = workspaceOf(rules[idx].run);
    if (!current) {
      throw new Error(
        `${opts.appId} already has an on-window-detected rule that does not move it to a workspace; edit that rule by hand`,
      );
    }
    if (current !== ws) {
      retarget(ls, blocks[idx], current, ws);
      edit.changes.push(
        `moved ${opts.appId} from workspace ${current} to ${ws}`,
      );
    }
  } else {
    const last = blocks.at(-1);
    const indent = indentOf(last ? ls[last.header + 1] : undefined);
    const run = opts.tile
      ? `['layout tiling','move-node-to-workspace ${ws}']`
      : `['move-node-to-workspace ${ws}']`;
    const lines = [
      "",
      `# ${opts.appName} lives on workspace ${ws}`,
      `[[${RULES}]]`,
      `${indent}if.app-id = ${quote(opts.appId)}`,
      `${indent}run = ${run}`,
    ];
    // With the other rules, or at the end of the file (before its final newline).
    let at = last ? last.end + 1 : ls.length;
    if (!last) { while (at > 0 && ls[at - 1].trim() === "") at--; }
    ls.splice(at, 0, ...lines);
    edit.changes.push(`added rule moving ${opts.appId} to workspace ${ws}`);
  }

  if (opts.bindings) {
    const k = ws.toLowerCase();
    addBinding(ls, binding, `alt-${k}`, "workspace", ws, edit);
    addBinding(
      ls,
      binding,
      `alt-shift-${k}`,
      "move-node-to-workspace",
      ws,
      edit,
    );
  }
  edit.text = ls.join("\n");
  return edit;
}

/**
 * Move every app assigned to workspace `from` to workspace `to`: each
 * `if.app-id`-only rule on `from` is retargeted in place (with its "lives on
 * workspace" comment), however many there are for one app. With `bindings`,
 * the `alt-<to>` / `alt-shift-<to>` keys are added if missing, even when no
 * rule moves. Rules with other conditions, or no app-id, are left alone with a
 * warning.
 */
export function moveWorkspace(
  text: string,
  opts: { from: string; to: string; bindings: boolean },
): Edit {
  const from = normalizeWorkspace(opts.from);
  const to = normalizeWorkspace(opts.to);
  if (from === to) throw new Error(`from and to are both workspace ${from}`);
  const { rules, ls, blocks, binding } = read(text);
  const edit: Edit = { text, changes: [], warnings: [] };
  rules.forEach((r, i) => {
    if (workspaceOf(r.run) !== from) return;
    const appId = appIdOf(r);
    if (appId === undefined) {
      edit.warnings.push(
        `Left a rule on ${from} that names no app-id (${
          conditionText(r)
        }); edit it by hand`,
      );
    } else if (!isSimple(r)) {
      edit.warnings.push(
        `Left ${appId}'s rule on ${from}: it also checks ${
          Object.keys(conditions(r)).filter((k) => k !== "app-id").join(", ")
        }; edit it by hand`,
      );
    } else {
      retarget(ls, blocks[i], from, to);
      edit.changes.push(`moved ${appId} from workspace ${from} to ${to}`);
    }
  });
  if (opts.bindings) {
    const k = to.toLowerCase();
    addBinding(ls, binding, `alt-${k}`, "workspace", to, edit);
    addBinding(
      ls,
      binding,
      `alt-shift-${k}`,
      "move-node-to-workspace",
      to,
      edit,
    );
  }
  edit.text = ls.join("\n");
  return edit;
}

/**
 * Remove an app's assignment rule. With `removeBindings`, also remove the
 * `alt-<w> = 'workspace <W>'` and `alt-shift-<w> = 'move-node-to-workspace <W>'`
 * lines, unless another app is still assigned to that workspace.
 */
export function removeAssignment(
  text: string,
  opts: { appId: string; removeBindings: boolean },
): Edit {
  const { rules, ls, blocks } = read(text);
  const edit: Edit = { text, changes: [], warnings: [] };
  const idx = rules.findIndex((r) =>
    isSimple(r) && appIdOf(r) === opts.appId && workspaceOf(r.run)
  );
  if (idx < 0) {
    if (rules.some((r) => appIdOf(r) === opts.appId)) {
      throw new Error(
        `${opts.appId}'s on-window-detected rule has other conditions or no workspace move; edit it by hand`,
      );
    }
    return edit;
  }
  const ws = workspaceOf(rules[idx].run)!;
  const { header, end } = blocks[idx];
  let start = header;
  // A comment of the form "... lives on workspace X" describes only this rule.
  if (start > 0 && GENERATED_COMMENT.test(ls[start - 1])) {
    while (start > 0 && isComment(ls[start - 1])) start--;
  }
  if (start > 0 && ls[start - 1].trim() === "") start--;
  ls.splice(start, end - start + 1);
  edit.changes.push(`removed rule moving ${opts.appId} to workspace ${ws}`);

  if (opts.removeBindings) {
    const others = listAssignments(ls.join("\n")).filter((a) =>
      a.workspace === ws
    );
    if (others.length) {
      edit.warnings.push(
        `Kept the workspace ${ws} bindings: ${
          others.map((a) => a.appId).join(", ")
        } still use it`,
      );
    } else {
      const k = escapeRe(ws.toLowerCase());
      const w = escapeRe(ws);
      // A trailing "# comment" belongs to the line and goes with it (#799 AC2).
      const tail = `\\s*(?:#.*)?$`;
      const targets = [
        new RegExp(`^\\s*alt-${k}\\s*=\\s*(['"])workspace ${w}\\1${tail}`),
        new RegExp(
          `^\\s*alt-shift-${k}\\s*=\\s*(['"])move-node-to-workspace ${w}\\1${tail}`,
        ),
      ];
      for (const re of targets) {
        const sec = section(ls, BINDINGS);
        if (!sec) break;
        for (let i = sec.header + 1; i <= sec.end; i++) {
          if (re.test(ls[i])) {
            edit.changes.push(`removed binding ${ls[i].trim()}`);
            ls.splice(i, 1);
            break;
          }
        }
      }
      // Anything else still going to the workspace is left alone, and said:
      // other keys, flagged commands (--focus-follows-window), any spacing,
      // and commands on their own line inside a multi-line list.
      const still = new RegExp(
        `^(?!\\s*#).*?(['"])(?:move-node-to-)?workspace(?:\\s+--[\\w-]+)*\\s+${w}\\1`,
      );
      for (const line of ls) {
        if (still.test(line)) {
          edit.warnings.push(
            `Left ${line.trim()}: it still goes to workspace ${ws}; remove it by hand`,
          );
        }
      }
    }
  }
  edit.text = ls.join("\n");
  return edit;
}
