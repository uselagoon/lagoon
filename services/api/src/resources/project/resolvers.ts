import * as R from 'ramda';
import { decryptValue } from '../env-variables/crypto';
import validator from 'validator';
import { ResolverFn } from '../';
import { logger } from '../../loggers/logger';
import { knex, query, isPatchEmpty } from '../../util/db';
import { validateKey, generatePrivateKey as genpk, validateWebhookToken } from '../../util/func';
import { Helpers } from './helpers';
import { Sql } from './sql';
import { Sql as SshKeySql} from '../sshKey/sql';
import { Sql as deploymentSql} from '../deployment/sql';
import { Sql as notificationsSql} from '../notification/sql'
import { Sql as deployTargetConfigSql} from '../deploytargetconfig/sql'
import * as OS from '../openshift/sql';
import { Sql as sshKeySql } from '../sshKey/sql';
import { Sql as envvarSql } from '../env-variables/sql'
import { Helpers as organizationHelpers } from '../organization/helpers';
import { Helpers as notificationHelpers } from '../notification/helpers';
import { Helpers as environmentHelpers } from '../environment/helpers';
import { Helpers as deploymentHelpers } from '../deployment/helpers';
import { Helpers as groupHelpers } from '../group/helpers';
import { getUserProjectIdsFromRoleProjectIds } from '../../util/auth';
import { AuditType, DeploymentSourceType, TaskSourceType, TaskStatusType, RemoveData } from '@lagoon/commons/dist/types';
import GitUrlParse from 'git-url-parse';
import { AuditLog, AuditResource } from '../audit/types';
import { sendToLagoonLogs } from '@lagoon/commons/dist/logs/lagoon-logger';
import { createMiscTask } from '@lagoon/commons/dist/tasks';
import { generateBuildId } from '@lagoon/commons/dist/util/lagoon';
import { deployBranch } from '../deployment/resolvers';
import { Pool } from 'mariadb';
import type { Models } from '../../models/user';
import { addTask } from '@lagoon/commons/dist/api';
import { deleteFilesForProjectClone, getFilesByProjectCloneId } from '../file/resolvers';
import {
  pubSub,
  EVENTS,
  createProjectFilteredSubscriber
} from '../../clients/pubSub';
import { getConfigFromEnv } from '../../util/config';
import crypto from 'crypto';

const DISABLE_NON_ORGANIZATION_PROJECT_CREATION = process.env.DISABLE_NON_ORGANIZATION_PROJECT_CREATION || "false"

export interface copyProjectGroups {
  sqlClientPool: Pool
  models: Models
  sourceProjectId: number
  destinationProjectId: number
  defaultGroupUsers: boolean
}

export interface copyProjectNotifications {
  sqlClientPool: Pool
  sourceProjectId: number
  destinationProjectId: number
}

export interface copyProjectVariables {
  sqlClientPool: Pool
  sourceProjectId: number
  destinationProjectId: number
}

export interface copyEnvironmentVariables {
  sqlClientPool: Pool
  sourceEnvironmentId: number
  destinationEnvironmentId: number
}

const isValidGitUrl = value => {
  try {
    GitUrlParse(value)
    return true
  } catch (error) {
    return false
  }
}

const convertDateFormat = R.init;

export const getPrivateKey: ResolverFn = async (
  project,
  _args,
  { hasPermission }
) => {
  try {
    await hasPermission('project', 'viewPrivateKey', {
      project: project.id
    });

    return project.privateKey;
  } catch (err) {
    return null;
  }
};

export const getProjectDeployKey: ResolverFn = async (
  project,
  _args,
  _
) => {
  try {
    const publickey = await validateKey(R.prop('privateKey', project), "private")

    return publickey['publickey']
  } catch (err) {
    return null;
  }
};

export const getAllProjects: ResolverFn = async (
  root,
  { order, createdAfter, gitUrl, buildImage },
  { sqlClientPool, hasPermission, models, keycloakGrant, keycloakUsersGroups }
) => {
  let userProjectIds: number[];

  try {
    // admin check, if passed then pre-set authz
    await hasPermission('project', 'viewAll');
  } catch (err) {
    // else user
    if (!keycloakGrant) {
      logger.debug('No grant available for getAllProjects');
      return [];
    }
    // get the project ids from the users groups
    const userProjectRoles = await models.UserModel.getAllProjectsIdsForUser(keycloakGrant.access_token.content.sub, keycloakUsersGroups);
    userProjectIds = getUserProjectIdsFromRoleProjectIds(userProjectRoles);
  }

  let queryBuilder = knex('project');

  if (createdAfter) {
    queryBuilder = queryBuilder.andWhere('created', '>=', createdAfter);
  }

  if (gitUrl) {
    queryBuilder = queryBuilder.andWhere('git_url', gitUrl);
  }

  if (buildImage) {
    queryBuilder = queryBuilder.and.whereNot('build_image', '');
  }

  if (userProjectIds) {
    queryBuilder = queryBuilder.whereIn('id', userProjectIds);
  }

  if (order) {
    queryBuilder = queryBuilder.orderBy(order);
  }

  const rows = await query(sqlClientPool, queryBuilder.toString());
  const withK8s = Helpers(sqlClientPool).aliasOpenshiftToK8s(rows);

  return withK8s;
};

export const getProjectByEnvironmentId: ResolverFn = async (
  { id: eid },
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  const rows = await query(sqlClientPool, Sql.selectProjectByEnvironmentID(eid));

  const withK8s = Helpers(sqlClientPool).aliasOpenshiftToK8s(rows);

  const project = withK8s[0];

  await Helpers(sqlClientPool).checkOrgProjectViewPermission(hasPermission, project.id, adminScopes)
  return project;
};

export const getProjectById: ResolverFn = async (
  { project: pid },
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  const rows = await query(sqlClientPool, Sql.selectProjectById(pid));

  const withK8s = Helpers(sqlClientPool).aliasOpenshiftToK8s(rows);

  const project = withK8s[0];

  await Helpers(sqlClientPool).checkOrgProjectViewPermission(hasPermission, project.id, adminScopes)

  return project;
};

export const getProjectByGitUrl: ResolverFn = async (
  root,
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  const rows = await query(sqlClientPool, Sql.selectProjectByGitUrl(args.gitUrl));

  const withK8s = Helpers(sqlClientPool).aliasOpenshiftToK8s(rows);

  const project = withK8s[0];

  await Helpers(sqlClientPool).checkOrgProjectViewPermission(hasPermission, project.id, adminScopes)

  return project;
};

export const getProjectByName: ResolverFn = async (
  root,
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  const rows = await query(sqlClientPool, Sql.selectProjectByName(args.name));

  const withK8s = Helpers(sqlClientPool).aliasOpenshiftToK8s(rows);
  const project = withK8s[0];

  if (!project) {
    return null;
  }

  await Helpers(sqlClientPool).checkOrgProjectViewPermission(hasPermission, project.id, adminScopes)

  return project;
};

export const getProjectsByMetadata: ResolverFn = async (
  root,
  { metadata },
  { sqlClientPool, hasPermission, keycloakGrant, models, keycloakUsersGroups },
  info
) => {
  let userProjectIds: number[];

  try {
    // admin check, if passed then pre-set authz
    await hasPermission('project', 'viewAll');
  } catch (err) {
    if (!keycloakGrant) {
      logger.debug('No grant available for getProjectsByMetadata');
      return [];
    }

    const userProjectRoles = await models.UserModel.getAllProjectsIdsForUser(keycloakGrant.access_token.content.sub, keycloakUsersGroups);
    userProjectIds = getUserProjectIdsFromRoleProjectIds(userProjectRoles);
  }

  let queryBuilder = knex('project');

  if (userProjectIds) {
    queryBuilder = queryBuilder.whereIn('id', userProjectIds);
  }

  let queryArgs = [];
  for (const { key: meta_key, value: meta_value } of metadata) {
    if (meta_value) {
      queryBuilder = queryBuilder.whereRaw('JSON_CONTAINS(metadata, ?, ?)');
      queryArgs = [...queryArgs, `"${meta_value}"`, `$.${meta_key}`];
    }
    // Support key-only queries.
    else {
      queryBuilder = queryBuilder.whereRaw(
        "JSON_CONTAINS_PATH(metadata, 'one', ?)"
      );
      queryArgs = [...queryArgs, `$.${meta_key}`];
    }
  }

  const rows = await query(sqlClientPool, queryBuilder.toString(), queryArgs);
  const withK8s = Helpers(sqlClientPool).aliasOpenshiftToK8s(rows);

  return withK8s;
};

