import { URL } from 'url';

export const APPROVED_TEST_DB_NAME = 'leathermart_test';

/**
 * Strict Preflight Guard for PostgreSQL Integration Tests:
 * 1. Validates both DATABASE_URL and DIRECT_URL.
 * 2. Rejects any cloud, remote, Supabase, pooler, or AWS domain.
 * 3. Enforces that both URLs point strictly to localhost/127.0.0.1.
 * 4. Strictly validates that the database name on both URLs is 'leathermart_test'
 *    (completely separate from ordinary dev database 'leathermart_dev').
 * 5. Fails closed before any Prisma Client instantiation or database write.
 */
export function assertApprovedLocalTestDatabase(
  databaseUrl = process.env.DATABASE_URL,
  directUrl = process.env.DIRECT_URL
) {
  if (!databaseUrl || !directUrl) {
    throw new Error(
      'TEST_GUARD_FATAL: Both DATABASE_URL and DIRECT_URL must be explicitly configured for real database integration tests.'
    );
  }

  const parsedDb = new URL(databaseUrl);
  const parsedDirect = new URL(directUrl);

  const forbiddenHostPatterns = [
    'supabase.co',
    'supabase.com',
    'pooler',
    'aws',
    'rds.amazonaws.com',
    'azure',
  ];

  const allowedHosts = ['localhost', '127.0.0.1', '::1'];

  for (const [varName, parsed] of [
    ['DATABASE_URL', parsedDb],
    ['DIRECT_URL', parsedDirect],
  ]) {
    const hostname = parsed.hostname.toLowerCase();

    // Check for forbidden remote patterns
    if (forbiddenHostPatterns.some((pattern) => hostname.includes(pattern))) {
      throw new Error(
        `TEST_GUARD_FATAL: ${varName} host '${hostname}' contains forbidden cloud/remote domain. Real database integration tests with writes must NEVER run against Supabase staging or production.`
      );
    }

    // Check that host is strictly local loopback
    if (!allowedHosts.includes(hostname)) {
      throw new Error(
        `TEST_GUARD_FATAL: ${varName} host '${hostname}' is not an authorized local loopback address (${allowedHosts.join(', ')}).`
      );
    }

    // Reject transaction pooler port 6543
    if (parsed.port === '6543') {
      throw new Error(
        `TEST_GUARD_FATAL: ${varName} is targeting pooler port 6543. Integration tests require direct session connection to the local test database.`
      );
    }
  }

  // Validate exact database name matching
  const dbName = parsedDb.pathname.replace(/^\//, '');
  const directName = parsedDirect.pathname.replace(/^\//, '');

  if (dbName !== APPROVED_TEST_DB_NAME) {
    throw new Error(
      `TEST_GUARD_FATAL: DATABASE_URL targets database '${dbName}'. Real database integration tests strictly require the dedicated disposable test database '${APPROVED_TEST_DB_NAME}' (separate from development database 'leathermart_dev').`
    );
  }

  if (directName !== APPROVED_TEST_DB_NAME) {
    throw new Error(
      `TEST_GUARD_FATAL: DIRECT_URL targets database '${directName}'. It must match the approved test database '${APPROVED_TEST_DB_NAME}'.`
    );
  }

  return true;
}
