const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// Watch workspace packages (packages/core) for instant Fast Refresh
config.watchFolders = [monorepoRoot];

// Support pnpm 11 hoisted linker without duplicating React/RN instances
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

// Hard isolation: prevent desktop or Node-only packages from leaking into mobile bundles
config.resolver.blockList = [/packages[\\/]agent-bridge[\\/].*/, /apps[\\/]desktop[\\/].*/];

module.exports = config;
