# Notre fork de Paseo

Fork de [getpaseo/paseo](https://github.com/getpaseo/paseo) (Apache-2.0, la licence et ses mentions restent), pour
retrouver par-dessus Paseo ce qu'on utilise le plus dans a1pa. Base : la branche `main` de
Paseo, branche `alpa-main`, dans `D:\paseo-main`.

## Règles

1. **Le plugin d'abord.** Paseo reçoit environ 50 commits par jour : chaque ligne changée dans son cœur se paie à
   chaque mise à jour. Une fonction vit dans notre plugin (`plugins/alpa`) tant que l'API des plugins le permet. On
   ne touche au cœur que pour ce qu'un plugin ne peut pas faire, par le plus petit point d'extension possible.
2. **Chaque changement du cœur est listé** en bas de ce fichier : le fichier, la raison, et ce qui permettrait de
   l'enlever.
3. **On suit la branche `main`** de Paseo, au dernier commit dont la CI est verte (demande de l'utilisateur,
   2026-12-23). Toujours par une fusion, jamais par une copie de fichiers, et toujours par `scripts/alpa/update.mjs`
   (« Mettre à jour »).
4. **Rien ne touche `~/.paseo`** pendant le développement : `PASEO_HOME` est dans `.dev/`.
   `npm run dev:server` crée quand même `~/.paseo/models` tant que `PASEO_LOCAL_MODELS_DIR` n'est pas réglé.
   **Les tests non plus** : les fichiers `*.real.e2e.test.ts` de `packages/server` appellent les vrais modèles avec les
   comptes de l'ordinateur, sans rien demander, et un `vitest run <dossier>` les prend avec le reste. Toujours ajouter
   `--exclude "**/*.real.e2e.test.ts" --exclude "**/*.local.e2e.test.ts"`, ou passer par `npm run test:unit`.
5. Un plugin de la communauté peut servir d'exemple ou de base si sa licence le permet, relu en entier et cité ;
   jamais installé tel quel (un plugin a accès à toute la machine).

## Le lancer

`Paseo (fork).cmd`, à la racine, démarre la version construite et ouvre l'application de bureau de Paseo sur notre démon
(`scripts/alpa/start.mjs`). C'est la seule façon d'avoir le navigateur intégré, que les agents pilotent, et les
notifications natives. Fermer la fenêtre laisse les agents travailler, relancer montre la fenêtre déjà ouverte.

- `"Paseo (fork).cmd" --stop` ferme la fenêtre et arrête le démon, donc les agents.
- `"Paseo (fork).cmd" --web` garde l'ancienne façon : l'app sur http://127.0.0.1:6777, et le démon dans la console, que
  fermer arrête.
- Ses données sont dans `D:\paseo-home`, à part de `~/.paseo` et d'a1pa, et celles de la fenêtre dans son dossier `desktop`.
  `ALPA_HOME` et `ALPA_PORT` les changent.
- **Construire à la main**, pour un essai avec `--here` : `npm run build:server`, puis, si l'interface a changé, `npm run build:daemon-web-ui` (navigateur
  et téléphone) et `node scripts/alpa/build-desktop.mjs` (fenêtre, 22 s). Ce sont deux constructions : le volet navigateur
  n'existe que dans la seconde. Celle-ci installe aussi Electron s'il manque.
- C'est le vrai usage, avec les vrais comptes : un essai passe par les démos de `plugins/alpa/test`, ou par
  `node scripts/alpa/test/desktop.mjs` pour la fenêtre (cachée, un faux agent, `--web` pour comparer).

**Le téléphone** passe par le relais de Paseo (relay.paseo.sh), chiffré de bout en bout, sans port à ouvrir. Un dossier de
données neuf l'a activé (`daemon.relay.enabled`), et `requireProtectedSecurity` garde sa valeur par défaut, `true`. Un dossier
existant garde son choix : un `D:\paseo-home` créé avant ce changement l'a coupé.

