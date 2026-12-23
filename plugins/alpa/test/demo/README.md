# Trying the accounts without any

`node plugins/alpa/test/demo/start.mjs` starts a daemon on 127.0.0.1:6790 with a home of its own
(`.dev/alpa-demo`, home folder included), fake `claude`, `codex` and `agy` commands and a fake usage API. No
real login, session or network is touched. Then, in another terminal:

```bash
PASEO_LISTEN=127.0.0.1:6790 EXPO_PORT=8092 ./scripts/dev-app.sh
```

and open <http://localhost:8092>. `npm run dev:app` would point it at the other development daemon.

The fake Claude Code and agy answer with the login and the session they run on, and stop at a limit when
their login is full. "longtemps" in a message makes Claude Code work until its turn is cut. "accord" makes it ask for an approval,
which nobody sees with full access. `outil
subscribe_agent {"agentId":"..."}` makes it call a tool of Paseo's, here to be told how another chat ends. "panne" cuts the network under a Google chat until
`.dev/alpa-demo/reseau.txt` holds `ok`: the turn starts again by itself, later each time. agy itself is signed out there, so Google chats start on an added account, once the
accounts have been opened. Change how full each login is in `.dev/alpa-demo/usage.json`; Paseo reads it
again when its cache expires, or at once with Refresh on the Usage page. `--reset` starts over.
