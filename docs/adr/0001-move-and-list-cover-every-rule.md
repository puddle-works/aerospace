# 0001. move and list cover every rule on a workspace

## Status

Accepted (27 Dec 2026, Y854 R799-FIX a; Capture #799 acceptance). Version 2026.12.27.1.

## Context

Acceptance of 2026.11.30.2 on a real AeroSpace config found three gaps:

- `move` added the `alt-<to>` and `alt-shift-<to>` keys only while moving an app's rule, so a workspace with no plain `if.app-id` rule got no keys for the new workspace, even though its open windows moved there.
- `move` retargeted rules by app-id through `add`, which always edits an app's first rule. An app with two rules on the workspace had only the first moved, and an app whose first rule was on another workspace would have had that one moved instead.
- `list` skipped, without a word, every rule it couldn't tie to one app: rules matching `if.app-name-regex-substring`, and rules written as `if = 'test %{app-bundle-id} …'`.

## Decision

`move` reads each rule on `from` in file order and retargets each `if.app-id`-only rule in place, by its position in the file, not by app-id. With `bindings`, it adds the `to` keys once, whether or not any rule moved. A rule with other conditions, or with no app-id, stays on `from` with a warning naming its condition.

`list` keeps `assignments` as before and adds `unread`: every rule that moves windows to a workspace but names no `if.app-id`, with its condition as written. It logs a warning for each. No method edits these rules.

## Consequences

`move` never edits a rule on a workspace other than `from`, and moves every plain rule there. The `assignments` resource gains an `unread` list, and a `heading` and `rows` for the `list` recipe's answer. With apps assigned, the answer is the same as before. With none but rules it couldn't read, it says how many and lists their conditions, instead of "No apps are assigned to workspaces.", which stays the answer only when the config has no workspace rules at all (Y860 a). Moving a workspace with nothing on it still adds the destination's keys.