- **Associer** : Paramètres, Appareils (sous l'hôte), « Associer ou inviter », « Mon appareil », « Créer l'invitation ».
  L'app Paseo du téléphone scanne le code QR. Si le relais est coupé, le même écran propose « Activer le relais ». Le chemin
  est le même dans la fenêtre et dans l'app web. En ligne de commande : `node packages/cli/dist/index.js daemon pair --home D:/paseo-home`.
- Ce code vaut un mot de passe : qui l'a pilote les agents. Il sert une fois et expire en dix minutes. Un ancien lien du
  relais, lui, entre toujours sans invitation tant que « Contrôle d'accès », sur le même écran, ne l'interdit pas.
- **Couper** : Paseo n'a pas de bouton pour cela, seulement
  `node packages/cli/dist/index.js daemon config set daemon.relay.enabled false --home D:/paseo-home`, sans redémarrage.
- **Un essai écrit toujours sa configuration avant de lancer, relais coupé.** Le lanceur l'activerait dans un `ALPA_HOME` vide.

La fenêtre est l'Electron du dépôt, non empaqueté, avec `packages/desktop` tel quel : rien dans le cœur ne change. Non
empaqueté, il ne se met pas à jour et ne prend pas les liens `paseo://` d'un Paseo installé. `scripts/alpa/desktop/main.cjs`
règle le reste avant de le charger : dossier, verrou et nom Windows à lui, réglages de départ, et nos pages au lieu de
`packages/app/dist`, que la construction pour navigateur remplit.

- Les outils du navigateur sont coupés par défaut dans Paseo. Le lanceur les active au démarrage du démon tant que
  l'utilisateur n'a rien choisi (`daemon.tools.groups.browser`).
- À la première ouverture, l'app demande d'autoriser le plugin `alpa`, comme dans un navigateur neuf.
- Épingler à la barre des tâches un raccourci vers le `.cmd`, pas la fenêtre : Windows n'épinglerait qu'un Electron vide.
- Place sur D: : Electron 369 Mo, son archive 152 Mo (`D:\tools\electron-cache`, qui évite de le retélécharger), notre
  construction 27 Mo.

## Mettre à jour

`node scripts/alpa/update.mjs`, dans le dépôt, fait tout ou s'arrête sans rien changer :

1. Il demande à GitHub le dernier commit de `main` dont la CI est verte (une requête, sans compte).
2. Il le fusionne avec notre branche dans un dossier neuf, `D:\paseo-versions\<commit>`.
3. Il y installe, construit (serveur, app web, fenêtre) et vérifie : types, puis `scripts/alpa/check.mjs` (lint, format, nos
   tests et ceux des fichiers de Paseo qu'on a changés), puis la fenêtre cachée de `scripts/alpa/test/desktop.mjs`.
4. Alors seulement, notre branche avance et `D:\paseo-versions\current.json` désigne la nouvelle version.

- **La version en service n'est jamais modifiée** : `Paseo (fork).cmd` démarre celle que `current.json` désigne. Un démon
  au travail garde la sienne, avec sa fenêtre, et le lanceur dit qu'une plus récente attend. Elle démarre après
  `"Paseo (fork).cmd" --stop`.
- **Un conflit ou un contrôle rouge** arrête tout, avec le dossier et le journal. On répare et on commite dans ce
  dossier, puis `--continue` reprend la construction et les contrôles. Avant de dire qu'un test rouge est « à eux », le
  relancer sur leur commit seul.
- **Résoudre par le sens** : si Paseo fait maintenant lui-même ce qu'un de nos changements faisait, le nôtre part, et sa
  ligne en bas de ce fichier aussi.
- **Après une modification à nous** : la commiter, puis `update.mjs --local` fait la même chose sans rien
  fusionner. `node scripts/alpa/start.mjs --here` démarre directement ce qui est construit dans le dossier.
- Du travail non commité dans le dossier arrête la mise à jour avant qu'elle commence.
- `--back` revient à la version d'avant, gardée jusqu'à la mise à jour suivante. **Elle peut refuser de démarrer sur des
  données converties** : la v0.22.3 ne lit plus `paseo.db` une fois que la version du 2026-12-23 y a rangé les conversations
  et les espaces de travail. Le lanceur copie donc les données dans `D:\paseo-home-kept` avant le premier démarrage d'une
  autre version (les deux dernières copies, sans les comptes, les modèles ni les worktrees). `--back --data` les remet,
  agents arrêtés, et garde celles du moment : ce qui a été écrit depuis la mise à jour n'y est pas.
- **Place** : une version prend 5 Go le temps de la faire, puis environ 2,5 Go (ce qui ne sert qu'à construire l'app est
  retiré avant l'essai de la fenêtre). Deux au plus sont gardées. Sous 8 Go libres, rien ne commence.
- **La branche** est celle du dossier d'où `update.mjs` est lancé. Un autre dossier de travail n'est jamais touché.

## Ce que Paseo fait déjà, et ce qui manque

« Vu » veut dire lu dans le code ou la documentation de Paseo, pas encore essayé.

| Fonction d'a1pa                                  | Dans Paseo (vu)                                                                      | Ce qui manque                                              | Où                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------ | ---------------------------------------------------------- | --------------------------------- |
| Modèle, effort et mode par conversation          | Oui                                                                                  | Rien                                                       |                                   |
| Plusieurs comptes                                | Un fournisseur personnalisé par compte                                               | Fait (`accounts`)                                          | Plugin                            |
| Changer de compte dans une conversation          | `agent.provider.switch`, qui ouvre une session neuve avec un extrait de l'historique | Fait (`accounts`), la session reste la même                | Plugin                            |
| Bascule automatique                              | Non, l'usage par compte existe                                                       | Fait (`accounts`), à essayer avec de vrais comptes         | Plugin                            |
| Relance après une panne                          | Non : le tour reste en échec, le redémarrage du démon excepté                        | Fait (`accounts`), à essayer sur une vraie panne           | Plugin                            |
| Accès complet imposé                             | Non : Claude démarre en « auto », Codex en « auto-review »                           | Fait (`access`)                                            | Plugin et cœur                    |
| Questions et décisions                           | Les questions propres à Claude Code, Codex, OpenCode et Pi                           | Fait (`decisions`), à essayer avec de vrais comptes        | Plugin                            |
| Décision automatique                             | Non                                                                                  | Fait (`decisions`)                                         | Plugin                            |
| Skills                                           | Des skills livrées et installées pour les CLI                                        | Fait (`skills`), à essayer avec de vrais comptes           | Plugin                            |
| Fork par l'utilisateur                           | Oui, par un extrait de l'historique joint                                            | Fait (`fork`), à essayer avec de vrais comptes             | Cœur et plugin                    |
| Fork par l'agent                                 | Non                                                                                  | Fait (`fork`), à essayer avec de vrais comptes             | Plugin, par le même point du cœur |
| Réveils                                          | Oui (« heartbeats »), avec pause et reprise dans la pastille                         | Fait (`wakes`)                                             | Cœur                              |
| Tâches planifiées                                | Oui, complètes (pause, lancer, modifier)                                             | Rien                                                       |                                   |
| Sous-conversations et rapports                   | Oui, avec notification au parent                                                     | Rien d'important                                           |                                   |
| Préréglages d'agents                             | Oui (« agent profiles », avec leurs notes)                                           | Rien                                                       |                                   |
| File de messages, « envoyer maintenant »         | Oui                                                                                  | Rien                                                       |                                   |
| Objectif suivi jusqu'au bout                     | Non                                                                                  | Fait (`goal`), à essayer avec de vrais comptes             | Plugin                            |
| Revue adversariale                               | Non, seulement des skills                                                            | Fait (`goal`), à essayer avec de vrais comptes             | Plugin                            |
| Listes de travail                                | Non                                                                                  | Rien pour l'instant : aucune liste dans a1pa               | Plugin                            |
| Salons entre conversations                       | Non, des messages d'agent à agent                                                    | Fait (`rooms`), à essayer avec de vrais agents             | Plugin                            |
| Mémoire relue à la demande (`recall`)            | Non, le contexte vit dans la session du CLI                                          | Fait (`history`)                                           | Plugin                            |
| Lire et chercher les autres conversations        | `get_agent_activity`, un résumé où les étapes d'outils sont coupées                  | Fait (`history`)                                           | Plugin                            |
| Le Discord de l'utilisateur                      | Non                                                                                  | Fait (`discord`), à essayer avec le vrai Discord           | Plugin                            |
| Relance après une panne passagère                | Non, sauf ce que le CLI retente lui-même                                             | Relancer seul un tour coupé par le réseau ou une surcharge | Plugin                            |
| Accès complet partout                            | Oui, mais « auto » au départ et choisi par fournisseur                               | L'accès complet par défaut, sous-agents compris            | Plugin                            |
| Chercher dans les messages (palette)             | Les titres, ou les mots de la conversation ouverte                                   | Fait (`history`)                                           | Plugin                            |
| Créer et montrer une image                       | Codex seul en crée ; une image se montre en Markdown                                 | Fait (`images`), à essayer avec un vrai compte             | Plugin                            |
| Navigateur partagé                               | Oui, seulement dans l'application de bureau                                          | Fait : le lanceur ouvre cette application                  | Lanceur                           |
| Un message vers plusieurs modèles                | Non                                                                                  | À décider                                                  | Plugin                            |
| Passer d'a1pa à Paseo                            | Non                                                                                  | Fait (`switch`), à faire par l'utilisateur                 | Plugin et a1pa                    |
| Rangement automatique et corbeille               | Archivage à la main ou après une fusion                                              | Fait (`tidy`), à essayer avec un vrai Codex                | Plugin                            |
| Téléphone, navigateur, git, worktrees, terminaux | Oui, plus complets que dans a1pa                                                     | Rien                                                       |                                   |

## Ordre

1. **Comptes** : ajouter, choisir par conversation, changer sans perdre la session, puis la bascule automatique.
2. **Décisions** : l'outil `ask`, les cartes, la décision automatique.
3. **Skills et fork** : nos skills, `fork_chat`, la copie de session.
4. **Réveils** : pause, reprise, vue d'ensemble.
5. **Le reste** : objectif, revue, listes de travail, rangement.

## Le plugin `plugins/alpa`

Un plugin intégré, compilé et livré comme les autres : il tourne dans le processus du démon et reste actif même
quand les plugins sont coupés. Une fonction y a son dossier dans `server/`, `client/` et `shared/`, et une ligne dans
`index.server.ts` et `index.client.tsx` : deux agents sur deux fonctions ne touchent en commun que ces deux lignes.

- `server/<fonction>/feature.ts` et `client/<fonction>/feature.tsx` branchent la fonction et rendent son nettoyage.
- `shared/<fonction>/contracts.ts` porte ses RPC, ses réglages et ses lignes du fil, préfixés par la fonction
  (`accounts.list`), et ses clés de métadonnées, préfixées par `alpa.`.
- `client/<fonction>/locales/en.ts` et `fr.ts` portent ses textes : l'anglais est obligatoire et sert de repli.
- Son état sur le disque va dans `$PASEO_HOME/alpa/`. `writeWhole` (`server/write-file.ts`) remplace un fichier d'un trait
  et réessaie quand Windows le refuse, ce qu'un antivirus qui le lit suffit à provoquer.
- Un import reste dans `plugins/alpa` ou vient des modules de l'hôte (`@getpaseo/plugin/*`, `zod`, Node) : le
  compilateur refuse le reste. Une modification demande de redémarrer le démon.
- Un message que le plugin envoie dans une conversation porte un identifiant de `pluginMessageId("<fonction>")`
  (`server/message-origin.ts`). C'est ainsi que les autres fonctions le distinguent de ce que l'utilisateur écrit.
- **Une RPC reçoit l'API du plugin, pas celle de l'appel** (`server/own-paseo.ts`) : Paseo ferme celle d'un appel dès qu'il
  répond, alors qu'une livraison ou une relecture continue après.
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
- **Une panne passagère se relance seule**, bascule activée ou non (`failures.ts`, `waits.ts`) : 20 s, puis le double
  jusqu'à 15 minutes, 20 essais, soit environ 4 heures. Le compte repart à zéro quand un tour répond ou a travaillé
  plus de 10 minutes. Le fil dit l'heure du prochain essai et permet de l'annuler ; un message de l'utilisateur ou un
  Stop passent toujours devant. Un refus n'est jamais redemandé, ni une erreur que rien ne reconnaît.
- **Rien n'est relancé deux fois** : on part du tour que le CLI a rendu en échec. Mesuré contre de fausses API :
  Claude Code essaie 11 fois en 3 minutes, `agy` 12 fois en 2 min 30 mais 2 fois sans attendre quand le modèle est
  saturé, Codex 30 fois en 30 secondes mais jamais après un 429. Paseo ne reprend que les tours coupés par son
  propre arrêt.
- **Bascule coupée**, une limite attend la remise à zéro de son propre compte, puis reprend.
- **Un compte retiré** est d'abord quitté par ses conversations ouvertes, puis son dossier part. Un tour en cours n'est
  coupé qu'après une seconde confirmation, et le fil le dit. Son identifiant n'est jamais repris : ses anciennes conversations ne passent pas sur un futur compte.
- **Un compte n'est pas un fournisseur** : le sélecteur de modèles ne se remplit pas de doublons, et Paseo ne relit
  pas un catalogue par compte.
- **L'usage** vient des sources de Paseo, avec leur cache et leurs mises à jour pendant les tours. Rien n'est sondé.
- **La bascule** (coupée par défaut) suit la règle « le plus de marge » de a1pa, dans `server/accounts/policy.ts`, des
  fonctions pures. Un compte où le tour coupé a déjà buté n'est jamais réessayé pour ce tour : les passages finissent
  toujours. L'usage coupé dans les réglages de Paseo, elle n'a pas de chiffres et ne choisit aucun compte.

- **Un parent n'apprend pas une coupure que l'enfant dépasse seul** (`after-failure.ts`) : Paseo lui disait tout de suite
  « errored », et il pouvait refaire le travail. L'avis attend maintenant la décision : rien si un autre tour prend la
  suite, l'erreur si l'enfant abandonne ou si l'utilisateur arrête l'attente. L'enfant reste compté comme au travail, un
  redémarrage compris. Cela ne vaut pas pour un parent sur une autre machine.
- **Les comptes d'a1pa s'adoptent par référence** (`adopt.ts`, `homes.ts`) : une seule connexion, là où a1pa la garde, donc
  un jeton qui change change pour les deux. Claude lit la connexion dans le dossier d'a1pa, Codex prend ce dossier
  comme `CODEX_HOME`. Les noms, l'ordre, les seuils, les comptes « seulement à la main » et le compte des nouvelles
  conversations suivent. Rien d'a1pa n'est jamais supprimé, ni recréé s'il a disparu.
- **Google à part** : `agy` garde sa connexion à côté de ses sessions, et a1pa efface de ses dossiers les sessions
  qu'aucune de ses conversations ne nomme. Le compte a donc un dossier à nous, et seul le fichier de connexion porte
  deux noms (lien dur, `linked-login.ts`). Si l'un des deux programmes le réécrit au lieu de le modifier, le plus récent
  remplace l'autre à la fin du tour et à chaque lancement, car a1pa peut reprendre seule, Paseo éteint. Une déconnexion dans a1pa vaut ici aussi.
- **Google sur un autre disque** : un lien dur ne passe pas d'un disque à l'autre. Si `PASEO_HOME` n'est pas sur celui
  d'a1pa, le dossier du compte va dans `%LOCALAPPDATA%\paseo-alpa\accounts`, avec 1 Mo d'`agy` et la connexion. Ce qui
  grossit (journaux, caches, `scratch`, `worktrees`, liste `GEMINI_GROWTH`) est lié vers `PASEO_HOME`, et les sessions
  restent dans `~/.gemini`. Les images empruntent la connexion de la même façon, et gardent celle qu'`agy` renouvelle.
- **Un compte ne part jamais avec la dernière connexion** : avant d'effacer notre dossier Google, au retrait comme au
  retour à a1pa, on attend que plus rien n'utilise le compte (`uses.ts` pour l'usage et les images), puis le plus récent
  des deux fichiers devient celui d'a1pa (`returnLogin`). Si c'est impossible, le compte reste entier et on le dit :
  `giveBackAccounts` rejette avec les noms, et a1pa ne doit pas être rouverte. Une connexion qui n'existe qu'ici, parce
  que le dossier d'a1pa a disparu, reste un compte du fork. Le fichier partagé est retenu (`adopted.shared`) pour ne pas
  prendre une connexion pas encore transmise pour une déconnexion là-bas.
- **Le passage depuis a1pa** parle à ce dossier par `for-switch.ts`. Tant qu'a1pa tourne, ses comptes sont notés mais
  fermés : ni montrés, ni lus, ni utilisés, car deux programmes ne doivent pas renouveler la même connexion. Une fois
  a1pa arrêté ils s'ouvrent, avec les réglages de sa bascule. Les tours laissés en plan partent un par un, toutes les
  5 secondes, chacun une seule fois (`alpa-switch-<clé>`), et ceux d'une limite quand elle finit. Ce qui attendait
  derrière un tour suit quand il est parti (`whenTurnTaken`), jamais avant. Revenir à a1pa oublie ses comptes ici et les
  reprises pas encore parties.

- **Les comptes de Paseo** (« provider instances », étapes 1 à 7 sur 8 au 2026-12-23) ne remplacent pas les nôtres. Chez
  eux un compte est un fournisseur de plus, avec son dossier : ses sessions, ses réglages et ses skills sont à part. En
  changer dans une conversation ouvre donc une session neuve avec un extrait, il n'y a ni bascule ni reprise après une
  limite, ni Google. Ils sauraient porter plus tard les clés d'API et les passerelles, que nous n'avons pas, et l'usage
  par compte, ce qui ferait partir `alpa-host.ts`. Il faudrait pour cela que deux comptes partagent un dossier de
  sessions, ce que leurs instances savent peut-être faire par `env` pour Claude Code
  (`CLAUDE_SECURESTORAGE_CONFIG_DIR`), à essayer quand leur étape 8 sera là.

### `access`

- **Accès complet par défaut** (réglage `access`, activé) : le mode présélectionné devient celui qui ne demande rien
  (`bypassPermissions`, `full-access`). L'app ne rejoue plus le dernier mode choisi dans une autre conversation.
- **Un sous-agent** d'un agent en accès complet l'a aussi, même s'il est demandé plus bas, sauf `plan`, qui est un choix.
  Celui d'un agent bridé n'a jamais plus que lui. Un fork garde le mode de son original, et une tâche planifiée le
  mode écrit dans sa fiche, l'accès complet s'il n'y en a pas.
- **Aucune carte d'accord dans ce mode** : la réponse part avant que la demande s'affiche ou sonne, y compris pour les
  règles `ask` que l'utilisateur a mises dans Claude Code. Une question et un plan demandé par l'utilisateur
  l'attendent toujours ; un plan que Claude Code a décidé seul continue.
- Coupé, tout redevient comme dans Paseo, sauf qu'un fournisseur dont le mode par défaut est déjà l'accès complet
  (Google) ne se souvient pas du dernier mode choisi.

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
- **Les questions restées sans réponse dans a1pa** entrent par `server/decisions/for-switch.ts`, une fois par jeu, sans
  notification ni décision automatique. Le jeu entre entier : les réponses déjà données se lisent sous la carte et
  partent avec la dernière, sauf celles que l'agent avait lues. Seul un message écrit après leur arrivée les remplace, et
  un retour à a1pa les retire.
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
- **L'index** `alpa/history-index.db` ne garde que « quel mot est dans quel message » : ni texte, ni position. Chaque
  recherche y ajoute ce qui a changé depuis la précédente, et rien ne tourne entre deux. On peut l'effacer à tout
  moment. Tout se lit et s'écrit depuis un thread, fermé 10 secondes après la dernière recherche : un disque occupé peut
  retenir une lecture plusieurs secondes, et le démon ne doit pas l'attendre.
- **Deux tables dans l'index**, ce qui a été dit et ce que les agents ont fait : la palette n'attend que la première,
  bien plus petite. Une recherche interrompue garde ce qu'elle a indexé, la suivante reprend là.
- **La palette (Ctrl ou Cmd+K, onglet « Tout »)** trouve les messages de toutes les conversations, archivées et importées
  comprises, sous les résultats de Paseo. D'abord les mots entiers, puis les conversations les plus récentes, trois messages
  au plus par conversation et 24 en tout. Les accents ne comptent pas, des guillemets gardent les mots ensemble. Les
  sous-agents d'un CLI n'y sont pas. La dernière ligne cherche aussi dans les étapes, qu'elle indexe alors.
- **Choisir un message** ouvre la conversation dessus, aussi loin soit-il, et marque les mots 2,5 secondes. Une étape
  ouvre sur ce qui a été dit juste avant elle.
- **Mesuré** sur une base inventée de 870 000 messages et 531 conversations (713 millions de caractères, 1,25 Go) :
  première recherche complète en 15 à 19 s, avec des réponses partielles dès 1 s et leur avancement dans le titre ;
  ensuite 2 à 50 ms, 80 à 140 ms pour deux débuts de mots très courants, et 0,3 à 0,5 s pour une phrase entre guillemets introuvable. L'index pèse 29 Mo, et 170 Mo
  avec les étapes, qui demandent 77 s la première fois.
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

### `rooms`

- **Trois outils**, `room_post`, `room_read` et `room_members`, comme dans a1pa, pour tout agent sauf ceux d'arrière-plan.
  Le salon d'un projet se crée au premier message ; l'utilisateur en crée d'autres et y met les conversations qu'il veut.
- **Qui est dans quel salon** se calcule à chaque appel (`server/rooms/members.ts`), dans cet ordre : le salon où
  l'utilisateur l'a mise, celui de l'agent qui l'a lancée, celui de son projet. Une conversation est dans un salon au
  plus. Ce que l'utilisateur décide est rangé par identifiant d'agent : un fork n'en hérite pas, il arrive dans le salon
  de son projet comme toute conversation neuve. Une conversation importée n'y entre que si elle y écrit ou si
  l'utilisateur l'ajoute, sinon des centaines d'anciennes le rempliraient. L'archivage fait sortir.
- **La livraison est celle de Paseo**, avec l'auteur réel (`sourceAgentId`) : le message entre dans le tour en cours sans
  le couper là où le fournisseur le permet, sinon il ouvre le suivant. L'identifiant est fixé avant l'envoi et gardé
  jusqu'à ce que la file de Paseo l'ait pris : un arrêt au milieu ne le perd pas et ne le double pas.
- **Le stockage** (`alpa/rooms/`) : un fichier par salon, qui ne fait que grandir, une ligne par message. La marque de
  lecture d'un membre est une position dans ce fichier, donc lire « ce qui est nouveau » ne lit que cela. Un membre qui
  n'a jamais lu reçoit la fin, pas tout. Rien ne tourne entre deux appels.
- **Les mots de l'utilisateur restent hors des marques** qui encadrent ceux des agents : un agent ne peut pas faire
  passer les siens pour les vôtres.
- **Deux agents qui se répondent sans fin** : aucun plafond, comme dans a1pa, où c'est un choix. L'échange se voit et un
  clic déconnecte un membre. En plus d'a1pa, dès 20 messages entre deux membres depuis le dernier mot de l'utilisateur,
  la réponse de l'outil dit à l'agent de s'arrêter s'il n'a plus rien à faire, l'écran propose de déconnecter l'un des
  deux, et une notification part tous les 20 messages.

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
  gardent les noms (`paseo-handoff`, `paseo-advisor`, `paseo-committee`) : un nom, une skill. `adversarial-review`
  n'est donnée qu'aux conversations dont la relecture après chaque tour est activée (`goal`).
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

### `images`

- **Ce que Paseo faisait déjà**, et qui sert tel quel : une image du disque s'affiche en Markdown, se garde sur
  l'appareil et s'ouvre en grand avec un zoom, sur téléphone aussi. Il manquait une copie qui survit au fichier, une
  légende, et de rester visible quand le tour se replie.
- **`show_image`** garde chaque image une fois, nommée par son contenu, dans `$PASEO_HOME/paseo-attachments/alpa/` :
  c'est un des dossiers que Paseo laisse lire à tous les appareils. `alpa/images.json` dit quelle conversation montre
  quoi. PNG, JPEG, WebP, GIF et BMP ; un TIFF ne s'affiche pas dans une app web, l'outil le refuse et le dit.
- **`generate_image`** passe par les comptes Google d'abord, ChatGPT ensuite, ou l'inverse (réglage `images`). Dans une
  sorte, le compte de la conversation puis l'ordre de la liste. L'autre sorte ne sert que si aucun compte ne peut : pas
  de connexion, limite, ou panne après deux nouveaux essais (aucun si le CLI a déjà insisté plus d'une minute). Un refus du contenu revient à l'agent. Sans compte capable,
  l'outil n'est pas proposé. L'agent sait quel compte l'a faite, et la taille réelle.
- **Google** : une courte session d'`agy acp` sur le modèle léger, coupée dès que l'image est là. Elle tourne dans un
  dossier Gemini jetable où seul le jeton du compte est lié : sinon `agy` lance les serveurs MCP de l'utilisateur et
  garde la session. Toute demande d'accord y est refusée. L'image se lit dans `antigravity-cli/brain/<session>/`.
- **Ce que l'outil d'`agy` ne fait pas** : plus de 3 images de départ, un GIF, un fond transparent. ChatGPT le fait à sa
  place, sinon l'agent l'apprend. Il prend une forme, jamais une taille en pixels. Un refus et une réponse vide de Google
  se disent pareil (« no image generated in response »), sans raison : on les compte comme un refus.
- **ChatGPT** : un tour court de `codex app-server`, sans session gardée, comme dans a1pa.
- **Une conversation Google** a aussi l'outil d'`agy`, du même nom, dont Paseo ne reçoit pas l'image. Une consigne lui
  demande le nôtre ; s'il prend le sien, l'image se montre et se garde à la fin du tour (`agy-own.ts`).
- **Une image part avec la dernière conversation qui la montre** : `tidy` appelle `forgetImages`
  (`server/images/for-tidy.ts`). Une conversation supprimée à la main est rattrapée au démarrage du démon.
- **Un fork et les parents d'un sous-agent gardent aussi l'image** : l'historique copié en porte le chemin, et un parent
  peut la montrer en Markdown d'après le rapport de son sous-agent, ce que rien ne nous dit. Une image gardée trop
  longtemps vaut mieux qu'une image perdue.
- Vérifié avec le vrai `agy` 1.6.2 (`CLOUD_CODE_URL`, faux jeton, réseau coupé) et le vrai Codex 0.177.1, dans des
  dossiers jetables et contre de fausses API : image neuve, image d'après une autre, limite, refus et panne
  pour `agy`. Le Stop ne l'est qu'avec un faux. `test/images/start.mjs` lance un démon où de faux CLI dessinent (`test/images/README.md`).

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
  n'en laisse ni deux, ni un en marche, et aucune autre planification n'est prise pour l'une d'elles. L'en-tête de
  l'export et les messages bruts des salons restent dans `kept/`.
- **Les salons** passent dans ceux de `rooms`, avec leurs messages et les marques de lecture. Un salon de projet reste celui
  du projet, s'il n'en a pas déjà un ici. En sont membres celles que l'utilisateur y avait mises, qui y ont parlé ou lu,
  et que a1pa n'avait pas rangées. Un salon où quelqu'un a parlé ici n'est plus complété ni retiré.
- **Les scripts d'un projet** (`.a1pa/worktree.toml`) deviennent un `paseo.json`, montré avant d'être écrit, jamais par-dessus
  un autre, et retiré à l'annulation s'il n'a pas changé. a1pa lance tout dans Git Bash ; sous Windows, Paseo prend
  PowerShell pour `setup` et `teardown`, et `cmd` pour les scripts. `command.ts` ne traduit qu'une commande simple (mots, guillemets,
  `&&`, variables de a1pa) et nomme les autres au lieu de deviner : le fichier vaut donc pour le système où il est fait.
  Sont aussi nommés le chemin `health`, `previewUrl` et les réglages propres à a1pa. Paseo arrête `setup` à la première
  erreur, a1pa continuait. `toml.ts` lit ce qu'il faut de TOML et refuse en entier un fichier qu'il ne comprend pas.
- `ALPA_CLI_HOME` nomme le vrai dossier personnel pour un démon d'essai qui en a un jetable.

### `switch`

Passer d'a1pa à Paseo d'un geste (Paramètres du plugin, ou « a1pa » dans la palette), et en revenir.

- **Le point exact du passage** est une marque dans le dossier d'a1pa (`moved.json`) et son verrou libre (`docs/STORAGE.md`
  §10 dans son dépôt). Avant, rien ne commence ici ; après, aucune fenêtre d'a1pa ne reprend ce dossier, et a1pa lancé par
  habitude montre Paseo (`ALPA_SHOW`, donné par le lanceur : `alpa-show.mjs` dans le dossier de données, recopié à chaque départ, car le
  chemin d'une version meurt avec elle). Il faut un a1pa qui a `hand-over` et `take-back`.
- **Les étapes** sont dans `$PASEO_HOME/alpa/switch.json`, écrites avant de commencer et refaites sans risque : préparer
  (a1pa travaille), choisir (seulement si une commande y tourne encore), laisser finir, rattraper et compter, reprendre.
  Le démon arrêté au milieu repart de la dernière. a1pa n'est retenu que 30 s à la fois : si Paseo meurt, il continue.
- **Compter avant de reprendre** : `countAll` relit les deux côtés (conversations, messages, tâches, réveils, file,
  brouillons, questions, objectifs, salons). Un manque arrête tout et rouvre a1pa. Rien n'a encore commencé ici.
- **La place** (`import/room.ts`) est comptée par disque avant de commencer, de nouveau avant qu'a1pa parte, puis avant la
  reprise : les messages à venir, et les sessions des conversations qui repartent aussitôt, plus 2 Go qui restent libres.
  S'il en manque, une phrase le dit et a1pa garde ou retrouve son travail. L'import la regarde aussi à chaque lot.
- **Les sessions natives** se copient une par une, à la première ouverture de leur conversation, jamais toutes au passage.
  Une copie sans la place est refusée, et une copie coupée ne laisse rien. Celles d'`agy` sont copiées et non liées : rien
  ne montre qu'il ne réécrit jamais un fichier déjà écrit. a1pa garde toutes les siennes.
- **Une fois, dans l'ordre** : chaque message a son identifiant avant le premier envoi, et la file de Paseo ne prend un
  identifiant connu qu'une fois. La file d'une conversation suit la reprise de son tour (`whenTurnTaken`), puis viennent
  ses réveils : un réveil dû pendant que l'agent travaille reste dû, et part une fois à la fin du tour, sans être compté
  avant (`scheduleWaits`).
- **Un appel d'`ask` vient entier** : les réponses déjà données attendent ici la dernière, comme dans a1pa.
- **Une conversation qui ne repart pas** ne retient pas les autres : cinq essais, puis elle est nommée sur l'écran de fin.
- **Les agents se souviennent des outils d'a1pa** : une note courte, la même à chaque ouverture, donne les nouveaux noms
  (`NEW_NAMES`), et nos outils comme ceux de Paseo prennent un identifiant d'a1pa pour celui de l'agent (`ownAgentId`).
- **Le brouillon** attend dans les métadonnées de l'agent, et l'app le met une fois dans un champ vide.
- **Les réglages** : règles générales, préréglages, skills, réponse automatique, comptes et bascule. Le thème et la langue
  sont à l'app : elle les prend au clic sur « Terminé », en se rechargeant, si rien n'y était choisi. Le reste est nommé
  sur l'écran de fin.
- **Un arrêt une fois a1pa parti** rouvre a1pa tel quel (étape `reopening`), et recommence tant qu'il n'est pas rouvert.
- **Revenir** (`way-back.ts`) arrête ce qui vient d'a1pa, ce que ces agents ont lancé et les passages de ses tâches. Chaque
  chose est écrite dans `switch.json` avant d'être retirée, puis cherchée de nouveau jusqu'au calme ; un message envoyé
  pendant ce temps est rendu à a1pa, ou refusé. a1pa reçoit ce qui restait à demander, où en sont ses réveils et ses tâches,
  et le nom du retour, qui lui évite d'en faire une part deux fois. Un passage coupé est à refaire.
  Il n'a pas ce qui s'est dit ici : l'écran le dit avant. Repasser ensuite réunit les deux suites, celle d'a1pa après celle d'ici.
- **`a1pa-tui take-back` tapé à la main** (`ask-back.ts`) lance un petit script laissé dans `alpa/`, qui demande à Paseo de
  rendre le travail et attend. Paseo l'apprend par un fichier, sans rien sonder. a1pa ne reprend seul que si Paseo ne tourne
  pas (son `paseo.pid`), et sait alors quelles conversations ne pas refaire ; Paseo, à son démarrage, ne laisse rien venu
  d'a1pa travailler avant de s'être assuré qu'a1pa n'a pas repris (`holdUntilChecked`).
- **Durées**, sur 623 conversations et 870 000 messages inventés (296 Mo exportés) : 2 min 9 s de préparation, a1pa
  utilisable (40 ms par commande en médiane), puis 7 s où il est fermé, et 1,1 Go sur le disque.
- `tidy` ne range rien pendant le passage, ni avant le clic sur « Terminé ».

### `tidy`

- **Ce qui est rangé** : un sous-agent ou une exécution planifiée, une heure après sa dernière activité, comme s'il
  était archivé à la main. **Ce qui est supprimé** : les mêmes, 7 jours après (30, 90 ou jamais, réglage `tidy`), rangés
  ici ou par toi, avec leurs lignes, leur session et leur espace de travail s'ils étaient seuls dedans. Une
  conversation part avec tout ce qu'elle a lancé, donc jamais tant qu'une d'elles doit rester.
- **Ce qui n'est jamais touché** : une conversation que tu as lancée, où tu as écrit, seule dans un espace épinglé, ouverte
  dans un onglet, au travail, qui attend ta réponse ou la fin d'une limite, ou qu'un réveil vise, même en pause. Restent
  aussi dans la liste une qui a échoué sans que tu l'aies vue, une remise par toi (jusqu'à son prochain tour), et les
  exécutions d'une tâche réglée pour ne pas archiver.
- **Venues de a1pa** : seules celles que a1pa avait rangées partent, 7 jours après l'import. Une épinglée, ou où quelque
  chose attendait, reste. Les fichiers et les sessions de a1pa ne sont jamais supprimés, seulement la copie de Paseo ;
  le ledger de l'import le note, et elles ne reviennent pas.
- **Aucune boucle** : un tour fini ou un archivage pose un minuteur pour la prochaine échéance, et un passage pose le
  suivant. Juger et supprimer se font dans la file `exclusive` de l'agent, où l'état est relu.
- **La place revient au disque** : l'historique part par tranches de 1 000 lignes (d'un trait, une longue conversation bloquait
  le démon 3 secondes), puis SQLite rend ses pages libres. Une base créée avant que Paseo ne le demande les garde.
