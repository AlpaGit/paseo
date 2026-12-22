# Trying `skills` without any account

`node plugins/alpa/test/skills/start.mjs` starts a daemon on 127.0.0.1:6799 with a home of its own
(`.dev/alpa-skills`), a fake `claude` command and three projects: `moteur-rust`, `site-web` and
`nouveau`. Then, in another terminal:

```bash
PASEO_LISTEN=127.0.0.1:6799 EXPO_PORT=8099 ./scripts/dev-app.sh
```

The fake Claude Code calls the tool a message names, with the input after it:

```text
tools
load_skill {"name":"paseo-handoff"}
```

What each session is told, its skills included, is in `.dev/alpa-skills/claude-stdin.jsonl`.
`--reset` starts over.
