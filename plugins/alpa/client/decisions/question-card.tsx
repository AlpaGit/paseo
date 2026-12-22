import { useTranslation } from "@getpaseo/plugin/client";
import { Icon, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View, type TextInputProps } from "react-native";
import type { Answer, Choice, Question } from "../../shared/decisions/contracts.js";
import { recommendedAnswer } from "../../shared/decisions/questions.js";
import { Button, useHover } from "./button.js";
import { messages } from "./messages.js";
import { useStyles, type Theme } from "./styles.js";

/** A card takes the place of the one just answered: the second click of a double click is not for it. */
const SETTLE_MS = 400;

interface QuestionCardProps {
  question: Question;
  /** The answer to change, where several choices start from it. */
  current?: Answer;
  theme: Theme;
  compact: boolean;
  /** What the user typed so far, kept by the owner while another question shows. */
  draft?: string;
  onDraft?(text: string): void;
  onAnswer(answer: Answer): Promise<unknown>;
  /** Controls beside the question. */
  children?: ReactNode;
}

/** One question: a click answers it, or the user's own words do. It never takes the focus. */
export function QuestionCard({
  question,
  current,
  theme,
  compact,
  draft = "",
  onDraft,
  onAnswer,
  children,
}: QuestionCardProps) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, compact);
  const toast = useToast();
  const [shownAt] = useState(Date.now);
  const [sending, setSending] = useState(false);

  const send = useCallback(
    async (answer: Answer) => {
      if (Date.now() - shownAt < SETTLE_MS) return;
      setSending(true);
      try {
        await onAnswer(answer);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
      setSending(false);
    },
    [onAnswer, shownAt, toast],
  );
  const shared = { question, theme, compact, disabled: sending, onAnswer: send };
  const ownWords = <OwnWords {...shared} draft={draft} onDraft={onDraft} />;

  return (
    <View style={styles.card} testID="decision-card">
      <View style={styles.heading}>
        <Text selectable style={styles.question}>
          {question.text}
        </Text>
        {children}
      </View>
      {question.context ? (
        <Text selectable style={styles.muted}>
          {question.context}
        </Text>
      ) : null}
      {question.blocks ? (
        <View style={styles.note}>
          <Icon name="Hand" size={14} color={theme.colors.statusWarning} />
          <Text style={styles.noteText}>{t("blocks")}</Text>
        </View>
      ) : null}
      <View style={styles.choices}>
        {question.multiple ? (
          <SeveralChoices current={current} {...shared}>
            {ownWords}
          </SeveralChoices>
        ) : (
          <>
            <OneChoice {...shared} />
            {ownWords}
          </>
        )}
      </View>
    </View>
  );
}

interface AnswerProps {
  question: Question;
  theme: Theme;
  compact: boolean;
  disabled: boolean;
  onAnswer(answer: Answer): Promise<void>;
}

function OneChoice({ question, onAnswer, ...rest }: AnswerProps) {
  const pick = useCallback(
    (index: number) => void onAnswer({ kind: "picked", choices: [index] }),
    [onAnswer],
  );
  return question.choices.map((choice, index) => (
    <ChoiceRow key={choice.label} choice={choice} index={index} onPick={pick} {...rest} />
  ));
}

function SeveralChoices({
  question,
  current,
  onAnswer,
  children,
  ...rest
}: AnswerProps & { current?: Answer; children: ReactNode }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(rest.theme, rest.compact);
  const [picked, setPicked] = useState<readonly number[]>(() => {
    const start = current ?? recommendedAnswer(question);
    return start?.kind === "picked" ? start.choices : [];
  });
  const toggle = useCallback(
    (index: number) =>
      setPicked((before) =>
        before.includes(index)
          ? before.filter((other) => other !== index)
          : [...before, index].sort((left, right) => left - right),
      ),
    [],
  );
  const confirm = useCallback(
    () => void onAnswer({ kind: "picked", choices: [...picked] }),
    [onAnswer, picked],
  );
  return (
    <>
      {question.choices.map((choice, index) => (
        <ChoiceRow
          key={choice.label}
          choice={choice}
          index={index}
          checked={picked.includes(index)}
          onPick={toggle}
          {...rest}
        />
      ))}
      {children}
      <View style={styles.buttons}>
        <Button
          primary
          label={t("confirm")}
          theme={rest.theme}
          compact={rest.compact}
          disabled={rest.disabled || picked.length === 0}
          onPress={confirm}
        />
      </View>
    </>
  );
}

