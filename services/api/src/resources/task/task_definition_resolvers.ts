import * as R from 'ramda';
import { query, isPatchEmpty } from '../../util/db';
import { Sql } from './sql';
import { Helpers } from './helpers';
import { Filters } from './filters';
import { Helpers as environmentHelpers } from '../environment/helpers';
import { Helpers as projectHelpers } from '../project/helpers';
import { Helpers as groupHelpers } from '../group/helpers';
import { Helpers as deploymentHelpers } from '../deployment/helpers';
import { Validators as envValidators } from '../environment/validators';
import {
  TaskRegistration,
  AdvancedTaskDefinitionInterface,
  AdvancedTaskDefinitionType,
  isAdvancedTaskDefinitionSystemLevelTask,
  getAdvancedTaskDefinitionType
} from './models/taskRegistration';
import * as advancedTaskArgument from './models/advancedTaskDefinitionArgument'
import * as advancedTaskToolbox from './advancedtasktoolbox';
import { KeycloakUnauthorizedError } from '../../util/auth';
import { generateTaskName } from '@lagoon/commons/dist/util/lagoon';
import { TaskSourceType } from '@lagoon/commons/dist/types';

enum AdvancedTaskDefinitionTarget {
  Group,
  Project,
  Environment,
  SystemWide
}

const TASK_PERMISSION_LEVELS = ['GUEST', 'MAINTAINER', 'DEVELOPER'];

const taskStatusTypeToString = R.cond([
  [R.equals('ACTIVE'), R.toLower],
  [R.equals('SUCCEEDED'), R.toLower],
  [R.equals('FAILED'), R.toLower],
  [R.T, R.identity]
]);

const PermissionsToRBAC = (permission: string) => {
  return `invoke:${permission.toLowerCase()}`;
};

export const allAdvancedTaskDefinitions = async (root, args, {sqlClientPool, hasPermission, models, adminScopes}) => {
  //is the user a system admin?
  try {
    await hasPermission('advanced_task','create:advanced');
  } catch(e) {
    throw new KeycloakUnauthorizedError("Only system admins have access to view all advanced task definitions");
  }

  let adTaskDefs = await query(
    sqlClientPool,
    Sql.selectAdvancedTaskDefinitions()
  );

  const atf = advancedTaskToolbox.advancedTaskFunctions(sqlClientPool, models, hasPermission, adminScopes);

  for(let i = 0; i < adTaskDefs.length; i++) {
    adTaskDefs[i].advancedTaskDefinitionArguments = await atf.advancedTaskDefinitionArguments(adTaskDefs[i].id);
  }

  return adTaskDefs;
}

export const advancedTaskDefinitionById = async (
  root,
  { id },
  { sqlClientPool, hasPermission, models, adminScopes }
) => {

  const atf = advancedTaskToolbox.advancedTaskFunctions(sqlClientPool, models, hasPermission, adminScopes);
  await hasPermission('task', 'view', {});
  const advancedTaskDef = await atf.advancedTaskDefinitionById(
    id
  );

  if(await atf.permissions.canUserSeeTaskDefinition(advancedTaskDef) == false) {
    throw new Error("You do not have permission");
  }

  return advancedTaskDef;
};


export const getRegisteredTasksByEnvironmentId = async (
  { id },
  {},
  { sqlClientPool, hasPermission, models, adminScopes }
) => {
  let rows;

  if (!R.isEmpty(id)) {
    rows = await resolveTasksForEnvironment(
      {},
      { environment: id },
      { sqlClientPool, hasPermission, models, adminScopes }
    );

    rows = await Filters.filterAdminTasks(hasPermission, rows);
  }

  return rows;
};

