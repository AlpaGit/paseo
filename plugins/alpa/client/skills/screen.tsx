import { usePaseo, useAgent, useTranslation, type PluginHostProps } from "@getpaseo/plugin/client";
import type { PluginScreenProps, PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Loading,
  Modal,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import type { SkillView } from "../../shared/skills/contracts.js";
import { useChoices, type Choices } from "./choices.js";
import { Detail } from "./detail.js";
import { Editor } from "./editor.js";
import { messages } from "./messages.js";
import { useAct, useProjects, useRefresh, useSkills, type Scope } from "./queries.js";
import { useStyles } from "./styles.js";
import { useWords, type Words } from "./words.js";

type Surface = Pick<PluginHostProps, "theme" | "layout">;

const EVERYWHERE = "";
const TOGETHER = new Set([
  "decisions",
  "parallel-agents",
  "paseo-handoff",
  "paseo-advisor",
  "paseo-committee",
  "orchestrator",
]);

export function SkillsSettings({ theme, layout }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  const { data: projects } = useProjects();
  const [projectId, setProjectId] = useState(EVERYWHERE);
  const scope = useMemo(
    () => ({ projectId: projectId === EVERYWHERE ? null : projectId, agentId: null }),
    [projectId],
  );
  const options = useMemo(
    () => [
      { value: EVERYWHERE, label: t("everywhere") },
      ...(projects ?? []).map((project) => ({
        value: project.projectId,
        label: project.projectCustomName ?? project.projectDisplayName,
      })),
    ],
    [projects, t],
  );
  return (
    <>
      <SettingsSection title={t("title")}>
        <SettingsCard>
          <SettingsSelect
            label={t("where")}
            hint={t("whereHint")}
            value={projectId}
            options={options}
            onValueChange={setProjectId}
          />
        </SettingsCard>
      </SettingsSection>
      <Skills scope={scope} theme={theme} layout={layout} />
    </>
  );
}

/** The same choices for one chat, opened from the Command Center. */
export function ChatSkillsScreen({ params, theme, layout }: PluginScreenProps) {
  const agentId = params.agentId ?? "";
  const title = useAgent(agentId, (agent) => agent.title);
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const scope = useMemo(() => ({ projectId: null, agentId }), [agentId]);
  const paseo = usePaseo();
  const toast = useToast();
  const act = useAct();
  const apply = useCallback(async () => {
    if (await act(() => paseo.agents.ref(agentId).reload())) toast.show(t("applied"));
  }, [act, agentId, paseo, t, toast]);
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.screenBody}>
      <SettingsSection title={title ?? t("chatTitle")}>
        <SettingsCard>
          <SettingsAction
            label={t("apply")}
            hint={t("applyHint")}
            actionLabel={t("applyNow")}
            onPress={apply}
          />
        </SettingsCard>
      </SettingsSection>
      <Skills scope={scope} theme={theme} layout={layout} />
    </ScrollView>
  );
}

function Skills({ scope, ...surface }: Surface & { scope: Scope }) {
  const words = useWords(scope);
  const { t, number } = words;
  const { data, isError } = useSkills(scope);
  const state = useChoices(scope);
  const refresh = useRefresh();
  const retry = useCallback(() => void refresh(), [refresh]);
  const [opened, setOpened] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const close = useCallback(() => setOpened(null), []);
  const add = useCallback(() => setAdding(true), []);
  if (isError) return <Trouble label={t("loadFailed")} action={t("retry")} onPress={retry} />;
  if (state.status === "invalid")
    return <Trouble label={t("invalid")} action={t("reset")} onPress={state.reset} />;
  if (!data || state.status === "loading") return <Loading />;
  const { skills, tokens } = data;
  const list = { skills, choices: state.choices, words, onOpen: setOpened };
  const open = skills.find(({ name }) => name === opened);
  const weight = tokens === null ? undefined : t("weight", { tokens: number(tokens) });
  return (
    <>
      <SettingsSection title={t("work")} info={weight}>
        <Rows group="work" {...list} />
      </SettingsSection>
      <SettingsSection title={t("together")}>
        <Rows group="together" {...list} />
      </SettingsSection>
      <SettingsSection title={t("yours")}>
        <Rows group="yours" {...list}>
          <SettingsAction
            label={t("add")}
            hint={t("addHint", { folder: data.folder })}
            actionLabel={t("addAction")}
            onPress={add}
          />
        </Rows>
      </SettingsSection>
      {open ? (
        <Detail
          key={open.name}
          skill={open}
          scope={scope}
          choices={state.choices}
          words={words}
          onClose={close}
          {...surface}
        />
      ) : null}
      {adding ? <Add words={words} onOpenChange={setAdding} {...surface} /> : null}
    </>
  );
}

type Group = "work" | "together" | "yours";

function groupOf({ name, origin }: SkillView): Group {
  if (origin === "own") return "yours";
  return TOGETHER.has(name) ? "together" : "work";
}

function Rows({
  group,
  skills,
  choices,
  words,
  onOpen,
  children,
}: {
  group: Group;
  skills: readonly SkillView[];
  choices: Choices;
  words: Words;
  onOpen(name: string): void;
  children?: React.ReactNode;
}) {
  const shown = skills.filter((skill) => groupOf(skill) === group);
  return (
    <SettingsCard>
      {shown.map((skill) => (
        <Row key={skill.name} skill={skill} choices={choices} words={words} onOpen={onOpen} />
      ))}
      {children}
    </SettingsCard>
  );
}

function Row({
  skill,
  choices,
  words,
  onOpen,
}: {
  skill: SkillView;
  choices: Choices;
  words: Words;
  onOpen(name: string): void;
}) {
  const open = useCallback(() => onOpen(skill.name), [onOpen, skill.name]);
  return (
    <SettingsAction
      label={skill.name}
      hint={words.state(skill) ?? words.about(skill)}
      actionLabel={words.choice(skill, choices)}
      onPress={open}
    />
  );
}

function Add({
  words,
  onOpenChange,
  ...surface
}: Surface & { words: Words; onOpenChange(open: boolean): void }) {
  const styles = useStyles(surface.theme, surface.layout.compact);
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  return (
    <Modal title={words.t("newTitle")} open onOpenChange={onOpenChange}>
      <Modal.Content scrollable={false} contentContainerStyle={styles.editing}>
        <Editor
          name={null}
          source={words.t("template")}
          words={words}
          onClose={close}
          {...surface}
        />
      </Modal.Content>
    </Modal>
  );
}

function Trouble({ label, action, onPress }: { label: string; action: string; onPress(): void }) {
  const { t } = useTranslation(messages);
  return (
    <SettingsSection title={t("title")}>
      <SettingsCard>
        <SettingsAction label={label} actionLabel={action} onPress={onPress} />
      </SettingsCard>
    </SettingsSection>
  );
}
