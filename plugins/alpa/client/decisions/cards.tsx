import { useAgent, useRpc, useTranslation } from "@getpaseo/plugin/client";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  acceptRecommended,
  answerQuestion,
  AUTO_KEY,
  dismissQuestion,
  retryDelivery,
  setChatAuto,
  startNext,
  type Answer,
  type ChatDecisions,
  type PendingSet,
  type Question,
} from "../../shared/decisions/contracts.js";
import { answerWords } from "../../shared/decisions/questions.js";
import { IconButton, TextButton } from "./button.js";
import { messages } from "./messages.js";
import { QuestionCard } from "./question-card.js";
import type { DecisionsSource } from "./state.js";
import { useStyles, type Theme } from "./styles.js";

interface OpenQuestion {
  key: string;
  set: PendingSet;
  index: number;
  question: Question;
}

interface DecisionCardsProps extends Pick<PluginHostProps, "theme" | "layout"> {
  chat: ChatDecisions;
  source: DecisionsSource;
}

/**
 * What a chat waits for, one question at a time. A question leaves with its answer and the next one
 * takes its place, so the block never grows past one card.
 */
export function DecisionCards({ chat, source, theme, layout }: DecisionCardsProps) {
  const { t } = useTranslation(messages);
  const { compact } = layout;
  const styles = useStyles(theme, compact);
  const { agentId } = chat;
  const answer = useRpc(answerQuestion);
  const dismiss = useRpc(dismissQuestion);
  const run = useRun();
  const drafts = useRef(new Map<string, string>());
  const [position, setPosition] = useState(0);
  const open = useMemo(
    () =>
      chat.sets.flatMap((set) =>
        set.open.map(
          ({ index, question }): OpenQuestion => ({
            key: `${set.id}/${index}`,
            set,
            index,
            question,
          }),
        ),
      ),
    [chat],
  );
  const shown = Math.min(position, open.length - 1);
  const current = open[shown];

  const onAnswer = useCallback(
    async (given: Answer) => {
      if (!current) return;
      await answer({ agentId, setId: current.set.id, index: current.index, answer: given });
    },
    [agentId, answer, current],
  );
  const onDismiss = useCallback(() => {
    if (current) run(dismiss({ agentId, setId: current.set.id, index: current.index }));
  }, [agentId, current, dismiss, run]);
  const onDraft = useCallback(
    (text: string) => {
      if (current) drafts.current.set(current.key, text);
    },
    [current],
  );

  if (!current)
    return chat.unsent ? (
      <View style={styles.block}>
        <Unsent agentId={agentId} theme={theme} compact={compact} />
      </View>
    ) : null;
  return (
    <View style={styles.block}>
      <QuestionCard
        key={current.key}
        question={current.question}
        theme={theme}
        compact={compact}
        draft={drafts.current.get(current.key)}
        onDraft={onDraft}
        onAnswer={onAnswer}
      >
        <View style={styles.tools}>
          <Pager
            position={shown}
            total={open.length}
            theme={theme}
            compact={compact}
            onMove={setPosition}
          />
          <IconButton
            icon="X"
            label={t("dismiss")}
            theme={theme}
            compact={compact}
            onPress={onDismiss}
          />
        </View>
      </QuestionCard>
      <Given set={current.set} theme={theme} compact={compact} />
      {chat.unsent ? <Unsent agentId={agentId} theme={theme} compact={compact} /> : null}
      <Shortcuts chat={chat} open={open} source={source} theme={theme} compact={compact} />
    </View>
  );
}

/** Runs a call the user asked for and says when it failed. */
function useRun(): (call: Promise<unknown>) => void {
  const toast = useToast();
  return useCallback(
    (call) => {
      call.catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : String(error)),
      );
    },
    [toast],
  );
}

interface PartProps {
  theme: Theme;
  compact: boolean;
}

