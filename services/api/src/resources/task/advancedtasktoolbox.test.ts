import { IKeycloakAuthAttributes } from '../../util/auth';
import { KeycloakUnauthorizedError } from '../../util/errors';
import { advancedTaskFunctionFactory } from './advancedtasktoolbox';

jest.mock('../environment/helpers', () => ({ Helpers: jest.fn() }));
jest.mock('../project/helpers', () => ({ Helpers: jest.fn() }));

interface IPermissionsMockItem {
  resource: string;
  scope: string;
  attributes: IKeycloakAuthAttributes;
}

// same users, in any order
const sameUsers = (a: number[] = [], b: number[] = []) => {
  const sortedB = [...b].sort((x, y) => x - y);
  return (
    a.length === b.length &&
    [...a].sort((x, y) => x - y).every((user, i) => user === sortedB[i])
  );
};

const areIKeycloakAuthAttributesEqual = (
  a: IKeycloakAuthAttributes,
  b: IKeycloakAuthAttributes,
) =>
  a.project === b.project && a.group === b.group && sameUsers(a.users, b.users);

// Stands in for hasPermission: grants only the given resource/scope/attributes
// combinations and throws like keycloak does for anything else.
const mockHasPermission =
  (permissions: IPermissionsMockItem[]) =>
  async (
    resource: string,
    scope: string,
    attributes: IKeycloakAuthAttributes = {},
  ) => {
    const granted = permissions.some(
      (permission) =>
        permission.resource === resource &&
        permission.scope === scope &&
        areIKeycloakAuthAttributesEqual(permission.attributes, attributes),
    );
    if (granted) {
      return true;
    }
    throw new KeycloakUnauthorizedError(
      `Unauthorized: You don't have permission to "${scope}" on "${resource}".`,
    );
  };

describe('advancedtasktoolbox', () => {
  describe('canUserSeeTaskDefinition', () => {
    let ath: ReturnType<typeof advancedTaskFunctionFactory>;

    beforeEach(() => {
      // environment 1 belongs to project 1, every other environment to project 2
      const environmentHelpers = {
        getEnvironmentById: jest.fn(async (id: number) => ({
          project: id === 1 ? 1 : 2,
        })),
      };
      // the user may only view tasks in project 1
      const hasPermission = mockHasPermission([
        { resource: 'task', scope: 'view', attributes: { project: 1 } },
      ]);
      ath = advancedTaskFunctionFactory(
        {},
        hasPermission,
        {},
        {},
        environmentHelpers,
        {},
        {},
      );
    });

    it('grants access to a task definition in a project the user can view', async () => {
      await expect(
        ath.permissions.canUserSeeTaskDefinition({ environment: 1 }),
      ).resolves.toBe(true);
    });

    it('denies access to a task definition in a project the user can not view', async () => {
      await expect(
        ath.permissions.canUserSeeTaskDefinition({ environment: 2 }),
      ).resolves.toBe(false);
    });
  });
});
