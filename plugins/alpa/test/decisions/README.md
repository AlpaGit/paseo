# Trying the decisions without any account

`node plugins/alpa/test/decisions/start.mjs` starts a daemon on 127.0.0.1:6795 with a home of its own
(`.dev/alpa-decisions`) and a fake `claude` that really calls the `ask` tool. No login nor network is
touched. Then, in another terminal:

```bash
PASEO_LISTEN=127.0.0.1:6795 EXPO_PORT=8095 ./scripts/dev-app.sh
```

Write to a Claude conversation, one of these words in the message:

| Word     | The fake Claude                                                        |
| -------- | ---------------------------------------------------------------------- |
| `une`    | asks one question                                                      |
| `trois`  | asks three, one that takes several choices, one that blocks            |
| `libre`  | asks for the user's own words                                          |
| `bloque` | asks one that blocks                                                   |
| `suite`  | says what it would do next                                             |
| `native` | asks with Claude Code's own tool, which holds its turn                 |
| `long`   | asks one, then works for 15 s and says what reached it in the meantime |
| `mixte`  | asks one, then asks with Claude Code's own tool                        |

`--reset` starts over.
