/** QA suites: same harness as test/ (embedded Postgres, one cloned DB per file) but kept out of CI. */
const base = require('../jest.config.js');
module.exports = { ...base, rootDir: '..', roots: ['<rootDir>/qa'], testMatch: ['**/*.qa.test.ts'] };