export const resolveTasksForEnvironment = async (
  root,
  { environment },
  { sqlClientPool, hasPermission, models, adminScopes }
) => {
  const environmentDetails = await environmentHelpers(
    sqlClientPool
  ).getEnvironmentById(environment);

  if (!adminScopes.platformOwner && !adminScopes.platformViewer) {
    await hasPermission('task', 'view', {
      project: environmentDetails.project
    });
  }

  let environmentRows = await query(
    sqlClientPool,
    Sql.selectAdvancedTaskDefinitionsForEnvironment(environment)
  );

  const proj = await projectHelpers(sqlClientPool).getProjectByEnvironmentId(
    environment
  );

  let projectRows = await query(
    sqlClientPool,
    Sql.selectAdvancedTaskDefinitionsForProject(proj.project)
  );

  const projectGroups = await groupHelpers(sqlClientPool).selectGroupsByProjectId(models, proj.projectId)

  const projectGroupsFiltered = R.pluck('name', projectGroups);

  let groupRows = await query(
    sqlClientPool,
    Sql.selectAdvancedTaskDefinitionsForGroups(projectGroupsFiltered)
  );

  const systemWideRows = await query(
    sqlClientPool,
    Sql.selectAdvancedTaskDefinitionsForSystem()
  );

  //@ts-ignore
  let totalRows = R.concat(R.concat(R.concat(environmentRows, projectRows), groupRows), systemWideRows);

  //@ts-ignore
  let rows = R.uniqBy(o => o.name, totalRows);

  //now we filter the permissions
  const currentUsersPermissionForProject = await currentUsersAdvancedTaskRBACRolesForProject(
    hasPermission,
    proj.projectId
  );

  //@ts-ignore
  rows = R.filter(e => currentUsersPermissionForProject.includes(e.permission), rows);

  const atf = advancedTaskToolbox.advancedTaskFunctions(sqlClientPool, models, hasPermission, adminScopes);

  let typeValidatorFactory = advancedTaskArgument.advancedTaskDefinitionTypeFactory(sqlClientPool, null, environment);
  // TODO: this needs to be somehow refactored into all lookups.
  // we might need a "load task" function or something.
  for(let i = 0; i < rows.length; i++ ) {
    //@ts-ignore
    let argsForTask = await atf.advancedTaskDefinitionArguments(rows[i].id);
    let processedArgs = [];
    for(let i = 0; i < argsForTask.length; i++) {
      let processing = argsForTask[i];
      let validator: advancedTaskArgument.ArgumentBase = typeValidatorFactory(processing.type);
      processing.range = await validator.getArgumentRange();
      processedArgs.push(processing);
    }

    //@ts-ignore
    rows[i].advancedTaskDefinitionArguments = processedArgs;
  }

  return rows;
};


const currentUsersAdvancedTaskRBACRolesForProject = async (
  hasPermission,
  projectId: number
) => {
  const rbacPermissions = TASK_PERMISSION_LEVELS;
  let effectivePermissions = [];
  for (let i = 0; i < rbacPermissions.length; i++) {
    try {
      await hasPermission(
        'advanced_task',
        PermissionsToRBAC(rbacPermissions[i]),
        {
          project: projectId
        }
      );
      effectivePermissions.push(rbacPermissions[i]);
    } catch (ex) {
      //we do nothing if this fails ...
    }
  }
  return effectivePermissions;
};

export const advancedTaskDefinitionArgumentById = async (
  root,
  { id },
  { sqlClientPool, hasPermission, models, adminScopes }
) => {
  const rows = await query(
    sqlClientPool,
    Sql.selectAdvancedTaskDefinitionArgumentById(id)
  );
  const argument = R.prop(0, rows);
  if (!argument) {
    return null;
  }

  // if the user is not a platform owner or viewer, check they can see the task this argument belongs to
  if (!adminScopes.platformOwner && !adminScopes.platformViewer) {
    const atf = advancedTaskToolbox.advancedTaskFunctions(sqlClientPool, models, hasPermission, adminScopes);
    const advancedTaskDef = await atf.advancedTaskDefinitionById(argument.advancedTaskDefinition);
    if (await atf.permissions.canUserSeeTaskDefinition(advancedTaskDef) == false) {
      throw new KeycloakUnauthorizedError(`Unauthorized: You don't have permission to "view" on "task"`);
    }
  }

  // the schema returns a list
  return [argument];
};

