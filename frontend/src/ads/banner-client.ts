import Constants, { ExecutionEnvironment } from "expo-constants";

/** Only the production iOS binary opts into this server compatibility contract.
 * Build number is native CFBundleVersion, not the stale app.json/EAS counter.
 * The production guard disables OTA; marketing version comes from its embedded config.
 */
export function bannerClientHeaders(): Record<string, string> {
  const config = Constants.expoConfig;
  const build = Constants.platform?.ios?.buildNumber;
  const version = config?.version;
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient
    || config?.extra?.adBuildVariant !== "production"
    || config?.updates?.enabled !== false
    || config?.ios?.bundleIdentifier !== "com.osegssteam.evrenthia"
    || typeof build !== "string" || build.trim() !== build || !/^[1-9]\d{0,8}$/.test(build)
    || typeof version !== "string" || version.trim() !== version
    || !/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(version)) return {};
  return { "X-Evrenthia-Banner-Client": `ios/${version}/${build}/banners-v1` };
}
