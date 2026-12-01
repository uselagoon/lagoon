import http from 'http';
import { Registry, Counter, Gauge, Histogram, collectDefaultMetrics } from 'prom-client';
import { logger } from './loggers/logger';
import { getConfigFromEnv } from './util/config';
import { sqlClientPool } from './clients/sqlClient';

export const register = new Registry();
collectDefaultMetrics({ register, prefix: 'lagoon_api_' });

export const graphqlOperationsTotal = new Counter({
  name: 'lagoon_api_graphql_operations_total',
  help: 'Total GraphQL operations, by operation type and root fields',
  labelNames: ['operation_type', 'root_fields', 'status'],
  registers: [register],
});

export const graphqlUserOperationsTotal = new Counter({
  name: 'lagoon_api_graphql_user_operations_total',
  help: 'Total GraphQL operations per authenticated user',
  labelNames: ['user', 'auth_type', 'operation_type'],
  registers: [register],
});

export const graphqlOperationDuration = new Histogram({
  name: 'lagoon_api_graphql_operation_duration_seconds',
  help: 'GraphQL operation duration in seconds',
  labelNames: ['operation_type', 'root_fields'],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [register],
});

export const graphqlPermissionDeniedTotal = new Counter({
  name: 'lagoon_api_graphql_permission_denied_total',
  help: 'Total GraphQL permission denied errors, per user and permission scope',
  labelNames: ['user', 'auth_type', 'operation_type', 'scope', 'resource'],
  registers: [register],
});

export const graphqlOperationDepth = new Histogram({
  name: 'lagoon_api_graphql_operation_depth',
  help: 'Maximum selection depth of GraphQL operations',
  labelNames: ['operation_type'],
  buckets: [1, 2, 3, 4, 5, 6, 8, 10, 15, 20],
  registers: [register],
});

export const graphqlOperationFieldCount = new Histogram({
  name: 'lagoon_api_graphql_operation_field_count',
  help: 'Number of fields selected in GraphQL operations (fragments expanded)',
  labelNames: ['operation_type'],
  buckets: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 5000],
  registers: [register],
});

export const graphqlUserFieldsTotal = new Counter({
  name: 'lagoon_api_graphql_user_fields_total',
  help: 'Total fields selected in GraphQL operations per user (query complexity proxy)',
  labelNames: ['user', 'auth_type'],
  registers: [register],
});

export const graphqlResponseSizeBytes = new Histogram({
  name: 'lagoon_api_graphql_response_size_bytes',
  help: 'Size of the GraphQL response data in bytes',
  labelNames: ['operation_type', 'root_fields'],
  buckets: [512, 2048, 8192, 32768, 131072, 524288, 2097152, 8388608, 33554432, 134217728],
  registers: [register],
});

export const graphqlUserResponseBytesTotal = new Counter({
  name: 'lagoon_api_graphql_user_response_bytes_total',
  help: 'Total GraphQL response bytes per user',
  labelNames: ['user', 'auth_type'],
  registers: [register],
});

export const authFailuresTotal = new Counter({
  name: 'lagoon_api_auth_failures_total',
  help: 'Authentication failures by transport (http, ws, sse), token type and reason',
  labelNames: ['transport', 'auth_type', 'reason'],
  registers: [register],
});

export const sensitiveMutationsTotal = new Counter({
  name: 'lagoon_api_sensitive_mutations_total',
  help: 'Sensitive GraphQL mutations (deletes, deploys, user/group/key/token changes) per user',
  labelNames: ['user', 'auth_type', 'mutation', 'status'],
  registers: [register],
});

export const wsConnectionsActive = new Gauge({
  name: 'lagoon_api_ws_connections_active',
  help: 'Currently open authenticated websocket connections',
  registers: [register],
});

export const wsConnectionsTotal = new Counter({
  name: 'lagoon_api_ws_connections_total',
  help: 'Total authenticated websocket connections per user',
  labelNames: ['user', 'auth_type'],
  registers: [register],
});

export const subscriptionsTotal = new Counter({
  name: 'lagoon_api_subscriptions_total',
  help: 'Total subscription operations started, by transport (ws, sse) and user',
  labelNames: ['transport', 'user', 'auth_type'],
  registers: [register],
});