export const addAdvancedTaskDefinition = async (
  _,
  {
    input
  },
  { sqlClientPool, hasPermission, models, userActivityLogger, adminScopes }
) => {

  const {
    name,
    description,
    image = '',
    type,
    service,
    command,
    project,
    groupName,
    environment,
    permission,
    advancedTaskDefinitionArguments,
    created,
    confirmationText,
  } = input;

  const atb = advancedTaskToolbox.advancedTaskFunctions(
    sqlClientPool, models, hasPermission, adminScopes
  );

  input.deployTokenInjection = input.deployTokenInjection || false;
  input.projectKeyInjection = input.projectKeyInjection || false;
  input.adminOnlyView = input.adminOnlyView || false;
  input.systemWide = input.systemWide || false;

  // We need to validate the incoming data

  // If we have a system wide task, there should be no group/env/project
  if(input.systemWide == true && (environment || groupName || project)) {
    throw Error("When creating a system wide task, you cannot specify a group/project/environment");
  }

  // first, we actually only want either groupName, environment, or project
  if(environment && groupName || environment && project || project && groupName) {
    throw Error("Only one of `environment`, `project`, or `groupName` should be set when creating a custom task.");
  }

  if(input.systemWide == false && (environment == null && groupName == null && project == null)) {
    throw Error("If you're trying to define a system wide task, set 'systemWide' to true, else set a target");
  }

  let projectObj = await getProjectByEnvironmentIdOrProjectId(
    sqlClientPool,
    environment,
    project
  );

  await checkAdvancedTaskPermissions(input, hasPermission, models, projectObj);

  validateAdvancedTaskDefinitionData(input, image, command, type);

  //let's see if there's already an advanced task definition with this name ...
  // Note: this will all be scoped to either System, group, project, or environment
  // hence the filters below.
  const rows = await query(
    sqlClientPool,
    Sql.selectAdvancedTaskDefinitionByNameProjectEnvironmentAndGroup(
      name,
      project,
      environment,
      groupName,
      input.systemWide
    )
  );
  let taskDef = R.prop(0, rows);

  if (taskDef) {
    // At this point, `taskDefMatchedIncoming` will indicate
    // whether the incoming details for a similarly named
    // task _scoped to the system/group/project/environment_
    // exists. If it does, we return its id instead of creating it.
    const taskDefMatchesIncoming =
      taskDef.description == description &&
      taskDef.image == image &&
      taskDef.type == type &&
      (taskDef.type == AdvancedTaskDefinitionType.image ||
        taskDef.command == command);

    // if the similarly named task (scoped to system/group/project/environment) does
    // not match the existing definition, we have to reject this request.
    // A user should delete the task before creating a similarly named, identically scoped
    // task
    if (!taskDefMatchesIncoming) {
      let errorMessage = `Task '${name}' with different definition already exists `;
      if (projectObj) {
        errorMessage += ` for Project ${projectObj.name}`;
      }
      if (environment) {
        errorMessage += ` on environment number ${environment}`;
      }
      if (groupName) {
        errorMessage += ` and group ${groupName}`;
      }
      throw Error(errorMessage);
    }
    return taskDef;
  }


  const { insertId } = await query(
    sqlClientPool,
    Sql.insertAdvancedTaskDefinition({
      id: null,
      name,
      description,
      image,
      command,
      created,
      type,
      service,
      project,
      environment,
      group_name: groupName,
      permission,
      confirmation_text: confirmationText,
      deploy_token_injection: input.deployTokenInjection,
      project_key_injection: input.projectKeyInjection,
      admin_only_view: input.adminOnlyView,
      system_wide: input.systemWide,
    })
  );

  //now attach arguments
  if(advancedTaskDefinitionArguments) {
    for(let i = 0; i < advancedTaskDefinitionArguments.length; i++) {
      if (advancedTaskDefinitionArguments[i].defaultValue) {
        let typeValidatorFactory = advancedTaskArgument.advancedTaskDefinitionTypeFactory(sqlClientPool, null, environment);
        let validator: advancedTaskArgument.ArgumentBase = typeValidatorFactory(advancedTaskDefinitionArguments[i].type);
        if(!(await validator.validateInput(advancedTaskDefinitionArguments[i].defaultValue))) {
          throw new Error(`Invalid input defaultValue "${advancedTaskDefinitionArguments[i].defaultValue}" for type "${advancedTaskDefinitionArguments[i].type}" given for argument "${advancedTaskDefinitionArguments[i].name}"`);
        }
      }
      await query(
        sqlClientPool,
        Sql.insertAdvancedTaskDefinitionArgument({
          id: null,
          advanced_task_definition: insertId,
          name: advancedTaskDefinitionArguments[i].name,
          type: advancedTaskDefinitionArguments[i].type,
          defaultValue: advancedTaskDefinitionArguments[i].defaultValue,
          optional: advancedTaskDefinitionArguments[i].optional,
          displayName: advancedTaskDefinitionArguments[i].displayName,
        })
      );
    }
  }

  userActivityLogger(`User added advanced task definition '${name}'`, {
    project: '',
    event: 'api:addTaskDefinition',
    payload: {
      project: project,
      taskDef: insertId
    }
  });

  return await atb.advancedTaskDefinitionById(
    insertId
  );
};