export const addProject = async (
  root,
  { input },
  { hasPermission, sqlClientPool, models, keycloakGrant, userActivityLogger, adminScopes }
) => {

  let userAlreadyHasAccess = false;
  if (adminScopes.platformOwner) {
    userAlreadyHasAccess = true
  }
  if (input.organization != null) {
    await hasPermission('organization', 'addProject', {
      organization: input.organization
    });
    // check the project quota before adding the project
    const organization = await organizationHelpers(sqlClientPool).getOrganizationById(input.organization);
    if (!organization) {
      // org doesn't exist, unauth
      throw new Error(
        `Unauthorized: You don't have permission to "addProject" on "organization"`
      );
    }
    // if the project is created without the addOrgOwner boolean set to true, then do not add the user to the project as its owner
    if (!input.addOrgOwner) {
      userAlreadyHasAccess = true
    }
    const projects = await organizationHelpers(sqlClientPool).getProjectsByOrganizationId(input.organization);
    if (projects.length >= organization.quotaProject && organization.quotaProject != -1) {
      throw new Error(
        `This would exceed this organizations project quota; ${projects.length}/${organization.quotaProject}`
      );
    }
    const deploytarget = input.kubernetes || input.openshift;
    if (deploytarget) {
      const deploytargets = await organizationHelpers(sqlClientPool).getDeployTargetsByOrganizationId(input.organization);
      let validDeployTarget = false
      for (const dt of deploytargets) {
        if (dt.dtid == deploytarget) {
          validDeployTarget = true
        }
      }
      if (!validDeployTarget) {
        throw new Error('The provided deploytarget is not valid for this organization');
      }
    }

  } else {
    if (DISABLE_NON_ORGANIZATION_PROJECT_CREATION == "false" || adminScopes.platformOwner) {
      await hasPermission('project', 'add');
    } else {
      throw new Error(
        'Project creation is restricted to organizations only'
      );
    }
  }

  const project = await createProject(input, userAlreadyHasAccess, sqlClientPool, models, keycloakGrant, adminScopes)

  const auditLog: AuditLog = {
    resource: {
      id: project.id.toString(),
      type: AuditType.PROJECT,
      details: project.name,
    },
  };
  if (project.organization) {
    auditLog.organizationId = project.organization;
  }
  userActivityLogger(`User added a project '${project.name}'`, {
    project: '',
    event: 'api:addProject',
    payload: {
      input,
      data: project,
      ...auditLog,
    }
  });

  return project;
};

async function createProject(input, userAlreadyHasAccess, sqlClientPool, models, keycloakGrant, adminScopes ) {
    // Add the user who submitted this request to the project

  if (input.name.trim().length == 0) {
    throw new Error(
      'A project name must be provided!'
    );
  }
  if (validator.matches(input.name, /[^0-9a-z-]/)) {
    throw new Error(
      'Only lowercase characters, numbers and dashes allowed for name!'
    );
  }
  if (validator.matches(input.name, /--/)) {
    throw new Error('Multiple consecutive dashes are not allowed for name!');
  }
  if (!isValidGitUrl(input.gitUrl)) {
    throw new Error('The provided gitUrl is invalid.');
  }
  const openshift = input.kubernetes || input.openshift;
  if (!openshift) {
    throw new Error('Must provide kubernetes or openshift field');
  }

  // check if project already exists before doing anything else
  const pidResult = await query(
    sqlClientPool,
    Sql.selectProjectIdByName(input.name)
  );
  if (R.length(pidResult) >= 1) {
    throw new Error(
      `Error creating project '${input.name}'. Project already exists.`
    );
  }

  let keyPair: any = {};
  try {
    if (R.prop('privateKey', input)) {
      const publickey = await validateKey(R.prop('privateKey', input), "private")
      if (!publickey['sha256fingerprint']) {
        throw new Error('private key failed validation');
      }
      keyPair = {
        ...keyPair,
        private: R.replace(/\n/g, '\n', (R.prop('privateKey', input)).toString('openssh')),
        public: publickey['publickey'],
        fingerprint: publickey['sha256fingerprint'],
        type: publickey['type']
      };
    } else {
      const genkey = await genpk()
      keyPair = {
        ...keyPair,
        private: genkey['privatekeypem'],
        public: genkey['publickey'],
        fingerprint: genkey['sha256fingerprint'],
        type: genkey['type']
      };
    }
  } catch (err) {
    throw new Error(`There was an error with the privateKey: ${err.message}`);
  }

  if (input.deploymentsDisabled && !adminScopes.platformOwner) {
    // only platform owner can set this, it won't return an error, just ignores the value
    delete input.deploymentsDisabled
  }

  if (input.storageCalc && !adminScopes.platformOwner) {
    // only platform owner can set this, it won't return an error, just ignores the value
    delete input.storageCalc
  }

  let buildImage = null;
  if (input.buildImage) {
    if (adminScopes.platformOwner) {
      buildImage = input.buildImage
    } else {
      throw new Error('Setting build image is only available to administrators.');
    }
  }

  let sharedBaasBucket = null;
  if(typeof input.sharedBaasBucket == "boolean") {
    if (adminScopes.platformOwner) {
      sharedBaasBucket = input.sharedBaasBucket
    } else {
      throw new Error('Setting shared baas bucket is only available to administrators.');
    }
  }

  const osRows = await query(sqlClientPool, OS.Sql.selectOpenshift(openshift));
  if(osRows.length == 0) {
    throw Error(`Openshift ID: "${openshift}" does not exist"`);
  }

  // validate webhookToken if one is provided
  validateWebhookToken(input.webhookToken);
  if (!input.webhookToken) {
    const webhookToken = crypto.randomBytes(32).toString('hex')
    input.webhookToken = webhookToken;
  }

  const { insertId } = await query(
    sqlClientPool,
    Sql.createProject({
    ...input,
    openshift,
    privateKey: keyPair.private
  }));

  const rows = await query(
    sqlClientPool, Sql.selectProject(insertId)
  );

  const withK8s = Helpers(sqlClientPool).aliasOpenshiftToK8s(rows);
  const project = withK8s[0];

  // Create a default group for this project
  let projectDefaultGroup;
  let attributes = {
    type: ['project-default-group'],
    // lagoon-projects and group-lagoon-project-ids attributes are added for legacy reasons only, theses values are stored in the api-db now
    'lagoon-projects': [project.id],
    'group-lagoon-project-ids': [`{${JSON.stringify(`project-${project.name}`)}:[${project.id}]}`]
  };
  // add the organization attribute if this exists
  if (input.organization != null) {
    // lagoon-organization attribute is added for legacy reasons only, theses values are stored in the api-db now
    attributes['lagoon-organization'] = [input.organization];
  }
  try {
    projectDefaultGroup = await models.GroupModel.addGroup({
      name: `project-${project.name}`,
      attributes: attributes
    }, project.id, input.organization);
  } catch (err) {
    logger.error(
      `Could not create default project group for ${project.name}: ${err.message}`
    );
  }

  // Always create a default user
  let defaultUser;
  try {
    defaultUser = await models.UserModel.addUser({
      email: `default-user@${project.name}`,
      username: `default-user@${project.name}`,
      comment: `autogenerated user for project ${project.name}`
    });
    await models.GroupModel.addUserToGroup(defaultUser, projectDefaultGroup, 'maintainer');
  } catch (err) {
    logger.error(`Could not create default user for project ${project.name}: ${err.message}`)
  }

  // Check if an existing user has the public key linked to them
  const userRows = await query(
    sqlClientPool,
    sshKeySql.selectUserIdsBySshKeyFingerprint(keyPair.fingerprint)
  );
  const userId = R.path([0, 'usid'], userRows);
  if (!userId) {
    // Add the key to the default user
    try {
      const keyParts = keyPair.public.split(' ');
      const { insertId } = await query(
        sqlClientPool,
        sshKeySql.insertSshKey({
          id: null,
          name: `default-user@${project.name}`,
          keyValue: keyParts[1],
          keyType: keyParts[0],
          keyFingerprint: keyPair.fingerprint
        })
      );
      await query(
        sqlClientPool,
        sshKeySql.addSshKeyToUser({ sshKeyId: insertId, userId: defaultUser.id })
      );
    } catch (err) {
      logger.error(
        `Could not create default project user for ${project.name}: ${err.message}`
      );
    }
  } else {
    // Add the user (with linked public key) to the default group with maintainer role
    try {
      const user = await models.UserModel.loadUserById(userId);
      await models.GroupModel.addUserToGroup(user, projectDefaultGroup, 'maintainer');
    } catch (err) {
      logger.error(
        `Could not link existing user to default project group for ${project.name}: ${err.message}`
      );
    }
  }

  if (!userAlreadyHasAccess && keycloakGrant) {
    const user = await models.UserModel.loadUserById(
      keycloakGrant.access_token.content.sub
    );

    try {
      await models.GroupModel.addUserToGroup(user, projectDefaultGroup, 'owner');
    } catch (err) {
      logger.error(
        `Could not link requesting user to default project group for ${project.name}: ${err.message}`
      );
    }
  }
  return project;
}

export const deleteProject: ResolverFn = async (
  _root,
  { input: { project: projectName } },
  { sqlClientPool, hasPermission, userActivityLogger, models }
) => {
  // Will throw on invalid conditions
  const pid = await Helpers(sqlClientPool).getProjectIdByName(projectName);
  const project = await Helpers(sqlClientPool).getProjectById(pid);

  // if the project is in an organization then check the organization delete project permission
  // otherwise fall back to the non-organization permission check
  if (project.organization != null) {
    await hasPermission('organization', 'deleteProject', {
      organization: project.organization
    });
  } else {
    await hasPermission('project', 'delete', {
      project: pid
    });
  }

  // check for existing environments
  const rows = await query(
    sqlClientPool, Sql.selectEnvironmentsByProjectId(pid)
  );

  if (rows.length > 0) {
    // throw error if there are any existing environments
    throw new Error(
      'Unable to delete project, there are existing environments that need to be removed first'
    );
  }

  try {
    // remove all notifications from project
    await notificationHelpers(sqlClientPool).removeAllNotificationsFromProject({project: pid})
  } catch (err) {
    logger.error(
      `Could not remove notifications from project ${project.name}: ${err.message}`
    );
  }

  await Helpers(sqlClientPool).deleteProjectById(pid);

  // Remove the project from all groups it is associated to
  try {
    const projectGroups = await groupHelpers(sqlClientPool).selectGroupsByProjectId(models, pid)
    await models.GroupModel.removeProjectFromGroups(pid, projectGroups);
  } catch (err) {
    logger.error(
      `Could not remove project from associated groups ${project.name}: ${err.message}`
    );
  }

  // Remove the default project group
  try {
    const group = await models.GroupModel.loadSparseGroupByName(
      `project-${project.name}`
    );
    await models.GroupModel.deleteGroup(group.id);
  } catch (err) {
    logger.error(
      `Could not delete default group for project ${project.name}: ${err.message}`
    );
  }

  // Remove the default user
  try {
    const user = await models.UserModel.loadUserByEmail(
      `default-user@${project.name}`
    );
    await models.UserModel.deleteUser(user.id);
  } catch (err) {
    logger.error(
      `Could not delete default user for project ${project.name}: ${err.message}`
    );
  }

  const auditLog: AuditLog = {
    resource: {
      id: project.id.toString(),
      type: AuditType.PROJECT,
      details: project.name,
    },
  };
  if (project.organization) {
    auditLog.organizationId = project.organization;
  }
  userActivityLogger(`User deleted a project '${project.name}'`, {
    project: '',
    event: 'api:deleteProject',
    payload: {
      input: {
        project
      },
      ...auditLog,
    }
  });

  return 'success';
};

