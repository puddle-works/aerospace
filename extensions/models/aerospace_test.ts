import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1";
import { join } from "jsr:@std/path@1";
import { parse } from "jsr:@std/yaml@1";
import { model } from "./aerospace.ts";

const CONFIG = `config-version = 2

[mode.main.binding]
    alt-s = 'workspace S'

    alt-shift-s = 'move-node-to-workspace S'

[[on-window-detected]]
    if.app-id = 'com.example.chat'
    run = ['layout tiling','move-node-to-workspace S']
`;

/**
 * A stand-in `aerospace` CLI: logs each call, reports the config path and two
 * running apps, and fails `reload-config --dry-run` while a `reject` file exists.
 */
async function setup() {
  const dir = await Deno.makeTempDir({ prefix: "aerospace-model-" });
  const config = join(dir, "aerospace.toml");
  const log = join(dir, "calls");
  await Deno.writeTextFile(config, CONFIG);
  const bin = join(dir, "aerospace");
  await Deno.writeTextFile(
    bin,
    `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in
  "config --config-path") echo '${config}' ;;
  "list-apps --json") echo '[{"app-bundle-id":"com.apple.podcasts","app-name":"Podcasts","app-pid":1},{"app-bundle-id":"com.example.chat","app-name":"Chat","app-pid":2}]' ;;
  "list-windows --workspace S --format %{window-id}") printf '11\\n12\\n' ;;
  "move-node-to-workspace --window-id 12 "*) echo 'no such window' >&2; exit 1 ;;
  "reload-config --dry-run --no-gui") if [ -f '${dir}/reject' ]; then echo 'Failed to parse' >&2; exit 1; fi ;;
esac
`,
  );
  await Deno.chmod(bin, 0o755);
  const written: Array<{ spec: string; name: string; data: Record<string, unknown> }> = [];
  const context = {
    globalArgs: { aerospace: bin },
    logger: { info() {}, warn() {} },
    writeResource(spec: string, name: string, data: Record<string, unknown>) {
      written.push({ spec, name, data });
      return Promise.resolve({ name, specName: spec });
    },
  };
  const calls = async () =>
    (await Deno.readTextFile(log).catch(() => "")).trim().split("\n");
  return { dir, config, context, written, calls };
}

Deno.test("add by app name: backs up, writes, validates, then reloads", async () => {
  const { config, context, written, calls } = await setup();
  await model.methods.add.execute({ app: "podcasts", workspace: "p" }, context);

  const text = await Deno.readTextFile(config);
  assertStringIncludes(text, "if.app-id = 'com.apple.podcasts'");
  assertStringIncludes(text, "alt-p = 'workspace P'");
  assertEquals(await Deno.readTextFile(`${config}.bak`), CONFIG);
  const c = (await calls()).filter((x) => x.startsWith("reload-config"));
  assertEquals(c, ["reload-config --dry-run --no-gui", "reload-config --no-gui"]);

  const change = written.find((w) => w.spec === "change")!.data;
  assertEquals([change.appId, change.workspace, change.changed], ["com.apple.podcasts", "P", true]);
  const list = written.find((w) => w.spec === "assignments")!.data;
  assertEquals(
    (list.assignments as Array<{ appName?: string; workspace: string }>).map((a) => `${a.workspace}=${a.appName}`),
    ["S=Chat", "P=Podcasts"],
  );
});

Deno.test("a config AeroSpace rejects is put back and nothing is reloaded", async () => {
  const { dir, config, context, calls } = await setup();
  await Deno.writeTextFile(join(dir, "reject"), "");
  const err = await assertRejects(() =>
    model.methods.add.execute({ app: "com.apple.podcasts", workspace: "P" }, context)
  );
  assertStringIncludes((err as Error).message, "Failed to parse");
  assertEquals(await Deno.readTextFile(config), CONFIG);
  assertEquals((await calls()).includes("reload-config --no-gui"), false);
});

Deno.test("an unchanged add neither writes nor reloads", async () => {
  const { config, context, calls } = await setup();
  await model.methods.add.execute({ app: "Chat", workspace: "S" }, context);
  assertEquals(await Deno.readTextFile(config), CONFIG);
  assertEquals((await calls()).some((c) => c.startsWith("reload-config")), false);
});

