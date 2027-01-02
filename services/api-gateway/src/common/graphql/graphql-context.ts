/**
 * Strips any client-supplied identity headers at the gateway edge so only
 * verified `req.user` values populated by `JwtAuthGuard` are forwarded downstream.
 */
export function stripUntrustedIdentityHeaders(req: any): void {
  if (!req?.headers) return;
  delete req.headers['x-user-id'];
  delete req.headers['x-user-role'];
  delete req.headers['x-user-session'];
  delete req.headers['x-session-id'];
}

/**
 * The Apollo Gateway `context` factory: strips untrusted client `x-user-*`
 * headers and returns `{ req, res }`. Identity is populated exclusively by
 * `JwtAuthGuard` after signature verification.
 */
export function buildGraphQLContext({
  req,
  res,
}: {
  req?: any;
  res?: any;
}): { req?: any; res?: any } {
  stripUntrustedIdentityHeaders(req);
  return { req, res };
}