export const updateProject: ResolverFn = async (
  root,
  {
    input: {
      id,
      patch,
      patch: {
        name,
        gitUrl,
        availability,
        privateKey,
        subfolder,
        routerPattern,
        branches,
        productionEnvironment,
        productionRoutes,
        productionAlias,
        standbyProductionEnvironment,
        standbyRoutes,
        standbyAlias,
        autoIdle,
        storageCalc,
        problemsUi,
        factsUi,
        productionBuildPriority,
        developmentBuildPriority,
        deploymentsDisabled,
        pullrequests,
        developmentEnvironmentsLimit,
        organization,
        buildImage,
        sharedBaasBucket,
        restrictions,
        webhookToken
      }
    }
  },
  { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes }
) => {
  await hasPermission('project', 'update', {
    project: id
  });

  // check if a user has permission to disable deployments of a project or not
  if (deploymentsDisabled) {
    if (!adminScopes.platformOwner) {
      throw new Error('Disabling deployments is only available to administrators.');
    }
  }
  if (restrictions) {
    if (!adminScopes.platformOwner) {
      throw new Error('Project restrictions are only available to administrators.');
    }
  }

  // only platform owner can modify storage calculator
  if (storageCalc) {
    if (!adminScopes.platformOwner) {
      throw new Error('Disabling storage calculator is only available to administrators.');
    }
  }

  if(typeof sharedBaasBucket == "boolean") {
    if (!adminScopes.platformOwner) {
      throw new Error('Setting shared baas bucket is only available to administrators.');
    }
  }

  // check if a user has permission to change the build image of a project or not
  if (buildImage) {
    if (!adminScopes.platformOwner) {
      throw new Error('Setting build image is only available to administrators.');
    }
  }

  if (isPatchEmpty({ patch })) {
    throw new Error('input.patch requires at least 1 attribute');
  }

  if (typeof name === 'string') {
    if (name.trim().length == 0) {
      throw new Error(
        'A project name must be provided!'
      );
    }
    if (validator.matches(name, /[^0-9a-z-]/)) {
      throw new Error(
        'Only lowercase characters, numbers and dashes allowed for name!'
      );
    }
  }

  // if the name is provided in a patch, check that the user trying to rename the project is an admin.
  // renaming projects is prohibited because lagoon uses the project name for quite a few things
  // which if changed can have unintended consequences for any existing environments
  if (patch.name) {
    if (!adminScopes.platformOwner) {
      throw new Error('Project renaming is only available to administrators.');
    }
  }

  if (gitUrl !== undefined && !isValidGitUrl(gitUrl)) {
    throw new Error('The provided gitUrl is invalid.');
  }

  // validate webhook token
  validateWebhookToken(patch.webhookToken);

  const openshift = patch.kubernetes || patch.openshift;

  const oldProject = await Helpers(sqlClientPool).getProjectById(id);

  // If the privateKey is changed, automatically add the new one to the default user
  if (patch.privateKey && patch.privateKey !== oldProject.privateKey) {
    let keyPair: any = {};
    try {

      const publickey = await validateKey(R.prop('privateKey', patch), "private")
      if (!publickey['sha256fingerprint']) {
        throw new Error('new private key failed validation');
      }
      keyPair = {
        ...keyPair,
        private: R.replace(/\n/g, '\n', (R.prop('privateKey', patch)).toString('openssh')),
        public: publickey['publickey'],
        fingerprint: publickey['sha256fingerprint'],
        type: publickey['type']
      };
      const keyParts = keyPair.public.split(' ');

      try {
        const { insertId } = await query(
          sqlClientPool,
          sshKeySql.insertSshKey({
            id: null,
            name: `default-user@${oldProject.name}`,
            keyValue: keyParts[1],
            keyType: keyParts[0],
            keyFingerprint: keyPair.fingerprint
          })
        );
        const user = await models.UserModel.loadUserByEmail(
          `default-user@${oldProject.name}`
        );
        await query(
          sqlClientPool,
          sshKeySql.addSshKeyToUser({ sshKeyId: insertId, userId: user.id })
        );

        // remove the old public key from the default user
        const oldKey = await validateKey(R.prop('privateKey', oldProject), "private")
        if (!oldKey['sha256fingerprint']) {
          throw new Error('old private key failed validation');
        }
        const skidResult = await query(
          sqlClientPool,
          SshKeySql.selectSshKeyByFingerprint(oldKey['sha256fingerprint'])
        );
        const skid = R.path(['0', 'id'], skidResult) as number;
        await query(
          sqlClientPool,
          SshKeySql.deleteUserSshKeyByKeyId(skid)
        );
        await query(
          sqlClientPool,
          SshKeySql.deleteSshKeyByKeyId(skid)
        );
      } catch (err) {
        logger.error(
          `Could not update default project user for ${oldProject.name}: ${err.message}`
        );
      }
    } catch (err) {
      throw new Error(`There was an error with the privateKey: ${err.message}`);
    }
  }

  // const originalProject = await Helpers(sqlClientPool).getProjectById(id);
  // const originalName = R.prop('name', originalProject);
  // const originalCustomer = parseInt(R.prop('customer', originalProject));

  // // If the project will be updating the `name` or `customer` fields, update Keycloak groups and users accordingly
  // if (typeof customer === 'number' && customer !== originalCustomer) {
  //   // Delete Keycloak users from original projects where given user ids do not have other access via `project_user` (projects where the user loses access if they lose customer access).
  //   await Helpers(sqlClientPool).mapIfNoDirectProjectAccess(
  //     id,
  //     originalCustomer,
  //     async ({
  //       keycloakUserId,
  //       keycloakUsername,
  //       keycloakGroupId,
  //       keycloakGroupName,
  //     }) => {
  //       await keycloakAdminClient.users.delFromGroup({
  //         id: keycloakUserId,
  //         groupId: keycloakGroupId,
  //       });
  //       logger.debug(
  //         `Removed Keycloak user ${keycloakUsername} from group "${keycloakGroupName}"`,
  //       );
  //     },
  //   );
  // }

  if (patch.webhookToken || patch.webhookToken === "" || patch.webhookToken === null) {
    // log whenever the webhooktoken is changed or removed
    let event = 'api:updateProjectWebhookToken'
    if (patch.webhookToken === "" || patch.webhookToken === null) {
      event = 'api:removeProjectWebhookToken'
    }
    const auditLog: AuditLog = {
      resource: {
        id: oldProject.id.toString(),
        type: AuditType.PROJECT,
        details: oldProject.name,
      },
    };
    if (oldProject.organization) {
      auditLog.organizationId = oldProject.organization;
    }
    userActivityLogger(`User updated project '${oldProject.name}' webhook token`, {
      project: '',
      event: event,
      payload: {
        project: oldProject.name,
        ...auditLog,
      }
    });
  }

  await query(
    sqlClientPool,
    Sql.updateProject({
      id,
      patch: {
        name,
        gitUrl,
        availability,
        privateKey,
        subfolder,
        routerPattern,
        branches,
        productionEnvironment,
        productionRoutes,
        productionAlias,
        standbyProductionEnvironment,
        standbyRoutes,
        standbyAlias,
        autoIdle,
        storageCalc,
        problemsUi,
        factsUi,
        productionBuildPriority,
        developmentBuildPriority,
        deploymentsDisabled,
        pullrequests,
        openshift,
        developmentEnvironmentsLimit,
        organization,
        buildImage,
        sharedBaasBucket,
        restrictions: JSON.stringify(restrictions),
        webhookToken,
      }
    })
  );

  // Rename the default group and user
  if (patch.name && oldProject.name !== patch.name) {
    try {
      const group = await models.GroupModel.loadSparseGroupByName(
        `project-${oldProject.name}`
      );
      await models.GroupModel.updateGroup({
        id: group.id,
        name: `project-${patch.name}`
      });
    } catch (err) {
      logger.error(
        `Could not rename default group for project ${patch.name}: ${err.message}`
      );
    }

    try {
      const user = await models.UserModel.loadUserByEmail(
        `default-user@${oldProject.name}`
      );
      await models.UserModel.updateUser({
        id: user.id,
        email: `default-user@${patch.name}`,
        username: `default-user@${patch.name}`,
        comment: `autogenerated user for project ${patch.name}`
      });
    } catch (err) {
      logger.error(
        `Could not rename default user for project ${patch.name}: ${err.message}`
      );
    }
  }

  // if (typeof name === 'string' && name !== originalName) {
  //   const groupId = await KeycloakOperations.findGroupIdByName(originalName);

  //   await keycloakAdminClient.groups.update({ id: groupId }, { name });
  //   logger.debug(
  //     `Renamed Keycloak group ${groupId} from "${originalName}" to "${name}"`,
  //   );
  // }

  // if (typeof customer === 'number' && customer !== originalCustomer) {
  //   // Add Keycloak users to new projects where given user ids do not have other access via `project_user` (projects where the user loses access if they lose customer access).
  //   await Helpers(sqlClientPool).mapIfNoDirectProjectAccess(
  //     id,
  //     customer,
  //     async ({
  //       keycloakUserId,
  //       keycloakUsername,
  //       keycloakGroupId,
  //       keycloakGroupName,
  //     }) => {
  //       await keycloakAdminClient.users.addToGroup({
  //         id: keycloakUserId,
  //         groupId: keycloakGroupId,
  //       });
  //       logger.debug(
  //         `Added Keycloak user ${keycloakUsername} to group "${keycloakGroupName}"`,
  //       );
  //     },
  //   );
  // }

  const auditLog: AuditLog = {
    resource: {
      id: oldProject.id.toString(),
      type: AuditType.PROJECT,
      details: oldProject.name,
    },
  };
  if (oldProject.organization) {
    auditLog.organizationId = oldProject.organization;
  }
  userActivityLogger(`User updated project '${oldProject.name}'`, {
    project: '',
    event: 'api:updateProject',
    payload: {
      project: oldProject.name,
      patch: {
        name,
        gitUrl,
        availability,
        privateKey,
        subfolder,
        routerPattern,
        branches,
        productionEnvironment,
        productionRoutes,
        productionAlias,
        standbyProductionEnvironment,
        standbyRoutes,
        standbyAlias,
        autoIdle,
        storageCalc,
        problemsUi,
        factsUi,
        productionBuildPriority,
        developmentBuildPriority,
        deploymentsDisabled,
        pullrequests,
        developmentEnvironmentsLimit,
        organization,
        buildImage,
        sharedBaasBucket
      },
      ...auditLog,
    }
  });

  return Helpers(sqlClientPool).getProjectById(id);
};