Deno.test("move retargets the rules, reloads, then moves the open windows", async () => {
  const { config, context, written, calls } = await setup();
  await model.methods.move.execute({ from: "s", to: "m" }, context);

  const text = await Deno.readTextFile(config);
  assertStringIncludes(text, "'move-node-to-workspace M']");
  assertStringIncludes(text, "alt-m = 'workspace M'");
  const c = (await calls()).filter((x) =>
    x.startsWith("reload-config") || x.startsWith("move-node")
  );
  // Windows move only after AeroSpace has accepted and loaded the new config.
  assertEquals(c, [
    "reload-config --dry-run --no-gui",
    "reload-config --no-gui",
    "move-node-to-workspace --window-id 11 M",
    "move-node-to-workspace --window-id 12 M",
  ]);
  const change = written.find((w) => w.spec === "change")!.data;
  assertEquals([change.from, change.workspace], ["S", "M"]);
  assertEquals(
    (change.changes as string[]).at(-1),
    "moved 1 open window(s) from workspace S to M",
  );
  assertStringIncludes((change.warnings as string[]).join(), "Window 12 did not move");
});

Deno.test("move does not touch windows when AeroSpace rejects the config", async () => {
  const { dir, config, context, calls } = await setup();
  await Deno.writeTextFile(join(dir, "reject"), "");
  await assertRejects(() => model.methods.move.execute({ from: "S", to: "M" }, context));
  assertEquals(await Deno.readTextFile(config), CONFIG);
  assertEquals((await calls()).some((x) => x.startsWith("move-node")), false);
});

Deno.test("#799 (iii): list writes rules with no app-id under unread and warns about each", async () => {
  const { config, context, written } = await setup();
  await Deno.writeTextFile(
    config,
    `${CONFIG}
[[on-window-detected]]
    if.app-name-regex-substring = 'Slack'
    run = 'move-node-to-workspace C'
`,
  );
  const warned: string[] = [];
  (context.logger as { warn: (m: string) => void }).warn = (m: string) => {
    warned.push(m);
  };
  await model.methods.list.execute({}, context);
  const data = written.at(-1)!.data;
  assertEquals((data.assignments as unknown[]).length, 1);
  assertEquals(data.unread, [
    { workspace: "C", condition: "if.app-name-regex-substring = 'Slack'" },
  ]);
  assertEquals(warned.length, 1);
  assertStringIncludes(warned[0], "if.app-name-regex-substring = 'Slack'");
});

/**
 * The list recipe's one-line answer for the data `list` wrote, rendered as
 * @puddleworks/recipes renders a pack recipe (its config.ts: `each` lines,
 * `empty` when there are none, then `template`).
 */
async function listAnswer(data: Record<string, unknown>): Promise<string> {
  const wf = parse(
    await Deno.readTextFile(
      new URL("../../workflows/workflow-aerospace-list.yaml", import.meta.url),
    ),
  ) as { tags: { puddlerouterRecipe: string } };
  const r = JSON.parse(wf.tags.puddlerouterRecipe) as {
    each: { path: string; line: string };
    template: string;
    empty?: string;
  };
  const fill = (t: string, d: Record<string, unknown>) =>
    t.replace(/\{([\w.]+)\}/g, (_w, k) => String(d[k] ?? ""));
  const items = (data[r.each.path] ?? []) as Record<string, unknown>[];
  if (items.length === 0 && r.empty !== undefined) return r.empty;
  const lines = items.map((i) => fill(r.each.line, i)).join("\n");
  return fill(r.template, { ...data, count: items.length, lines });
}

Deno.test("#799 L1: the list recipe says when rules couldn't be read, and keeps its other answers", async () => {
  const { config, context, written } = await setup();
  const answer = async (text: string) => {
    await Deno.writeTextFile(config, text);
    await model.methods.list.execute({}, context);
    return await listAnswer(written.at(-1)!.data);
  };
  assertEquals(await answer(CONFIG), "App assignments (1):\nS  Chat (com.example.chat)");
  const unreadOnly = `config-version = 2

[[on-window-detected]]
    if.app-name-regex-substring = 'Slack'
    run = 'move-node-to-workspace C'

[[on-window-detected]]
    if = 'test %{app-bundle-id} == com.example.mail'
    run = ['move-node-to-workspace M']
`;
  assertEquals(
    await answer(unreadOnly),
    "The config's 2 workspace rules couldn't be read, so no apps are listed:\n" +
      "C  if.app-name-regex-substring = 'Slack'\n" +
      "M  if = 'test %{app-bundle-id} == com.example.mail'",
  );
  assertEquals(
    await answer("config-version = 2\n"),
    "No apps are assigned to workspaces.",
  );
});

Deno.test("remove by name with bindings, then list", async () => {
  const { config, context, written } = await setup();
  await model.methods.remove.execute({ app: "chat", removeBindings: true }, context);
  const text = await Deno.readTextFile(config);
  assertEquals(text.includes("com.example.chat") || text.includes("workspace S"), false);

  await model.methods.list.execute({}, context);
  assertEquals((written.at(-1)!.data.assignments as unknown[]).length, 0);
});
