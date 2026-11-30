/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  moduleNameMapper: { '^@cssl/(.*)$': '<rootDir>/../$1/src' },
  collectCoverageFrom: ['src/**/*.ts', '!src/index.ts'],
};
