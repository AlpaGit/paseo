import { useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useMemo, useRef } from "react";
import { Text, View, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import type { ScrollView as NativeScrollView } from "react-native";
import type { Post } from "../../shared/rooms/contracts.js";
import { TextButton } from "../decisions/button.js";
import { messages } from "./messages.js";
import { useStyles } from "./styles.js";

type Surface = Pick<PluginScreenProps, "theme" | "layout">;

/** Closer to the end than this, the thread follows what comes. */
const NEAR_END = 80;

/** What was said, the last words in sight until the user scrolls up. */
export function Posts({
  posts,
  onOlder,
  theme,
  layout,
}: Surface & { posts: readonly Post[]; onOlder: (() => void) | null }) {
  const { t } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const scroller = useRef<NativeScrollView>(null);
  const isAtEnd = useRef(true);
  const onScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    isAtEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < NEAR_END;
  }, []);
  const follow = useCallback(() => {
    if (isAtEnd.current) scroller.current?.scrollToEnd({ animated: false });
  }, []);
  return (
    <ScrollView
      ref={scroller}
      style={styles.posts}
      contentContainerStyle={styles.postsBody}
      keyboardShouldPersistTaps="handled"
      scrollEventThrottle={100}
      onScroll={onScroll}
      onContentSizeChange={follow}
      onLayout={follow}
    >
      {onOlder ? (
        <TextButton label={t("older")} theme={theme} compact={layout.compact} onPress={onOlder} />
      ) : null}
      {posts.map((post) => (
        <PostView key={post.at} post={post} theme={theme} layout={layout} />
      ))}
    </ScrollView>
  );
}

const PostView = memo(function PostView({ post, theme, layout }: Surface & { post: Post }) {
  const { t, locale } = useTranslation(messages);
  const styles = useStyles(theme, layout.compact);
  const { author, time, text } = post;
  const when = useMemo(() => shortTime(time, locale), [locale, time]);
  return (
    <View style={styles.post}>
      <View style={styles.postHead}>
        <Text style={styles.strong}>{author.kind === "user" ? t("you") : `@${author.name}`}</Text>
        <Text style={styles.muted}>{when}</Text>
      </View>
      <Markdown>{text}</Markdown>
    </View>
  );
});

/** The hour alone for today, with the day before it otherwise. */
export function shortTime(time: number, locale: string): string {
  const date = new Date(time);
  const hour = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return hour;
  return `${date.toLocaleDateString(locale, { day: "numeric", month: "short" })} ${hour}`;
}