export const keycloakRequestsTotal = new Counter({
  name: 'lagoon_api_keycloak_requests_total',
  help: 'Requests from the API to Keycloak, by client (grant|admin), operation and outcome',
  labelNames: ['client', 'operation', 'outcome'],
  registers: [register],
});

export const keycloakRequestDuration = new Histogram({
  name: 'lagoon_api_keycloak_request_duration_seconds',
  help: 'Duration of requests from the API to Keycloak',
  labelNames: ['client', 'operation'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

export const dbQueriesTotal = new Counter({
  name: 'lagoon_api_db_queries_total',
  help: 'MariaDB queries by statement type and status',
  labelNames: ['operation', 'status'],
  registers: [register],
});

export const dbQueryDuration = new Histogram({
  name: 'lagoon_api_db_query_duration_seconds',
  help: 'MariaDB query duration by statement type',
  labelNames: ['operation'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register],
});

export const dbPoolWaitsTotal = new Counter({
  name: 'lagoon_api_db_pool_waits_total',
  help: 'Times a query had to queue because no pool connection was free',
  registers: [register],
});

new Gauge({
  name: 'lagoon_api_db_pool_connections',
  help: 'MariaDB pool connections by state (active, idle, total)',
  labelNames: ['state'],
  registers: [register],
  collect() {
    this.set({ state: 'active' }, sqlClientPool.activeConnections());
    this.set({ state: 'idle' }, sqlClientPool.idleConnections());
    this.set({ state: 'total' }, sqlClientPool.totalConnections());
  },
});

new Gauge({
  name: 'lagoon_api_db_pool_waiting_requests',
  help: 'Queries currently queued waiting for a pool connection',
  registers: [register],
  collect() {
    this.set(sqlClientPool.taskQueueSize());
  },
});

new Gauge({
  name: 'lagoon_api_db_pool_connection_limit',
  help: 'Configured MariaDB pool connection limit',
  registers: [register],
  collect() {
    this.set(Number(getConfigFromEnv('API_DB_CONN_LIMIT', '80')));
  },
});

sqlClientPool.on('enqueue', () => dbPoolWaitsTotal.inc());

export const rabbitmqPublishTotal = new Counter({
  name: 'lagoon_api_rabbitmq_publish_total',
  help: 'RabbitMQ publishes (confirmed) by exchange and status',
  labelNames: ['exchange', 'status'],
  registers: [register],
});

export const rabbitmqPublishDuration = new Histogram({
  name: 'lagoon_api_rabbitmq_publish_duration_seconds',
  help: 'Time to publish a message and receive the broker confirm',
  labelNames: ['exchange'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 5],
  registers: [register],
});

export const cacheRequestsTotal = new Counter({
  name: 'lagoon_api_cache_requests_total',
  help: 'Cache lookups by cache name and result (hit, miss, error)',
  labelNames: ['cache', 'result'],
  registers: [register],
});

// Labelled series only appear after their first increment, so seed the known
// label sets at zero. This makes rate() and hit ratio queries usable before
// the first publish or cache lookup happens.
for (const exchange of ['lagoon-tasks', 'lagoon-actions', 'lagoon-logs']) {
  for (const status of ['success', 'error']) {
    rabbitmqPublishTotal.inc({ exchange, status }, 0);
  }
  rabbitmqPublishDuration.zero({ exchange });
}
for (const cache of ['redis_group_name', 'redis_group_id', 'redis_group_members', 'apollo_apq']) {
  for (const result of ['hit', 'miss', 'error']) {
    cacheRequestsTotal.inc({ cache, result }, 0);
  }
}

// Used as the publish observer hook in @lagoon/commons.
export const observeRabbitPublish = (info: { exchange: string; ok: boolean; seconds: number }) => {
  rabbitmqPublishTotal.inc({ exchange: info.exchange, status: info.ok ? 'success' : 'error' });
  rabbitmqPublishDuration.observe({ exchange: info.exchange }, info.seconds);
};

export const startKeycloakRequest = (client: 'grant' | 'admin', operation: string) => {
  const start = process.hrtime.bigint();
  let finished = false;
  return (outcome: string) => {
    if (finished) {
      return;
    }
    finished = true;
    keycloakRequestsTotal.inc({ client, operation, outcome });
    keycloakRequestDuration.observe({ client, operation }, Number(process.hrtime.bigint() - start) / 1e9);
  };
};

export const outcomeFromStatus = (status: number): string =>
  status >= 200 && status < 400 ? 'success' : status >= 500 ? 'http_5xx' : 'http_4xx';

// The admin client uses the global fetch internally, so requests to the
// Keycloak origin are observed by wrapping it. Operation is the admin resource
// (users, groups, ...) rather than the full path to keep cardinality bounded.
export const instrumentKeycloakAdminFetch = (origin: string) => {
  const original: any = (globalThis as any).fetch;
  if (!original || original.__lagoonInstrumented) {
    return;
  }
  const wrapped: any = async (input: any, init?: any) => {
    const url: string = typeof input === 'string' ? input : input?.href ?? input?.url ?? '';
    if (!url.startsWith(origin)) {
      return original(input, init);
    }
    let path = '';
    try {
      path = new URL(url).pathname;
    } catch (e) {
      path = '';
    }
    const match = path.match(/\/admin\/realms\/[^/]+\/([^/]+)/);
    const resource = match
      ? match[1]
      : path.includes('/protocol/openid-connect/token')
      ? 'token'
      : 'other';
    const method = String(init?.method || input?.method || 'GET').toUpperCase();
    const done = startKeycloakRequest('admin', `${method} ${resource}`);
    try {
      const response = await original(input, init);
      done(outcomeFromStatus(response.status));
      return response;
    } catch (err) {
      done('network_error');
      throw err;
    }
  };
  wrapped.__lagoonInstrumented = true;
  (globalThis as any).fetch = wrapped;
};

const MAX_ROOT_FIELDS_LABEL = 120;

// Mutations worth alerting on individually. Matched by name, so new mutations
// following the usual naming are picked up without editing a list.
const SENSITIVE_MUTATION = /^(delete|remove|cancel|deploy)|^(add|update)(User|SshKey|Group|Admin|Organization|Kubernetes|Openshift|DeployTarget)|token|password/i;

const trackResponseSize = getConfigFromEnv('METRICS_RESPONSE_SIZE', 'true') === 'true';

// Computes max depth and total field count of an operation, expanding
// fragments. Fragment cycles are guarded (invalid queries are rejected later).
const measureOperation = (document: any, operation: any): { depth: number; fields: number } => {
  const fragments: Record<string, any> = {};
  for (const def of document?.definitions || []) {
    if (def.kind === 'FragmentDefinition') {
      fragments[def.name.value] = def;
    }
  }
  let fields = 0;
  const walk = (selectionSet: any, depth: number, seen: Set<string>): number => {
    let max = depth;
    for (const sel of selectionSet?.selections || []) {
      if (sel.kind === 'Field') {
        fields++;
        max = Math.max(max, sel.selectionSet ? walk(sel.selectionSet, depth + 1, seen) : depth + 1);
      } else if (sel.kind === 'InlineFragment') {
        max = Math.max(max, walk(sel.selectionSet, depth, seen));
      } else if (sel.kind === 'FragmentSpread') {
        const name = sel.name.value;
        if (!seen.has(name) && fragments[name]) {
          seen.add(name);
          max = Math.max(max, walk(fragments[name].selectionSet, depth, seen));
          seen.delete(name);
        }
      }
    }
    return max;
  };
  const depth = walk(operation?.selectionSet, 0, new Set());
  return { depth, fields };
};

export const getUser = (ctx: any): { user: string; authType: string } => {
  const keycloak = ctx?.keycloakGrant?.access_token?.content;
  if (keycloak) {
    return { user: keycloak.preferred_username || keycloak.sub || 'unknown', authType: 'keycloak' };
  }
  const legacy = ctx?.legacyGrant;
  if (legacy) {
    return { user: legacy.sub || legacy.role || 'unknown', authType: 'legacy' };
  }
  return { user: 'anonymous', authType: 'none' };
};

// Returns the permission scope and resource type for a permission denied error, or null if the error is something else.
const getDeniedPermission = (err: any): { scope: string; resource: string } | null => {
  const original = err?.originalError;
  const message: string = original?.message || err?.message || '';
  const isDenied =
    original?.name === 'KeycloakUnauthorizedError' || /^Unauthorized/.test(message);
  if (!isDenied) {
    return null;
  }
  // Scope and resource are set in code (never from user input), so they are
  // bounded. The format check only guards against an unexpected message shape.
  const match = message.match(/permission to "([a-zA-Z0-9_:.-]{1,40})" on "([a-zA-Z0-9_:.-]{1,40})"/);
  return match ? { scope: match[1], resource: match[2] } : { scope: 'other', resource: 'other' };
};

// Apollo plugin recording operation counts, per-user counts and latency.
export const metricsPlugin = {
  async requestDidStart({ request }: any) {
    const usesApq = !!request?.extensions?.persistedQuery;
    const start = process.hrtime.bigint();
    let operationType = 'unknown';
    let rootFields = 'unknown';
    let user = { user: 'anonymous', authType: 'none' };
    let resolved = false;
    let mutationNames: string[] = [];

    return {
      async didResolveOperation(rc: any) {
        resolved = true;
        operationType = rc.operation?.operation || 'unknown';
        // Root field names come from the schema, so cardinality is bounded.
        rootFields = (rc.operation?.selectionSet?.selections || [])
          .map((sel: any) => sel.name?.value)
          .filter(Boolean)
          .sort()
          .join(',')
          .slice(0, MAX_ROOT_FIELDS_LABEL) || 'unknown';
        user = getUser(rc.context);

        const { depth, fields } = measureOperation(rc.document, rc.operation);
        graphqlOperationDepth.observe({ operation_type: operationType }, depth);
        graphqlOperationFieldCount.observe({ operation_type: operationType }, fields);
        graphqlUserFieldsTotal.inc({ user: user.user, auth_type: user.authType }, fields);

        if (operationType === 'mutation') {
          mutationNames = (rc.operation?.selectionSet?.selections || [])
            .map((sel: any) => sel.name?.value)
            .filter((name: string) => name && SENSITIVE_MUTATION.test(name));
        }
      },
      async willSendResponse(rc: any) {
        if (usesApq) {
          cacheRequestsTotal.inc({
            cache: 'apollo_apq',
            result: rc.metrics?.persistedQueryHit ? 'hit' : 'miss',
          });
        }
        const failed = !resolved || (rc.response?.errors?.length ?? 0) > 0;
        graphqlOperationsTotal.inc({
          operation_type: operationType,
          root_fields: rootFields,
          status: failed ? 'error' : 'success',
        });
        if (!resolved) {
          user = getUser(rc.context);
        }
        graphqlUserOperationsTotal.inc({
          user: user.user,
          auth_type: user.authType,
          operation_type: operationType,
        });
        for (const err of rc.response?.errors || []) {
          const denied = getDeniedPermission(err);
          if (denied) {
            graphqlPermissionDeniedTotal.inc({
              user: user.user,
              auth_type: user.authType,
              operation_type: operationType,
              scope: denied.scope,
              resource: denied.resource,
            });
          }
        }
        for (const mutation of mutationNames) {
          sensitiveMutationsTotal.inc({
            user: user.user,
            auth_type: user.authType,
            mutation,
            status: failed ? 'error' : 'success',
          });
        }
        if (trackResponseSize && rc.response?.data) {
          const bytes = Buffer.byteLength(JSON.stringify(rc.response.data));
          graphqlResponseSizeBytes.observe({ operation_type: operationType, root_fields: rootFields }, bytes);
          graphqlUserResponseBytesTotal.inc({ user: user.user, auth_type: user.authType }, bytes);
        }
        graphqlOperationDuration.observe(
          { operation_type: operationType, root_fields: rootFields },
          Number(process.hrtime.bigint() - start) / 1e9
        );
      },
    };
  },
};

// Serve /metrics on a dedicated port so it is not exposed via the public API ingress.
export const startMetricsServer = () => {
  if (getConfigFromEnv('METRICS_ENABLED', 'true') !== 'true') {
    return;
  }
  const port = Number(getConfigFromEnv('METRICS_PORT', '9100'));
  const metricsServer = http.createServer(async (req, res) => {
    if (req.url === '/metrics') {
      res.setHeader('Content-Type', register.contentType);
      res.end(await register.metrics());
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  metricsServer.listen(port, () => logger.info(`Metrics listening on :${port}/metrics`));
};