export const rotateProjectPrivateKey: ResolverFn = async (
  root,
  { input: { project: projectInput } },
  { sqlClientPool, hasPermission, userActivityLogger, models }
) => {
  const project = await Helpers(sqlClientPool).getProjectByProjectInput(projectInput);
  const id = project.id;

  await hasPermission('project', 'update', {
    project: id
  });

  let keyPair: any = {};
  try {
    const genkey = await genpk()
    keyPair = {
      private: genkey['privatekeypem'],
      public: genkey['publickey'],
      fingerprint: genkey['sha256fingerprint'],
      type: genkey['type']
    };
    const keyParts = keyPair.public.split(' ');

    try {
      const { insertId } = await query(
        sqlClientPool,
        sshKeySql.insertSshKey({
          id: null,
          name: `default-user@${project.name}`,
          keyValue: keyParts[1],
          keyType: keyParts[0],
          keyFingerprint: keyPair.fingerprint
        })
      );
      const user = await models.UserModel.loadUserByEmail(
        `default-user@${project.name}`
      );
      await query(
        sqlClientPool,
        sshKeySql.addSshKeyToUser({ sshKeyId: insertId, userId: user.id })
      );

      // remove the old public key from the default user
      const oldKey = await validateKey(R.prop('privateKey', project), "private")
      if (!oldKey['sha256fingerprint']) {
        throw new Error('old private key failed validation');
      }
      const skidResult = await query(
        sqlClientPool,
        SshKeySql.selectSshKeyByFingerprint(oldKey['sha256fingerprint'])
      );
      const skid = R.path(['0', 'id'], skidResult) as number;
      await query(
        sqlClientPool,
        SshKeySql.deleteUserSshKeyByKeyId(skid)
      );
      await query(
        sqlClientPool,
        SshKeySql.deleteSshKeyByKeyId(skid)
      );
    } catch (err) {
      logger.error(
        `Could not update default project user for ${project.name}: ${err.message}`
      );
    }
  } catch (err) {
    throw new Error(`There was an error with the privateKey: ${err.message}`);
  }

  await query(
    sqlClientPool,
    Sql.updateProject({
      id,
      patch: {
        privateKey: keyPair.private
      }
    })
  );

  const auditLog: AuditLog = {
    resource: {
      id: project.id.toString(),
      type: AuditType.PROJECT,
      details: project.name,
    },
  };
  if (project.organization) {
    auditLog.organizationId = project.organization;
  }
  userActivityLogger(`User rotated project '${project.name}' private key`, {
    project: '',
    event: 'api:rotateProjectPrivateKey',
    payload: {
      project: project.name,
      ...auditLog,
    }
  });

  return Helpers(sqlClientPool).getProjectById(id);
};

export const removeProjectMetadataByKey: ResolverFn = async (
  root,
  { input: { id, key } },
  { sqlClientPool, hasPermission, userActivityLogger }
) => {
  await hasPermission('project', 'update', {
    project: id
  });

  if (!key) {
    throw new Error('key to remove is required');
  }

  if (typeof key === 'string') {
    if (validator.matches(key, /[^0-9a-z-]/)) {
      throw new Error(
        'Only lowercase characters, numbers and dashes allowed for key!'
      );
    }
  }

  const project = await Helpers(sqlClientPool).getProjectById(id);

  await query(
    sqlClientPool,
    `UPDATE project
    SET metadata = JSON_REMOVE(metadata, :meta_key)
    WHERE id = :id`,
    { id, meta_key: `$.${key}` }
  );

  const auditLog: AuditLog = {
    resource: {
      id: project.id.toString(),
      type: AuditType.PROJECT,
      details: project.name,
    },
  };
  if (project.organization) {
    auditLog.organizationId = project.organization;
  }
  userActivityLogger(`User removed project metadata key '${key}'`, {
    project: '',
    event: 'api:removeProjectMetadataByKey',
    payload: {
      input: {
        id,
        key
      },
      ...auditLog,
    }
  });

  return Helpers(sqlClientPool).getProjectById(id);
};

export const updateProjectMetadata: ResolverFn = async (
  root,
  {
    input: {
      id,
      patch,
      patch: { key, value }
    }
  },
  { sqlClientPool, hasPermission, userActivityLogger }
) => {
  await hasPermission('project', 'update', {
    project: id
  });

  if (isPatchEmpty({ patch })) {
    throw new Error('input.patch expects both key and value attributes');
  }

  if (!key || !value) {
    throw new Error('input.patch expects both key and value attributes');
  }

  if (typeof key === 'string') {
    if (validator.matches(key, /[^0-9a-z-]/)) {
      throw new Error(
        'Only lowercase characters, numbers and dashes allowed for key!'
      );
    }
  }

  const project = await Helpers(sqlClientPool).getProjectById(id);

  await query(
    sqlClientPool,
    `UPDATE project
    SET metadata = JSON_SET(metadata, :meta_key, :meta_value)
    WHERE id = :id`,
    {
      id,
      meta_key: `$.${key}`,
      meta_value: value
    }
  );

  const auditLog: AuditLog = {
    resource: {
      id: project.id.toString(),
      type: AuditType.PROJECT,
      details: project.name,
    },
  };
  if (project.organization) {
    auditLog.organizationId = project.organization;
  }
  userActivityLogger(`User updated project metadata`, {
    project: '',
    event: 'api:updateProjectMetadata',
    payload: {
      patch: {
        project: id,
        key,
        value
      },
      ...auditLog,
    }
  });

  return Helpers(sqlClientPool).getProjectById(id);
};


/*
  getFeatureApiRoutes is a field resolver
  it has no permission checks as it isn't called directly
  this is used to set the beta feature flag on a project from the organization
  this feature will eventually be made generally available and the feature flag will be removed
*/
export const getFeatureApiRoutes: ResolverFn = async (
  input,
  args,
  { sqlClientPool }
) => {
  return Helpers(sqlClientPool).checkApiRoutesFeature(input.organization);
};

