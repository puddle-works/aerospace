/**
 * The recipe workflows under workflows/: each carries a `puddlerouterRecipe`
 * tag the puddleworks recipe engine can compile (one model_method step fed by
 * the recipe's captures), and each pattern matches its phrasings, as a whole
 * turn, and nothing else.
 */
import { assert, assertEquals } from "jsr:@std/assert@1";
import { parse } from "jsr:@std/yaml@1";

interface Step {
  task: {
    type: string;
    modelIdOrName: string;
    methodName: string;
    inputs?: Record<string, string>;
  };
}
interface Workflow {
  name: string;
  tags: Record<string, string>;
  inputs?: { properties: Record<string, unknown> };
  jobs: Array<{ steps: Step[] }>;
}
interface Recipe {
  id: string;
  extension: string;
  pattern: string;
  inputs: Record<string, { capture: number; as: string }>;
  template: string;
}

const DIR = new URL("../../workflows/", import.meta.url);
const WORD = /^[\w.-]{1,64}$/; // the engine's `word` shape

async function recipes(): Promise<Array<[Workflow, Recipe]>> {
  const out: Array<[Workflow, Recipe]> = [];
  for await (const e of Deno.readDir(DIR)) {
    if (!e.name.startsWith("workflow-aerospace-")) continue;
    const wf = parse(await Deno.readTextFile(new URL(e.name, DIR))) as Workflow;
    out.push([wf, JSON.parse(wf.tags.puddlerouterRecipe) as Recipe]);
  }
  return out;
}

/** The recipe a turn reaches and its inputs, as the engine would build them. */
async function route(text: string) {
  for (const [wf, r] of await recipes()) {
    const m = text.trim().match(new RegExp(`^(?:${r.pattern})$`, "i"));
    if (!m) continue;
    const inputs: Record<string, string> = {};
    for (const [name, { capture }] of Object.entries(r.inputs)) {
      inputs[name] = m[capture];
    }
    return { method: wf.jobs[0].steps[0].task.methodName, inputs };
  }
  return undefined;
}

Deno.test("every recipe workflow compiles for the recipe engine", async () => {
  const all = await recipes();
  assertEquals(all.map(([, r]) => r.id).sort(), [
    "aerospace-add",
    "aerospace-list",
    "aerospace-move",
    "aerospace-remove",
  ]);
  for (const [wf, r] of all) {
    assert(wf.tags.maxReruns && wf.tags.maxWallClock, `${wf.name}: limits`);
    assertEquals(r.extension, "@puddleworks/aerospace");
    const steps = wf.jobs.flatMap((j) => j.steps);
    assertEquals(steps.length, 1, `${wf.name}: one step`);
    assertEquals(steps[0].task.type, "model_method");
    assertEquals(steps[0].task.modelIdOrName, "aerospace");
    const fed = Object.entries(steps[0].task.inputs ?? {});
    assertEquals(fed.length, Object.keys(r.inputs).length, `${wf.name}`);
    for (const [name, value] of fed) {
      assertEquals(value, `\${{ inputs.${name} }}`, `${wf.name}: ${name}`);
      assertEquals(r.inputs[name]?.as, "word", `${wf.name}: ${name}`);
      assert(wf.inputs?.properties[name], `${wf.name}: input ${name}`);
    }
  }
});

Deno.test("phrasings reach the right method with word-shaped inputs", async () => {
  const cases: Array<[string, string, Record<string, string>]> = [
    ["show my aerospace assignments", "list", {}],
    ["which apps go on which workspace?", "list", {}],
    ["put discord on D", "add", { app: "discord", workspace: "D" }],
    ["Assign Slack to workspace S", "add", { app: "Slack", workspace: "S" }],
    ["send com.apple.Notes to n.", "add", { app: "com.apple.Notes", workspace: "n" }],
    ["remove discord from D", "remove", { app: "discord" }],
    ["unassign slack from its workspace", "remove", { app: "slack" }],
    ["move everything from A to 1", "move", { from: "A", to: "1" }],
    ["move all windows off workspace A onto 1", "move", { from: "A", to: "1" }],
  ];
  for (const [text, method, inputs] of cases) {
    const got = await route(text);
    assertEquals(got, { method, inputs }, text);
    for (const v of Object.values(inputs)) assert(WORD.test(v), text);
  }
});

Deno.test("other turns are left alone", async () => {
  for (
    const text of [
      "put everything on 1", // not one app; must not add an app named everything
      "put google chrome on G", // two words: not a word-shaped capture
      "move everything to 1",
      "put the kettle on",
      "fix the workspace bug",
      "remove the test from the list",
      "show me the aerospace config file",
    ]
  ) {
    assertEquals(await route(text), undefined, text);
  }
});
