/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  moduleNameMapper: { '^@cssl/(.*)$': '<rootDir>/../$1/src' },
  collectCoverageFrom: ['src/**/*.ts', '!src/index.ts', '!src/rd/index.ts', '!src/loans/index.ts'],
  coverageThreshold: { global: { lines: 95, statements: 95, functions: 95, branches: 85 } },
};
