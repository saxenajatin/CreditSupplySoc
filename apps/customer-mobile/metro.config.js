// Metro (bundler) configuration for the npm-workspaces monorepo.
// Expo's default config already watches the workspace root. This app uses React 19.3 while admin-web uses 19.1, and
// some libraries (react-i18next, @tanstack/react-query, zustand) are hoisted to the root: every `react` import is
// pinned to this app's copy so the bundle never contains two Reacts (which breaks hooks).
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
const appModules = path.resolve(__dirname, 'node_modules');
const pinned = /^(react|react\/.*)$/;
const upstream = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (pinned.test(moduleName)) {
    return { type: 'sourceFile', filePath: require.resolve(moduleName, { paths: [appModules] }) };
  }
  return upstream ? upstream(context, moduleName, platform) : context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
