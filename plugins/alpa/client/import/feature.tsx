import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { IMPORT_ROW, importRowSchema } from "../../shared/import/contracts.js";
import { messages } from "./messages.js";
import { ImportedRow } from "./row.js";
import { ImportScreen } from "./screen.js";

const SCREEN = "import";

export function contributeImport(client: PluginClientContext): PluginCleanup {
  const removers = [
    client.addSettingsScreen({
      id: SCREEN,
      title: messages.message("title"),
      icon: "Import",
      Component: ImportScreen,
    }),
    client.addCommandCenterItem({
      id: "import",
      title: messages.message("commandTitle"),
      icon: "Import",
      keywords: ["a1pa", "import", "importer", "migration", "conversations"],
      context: "global",
      onSelect: ({ openSettings }) => openSettings(SCREEN),
    }),
    client.addTimelineRenderer({ ...IMPORT_ROW, schema: importRowSchema, Component: ImportedRow }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