/*
  cloneProject can be used to clone a project within an organization
  an organization owner or admin will be able to initiate the process
*/
export const cloneProject: ResolverFn = async (
  root,
  { input:
    {
      projectName: projectName,
      sourceProject: {
        name: sourceProjectName,
        metadata,
        projectVariables,
        notifications,
        groups,
      },
      sourceEnvironment: {
        name: sourceEnvironmentName,
        environmentVariables,
        copyData,
        disablePreRollout,
        disablePostRollout,
      }
    }
  },
  { hasPermission, sqlClientPool, models, keycloakGrant, userActivityLogger, adminScopes, legacyGrant }
) => {
  const pid = await Helpers(sqlClientPool).getProjectIdByName(sourceProjectName);
  const sourceProject = await Helpers(sqlClientPool).getProjectById(pid);

  let userAlreadyHasAccess = false;
  if (adminScopes.platformOwner) {
    userAlreadyHasAccess = true
  }

  // if the project is in an organization then check the organization delete project permission
  // otherwise fall back to the non-organization permission check
  if (sourceProject.organization != null) {
    // TODO: change to `cloneProject` permission
    await hasPermission('organization', 'cloneProject:add', {
      organization: sourceProject.organization
    });
  } else {
    // project is not in an organization and cannot be cloned
    throw new Error(
      `Unauthorized: You don't have permission to "cloneProject" on "organization"`
    );
  }

  // this is used to set the beta feature flag on a project from the organization
  // this feature will eventually be made generally available and the feature flag will be removed
  if (await Helpers(sqlClientPool).checkProjectCloneFeature(sourceProject.organization) === false) {
    throw Error(`This feature is currently unavailable`)
  }

  const env = await environmentHelpers(sqlClientPool).getEnvironmentByNameAndProject(sourceEnvironmentName, pid)
  const environmentData = env[0]
  if (!environmentData) {
    throw new Error(
      `Environment doesn't exist in project`
    );
  }

  if (environmentData.deployType != 'branch') {
    throw new Error(`Only environments with deploymentType 'branch' can be cloned`);
  }

  // check project & env quota's prior to cloning the project
  const organization = await organizationHelpers(sqlClientPool).getOrganizationById(sourceProject.organization);
  const projectCount = await organizationHelpers(sqlClientPool).getProjectCountByOrganizationId(sourceProject.organization);
  const environmentCount = await organizationHelpers(sqlClientPool).getEnvironmentCountByOrganizationId(sourceProject.organization);

    if (projectCount >= organization.quotaProject && organization.quotaProject != -1) {
      throw new Error(
        `This would exceed this organizations project quota; ${projectCount}/${organization.quotaProject}`
      );
    }
    if (environmentCount >= organization.quotaEnvironment && organization.quotaEnvironment != -1) {
      throw new Error(
        `This would exceed this organizations environment quota; ${environmentCount}/${organization.quotaEnvironment}`
      );
    }

// check if environment exists + at least one successful deployment
  const latestDeployment = await query(sqlClientPool, deploymentSql.selectLatestDeploymentForEnvironment(environmentData.id));
  if (latestDeployment && latestDeployment[0]?.status !== 'complete') {
    throw new Error('The source environment must have at least one successful deployment');
  }

// check if the project has deploytarget configurations - not currently supported for cloning
  const deployTargetConfigs = await query(sqlClientPool, deployTargetConfigSql.selectDeployTargetConfigsByProjectId(sourceProject.id));
  if (deployTargetConfigs && deployTargetConfigs.length > 0) {
    throw new Error('Cloning projects with deploytarget configurations is not currently supported');
  }

  // clone the project schema and create new project from source project
  // remove fields from source that aren't required
  let newProjectInput = { ...sourceProject }
  newProjectInput.name = projectName
  delete(newProjectInput.id)
  delete(newProjectInput.privateKey)
  delete(newProjectInput.created)
  delete(newProjectInput.kubernetes) // keeps `openshift`
  delete(newProjectInput.buildImage)
  delete(newProjectInput.standbyRoutes)
  delete(newProjectInput.productionRoutes)
  delete(newProjectInput.sharedBaasBucket)
  delete(newProjectInput.deploymentsDisabled)
  delete(newProjectInput.metadata)
  let project = await createProject(newProjectInput, userAlreadyHasAccess, sqlClientPool, models, keycloakGrant, adminScopes)
  // TODO: may need to consider deploytarget configuration cloning

  // disable deployments, tasks, and other user interactions
  await Helpers(sqlClientPool).addProjectRestrictions(project.id, ['no_deployments','no_tasks','no_project_variables','no_environment_variables'])

  const { insertId } = await query(
    sqlClientPool,
    Sql.insertProjectClone({
      destinationProject: project.id,
      sourceProject: pid,
      status: 'pending'
    })
  );
  await query(
    sqlClientPool,
    Sql.addProjectCloneToProject(project.id, insertId)
  );
  project.clone = insertId

  // handle publishing events to queues as requried
  const rows = await query(sqlClientPool, Sql.selectProjectClone(project.clone));
  pubSub.publish(EVENTS.PROJECTCLONE, rows[0]);
  pubSub.publish(EVENTS.ORGPROJECT, project);

  const auditLog: AuditLog = {
    resource: {
      id: project.id.toString(),
      type: AuditType.PROJECT,
      details: project.name,
    },
  };
  if (project.organization) {
    auditLog.organizationId = project.organization;
  }
  userActivityLogger(`User cloned a project '${project.name}'`, {
    project: '',
    event: 'api:cloneProject',
    payload: {
      data: project,
      ...auditLog,
    }
  });

  // execute deployment for new environment
  const envType =
    sourceEnvironmentName === project.productionEnvironment ? 'production' : 'development';
  let priority = project.developmentBuildPriority
  if (envType == 'production') {
    priority = project.productionBuildPriority
  }

  const deployVars: {name: string, value: string}[] = [];
  if (disablePreRollout !== false) {
    deployVars.push({name: 'LAGOON_PREROLLOUT_DISABLED', value: 'true'});
  }
  if (disablePostRollout !== false) {
    deployVars.push({name: 'LAGOON_POSTROLLOUT_DISABLED', value: 'true'});
  }
  const build = await deployBranch(true, project, sourceEnvironmentName, null, priority, null, null, deployVars, sqlClientPool, keycloakGrant, legacyGrant, userActivityLogger, DeploymentSourceType.CLONE);
  const destinationEnv = await environmentHelpers(sqlClientPool).getEnvironmentByNameAndProject(sourceEnvironmentName, project.id)
  const destinationEnvironmentData = destinationEnv[0]
  if (destinationEnvironmentData) {
    const buildData = await query(sqlClientPool, deploymentSql.selectDeploymentByNameAndEnvironment(build, destinationEnvironmentData.id))
    // add the deployment reference to the project clone task/deployment table
    await query(
      sqlClientPool,
      Sql.addTaskOrDeploymentToProjectClone({cid: insertId, pid: project.id, tdid: buildData[0].id, project: "destination", type: "deployment"})
    );
  }

  // copy environment variables (project / environment), groups, metadata
  if (groups) {
    let data: copyProjectGroups = {
      sqlClientPool: sqlClientPool,
      models: models,
      sourceProjectId: pid,
      destinationProjectId: project.id,
      defaultGroupUsers: false
    }
    await copyProjectGroupsFromProject(data)
  }
  if (notifications) {
    let data: copyProjectNotifications = {
      sqlClientPool: sqlClientPool,
      sourceProjectId: pid,
      destinationProjectId: project.id,
    }
    await copyProjectNotificationsFromProject(data)
  }
  if (projectVariables) {
    let data: copyProjectVariables = {
      sqlClientPool: sqlClientPool,
      sourceProjectId: pid,
      destinationProjectId: project.id,
    }
    await copyProjectVariablesFromProject(data)
  }
  if (environmentVariables) {
    let data: copyEnvironmentVariables = {
      sqlClientPool: sqlClientPool,
      sourceEnvironmentId: environmentData.id,
      destinationEnvironmentId: destinationEnvironmentData.id
    }
    await copyEnvironmentVariablesFromProject(data)
  }
  if (copyData) {
    const sourceUser = await deploymentHelpers(sqlClientPool).getSourceUser(keycloakGrant, legacyGrant)
    var date = new Date();
    var created = convertDateFormat(date.toISOString());
    const sourceTaskData = await addTask('Project Clone Archive', TaskStatusType.NEW, created, environmentData.id, null, null, null, null, '', '', false, sourceUser, TaskSourceType.API);

    const data = {
      project: {
        id: pid,
        name: sourceProject.name,
      },
      environment: {
        id: environmentData.id,
        name: environmentData.name,
        openshiftProjectName: environmentData.openshiftProjectName
      },
      task: {
        id: '0',
        name: 'Project Clone Archive'
      },
      cloneId: insertId
    };

    data.task.id = sourceTaskData.addTask.id.toString()

    // Task reference is added to ProjectClone source tasks
    await query(sqlClientPool, Sql.addTaskOrDeploymentToProjectClone({cid: insertId, pid: pid, tdid: sourceTaskData.addTask.id, project: "source", type: "task"}));

    // Create lagoon-sync advanced task in source environment (archive)
    await createMiscTask({ key: 'task:projectclone', data });
  }

  return project;
};

/*
  updateProjectClone is used to update the status of a project cloning process
*/
export const updateProjectClone: ResolverFn = async (
  root,
  {
    input: {
      id,
      status
    }
  },
  { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes, keycloakGrant, legacyGrant }
) => {
  // updating the project clone status is restricted to platform/system only, not general users
  if (!adminScopes.platformOwner) {
    throw new Error(
      `Unauthorized: You don't have permission to "" on ""`
    );
  }

  let rows = await query(sqlClientPool, Sql.selectProjectClone(id));
  if (rows.length === 0) {
    throw new Error(`No project clone found for ID: ${id}`);
  }
  const prevStatus = rows[0].status
  const result = await query(sqlClientPool, Sql.updateProjectClone({id, status}));

  if (result.affectedRows === 0) {
    throw new Error(
      `No project clone found for ID: ${id}`
    );
  }
  // retrieve the project clone again after updating
  rows = await query(sqlClientPool, Sql.selectProjectClone(id));

  // simplifies the switch + combines the restore status'
  const firstDepAndSourceFilesUp = (status === 'first_deployment_complete' && prevStatus === 'source_files_uploaded') || (status === 'source_files_uploaded' && prevStatus === 'first_deployment_complete');
  const restrictions = ['no_deployments','no_tasks','no_project_variables','no_environment_variables']

  if (status === 'complete') {
    // remove restrictions on complete cloning
    await Helpers(sqlClientPool).removeProjectRestrictions(rows[0].destinationProject, restrictions);
    await deleteFilesForProjectClone(root, { input: { id } }, { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes, keycloakGrant, legacyGrant });
  } else if (status === 'failed') {
    await deleteFilesForProjectClone(root, { input: { id } }, { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes, keycloakGrant, legacyGrant });
  } else if (firstDepAndSourceFilesUp) {
    // if both status have triggered then we can trigger the resotre
    await executeCloneRestoreTask(root, { input: { cloneId: id } }, { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes, keycloakGrant, legacyGrant });

  } else if (status === 'first_deployment_complete') {
    // copydata check - if false skips to complete.
    const sourceTasks = await query(
      sqlClientPool,
      knex('project_clone_task_deployments')
        .where('cid', id)
        .andWhere('project', 'source')
        .andWhere('type', 'task')
        .toString()
    );

    if (sourceTasks.length === 0) {
      await query(sqlClientPool, Sql.updateProjectClone({ id, status: 'complete' }));
      await Helpers(sqlClientPool).removeProjectRestrictions(rows[0].destinationProject, restrictions);

    }

  } else if (status === 'source_files_applied') {
    await executeCloneDeployment(root, { input: { cloneId: id } }, { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes, keycloakGrant, legacyGrant });
  }

  userActivityLogger(`User updated a project cloning status '${id}'`, {
    project: '',
    event: 'api:updateProjectClone',
    payload: {
      projectCloneDetails: {
        id: id,
        status: status,
      }
    }
  });

  // handle publishing events to queues as requried
  pubSub.publish(EVENTS.PROJECTCLONE, rows[0]);
  const destProject = await Helpers(sqlClientPool).getProjectById(rows[0].destinationProject);
  pubSub.publish(EVENTS.ORGPROJECT, destProject);

  return rows[0];
};

