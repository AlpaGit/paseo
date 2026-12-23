import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import {
  goBack,
  lookBack,
  readAppSettings,
  seeSwitch,
  type Leftover,
  type SwitchState,
} from "../../shared/switch/contracts.js";
import { useAct } from "./act.js";
import { takeAppSettings } from "./app-settings.js";
import { MainAction } from "./main-action.js";
import { messages } from "./messages.js";
import type { Theme } from "./styles.js";

/** What only the user can finish, before what has no place here. */
const NEEDS_THE_USER: ReadonlySet<Leftover["kind"]> = new Set([
  "account_signed_out",
  "account_folder_gone",
  "account_not_shared",
  "not_started",
]);

interface Look {
  theme: Theme;
  compact: boolean;
}

export function Done({ state, ...look }: Look & { state: SwitchState }) {
  const { t, locale } = useTranslation(messages);
  const number = new Intl.NumberFormat(locale);
  const { counts, goesOn, waiting, leftovers, seen } = state;
  const came = counts
    .filter(({ there }) => there > 0)
    .map(({ what, there }) => t(`count_${what}`, { count: there, total: number.format(there) }));
  const [mine, others] = useMemo(
    () => [
      leftovers.filter(({ kind }) => NEEDS_THE_USER.has(kind)),
      leftovers.filter(({ kind }) => !NEEDS_THE_USER.has(kind)),
    ],
    [leftovers],
  );
  return (
    <>
      <SettingsSection title={t("title")}>
        <SettingsCard>
          {seen ? (
            <SettingsRow label={t("allHere")} hint={came.join(", ")} />
          ) : (
            <Unseen came={came.join(", ")} {...look} />
          )}
          {goesOn > 0 ? (
            <SettingsRow
              label={t("goesOn", { count: goesOn })}
              hint={waiting > 0 ? t("goesOnWaiting", { count: waiting }) : undefined}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
      {mine.length > 0 ? <Leftovers title={t("needsYou")} leftovers={mine} /> : null}
      {others.length > 0 ? <NoPlace leftovers={others} /> : null}
      <Back />
    </>
  );
}

function Unseen({ came, ...look }: Look & { came: string }) {
  const { t } = useTranslation(messages);
  const act = useAct();
  const see = useRpc(seeSwitch);
  const settings = useRpc(readAppSettings);
  const onSeen = useCallback(
    () =>
      void act(async () => {
        const [own] = await Promise.all([settings({}), see({})]);
        if (own) takeAppSettings(own);
      }),
    [act, see, settings],
  );
  return (
    <MainAction
      {...look}
      label={t("allHere")}
      hint={came}
      actionLabel={t("seen")}
      onPress={onSeen}
    />
  );
}

function Leftovers({ title, leftovers }: { title: string; leftovers: readonly Leftover[] }) {
  return (
    <SettingsSection title={title}>
      <SettingsCard>
        <LeftoverRows leftovers={leftovers} />
      </SettingsCard>
    </SettingsSection>
  );
}

function LeftoverRows({ leftovers }: { leftovers: readonly Leftover[] }) {
  const { t } = useTranslation(messages);
  return leftovers.map(({ kind, what }) => (
    <SettingsRow
      key={`${kind}:${what}`}
      label={what || t(kind === "colors" ? "left_name_colors" : "left_name_switch_strategy")}
      hint={t(`left_${kind}`)}
    />
  ));
}

function NoPlace({ leftovers }: { leftovers: readonly Leftover[] }) {
  const { t } = useTranslation(messages);
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((current) => !current), []);
  return (
    <SettingsSection title={t("noPlace")}>
      <SettingsCard>
        <SettingsAction
          label={t("noPlaceCount", { count: leftovers.length })}
          hint={t("noPlaceHint")}
          actionLabel={t(open ? "close" : "open")}
          onPress={toggle}
        />
        {open ? <LeftoverRows leftovers={leftovers} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

/** The first press says what a1pa would miss, the second goes. */
function Back() {
  const { t } = useTranslation(messages);
  const act = useAct();
  const look = useRpc(lookBack);
  const back = useRpc(goBack);
  const [missed, setMissed] = useState<{ goneOn: number; born: number } | null>(null);
  const onPress = useCallback(() => {
    void act(async () => {
      if (missed) await back({});
      else setMissed(await look({}));
    });
  }, [act, back, look, missed]);
  const hint = missed
    ? t(missed.born > 0 ? "backMissesBorn" : "backMisses", {
        goneOn: t("chats", { count: missed.goneOn }),
        born: t("chats", { count: missed.born }),
      })
    : t("backHint");
  return (
    <SettingsSection title={t("backTitle")}>
      <SettingsCard>
        <SettingsAction
          label={t("back")}
          hint={hint}
          actionLabel={t(missed ? "backConfirm" : "backAction")}
          onPress={onPress}
        />
      </SettingsCard>
    </SettingsSection>
  );
}
