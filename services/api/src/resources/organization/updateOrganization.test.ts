import { updateOrganization } from './resolvers';

// node-fetch is ESM only and can't be loaded by jest; nothing here makes a request
jest.mock('node-fetch', () => jest.fn());
// both redis clients connect when imported; nothing here talks to redis
jest.mock('../../clients/redisClient', () => ({
  redisClient: { on: jest.fn() },
  get: jest.fn(),
  del: jest.fn(),
  config: {}
}));
jest.mock('../../clients/pubSub', () => ({
  EVENTS: {},
  pubSub: {},
  createEnvironmentFilteredSubscriber: jest.fn(),
  createProjectFilteredSubscriber: jest.fn(),
  createOrganizationFilteredSubscriber: jest.fn()
}));
jest.mock('../../clients/sqlClient', () => ({ sqlClientPool: {} }));
jest.mock('../../util/db', () => ({
  ...jest.requireActual('../../util/db'),
  query: jest.fn(async () => [{ id: 1, name: 'test-organization' }])
}));

// stands in for keycloak: an organization owner of organization 1 is only granted
// `updateOrganization` when the request says which organization it is for
const organizationOwner = jest.fn(async (resource: string, scope: string, attributes: any = {}) => {
  if (resource === 'organization' && scope === 'updateOrganization' && attributes.organization === 1) {
    return true;
  }
  throw new Error(`Unauthorized: You don't have permission to "${scope}" on "${resource}"`);
});
const platformOwner = jest.fn(async () => true);

const run = (patch, hasPermission) =>
  updateOrganization(
    {},
    { input: { id: 1, patch } },
    { sqlClientPool: {}, hasPermission, userActivityLogger: jest.fn(), adminScopes: {} } as any,
    null
  );

const quotas = ['quotaProject', 'quotaGroup', 'quotaNotification', 'quotaEnvironment', 'quotaRoute'];

describe('updateOrganization', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('as an organization owner', () => {
    it('can update the description', async () => {
      await expect(run({ description: 'new description' }, organizationOwner)).resolves.toBeDefined();
      expect(organizationOwner).toHaveBeenCalledWith('organization', 'updateOrganization', {
        organization: 1
      });
    });

    it('can update the friendly name', async () => {
      await expect(run({ friendlyName: 'New Name' }, organizationOwner)).resolves.toBeDefined();
    });

    describe.each(quotas)('%s', quota => {
      it.each([0, null, 5, -1])('cannot be set to %p', async value => {
        await expect(run({ [quota]: value }, organizationOwner)).rejects.toThrow('Unauthorized');
      });

      it('cannot be set alongside a description', async () => {
        await expect(
          run({ description: 'new description', [quota]: 0 }, organizationOwner)
        ).rejects.toThrow('Unauthorized');
      });
    });
  });

  describe('as a platform owner', () => {
    it('can set a quota to 0', async () => {
      await expect(run({ quotaProject: 0 }, platformOwner)).resolves.toBeDefined();
      expect(platformOwner).toHaveBeenCalledWith('organization', 'update');
    });
  });
});
