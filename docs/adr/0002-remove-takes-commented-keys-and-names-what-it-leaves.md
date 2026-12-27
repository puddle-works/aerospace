# 0002. remove takes commented keys and names what it leaves

## Status

Accepted (27 Dec 2026, Y873 a; Capture #799 acceptance, AC2). Version 2026.12.27.2.

## Context

The acceptance retry on 2026.12.27.1 found that `remove` with `removeBindings` deleted the rule and `alt-shift-b`, but left `alt-b = 'workspace B'   # browser`, and said nothing. Its key patterns had to end at the closing quote, so a trailing comment made them miss. 2026.11.30.2 had the same fault.

## Decision

- The two key patterns allow a trailing `# comment`, and the opening and closing quotes must match. The whole line goes, comment included.
- After removing them, `remove` reads every line again. Any line that isn't a comment and holds a quoted `workspace <W>` or `move-node-to-workspace <W>` command for the removed workspace, with any `--flags` before the name and any spacing, stays as it is and gets a warning: "Left <line>: it still goes to workspace <W>; remove it by hand". It needn't hold `key =` itself, so a command on its own line inside a multi-line list is caught too. Examples are another key (`cmd-alt-b`), `'move-node-to-workspace --focus-follows-window B'` or `'workspace  B'`. (Delta review M-1.)
- Without `removeBindings`, nothing changes and nothing is warned.

## Consequences

`remove` still deletes only the two keys `add` writes, so it never guesses at hand-made keys, but it no longer leaves one without saying so. A line whose command names the workspace only inside a longer string, such as an `exec-and-forget` script, isn't matched, and gets no warning.
