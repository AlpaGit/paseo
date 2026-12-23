# Trying `history`, `discord` and `rooms` without any account

`node plugins/alpa/test/tools/start.mjs` starts a daemon on 127.0.0.1:6797 with a home of its own
(`.dev/alpa-tools`), a fake `claude` command and a fake Discord bridge on port 47932. Nothing reaches
the real Discord, whose bridges listen on other ports. Then, in another terminal:

```bash
PASEO_LISTEN=127.0.0.1:6797 EXPO_PORT=8097 ./scripts/dev-app.sh
```

The fake Claude Code calls the tool a message names, with the input after it:

```text
tools
discord {"action":"read","channel_id":"20"}
discord {"action":"send","channel_id":"30","content":"Bonjour"}
search_agent_history {"query":"maquette"}
read_agent_history {}
room_post {"text":"@name of another chat, hello"}
room_read {}
room_members {}
```

`--no-discord` starts without the bridge: the `discord` tool is then absent from `tools`. `--reset`
starts over.

Ctrl+K in the app finds the words of these chats, archived or not. Delete
`.dev/alpa-tools/paseo-home/alpa/history-index.db` to see the first search build its index.
