import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { Pressable, Text } from "react-native";
import { useStyles, type Theme } from "./styles.js";

interface ButtonProps {
  label: string;
  theme: Theme;
  compact: boolean;
  disabled?: boolean;
  onPress(): void;
}

export function Button({
  label,
  theme,
  compact,
  disabled = false,
  primary = false,
  onPress,
}: ButtonProps & { primary?: boolean }) {
  const styles = useStyles(theme, compact);
  const enabled = primary ? styles.buttonPrimary : styles.button;
  const text = primary && !disabled ? styles.buttonPrimaryText : styles.text;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={disabled ? styles.buttonDisabled : enabled}
    >
      <Text style={text}>{label}</Text>
    </Pressable>
  );
}

export function TextButton({ label, theme, compact, disabled = false, onPress }: ButtonProps) {
  const styles = useStyles(theme, compact);
  const { hovered, ...hover } = useHover();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      {...hover}
      style={styles.link}
    >
      <Text style={hovered ? styles.text : styles.muted}>{label}</Text>
    </Pressable>
  );
}

export function IconButton({
  icon,
  label,
  theme,
  compact,
  disabled = false,
  onPress,
}: ButtonProps & { icon: string }) {
  const styles = useStyles(theme, compact);
  const { hovered, ...hover } = useHover();
  const color = hovered ? theme.colors.foreground : theme.colors.foregroundMuted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      {...hover}
      style={styles.tool}
    >
      <Icon name={icon} size={16} color={color} />
    </Pressable>
  );
}

export function useHover() {
  const [hovered, setHovered] = useState(false);
  const onHoverIn = useCallback(() => setHovered(true), []);
  const onHoverOut = useCallback(() => setHovered(false), []);
  return { hovered, onHoverIn, onHoverOut };
}
