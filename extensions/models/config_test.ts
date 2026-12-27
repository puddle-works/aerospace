import { assertEquals, assertThrows } from "jsr:@std/assert@1";
import {
  addAssignment,
  listAssignments,
  moveWorkspace,
  normalizeWorkspace,
  removeAssignment,
  unreadRules,
} from "./config.ts";

// A hand-written-style config: an unusual binding (ctrl-alt-3), trailing
// whitespace, "workspace next" after the move group, a comment shared by two
// rules, and rules at the end of the file.
const FIXTURE = `# AeroSpace config
config-version = 2

[gaps]
    inner.horizontal = 8

[mode.main.binding]
    alt-h = 'focus left'
    alt-shift-h = 'move left'

    alt-1 = 'workspace 1'
    ctrl-alt-3 = 'workspace 3'
    alt-s = 'workspace S'
    alt-a = 'workspace A'   
    alt-c = 'workspace C'


    alt-shift-1 = 'move-node-to-workspace 1'
    alt-shift-3 = 'move-node-to-workspace 3'
    alt-shift-s = 'move-node-to-workspace S'
    alt-shift-c = 'move-node-to-workspace C'
    alt-tab = "workspace next"
    alt-shift-tab = "workspace prev"

    alt-q = 'close'

[mode.service.binding]
    esc = ['reload-config', 'mode main']

# Chat and Meet open floating, so tile them
[[on-window-detected]]
    if.app-id = 'com.example.chat'
    run = ['layout tiling','move-node-to-workspace S']

[[on-window-detected]]
    if.app-id = 'com.example.meet'
    run = ['layout tiling','move-node-to-workspace T']

# Notes lives on workspace C
[[on-window-detected]]
    if.app-id = 'com.apple.Notes'
    run = ['layout tiling','move-node-to-workspace C']
`;

const podcasts = {
  appId: "com.apple.podcasts",
  appName: "Podcasts",
  bindings: true,
  tile: true,
};

const lines = (t: string) => t.split("\n");

Deno.test("lists the rules in file order", () => {
  assertEquals(
    listAssignments(FIXTURE).map((a) => `${a.workspace}=${a.appId}`),
    [
      "S=com.example.chat",
      "T=com.example.meet",
      "C=com.apple.Notes",
    ],
  );
});

Deno.test("add appends a rule and both keys in the existing groups, touching nothing else", () => {
  const e = addAssignment(FIXTURE, { ...podcasts, workspace: "p" });
  const ls = lines(e.text);
  // Keys join their groups, not after alt-tab's "workspace next".
  assertEquals(ls[ls.indexOf("    alt-c = 'workspace C'") + 1], "    alt-p = 'workspace P'");
  assertEquals(
    ls[ls.indexOf("    alt-shift-c = 'move-node-to-workspace C'") + 1],
    "    alt-shift-p = 'move-node-to-workspace P'",
  );
  assertEquals(
    e.text.endsWith(
      "move-node-to-workspace C']\n\n# Podcasts lives on workspace P\n[[on-window-detected]]\n    if.app-id = 'com.apple.podcasts'\n    run = ['layout tiling','move-node-to-workspace P']\n",
    ),
    true,
  );
  assertEquals(ls.length, lines(FIXTURE).length + 7);
  assertEquals(listAssignments(e.text).at(-1), {
    appId: "com.apple.podcasts",
    workspace: "P",
    extraConditions: [],
  });
  assertEquals(e.warnings, []);
});

Deno.test("add then remove with bindings restores the file byte for byte", () => {
  const added = addAssignment(FIXTURE, { ...podcasts, workspace: "P" }).text;
  const removed = removeAssignment(added, {
    appId: "com.apple.podcasts",
    removeBindings: true,
  });
  assertEquals(removed.text, FIXTURE);
  assertEquals(removed.changes.length, 3);
});

Deno.test("keys are not added when another key already runs the command", () => {
  // workspace 3 is reached with ctrl-alt-3, so no alt-3 is added.
  const e = addAssignment(FIXTURE, { ...podcasts, workspace: "3" });
  assertEquals(e.changes, ["added rule moving com.apple.podcasts to workspace 3"]);
});

Deno.test("keys already used for something else are left alone, with a warning", () => {
  const e = addAssignment(FIXTURE, { ...podcasts, workspace: "H" });
  assertEquals(e.text.includes("'workspace H'"), false);
  assertEquals(e.text.match(/^\s*alt-h = /gm)?.length, 1);
  assertEquals(e.warnings.length, 2);
  assertEquals(e.warnings[0].startsWith("alt-h is already bound to"), true);
});

