import { useTranslation } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import type { FoundRoom } from "../../shared/import/contracts.js";
import { messages } from "./messages.js";

const STATES = {
  grown: "stateGrown",
  here: "stateHere",
  continued: "stateContinued",
  removed: "stateRemoved",
} as const;

export function Rooms({ rooms }: { rooms: readonly FoundRoom[] }) {
  const { t } = useTranslation(messages);
  return (
    <SettingsSection title={t("rooms")}>
      <SettingsCard>
        {rooms.map(({ id, title, messages: count, state }) => (
          <SettingsRow
            key={id}
            label={title}
            hint={state === "new" ? t("roomNew", { count }) : t(STATES[state])}
          />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
