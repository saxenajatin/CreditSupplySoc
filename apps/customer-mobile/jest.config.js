/** @type {import('jest').Config} */
// Unit tests of the app's plain TypeScript logic (no React Native runtime needed). The API side is
// tested end to end in apps/api/test/customer-app.e2e.test.ts.
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  transform: { '^.+\\.tsx?$': ['ts-jest', { tsconfig: { module: 'commonjs', esModuleInterop: true, target: 'es2022', isolatedModules: true } }] },
  moduleNameMapper: { '^@cssl/(.*)$': '<rootDir>/../../packages/$1/src' },
};