Deno.test("re-adding to the same workspace changes nothing", () => {
  const e = addAssignment(FIXTURE, {
    ...podcasts,
    appId: "com.apple.Notes",
    workspace: "c",
  });
  assertEquals(e.text, FIXTURE);
  assertEquals(e.changes, []);
});

Deno.test("re-adding to another workspace retargets the rule and its comment only", () => {
  const e = addAssignment(FIXTURE, {
    ...podcasts,
    appId: "com.apple.Notes",
    workspace: "A",
    bindings: false,
  });
  const diff = lines(e.text).filter((l, i) => l !== lines(FIXTURE)[i]);
  assertEquals(diff, [
    "# Notes lives on workspace A",
    "    run = ['layout tiling','move-node-to-workspace A']",
  ]);
});

Deno.test("remove keeps a comment that is not only about the removed rule", () => {
  const e = removeAssignment(FIXTURE, {
    appId: "com.example.chat",
    removeBindings: false,
  });
  // The shared comment now sits above Meet's rule, which it still describes.
  assertEquals(
    e.text.includes(
      "# Chat and Meet open floating, so tile them\n\n[[on-window-detected]]\n    if.app-id = 'com.example.meet'",
    ),
    true,
  );
  assertEquals(e.text.includes("com.example.chat"), false);
  assertEquals(e.text.includes("alt-s = 'workspace S'"), true);
  assertEquals(listAssignments(e.text).map((a) => a.workspace), ["T", "C"]);
});

Deno.test("remove drops the generated-style comment and leaves no stray blank lines", () => {
  const e = removeAssignment(FIXTURE, {
    appId: "com.apple.Notes",
    removeBindings: false,
  });
  assertEquals(
    e.text.endsWith("move-node-to-workspace T']\n"),
    true,
  );
});

Deno.test("remove keeps keys another app still uses", () => {
  const two = addAssignment(FIXTURE, { ...podcasts, workspace: "C" }).text;
  const e = removeAssignment(two, {
    appId: "com.apple.podcasts",
    removeBindings: true,
  });
  assertEquals(e.text.includes("alt-c = 'workspace C'"), true);
  assertEquals(e.warnings, [
    "Kept the workspace C bindings: com.apple.Notes still use it",
  ]);
});

Deno.test("removing an app that is not assigned is a no-op", () => {
  const e = removeAssignment(FIXTURE, { appId: "x.y", removeBindings: true });
  assertEquals(e.text, FIXTURE);
  assertEquals(e.changes, []);
});

Deno.test("multi-line runs, flags and extra conditions are read; extra-condition rules are not edited", () => {
  const text = `${FIXTURE}
[[on-window-detected]]
    if.app-id = 'com.google.Chrome'
    run = [
        "layout tiling",
        "move-node-to-workspace --focus-follows-window W",
    ]

[[on-window-detected]]
    if.app-id = 'com.apple.Safari'
    if.window-title-regex-substring = 'Private'
    run = 'move-node-to-workspace X'

[[on-window-detected]]
    if.app-id = 'com.apple.finder'
    run = 'layout floating'
`;
  assertEquals(listAssignments(text).slice(3), [
    { appId: "com.google.Chrome", workspace: "W", extraConditions: [] },
    {
      appId: "com.apple.Safari",
      workspace: "X",
      extraConditions: ["window-title-regex-substring"],
    },
  ]);
  const moved = addAssignment(text, {
    ...podcasts,
    appId: "com.google.Chrome",
    workspace: "V",
    bindings: false,
  });
  assertEquals(
    moved.text.includes('"move-node-to-workspace --focus-follows-window V",'),
    true,
  );
  assertThrows(() =>
    removeAssignment(text, { appId: "com.apple.Safari", removeBindings: false })
  );
  // Finder already has a rule that does not move it; appending would never fire.
  assertThrows(() =>
    addAssignment(text, { ...podcasts, appId: "com.apple.finder", workspace: "F" })
  );
});

