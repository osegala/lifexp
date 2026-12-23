import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import AuthFrame from "../components/ui/AuthFrame";
import LegalLinks from "../components/LegalLinks";
import LifeButton from "../components/LifeButton";
import LifeInput from "../components/LifeInput";
import { useAuth } from "../context/AuthContext";
import { useGameFeedback } from "../context/GameFeedbackContext";
import { resendRegistrationCode } from "../auth/cognito";
import { authErrorMessage } from "../auth/errors";
import { uiTheme as ui } from "../theme/theme";
import type { User } from "../types";

export type AdventureRegistration = {
  displayName: string; email: string; subject: string | null; verified: boolean;
  onStart(email: string): Promise<void>;
  onCreated(subject: string): Promise<void>;
  onVerified(): Promise<void>;
  onRecover?(user: User): Promise<void>;
};
export default function AccountRegistrationForm({ adventure, onBusyChange }: { adventure?: AdventureRegistration; onBusyChange?: (busy: boolean) => void } = {}) {
  const { register, confirmAccount, login } = useAuth();
  const feedback = useGameFeedback();
  const registeredHere = useRef(false);

  const [username, setUsername] = useState(adventure?.displayName ?? "");
  const [email, setEmail] = useState(adventure?.email ?? "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [confirmationTouched, setConfirmationTouched] = useState(false);
  const [confirmationCode, setConfirmationCode] = useState("");
  const [awaitingConfirmation, setAwaitingConfirmation] = useState(!!adventure?.subject || !!adventure?.verified);
  const [verified, setVerified] = useState(adventure?.verified ?? false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const pending = useRef(false);
  useEffect(() => { onBusyChange?.(loading); }, [loading, onBusyChange]);
  const confirmationError = confirmationTouched
    ? !confirmPassword ? "Confirm your password." : password !== confirmPassword ? "Passwords do not match." : ""
    : "";

  async function handleRegister() {
    if (pending.current) return;
    setConfirmationTouched(true);
    const trimmedUsername = username.trim();
    const trimmedEmail = email.trim();

    if (!trimmedUsername || !trimmedEmail || !password) {
      setError("Choose a username, email, and password to start.");
      return;
    }

    if (password.length < 8) {
      setError("Use at least 8 characters for your password.");
      return;
    }
    if (!confirmPassword || password !== confirmPassword) return;

    pending.current = true;
    try {
      setLoading(true);
      setError("");
      await adventure?.onStart(trimmedEmail);
      const nextStep = adventure ? await register(trimmedUsername, trimmedEmail, password, "BOY", adventure.onCreated)
        : await register(trimmedUsername, trimmedEmail, password, "BOY");
      registeredHere.current = true;
      if (nextStep === "CONFIRM_SIGN_UP") {
        setAwaitingConfirmation(true);
      } else {
        await adventure?.onVerified();
        await login(trimmedEmail, password);
        void feedback.newAccountDefaults();
        router.replace("/");
      }
    } catch (error) {
      setError(authErrorMessage(error, "signUp"));
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  async function handleConfirmation() {
    if (pending.current) return;
    if (!verified && !confirmationCode.trim()) {
      setError("Enter the confirmation code sent to your email.");
      return;
    }

    if (!password) { setError("Re-enter your password to sign in. It is never stored with your adventure."); return; }
    pending.current = true;
    try {
      setLoading(true);
      setError("");
      if (!verified) {
        await confirmAccount(email.trim(), confirmationCode.trim());
        setVerified(true);
        await adventure?.onVerified();
      }
      if (verified && adventure && !adventure.verified) await adventure.onVerified();
      if (adventure && !adventure.subject && adventure.onRecover) await login(email.trim(), password, adventure.onRecover);
      else await login(email.trim(), password);
      if (registeredHere.current) void feedback.newAccountDefaults();
      router.replace("/");
    } catch (error) {
      setError(authErrorMessage(error, "confirm"));
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  async function recoverAdventure() {
    if (pending.current || !adventure?.email || !adventure.onRecover) return;
    if (!password) { setError("Enter your password to sign in. It is never stored with your adventure."); return; }
    pending.current = true; setLoading(true); setError("");
    try { await login(adventure.email, password, adventure.onRecover); router.replace("/"); }
    catch (error) { setError(authErrorMessage(error, "signIn")); }
    finally { pending.current = false; setLoading(false); }
  }

  const title = awaitingConfirmation ? verified ? "Your email is verified" : "Check your email" : adventure ? "Save Your Adventure" : "Begin your adventure";
  const content = <>
    {adventure && awaitingConfirmation && <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={styles.confirmTitle}>{title}</Text>}
    {!awaitingConfirmation && <>
      {!adventure && <><Text style={styles.label}>Display name</Text>
      <LifeInput tone="parchment"
        accessibilityLabel="Display name"
        placeholder="Hero name"
        value={username}
        onChangeText={(value) => {
          setUsername(value);
          setError("");
        }}
        autoCapitalize="none"
      />

      </>}
      <Text style={styles.label}>Email</Text>
      <LifeInput tone="parchment"
        accessibilityLabel="Email"
        placeholder="you@example.com"
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          setError("");
        }}
        autoCapitalize="none"
        keyboardType="email-address"
        textContentType="emailAddress"
        editable={!loading}
      />

      <Text style={styles.label}>Password</Text>
      <LifeInput tone="parchment"
        accessibilityLabel="Password"
        placeholder="At least 8 characters"
        value={password}
        onChangeText={(value) => {
          setPassword(value);
          setError("");
        }}
        secureTextEntry
        textContentType="newPassword"
        editable={!loading}
      />
      <Text style={styles.helperText}>
        Use 8+ characters with uppercase, lowercase, number, and symbol characters.
      </Text>

      <Text style={styles.label}>Confirm password</Text>
      <LifeInput tone="parchment" accessibilityLabel="Confirm password" placeholder="Re-enter your password"
        value={confirmPassword} onChangeText={value => { setConfirmPassword(value); setConfirmationTouched(true); setError(""); }}
        onBlur={() => setConfirmationTouched(true)} secureTextEntry textContentType="newPassword" />
      {!!confirmationError && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.errorText}>{confirmationError}</Text>}

    </>}
    {awaitingConfirmation && (
      <>
        <Text style={styles.helperText}>{verified ? "Your email is confirmed. Sign in to finish saving your prepared adventure." : `Enter the code sent to ${email}. Your prepared adventure is saved on this device.`}</Text>
        {!verified && <>
        <Text style={styles.label}>Email confirmation code</Text>
        <LifeInput tone="parchment"
          accessibilityLabel="Email confirmation code"
          placeholder="123456"
          value={confirmationCode}
          onChangeText={(value) => {
            setConfirmationCode(value);
            setError("");
          }}
          autoCapitalize="none"
          keyboardType="number-pad"
          textContentType="oneTimeCode"
        /></>}
        <Text style={styles.label}>Password</Text>
        <LifeInput tone="parchment" accessibilityLabel="Password" placeholder="Re-enter your password" value={password}
          onChangeText={value => { setPassword(value); setError(""); }} secureTextEntry textContentType="password" />
        {!verified && <LifeButton tone="parchment" title="Resend verification code" variant="secondary" disabled={loading}
          onPress={async () => {
            if (pending.current) return;
            pending.current = true; setLoading(true); setError("");
            try { await resendRegistrationCode(email.trim()); setNotice("A new verification code was sent. Check your email."); }
            catch (error) { setError(authErrorMessage(error, "confirm")); }
            finally { pending.current = false; setLoading(false); }
          }} />}
      </>
    )}

    <Text style={styles.helperText}>{adventure ? "Your hero and quests stay on this device until you confirm your account and save them. No notification permission or subscription is required." : "After confirming your account, choose your avatar and first tasks."}</Text>
    <LegalLinks />
    {adventure && !awaitingConfirmation && !!adventure.email && <>
      <Text style={styles.helperText}>Already started signup? Resume email verification using that same account. Your draft is kept. Existing completed accounts always keep their saved setup.</Text>
      <LifeButton tone="parchment" title="Resume email verification" variant="secondary" disabled={loading}
        onPress={() => { setEmail(adventure.email); setAwaitingConfirmation(true); setError(""); }} />
    </>}
    {adventure && !adventure.subject && !!adventure.email && <LifeButton tone="parchment" title="Sign in & recover this adventure"
      variant="secondary" disabled={loading} onPress={() => void recoverAdventure()} />}

    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.helperText}>{notice}</Text>}
    {!!error && <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text>}

    <View style={styles.actions}>
      <LifeButton tone="parchment"
        title={loading
          ? (awaitingConfirmation ? "Confirming..." : "Creating...")
          : (awaitingConfirmation ? verified ? "Sign in & continue" : "Confirm Account" : "Create account")}
        onPress={awaitingConfirmation ? handleConfirmation : handleRegister}
        disabled={loading || (!awaitingConfirmation && (!password || !confirmPassword || password !== confirmPassword))}
      />
      <LifeButton tone="parchment"
        title="Back to login"
        variant="secondary"
        onPress={() => router.push("/login")}
        disabled={loading}
      />
    </View>
  </>;
  return adventure ? content : <AuthFrame title={title} subtitle={awaitingConfirmation ? "Confirm your email to continue." : "Make room for what matters, one day at a time."}>{content}</AuthFrame>;
}

const styles = StyleSheet.create({
  confirmTitle: { ...ui.type.section, color: ui.colors.text },
  label: { ...ui.type.label, color: ui.colors.text, marginTop: ui.spacing.sm },
  helperText: { ...ui.type.caption, color: ui.colors.secondaryText },
  errorText: { ...ui.type.caption, color: ui.colors.danger },
  sessionNotice: { ...ui.type.caption, color: ui.colors.secondaryText },
  actions: { gap: ui.spacing.sm, marginTop: ui.spacing.md },
});