export const updateAdvancedTaskDefinition = async (
  _,
  {
    input: {
      id,
      patch,
      patch: {
        advancedTaskDefinitionArguments,
      }
    }
  },
  { sqlClientPool, hasPermission, models, userActivityLogger, adminScopes }
) => {
  if (isPatchEmpty({ patch })) {
    throw new Error('Input patch requires at least 1 attribute');
  }

  const atb = advancedTaskToolbox.advancedTaskFunctions(
    sqlClientPool, models, hasPermission, adminScopes
  );

  let oldTask = await atb.advancedTaskDefinitionById(id);

  let oldProjectObj = await getProjectByEnvironmentIdOrProjectId(
    sqlClientPool,
    oldTask.environment,
    oldTask.project
  );

  // Check permission to edit exiting task.
  await checkAdvancedTaskPermissions(oldTask, hasPermission, models, oldProjectObj);

  // we will merge the patch into the advanced task to double check that the final data is still valid
  const updatedTask = { ...oldTask, ...patch };

  // Check permission to on updated task.
  // `oldProjectObj` is used because group/project/environment are not updated.
  // `updatedTask` is used because deployKeyInjection/adminOnlyView could be updated.
  await checkAdvancedTaskPermissions(updatedTask, hasPermission, models, oldProjectObj);

  validateAdvancedTaskDefinitionData(updatedTask, updatedTask.image, updatedTask.command, updatedTask.type);

  await query(
    sqlClientPool,
    Sql.updateAdvancedTaskDefinition({
      id,
      patch: {
        name: updatedTask.name,
        description: updatedTask.description,
        image: updatedTask.image,
        command: updatedTask.command,
        service: updatedTask.service,
        permission: updatedTask.permission,
        confirmationText: updatedTask.confirmationText,
        deployTokenInjection: updatedTask.deployTokenInjection,
        projectKeyInjection: updatedTask.projectKeyInjection,
        adminOnlyView: updatedTask.adminOnlyView,
        // Not updated despite GraphQL Schema allowing it:
        // type: oldTask.type,
        // groupName: oldTask.groupName,
        // project: oldTask.project,
        // environment: oldTask.environment,
      }
    })
  );

  try {
    if (advancedTaskDefinitionArguments) {
      //remove current arguments from task defintion before we add new ones
      await query(
        sqlClientPool,
        Sql.deleteAdvancedTaskDefinitionArgumentByTaskDef(id)
      );

      //add advanced task definition arguments
      for(let i = 0; i < advancedTaskDefinitionArguments.length; i++) {
        await query(
          sqlClientPool,
          Sql.insertAdvancedTaskDefinitionArgument({
            id: null,
            advanced_task_definition: id,
            name: advancedTaskDefinitionArguments[i].name,
            displayName: advancedTaskDefinitionArguments[i].displayName,
            defaultValue: advancedTaskDefinitionArguments[i].defaultValue,
            optional: advancedTaskDefinitionArguments[i].optional,
            type: advancedTaskDefinitionArguments[i].type
          })
        );
      }
    }

    userActivityLogger(`User updated advanced task definition '${id}'`, {
      project: '',
      event: 'api:updateTaskDefinition',
      payload: {
        project: updatedTask.project,
        taskDef: id
      }
    });

    return await atb.advancedTaskDefinitionById(id);
  } catch (error) {
    throw error
  }
}


const getProjectByEnvironmentIdOrProjectId = async (
  sqlClientPool,
  environment,
  project
) => {
  if (environment) {
    let projByEnv = await projectHelpers(sqlClientPool).getProjectByEnvironmentId(
      environment
    );
    return await projectHelpers(sqlClientPool).getProjectById(projByEnv.project);
  }
  if (project) {
    return await projectHelpers(sqlClientPool).getProjectById(project);
  }
  return null;
};

