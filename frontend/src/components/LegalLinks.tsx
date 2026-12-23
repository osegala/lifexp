import { Alert, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { legalUrls } from "../config/legal";
import { uiTheme as ui } from "../theme/theme";

export default function LegalLinks({ includeSupport = false }: { includeSupport?: boolean }) {
  const links = [
    { label: "Privacy Policy", url: legalUrls.privacy },
    { label: "Terms of Use (Apple EULA)", url: legalUrls.terms },
    ...(includeSupport ? [{ label: "Support", url: legalUrls.support }] : []),
  ];
  return <View style={styles.links}>
    {links.map(({ label, url }) => <Pressable key={url} accessibilityRole="link" accessibilityLabel={label}
      onPress={() => { void Linking.openURL(url).catch(() => Alert.alert("Could not open link", `Please try again, or visit ${url} in your browser.`)); }}
      style={styles.target}>
      <Text style={styles.label}>{label}</Text>
    </Pressable>)}
  </View>;
}

const styles = StyleSheet.create({
  links: { flexDirection: "row", flexWrap: "wrap", columnGap: ui.spacing.md },
  target: { minHeight: 44, justifyContent: "center", paddingVertical: ui.spacing.sm },
  label: { ...ui.type.caption, color: ui.colors.primary, textDecorationLine: "underline", flexShrink: 1 },
});
