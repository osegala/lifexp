import { Keyboard } from "react-native";

export const dismissCharacterKeyboard = () => Keyboard.dismiss();

// One semantic press path for touch, keyboard and VoiceOver activation.
export const characterControl = (action: () => void) => () => {
  dismissCharacterKeyboard();
  action();
};
