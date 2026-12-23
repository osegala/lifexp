"""Read-only IPA release guard. Never uploads or submits anything."""
import argparse
import json
import plistlib
import re
import zipfile
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("ipa")
parser.add_argument("--variant", choices=["production", "testflight-ads", "reward-qualification"], default="production")
parser.add_argument("--minimum-build-number", type=int, default=14,
                    help="Lowest permitted build number; must also exceed the latest uploaded build.")
parser.add_argument("--expected-version", default=json.loads((Path(__file__).resolve().parents[1] / "app.json").read_text())["expo"]["version"],
                    help="Exact approved marketing version; production defaults to the local release configuration.")
parser.add_argument("--expect-shop-rewards", action="store_true", help="Require the separately approved iOS Shop reward configuration.")
args = parser.parse_args()
if args.expect_shop_rewards and args.variant != "production":
    parser.error("Shop rewards require the production variant")
if args.variant == "production" and (not re.fullmatch(r"(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})", args.expected_version)
        or tuple(map(int, args.expected_version.split("."))) < (1, 2, 0)):
    raise SystemExit("BLOCKED: expected production version is outside the supported banner contract.")
with zipfile.ZipFile(args.ipa) as archive:
    names = [n for n in archive.namelist() if n.startswith("Payload/") and n.endswith(".app/Info.plist") and n.count("/") == 2]
    if len(names) != 1:
        raise SystemExit("BLOCKED: expected exactly one iOS app Info.plist.")
    info = plistlib.loads(archive.read(names[0]))
    if (info.get("CFBundleIdentifier") != "com.osegssteam.evrenthia"
            or info.get("GADApplicationIdentifier") != "ca-app-pub-9453537141674066~3106904787"
            or info.get("EvrenthiaAdBuildVariant") != args.variant
            or info.get("EvrenthiaAdMode") != {"production": "banners", "testflight-ads": "demo", "reward-qualification": "qualification"}[args.variant]
            or info.get("EvrenthiaQAOnly")
            or (args.variant == "production" and info.get("EvrenthiaTestFlightOnly"))
            or (args.variant != "reward-qualification" and info.get("EvrenthiaQualificationOnly"))):
        raise SystemExit("BLOCKED: IPA identity or advertising variant does not match its intended release.")
    prefix = names[0].removesuffix("Info.plist")
    if args.variant == "production":
        try:
            config = json.loads(archive.read(prefix + "EXConstants.bundle/app.config"))
            bundle = archive.read(prefix + "main.jsbundle")
            expected = {
                "home": "ca-app-pub-9453537141674066/2911463660",
                "shop": "ca-app-pub-9453537141674066/1079507249",
                "rewarded": "ca-app-pub-9453537141674066/3668257544" if args.expect_shop_rewards else "disabled",
            }
            ads = config.get("extra", {}).get("releaseAds", {})
            if (config.get("extra", {}).get("adBuildVariant") != "production"
                    or config.get("ios", {}).get("bundleIdentifier") != "com.osegssteam.evrenthia"
                    or config.get("version") != args.expected_version
                    or info.get("CFBundleShortVersionString") != args.expected_version
                    or not re.fullmatch(r"[1-9]\d{0,8}", str(info.get("CFBundleVersion", "")))
                    or int(info["CFBundleVersion"]) < max(33, args.minimum_build_number)
                    or info.get("GADDelayAppMeasurementInit") is not True
                    or "NSUserTrackingUsageDescription" in info
                    or ads.get("ios") != expected
                    or info.get("EvrenthiaLiveAdsEnabled") is not True
                    or info.get("EvrenthiaRewardedAdsEnabled") is not args.expect_shop_rewards
                    or info.get("EvrenthiaAdTestDevicesDisabled") is not True
                    or info.get("EvrenthiaRemoteBannerPolicyRequired") is not True
                    or info.get("EvrenthiaLimitedAdsEnabled") is not True
                    or info.get("EvrenthiaRecurringEndDatesEnabled") is not False
                    or config.get("extra", {}).get("releaseFeatures") != {"recurringEndDates": False}
                    or info.get("EvrenthiaHomeBannerUnit") != expected["home"]
                    or info.get("EvrenthiaShopBannerUnit") != expected["shop"]
                    or config.get("ios", {}).get("infoPlist", {}).get("EvrenthiaAdMode") != "banners"
                    or config.get("ios", {}).get("infoPlist", {}).get("EvrenthiaLiveAdsEnabled") is not True
                    or config.get("ios", {}).get("infoPlist", {}).get("EvrenthiaRewardedAdsEnabled") is not args.expect_shop_rewards
                    or config.get("ios", {}).get("infoPlist", {}).get("EvrenthiaAdTestDevicesDisabled") is not True
                    or config.get("ios", {}).get("infoPlist", {}).get("EvrenthiaLimitedAdsEnabled") is not True
                    or ads.get("enabled") is not True or ads.get("mode") != "banners"
                    or ads.get("rewardedEnabled") is not args.expect_shop_rewards or ads.get("testDevicesEnabled") is not False
                    or ads.get("remoteBannerPolicyRequired") is not True
                    or ads.get("limitedAdsRequired") is not True
                    or "rewardQualification" in config.get("extra", {})
                    or config.get("updates", {}).get("enabled") is not False
                    or plistlib.loads(archive.read(prefix + "Expo.plist")).get("EXUpdatesEnabled") is not False):
                raise ValueError("Production configuration mismatch")
            executable = info["CFBundleExecutable"]
            if not isinstance(executable, str) or not re.fullmatch(r"[^/\\]+", executable):
                raise ValueError("Native executable missing")
            native = archive.read(prefix + executable)
            # App-owned preference/backup strings must be in the main executable, not only the SDK.
            for value in [b"gad_has_consent_for_cookies", b"evrenthia.productionLimitedAds.previous.v1"]:
                if value not in native:
                    raise ValueError("Native Limited Ads implementation absent")
            # SDK TestIds/demo guards remain in JS. Validate active units, not dormant SDK constants.
            for value in [expected["home"], expected["shop"], "https://ifzeath0p5.execute-api.us-east-2.amazonaws.com", "appl_",
                          "bannerAds", "BANNER_POLICY_UNAVAILABLE", "RECURRING_END_DATES_UNAVAILABLE",
                          "X-Evrenthia-Banner-Client", "banners-v1"]:
                if value.encode() not in bundle:
                    raise ValueError("Production/API/billing configuration absent")
            allowed_real = {expected["home"].encode(), expected["shop"].encode()}
            if args.expect_shop_rewards:
                if args.expected_version != "1.2.2" or int(info["CFBundleVersion"]) < 37 or expected["rewarded"].encode() not in bundle:
                    raise ValueError("New reward binary required")
                allowed_real.add(expected["rewarded"].encode())
            if any(not value.startswith(b"ca-app-pub-3940256099942544/") and value not in allowed_real
                   for value in re.findall(rb"ca-app-pub-\d{16}/\d{10}", bundle + json.dumps(config).encode())):
                raise ValueError("Unapproved own-unit inventory in public bundle")
        except (KeyError, ValueError, TypeError, AttributeError, plistlib.InvalidFileException):
            raise SystemExit("BLOCKED: production IPA must contain native Limited Ads, approved banners and expected reward configuration, disabled test-device overrides, and matching API/billing/native configuration.")
    if args.variant == "reward-qualification":
        try:
            expo = plistlib.loads(archive.read(prefix + "Expo.plist"))
            config = json.loads(archive.read(prefix + "EXConstants.bundle/app.config"))
            bundle = archive.read(prefix + "main.jsbundle")
            unit = "ca-app-pub-9453537141674066/3668257544"
            qualification = config.get("extra", {}).get("rewardQualification", {})
            device = qualification.get("testDeviceId", "")
            if (info.get("EvrenthiaQualificationOnly") is not True or info.get("EvrenthiaTestFlightOnly") is not True
                    or info.get("EvrenthiaLiveAdsEnabled") is not False
                    or info.get("EvrenthiaQualificationRewardedUnit") != unit
                    or info.get("EvrenthiaQualificationTestDeviceId") != device
                    or not re.fullmatch(r"[a-fA-F0-9]{32}", device)
                    or qualification != {"rewardedUnit": unit, "testDeviceId": device}
                    or "releaseAds" in config.get("extra", {})
                    or info.get("CFBundleShortVersionString") != "1.2.0" or config.get("version") != "1.2.0"
                    or not str(info.get("CFBundleVersion", "")).isdigit()
                    or int(info["CFBundleVersion"]) < max(18, args.minimum_build_number)
                    or "NSUserTrackingUsageDescription" in info or info.get("GADDelayAppMeasurementInit") is not True
                    or expo.get("EXUpdatesEnabled") is not False or config.get("updates", {}).get("enabled") is not False
                    or config.get("extra", {}).get("adBuildVariant") != "reward-qualification"
                    or config.get("ios", {}).get("bundleIdentifier") != "com.osegssteam.evrenthia"
                    or config.get("ios", {}).get("infoPlist", {}).get("EvrenthiaAdMode") != "qualification"
                    or config.get("ios", {}).get("infoPlist", {}).get("EvrenthiaLiveAdsEnabled") is not False):
                raise ValueError("Qualification configuration mismatch")
            for expected in [unit, device, "https://ifzeath0p5.execute-api.us-east-2.amazonaws.com", "appl_", "qualification"]:
                if expected.encode() not in bundle:
                    raise ValueError("Required qualification configuration absent")
            # SDK demo constants may remain dormant; no other real ad unit is permitted.
            if any(not value.startswith(b"ca-app-pub-3940256099942544/") and value != unit.encode()
                   for value in re.findall(rb"ca-app-pub-\d{16}/\d{10}", bundle + json.dumps(config).encode())):
                raise ValueError("Unapproved real inventory")
        except (KeyError, ValueError, TypeError, plistlib.InvalidFileException):
            raise SystemExit("BLOCKED: qualification IPA must be rewarded-only, test-device-bound, privacy-controlled, and separate from public/demo releases.")
    if args.variant == "testflight-ads":
        if (info.get("EvrenthiaTestFlightOnly") is not True or "NSUserTrackingUsageDescription" in info
                or info.get("EvrenthiaLiveAdsEnabled") is not False
                or info.get("CFBundleShortVersionString") != "1.2.0"
                or not str(info.get("CFBundleVersion", "")).isdigit()
                or int(info["CFBundleVersion"]) < max(15, args.minimum_build_number)
                or info.get("GADDelayAppMeasurementInit") is not True):
            raise SystemExit("BLOCKED: TestFlight 1.2 demo version/build or native privacy/live-ad markers are unsafe.")
        try:
            expo = plistlib.loads(archive.read(prefix + "Expo.plist"))
            config_bytes = archive.read(prefix + "EXConstants.bundle/app.config")
            config = json.loads(config_bytes)
            bundle = archive.read(prefix + "main.jsbundle")
            if (expo.get("EXUpdatesEnabled") is not False or config.get("updates", {}).get("enabled") is not False
                    or config.get("extra", {}).get("adBuildVariant") != "testflight-ads"
                    or "releaseAds" in config.get("extra", {})
                    or config.get("version") != "1.2.0"
                    or config.get("ios", {}).get("bundleIdentifier") != "com.osegssteam.evrenthia"
                    or config.get("ios", {}).get("infoPlist", {}).get("EvrenthiaLiveAdsEnabled") is not False):
                raise ValueError("Unsafe Expo configuration")
            for expected in [b"ca-app-pub-3940256099942544/2435281174", b"ca-app-pub-3940256099942544/1712485313",
                             b"https://ifzeath0p5.execute-api.us-east-2.amazonaws.com", b"appl_"]:
                if expected not in bundle:
                    raise ValueError("Demo/API/billing configuration absent")
            if any(not unit.startswith(b"ca-app-pub-3940256099942544/")
                   for unit in re.findall(rb"ca-app-pub-\d{16}/\d{10}", bundle + config_bytes)):
                raise ValueError("Real inventory in demo bundle")
        except (KeyError, ValueError, plistlib.InvalidFileException):
            raise SystemExit("BLOCKED: embedded demo/Expo/API/billing configuration does not match TestFlight.")
print("PASS: " + args.variant + (" — TESTFLIGHT ONLY; public release prohibited. This marker is not an Apple-enforced distribution restriction." if args.variant != "production" else " — production " + args.expected_version + (", native build >=37, server-gated Shop rewards." if args.expect_shop_rewards else ", native build >=33, banners only.") + " Release approval is separate."))
