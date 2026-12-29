import { addProject } from './resolvers';

// node-fetch is ESM only, which jest cannot load
jest.mock('node-fetch', () => jest.fn());
// avoid connecting to redis when the resolvers are imported
jest.mock('../../clients/pubSub', () => ({
  EVENTS: {},
  createEnvironmentFilteredSubscriber: jest.fn(),
  createProjectFilteredSubscriber: jest.fn(),
}));
jest.mock('../../clients/redisClient', () => ({}));

const hasPermission = jest.fn();

const gitUrlError = async (gitUrl: string) => {
  try {
    await addProject(null, { input: { name: 'my-project', gitUrl } }, {
      hasPermission,
      adminScopes: {},
    } as any);
  } catch (err) {
    return (err as Error).message;
  }
};

describe('addProject gitUrl validation', () => {
  test('accepts an Azure DevOps url with encoded spaces', async () => {
    // Passing gitUrl validation means failing on the next check instead
    expect(
      await gitUrlError(
        'git@ssh.dev.azure.com:v3/org/Owner%20With%20Spaces/repo',
      ),
    ).toEqual('Must provide kubernetes or openshift field');
  });

  test('rejects a string that is not a git url', async () => {
    expect(await gitUrlError('not a url')).toEqual(
      'The provided gitUrl is invalid.',
    );
  });
});
