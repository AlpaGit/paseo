import { useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import type { LeftOut as Left } from "../../shared/import/contracts.js";
import { messages } from "./messages.js";

export function LeftOut({ left, keptIn }: { left: readonly Left[]; keptIn: string }) {
  const { t } = useTranslation(messages);
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((current) => !current), []);

  function describe({ kind, detail }: Left): string {
    switch (kind) {
      case "account":
        return t("leftAccount", { detail: detail ?? "" });
      case "room":
        return t("leftRoom", { count: Number(detail ?? 0) });
      case "goal":
        return t("leftGoal", { detail: detail ?? "" });
      case "queue":
        return t("leftQueue", { detail: detail ?? "0" });
      case "work_list":
        return t("leftWorkList");
      case "ended_schedule":
        return t("leftEnded");
      case "unread_schedule":
        return t("leftUnread", { detail: detail ?? "0" });
    }
  }

  return (
    <SettingsSection title={t("left")}>
      <SettingsCard>
        <SettingsAction
          label={t("leftCount", { count: left.length })}
          hint={t("leftHint", { folder: keptIn })}
          actionLabel={t(open ? "close" : "open")}
          onPress={toggle}
        />
        {open
          ? left.map((item) => (
              <SettingsRow
                key={`${item.kind}:${item.id}`}
                label={item.title || t("timers")}
                hint={describe(item)}
              />
            ))
          : null}
      </SettingsCard>
    </SettingsSection>
  );
}
