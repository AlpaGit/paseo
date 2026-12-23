# Trying `images` without any account

`node plugins/alpa/test/images/start.mjs` starts a daemon on 127.0.0.1:6798 with a home of its own
(`.dev/alpa-images`), fake `claude`, `codex` and `agy` commands, and two Google and two ChatGPT
accounts, Perso and Boulot.
Then, in another terminal:

```bash
PASEO_LISTEN=127.0.0.1:6798 EXPO_PORT=8098 ./scripts/dev-app.sh
```

In the project `projet-demo`, the fake Claude Code calls the tool a message names, with the input
after it:

```text
show_image {"images":["captures/large-sombre.png"],"caption":"La page d'accueil"}
generate_image {"prompt":"Un lac au matin","size":"1536x1024"}
generate_image {"prompt":"Le même, le soir","images":["captures/large-clair.png"]}
generate_image {"prompt":"Un lac, limite google"}
generate_image {"prompt":"Un phare","transparent":true}
```

Both fakes draw hills. A description with `limite google` meets the limit of the Google accounts, so
ChatGPT takes over, and `limite` that of all of them. `refus` is refused, `panne` is asked again
(Google only), and `lent` takes a minute, long enough to stop it. In a chat with Antigravity, `propre
outil` makes an image with agy's own tool. `--reset` starts over.
