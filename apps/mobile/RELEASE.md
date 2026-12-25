# Mobile releases

GitHub Actions owns the mobile release workflow. Expo generates both native projects. GitHub-hosted Linux and macOS runners build and sign Android and iOS respectively; iOS is uploaded directly to App Store Connect.

## One-time Apple setup

1. Join the Apple Developer Program and create the TaskHandoff app in App Store Connect with bundle id `com.taskhandoff.mobile`.
2. Register these identifiers in the Apple Developer portal:
   - App ID `com.taskhandoff.mobile`, with App Groups and Push Notifications enabled.
   - Widget extension ID `com.taskhandoff.mobile.widgets`, with App Groups enabled.
   - App Group `group.com.taskhandoff.mobile`, assigned to the main app and widget.
   - Notification service extension ID `com.taskhandoff.mobile.notifications` (no Widget App Group required).
3. Create App Store distribution profiles for all three targets using the same distribution certificate. The main app and widget require the App Group. The main app also needs production push; the app and notification service must both be allowed to use the `TEAM_ID.com.taskhandoff.mobile.notifications` Keychain group.
4. Export an **Apple Distribution** certificate and its private key as a password-protected `.p12`. The `MAC_CSC_LINK` used by the desktop release normally contains a Developer ID Application certificate and cannot sign an iOS App Store build.
5. Reuse the desktop release App Store Connect API key if its role can upload builds. The workflow uses the existing `APPLE_API_KEY_P8`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER` secrets.

Encode each binary signing asset as one-line Base64 before storing it in GitHub:

```sh
base64 -i TaskHandoff-Apple-Distribution.p12 | pbcopy
base64 -i TaskHandoff-AppStore.mobileprovision | pbcopy
base64 -i TaskHandoff-Widget-AppStore.mobileprovision | pbcopy
base64 -i TaskHandoff-Notification-AppStore.mobileprovision | pbcopy
```

Add this GitHub repository variable:

| Variable | Value |
| --- | --- |
| `APPLE_TEAM_ID` | Apple Developer team identifier used by all iOS targets |

Add these GitHub Actions secrets. The iOS-only values may be scoped to the protected `ios-production` environment:

| Secret | Value |
| --- | --- |
| `APPLE_API_KEY_P8` | Base64-encoded App Store Connect API private key; shared with desktop release |
| `APPLE_API_KEY_ID` | App Store Connect API key ID; shared with desktop release |
| `APPLE_API_ISSUER` | App Store Connect API issuer ID; shared with desktop release |
| `IOS_DISTRIBUTION_CERTIFICATE_P12` | Base64-encoded Apple Distribution certificate and private key |
| `IOS_DISTRIBUTION_CERTIFICATE_PASSWORD` | Password used when exporting the `.p12` |
| `IOS_APP_PROVISIONING_PROFILE` | Base64-encoded App Store profile for `com.taskhandoff.mobile` |
| `IOS_WIDGET_PROVISIONING_PROFILE` | Base64-encoded App Store profile for `com.taskhandoff.mobile.widgets` |
| `IOS_NOTIFICATION_PROVISIONING_PROFILE` | Base64-encoded App Store profile for `com.taskhandoff.mobile.notifications` |

The iOS job enables `TASK_HANDOFF_MOBILE_PUSH=1` and `TASK_HANDOFF_APNS_ENVIRONMENT=production` for both TestFlight and App Store builds. It verifies the signed app, notification service, shared Keychain group and production push entitlement before upload. The APNs provider key is a Coordinator credential, not the App Store Connect upload key. Never inject it into the mobile job or app.

Create a protected GitHub environment named `ios-production` and require a reviewer. Protect the `mobile-v*` tag namespace so only release maintainers can create or update release tags. Pull requests and untrusted forks must never receive release secrets.

## One-time Android setup

Create a long-lived Android release keystore before the first published build. This key is the application identity for direct APK upgrades and cannot be replaced without breaking upgrade compatibility. Keep an offline backup of the keystore and its passwords.

```sh
keytool -genkeypair -v \
  -keystore TaskHandoff-Android-Release.jks \
  -storetype JKS \
  -alias taskhandoff \
  -keyalg RSA \
  -keysize 4096 \
  -validity 10000
