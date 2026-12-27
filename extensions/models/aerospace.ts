/**
 * Assign macOS apps to AeroSpace workspaces. `add` writes an
 * `[[on-window-detected]]` rule (plus `alt-<w>` / `alt-shift-<w>` keys when
 * missing), `list` shows the assignments, `remove` deletes one, `move` moves
 * a whole workspace's apps (and open windows) to another. Every change
 * backs the config up, is checked with `aerospace reload-config --dry-run`,
 * and is then loaded with `aerospace reload-config`; a rejected config is put
 * back as it was.
 *
 * @module
 */
import { z } from "npm:zod@4";
import {
  addAssignment,
  type Edit,
  listAssignments,
  moveWorkspace,
  normalizeWorkspace,
  removeAssignment,
  unreadRules,
} from "./config.ts";

const GlobalArgsSchema = z.object({
  configPath: z.string().optional().describe(
    "AeroSpace config file. Default: the file AeroSpace loaded (`aerospace config --config-path`), else ~/.aerospace.toml",
  ),
  aerospace: z.string().default("aerospace").describe(
    "The aerospace command line client",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const AddArgs = z.object({
  app: z.string().min(1).describe(
    "App name as `aerospace list-apps` shows it (e.g. Podcasts), or its bundle ID",
  ),
  workspace: z.string().describe("Workspace letter (or digit), e.g. P"),
  bindings: z.boolean().default(true).describe(
    "Add alt-<w> (focus) and alt-shift-<w> (move window) keys if no key runs those commands yet",
  ),
  tile: z.boolean().default(true).describe(
    "Also run 'layout tiling' on new windows, for apps that open floating",
  ),
});

const RemoveArgs = z.object({
  app: z.string().min(1).describe("App name or bundle ID"),
  removeBindings: z.boolean().default(false).describe(
    "Also remove alt-<w> / alt-shift-<w> for the workspace if no other app is assigned to it",
  ),
});

const AssignmentsSchema = z.object({
  configPath: z.string(),
  assignments: z.array(z.object({
    appId: z.string(),
    appName: z.string().describe(
      "The running app's name, else the bundle ID",
    ),
    workspace: z.string(),
    extraConditions: z.array(z.string()),
  })),
  unread: z.array(z.object({
    workspace: z.string(),
    condition: z.string().describe("The rule's condition as written"),
  })).describe(
    "Rules that move windows to a workspace but name no app-id (such as if.app-name-regex-substring or if = 'test …'); listed here, never edited",
  ),
  heading: z.string().describe(
    "The list recipe's first line: the assignment count, or, with none, how many rules couldn't be read",
  ),
  rows: z.array(z.object({ text: z.string() })).describe(
    "The list recipe's lines: each assignment, or, with none, each rule that couldn't be read; empty when the config has neither",
  ),
  at: z.string(),
});

const MoveArgs = z.object({
  from: z.string().describe("Workspace to move apps and windows off, e.g. A"),
  to: z.string().describe("Workspace to move them to, e.g. 1"),
  bindings: z.boolean().default(true).describe(
    "Add alt-<to> / alt-shift-<to> keys if no key runs those commands yet",
  ),
  windows: z.boolean().default(true).describe(
    "Also move every window open on `from` now, not only the apps' rules",
  ),
});

const ChangeSchema = z.object({
  action: z.enum(["add", "remove", "move"]),
  appId: z.string().optional().describe("The app added or removed"),
  from: z.string().optional().describe("move: the workspace moved off"),
  workspace: z.string().optional(),
  configPath: z.string(),
  backupPath: z.string().optional(),
  changed: z.boolean(),
  changes: z.array(z.string()),
  summary: z.string().describe(
    "The changes and warnings as one line, for recipes and chat",
  ),
  warnings: z.array(z.string()),
  at: z.string(),
});

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function exec(cmd: string, args: string[]): Promise<ExecResult> {
  try {
    // swamp-quality-ignore deno-command: driving the aerospace CLI (and osascript to look up bundle IDs) is the purpose of this extension; arguments are passed as an array, never through a shell
    const out = await new Deno.Command(cmd, {
      args,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    const dec = new TextDecoder();
    return {
      code: out.code,
      stdout: dec.decode(out.stdout),
      stderr: dec.decode(out.stderr),
    };
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      return { code: 127, stdout: "", stderr: `${cmd}: command not found` };
    }
    throw e;
  }
}

function expandHome(p: string): string {
  const home = Deno.env.get("HOME") ?? "";
  return p === "~" || p.startsWith("~/") ? home + p.slice(1) : p;
}

async function exists(p: string): Promise<boolean> {
  try {
    await Deno.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function configPath(g: GlobalArgs): Promise<string> {
  if (g.configPath) return expandHome(g.configPath);
  const r = await exec(g.aerospace, ["config", "--config-path"]);
  if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  for (const p of ["~/.aerospace.toml", "~/.config/aerospace/aerospace.toml"]) {
    if (await exists(expandHome(p))) return expandHome(p);
  }
  throw new Error(
    "No AeroSpace config found; set configPath in the definition",
  );
}

interface RunningApp {
  "app-bundle-id": string;
  "app-name": string;
}

async function runningApps(g: GlobalArgs): Promise<RunningApp[]> {
  const r = await exec(g.aerospace, ["list-apps", "--json"]);
  if (r.code !== 0) return [];
  try {
    return JSON.parse(r.stdout) as RunningApp[];
  } catch {
    return [];
  }
}

const looksLikeBundleId = (s: string) =>
  /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(s);

/** Turn an app name or bundle ID into a bundle ID and a display name. */
async function resolveApp(
  app: string,
  g: GlobalArgs,
  known: string[] = [],
): Promise<{ appId: string; appName: string }> {
  const input = app.trim();
  const apps = await runningApps(g);
  const lower = input.toLowerCase();
  const knownId = known.find((id) => id.toLowerCase() === lower);
  if (knownId || looksLikeBundleId(input)) {
    const appId = knownId ?? input;
    const running = apps.find((a) => a["app-bundle-id"] === appId);
    return { appId, appName: running?.["app-name"] ?? appId };
  }
  const running = apps.find((a) => a["app-name"].toLowerCase() === lower);
  if (running) {
    return { appId: running["app-bundle-id"], appName: running["app-name"] };
  }
  // Installed but not running: ask Launch Services (this does not launch it).
  const r = await exec("osascript", [
    "-e",
    `id of application ${JSON.stringify(input)}`,
  ]);
  if (r.code === 0 && r.stdout.trim()) {
    return { appId: r.stdout.trim(), appName: input };
  }
  throw new Error(
    `No app named ${
      JSON.stringify(input)
    } is running or installed; pass its bundle ID (see \`aerospace list-apps\`)`,
  );
}

/** Back up, write, validate with AeroSpace, then reload; undo on rejection. */
async function commit(
  path: string,
  before: string,
  after: string,
  g: GlobalArgs,
): Promise<string> {
  listAssignments(after); // throws if the new text is not valid TOML
  const backupPath = `${path}.bak`;
  await Deno.writeTextFile(backupPath, before);
  await Deno.writeTextFile(path, after);
  const dry = await exec(g.aerospace, [
    "reload-config",
    "--dry-run",
    "--no-gui",
  ]);
  if (dry.code !== 0) {
    await Deno.writeTextFile(path, before);
    throw new Error(
      `AeroSpace rejected the new config, so the previous one was put back:\n${
        (dry.stderr || dry.stdout).trim()
      }`,
    );
  }
  const reload = await exec(g.aerospace, ["reload-config", "--no-gui"]);
  if (reload.code !== 0) {
    await Deno.writeTextFile(path, before);
    await exec(g.aerospace, ["reload-config", "--no-gui"]);
    throw new Error(
      `aerospace reload-config failed, so the previous config was put back:\n${
        (reload.stderr || reload.stdout).trim()
      }`,
    );
  }
  return backupPath;
}

// deno-lint-ignore no-explicit-any
type Context = any;

async function writeAssignments(
  context: Context,
  g: GlobalArgs,
  path: string,
  text: string,
) {
  const names = new Map(
    (await runningApps(g)).map((a) => [a["app-bundle-id"], a["app-name"]]),
  );
  const assignments = listAssignments(text).map((a) => ({
    ...a,
    appName: names.get(a.appId) ?? a.appId,
  }));
  for (const a of assignments) {
    context.logger.info(
      `${a.workspace}  ${a.appName} (${a.appId})${
        a.extraConditions.length
          ? ` [also if: ${a.extraConditions.join(", ")}]`
          : ""
      }`,
    );
  }
  const unread = unreadRules(text);
  for (const u of unread) {
    context.logger.warn(
      `${u.workspace}  a rule this tool can't read, so it isn't listed above: ${u.condition}`,
    );
  }
  const n = unread.length;
  const { heading, rows } = assignments.length
    ? {
      heading: `App assignments (${assignments.length}):`,
      rows: assignments.map((a) => ({
        text: `${a.workspace}  ${a.appName} (${a.appId})`,
      })),
    }
    : {
      heading: `The config's ${n} workspace ${
        n === 1 ? "rule" : "rules"
      } couldn't be read, so no apps are listed:`,
      rows: unread.map((u) => ({ text: `${u.workspace}  ${u.condition}` })),
    };
  return await context.writeResource("assignments", "current", {
    configPath: path,
    assignments,
    unread,
    heading,
    rows,
    at: new Date().toISOString(),
  });
}

function summarize(changed: boolean, e: Edit): string {
  const done = e.changes.length
    ? e.changes.join("; ") + (changed ? "; AeroSpace reloaded" : "")
    : "Nothing to change";
  return [done, ...e.warnings.map((w) => `Warning: ${w}`)].join(". ") + ".";
}

async function change(
  action: "add" | "remove" | "move",
  context: Context,
  edit: (text: string, g: GlobalArgs) => Promise<
    Edit & {
      appId?: string;
      from?: string;
      workspace?: string;
    }
  >,
  /** Runs once the new config is loaded; records what it does in `e`. */
  afterReload?: (g: GlobalArgs, e: Edit) => Promise<void>,
) {
  const g = GlobalArgsSchema.parse(context.globalArgs);
  const path = await configPath(g);
  const before = await Deno.readTextFile(path);
  const e = await edit(before, g);
  const changed = e.text !== before;
  const backupPath = changed
    ? await commit(path, before, e.text, g)
    : undefined;
  await afterReload?.(g, e);
  for (const c of e.changes) context.logger.info(c);
  for (const w of e.warnings) context.logger.warn(w);
  if (!changed) context.logger.info(`No change: ${path} already matches`);
  else {context.logger.info(
      `Reloaded AeroSpace; previous config in ${backupPath}`,
    );}
  const handle = await context.writeResource("change", action, {
    action,
    ...(e.appId ? { appId: e.appId } : {}),
    ...(e.from ? { from: e.from } : {}),
    ...(e.workspace ? { workspace: e.workspace } : {}),
    configPath: path,
    ...(backupPath ? { backupPath } : {}),
    changed,
    changes: e.changes,
    warnings: e.warnings,
    summary: summarize(changed, e),
    at: new Date().toISOString(),
  });
  return {
    dataHandles: [handle, await writeAssignments(context, g, path, e.text)],
  };
}

/**
 * Model definition for `@puddleworks/aerospace`: assign apps to AeroSpace
 * workspaces with `add`, see them with `list`, delete one with `remove`,
 * move a whole workspace with `move`.
 */
export const model = {
  type: "@puddleworks/aerospace",
  version: "2026.11.27.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    assignments: {
      description: "The app → workspace rules in the config after a run",
      schema: AssignmentsSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
    change: {
      description: "What an add or remove changed in the config",
      schema: ChangeSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
  },
  methods: {
    list: {
      description: "Show which app is assigned to which workspace",
      arguments: z.object({}),
      execute: async (_args: unknown, context: Context) => {
        const g = GlobalArgsSchema.parse(context.globalArgs);
        const path = await configPath(g);
        const text = await Deno.readTextFile(path);
        return {
          dataHandles: [await writeAssignments(context, g, path, text)],
        };
      },
    },
    add: {
      description:
        "Assign an app to a workspace (rule plus missing alt-<w> / alt-shift-<w> keys), then validate and reload",
      arguments: AddArgs,
      execute: (args: z.input<typeof AddArgs>, context: Context) => {
        const a = AddArgs.parse(args);
        const workspace = normalizeWorkspace(a.workspace);
        return change("add", context, async (text, g) => {
          const known = listAssignments(text).map((x) => x.appId);
          const app = await resolveApp(a.app, g, known);
          return {
            ...addAssignment(text, { ...app, ...a, workspace }),
            appId: app.appId,
            workspace,
          };
        });
      },
    },
    remove: {
      description:
        "Delete an app's workspace assignment, then validate and reload",
      arguments: RemoveArgs,
      execute: (args: z.input<typeof RemoveArgs>, context: Context) => {
        const a = RemoveArgs.parse(args);
        return change("remove", context, async (text, g) => {
          const current = listAssignments(text);
          const app = await resolveApp(a.app, g, current.map((x) => x.appId));
          const workspace = current.find((x) => x.appId === app.appId)
            ?.workspace;
          const e = removeAssignment(text, {
            appId: app.appId,
            removeBindings: a.removeBindings,
          });
          if (!e.changes.length) {
            e.warnings.push(`${app.appId} is not assigned to a workspace`);
          }
          return { ...e, appId: app.appId, workspace };
        });
      },
    },
    move: {
      description:
        "Move every app assigned to one workspace (and, by default, every window open on it) to another, then validate and reload",
      arguments: MoveArgs,
      execute: (args: z.input<typeof MoveArgs>, context: Context) => {
        const a = MoveArgs.parse(args);
        const from = normalizeWorkspace(a.from);
        const to = normalizeWorkspace(a.to);
        return change(
          "move",
          context,
          (text) => {
            const e = moveWorkspace(text, { from, to, bindings: a.bindings });
            if (
              !e.changes.some((c) => c.startsWith("moved ")) && !a.windows
            ) {
              e.warnings.push(`No app is assigned to workspace ${from}`);
            }
            return Promise.resolve({ ...e, from, workspace: to });
          },
          async (g, e) => {
            if (!a.windows) return;
            const ids = await exec(g.aerospace, [
              "list-windows",
              "--workspace",
              from,
              "--format",
              "%{window-id}",
            ]);
            if (ids.code !== 0) {
              e.warnings.push(
                `Could not list windows on ${from}: ${ids.stderr.trim()}`,
              );
              return;
            }
            const list = ids.stdout.split("\n").map((s) => s.trim()).filter(
              Boolean,
            );
            let moved = 0;
            for (const id of list) {
              const r = await exec(g.aerospace, [
                "move-node-to-workspace",
                "--window-id",
                id,
                to,
              ]);
              if (r.code === 0) moved++;
              else {
                e.warnings.push(
                  `Window ${id} did not move: ${r.stderr.trim()}`,
                );
              }
            }
            e.changes.push(
              `moved ${moved} open window(s) from workspace ${from} to ${to}`,
            );
          },
        );
      },
    },
  },
};
