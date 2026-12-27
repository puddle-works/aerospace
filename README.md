# aerospace, in swamp

A swamp repository holding `@puddleworks/aerospace` (`extensions/models/`), which
assigns macOS apps to AeroSpace workspaces, and an `aerospace` model that
drives the local AeroSpace config.

```bash
swamp model method run aerospace list
swamp model method run aerospace add --input app=Podcasts --input workspace=P
swamp model method run aerospace remove --input app=Podcasts --input removeBindings=true
swamp model method run aerospace move --input from=A --input to=1
```

Tests: `cd extensions/models && ~/.swamp/deno/deno test -A`.
Checks: `swamp extension fmt extensions/models/manifest.yaml` and
`swamp extension quality extensions/models/manifest.yaml`.
See `extensions/models/README.md` for details, and `docs/adr/` for the
decisions behind how `move` and `list` treat each rule.