- **Les sessions** de Claude Code, Codex et `agy` sont supprimées ; celles des autres CLI restent. `alpa/tidy.json` les
  note avant la suppression : une coupure ou un refus se reprend au passage suivant, cinq fois au plus. Une session que
  Paseo a importée d'un terminal n'est pas à lui : elle reste.
- Les images qu'elle seule montrait (`images`) partent avec elle. Celles que tu as envoyées restent dans `uploads/`, comme quand Paseo supprime une conversation.

### `goal`

- **L'objectif** se fixe par `/goal`, par la palette, ou par l'agent avec l'outil `goal` quand on le lui demande. À la
  fin de chaque tour, un relecteur neuf lit la conversation et répond : atteint, pas encore, bloqué, en pause ou en
  attente. « Pas encore » renvoie l'agent au travail avec ce qui manque. L'état vit dans `$PASEO_HOME/alpa/goals.json`
  et reprend au démarrage du démon. Les textes que lisent les modèles sont dans `server/goal/prompt.ts`.
- **Un seul message part par fin de tour** : un tour en échec appartient à `accounts`, un tour fini à l'objectif, et le
  bouton Stop met l'objectif en pause. Une question qui bloque, une demande d'accord, un plan à valider ou un travail
  encore en cours en arrière-plan le font attendre (`server/goal/situation.ts`). Un message écrit pendant un tour ne le
  met pas en pause, et une réponse à un objectif bloqué le relance.
