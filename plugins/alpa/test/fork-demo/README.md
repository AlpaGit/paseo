# Trying forks and heartbeats without an account

`node plugins/alpa/test/fork-demo/start.mjs` starts a daemon on 127.0.0.1:6792 with a home of its own
(`.dev/fork-demo`, home folder included). It runs the Claude Code and Codex installed on this computer,
against fake Anthropic and OpenAI APIs: sessions are real, answers are not, and no login is read. Then:

```bash
PASEO_LISTEN=127.0.0.1:6792 EXPO_PORT=8094 ./scripts/dev-app.sh
```

and open <http://localhost:8094>. Each answer counts the messages its session holds, so a fork that
carries the whole chat goes on counting. Some words choose the answer: "outil" runs a 40-second command
(fork while it runs), "fork_chat" makes the agent fork itself, "réveil" makes it set a heartbeat (Claude
Code only for these three), "lentement" answers after 45 seconds. `--reset` starts over.
