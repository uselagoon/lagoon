// Loaded before every test file (setupFilesAfterEnv in jest.config.ts).
// These modules open connections or can't be parsed when imported, so they are
// mocked for every test. A test that needs different behaviour can still call
// jest.mock() for the same module itself; its own mock wins.

// node-fetch is ESM only and can't be loaded by jest
jest.mock('node-fetch', () => jest.fn());

// creates a redis client on import
jest.mock('../clients/redisClient', () => ({
  redisClient: { on: jest.fn() },
  get: jest.fn(),
  del: jest.fn(),
  config: {}
}));

// creates a redis pubsub connection on import
jest.mock('../clients/pubSub', () => ({
  EVENTS: {},
  pubSub: {},
  createEnvironmentFilteredSubscriber: jest.fn(),
  createProjectFilteredSubscriber: jest.fn(),
  createOrganizationFilteredSubscriber: jest.fn()
}));

// creates a mariadb pool on import
jest.mock('../clients/sqlClient', () => ({ sqlClientPool: {} }));
