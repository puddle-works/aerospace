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
- `add`: `app` is a name from `aerospace list-apps`, an installed app's name, or a
  bundle ID. Adds a rule running `['layout tiling','move-node-to-workspace <W>']`
  (`tile=false` drops the `layout tiling`), or retargets the app's existing rule.
  With `bindings` (default on), it also adds `alt-<w> = 'workspace <W>'` and
  `alt-shift-<w> = 'move-node-to-workspace <W>'` next to your existing ones,
  unless some key already runs that command. A key already bound to something
  else (say `alt-h = 'focus left'`) is never overwritten; you get a warning.
- `remove`: deletes the app's rule. `removeBindings=true` also deletes the two
  keys, unless another app is still assigned to that workspace.
- `move`: retargets every app assigned to `from` to `to`, adding the `to` keys
  when missing (`bindings`, default on). With `windows` (default on) it then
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
  are listed but never edited.
- Workspaces are one letter or digit.
- macOS only; needs the `aerospace` CLI.
