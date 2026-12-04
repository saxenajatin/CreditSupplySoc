/** @type {import('jest').Config} */
// Unit tests of the app's plain TypeScript logic (no React Native runtime needed). The sync engine itself is
// tested in @cssl/agent-sync and end to end against the API in apps/api/test/agent-mobile.e2e.test.ts.
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  transform: { '^.+\\.tsx?$': ['ts-jest', { tsconfig: { module: 'commonjs', esModuleInterop: true, target: 'es2022', isolatedModules: true } }] },
  moduleNameMapper: { '^@cssl/(.*)$': '<rootDir>/../../packages/$1/src' },
};
