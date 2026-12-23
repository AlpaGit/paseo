import { randomBytes } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { PluginCleanup } from "@getpaseo/plugin";
import { settingsRpc } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { IMPORT_KEY } from "../../shared/import/contracts.js";
import {
  cancelSwitch,
  followSwitch,
  goBack,
  lookAtSwitch,
  lookBack,
  readAppSettings,
  seeSwitch,
  startSwitch,
  switchAtRest,
  switchNow,
} from "../../shared/switch/contracts.js";
import { accountsForSwitch, whenTurnTaken } from "../accounts/for-switch.js";
import { alpaHost } from "../accounts/host.js";
import { resolveHome } from "../accounts/store.js";
import { giveBackQuestions, takeQuestions } from "../decisions/for-switch.js";
import { followGoal, pauseGoals, takeGoal } from "../goal/for-switch.js";
import { theImporter } from "../import/for-tidy.js";
import { findImportHost, importHost } from "../import/host.js";
import { projectKeyOf, readCatalog } from "../import/paseo.js";
import { requireRoom } from "../import/room.js";
import { whenDaemonStarts } from "../start.js";
import { ownAgentId } from "./a1pa-ids.js";
import { a1paApp } from "./a1pa-app.js";
import { shareSwitch } from "./for-tidy.js";
import { followAskBack, writeAskBack } from "./ask-back.js";
import { closeTo, holdUntilChecked, isBeingChecked, isReturning } from "./gate.js";
import { SwitchJournal } from "./journal.js";
import { appSettingsOf, carrySettings, type SettingWriter } from "./settings.js";
import { Switcher } from "./switcher.js";
import { NEW_NAMES } from "./words.js";

/** Only a setting that was never chosen here is written. */
const writeSetting: SettingWriter = async (id, values) => {
  const host = alpaHost();
  const { read, write } = settingsRpc(id);
  const { revision } = read.output.parse(await host?.call(read.name, {})) as { revision?: string };
  if (revision === "missing") await host?.call(write.name, { revision, values });
};

/** `ALPA_SHOW`: what shows this app when a1pa is started by habit, as a JSON list of words. */
function showWords({ ALPA_SHOW: words }: NodeJS.ProcessEnv): string[] {
  try {
    const read: unknown = JSON.parse(words ?? "[]");
    return Array.isArray(read) ? read.map(String) : [];
  } catch {
    return [];
  }
}

export function contributeSwitch(server: PluginServerContext): PluginCleanup {
  const { env } = process;
  const home = resolveHome(env);
  let current: Switcher | null = null;
  const checked = holdUntilChecked();
  const ready = SwitchJournal.open(home).then((journal) => {
    // Cut on the way back: what came from a1pa stays closed until it is there.
    closeTo(journal.data.stage === "returning" ? (journal.data.back?.agents ?? []) : []);
    if (journal.data.stage === "idle") checked();
    current = new Switcher({
      journal,
      importer: theImporter(),
      host: importHost,
      a1pa: a1paApp(env, showWords(env)),
      parts: () => ({
        accounts: accountsForSwitch(),
        takeQuestions: ({ agentId, workspaceId }, id, { next, questions }, askedAt) =>
          takeQuestions(agentId, workspaceId, { id, askedAt, next, questions }),
        giveBackQuestions,
        takeGoal: async (paseo, { agentId, goal }, moveId) =>
          goal ? takeGoal(paseo, agentId, goal, moveId) : false,
        followGoal,
        pauseGoals,
        carrySettings: async (paseo, header) =>
          carrySettings(paseo, header, {
            home,
            catalog: await readCatalog(paseo),
            write: writeSetting,
          }),
      }),
      catalog: readCatalog,
      projectKeyOf,
      requireRoom: (needs) => requireRoom(needs),
      home,
      writeAskBack: (data) => writeAskBack(home, data),
      followAskBack: (onAsked) => followAskBack(home, onAsked),
      checked,
      now: Date.now,
      newId: () => randomBytes(4).toString("hex"),
      wait: (ms, signal) =>
        setTimeout(ms, undefined, { signal, ref: false }).catch(() => undefined),
    });
    return current;
  });
  // Every entry point awaits it and reports its failure.
  ready.catch((error: unknown) => console.warn("[switch] its journal does not read", error));

  const stops = [
    shareSwitch(ready),
    whenTurnTaken(async ({ agentId }) => (await ready).turnTaken(agentId)),
    findImportHost()?.setAgentIdReader(ownAgentId),
    findImportHost()?.setScheduleHold(({ target: { agentId } }) => {
      if (isBeingChecked()) return true;
      return (
        agentId !== undefined &&
        (isReturning(agentId) || current?.isFirstWorkComing(agentId) === true)
      );
    }),
    checked,
    whenDaemonStarts((paseo) => {
      ready
        .then((switcher) => switcher.daemonStarted(paseo))
        .catch((error: unknown) => console.warn("[switch] could not go on", error));
    }),
  ];

  server.addHook("agent.open.before", async ({ request }) => {
    if (request.metadata[IMPORT_KEY] === undefined || !(await ready).isHere) return;
    return { ...request, appendSystemPrompt: [...(request.appendSystemPrompt ?? []), NEW_NAMES] };
  });

  server.handle(followSwitch, async (_input, { push }) =>
    (await ready).follow((state) => void push(state)),
  );
  server.handle(lookAtSwitch, async () => (await ready).plan());
  server.handle(startSwitch, async ({ files }, { paseo }) => {
    await (await ready).start(paseo, files);
    return {};
  });
  server.handle(switchNow, async (_input, { paseo }) => {
    await (await ready).choose(paseo, true);
    return {};
  });
  server.handle(switchAtRest, async (_input, { paseo }) => {
    await (await ready).choose(paseo, false);
    return {};
  });
  server.handle(cancelSwitch, async () => {
    await (await ready).cancel();
    return {};
  });
  server.handle(seeSwitch, async () => {
    await (await ready).see();
    return {};
  });
  server.handle(lookBack, async (_input, { paseo }) => (await ready).lookBack(paseo));
  server.handle(goBack, async (_input, { paseo }) => {
    await (await ready).goBack(paseo);
    return {};
  });
  server.handle(readAppSettings, async () => {
    if (!(await ready).isHere) return null;
    return appSettingsOf((await theImporter().read()).header);
  });

  return async () => {
    for (const stop of stops) stop?.();
    await (await ready).stop();
  };
}