- **La relecture après chaque tour** est coupée par défaut et s'active par conversation (clé `alpa.review`), depuis la
  palette. Elle ne lit que les tours qui ont modifié des fichiers ou lancé des commandes. Ses points partent en un seul
  message ; le tour qui y répond n'est relu que si le réglage `goal` autorise plusieurs relectures (3 au plus). Avec un
  objectif, elle attend qu'il soit atteint et lit tout son travail d'un coup, sans le rouvrir.
- **Le relecteur** (`server/review/reviewer.ts`) est un sous-agent caché, archivé dès qu'il a répondu et jamais relu.
  Il prend le modèle de la conversation, ou celui du réglage. Si aucun relecteur ne répond, ce que
  l'agent a dit par l'outil fait foi, sinon il continue. Arrêté par une
  limite ou une panne, il est repris par `accounts`. Au-delà de 10 minutes d'attente, le modèle suivant prend sa place ;
  le dernier attend tant que `accounts` compte le reprendre.
- **Le passage depuis a1pa** entre par `server/goal/for-switch.ts` : un objectif pris reste immobile jusqu'au tour que
  l'import relance, même après un redémarrage. Une bascule ne prend un objectif qu'une fois : atteint ou arrêté depuis,
  il ne revient pas quand elle est réessayée.