/*
  executeCloneRestoreTask is used to execute the restore task for a project clone
*/
export const executeCloneRestoreTask: ResolverFn = async (
  root,
  {
    input: {
      cloneId
    }
  },
  { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes, keycloakGrant, legacyGrant }
) => {
  if (!adminScopes.platformOwner) {
    throw new Error(
      `Unauthorized: You don't have permission to "" on ""`
    );
  }

  // get the relevant project clone details (source & destination etc)
  const rows = await query(sqlClientPool, Sql.selectProjectClone(cloneId));
  if (rows.length === 0) {
    throw new Error(`No project clone found for ID: ${cloneId}`);
  }

  const projectClone = rows[0];

  const destProjRows = await query(sqlClientPool, Sql.selectProjectById(projectClone.destinationProject));
  if (destProjRows.length === 0) {
    throw new Error(`No destination project found for ID: ${cloneId}`);
  }

  const destinationProject = destProjRows[0];

  const destEnvRows = await query(sqlClientPool, Sql.selectEnvironmentsByProjectId(projectClone.destinationProject));
  if (destEnvRows.length === 0) {
    throw new Error(`No destination environment found for ID: ${cloneId}`);
  }

  const destEnvironment = destEnvRows[0];

  const cloneFiles = await getFilesByProjectCloneId({ id: cloneId }, {}, { sqlClientPool } as any);
  if (!cloneFiles || cloneFiles.length === 0) {
    throw new Error(`No files found for project clone ID: ${cloneId}`);
  }

  // same process as cloneProject to trigger the task
  const sourceUser = await deploymentHelpers(sqlClientPool).getSourceUser(keycloakGrant, legacyGrant)
  var date = new Date();
  var created = convertDateFormat(date.toISOString());
  const taskData = await addTask('Project Clone Restore', TaskStatusType.NEW, created, destEnvironment.id, null, null, null, null, '', '', false, sourceUser, TaskSourceType.API);

  const data = {
    project: {
      id: destinationProject.id,
      name: destinationProject.name,
    },
    environment: {
      id: destEnvironment.id,
      name: destEnvironment.name,
      openshiftProjectName: destEnvironment.openshiftProjectName
    },
    task: {
      id: '0',
      name: 'Project Clone Restore'
    },
    cloneId: cloneId,
    files: cloneFiles.map((file: any) => ({ id: file.id, filename: file.filename }))
  };

  data.task.id = taskData.addTask.id.toString()

  await query(sqlClientPool, Sql.addTaskOrDeploymentToProjectClone({cid: cloneId, pid: projectClone.destinationProject, tdid: taskData.addTask.id, project: "destination", type: "task"}));

  await createMiscTask({ key: 'task:projectclonerestore', data });

  userActivityLogger(`User triggered project clone restore task for clone '${cloneId}'`, {
    project: destinationProject.name,
    event: 'api:executeCloneRestoreTask',
    payload: {
      cloneId: cloneId,
      taskId: taskData.addTask.id,
      destinationProject: destinationProject.name,
      destinationEnvironment: destEnvironment.name
    }
  });

  return taskData.addTask;
};


/*
  executeCloneDeployment is used to trigger a deployment for a project clone
*/
export const executeCloneDeployment: ResolverFn = async (
  root,
  {
    input: {
      cloneId
    }
  },
  { sqlClientPool, hasPermission, userActivityLogger, adminScopes, keycloakGrant, legacyGrant }
) => {
  if (!adminScopes.platformOwner) {
    throw new Error(
      `Unauthorized: You don't have permission to "" on ""`
    );
  }

  const rows = await query(sqlClientPool, Sql.selectProjectClone(cloneId));
  if (rows.length === 0) {
    throw new Error(`No project clone found for ID: ${cloneId}`);
  }

  const projectClone = rows[0];

  const destProjRows = await query(sqlClientPool, Sql.selectProjectById(projectClone.destinationProject));
  if (destProjRows.length === 0) {
    throw new Error(`No destination project found for clone ID: ${cloneId}`);
  }

  const destinationProject = destProjRows[0];

  const destEnvRows = await query(sqlClientPool, Sql.selectEnvironmentsByProjectId(projectClone.destinationProject));
  if (destEnvRows.length === 0) {
    throw new Error(`No destination environment found for clone ID: ${cloneId}`);
  }

  const destEnvironment = destEnvRows[0];

  const envType = destEnvironment.name === destinationProject.productionEnvironment ? 'production' : 'development';
  const priority = envType === 'production' ? destinationProject.productionBuildPriority : destinationProject.developmentBuildPriority;

  try {
    const build = await deployBranch(
      true,
      destinationProject,
      destEnvironment.name,
      null,
      priority,
      null,
      null,
      null,
      sqlClientPool,
      keycloakGrant,
      legacyGrant,
      userActivityLogger,
      DeploymentSourceType.CLONE
    );

    const buildData = await query(
      sqlClientPool,
      deploymentSql.selectDeploymentByNameAndEnvironment(build, destEnvironment.id)
    );

    if (buildData.length > 0) {
      // add the deployment reference to the project clone task/deployment table
      await query(
        sqlClientPool,
        Sql.addTaskOrDeploymentToProjectClone({cid: cloneId, pid: destinationProject.id, tdid: buildData[0].id, project: "destination", type: "deployment"})
      );
    }

    userActivityLogger(`User triggered project clone deployment for clone '${cloneId}'`, {
      project: destinationProject.name,
      event: 'api:executeCloneDeployment',
      payload: {
        cloneId: cloneId,
        buildName: build,
        destinationProject: destinationProject.name,
        destinationEnvironment: destEnvironment.name
      }
    });

    return build;

  } catch (error) {
    // can set the clone status to failed if the deployment fails?
    await query(
      sqlClientPool,
      Sql.updateProjectClone({ id: cloneId, status: 'FAILED' })
    );
    throw new Error(`Failed to trigger deployment for clone ${cloneId}: ${error.message}`);
  }
};


