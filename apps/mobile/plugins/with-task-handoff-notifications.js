const fs = require('node:fs');
const path = require('node:path');
const { withEntitlementsPlist, withInfoPlist, withXcodeProject } = require('expo/config-plugins');

const targetName = 'AgentNotificationService';
const plist = (body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>${body}</dict></plist>`;

module.exports = function withTaskHandoffNotifications(config) {
  const identifier = config.ios.bundleIdentifier;
  const group = `$(AppIdentifierPrefix)${identifier}.notifications`;
  config = withInfoPlist(config, (next) => {
    next.modResults.NotificationKeychainGroup = group;
    return next;
  });
  config = withEntitlementsPlist(config, (next) => {
    next.modResults['aps-environment'] = process.env.TASK_HANDOFF_APNS_ENVIRONMENT === 'production' ? 'production' : 'development';
    next.modResults['keychain-access-groups'] = [...new Set([
      ...(next.modResults['keychain-access-groups'] || ['$(AppIdentifierPrefix)$(PRODUCT_BUNDLE_IDENTIFIER)']), group,
    ])];
    return next;
  });
  return withXcodeProject(config, (next) => {
    const project = next.modResults;
    if (process.env.TASK_HANDOFF_WIDGETS_ENABLED !== '0') {
      const entry = path.join(next.modRequest.platformProjectRoot, 'ExpoWidgetsTarget', 'index.swift');
      const bundle = fs.readFileSync(entry, 'utf8');
      if (!bundle.includes('WidgetLiveActivity()')) throw new Error('Expo Live Activity entry not found');
      const shared = path.join(next.modRequest.projectRoot, 'modules/task-handoff-notifications/ios');
      const files = ['NotificationEnvelope.swift', 'NotificationVault.swift', 'ActivityPreview.swift'].map((file) => path.join(shared, file));
      files.push(path.join(__dirname, 'notifications/TaskHandoffLiveActivity.swift'));
      fs.writeFileSync(entry, [bundle.replace('WidgetLiveActivity()', 'TaskHandoffLiveActivity()'),
        ...files.map((file) => fs.readFileSync(file, 'utf8'))].join('\n'));
    }
    const directory = path.join(next.modRequest.platformProjectRoot, targetName);
    fs.mkdirSync(directory, { recursive: true });
    const sources = ['NotificationEnvelope.swift', 'NotificationVault.swift', 'NotificationService.swift'];
    for (const file of sources) {
      const original = file === 'NotificationService.swift' ? 'notifications' : '../modules/task-handoff-notifications/ios';
      fs.copyFileSync(path.join(next.modRequest.projectRoot, 'plugins', original, file), path.join(directory, file));
    }
    fs.writeFileSync(path.join(directory, `${targetName}.entitlements`),
      plist(`<key>keychain-access-groups</key><array><string>${group}</string></array>`));
    fs.writeFileSync(path.join(directory, `${targetName}-Info.plist`), plist(`
      <key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
      <key>CFBundleName</key><string>$(PRODUCT_NAME)</string>
      <key>CFBundleDisplayName</key><string>TaskHandoff Notifications</string>
      <key>CFBundleExecutable</key><string>$(EXECUTABLE_NAME)</string>
      <key>CFBundlePackageType</key><string>XPC!</string>
      <key>CFBundleShortVersionString</key><string>$(MARKETING_VERSION)</string>
      <key>CFBundleVersion</key><string>$(CURRENT_PROJECT_VERSION)</string>
      <key>NotificationKeychainGroup</key><string>${group}</string>
      <key>NSExtension</key><dict>
        <key>NSExtensionPointIdentifier</key><string>com.apple.usernotifications.service</string>
        <key>NSExtensionPrincipalClass</key><string>$(PRODUCT_MODULE_NAME).NotificationService</string>
      </dict>`));
    if (project.pbxTargetByName(targetName)) return next;
    const target = project.addTarget(targetName, 'app_extension', targetName, `${identifier}.notifications`);
    const groupRef = project.addPbxGroup(sources, targetName, targetName);
    project.addToPbxGroup(groupRef.uuid, project.getFirstProject().firstProject.mainGroup);
    project.addBuildPhase(sources, 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    const configurations = project.pbxXCBuildConfigurationSection();
    for (const configuration of Object.values(configurations)) {
      const settings = configuration.buildSettings;
      if (settings?.PRODUCT_NAME?.replaceAll('"', '') !== targetName) continue;
      Object.assign(settings, {
        SWIFT_VERSION: '5.0', APPLICATION_EXTENSION_API_ONLY: 'YES', IPHONEOS_DEPLOYMENT_TARGET: '16.4',
        CODE_SIGN_ENTITLEMENTS: `${targetName}/${targetName}.entitlements`, TARGETED_DEVICE_FAMILY: '"1,2"',
        MARKETING_VERSION: config.version, CURRENT_PROJECT_VERSION: config.ios.buildNumber || '1',
        ...(config.ios.appleTeamId && { DEVELOPMENT_TEAM: config.ios.appleTeamId }),
      });
    }
    return next;
  });
};
