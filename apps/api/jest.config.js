/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testTimeout: 180000,
  globalSetup: '<rootDir>/../../database/test-utils/global-setup.ts',
  globalTeardown: '<rootDir>/../../database/test-utils/global-teardown.ts',
  moduleNameMapper: {
    '^@cssl/database$': '<rootDir>/../../database/src',
    '^@cssl/(.*)$': '<rootDir>/../../packages/$1/src',
  },
};
