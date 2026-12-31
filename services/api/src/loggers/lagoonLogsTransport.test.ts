import { createLogger } from 'winston';
import { sendToLagoonLogs } from '@lagoon/commons/dist/logs/lagoon-logger';
import { query } from '../util/db';
import { logger } from './logger';
// has to be loaded before the transport: the two files import each other
import './userActivityLogger';
import { LagoonLogsTransport } from './lagoonLogsTransport';

jest.mock('@lagoon/commons/dist/logs/lagoon-logger', () => ({
  sendToLagoonLogs: jest.fn(),
}));
jest.mock('../util/db', () => ({
  ...jest.requireActual('../util/db'),
  query: jest.fn(async () => []),
}));
jest.mock('./logger', () => ({ logger: { warn: jest.fn() } }));

const mockQuery = query as jest.Mock;
const mockSend = sendToLagoonLogs as jest.Mock;

const activity = (headers?: any) => ({
  event: 'api:addSshKey',
  user: {
    access_token: { content: { sub: 'user-id', email: 'user@example.com' } },
  },
  headers,
  payload: { resource: { id: 1, type: 'user', details: 'user@example.com' } },
});

const newLogger = () =>
  createLogger({
    levels: { user_action: 0 },
    transports: [new LagoonLogsTransport({ level: 'user_action' })],
  }) as any;

// let the logger stream and any rejected promises settle
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const savedSources = () =>
  mockQuery.mock.calls.map(([, sql]) => /'(api|cli|ui)'/.exec(sql)?.[1]);

describe('LagoonLogsTransport', () => {
  beforeEach(() => {
    mockQuery.mockImplementation(async () => []);
    mockSend.mockImplementation(() => undefined);
  });

  it.each([
    ['ui', { referer: 'https://ui.example.com/', 'user-agent': 'Mozilla/5.0' }],
    ['cli', { 'user-agent': 'lagoon-client: v0.32.1' }],
    ['api', { 'user-agent': 'curl/8.0' }],
    ['api', { 'user-agent': '' }],
    ['api', {}],
    ['api', undefined],
  ])('saves the source as %s for headers %j', async (source, headers) => {
    newLogger().user_action('added ssh key', activity(headers));
    await settle();
    expect(savedSources()).toEqual([source]);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });

  it('keeps logging after a request without a user-agent header', async () => {
    const activityLogger = newLogger();
    // more than the 16 messages the logger stream can buffer
    for (let i = 0; i < 40; i++) {
      activityLogger.user_action(
        'added ssh key',
        activity(i === 0 ? {} : { 'user-agent': 'curl/8.0' }),
      );
    }
    await settle();
    expect(mockQuery).toHaveBeenCalledTimes(40);
    expect(mockSend).toHaveBeenCalledTimes(40);
  });

  it('keeps logging and warns when the audit log can not be saved', async () => {
    mockQuery.mockImplementationOnce(async () => {
      throw new Error('database gone');
    });
    const activityLogger = newLogger();
    activityLogger.user_action('first', activity({ 'user-agent': 'curl/8.0' }));
    activityLogger.user_action(
      'second',
      activity({ 'user-agent': 'curl/8.0' }),
    );
    await settle();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('database gone'),
    );
    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(mockSend).toHaveBeenCalledTimes(2);
  });

  it('keeps logging when a message can not be sent', async () => {
    mockSend.mockImplementationOnce(() => {
      throw new Error('broker gone');
    });
    const activityLogger = newLogger();
    activityLogger.user_action('first', activity({ 'user-agent': 'curl/8.0' }));
    activityLogger.user_action(
      'second',
      activity({ 'user-agent': 'curl/8.0' }),
    );
    await settle();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('broker gone'),
    );
    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(mockSend).toHaveBeenCalledTimes(2);
  });
});