export const invokeRegisteredTask = async (
  root,
  { advancedTaskDefinition, environment, argumentValues, sourceType },
  { sqlClientPool, hasPermission, models, keycloakGrant, legacyGrant, adminScopes }
) => {
  await envValidators(sqlClientPool).environmentExists(environment);

  let task = await getNamedAdvancedTaskForEnvironment(
    sqlClientPool,
    hasPermission,
    advancedTaskDefinition,
    environment,
    models,
    adminScopes
  );

  const atb = advancedTaskToolbox.advancedTaskFunctions(
    sqlClientPool, models, hasPermission, adminScopes
  );

  //here we want to validate the incoming arguments
  let taskArgs = await atb.advancedTaskDefinitionArguments(task.id);

  //let's grab something that'll be able to tell us whether our arguments
  //are valid
  const typeValidatorFactory = advancedTaskArgument.advancedTaskDefinitionTypeFactory(sqlClientPool, task, environment);

  if(argumentValues) {
    for(let i = 0; i < argumentValues.length; i++) {
      //grab the type for this one
      let {advancedTaskDefinitionArgumentName, value} = argumentValues[i];
      let taskArgDef = R.find(R.propEq('name', advancedTaskDefinitionArgumentName))(taskArgs);
      if(!taskArgDef) {
        throw new Error(`Cannot find argument type named ${advancedTaskDefinitionArgumentName}`);
      }

      // if the value is empty and there is a default value on the argument
      if (value.trim() === "" && taskArgDef["defaultValue"]) {
          value = taskArgDef["defaultValue"]
      }

      //@ts-ignore
      let validator: advancedTaskArgument.ArgumentBase = typeValidatorFactory(taskArgDef.type);

      if(!(await validator.validateInput(value))) {
        //@ts-ignore
        throw new Error(`Invalid input "${value}" for type "${taskArgDef.type}" given for argument "${advancedTaskDefinitionArgumentName}"`);
      }
    };
  }


  const environmentDetails = await environmentHelpers(
    sqlClientPool
  ).getEnvironmentById(environment);

  await hasPermission('advanced_task', PermissionsToRBAC(task.permission), {
    project: environmentDetails.project
  });

  // check if project has restriction
  await projectHelpers(sqlClientPool).hasProjectRestriction('no_tasks', environmentDetails.project, adminScopes)

  switch (task.type) {
      case TaskRegistration.TYPE_STANDARD:

        let taskCommandEnvs = '';
        let taskCommand = "";

        if(argumentValues && argumentValues.length > 0) {
          taskCommandEnvs = R.reduce((acc, val) => {
            //@ts-ignore
            return `${acc} ${val.advancedTaskDefinitionArgumentName}="${val.value}"`
          }, taskCommandEnvs, argumentValues);

          taskCommand += `${taskCommandEnvs}; `;
        }

        taskCommand += `${task.command}`;
        sourceType ??= TaskSourceType.API
        const sourceUser = await deploymentHelpers(sqlClientPool).getSourceUser(keycloakGrant, legacyGrant)
        const taskData = await Helpers(sqlClientPool, hasPermission, adminScopes).addTask({
          name: task.name,
          taskName: generateTaskName(),
          environment: environment,
          service: task.service,
          command: taskCommand,
          deployTokenInjection: task.deployTokenInjection,
          projectKeyInjection: task.projectKeyInjection,
          adminOnlyView: task.adminOnlyView,
          execute: true,
          sourceType: sourceType,
          sourceUser: sourceUser,
        });
        return taskData;
        break;
      case TaskRegistration.TYPE_ADVANCED:
        // the return data here is basically what gets dropped into the DB.

        // get any arguments ready for payload
        let payload = {};
        if(argumentValues) {
          for(let i = 0; i < argumentValues.length; i++) {
            //@ts-ignore
            payload[argumentValues[i].advancedTaskDefinitionArgumentName] = argumentValues[i].value;
          }
        }


        const advancedTaskData = await Helpers(sqlClientPool, hasPermission, adminScopes).addAdvancedTask({
          name: task.name,
          taskName: generateTaskName(),
          created: undefined,
          started: undefined,
          completed: undefined,
          environment,
          service: task.service || 'cli',
          image: task.image, //the return data here is basically what gets dropped into the DB.
          payload: payload,
          deployTokenInjection: task.deployTokenInjection,
          projectKeyInjection: task.projectKeyInjection,
          adminOnlyView: task.adminOnlyView,
          remoteId: undefined,
          execute: true,
        });

        return advancedTaskData;
        break;
      default:
        throw new Error('Cannot find matching task');
        break;
    }
};