base64 -i TaskHandoff-Android-Release.jks | pbcopy
```

Create a protected GitHub environment named `android-production`, require a reviewer, and add these secrets:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | One-line Base64 encoding of the release keystore |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Release key alias, such as `taskhandoff` |
| `ANDROID_KEY_PASSWORD` | Private key password |
| `ANDROID_GOOGLE_SERVICES_JSON_BASE64` | Optional: one-line Base64 of the Firebase Android `google-services.json` client file for `com.taskhandoff.mobile` |

For FCM, register `com.taskhandoff.mobile` in Firebase and encode the downloaded client file with `base64 -i google-services.json | pbcopy` on macOS. Configure the matching project's FCM HTTP v1 credentials only on the Coordinator. Never use a service account file in the mobile build. Without the optional secret the workflow still publishes an APK without FCM; a supplied but invalid configuration fails the build.

The same APK works with or without Google Play services. On Android 8+ with working Play services, Firebase configuration and a push-capable Control Plane, check notification permission, background delivery and opening a notification. Without Play services, check that the app connects normally without prompting for notification permission or showing push settings.

Restrict both production environments to the `mobile-v*` tag namespace.

## Release

Create one stable mobile tag from a reviewed release commit. It is the only release-version source; the workflow writes that version and the GitHub Actions run number into `app.json` only in its temporary CI checkout. The run number becomes both the iOS `CFBundleVersion` and the Android `versionCode`. Mobile tags must contain exactly three numeric components and cannot use prerelease suffixes because the same value becomes the iOS `CFBundleShortVersionString`:

```sh
git tag mobile-v1.0.0 <release-commit>
git push oss mobile-v1.0.0
```

The `oss` remote is the public GitHub repository in the standard local checkout. If a checkout uses different remote names, push the tag to `edgestorage/task-handoff`, where the public GitHub Actions workflow runs.

The `Mobile Release` workflow runs every Expo, Gradle, and Xcode step with `TASK_HANDOFF_MOBILE_VARIANT=production` and the production `TASK_HANDOFF_CLOUD_*` identity. This ensures the JavaScript bundle, embedded Expo manifest, native projects, and release checks all use the same `cloud.thandoff.com` configuration. The workflow validates the production Expo configuration and runs the complete mobile release check, then starts two independent jobs:

- Android waits at the protected `android-production` environment, generates the native project, builds a signed release APK with Gradle, verifies its signature and embedded production manifest, and attaches it as `TaskHandoff-<version>-android.apk` to the tag's GitHub Release.
- iOS waits at the protected `ios-production` environment. After approval, a GitHub-hosted macOS runner generates the native project, imports the Apple Distribution certificate and all three provisioning profiles into temporary signing stores, archives and exports the IPA with Xcode, verifies the IPA's version, build number, extensions, and embedded production manifest, and uploads it to App Store Connect.

## Cloud account providers

Email/password sign-in is always available. The mobile login screen renders every provider returned
by the cloud platform's public provider directory (`GET /api/v1/auth/providers`), in server order,
using the directory's `displayName`. The client does not filter or add providers; enabling or
disabling Google, GitHub, Apple or another provider is entirely a server configuration decision.

The one-time Apple Developer setup above covers iOS signing only. If the server directory enables a
third-party login method, confirm the App Store distribution path satisfies Review Guideline 4.8
before submission.

The iOS upload appears in App Store Connect/TestFlight after Apple finishes processing it. App metadata, screenshots, privacy answers, age rating, pricing, export compliance, review notes, phased release, and the final `Submit for Review` action remain controlled in App Store Connect. Android is not submitted to Google Play by this workflow.
