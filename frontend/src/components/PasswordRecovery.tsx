import { useRef, useState } from "react";
import { StyleSheet, Text } from "react-native";
import { cognitoAuth } from "../auth/cognito";
import { authErrorMessage } from "../auth/errors";
import { uiTheme as ui } from "../theme/theme";
import AuthFrame from "./ui/AuthFrame";
import { PrimaryButton, SecondaryButton } from "./ui/Buttons";
import LifeInput from "./LifeInput";
import LegalLinks from "./LegalLinks";

export default function PasswordRecovery({ initialEmail, onBack }: { initialEmail: string; onBack: () => void }) {
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"request" | "confirm" | "done">("request");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function submit() {
    if (pending.current) return;
    if (!email.trim()) { setError("Enter your account email."); return; }
    if (step === "confirm" && (!code.trim() || password.length < 8)) {
      setError("Enter your reset code and a new password with at least 8 characters."); return;
    }
    pending.current = true; setBusy(true); setError("");
    try {
      if (step === "request") {
        await cognitoAuth.resetPassword(email.trim());
        setStep("confirm");
      } else {
        await cognitoAuth.confirmResetPassword(email.trim(), code.trim(), password);
        setCode(""); setPassword(""); setStep("done");
      }
    } catch (error) {
      setError(authErrorMessage(error, step === "request" ? "resetPassword" : "confirmResetPassword"));
    } finally { pending.current = false; setBusy(false); }
  }

  return <AuthFrame title={step === "done" ? "Password updated" : "Reset your password"}
    subtitle={step === "done" ? "Log in with your new password." : step === "confirm" ? "Check your email for a reset code." : "We’ll send a reset code to your account email."}>
    {step === "request" ? <>
      <Text style={styles.label}>Email</Text>
      <LifeInput tone="parchment" accessibilityLabel="Account email" value={email} onChangeText={setEmail}
        autoCapitalize="none" keyboardType="email-address" textContentType="emailAddress" editable={!busy} />
    </> : step === "confirm" ? <>
      <Text style={styles.copy}>If your account can receive a reset code, use the latest code sent to {email.trim()}.</Text>
      <Text style={styles.label}>Reset code</Text>
      <LifeInput tone="parchment" accessibilityLabel="Reset code" value={code} onChangeText={setCode}
        keyboardType="number-pad" textContentType="oneTimeCode" editable={!busy} />
      <Text style={styles.label}>New password</Text>
      <LifeInput tone="parchment" accessibilityLabel="New password" value={password} onChangeText={setPassword}
        secureTextEntry textContentType="newPassword" editable={!busy} />
      <Text style={styles.copy}>Use 8+ characters with uppercase, lowercase, a number, and a symbol.</Text>
    </> : null}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {step !== "done" ? <PrimaryButton title={busy ? "Please wait…" : step === "request" ? "Send reset code" : "Save new password"}
      disabled={busy} onPress={() => void submit()} /> : null}
    {step === "confirm" ? <SecondaryButton title="Start again" disabled={busy} onPress={() => { setCode(""); setPassword(""); setError(""); setStep("request"); }} /> : null}
    <SecondaryButton title="Back to login" disabled={busy} onPress={onBack} />
    <LegalLinks />
  </AuthFrame>;
}

const styles = StyleSheet.create({
  label: { ...ui.type.label, color: ui.colors.text, marginTop: ui.spacing.sm },
  copy: { ...ui.type.caption, color: ui.colors.secondaryText },
  error: { ...ui.type.caption, color: ui.colors.danger },
});
