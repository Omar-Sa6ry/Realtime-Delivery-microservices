export interface SubgraphDefinition {
  name: string;
  url: string;
}

/**
 * Returns the federated subgraph definitions for Apollo Gateway.
 * When `ENABLED_SUBGRAPHS` is set (comma-separated, e.g. `user,notification`),
 * only those subgraphs are awaited at startup and composed into the supergraph.
 * Leaving it unset, empty, or `all` includes every subgraph (default behaviour).
 */
export function getConfiguredSubgraphs(
  env: NodeJS.ProcessEnv = process.env,
): SubgraphDefinition[] {
  const all: SubgraphDefinition[] = [
    {
      name: 'media',
      url: env.MEDIA_SUBGRAPH_URL || 'http://media-srv:4005/media/graphql',
    },
    {
      name: 'notification',
      url:
        env.NOTIFICATION_SERVICE_URL ||
        'http://notification-srv:4004/notification/graphql',
    },
    {
      name: 'realtime',
      url:
        env.REALTIME_SERVICE_URL ||
        'http://realtime-srv:4006/realtime/graphql',
    },
    {
      name: 'search',
      url: env.SEARCH_SERVICE_URL || 'http://search-srv:4007/search/graphql',
    },
    {
      name: 'payment',
      url:
        env.PAYMENT_SUBGRAPH_URL ||
        env.PAYMENT_SERVICE_URL ||
        'http://payment-srv:4002/payment/graphql',
    },
    {
      name: 'user',
      url: env.USER_SERVICE_URL || 'http://user-srv:4001/user/graphql',
    },
    {
      name: 'delivery',
      url:
        env.DELIVERY_SERVICE_URL ||
        'http://delivery-srv:4003/delivery/graphql',
    },
    {
      name: 'driver',
      url: env.DRIVER_SERVICE_URL || 'http://driver-srv:4008/driver/graphql',
    },
    {
      name: 'analytics',
      url:
        env.ANALYTICS_SERVICE_URL ||
        'http://analytics-srv:4009/analytics/graphql',
    },
  ];

  const raw = env.ENABLED_SUBGRAPHS?.trim();
  if (!raw || raw.toLowerCase() === 'all') {
    return all;
  }

  const enabled = new Set(
    raw
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
  const validNames = new Set(all.map((s) => s.name));
  const unknown = [...enabled].filter((name) => !validNames.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown subgraph(s) in ENABLED_SUBGRAPHS: ${unknown.join(', ')}. Valid names: ${[...validNames].join(', ')}`,
    );
  }

  return all.filter((s) => enabled.has(s.name));
}