/** What the user answered in the same call: it leaves with the question that shows. */
function Given({ set, ...rest }: PartProps & { set: PendingSet }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(rest.theme, rest.compact);
  if (set.given.length === 0) return null;
  return (
    <View style={styles.given}>
      {set.given.map(({ question, answer }, index) => (
        // oxlint-disable-next-line react/no-array-index-key
        <Text key={`${index}/${question.text}`} numberOfLines={2} style={styles.muted}>
          {question.text} <Text style={styles.text}>{answerWords(question, answer)}</Text>
        </Text>
      ))}
      <Text style={styles.muted}>{t("together")}</Text>
    </View>
  );
}

function Pager({
  position,
  total,
  onMove,
  ...rest
}: PartProps & { position: number; total: number; onMove(position: number): void }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(rest.theme, rest.compact);
  const back = useCallback(() => onMove((position + total - 1) % total), [onMove, position, total]);
  const forth = useCallback(() => onMove((position + 1) % total), [onMove, position, total]);
  if (total < 2) return null;
  return (
    <>
      <IconButton icon="ChevronLeft" label={t("previous")} onPress={back} {...rest} />
      <Text style={styles.position}>{t("position", { position: position + 1, total })}</Text>
      <IconButton icon="ChevronRight" label={t("following")} onPress={forth} {...rest} />
    </>
  );
}

function Unsent({ agentId, ...rest }: PartProps & { agentId: string }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(rest.theme, rest.compact);
  const retry = useRpc(retryDelivery);
  const run = useRun();
  const onRetry = useCallback(() => run(retry({ agentId })), [agentId, retry, run]);
  return (
    <View style={styles.unsent}>
      <Text style={styles.text}>{t("unsent")}</Text>
      <TextButton label={t("retry")} onPress={onRetry} {...rest} />
    </View>
  );
}

function Shortcuts({
  chat,
  open,
  source,
  ...rest
}: PartProps & { chat: ChatDecisions; open: readonly OpenQuestion[]; source: DecisionsSource }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(rest.theme, rest.compact);
  const { agentId } = chat;
  const accept = useRpc(acceptRecommended);
  const setAuto = useRpc(setChatAuto);
  const run = useRun();
  const auto = useChatAuto(agentId, source);
  const advised = open.filter(({ question }) => question.choices.some((it) => it.recommended));
  const onAccept = useCallback(
    () => run(accept({ agentId, setIds: chat.sets.map((set) => set.id) })),
    [accept, agentId, chat, run],
  );
  const onAuto = useCallback(() => run(setAuto({ agentId, on: true })), [agentId, run, setAuto]);
  const offersAll = advised.length > 1;
  const offersAuto = !auto && advised.some(({ question }) => !question.blocks);
  if (!offersAll && !offersAuto) return null;
  return (
    <View style={styles.links}>
      {offersAll ? <TextButton label={t("acceptAll")} onPress={onAccept} {...rest} /> : null}
      {offersAuto ? <TextButton label={t("autoOn")} onPress={onAuto} {...rest} /> : null}
    </View>
  );
}

/** Whether this chat's recommendations are taken on their own: its choice, else the setting. */
export function useChatAuto(agentId: string, source: DecisionsSource): boolean {
  const everywhere = source.useAuto();
  const chosen = useAgent(agentId, (agent) => agent.metadata[AUTO_KEY]);
  return typeof chosen === "boolean" ? chosen : everywhere;
}

/** The step the agent said it would take, once it rests. */
export function NextStep({ chat, theme, layout }: Omit<DecisionCardsProps, "source">) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const { agentId } = chat;
  const status = useAgent(agentId, (agent) => agent.status);
  const start = useRpc(startNext);
  const run = useRun();
  const set = chat.sets.find((candidate) => candidate.next !== null);
  const setId = set?.id;
  const onStart = useCallback(() => {
    if (setId) run(start({ agentId, setId }));
  }, [agentId, run, setId, start]);
  if (!set?.next || status === "running" || status === "initializing") return null;
  return (
    <Pressable accessibilityRole="button" onPress={onStart} style={styles.next}>
      <Icon name="Play" size={14} color={theme.colors.foreground} />
      <Text style={styles.nextText}>{t("continueWith", { next: set.next })}</Text>
    </Pressable>
  );
}
