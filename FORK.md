# Notre fork de Paseo

Fork de [getpaseo/paseo](https://github.com/getpaseo/paseo) (Apache-2.0, la licence et ses mentions restent), pour
retrouver par-dessus Paseo ce qu'on utilise le plus dans a1pa. Base : `v0.22.3`, branche `alpa`.

## Règles

1. **Le plugin d'abord.** Paseo reçoit environ 50 commits par jour : chaque ligne changée dans son cœur se paie à
   chaque mise à jour. Une fonction vit dans notre plugin (`plugins/alpa`) tant que l'API des plugins le permet. On
   ne touche au cœur que pour ce qu'un plugin ne peut pas faire, par le plus petit point d'extension possible.
2. **Chaque changement du cœur est listé** en bas de ce fichier : le fichier, la raison, et ce qui permettrait de
   l'enlever.
3. **On suit les versions stables** de Paseo (`git fetch upstream`, puis le tag), jamais sa branche principale.
4. **Rien ne touche `~/.paseo`** pendant le développement : `PASEO_HOME` est dans `.dev/`.
   `npm run dev:server` crée quand même `~/.paseo/models` tant que `PASEO_LOCAL_MODELS_DIR` n'est pas réglé.
   **Les tests non plus** : les fichiers `*.real.e2e.test.ts` de `packages/server` appellent les vrais modèles avec les
   comptes de l'ordinateur, sans rien demander, et un `vitest run <dossier>` les prend avec le reste. Toujours ajouter
   `--exclude "**/*.real.e2e.test.ts" --exclude "**/*.local.e2e.test.ts"`, ou passer par `npm run test:unit`.
5. Un plugin de la communauté peut servir d'exemple ou de base si sa licence le permet, relu en entier et cité ;
   jamais installé tel quel (un plugin a accès à toute la machine).

## Le lancer

`Paseo (fork).cmd`, à la racine, démarre la version construite et ouvre http://127.0.0.1:6777 (`scripts/alpa/start.mjs`).
Ses données sont dans `D:\paseo-home`, à part de `~/.paseo` et d'a1pa ; `ALPA_HOME` et `ALPA_PORT` les changent. Après une
modification : `npm run build:server`, puis `npm run build:daemon-web-ui` si l'interface a changé. C'est le vrai usage,
avec les vrais comptes : un essai passe par les démos de `plugins/alpa/test`.

## Ce que Paseo fait déjà, et ce qui manque

« Vu » veut dire lu dans le code ou la documentation de Paseo, pas encore essayé.

| Fonction d'a1pa                                  | Dans Paseo (vu)                                                                      | Ce qui manque                                       | Où                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------- | --------------------------------- |
| Modèle, effort et mode par conversation          | Oui                                                                                  | Rien                                                |                                   |
| Plusieurs comptes                                | Un fournisseur personnalisé par compte                                               | Fait (`accounts`)                                   | Plugin                            |
| Changer de compte dans une conversation          | `agent.provider.switch`, qui ouvre une session neuve avec un extrait de l'historique | Fait (`accounts`), la session reste la même         | Plugin                            |
| Bascule automatique                              | Non, l'usage par compte existe                                                       | Fait (`accounts`), à essayer avec de vrais comptes  | Plugin                            |
| Questions et décisions                           | Les questions propres à Claude Code, Codex, OpenCode et Pi                           | Fait (`decisions`), à essayer avec de vrais comptes | Plugin                            |
| Décision automatique                             | Non                                                                                  | Fait (`decisions`)                                  | Plugin                            |
| Skills                                           | Des skills livrées et installées pour les CLI                                        | Fait (`skills`), à essayer avec de vrais comptes    | Plugin                            |
| Fork par l'utilisateur                           | Oui, par un extrait de l'historique joint                                            | Fait (`fork`), à essayer avec de vrais comptes      | Cœur et plugin                    |
| Fork par l'agent                                 | Non                                                                                  | Fait (`fork`), à essayer avec de vrais comptes      | Plugin, par le même point du cœur |
| Réveils                                          | Oui (« heartbeats »), avec pause et reprise dans la pastille                         | Fait (`wakes`)                                      | Cœur                              |
| Tâches planifiées                                | Oui, complètes (pause, lancer, modifier)                                             | Rien                                                |                                   |
| Sous-conversations et rapports                   | Oui, avec notification au parent                                                     | Rien d'important                                    |                                   |
| Préréglages d'agents                             | Oui (« agent profiles », avec leurs notes)                                           | Rien                                                |                                   |
| File de messages, « envoyer maintenant »         | Oui                                                                                  | Rien                                                |                                   |
| Objectif suivi jusqu'au bout                     | Non                                                                                  | L'objectif et son relecteur                         | Plugin                            |
| Revue adversariale                               | Non, seulement des skills                                                            | La revue après un tour, au choix                    | Plugin                            |
| Listes de travail                                | Non                                                                                  | Les listes, leurs outils et leur panneau            | Plugin                            |
| Salons entre conversations                       | Non, des messages d'agent à agent                                                    | Le salon et ses outils                              | Plugin                            |
| Mémoire relue à la demande (`recall`)            | Non, le contexte vit dans la session du CLI                                          | Fait (`history`)                                    | Plugin                            |
| Lire et chercher les autres conversations        | `get_agent_activity`, un résumé où les étapes d'outils sont coupées                  | Fait (`history`)                                    | Plugin                            |
| Le Discord de l'utilisateur                      | Non                                                                                  | Fait (`discord`), à essayer avec le vrai Discord    | Plugin                            |
| Un message vers plusieurs modèles                | Non                                                                                  | À décider                                           | Plugin                            |
| Rangement automatique et corbeille               | Archivage à la main                                                                  | Le rangement et le nettoyage par l'âge              | Plugin                            |
| Téléphone, navigateur, git, worktrees, terminaux | Oui, plus complets que dans a1pa                                                     | Rien                                                |                                   |

## Ordre

1. **Comptes** : ajouter, choisir par conversation, changer sans perdre la session, puis la bascule automatique.
2. **Décisions** : l'outil `ask`, les cartes, la décision automatique.
3. **Skills et fork** : nos skills, `fork_chat`, la copie de session.
4. **Réveils** : pause, reprise, vue d'ensemble.
5. **Le reste** : objectif, revue, listes de travail, salons, rangement.

## Le plugin `plugins/alpa`

Un plugin intégré, compilé et livré comme les autres : il tourne dans le processus du démon et reste actif même
quand les plugins sont coupés. Une fonction y a son dossier dans `server/`, `client/` et `shared/`, et une ligne dans
`index.server.ts` et `index.client.tsx` : deux agents sur deux fonctions ne touchent en commun que ces deux lignes.

- `server/<fonction>/feature.ts` et `client/<fonction>/feature.tsx` branchent la fonction et rendent son nettoyage.
- `shared/<fonction>/contracts.ts` porte ses RPC, ses réglages et ses lignes du fil, préfixés par la fonction
  (`accounts.list`), et ses clés de métadonnées, préfixées par `alpa.`.
- `client/<fonction>/locales/en.ts` et `fr.ts` portent ses textes : l'anglais est obligatoire et sert de repli.
- Son état sur le disque va dans `$PASEO_HOME/alpa/`.
- Un import reste dans `plugins/alpa` ou vient des modules de l'hôte (`@getpaseo/plugin/*`, `zod`, Node) : le
  compilateur refuse le reste. Une modification demande de redémarrer le démon.
- Un message que le plugin envoie dans une conversation porte un identifiant de `pluginMessageId("<fonction>")`
  (`server/message-origin.ts`). C'est ainsi que les autres fonctions le distinguent de ce que l'utilisateur écrit.
- `test/demo/start.mjs` lance un démon de démonstration sans vrai compte ni réseau (`test/demo/README.md`).
- **Un démon d'essai prend son environnement dans `test/isolated-env.mjs`, jamais celui du terminal.** Un dossier
  personnel jetable ne cache pas une connexion : `agy` et `gh` la lisent dans le magasin d'identifiants du système.
  La liste des modèles suffit à lancer `agy`, même quand l'usage est coupé. Cet environnement ne passe que les
  commandes nommées, et pose `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, avec quoi `agy` ignore ce magasin. Il écarte aussi les
  ports des vrais ponts Discord. Deux démos ne partagent ni dossier ni port : relancer un `start.mjs` déjà en cours
  réécrit la configuration de l'autre.

### `accounts`

- **Claude Code** : seule la connexion change. `CLAUDE_SECURESTORAGE_CONFIG_DIR` nomme le dossier du compte, le reste
  (réglages, sessions, skills) garde sa place. Vérifié sous Windows avec Claude Code 2.1.354, sans vrai compte.
- **Codex** n'a pas cette variable : chaque compte a son `CODEX_HOME`, où les dossiers de sessions de l'utilisateur
  sont liés et sa configuration copiée ou liée, comme dans a1pa. La session se reprend donc telle quelle. Si OpenAI
  refuse de la relire (`invalid_encrypted_content`), la conversation passe par `agent.provider.switch` vers un
  fournisseur créé à ce moment-là, et le fil le dit.
- **Google** (`agy`, fournisseur `antigravity`) : chaque compte a son dossier Gemini et son jeton dans ce dossier. Les
  sessions sont liées vers `~/.gemini/antigravity-cli`, la seule place (`googleSessionFolder()`) : la session se
  reprend d'un compte à l'autre, ce que a1pa ne fait pas. Un refus de Google n'a pas de repli, puisque Paseo ne sait
  ouvrir une session neuve que chez un autre fournisseur : le fil le dit. Tant que l'`agy` de l'ordinateur est
  déconnecté, la liste des modèles et les nouvelles conversations prennent le premier compte connecté.
- **L'usage de Google se lit seulement à la demande** : ouvrir la liste des comptes ou leur réglage, un refus de
  Google, ou la bascule automatique. Jamais à l'affichage d'une conversation. Google demande de ne pas l'interroger
  en boucle, et chaque lecture lance `agy` : au plus toutes les 10 minutes par compte, deux à la fois.
- **Les autres connexions sont vidées** au lancement (`ENV_LOGINS`, `server/accounts/logins.ts`), même quand le démon
  ne les a pas : une clé posée sur le fournisseur ou la conversation gagnerait sur le compte choisi. Vérifié avec
  Claude Code 2.1.354 et Codex 0.177.1. Restent hors de portée : une clé dans le `settings.json` de Claude Code, et un
  fournisseur dont l'adresse pointe ailleurs.
- **Une reprise promise survit à un arrêt** : l'attente reste sur le disque jusqu'à ce que la file de Paseo ait le
  message, et un nouvel essai porte le même identifiant, que Paseo ne prend qu'une fois.
- **Un compte retiré** est d'abord quitté par ses conversations ouvertes, puis son dossier part. Un tour en cours n'est
  coupé qu'après une seconde confirmation, et le fil le dit. Son identifiant n'est jamais repris : ses anciennes conversations ne passent pas sur un futur compte.
- **Un compte n'est pas un fournisseur** : le sélecteur de modèles ne se remplit pas de doublons, et Paseo ne relit
  pas un catalogue par compte.
- **L'usage** vient des sources de Paseo, avec leur cache et leurs mises à jour pendant les tours. Rien n'est sondé.
- **La bascule** (coupée par défaut) suit la règle « le plus de marge » de a1pa, dans `server/accounts/policy.ts`, des
  fonctions pures. Un compte où le tour coupé a déjà buté n'est jamais réessayé pour ce tour : les passages finissent
  toujours. L'usage coupé dans les réglages de Paseo, elle n'a pas de chiffres et ne choisit aucun compte.

### `decisions`

- **L'outil `ask`** passe par `agent.open.before` : tout agent qui accepte les outils de Paseo le reçoit, sauf ceux
  d'arrière-plan, que personne ne lit. Il répond tout de suite. Les textes que lit l'agent sont dans
  `server/decisions/prompt.ts`, repris de a1pa.
- **Une réponse ne se perd pas et ne part pas deux fois** : elle s'écrit dans `alpa/decisions.json` avec
  l'identifiant de son message, puis entre dans la file durable de Paseo, qui ne prend un identifiant qu'une fois.
- **Pendant un tour**, le message passe de la file au tour en cours là où le fournisseur le permet (`STEERABLE`, dans
  `server/decisions/delivery.ts`) ; ailleurs, il attend la fin du tour. Un envoi direct dans le tour refuserait les
  demandes d'accord en attente et couperait le tour des autres fournisseurs : c'est pour cela qu'on passe par la file.
- **Un message que l'utilisateur écrit lui-même** remplace les questions auxquelles il n'a pas touché, comme dans
  a1pa. On le voit au début et à la fin d'un tour, dans l'historique, seulement quand une question attend. Une reprise
  automatique, un autre agent, un réveil ou une tâche planifiée n'en retirent aucune (`isWrittenByUser`).
- **La décision automatique** (coupée par défaut, réglage `decisions`, clé `alpa.decisions.auto` par conversation) ne
  prend jamais une question qui bloque : c'est l'écart avec a1pa, demandé ici. Le réglage global vaut à partir de la
  prochaine question, pour ne pas ouvrir un tour dans chaque conversation d'un coup.
- **La ligne « Décidé tout seul »** s'écrit à la fin du tour, sous la réponse : Paseo replie tout ce qui précède la
  dernière réponse d'un tour fini. Un tour qui décide beaucoup en écrit plusieurs, car Paseo refuse une ligne de plus de
  64 Kio (`server/decisions/rows.ts`).
- **Changer une réponse prise seule** : le démon repart de la ligne telle que le fil la contient, jamais de celle que
  l'app envoie. L'app dit seulement quelle version elle a vue : une version dépassée est refusée, et la même réponse
  répétée n'envoie rien de plus.
- **Les questions propres aux CLI** restent les cartes de Paseo. La décision automatique ne les touche pas : ni Claude
  Code ni Codex ne disent si une question bloque une action irréversible, et le choix recommandé n'y est, au mieux,
  qu'un mot dans un libellé.
- `test/decisions/start.mjs` lance un démon où un faux Claude Code appelle vraiment `ask`
  (`test/decisions/README.md`).

### `history`

- **Ce que Paseo donnait déjà** : `list_agents` (archivées comprises), `get_agent_status`, `send_agent_prompt`, et
  `get_agent_activity`, un résumé du récent : une ligne par outil, son résumé coupé à 200 ou 400 caractères, sans sa sortie,
  sans page suivante. Deux outils s'ajoutent, `read_agent_history` et `search_agent_history`, rien d'autre. Sans
  `agentId`, le premier relit la conversation de l'agent qui l'appelle : c'est le `recall` de a1pa.
- **La lecture** ouvre `paseo.db` en lecture seule le temps d'un appel. Elle ne passe pas par le SDK, dont les pages
  suivent un nombre de messages et peuvent peser des mégaoctets. Une page fait 20 000 caractères au plus et dit
  comment continuer ; un message plus long se lit par morceaux. Ce que Paseo a coupé lui-même en l'enregistrant
  (64 Kio par outil, 256 Kio par message) porte sa marque `[truncated …]` : le reste n'existe nulle part.
- **Si Paseo change ses tables** (`timeline_*`), l'outil le dit au lieu de lire de travers, et ses tests, qui écrivent
  avec le vrai code de Paseo, échouent d'abord là. Le reste à adapter tient dans `server/history/store.ts`.
- **L'index** `alpa/history-index.db` ne garde que « quel mot est dans quel message » : ni texte, ni position, environ
  12 % du texte. Chaque recherche y ajoute ce qui a changé depuis la précédente, et rien ne tourne entre deux. On peut
  l'effacer à tout moment. Il est écrit depuis un thread ouvert le temps de la recherche : un disque occupé peut
  retenir une écriture plusieurs secondes, et le démon ne doit pas l'attendre.
- Un message retiré par un retour en arrière ne se lit plus et ne se trouve plus, comme dans l'app.

### `discord`

- **Deux chemins, dans cet ordre** : le pont partagé de `discord-phoenix-mcp` (port 47622, `DISCORD_MCP_PORT` le
  déplace), puis celui de Vencord (`Documents/discord-notes/bridge.json`). Paseo n'écoute sur aucun port et ne garde
  aucun jeton. Sans pont qui répond quand la session s'ouvre, l'outil n'est pas proposé.
- **La cohabitation avec a1pa** : le plugin Discord installé sert a1pa sur 47621 et le pont partagé sur 47622, qui
  accepte plusieurs applications. Paseo en est un client de plus, sans rien à changer.
- **Aucun des deux ponts ne prouve qui il est.** Le pont partagé n'a pas de secret : un programme de ce PC peut prendre
  sa place, prendre ses requêtes (`/poll`), fabriquer ses réponses (`/reply`), et envoyer lui-même un message
  (`/tool`), que Paseo tourne ou non. Celui de Vencord a un secret, mais qui prouve à Discord qui l'appelle, pas
  l'inverse. Un faux pont lit donc ce qu'un agent demande et envoie, et peut mentir sur ce qu'il répond, nom du
  destinataire compris. Le corriger demande un secret dans `discord-phoenix-mcp` et son plugin, pas dans Paseo.
- **Au départ, rien ne part sans un clic.** `send` ne fait que préparer : à la fin du tour, une carte montre le texte
  entier et le destinataire que donne Discord (jamais le mot de l'agent). La carte est la seule copie du message, elle
  survit à un redémarrage, et part une fois au plus. Un agent d'arrière-plan ne peut rien proposer.
- **« Toujours dans cette conversation »** laisse ensuite cette conversation envoyer dans le tour même, chaque message
  restant visible en entier. La permission tient dans `alpa/discord.json`, par identifiant d'agent, et pas dans les
  métadonnées, qu'un fork ou un import peut copier : un fork, un sous-agent ou une conversation importée redemande.
  Elle se retire sous un message envoyé ou dans les réglages, et l'archivage la retire. Une fois donnée, un message
  piégé que lit cette conversation peut y faire écrire l'agent : c'est le prix de l'envoi libre.
- **« Demander avant d'envoyer »** (allumé par défaut), coupé, rend l'envoi libre partout, comme dans a1pa.
- La règle s'applique dans `server/discord/discord.ts` à chaque appel ; l'app ne fait que la montrer.
- **Ce que cela ne couvre pas** : un agent qui a un terminal peut parler au pont partagé sans passer par l'outil, et les
  outils `discord_*` de `discord-phoenix-mcp`, s'ils sont déclarés dans un CLI, envoient sans demander.
- **Ce qui est lu est encadré** par deux marques tirées au hasard (`server/history/quote.ts`), ici comme dans
  `history`. Cela aide un modèle à ne pas obéir au texte, sans le garantir.
- `test/tools/start.mjs` lance un démon avec un faux Claude Code et un faux pont (`test/tools/README.md`).

### `fork`

- **La copie est celle du fournisseur**, sous un nouvel identifiant ; l'original n'est ni modifié ni arrêté. Claude
  Code : les octets de sa session, recopiés au fil de l'eau par `copyTranscriptForFork` du SDK (encore « alpha » chez
  Anthropic). Codex : `thread/fork`, depuis un serveur ouvert pour cela puis fermé, car celui qui copie un fil en garde
  le verrou d'écriture. ACP : `session/fork`, si l'agent l'annonce, et toujours la conversation entière.
- **Le fork est la fiche de l'agent recopiée** (réglages, compte, métadonnées, étiquettes de l'utilisateur) avec la
  session copiée, puis ouverte comme n'importe quel agent rangé : Paseo y relit l'historique lui-même. Il n'a ni les
  réveils, ni les sous-agents, ni le brouillon de l'original.
- **Où** : le menu Fork sous chaque réponse (« dans un nouvel onglet », jusqu'à cette réponse), sous le tour en cours,
  et la palette pour la conversation entière. « Dans un nouvel espace de travail » garde l'extrait : une session de
  Claude Code appartient à son dossier.
- **Quand la copie est impossible** (autre fournisseur, coupe au milieu d'un tour de Codex, session effacée), l'extrait
  de Paseo prend le relais et l'app le dit.
- **`fork_chat`** (un titre, une tâche) fait du fork un sous-agent, suivi et notifié comme ceux de `create_agent`. Dans
  la copie, l'appel d'outil en cours est marqué annulé.
- Vérifié sous Windows avec Claude Code 2.1.354 et Codex 0.177.1 contre de fausses API, tour en cours compris :
  `test/fork-demo/README.md`.

### `wakes`

- **Rien dans le plugin.** Réveils et tâches planifiées ont le même moteur et les mêmes fichiers
  (`$PASEO_HOME/schedules`), et la pastille avait déjà la pause. L'écran « Planifications » listait déjà les réveils :
  il gagne leur pause, leur reprise, « Exécuter maintenant » et l'ouverture de leur conversation.
- **La pause appartient à l'utilisateur** : un agent qui repose un réveil sous le même nom le laisse en pause, et la
  réponse de l'outil le lui dit. Il peut encore le supprimer et en créer un autre, comme dans a1pa.
- Repris, un réveil repart à sa prochaine heure, sans rattraper ce qu'il a manqué.

### `skills`

- **Nos 17 skills** sont dans `server/skills/texts/`, une par fichier : le compilateur des plugins n'importe pas de
  Markdown. Elles viennent de a1pa. `handoff`, `second-opinion` et `committee` sont fondues avec celles de Paseo et en
  gardent les noms (`paseo-handoff`, `paseo-advisor`, `paseo-committee`) : un nom, une skill. `adversarial-review` est
  écrite mais n'est dans aucune liste tant que la revue automatique n'existe pas (marque `TEMP:` dans `index.ts`).
- **À l'ouverture d'une session**, `agent.open.before` donne en entier celles qui valent pour toute tâche ici, nomme les
  autres en une ligne, et ajoute l'outil `load_skill`. Les conditions, dans `state.ts`, sont celles de a1pa. Le projet
  est lu sur quatre niveaux, 5 000 entrées et 1,5 seconde au plus, et l'arrêt vient dès que tout est trouvé. Une
  session déjà ouverte ne change pas : ses instructions sont relues à sa prochaine ouverture.
- **Celles que le CLI liste déjà** (les `paseo-*` installées dans `~/.claude/skills`) ne sont pas décrites une deuxième
  fois : une ligne dit de les charger par `load_skill`. Rien n'est écrit dans ces dossiers.
- **Un agent qui ne prend pas d'instructions** (ACP : Copilot, Goose, Hermes, Hoplite, Mistral Vibe, fx) trouve ses
  skills dans la description de `load_skill`. Paseo annonce que les fournisseurs venus d'un plugin prennent les
  instructions, mais son adaptateur ACP les laisse tomber : la liste est dans `cli.ts`. Sans les outils de Paseo, il ne
  reste que celles données en entier. Un agent d'arrière-plan n'a rien.
- **Le choix** (Auto, Toujours, Proposée, Coupée) se fait partout ou par projet (réglage `skills`), et par conversation
  (clé `alpa.skills`) ; le plus proche l'emporte. `hardcutover` et `hardcutover-feature` n'ont pas de mode : elles
  suivent « Projet en développement » et « Fonction pas encore en production ».
- **Celles de l'utilisateur** vivent dans `$PASEO_HOME/alpa/skills/`, `<nom>.md` ou `<nom>/SKILL.md`. Sous le nom d'une
  des nôtres, son texte la remplace et garde ses conditions ; l'original revient quand le fichier part.
- `test/skills/start.mjs` lance un démon où un faux Claude Code garde ce qu'on lui dit (`test/skills/README.md`).

### `import`

- **La source** est `a1pa-tui export-all` (`docs/STORAGE.md` §9 dans le dépôt de a1pa), lancé par le plugin : a1pa est
  seulement lu et peut tourner. Il faut une version de a1pa qui a cette commande ; `ALPA_A1PA` nomme un autre programme.
  L'export passe par lots dans `$PASEO_HOME/alpa/import/export`, effacé au fur et à mesure.
- **Où va une conversation** : une racine a son espace de travail, dans son projet ; ce qu'elle a lancé l'y rejoint comme
  sous-agent. L'identifiant de l'agent est tiré de celui de a1pa : la même conversation ne peut pas arriver deux fois.
  `ledger.jsonl` note chacune une fois entière. Coupé, l'import refait la seule conversation inachevée.
- **Relancé**, il ajoute les messages venus depuis à la fin de l'historique, sauf dans une conversation continuée ou
  supprimée ici : celle-là est à l'utilisateur. **Annulé**, il retire tout, sauf ce qui a été continué ici.
- **Retirer ou compléter une conversation se fait seul avec elle**, dans la file où Paseo ouvre et ferme un agent
  (`exclusive`) : elle y est jugée puis modifiée d'un trait. Un message envoyé pendant ce temps attend, puis la garde ou
  est refusé, jamais perdu sans un mot.
- **La base d'`agy` est copiée par ses octets**, le fichier puis son journal WAL. Un journal reparti de zéro entre les
  deux, seul cas où la copie serait fausse, se voit à son en-tête, et on recommence. La sauvegarde propre à SQLite ouvrirait
  l'original et pourrait laisser un `-shm` chez a1pa.
- **Jamais deux apps dans une session** : l'agent importé n'en porte aucune. Avant sa première ouverture,
  `first-message.ts` copie celle de a1pa (Claude Code et Codex par leur client, `agy` par ses fichiers, sous le même
  identifiant dans `googleSessionFolder()`). Changer le modèle ou le mode avant d'écrire la copie aussi. Une copie qui
  échoue arrête le message ; renvoyé, il part avec l'historique.
- **Le compte** est celui du fork qui a la même sorte et le même nom que dans a1pa. Sinon la conversation prend la
  connexion du CLI, et l'écran le dit : a1pa n'exporte pas l'adresse d'un compte.
- **Sans session, ou avec une session en retard sur la conversation**, un marqueur `provider_switch` fait donner par
  Paseo la fin de l'historique au premier message, comme après un changement de fournisseur.
- **Les étapes d'outils sont coupées** (1 200 caractères d'entrée et 600 de sortie, le tiers une fois archivée) : elles
  pèsent dix fois les mots, et `paseo.db` ne compresse rien. a1pa et la session native ont le reste.
- **Réveils et tâches** naissent en pause, sous une marque propre à l'import que le ledger connaît d'abord : une coupure
  n'en laisse ni deux, ni un en marche, et aucune autre planification n'est prise pour l'une d'elles. Les salons, sans
  équivalent, et l'en-tête de l'export restent dans `kept/`.
- `ALPA_CLI_HOME` nomme le vrai dossier personnel pour un démon d'essai qui en a un jetable.

## Changements du cœur

| Fichier                                                                                                                                            | Quoi                                                                                                                                 | Pourquoi                                                                                                                                                                                                                                                             | Ce qui permettrait de l'enlever                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `packages/server/src/server/plugins/builtin/index.ts`                                                                                              | `"alpa"` dans la liste                                                                                                               | Livrer notre plugin avec l'app                                                                                                                                                                                                                                       | Rien, c'est la façon de Paseo                                   |
| `packages/server/src/server/plugins/builtin/alpa-host.ts` (nouveau) et son appel dans `bootstrap.ts`                                               | Donner au plugin l'usage d'une connexion que ne nomme aucun fournisseur, et le prévenir que le démon est prêt                        | L'API des plugins ne lit l'usage que des fournisseurs déclarés, sans dire à quel compte il appartient ; le recopier ferait deux caches et deux fois les appels. Un plugin n'a l'API qu'au premier appel reçu, donc rien ne reprendrait après un redémarrage sans app | Une lecture de l'usage par environnement dans l'API des plugins |
| `packages/client/src/index.ts`                                                                                                                     | `switchProvider` sur un agent                                                                                                        | L'API des plugins n'expose pas `agent.provider.switch`, qui existe déjà                                                                                                                                                                                              | La même méthode dans Paseo (à proposer)                         |
| `plugins/claude-usage-source/server/usage.ts`                                                                                                      | Lire la connexion dans `CLAUDE_SECURESTORAGE_CONFIG_DIR` hors de macOS aussi                                                         | Sans cela, l'usage d'une conversation déplacée serait compté au compte par défaut sous Windows et Linux                                                                                                                                                              | La correction dans Paseo (à proposer)                           |
| `agent/agent-sdk-types.ts`, `agent/provider-registry.ts`, `agent/agent-manager.ts` (dans `packages/server/src/server/`)                            | `copyConversation` : copier la session d'un agent                                                                                    | Seul le fournisseur sait copier sa session, et l'API des plugins n'atteint pas les sessions                                                                                                                                                                          | Une copie de session dans l'API de Paseo (à proposer)           |
| `agent/providers/claude/agent.ts` et `claude/copy-transcript.ts` (nouveau), `codex-app-server-agent.ts`, `acp-agent.ts`                            | Cette copie pour Claude Code, Codex et ACP                                                                                           | La même                                                                                                                                                                                                                                                              | La même                                                         |
| `packages/server/src/server/plugins/builtin/alpa-fork.ts` (nouveau) et son appel dans `bootstrap.ts`                                               | Recopier la fiche, ouvrir le fork, l'attacher à son parent                                                                           | Le SDK ne crée pas un agent sur une session existante avec ses réglages, ni n'abonne un parent à son sous-agent                                                                                                                                                      | La même                                                         |
| `packages/app/src/hooks/use-fork-agent.ts` et `fork-session.ts` (nouveau)                                                                          | Le menu Fork demande d'abord une vraie copie                                                                                         | Un deuxième bouton Fork à côté du premier aurait laissé le choix entre deux sens du même mot                                                                                                                                                                         | La même                                                         |
| `packages/app/src/panels/chat-commands.tsx` (nouveau) et une ligne dans `agent-panel.tsx`                                                          | Dans la palette : forker, suspendre ou reprendre un réveil                                                                           | Une commande de plugin ne peut ni ouvrir une conversation, ni afficher un avis, ni lire les réveils                                                                                                                                                                  | `openAgent`, les avis et les réveils dans l'API des plugins     |
| `packages/server/src/server/schedule/service.ts` et `agent/tools/paseo-tools.ts`                                                                   | Un réveil en pause le reste quand son agent le repose                                                                                | Paseo le remettait en marche ; le test de Paseo qui l'affirmait est adapté                                                                                                                                                                                           | La même règle dans Paseo (à proposer)                           |
| `packages/app/src/components/schedules/schedule-row.tsx`, `schedules-table.tsx` et `row-words.ts` (nouveau)                                        | Sur l'écran « Planifications » : agir sur un réveil, ouvrir sa conversation, la prochaine heure en premier, le français              | La ligne n'offrait rien pour un réveil et n'était qu'en anglais                                                                                                                                                                                                      | Les mêmes actions dans Paseo (à proposer)                       |
| `packages/plugin/src/server/acp.ts` et `acp-internal/connection.ts`                                                                                | `resolveLaunch` dans les options ACP                                                                                                 | `agy` ne prend son dossier que par un drapeau, et un plugin ne peut changer que l'environnement d'une session                                                                                                                                                        | Une variable d'`agy`, ou des arguments dans `agent.open.before` |
| `plugins/antigravity-provider/server/` (`gemini-dir.ts` nouveau, `provider.ts`, `usage.ts`)                                                        | Le dossier d'un compte, et une limite ou un refus de Google comptés comme un échec                                                   | `agy` 1.6.2 écrit ces erreurs comme une réponse normale : Paseo croyait le tour réussi                                                                                                                                                                               | La correction dans Paseo (à proposer)                           |
| `packages/app/e2e/support/helpers/isolated-host-daemon.ts`, `packaged-web-daemon.ts` et `packages/server/src/server/daemon-e2e/models.e2e.test.ts` | Les tests ne prennent plus la connexion Google de l'ordinateur ; celui du vrai `agy` demande `AGY_COMMAND`                           | Paseo lance l'`agy` installé, qui lit le magasin d'identifiants du système                                                                                                                                                                                           | La même garde dans Paseo (à proposer)                           |
| `packages/server/src/server/plugins/builtin/alpa-import.ts` (nouveau) et son appel dans `bootstrap.ts`                                             | Écrire un agent avec son passé et ses dates, le retirer, créer une planification en pause                                            | Le SDK ne crée que des agents neufs, à la date du jour, avec une session ouverte                                                                                                                                                                                     | Un import d'historique dans l'API des plugins                   |
| `packages/server/src/server/plugins/builtin/alpa-open.ts` (nouveau), une ligne dans `agent/agent-loading.ts` et trois dans `session.ts`            | Prévenir le plugin avant la première ouverture d'un agent rangé ; lister les commandes `/` d'une conversation importée sans l'ouvrir | Sans cela, la session de a1pa serait copiée dès qu'on regarde la conversation                                                                                                                                                                                        | Un hook avant la reprise d'une session, qui puisse la changer   |
| `copySession` dans `agent/agent-sdk-types.ts`, `agent/provider-registry.ts`, `providers/claude/agent.ts` et `providers/codex-app-server-agent.ts`  | Copier une session qu'aucun agent de Paseo n'a ouverte                                                                               | `copyConversation` reprend d'abord l'original, donc y prend le verrou d'écriture de a1pa                                                                                                                                                                             | La copie d'une session dans l'API des plugins                   |
| `agent/agent-manager.ts`                                                                                                                           | `dispatchStoredAgentState` et `runLifecycleMutation` ne sont plus privées                                                            | Montrer aux apps un agent importé sans changer ses dates ; être seul avec lui pour le retirer ou le compléter                                                                                                                                                        | Le premier point ci-dessus                                      |
| `scripts/build-daemon-web-ui.mjs`                                                                                                                  | Lancer `npm` par un shell sous Windows                                                                                               | `npm` y est un `.cmd` : la construction de l'interface web échouait (`spawn npm ENOENT`)                                                                                                                                                                             | La correction dans Paseo (à proposer)                           |
