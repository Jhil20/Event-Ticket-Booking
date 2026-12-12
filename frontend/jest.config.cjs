const { createDefaultPreset } = require('ts-jest');

const tsJestTransformCfg = createDefaultPreset({
  tsconfig: '<rootDir>/tsconfig.test.json',
}).transform;

const esmPackages = [
  'msw',
  '@mswjs',
  '@msw',
  '@open-draft',
  '@inquirer',
  'cliui',
  'cookie',
  'fast-string-truncated-width',
  'fast-string-width',
  'fast-wrap-ansi',
  'headers-polyfill',
  'is-node-process',
  'outvariant',
  'rettime',
  'strict-event-emitter',
  'tough-cookie',
  'until-async',
  'y18n',
  'yargs',
  'yargs-parser',
].join('|');

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: '<rootDir>/tests/jest.env.cjs',
  testEnvironmentOptions: {
    customExportConditions: [''],
  },
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts', '**/*.test.tsx'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  moduleNameMapper: {
    '\\.(css|less|scss|sass)$': '<rootDir>/tests/__mocks__/styleMock.cjs',
  },
  transform: {
    ...tsJestTransformCfg,
    '^.+\\.m?js$': '<rootDir>/tests/esmCjsTransformer.cjs',
  },
  transformIgnorePatterns: [`node_modules[\\\\/](?!(?:${esmPackages})[\\\\/])`],
  collectCoverageFrom: ['src/**/*.{ts,tsx}', '!src/main.tsx'],
  coverageDirectory: 'coverage',
  clearMocks: true,
  maxWorkers: '50%',
  testTimeout: 15000,
};
