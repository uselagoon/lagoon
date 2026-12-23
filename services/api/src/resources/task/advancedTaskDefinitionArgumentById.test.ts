import { advancedTaskDefinitionArgumentById } from './task_definition_resolvers';
import { query } from '../../util/db';

// node-fetch is ESM only and can't be loaded by jest; nothing here makes a request
jest.mock('node-fetch', () => jest.fn());

// argument 7 belongs to task definition 3; the real Sql builder runs, so a bad id fails here too
const argument = { id: 7, name: 'ARG', advancedTaskDefinition: 3 };
jest.mock('../../util/db', () => ({
  ...jest.requireActual('../../util/db'),
  query: jest.fn(async (pool, sql: string) =>
    sql.includes('`advanced_task_definition_argument`.`id` = 7') ? [argument] : []
  )
}));

let mockCanSee = false;
const mockTaskDefinitionById = jest.fn(async (id: number) => ({ id, project: 1 }));
jest.mock('./advancedtasktoolbox', () => ({
  advancedTaskFunctions: () => ({
    advancedTaskDefinitionById: mockTaskDefinitionById,
    permissions: { canUserSeeTaskDefinition: async () => mockCanSee }
  })
}));

const run = (id: number, adminScopes = {}) =>
  advancedTaskDefinitionArgumentById(
    {},
    { id },
    { sqlClientPool: {}, hasPermission: jest.fn(), models: {}, adminScopes } as any
  );

describe('advancedTaskDefinitionArgumentById', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCanSee = false;
  });

  it('returns the argument to a platform owner', async () => {
    await expect(run(7, { platformOwner: true })).resolves.toEqual([argument]);
  });

  it('returns the argument to a user who can see its task', async () => {
    mockCanSee = true;
    await expect(run(7)).resolves.toEqual([argument]);
    expect(mockTaskDefinitionById).toHaveBeenCalledWith(3);
  });

  it('refuses a user who cannot see its task', async () => {
    await expect(run(7)).rejects.toThrow('Unauthorized');
  });

  it('returns null for an argument that does not exist', async () => {
    await expect(run(8, { platformOwner: true })).resolves.toBeNull();
  });
});