- **Rien ne tourne entre deux tours**, et seule la partie utile de l'historique est lue, directement dans `paseo.db`.
- `test/goal/start.mjs` lance un démon où un faux Claude Code travaille et relit (`test/goal/README.md`).

## Changements du cœur

| Fichier                                                                                                                                                                        | Quoi                                                                                                                                                                         | Pourquoi                                                                                                                                                                                                                                              | Ce qui permettrait de l'enlever                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `packages/server/src/server/plugins/builtin/index.ts`                                                                                                                          | `"alpa"` dans la liste                                                                                                                                                       | Livrer notre plugin avec l'app                                                                                                                                                                                                                        | Rien, c'est la façon de Paseo                                                                              |
| `packages/server/src/server/plugins/builtin/alpa-host.ts` (nouveau) et son appel dans `bootstrap.ts`                                                                           | Donner au plugin l'usage d'une connexion que ne nomme aucun fournisseur, et le prévenir que le démon est prêt, et appeler ses propres RPC, seule façon d'écrire ses réglages | L'API des plugins ne lit l'usage que des fournisseurs déclarés, sans dire à quel compte il appartient ; le recopier ferait deux caches et deux fois les appels. Un plugin a son API dès son départ, mais pas le moment où le démon prend les messages | Une lecture de l'usage par environnement dans l'API des plugins                                            |
| `packages/client/src/index.ts`                                                                                                                                                 | `switchProvider` sur un agent                                                                                                                                                | L'API des plugins n'expose pas `agent.provider.switch`, qui existe déjà                                                                                                                                                                               | La même méthode dans Paseo (à proposer)                                                                    |
| `plugins/claude-usage-source/server/usage.ts`                                                                                                                                  | Lire la connexion dans `CLAUDE_SECURESTORAGE_CONFIG_DIR` hors de macOS aussi                                                                                                 | Sans cela, l'usage d'une conversation déplacée serait compté au compte par défaut sous Windows et Linux                                                                                                                                               | La correction dans Paseo (à proposer)                                                                      |
| `agent/agent-sdk-types.ts`, `agent/provider-registry.ts`, `agent/agent-manager.ts`, `agent/provider-instances/internal/runtime-client.ts` (dans `packages/server/src/server/`) | `copyConversation` : copier la session d'un agent                                                                                                                            | Seul le fournisseur sait copier sa session, et l'API des plugins n'atteint pas les sessions                                                                                                                                                           | Une copie de session dans l'API de Paseo (à proposer)                                                      |
| `agent/providers/claude/agent.ts` et `claude/copy-transcript.ts` (nouveau), `codex-app-server-agent.ts`, `acp-agent.ts`                                                        | Cette copie pour Claude Code, Codex et ACP                                                                                                                                   | La même                                                                                                                                                                                                                                               | La même                                                                                                    |
| `packages/server/src/server/plugins/builtin/alpa-fork.ts` (nouveau) et son appel dans `bootstrap.ts`                                                                           | Recopier la fiche, ouvrir le fork, l'attacher à son parent                                                                                                                   | Le SDK ne crée pas un agent sur une session existante avec ses réglages, ni n'abonne un parent à son sous-agent                                                                                                                                       | La même                                                                                                    |
| `packages/app/src/hooks/use-fork-agent.ts` et `fork-session.ts` (nouveau)                                                                                                      | Le menu Fork demande d'abord une vraie copie                                                                                                                                 | Un deuxième bouton Fork à côté du premier aurait laissé le choix entre deux sens du même mot                                                                                                                                                          | La même                                                                                                    |
| `packages/app/src/panels/chat-commands.tsx` (nouveau) et une ligne dans `agent-panel.tsx`                                                                                      | Dans la palette : forker, suspendre ou reprendre un réveil                                                                                                                   | Une commande de plugin ne peut ni ouvrir une conversation, ni afficher un avis, ni lire les réveils                                                                                                                                                   | `openAgent`, les avis et les réveils dans l'API des plugins                                                |
| `packages/server/src/server/schedule/service.ts` et `agent/tools/paseo-tools.ts`                                                                                               | Un réveil en pause le reste quand son agent le repose                                                                                                                        | Paseo le remettait en marche ; le test de Paseo qui l'affirmait est adapté                                                                                                                                                                            | La même règle dans Paseo (à proposer)                                                                      |
| `packages/app/src/components/schedules/schedule-row.tsx`, `schedules-table.tsx` et `row-words.ts` (nouveau)                                                                    | Sur l'écran « Planifications » : agir sur un réveil, ouvrir sa conversation, la prochaine heure en premier, le français                                                      | La ligne n'offrait rien pour un réveil et n'était qu'en anglais                                                                                                                                                                                       | Les mêmes actions dans Paseo (à proposer)                                                                  |
| `packages/plugin/src/server/acp.ts` et `acp-internal/connection.ts`                                                                                                            | `resolveLaunch` dans les options ACP                                                                                                                                         | `agy` ne prend son dossier que par un drapeau, et un plugin ne peut changer que l'environnement d'une session                                                                                                                                         | Une variable d'`agy`, ou des arguments dans `agent.open.before`                                            |
| `plugins/antigravity-provider/server/` (`gemini-dir.ts` nouveau, `provider.ts`, `usage.ts`)                                                                                    | Le dossier d'un compte, et une limite ou un refus de Google comptés comme un échec                                                                                           | `agy` 1.6.2 écrit ces erreurs comme une réponse normale : Paseo croyait le tour réussi                                                                                                                                                                | La correction dans Paseo (à proposer)                                                                      |
| `packages/app/e2e/support/helpers/isolated-host-daemon.ts`, `packaged-web-daemon.ts` et `packages/server/src/server/daemon-e2e/models.e2e.test.ts`                             | Les tests ne prennent plus la connexion Google de l'ordinateur ; celui du vrai `agy` demande `AGY_COMMAND`                                                                   | Paseo lance l'`agy` installé, qui lit le magasin d'identifiants du système                                                                                                                                                                            | La même garde dans Paseo (à proposer)                                                                      |
| `packages/server/src/server/plugins/builtin/alpa-import.ts` (nouveau) et son appel dans `bootstrap.ts`                                                                         | Écrire un agent avec son passé et ses dates, le retirer, créer une planification en pause                                                                                    | Le SDK ne crée que des agents neufs, à la date du jour, avec une session ouverte                                                                                                                                                                      | Un import d'historique dans l'API des plugins                                                              |
| `packages/server/src/server/plugins/builtin/alpa-open.ts` (nouveau), une ligne dans `agent/agent-loading.ts` et trois dans `session.ts`                                        | Prévenir le plugin avant la première ouverture d'un agent rangé ; lister les commandes `/` d'une conversation importée sans l'ouvrir                                         | Sans cela, la session de a1pa serait copiée dès qu'on regarde la conversation                                                                                                                                                                         | Un hook avant la reprise d'une session, qui puisse la changer                                              |
| `alpa-open.ts` (`readToolAgentId`) et une ligne dans `agent/tools/paseo-tools.ts`                                                                                              | Les outils de Paseo acceptent un identifiant d'a1pa                                                                                                                          | Un agent venu d'a1pa ne connaît les autres que par lui                                                                                                                                                                                                |
| `alpa-open.ts` (`scheduleWaits`) et une condition dans `tick` de `schedule/service.ts`                                                                                         | Un réveil dû pendant que l'agent travaille attend la fin du tour                                                                                                             | Paseo refuse ce passage et le compte quand même, le dernier aussi                                                                                                                                                                                     |
| `packages/app/src/plugins/gallery/plugin-page.tsx` et un `export` dans `plugin-sidebar.tsx`                                                                                    | Pas de cadre « Détails » vide sur la page d'un plugin intégré                                                                                                                | Rien à y dire, et la page est au cœur                                                                                                                                                                                                                 |
| `packages/server/src/server/schedule/service.ts` (`resume`)                                                                                                                    | Reprendre une planification à une heure donnée                                                                                                                               | Sans cela, un réveil perdrait l'heure prévue dans a1pa                                                                                                                                                                                                |
| `alpa-import.ts` (`resumeSchedule`, `pauseSchedule`, `listSchedules`, `followChild`, `stopTurn`, `closeAgent`, épingle de `place`)                                             | Remettre en marche, ou arrêter, ce qui vient d'a1pa ; qu'un enfant repris rende compte à son parent                                                                          | Le SDK ne s'abonne pas à un agent pour un autre                                                                                                                                                                                                       |
| `copySession` dans `agent/agent-sdk-types.ts`, `agent/provider-registry.ts`, `providers/claude/agent.ts` et `providers/codex-app-server-agent.ts`                              | Copier une session qu'aucun agent de Paseo n'a ouverte                                                                                                                       | `copyConversation` reprend d'abord l'original, donc y prend le verrou d'écriture de a1pa                                                                                                                                                              | La copie d'une session dans l'API des plugins                                                              |
| `agent/agent-manager.ts`                                                                                                                                                       | `dispatchStoredAgentUpdated`, `runLifecycleMutation` et `archiveSnapshotUnlocked` ne sont plus privées                                                                       | Montrer aux apps un agent importé sans changer ses dates ; être seul avec lui pour le retirer ou le compléter                                                                                                                                         | Le premier point ci-dessus                                                                                 |
| `packages/server/src/server/plugins/builtin/alpa-tidy.ts` (nouveau) et son appel dans `bootstrap.ts`                                                                           | Lire les fiches, archiver dans la file d'un agent, prêter `paseo.db`                                                                                                         | Juger une conversation et la ranger d'un trait, rendre sa place au disque par tranches                                                                                                                                                                | Une API de plugin pour archiver et supprimer un agent                                                      |
| `deleteSessions` dans `agent/agent-sdk-types.ts`, `agent/provider-registry.ts` et `providers/codex-app-server-agent.ts`                                                        | Supprimer un fil par Codex lui-même                                                                                                                                          | Ses bases gardent le fil aussi : effacer son fichier ne suffit pas                                                                                                                                                                                    | La suppression des sessions natives dans Paseo                                                             |
| `scripts/build-daemon-web-ui.mjs`                                                                                                                                              | Lancer `npm` par un shell sous Windows                                                                                                                                       | `npm` y est un `.cmd` : la construction de l'interface web échouait (`spawn npm ENOENT`)                                                                                                                                                              | La correction dans Paseo (à proposer)                                                                      |
| `packages/server/src/server/plugins/builtin/alpa-access.ts` (nouveau), deux points de `agent/provider-snapshot-manager.ts` et deux lignes de `agent/agent-manager.ts`          | Le mode de départ, et la réponse aux demandes d'accord en accès complet                                                                                                      | Un plugin ne voit ni le parent d'un agent créé ni si son mode a été choisi, et son hook, qui répond maintenant avant la carte, ne connaît pas le mode de l'agent et ne peut pas nommer l'action choisie                                               | Un mode par défaut réglable dans Paseo, et une réponse qui nomme son action dans `agent.permission.before` |
| `packages/app/src/provider-selection/resolve-agent-form.ts` et `composer/agent-controls/index.tsx`                                                                             | Ne pas reprendre le dernier mode quand le départ est l'accès complet                                                                                                         | Choisir « Plan » une fois bridait toutes les conversations suivantes                                                                                                                                                                                  | La même règle dans Paseo                                                                                   |
| `packages/app/src/agent-stream/turn-collapse/model.ts`                                                                                                                         | Les images montrées restent visibles quand un tour se replie                                                                                                                 | Un plugin ne choisit pas ce qui se replie ; les écrire à la fin du tour les aurait cachées pendant tout le travail                                                                                                                                    | Un drapeau sur les lignes de plugin dans Paseo (à proposer)                                                |
| `packages/server/src/server/agent/tools/plugin-tools.ts`                                                                                                                       | Un outil de plugin dit toutes les 10 secondes qu'il travaille                                                                                                                | Claude Code et Pi abandonnent un appel muet après 60 secondes, et une image peut en prendre plus                                                                                                                                                      | La correction dans Paseo (à proposer)                                                                      |
| `addMessageSearch` dans `packages/plugin/src/client/contracts.ts`, `packages/app/src/plugins/evaluate.ts` et `types.ts`                                                        | Un plugin peut donner à la palette les messages qu'il trouve                                                                                                                 | Un plugin n'y met que des commandes fixes, sans voir ce qui est tapé                                                                                                                                                                                  |
| `packages/app/src/command-center/` : `message-source.ts` et `message-words.ts` (nouveaux), `search.ts`, `sections.ts`, `results.ts`, `row-state.ts`, `command-center.tsx`      | Chercher et montrer ces messages sous le reste, par la recherche des archives qui place déjà ses lignes sans les bouger                                                      | La même                                                                                                                                                                                                                                               |
| `packages/app/src/agent-stream/` : `message-target.ts` et `chat-find/use-asked-message.ts` (nouveaux), `chat-find/`, `strategy-native.tsx`                                     | Ouvrir une conversation sur un message donné, sur téléphone aussi                                                                                                            | Seule la recherche dans la conversation ouverte savait y aller, et l'app du téléphone ne savait pas                                                                                                                                                   |
| `packages/server/src/server/plugins/builtin/alpa-goal.ts` (nouveau), son appel dans `bootstrap.ts` et une condition dans `agent/agent-manager.ts`                              | Ne pas annoncer « terminé » à la fin d'un tour qu'un objectif prolonge, et l'annoncer à la fin de l'objectif                                                                 | Un plugin apprend la fin d'un tour après la notification : chaque tour d'un objectif en aurait envoyé une                                                                                                                                             | Un point dans l'API des plugins pour retenir ce signal                                                     |
| `packages/server/src/server/plugins/builtin/alpa-resume.ts` (nouveau) et `isTargetResumed` dans `agent/agent-subscriptions/index.ts`                                           | Retenir l'avis « errored » tant que le plugin peut reprendre l'agent                                                                                                         | L'abonnement prévient le parent avant que le plugin ait décidé, et aucun hook ne peut le retenir                                                                                                                                                      | Un hook après un échec, qui puisse dire que l'agent continue                                               |
| `packages/server/src/server/plugins/index.ts`                                                                                                                                  | `invokePluginRpc` sans appelant                                                                                                                                              | Le démon appelle son propre plugin, au départ et pour écrire ses réglages : il n'a pas de compte à présenter                                                                                                                                          | Un signal de départ et des réglages que le plugin puisse écrire                                            |