/*
  cancelProjectClone is used to cancel a project cloning process
  the created project and anything associated to the cloned project will be removed
*/
export const cancelProjectClone: ResolverFn = async (
  root,
  {
    input: {
      cloneId,
      cleanupClone = false,
    }
  },
  { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes, keycloakGrant, legacyGrant }
) => {

  const cloneData = await query(sqlClientPool, Sql.selectProjectClone(cloneId));
  if (cloneData.length === 0) {
    throw new Error(`No project clone found for ID: ${cloneId}`);
  }

  const sourceProject = await Helpers(sqlClientPool).getProjectById(cloneData[0].sourceProject);

  await hasPermission('organization', 'cloneProject:cancel', {
    organization: sourceProject.organization
  });


  const inactiveStatuses = new Set(['complete']);
  if (!cloneData[0].status || inactiveStatuses.has(cloneData[0].status)) {
    throw new Error(`Only actively running or failed clones can be cancelled`);
  }

  const destProject = await Helpers(sqlClientPool).getProjectById(cloneData[0].destinationProject);
  const sourceEnvRows = await query(sqlClientPool, Sql.selectEnvironmentsByProjectId(cloneData[0].sourceProject));
  const sourceEnv = sourceEnvRows[0];
  const destEnvRows = await query(sqlClientPool, Sql.selectEnvironmentsByProjectId(cloneData[0].destinationProject));

  // cancel any active tasks/deployments before cleanup
  const sourceTasks = await getDeploymentsOrTasks(sqlClientPool, cloneId, sourceProject.id, 'source', 'task');
  const destTasks = await getDeploymentsOrTasks(sqlClientPool, cloneId, cloneData[0].destinationProject, 'destination', 'task');
  const destDeployments = await getDeploymentsOrTasks(sqlClientPool, cloneId, cloneData[0].destinationProject, 'destination', 'deployment');
  const activeStatuses = new Set(['new', 'pending', 'running', 'queued', 'active']);

  if (sourceTasks?.length <= 0) {
    logger.debug('No tasks to delete for source env');
  } else {
    let filteredTasks = sourceTasks?.filter((task: any) => activeStatuses.has(task.status));
    if (filteredTasks?.length > 0) {
      for (const task of filteredTasks) {
        try {
          await createMiscTask({ key: 'task:cancel', data: {
            task: { id: task.id.toString(), name: task.name, taskName: task.taskName, service: task.service },
            environment: sourceEnv,
            project: sourceProject
          }});
        } catch (e) {
          sendToLagoonLogs('error', '', '', 'api:cancelProjectClone', { taskId: task.id }, `Task not cancelled: ${e}`);
        }
      }
    }
  }

  if (destTasks?.length <= 0) {
    logger.debug('No tasks to delete for destination env');
  } else {
    let filteredTasks = destTasks?.filter((task: any) => activeStatuses.has(task.status))
    if (filteredTasks?.length > 0) {
      for (const task of filteredTasks) {
        try {
          await createMiscTask({ key: 'task:cancel', data: {
            task: { id: task.id.toString(), name: task.name, taskName: task.taskName, service: task.service },
            environment: destEnvRows[0],
            project: destProject
          }});
        } catch (e) {
          sendToLagoonLogs('error', '', '', 'api:cancelProjectClone', { taskId: task.id }, `Task not cancelled: ${e}`);
        }
      }
    }
  }

  if (destDeployments?.length <= 0) {
    logger.debug('No deployments to delete for destination env');
  } else {
    let filteredDeployments = destDeployments?.filter((deployment: any) => activeStatuses.has(deployment.status));
    if (filteredDeployments?.length > 0) {
      for (const deployment of filteredDeployments) {
        try {
          await createMiscTask({ key: 'build:cancel', data: {
            build: deployment,
            environment: destEnvRows[0],
            project: destProject
          }});
        } catch (e) {
          sendToLagoonLogs('error', '', '', 'api:cancelProjectClone', { deploymentId: deployment.id }, `Deployment not cancelled: ${e}`);
        }
      }
    }
  }

  // update clone status + subscriptions
  await query(sqlClientPool, Sql.updateProjectClone({ id: cloneId, status: 'cancelled' }));
  const updatedCloneRows = await query(sqlClientPool, Sql.selectProjectClone(cloneId));
  if (updatedCloneRows.length > 0) {
    pubSub.publish(EVENTS.PROJECTCLONE, updatedCloneRows[0]);
    pubSub.publish(EVENTS.ORGPROJECT, destProject);
  }

  const restrictions = ['no_deployments','no_tasks','no_project_variables','no_environment_variables']
  await Helpers(sqlClientPool).removeProjectRestrictions(destProject.id, restrictions);

  if (cleanupClone) {
    await deleteFilesForProjectClone(root, { input: { id: cloneId } }, { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes, keycloakGrant, legacyGrant });

    if (destEnvRows?.length > 0) {
      const destEnv = destEnvRows[0];

      const removeData: RemoveData = {
        projectName: destProject.name,
        openshiftProjectName: destEnv.openshiftProjectName,
        forceDeleteProductionEnvironment: true,
        environmentName: destEnv.name,
      };

      const response = await fetch(
        `http://${getConfigFromEnv('SIDECAR_HANDLER_HOST', 'localhost')}:3333/environment/remove`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          // @ts-ignore
          body: new URLSearchParams(removeData).toString(),
        },
      );
      if (!response.ok) {
        const errorText = await response.text();
        logger.error(`Error removing ${destEnv.name}: ${errorText}`)
        throw new Error(`Error removing ${destEnv.name}`);
      }
      await environmentHelpers(sqlClientPool).deleteEnvironment(destEnv.name, destEnv.id, cloneData[0].destinationProject);
    }
    // delete cloned project
    await Helpers(sqlClientPool).deleteProjectById(cloneData[0].destinationProject);

    try {
      const projectGroups = await groupHelpers(sqlClientPool).selectGroupsByProjectId(models, cloneData[0].destinationProject);
      await models.GroupModel.removeProjectFromGroups(cloneData[0].destinationProject, projectGroups);
    } catch (err) {
      logger.error(`Could not remove project from groups for ${destProject.name}: ${err.message}`);
    }
    try {
      const group = await models.GroupModel.loadSparseGroupByName(`project-${destProject.name}`);
      await models.GroupModel.deleteGroup(group.id);
    } catch (err) {
      logger.error(`Could not delete default group for ${destProject.name}: ${err.message}`);
    }
    try {
      const user = await models.UserModel.loadUserByEmail(`default-user@${destProject.name}`);
      await models.UserModel.deleteUser(user.id);
    } catch (err) {
      logger.error(`Could not delete default user for ${destProject.name}: ${err.message}`);
    }

  // delete clone task/deployment associations
    await query(sqlClientPool, Sql.deleteProjectCloneTaskDeployments(cloneId));
  // delete the ProjectClone reference
    await query(sqlClientPool, Sql.deleteProjectClone(cloneId));
  }

  const auditLog: AuditLog = {
    resource: {
      id: cloneId.toString(),
      type: AuditType.PROJECT,
      details: destProject.name,
    },
    organizationId: sourceProject.organization
  };

  const actionType = cleanupClone ? 'cancelled and cleaned up' : 'cancelled';
  userActivityLogger(`User ${actionType} a project clone for project '${destProject.name}'`, {
    project: '',
    event: 'api:cancelProjectClone',
    payload: {
      data: { ...destProject, cleanupClone },
      ...auditLog,
    }
  });

  return updatedCloneRows.length > 0 ? updatedCloneRows[0] : null;
};

/*
  copyProjectGroups can be used to copy group associations from one project to another
  it will not copy project default groups, optionally copy users access in the project default
  only available for projects within an organization
*/
export const copyProjectGroups: ResolverFn = async (
  root,
  {
    sourceProject, destinationProject
  },
  { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes }
) => {
  // organization only, or anyone with project update on both projects?
  // check permission on both projects is required
  const sourceProjectData = await query(sqlClientPool, Sql.selectProjectByName(sourceProject));
  const destinationProjectData = await query(sqlClientPool, Sql.selectProjectByName(destinationProject));
  await hasPermission('project', 'update', { // TODO: which permission should be allowed to copy between projects outside of cloning?
    project: sourceProjectData[0].id
  });
  await hasPermission('project', 'update', { // TODO: which permission should be allowed to copy between projects outside of cloning?
    project: destinationProjectData[0].id
  });
  let data: copyProjectGroups = {
    sqlClientPool: sqlClientPool,
    models: models,
    sourceProjectId: sourceProjectData[0].id,
    destinationProjectId: destinationProjectData[0].id,
    defaultGroupUsers: false
  }
  await copyProjectGroupsFromProject(data)
};

async function copyProjectGroupsFromProject(input: copyProjectGroups) {
  const sourceProjectGroups = await groupHelpers(input.sqlClientPool).selectGroupsByProjectId(input.models, input.sourceProjectId)
  const destinationProjectGroups = await groupHelpers(input.sqlClientPool).selectGroupsByProjectId(input.models, input.destinationProjectId)
  const destinationDefaultGroupIdx = destinationProjectGroups.findIndex(el => el.type === "project-default-group")
  for (const pGroup in sourceProjectGroups) {
    if (sourceProjectGroups[pGroup].type == "project-default-group") {
      if (input.defaultGroupUsers) {
        // add project users to destination project group
        const group = await input.models.GroupModel.loadGroupById(sourceProjectGroups[pGroup].id);
        const destinationGroup = await input.models.GroupModel.loadGroupById(destinationProjectGroups[destinationDefaultGroupIdx].id);
        const defaultGroupMembers = await input.models.GroupModel.getGroupMembership(group);
        const destinationDefaultGroupMembers = await input.models.GroupModel.getGroupMembership(destinationGroup);
        for (const user of defaultGroupMembers) {
          if (!user.user.email.startsWith('default-user@')) {
            // if user doesn't exist in the project-default group already, don't add them
            if (destinationDefaultGroupMembers.findIndex(el => el.user.email === user.user.email) == -1) {
              const kcUser = await input.models.UserModel.loadUserById(user.user.id);
              await input.models.GroupModel.addUserToGroup(kcUser, destinationGroup, user.role);
            }
          }
        }
      }
    } else {
      // add group to destination project if it doesn't already exist on the destination project
      if (destinationProjectGroups.findIndex(el => el.name === sourceProjectGroups[pGroup].name) == -1) {
        const group = await input.models.GroupModel.loadGroupById(sourceProjectGroups[pGroup].id);
        await input.models.GroupModel.addProjectToGroup(input.destinationProjectId, group);
      }
    }
  }
};

/*
  copyProjectNotifications will copy the project notifications association for a project from another project
  only available for projects within an organization
*/
export const copyProjectNotifications: ResolverFn = async (
  root,
  {
    sourceProject, destinationProject
  },
  { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes }
) => {
  // organization only, or anyone with project update on both projects?
  // check permission on both projects is required
  const sourceProjectData = await query(sqlClientPool, Sql.selectProjectByName(sourceProject));
  const destinationProjectData = await query(sqlClientPool, Sql.selectProjectByName(destinationProject));
  await hasPermission('project', 'update', { // TODO: which permission should be allowed to copy between projects outside of cloning?
    project: sourceProjectData[0].id
  });
  await hasPermission('project', 'update', { // TODO: which permission should be allowed to copy between projects outside of cloning?
    project: destinationProjectData[0].id
  });
  let data: copyProjectNotifications = {
    sqlClientPool: sqlClientPool,
    sourceProjectId: sourceProjectData[0].id,
    destinationProjectId: destinationProjectData[0].id,
  }
  await copyProjectNotificationsFromProject(data)
};

