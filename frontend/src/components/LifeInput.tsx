import { useRef, useState } from "react";
import { Platform, Pressable, TextInput, StyleSheet, View, type TextInputProps } from "react-native";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { colors, radius, spacing, uiTheme as ui } from "../theme/theme";
import { isFocusVisible } from "../utils/focus";
import FantasyMaterial from "./ui/FantasyMaterial";

export default function LifeInput({ tone = "legacy", style, onFocus, onBlur, onPointerDown, secureTextEntry, ...props }: TextInputProps & { tone?: "legacy" | "parchment" }) {
  const [focused, setFocused] = useState(false);
  const [visible, setVisible] = useState(false);
  const inputRef = useRef<TextInput>(null);
  const restoreFocus = useRef(false);
  const toggle = secureTextEntry ? <Pressable accessibilityRole="button"
    accessibilityLabel={visible ? "Hide password" : "Show password"} aria-pressed={visible}
    disabled={props.editable === false} style={styles.visibility}
    onPressIn={event => {
      restoreFocus.current = inputRef.current?.isFocused() ?? false;
      if (Platform.OS === "web") event.preventDefault();
    }}
    onPress={() => {
      setVisible(current => !current);
      if (restoreFocus.current) inputRef.current?.focus();
    }}>
    <MaterialCommunityIcons name={visible ? "eye-off-outline" : "eye-outline"} size={22}
      color={tone === "parchment" ? ui.colors.secondaryText : colors.mutedText} accessible={false} />
  </Pressable> : null;
  if (tone === "legacy") {
    const input = <TextInput ref={inputRef} placeholderTextColor={colors.mutedText} selectionColor={colors.accent}
      autoCapitalize={secureTextEntry ? "none" : undefined} autoCorrect={secureTextEntry ? false : undefined}
      {...props} secureTextEntry={secureTextEntry ? !visible : secureTextEntry}
      onFocus={onFocus} onBlur={onBlur} onPointerDown={onPointerDown} style={[styles.input, style, secureTextEntry && styles.password]} />;
    return secureTextEntry ? <View>{input}{toggle}</View> : input;
  }
  return <View style={[styles.field, focused && styles.focused, focused && Platform.OS === "web" && styles.webFocused]}>
    <FantasyMaterial kind="input" opacity={props.editable === false ? 0.75 : 1} />
    <TextInput ref={inputRef} placeholderTextColor={ui.colors.subduedText} selectionColor={ui.colors.gold} underlineColorAndroid="transparent"
      autoCapitalize={secureTextEntry ? "none" : undefined} autoCorrect={secureTextEntry ? false : undefined}
      {...props} secureTextEntry={secureTextEntry ? !visible : secureTextEntry}
      onPointerDown={event => { setFocused(false); onPointerDown?.(event); }}
      onFocus={event => { setFocused(Platform.OS !== "web" || isFocusVisible(event)); onFocus?.(event); }}
      onBlur={event => { setFocused(false); onBlur?.(event); }}
      style={[styles.input, styles.parchment, style, styles.clear, Platform.OS === "web" && styles.webClear, secureTextEntry && styles.password]} />
    {toggle}
  </View>;
}

const styles = StyleSheet.create({
  password: { paddingRight: 52 },
  visibility: { position: "absolute", right: 4, top: 4, bottom: 4, minHeight: 44, width: 44, zIndex: 2, alignItems: "center", justifyContent: "center" },
  field: { minHeight: 52, borderRadius: 8, borderWidth: 1, borderColor: "transparent" },
  focused: { borderColor: ui.colors.focus },
  webFocused: { outlineColor: ui.colors.focus, outlineStyle: "solid", outlineWidth: 1, outlineOffset: 1 },
  parchment: { color: ui.colors.text, borderRadius: ui.radius.md, minHeight: 50, paddingHorizontal: 16, paddingVertical: 12 },
  clear: { position: "relative", zIndex: 1, backgroundColor: "transparent", borderWidth: 0 },
  webClear: { outlineWidth: 0 },
  input: { backgroundColor: colors.cardLight, color: colors.text, borderWidth: 1, borderColor: colors.border,
    borderRadius: radius.md, padding: spacing.md, fontSize: 16 },
});
