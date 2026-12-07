import http from 'http';
import util from 'util';
import { logger } from './loggers/logger';
import { toNumber } from './util/func';
import { getConfigFromEnv } from './util/config';
import { app, configureApp } from './app';
import { getSchema, getGrantOrLegacyCredsFromToken } from './apolloServer';
import { getKeycloakAdminClient } from './clients/keycloak-admin';
import { sqlClientPool } from './clients/sqlClient';
import { esClient } from './clients/esClient';
import { User } from './models/user';
import { Group } from './models/group';
import { Environment } from './models/environment';
import { keycloakGrantManager } from './clients/keycloakClient';
import { keycloakHasPermission, legacyHasPermission } from './util/auth';
import { AuthenticationError } from 'apollo-server-express';
const { createHandler } = require('graphql-sse/lib/use/http');

export const createServer = async () => {
  logger.verbose('Starting the api...');

  await configureApp();

  const port = toNumber(getConfigFromEnv('PORT', '3000'));

  const schema = await getSchema();

  const sseHandler = createHandler({
    schema: schema,
    authenticate: async (req) => {
      const authHeader = req.raw.headers.authorization || req.raw.headers.Authorization;

      if (!authHeader) {
        logger.error('SSE: No authorization header');
        throw new AuthenticationError('Auth token missing.');
      }

      const authToken = authHeader.replace('Bearer ', '').replace('bearer ', '');

      try {
        const { grant, legacyCredentials } = await getGrantOrLegacyCredsFromToken(authToken);
        (req.raw as any)._sseAuth = { grant, legacyCredentials };
        return true; // just signal success; data is on the request
      } catch (e) {
        logger.error(`SSE auth failed: ${e.message}`);
        throw new AuthenticationError('Auth token invalid.');
      }
    },
    context: async (req, params) => {
      const { grant: keycloakGrant, legacyCredentials: legacyGrant } = (req.raw as any)._sseAuth || {};

      const keycloakAdminClient = await getKeycloakAdminClient();
      const modelClients = { sqlClientPool, keycloakAdminClient, esClient };

      let currentUser: any = { id: undefined };
      let serviceAccount = {};
      let keycloakUsersGroups = [];
      let groupRoleProjectIds = [];
      let platformOwner = false;
      let platformViewer = false;

      if (keycloakGrant) {
        try {
          const userId = keycloakGrant.access_token.content.sub;
          keycloakUsersGroups = await User(modelClients).getAllGroupsForUser(userId);
          serviceAccount = await keycloakGrantManager.obtainFromClientCredentials(undefined, undefined);
          currentUser = await User(modelClients).loadUserById(userId);
          const userRoleMapping = await keycloakAdminClient.users.listRealmRoleMappings({ id: currentUser.id });
          platformOwner = userRoleMapping.some(role => role.name === 'platform-owner');
          platformViewer = userRoleMapping.some(role => role.name === 'platform-viewer');
          groupRoleProjectIds = await User(modelClients).getAllProjectsIdsForUser(currentUser.id, keycloakUsersGroups);
          await User(modelClients).userLastAccessed(currentUser);
        } catch (e) {
          logger.error('Error loading user details for SSE subscription', e.message);
          throw new AuthenticationError('Failed to load user context for SSE subscription');
        }
      }

      if (legacyGrant) {
        const { role } = legacyGrant;
        if (role === 'admin') {
          platformOwner = true;
        }
      }

      const hasPermission = keycloakGrant
        ? keycloakHasPermission(keycloakGrant, modelClients, serviceAccount, currentUser, groupRoleProjectIds)
        : legacyGrant
        ? legacyHasPermission(legacyGrant)
        : () => false;

      logger.debug('SSE: Created context', {
        hasKeycloakGrant: !!keycloakGrant,
        hasLegacyGrant: !!legacyGrant,
        platformOwner,
        platformViewer
      });

      return {
        keycloakAdminClient,
        sqlClientPool,
        hasPermission,
        keycloakGrant,
        legacyGrant,
        models: {
          UserModel: User(modelClients),
          GroupModel: Group(modelClients),
          EnvironmentModel: Environment(modelClients)
        },
        keycloakUsersGroups,
        adminScopes: { platformOwner, platformViewer },
      };
    },
    onSubscribe: async (req, params) => {
      logger.debug('SSE onSubscribe', {
        operationName: params?.operationName,
        query: params?.query,
        variables: params?.variables
      });
    },
    onNext: (req, params, result) => {
      logger.debug('SSE onNext', {
        hasResult: !!result,
        resultData: result?.data,
        errors: result?.errors
      });
    },
    onError: (req, params, errors) => {
      logger.error('SSE onError', {
        errors: errors,
        params: params
      });
    },
    onComplete: (req, params) => {
      logger.verbose('SSE connection completed', { params });
    },
  });

  const server = http.createServer(async (req, res) => {
    if (req.url?.startsWith('/graphql/stream')) {
      const origin = process.env.CORS_ORIGIN || '*';
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, apollo-require-preflight');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      try {
        await sseHandler(req, res);
      } catch (error: any) {
        logger.error('SSE handler error', {
          error: error.message,
          stack: error.stack
        });
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Internal server error' }));
        }
      }
    } else {
      app(req, res);
    }
  });
  server.setTimeout(900000);

  logger.info(`SSE subscription endpoint ready at http://localhost:${port}/graphql/stream`);

  const listen = util.promisify(server.listen).bind(server);
  await listen(port);

  logger.info(`API is ready on port ${port.toString()}`);

  return server;
};
