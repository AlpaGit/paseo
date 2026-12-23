# Trying the goal and the review without any account

`node plugins/alpa/test/goal/start.mjs` starts a daemon on 127.0.0.1:6803 with a home of its own
(`.dev/alpa-goal`) and a fake `claude` that works, judges a goal and reviews. No login nor network is
touched. Then, in another terminal:

```bash
PASEO_LISTEN=127.0.0.1:6803 EXPO_PORT=8103 ./scripts/dev-app.sh
```

In a Claude conversation, write `/goal` and an objective. Its first turn writes a file, the reviewer
asks for the tests, the second turn runs them, and the goal is met. These words in the objective
change that:

| Word     | What happens                         |
| -------- | ------------------------------------ |
| `lent`   | each turn and each review takes 20 s |
| `bloque` | the reviewer says it needs the user  |
| `panne`  | the second turn fails once           |

With "Review after each turn" on, a message that holds `écris` changes a file: the reviewer finds two
things, and the agent fixes them. `--reset` starts over.
