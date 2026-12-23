import { Redirect } from "expo-router";
import { ActivityIndicator, View } from "react-native";
import { useAuth } from "../src/context/AuthContext";
import { adventureDestination } from "../src/auth/destination";
import { useAdventure } from "../src/context/AdventureContext";

export default function Index() {
  const { token, user, loading } = useAuth();
  const { draft, loaded } = useAdventure();
  const destination = adventureDestination(token, user, draft);

  if (loading || !loaded || !destination) {
    return (
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
        <ActivityIndicator size="large" />
      </View>
    );
  }

  return <Redirect href={destination} />;
}
