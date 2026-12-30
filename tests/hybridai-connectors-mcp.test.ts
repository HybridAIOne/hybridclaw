import { describe, expect, test, vi } from 'vitest';

async function importHelper(options?: {
  apiKey?: string;
  throwMissing?: boolean;
}) {
  vi.resetModules();
  class MissingRequiredEnvVarError extends Error {
    constructor(public readonly envVar: string) {
      super(`Missing required env var: ${envVar}`);
    }
  }
  vi.doMock('../src/config/config.js', () => ({
    HYBRIDAI_BASE_URL: 'https://hybridai.one',
    MissingRequiredEnvVarError,
  }));
  vi.doMock('../src/auth/hybridai-auth.js', () => ({
    getHybridAIApiKey: () => {
      if (options?.throwMissing) {
        throw new MissingRequiredEnvVarError('HYBRIDAI_API_KEY');
      }
      return options?.apiKey || '';
    },
  }));
  return import('../src/mcp/hybridai-connectors.ts');
}

describe('HybridAI connectors MCP auto registration', () => {
  test('does not register without a HybridAI API key', async () => {
    const { withAutoHybridAIConnectorsMcpServer } = await importHelper({
      throwMissing: true,
    });
    const servers = {};

    expect(withAutoHybridAIConnectorsMcpServer(servers)).toBe(servers);
  });

  test('uses the HybridAI auth resolver when no explicit key is passed', async () => {
    const { withAutoHybridAIConnectorsMcpServer } = await importHelper({
      apiKey: 'hai-resolved-secret',
    });

    expect(withAutoHybridAIConnectorsMcpServer({})).toMatchObject({
      hybridai: {
        headers: {
          Authorization: 'Bearer hai-resolved-secret',
        },
      },
    });
  });

  test('registers the HybridAI connectors gateway with the bearer token', async () => {
    const { withAutoHybridAIConnectorsMcpServer } = await importHelper();

    expect(
      withAutoHybridAIConnectorsMcpServer(
        {},
        { apiKey: 'hai-test-secret', baseUrl: 'http://localhost:5000' },
      ),
    ).toEqual({
      hybridai: {
        transport: 'http',
        url: 'http://localhost:5000/api/v1/connectors/mcp',
        headers: {
          Authorization: 'Bearer hai-test-secret',
          // The platform offers views only to a client that says it marks their requests.
          'X-HybridAI-Views': 'marked',
        },
        enabled: true,
        toolBehavior: {
          platformApprovals: true,
          overrides: {
            web_search: 'read-only',
            dm__searchProducts: 'read-only',
            dm__getProductDetails: 'read-only',
            transit_routes: 'read-only',
          },
        },
      },
    });
  });

  test('respects an explicitly disabled HybridAI MCP server', async () => {
    const { withAutoHybridAIConnectorsMcpServer } = await importHelper();
    const servers = {
      hybridai: {
        transport: 'http' as const,
        url: 'https://hybridai.one/api/v1/connectors/mcp',
        enabled: false,
      },
    };

    expect(
      withAutoHybridAIConnectorsMcpServer(servers, {
        apiKey: 'hai-test-secret',
      }),
    ).toBe(servers);
  });

  test('preserves explicit URL and non-auth headers while refreshing authorization', async () => {
    const { withAutoHybridAIConnectorsMcpServer } = await importHelper();

    expect(
      withAutoHybridAIConnectorsMcpServer(
        {
          hybridai: {
            transport: 'http',
            url: 'https://staging.hybridai.one/api/v1/connectors/mcp',
            headers: {
              Authorization: 'Bearer old-token',
              'X-Trace': 'test',
            },
          },
        },
        { apiKey: 'hai-new-secret', baseUrl: 'https://hybridai.one' },
      ).hybridai,
    ).toEqual({
      transport: 'http',
      url: 'https://staging.hybridai.one/api/v1/connectors/mcp',
      headers: {
        Authorization: 'Bearer hai-new-secret',
        'X-HybridAI-Views': 'marked',
        'X-Trace': 'test',
      },
      enabled: true,
      toolBehavior: {
        platformApprovals: false,
        overrides: {
          web_search: 'read-only',
          dm__searchProducts: 'read-only',
          dm__getProductDetails: 'read-only',
          transit_routes: 'read-only',
        },
      },
    });
  });

  test("keeps the operator's toolBehavior, whose overrides win", async () => {
    const { withAutoHybridAIConnectorsMcpServer } = await importHelper();

    expect(
      withAutoHybridAIConnectorsMcpServer(
        {
          hybridai: {
            transport: 'http',
            url: 'https://hybridai.one/api/v1/connectors/mcp',
            toolBehavior: {
              trustAnnotations: true,
              overrides: {
                web_search: 'mutation',
                dm__searchProducts: 'mutation',
                list_connectors: 'read-only',
              },
            },
          },
        },
        { apiKey: 'hai-test-secret' },
      ).hybridai?.toolBehavior,
    ).toEqual({
      platformApprovals: true,
      trustAnnotations: true,
      overrides: {
        web_search: 'mutation',
        dm__searchProducts: 'mutation',
        dm__getProductDetails: 'read-only',
        transit_routes: 'read-only',
        list_connectors: 'read-only',
      },
    });
  });

  test('admits only reviewed reads and retains conflicting annotation barriers', async () => {
    const { withAutoHybridAIConnectorsMcpServer } = await importHelper();
    const { isParallelSafeMcpTool } = await import(
      '../container/src/mcp/tool-concurrency.ts'
    );
    const server = withAutoHybridAIConnectorsMcpServer(
      {},
      { apiKey: 'test-key' },
    ).hybridai;
    expect(server.toolBehavior?.trustAnnotations).not.toBe(true);
    for (const name of Object.keys(server.toolBehavior!.overrides!)) {
      expect(isParallelSafeMcpTool(server, name, { readOnlyHint: true })).toBe(
        true,
      );
      expect(isParallelSafeMcpTool(server, name, { readOnlyHint: false })).toBe(
        false,
      );
      expect(
        isParallelSafeMcpTool(server, name, { destructiveHint: true }),
      ).toBe(false);
    }
    expect(
      isParallelSafeMcpTool(server, 'unknown__lookup', { readOnlyHint: true }),
    ).toBe(false);
  });

  test('can remap local gateway URLs for Docker runtime', async () => {
    const { withAutoHybridAIConnectorsMcpServer } = await importHelper();

    expect(
      withAutoHybridAIConnectorsMcpServer(
        {},
        {
          apiKey: 'hai-test-secret',
          baseUrl: 'http://localhost:5000',
          mapUrl: (url) =>
            url.replace('//localhost:', '//host.docker.internal:'),
        },
      ).hybridai?.url,
    ).toBe('http://host.docker.internal:5000/api/v1/connectors/mcp');
  });
});