Deno.test("move retargets every rule on a workspace and leaves the others", () => {
  const two = addAssignment(FIXTURE, { ...podcasts, workspace: "C" }).text;
  const text = `${two}
[[on-window-detected]]
    if.app-id = 'com.apple.Safari'
    if.window-title-regex-substring = 'Private'
    run = 'move-node-to-workspace C'
`;
  const e = moveWorkspace(text, { from: "c", to: "p", bindings: true });
  assertEquals(
    listAssignments(e.text).map((a) => `${a.workspace}=${a.appId}`),
    [
      "S=com.example.chat",
      "T=com.example.meet",
      "P=com.apple.Notes",
      "P=com.apple.podcasts",
      "C=com.apple.Safari",
    ],
  );
  assertEquals(e.text.includes("# Notes lives on workspace P"), true);
  // Keys for P are added once, next to the existing groups.
  assertEquals(e.text.match(/alt-p = 'workspace P'/g)?.length, 1);
  assertEquals(e.text.match(/alt-shift-p = 'move-node-to-workspace P'/g)?.length, 1);
  assertEquals(e.text.includes("alt-c = 'workspace C'"), true);
  assertEquals(e.warnings.length, 1);
  assertEquals(e.warnings[0].startsWith("Left com.apple.Safari's rule on C"), true);
  assertThrows(() => moveWorkspace(text, { from: "c", to: "C", bindings: true }));
});

// Rules this tool can't attribute to one app: matched by name, and the
// `if = 'test …'` form. Both move windows to a workspace.
const UNREAD = `
[[on-window-detected]]
    if.app-name-regex-substring = 'Slack'
    run = 'move-node-to-workspace C'

[[on-window-detected]]
    if = 'test %{app-bundle-id} == com.example.mail'
    run = ['move-node-to-workspace M']
`;

Deno.test("#799 (i): move adds the keys for the new workspace even with no plain rule on the old one", () => {
  // Nothing on Q at all, and on C only a rule with another condition.
  for (const from of ["q", "c"]) {
    const text = from === "c"
      ? FIXTURE.replace(
        "if.app-id = 'com.apple.Notes'",
        "if.app-id = 'com.apple.Notes'\n    if.window-title-regex-substring = 'x'",
      )
      : FIXTURE;
    const e = moveWorkspace(text, { from, to: "p", bindings: true });
    assertEquals(e.text.match(/alt-p = 'workspace P'/g)?.length, 1, from);
    assertEquals(
      e.text.match(/alt-shift-p = 'move-node-to-workspace P'/g)?.length,
      1,
      from,
    );
    const off = moveWorkspace(text, { from, to: "p", bindings: false });
    assertEquals(off.text.includes("alt-p ="), false, from);
  }
});

Deno.test("#799 (ii): move retargets every plain rule on the workspace, two for one app included", () => {
  const text = `${FIXTURE}
[[on-window-detected]]
    if.app-id = 'com.apple.Notes'
    run = 'move-node-to-workspace C'
`;
  // And the same app's first rule on another workspace must stay put.
  const elsewhere = text.replace(
    "run = ['layout tiling','move-node-to-workspace C']",
    "run = ['layout tiling','move-node-to-workspace D']",
  );
  const both = moveWorkspace(text, { from: "c", to: "p", bindings: false });
  assertEquals(
    listAssignments(both.text).filter((a) => a.appId === "com.apple.Notes")
      .map((a) => a.workspace),
    ["P", "P"],
  );
  assertEquals(both.changes.length, 2);
  const one = moveWorkspace(elsewhere, { from: "c", to: "p", bindings: false });
  assertEquals(
    listAssignments(one.text).filter((a) => a.appId === "com.apple.Notes")
      .map((a) => a.workspace),
    ["D", "P"],
  );
});

Deno.test("#799 (iii): rules not keyed by one app-id are reported, not skipped", () => {
  const text = FIXTURE + UNREAD;
  assertEquals(listAssignments(text).length, 3);
  assertEquals(unreadRules(text), [
    { workspace: "C", condition: "if.app-name-regex-substring = 'Slack'" },
    {
      workspace: "M",
      condition: "if = 'test %{app-bundle-id} == com.example.mail'",
    },
  ]);
  assertEquals(unreadRules(FIXTURE), []);
  // move leaves such a rule where it is, and says so.
  const e = moveWorkspace(text, { from: "c", to: "p", bindings: false });
  assertEquals(unreadRules(e.text)[0].workspace, "C");
  assertEquals(
    e.warnings.some((w) =>
      w.includes("if.app-name-regex-substring = 'Slack'") &&
      w.includes("on C")
    ),
    true,
  );
});

Deno.test("workspace must be one letter or digit", () => {
  assertEquals(normalizeWorkspace("p"), "P");
  assertThrows(() => normalizeWorkspace("PP"));
  assertThrows(() => normalizeWorkspace(""));
});

// #799 AC2 (Y873 a): acceptance found a key line with a trailing comment left
// behind, with no warning.
function withBKeys(alt: string, altShift: string): string {
  const added = addAssignment(FIXTURE, { ...podcasts, workspace: "B" }).text;
  return added
    .replace("    alt-b = 'workspace B'", alt)
    .replace("    alt-shift-b = 'move-node-to-workspace B'", altShift);
}

