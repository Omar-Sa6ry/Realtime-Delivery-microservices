/**
 * Apollo Gateway `formatError` — normalises subgraph / gateway errors into a
 * single envelope. Extracted verbatim from the historical inline closure in
 * `app.module.ts` (behaviour preserved exactly).
 */
function mapHttpStatusToGraphQLCode(statusCode: number): string {
  switch (statusCode) {
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 429:
      return 'TOO_MANY_REQUESTS';
    case 404:
      return 'NOT_FOUND';
    default:
      return statusCode >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST';
  }
}

export function formatGatewayError(error: any): any {
  // Handle subgraph errors (new format: extensions directly on error)
  const subgraphError = error.extensions;

  if (
    subgraphError &&
    subgraphError.success === false &&
    subgraphError.statusCode
  ) {
    const statusCode = Number(subgraphError.statusCode);
    return {
      success: false,
      statusCode,
      message: error.message,
      timeStamp: subgraphError.timeStamp || new Date().toISOString(),
      error: subgraphError.error,
      extensions: {
        ...subgraphError,
        code:
          subgraphError.code &&
          subgraphError.code !== 'INTERNAL_SERVER_ERROR'
            ? subgraphError.code
            : mapHttpStatusToGraphQLCode(statusCode),
        statusCode,
      },
    } as any;
  }

  // Handle legacy subgraph error format (if any)
  const legacySubgraphError = error.extensions?.response?.body?.errors?.[0];
  if (legacySubgraphError) {
    const statusCode = Number(legacySubgraphError.statusCode || 400);
    return {
      success: false,
      statusCode,
      message: legacySubgraphError.message,
      timeStamp: legacySubgraphError.timeStamp || new Date().toISOString(),
      extensions: {
        code: mapHttpStatusToGraphQLCode(statusCode),
        statusCode,
      },
    } as any;
  }

  // Handle gateway-level errors
  const originalError = error.extensions?.originalError as any;
  const msg = originalError?.message || error.message;
  const defaultStatus =
    error.extensions?.code === 'INTERNAL_SERVER_ERROR' ? 500 : 400;
  const code = Number(
    error.extensions?.statusCode || originalError?.statusCode || defaultStatus,
  );

  return {
    success: false,
    statusCode: code,
    message: Array.isArray(msg) ? msg[0] : msg,
    timeStamp: new Date().toISOString(),
    extensions: {
      ...error.extensions,
      code:
        (error.extensions?.code &&
          error.extensions.code !== 'INTERNAL_SERVER_ERROR'
          ? error.extensions.code
          : mapHttpStatusToGraphQLCode(code)),
      statusCode: code,
    },
  } as any;
}
