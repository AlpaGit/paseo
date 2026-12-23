import { SettingsRow, type SettingsActionProps } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "react-native";
import { useStyles, type Theme } from "./styles.js";

/** A `SettingsAction` whose button is the one thing to do on the page. */
export function MainAction({
  actionLabel,
  onPress,
  theme,
  compact,
  ...row
}: SettingsActionProps & { theme: Theme; compact: boolean }) {
  const styles = useStyles(theme, compact);
  return (
    <SettingsRow {...row}>
      <Pressable accessibilityRole="button" onPress={onPress} style={styles.main}>
        <Text style={styles.mainText}>{actionLabel}</Text>
      </Pressable>
    </SettingsRow>
  );
}