async function copyProjectNotificationsFromProject(input: copyProjectNotifications) {
  const sourceNotifications = await query(input.sqlClientPool, knex('project_notification').where('pid', input.sourceProjectId).toString());
  const destinationNotifications = await query(input.sqlClientPool, knex('project_notification').where('pid', input.destinationProjectId).toString());
  for (const item of sourceNotifications) {
    const exists = destinationNotifications.some(d => d.nid === item.nid && d.type === item.type);
    if (!exists) {
      item.pid = input.destinationProjectId
      await query(
        input.sqlClientPool,
        notificationsSql.createProjectNotification({...item, notificationType: item.type})
      );
    }
  }
};

/*
  copyProjectMetadata will copy the project metadata from one project to another
  only available for projects within an organization
*/
export const copyProjectMetadata: ResolverFn = async (
  root,
  {
    sourceProject, destinationProject
  },
  { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes }
) => {
  // organization only, or anyone with project update on both projects?
  // TODO: check permission on both projects is required
};


/*
  copyProjectVariables copies project scoped variables in one project to another
  only available for projects within an organization
*/
export const copyProjectVariables: ResolverFn = async (
  root,
  {
    sourceProject, destinationProject
  },
  { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes }
) => {
  // organization only, or anyone with project update on both projects?
  // check permission on both projects is required
  const sourceProjectData = await query(sqlClientPool, Sql.selectProjectByName(sourceProject));
  const destinationProjectData = await query(sqlClientPool, Sql.selectProjectByName(destinationProject));
  await hasPermission('project', 'update', { // TODO: which permission should be allowed to copy between projects outside of cloning?
    project: sourceProjectData[0].id
  });
  await hasPermission('project', 'update', { // TODO: which permission should be allowed to copy between projects outside of cloning?
    project: destinationProjectData[0].id
  });
  let data: copyProjectVariables = {
    sqlClientPool: sqlClientPool,
    sourceProjectId: sourceProjectData[0].id,
    destinationProjectId: destinationProjectData[0].id,
  }
  await copyProjectVariablesFromProject(data)
};

async function copyProjectVariablesFromProject(input: copyProjectVariables) {
  const sourceVariables = await query(input.sqlClientPool, knex('env_vars').where('project', input.sourceProjectId).toString());
  const destinationVariables = await query(input.sqlClientPool, knex('env_vars').where('project', input.destinationProjectId).toString());
  for (const item of sourceVariables) {
    // reject before any values are compared, otherwise the success or failure of the
    // copy would reveal whether a hidden value matches a visible one
    if (destinationVariables.some(d => d.name === item.name && (d.hidden || item.hidden))) {
      throw new Error(`Variable "${item.name}" already exists in the destination and is hidden in the source or destination, it cannot be copied.`);
    }
  }
  for (const item of sourceVariables) {
    // this may need some adjusting for better error handling if the destination has variables with the same name with different scopes
    // but for fresh destinations, this works fine
    const exists = destinationVariables.some(d => d.name === item.name && decryptValue(d.value) === decryptValue(item.value) && d.scope === item.scope);
    if (!exists) {
      delete(item.id)
      item.project = input.destinationProjectId
      await query(
        input.sqlClientPool,
        envvarSql.insertEnvVariable(item)
      );
    }
  }
};

/*
  copyEnvironmentVariables copies environment scoped variables in one environment in a project, to another environment in the same project, or a different project
  only available for projects within an organization
*/
export const copyEnvironmentVariables: ResolverFn = async (
  root,
  {
    sourceProject, sourceEnvironment, destinationProject, destinationEnvironment
  },
  { sqlClientPool, hasPermission, userActivityLogger, models, adminScopes }
) => {
  // organization only, or anyone with project update on both projects?
  // check permission on both projects/environments is required
  const sourceProjectData = await query(sqlClientPool, Sql.selectProjectByName(sourceProject));
  const destinationProjectData = await query(sqlClientPool, Sql.selectProjectByName(destinationProject));
  await hasPermission('project', 'update', { // TODO: which permission should be allowed to copy between environments outside of cloning?
    project: sourceProjectData[0].id
  });
  await hasPermission('project', 'update', { // TODO: which permission should be allowed to copy between environments outside of cloning?
    project: destinationProjectData[0].id
  });
  const sourceEnv = await environmentHelpers(sqlClientPool).getEnvironmentByNameAndProject(sourceEnvironment, sourceProjectData[0].id)
  const sourceEnvData = sourceEnv[0]
  if (!sourceEnvData) {
    throw new Error(
      `Environment doesn't exist in project`
    );
  }
  const destEnv = await environmentHelpers(sqlClientPool).getEnvironmentByNameAndProject(destinationEnvironment, destinationProjectData[0].id)
  const destEnvData = destEnv[0]
  if (!destEnvData) {
    throw new Error(
      `Environment doesn't exist in project`
    );
  }
  let data: copyEnvironmentVariables = {
    sqlClientPool: sqlClientPool,
    sourceEnvironmentId: sourceEnvData.id,
    destinationEnvironmentId: destEnvData.id,
  }
  await copyEnvironmentVariablesFromProject(data)
};

async function copyEnvironmentVariablesFromProject(input: copyEnvironmentVariables) {
  const sourceVariables = await query(input.sqlClientPool, knex('env_vars').where('environment', input.sourceEnvironmentId).toString());
  const destinationVariables = await query(input.sqlClientPool, knex('env_vars').where('environment', input.destinationEnvironmentId).toString());
  for (const item of sourceVariables) {
    // reject before any values are compared, otherwise the success or failure of the
    // copy would reveal whether a hidden value matches a visible one
    if (destinationVariables.some(d => d.name === item.name && (d.hidden || item.hidden))) {
      throw new Error(`Variable "${item.name}" already exists in the destination and is hidden in the source or destination, it cannot be copied.`);
    }
  }
  for (const item of sourceVariables) {
    // this may need some adjusting for better error handling if the destination has variables with the same name with different scopes
    // but for fresh destinations, this works fine
    const exists = destinationVariables.some(d => d.name === item.name && decryptValue(d.value) === decryptValue(item.value) && d.scope === item.scope);
    if (!exists) {
      delete(item.id)
      item.environment = input.destinationEnvironmentId
      await query(
        input.sqlClientPool,
        envvarSql.insertEnvVariable(item)
      );
    }
  }
};

/*
  getProjectCloneByProject is a field resolver
  it has no permission checks as it isn't called directly
  used to retrieve the status of a project clone
*/
export const getProjectCloneByProject: ResolverFn = async (
  input,
  args,
  { sqlClientPool }
) => {
  // check if projectclone exists for project
  if (input.clone) {
    const rows = await query(sqlClientPool, Sql.selectProjectClone(input.clone));
    if (rows.length > 0) {
      return rows[0]
    }
  }
  return null; // return null if no cloning data for project
};
export const getSourceProjectForCloneProject: ResolverFn = async (
  input,
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  const rows = await query(sqlClientPool, Sql.selectProjectById(input.sourceProject));
  // augment source project with the clone id
  return { ...rows[0], cloneId: input.id };
};

export const getDestinationProjectForCloneProject: ResolverFn = async (
  input,
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  const rows = await query(sqlClientPool, Sql.selectProjectById(input.destinationProject));
  return rows[0]
};

async function getDeploymentsOrTasks(sqlClientPool, cloneId, projectId, project, type) {
  let cloneDeployments = knex('project_clone_task_deployments')
    .pluck('tdid')
    .where('cid', cloneId)
    .andWhere('project', project)
    .andWhere('type', type)
    .andWhere('pid', projectId)

  const idsResult = await query(sqlClientPool, cloneDeployments.toString());
  const ids = idsResult.map(r => r.tdid);

  if (type == "task") {
    let queryBuilder = knex('task')
      .whereIn('id', ids)
      .orderBy('created', 'desc')
      .orderBy('id', 'desc');
    return query(sqlClientPool, queryBuilder.toString());
  }
  let queryBuilder = knex('deployment')
    .whereIn('id', ids)
    .orderBy('created', 'desc')
    .orderBy('id', 'desc');

  return query(sqlClientPool, queryBuilder.toString());
}

export const getDeploymentsByDestinationProjectForCloneProjectId: ResolverFn = async (
  input,
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  return getDeploymentsOrTasks(sqlClientPool, input.clone, input.id, 'destination', 'deployment')
};

export const getTasksByDestinationProjectForCloneProjectId: ResolverFn = async (
  input,
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  return getDeploymentsOrTasks(sqlClientPool, input.clone, input.id, 'destination', 'task')
};

export const getTasksBySourceProjectForCloneProjectId: ResolverFn = async (
  input,
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  // use the augmented cloneId from source project
  return getDeploymentsOrTasks(sqlClientPool, input.cloneId, input.id, 'source', 'task')
};

export const getRestrictionsByProject: ResolverFn = async (
  input,
  args,
  { sqlClientPool, hasPermission, adminScopes }
) => {
  return await Helpers(sqlClientPool).getProjectRestrictions(input.id);
};

export const projectCloneSubscriber = createProjectFilteredSubscriber([
  EVENTS.PROJECTCLONE
]);

export const getWebhookToken: ResolverFn = async (
  project,
  _args,
  { hasPermission }
) => {
  await hasPermission('project', 'viewWebhookToken', {
    project: project.id
  });

  return project.webhookToken;
};

export const getProjectWebhookToken: ResolverFn = async (
  root,
  args,
  { sqlClientPool, hasPermission }
) => {
  const rows = await query(sqlClientPool, Sql.selectProjectByName(args.name));
  const project = rows[0];

  if (!project) {
    return null;
  }

  await hasPermission('project', 'viewWebhookToken', {
    project: project.id
  });

  return project.webhookToken;
};