function ChoiceRow({
  choice,
  index,
  checked,
  theme,
  compact,
  disabled,
  onPick,
}: {
  choice: Choice;
  index: number;
  /** Absent when a click answers at once. */
  checked?: boolean;
  theme: Theme;
  compact: boolean;
  disabled: boolean;
  onPick(index: number): void;
}) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, compact);
  const { hovered, ...hover } = useHover();
  const pick = useCallback(() => onPick(index), [index, onPick]);
  return (
    <Pressable
      accessibilityRole={checked === undefined ? "button" : "checkbox"}
      aria-checked={checked}
      disabled={disabled}
      onPress={pick}
      {...hover}
      style={hovered ? styles.choiceActive : styles.choice}
    >
      {checked === undefined ? null : (
        <View style={checked ? styles.boxChecked : styles.box}>
          {checked ? <Icon name="Check" size={12} color={theme.colors.surface1} /> : null}
        </View>
      )}
      <View style={styles.grow}>
        <Text style={styles.text}>{choice.label}</Text>
        {choice.detail ? <Text style={styles.muted}>{choice.detail}</Text> : null}
      </View>
      {choice.recommended ? <Text style={styles.muted}>{t("recommended")}</Text> : null}
    </Pressable>
  );
}

type KeyPress = Parameters<NonNullable<TextInputProps["onKeyPress"]>>[0];

function OwnWords({
  question,
  theme,
  compact,
  disabled,
  draft,
  onDraft,
  onAnswer,
}: AnswerProps & { draft: string; onDraft?(text: string): void }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, compact);
  const { hovered, ...hover } = useHover();
  const [text, setText] = useState(draft);
  const mustWrite = question.choices.length === 0;
  const [writing, setWriting] = useState(mustWrite || draft !== "");
  const write = useCallback(() => setWriting(true), []);
  const change = useCallback(
    (next: string) => {
      setText(next);
      onDraft?.(next);
    },
    [onDraft],
  );
  const words = text.trim();
  const send = useCallback(() => {
    if (words) void onAnswer({ kind: "own", text: words });
  }, [onAnswer, words]);
  const onKeyPress = useMemo(() => {
    // A phone's return key adds a line; its button sends.
    if (compact) return undefined;
    return (event: KeyPress) => {
      const { key, shiftKey } = event.nativeEvent as { key: string; shiftKey?: boolean };
      if (key !== "Enter" || shiftKey) return;
      event.preventDefault();
      send();
    };
  }, [compact, send]);

  if (!writing)
    return (
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        onPress={write}
        {...hover}
        style={hovered ? styles.choiceActive : styles.choice}
      >
        <Text style={styles.muted}>{t("ownWords")}</Text>
      </Pressable>
    );
  return (
    <View style={styles.own}>
      <TextInput
        multiline
        // Only after the user asked to write: a card that appears leaves the focus where it is.
        autoFocus={!mustWrite && draft === ""}
        accessibilityLabel={t("ownWords")}
        placeholder={t("ownWordsPlaceholder")}
        placeholderTextColor={theme.colors.foregroundMuted}
        defaultValue={draft}
        editable={!disabled}
        onChangeText={change}
        onKeyPress={onKeyPress}
        style={styles.input}
      />
      <Button
        primary
        label={t("send")}
        theme={theme}
        compact={compact}
        disabled={disabled || !words}
        onPress={send}
      />
    </View>
  );
}
