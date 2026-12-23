import { Amplify } from "aws-amplify";
import {
  confirmSignUp,
  fetchAuthSession,
  signIn,
  signOut,
  signUp,
  resetPassword,
  confirmResetPassword,
  resendSignUpCode,
} from "aws-amplify/auth";
import { environment } from "../config/environment";

export type CognitoIdentity = {
  token: string;
  userId: string;
  email: string;
};

export type RegistrationStep = "CONFIRM_SIGN_UP" | "DONE";

export type CognitoAuth = {
  getSession: (forceRefresh?: boolean) => Promise<CognitoIdentity | null>;
  signIn: (email: string, password: string) => Promise<CognitoIdentity>;
  signUp: (displayName: string, email: string, password: string, onCreated?: (subject: string) => Promise<void>) => Promise<RegistrationStep>;
  confirmSignUp: (email: string, confirmationCode: string) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  confirmResetPassword: (email: string, confirmationCode: string, newPassword: string) => Promise<void>;
  signOut: () => Promise<void>;
};

Amplify.configure({
  Auth: {
    Cognito: {
      userPoolId: environment.cognitoUserPoolId,
      userPoolClientId: environment.cognitoClientId,
      loginWith: { email: true },
      signUpVerificationMethod: "code",
    },
  },
});

async function getSession(forceRefresh = false): Promise<CognitoIdentity | null> {
  const session = await fetchAuthSession({ forceRefresh });
  const idToken = session.tokens?.idToken;
  if (!idToken || typeof idToken.payload.sub !== "string" || !idToken.payload.sub) return null;

  // Amplify restores/refreshes the token. Its subject is the same account ID
  // getCurrentUser uses; fetching attributes would add a network gate to startup.
  return { token: idToken.toString(), userId: idToken.payload.sub,
    email: typeof idToken.payload.email === "string" ? idToken.payload.email : "" };
}

export const cognitoAuth: CognitoAuth = {
  getSession,
  async signIn(email, password) {
    const result = await signIn({ username: email, password });
    if (!result.isSignedIn) {
      throw new Error(`Cognito sign-in requires unsupported step: ${result.nextStep.signInStep}.`);
    }
    const identity = await getSession();
    if (!identity) throw new Error("Cognito sign-in completed without an ID token.");
    return identity;
  },
  async signUp(displayName, email, password, onCreated) {
    const result = await signUp({
      username: email,
      password,
      options: { userAttributes: { email, name: displayName } },
    });
    const step = result.nextStep.signUpStep;
    if (step !== "CONFIRM_SIGN_UP" && step !== "DONE") {
      throw new Error(`Cognito sign-up requires unsupported step: ${step}.`);
    }
    // Bind personalized drafts to Cognito's returned identity, never an email guess.
    if (onCreated) {
      if (!result.userId) throw new Error("Account creation did not return an identity. Sign in to recover your account.");
      await onCreated(result.userId);
    }
    return step;
  },
  async confirmSignUp(email, confirmationCode) {
    const result = await confirmSignUp({ username: email, confirmationCode });
    if (!result.isSignUpComplete) {
      throw new Error(`Cognito confirmation requires unsupported step: ${result.nextStep.signUpStep}.`);
    }
  },
  async signOut() {
    await signOut();
  },
  async resetPassword(email) {
    await resetPassword({ username: email });
  },
  async confirmResetPassword(email, confirmationCode, newPassword) {
    await confirmResetPassword({ username: email, confirmationCode, newPassword });
  },
};

export async function resendRegistrationCode(email: string) {
  await resendSignUpCode({ username: email });
}
