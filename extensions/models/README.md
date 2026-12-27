# @puddleworks/aerospace

A swamp model that assigns macOS apps to [AeroSpace](https://github.com/nikitabobko/AeroSpace)
workspaces. It edits your `aerospace.toml` line by line, so your other
settings, comments and layout stay as they are.

## Install

```bash
swamp extension pull @puddleworks/aerospace
swamp model create @puddleworks/aerospace aerospace
```

The definition needs no arguments. `configPath` defaults to the file AeroSpace
loaded (`aerospace config --config-path`); `aerospace` names the CLI binary.

## Methods

```bash
swamp model method run aerospace list
swamp model method run aerospace add --input app=Podcasts --input workspace=P
swamp model method run aerospace add --input app=com.apple.podcasts --input workspace=P --input tile=false
swamp model method run aerospace remove --input app=Podcasts
swamp model method run aerospace remove --input app=Podcasts --input removeBindings=true
swamp model method run aerospace move --input from=A --input to=1
swamp model method run aerospace move --input from=A --input to=1 --input windows=false
```

- `list`: every `[[on-window-detected]]` rule that moves an app to a workspace.
  A rule that moves windows but names no `if.app-id`, such as one matching
  `if.app-name-regex-substring` or written as `if = 'test %{app-bundle-id} …'`,
  can't be tied to one app: `list` puts it under `unread` with its condition as
  written, and logs a warning for each, rather than skipping it.
- `add`: `app` is a name from `aerospace list-apps`, an installed app's name, or a
  bundle ID. Adds a rule running `['layout tiling','move-node-to-workspace <W>']`
  (`tile=false` drops the `layout tiling`), or retargets the app's existing rule.
  With `bindings` (default on), it also adds `alt-<w> = 'workspace <W>'` and
  `alt-shift-<w> = 'move-node-to-workspace <W>'` next to your existing ones,
  unless some key already runs that command. A key already bound to something
  else (say `alt-h = 'focus left'`) is never overwritten; you get a warning.
- `remove`: deletes the app's rule. `removeBindings=true` also deletes the two
  keys, unless another app is still assigned to that workspace. A key line
  that ends in a comment, such as `alt-b = 'workspace B'   # browser`, is
  deleted with its comment. Any other line still going to that workspace is
  left as it is, with a warning naming it: another key (say
  `cmd-alt-b = 'workspace B'`), a command with flags
  (`'move-node-to-workspace --focus-follows-window B'`), extra spaces or a tab,
  or a command on its own line inside a list. A workspace named only inside a
  longer command, such as an `exec-and-forget` script, isn't spotted. See
  [ADR 0002](../../docs/adr/0002-remove-takes-commented-keys-and-names-what-it-leaves.md).
- `move`: retargets every `if.app-id`-only rule on `from` to `to`, each one in
  place, so an app with two rules there has both moved and its rules on other
  workspaces are left alone. It adds the `to` keys when missing (`bindings`,
  default on), even when no rule moves, since its open windows still do. Rules
  with other conditions, or no app-id, stay on `from` with a warning each. With `windows` (default on) it then
  moves every window open on `from` to `to`, whether or not its app has a
  rule. Windows move only after AeroSpace has loaded the new config. The
  `from` keys stay.

Each change writes `<config>.bak`, writes the new file, checks it with
`aerospace reload-config --dry-run`, and then runs `aerospace reload-config`. A
config AeroSpace rejects is put back. Each run writes a `change` and an
`assignments` resource.

## Recipes

The extension ships one workflow per method, each tagged with a
`puddlerouterRecipe`, so the puddleworks recipe engine answers these turns
without an LLM (it is labelled `puddlerouter-recipe`). They need a definition
named `aerospace`.

| Turn | Runs |
|---|---|
| "show my aerospace assignments", "which apps go on which workspace?" | `list` |
| "put discord on D", "assign Slack to workspace S" | `add` |
| "remove discord from D", "unassign slack from its workspace" | `remove` |
| "move everything from A to 1" | `move` |

The `list` answer names each assigned app. With none assigned but rules the
extension can't read (see `list` above), it says how many there are and shows
each one's condition; "No apps are assigned to workspaces." means the config
has no workspace rules at all.

App names in a turn must be one word (or a bundle ID). The extension is
labelled `effects-write`, so the engine asks for a yes before any of these
runs, `list` included; to let `list` run at once, add
`'@puddleworks/aerospace list'` under `reads:` in your `puddlerouter.yaml`.
Each workflow can also be run by hand:

```bash
swamp workflow run @puddleworks/aerospace-add --input app=Podcasts --input workspace=P
```

## Limits

- Rules with conditions besides `if.app-id` (window title, workspace and so on)
  are listed but never edited. Rules with no `if.app-id` are listed under
  `unread` and never edited. See [ADR 0001](https://github.com/puddle-works/aerospace/blob/main/docs/adr/0001-move-and-list-cover-every-rule.md).
- Workspaces are one letter or digit.
- macOS only; needs the `aerospace` CLI.
