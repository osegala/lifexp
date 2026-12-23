const { withAppDelegate } = require("@expo/config-plugins");
const { mergeContents, removeContents } = require("@expo/config-plugins/build/utils/generateCode");
const { limitedAdsStartup } = require("./limited-ads");

// Google's public APIs, applied before JS/UMP/ad initialization. No vendor SDK patch.
module.exports = config => withAppDelegate(config, mod => {
  // Retain the existing filename/tags so generation stays idempotent across release variants.
  const release = ["testflight-ads", "production", "reward-qualification"].includes(config.extra?.adBuildVariant);
  let contents = mod.modResults.contents;
  if (!release) {
    for (const tag of ["evrenthia-demo-ad-privacy", "evrenthia-demo-ad-privacy-import"]) {
      contents = removeContents({ src: contents, tag }).contents;
    }
  } else {
    if (mod.modResults.language !== "swift") throw new Error("Release ad privacy requires the reviewed Swift AppDelegate.");
    if (!/^import GoogleMobileAds$/m.test(contents)) {
      contents = mergeContents({ src: contents, tag: "evrenthia-demo-ad-privacy-import", comment: "//",
        anchor: /^@main$/, offset: 0, newSrc: "import GoogleMobileAds\n" }).contents;
    }
    contents = mergeContents({ src: contents, tag: "evrenthia-demo-ad-privacy", comment: "//",
      anchor: /^\s*let delegate = ReactNativeDelegate\(\)$/, offset: 0,
      newSrc: limitedAdsStartup(config.extra?.adBuildVariant === "production") + "\n"
        + "    MobileAds.shared.requestConfiguration.setPublisherFirstPartyIDEnabled(false)\n"
        + "    MobileAds.shared.requestConfiguration.publisherPrivacyPersonalizationState = .disabled" }).contents;
  }
  mod.modResults.contents = contents;
  return mod;
});