const getNamedAdvancedTaskForEnvironment = async (
  sqlClientPool,
  hasPermission,
  advancedTaskDefinition,
  environment,
  models,
  adminScopes
):Promise<AdvancedTaskDefinitionInterface> => {
  let rows;

  rows = await resolveTasksForEnvironment(
    {},
    { environment },
    { sqlClientPool, hasPermission, models, adminScopes }
  );

  rows = await Filters.filterAdminTasks(hasPermission, rows);

  //@ts-ignore
  const taskDef = R.find(o => o.id == advancedTaskDefinition, rows);
  if (taskDef == undefined) {
    throw new Error(
      `Task registration '${advancedTaskDefinition}' could not be found.`
    );
  }
  //@ts-ignore
  return <AdvancedTaskDefinitionInterface>taskDef;
};


export const deleteAdvancedTaskDefinition = async (
  root,
  { advancedTaskDefinition },
  { sqlClientPool, hasPermission, models, adminScopes }
) => {
  //load up advanced task definition ...
  const atb = advancedTaskToolbox.advancedTaskFunctions(
    sqlClientPool, models, hasPermission, adminScopes
  );
  const adTaskDef = await atb.advancedTaskDefinitionById(advancedTaskDefinition);

  if (!adTaskDef) {
    throw new Error(
      `Advanced Task ID ${addAdvancedTaskDefinition} cannot be loaded`
    );
  }

  //determine type and check user perms ...
  switch (getAdvancedTaskTarget(adTaskDef)) {
    case AdvancedTaskDefinitionTarget.Environment:
    case AdvancedTaskDefinitionTarget.Project:
      let projectObj = await getProjectByEnvironmentIdOrProjectId(
        sqlClientPool,
        adTaskDef.environment,
        adTaskDef.project
      );

      await hasPermission('task', `add:production`, {
        project: projectObj.id
      });

      break;
    case AdvancedTaskDefinitionTarget.Group:
      const group = await models.GroupModel.loadGroupByIdOrName({
        name: adTaskDef.groupName
      });
      await hasPermission('group', 'update', {
        group: group.id
      });
      break;
    case AdvancedTaskDefinitionTarget.SystemWide:
      await hasPermission('advanced_task', 'delete:advanced');
      break;
    default:
      throw Error('Image Tasks are not yet supported');
  }

  const rows = await query(
    sqlClientPool,
    Sql.selectPermsForTask(advancedTaskDefinition)
  );


  await query(
    sqlClientPool,
    Sql.deleteAdvancedTaskDefinitionArgumentsForTask(advancedTaskDefinition)
  );

  await query(
    sqlClientPool,
    Sql.deleteAdvancedTaskDefinition(advancedTaskDefinition)
  );

  return 'success';
};

const getAdvancedTaskTarget = advancedTask => {
  if (advancedTask.environment != null) {
    return AdvancedTaskDefinitionTarget.Environment;
  } else if (advancedTask.project != null) {
    return AdvancedTaskDefinitionTarget.Project;
  } else if (advancedTask.groupName != null) {
    return AdvancedTaskDefinitionTarget.Group;
  } else {
    return AdvancedTaskDefinitionTarget.SystemWide;
  }
};


function validateAdvancedTaskDefinitionData(input: any, image: any, command: any, type: any) {
  switch (getAdvancedTaskDefinitionType(<AdvancedTaskDefinitionInterface>input)) {
    case AdvancedTaskDefinitionType.image:
      if (!image || 0 === image.length) {
        throw new Error(
          'Unable to create image based task with no image supplied'
        );
      }
      break;
    case AdvancedTaskDefinitionType.command:
      if (!command || 0 === command.length) {
        throw new Error('Unable to create Advanced task definition - no command provided');
      }
      break;
    default:
      throw new Error(
        'Undefined Advanced Task Definition type passed at creation time: ' +
        type
      );
      break;
  }
}

async function checkAdvancedTaskPermissions(input:AdvancedTaskDefinitionInterface, hasPermission: any, models: any, projectObj: any) {
  if (isAdvancedTaskDefinitionSystemLevelTask(input)) {
    await hasPermission('advanced_task', 'create:advanced');
  } else if (getAdvancedTaskDefinitionType(input) == AdvancedTaskDefinitionType.image || input.deployTokenInjection != false || input.adminOnlyView != false) {
    //We're only going to allow administrators to add these for now ...
    await hasPermission('advanced_task', 'create:advanced');
  } else if (input.groupName) {
    const group = await models.GroupModel.loadGroupByIdOrName({
      name: input.groupName
    });
    await hasPermission('group', 'update', {
      group: group.id
    });
  } else if (projectObj) {
    //does the user have permission to actually add to this?
    //i.e. are they a maintainer?
    await hasPermission('task', `add:production`, {
      project: projectObj.id
    });
  }
}
