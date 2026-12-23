// Google's documented preference; keep production ownership separate from UMP consent.
const limitedAdsKey = "gad_has_consent_for_cookies";
const limitedAdsBackupKey = "evrenthia.productionLimitedAds.previous.v1";

function limitedAdsStartup(production) {
  return `    let publisherDefaults = UserDefaults.standard
    let limitedAdsKey = "${limitedAdsKey}"
    let limitedAdsBackupKey = "${limitedAdsBackupKey}"
${production ? `    if publisherDefaults.dictionary(forKey: limitedAdsBackupKey) == nil {
      publisherDefaults.set(publisherDefaults.object(forKey: limitedAdsKey).map { ["value": $0] } ?? [:], forKey: limitedAdsBackupKey)
    }
    publisherDefaults.set(0, forKey: limitedAdsKey)` : `    if let previous = publisherDefaults.dictionary(forKey: limitedAdsBackupKey) {
      if (publisherDefaults.object(forKey: limitedAdsKey) as? NSNumber) == NSNumber(value: 0) {
        if let value = previous["value"] {
          publisherDefaults.set(value, forKey: limitedAdsKey)
        } else {
          publisherDefaults.removeObject(forKey: limitedAdsKey)
        }
      }
      publisherDefaults.removeObject(forKey: limitedAdsBackupKey)
    }`}`;
}

module.exports = { limitedAdsStartup, limitedAdsKey, limitedAdsBackupKey };
