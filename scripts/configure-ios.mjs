import { readFileSync, writeFileSync } from 'node:fs';
const plist = readFileSync('ios/App/App/Info.plist', 'utf8');
for (const key of ['NSMicrophoneUsageDescription', 'NSLocalNetworkUsageDescription', 'UIBackgroundModes']) {
  if (!plist.includes('<key>' + key + '</key>')) throw new Error('Missing iOS setting: ' + key);
}
if (!/<key>UIBackgroundModes<\/key>\s*<array>\s*<string>audio<\/string>/.test(plist)) {
  throw new Error('iOS background audio mode is missing');
}
const packagePath = 'ios/App/CapApp-SPM/Package.swift';
const source = readFileSync(packagePath, 'utf8');
// Capacitor emits Windows separators when synced on Windows. Use the checked-in
// plugin source on both platforms, so native edits are picked up without npm caching.
const configured = source.replace(
  /\.package\(name: "BclMobileOverlay", path: "[^"]+"\)/,
  '.package(name: "BclMobileOverlay", path: "../../../plugins/bcl-mobile-overlay")'
);
if (configured === source && !source.includes('path: "../../../plugins/bcl-mobile-overlay"')) {
  throw new Error('Native iOS voice plugin is missing. Run cap sync ios first.');
}
writeFileSync(packagePath, configured);
const config = JSON.parse(readFileSync('ios/App/App/capacitor.config.json', 'utf8'));
if (!config.packageClassList?.includes('NativeVoicePlugin')) throw new Error('NativeVoicePlugin is not registered');
console.log('iOS native voice plugin and background audio are configured. Xcode build and device testing are still required.');
