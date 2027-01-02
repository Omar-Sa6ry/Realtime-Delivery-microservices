import { getConfiguredSubgraphs } from './subgraphs.util';

describe('getConfiguredSubgraphs', () => {
  it('returns all 9 subgraphs when ENABLED_SUBGRAPHS is unset or "all"', () => {
    expect(getConfiguredSubgraphs({})).toHaveLength(9);
    expect(getConfiguredSubgraphs({ ENABLED_SUBGRAPHS: '' })).toHaveLength(9);
    expect(getConfiguredSubgraphs({ ENABLED_SUBGRAPHS: 'ALL' })).toHaveLength(
      9,
    );
  });

  it('filters to only the requested subgraphs', () => {
    const result = getConfiguredSubgraphs({
      ENABLED_SUBGRAPHS: 'user, notification , driver',
      USER_SERVICE_URL: 'http://custom-user:4001/user/graphql',
    });

    expect(result.map((s) => s.name).sort()).toEqual([
      'driver',
      'notification',
      'user',
    ]);
    expect(result.find((s) => s.name === 'user')?.url).toBe(
      'http://custom-user:4001/user/graphql',
    );
  });

  it('supports PAYMENT_SUBGRAPH_URL and falls back to PAYMENT_SERVICE_URL', () => {
    const withSubgraph = getConfiguredSubgraphs({
      ENABLED_SUBGRAPHS: 'payment',
      PAYMENT_SUBGRAPH_URL: 'http://p1:4002/payment/graphql',
      PAYMENT_SERVICE_URL: 'http://p2:4002/payment/graphql',
    });
    expect(withSubgraph[0].url).toBe('http://p1:4002/payment/graphql');

    const withLegacy = getConfiguredSubgraphs({
      ENABLED_SUBGRAPHS: 'payment',
      PAYMENT_SERVICE_URL: 'http://p2:4002/payment/graphql',
    });
    expect(withLegacy[0].url).toBe('http://p2:4002/payment/graphql');
  });

  it('throws on unknown subgraph names', () => {
    expect(() =>
      getConfiguredSubgraphs({ ENABLED_SUBGRAPHS: 'user,unknown-svc' }),
    ).toThrow(/Unknown subgraph/);
  });
});