Deno.test("remove deletes key lines that end in a comment", () => {
  const text = withBKeys(
    "    alt-b = 'workspace B'   # browser",
    '    alt-shift-b = "move-node-to-workspace B" # send to browser',
  );
  const e = removeAssignment(text, {
    appId: "com.apple.podcasts",
    removeBindings: true,
  });
  assertEquals(e.text, FIXTURE);
  assertEquals(e.changes, [
    "removed rule moving com.apple.podcasts to workspace B",
    "removed binding alt-b = 'workspace B'   # browser",
    'removed binding alt-shift-b = "move-node-to-workspace B" # send to browser',
  ]);
  assertEquals(e.warnings, []);
});

Deno.test("remove warns about every key it leaves pointing at the workspace", () => {
  const text = withBKeys(
    "    alt-b = 'workspace B'\n    cmd-alt-b = 'workspace B' # spare",
    "    alt-shift-b = ['move-node-to-workspace B', 'workspace B']",
  );
  const e = removeAssignment(text, {
    appId: "com.apple.podcasts",
    removeBindings: true,
  });
  assertEquals(e.text.includes("alt-b = 'workspace B'\n"), false);
  assertEquals(e.text.includes("cmd-alt-b = 'workspace B' # spare"), true);
  assertEquals(
    e.text.includes(
      "alt-shift-b = ['move-node-to-workspace B', 'workspace B']",
    ),
    true,
  );
  assertEquals(e.warnings, [
    "Left cmd-alt-b = 'workspace B' # spare: it still goes to workspace B; remove it by hand",
    "Left alt-shift-b = ['move-node-to-workspace B', 'workspace B']: it still goes to workspace B; remove it by hand",
  ]);
});

Deno.test("remove does not warn about comments or other workspaces", () => {
  const text = withBKeys(
    "    alt-b = 'workspace B'\n    # alt-b = 'workspace B' (old)\n    alt-x = 'workspace BB'",
    "    alt-shift-b = 'move-node-to-workspace B'",
  );
  const e = removeAssignment(text, {
    appId: "com.apple.podcasts",
    removeBindings: true,
  });
  assertEquals(e.warnings, []);
  assertEquals(e.text.includes("# alt-b = 'workspace B' (old)"), true);
});

Deno.test("without removeBindings, keys are kept with no warning", () => {
  const text = withBKeys(
    "    alt-b = 'workspace B'   # browser",
    "    alt-shift-b = 'move-node-to-workspace B'",
  );
  const e = removeAssignment(text, {
    appId: "com.apple.podcasts",
    removeBindings: false,
  });
  assertEquals(e.text.includes("alt-b = 'workspace B'   # browser"), true);
  assertEquals(e.warnings, []);
});

Deno.test("remove warns about flagged, spaced and multi-line commands left on the workspace", () => {
  const text = withBKeys(
    "    alt-b = 'workspace B'\n    cmd-b = 'move-node-to-workspace --focus-follows-window B'\n    cmd-alt-b = 'workspace  B'\n    ctrl-b = 'workspace\tB'",
    "    alt-shift-b = 'move-node-to-workspace B'\n    ctrl-shift-b = [\n        'layout tiling',\n        \"move-node-to-workspace --focus-follows-window B\",\n    ]",
  );
  const e = removeAssignment(text, {
    appId: "com.apple.podcasts",
    removeBindings: true,
  });
  assertEquals(e.warnings, [
    "Left cmd-b = 'move-node-to-workspace --focus-follows-window B': it still goes to workspace B; remove it by hand",
    "Left cmd-alt-b = 'workspace  B': it still goes to workspace B; remove it by hand",
    "Left ctrl-b = 'workspace\tB': it still goes to workspace B; remove it by hand",
    'Left "move-node-to-workspace --focus-follows-window B",: it still goes to workspace B; remove it by hand',
  ]);
});

Deno.test("a key whose quotes don't match is not removed as a binding", () => {
  // The value is the string workspace B' # x: the ' and # are inside it.
  const text = withBKeys(
    "    alt-b = \"workspace B' # x\"",
    "    alt-shift-b = 'move-node-to-workspace B'",
  );
  const e = removeAssignment(text, {
    appId: "com.apple.podcasts",
    removeBindings: true,
  });
  assertEquals(e.text.includes(`alt-b = "workspace B' # x"`), true);
  assertEquals(e.changes.length, 2);
});
