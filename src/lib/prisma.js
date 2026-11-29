import { PrismaClient } from '@prisma/client';
import { env, getDatabaseHost } from '../config/env.js';
import { logger } from '../utils/logger.js';

const globalForPrisma = globalThis;
const rawConnectionUrl = (env.DATABASE_URL || process.env.DATABASE_URL || '').trim();

/**
 * Normalizes connection URL to ensure essential PgBouncer pooler options are configured.
 * @param {string} url
 * @returns {string}
 */
export function normalizeDatabaseUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.hostname.includes('pooler.supabase.com') || parsed.port === '6543') {
      if (!parsed.searchParams.has('pgbouncer')) {
        parsed.searchParams.set('pgbouncer', 'true');
      }
      if (!parsed.searchParams.has('connect_timeout')) {
        parsed.searchParams.set('connect_timeout', '15');
      }
      if (!parsed.searchParams.has('pool_timeout')) {
        parsed.searchParams.set('pool_timeout', '15');
      }
      if (!parsed.searchParams.has('connection_limit')) {
        parsed.searchParams.set('connection_limit', '5');
      }
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

const connectionUrl = normalizeDatabaseUrl(rawConnectionUrl);

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    ...(connectionUrl ? { datasourceUrl: connectionUrl } : {}),
    log: env.isDev ? ['error', 'warn'] : ['error'],
  });

// Always cache Prisma instance on globalThis to prevent connection leaks across serverless warm invocations
globalForPrisma.prisma = prisma;

export async function checkPrismaConnection() {
  if (!connectionUrl && !process.env.DATABASE_URL) {
    const msg = 'DATABASE_URL environment variable is missing. Please configure it in your environment settings.';
    logger.warn(msg);
    return { connected: false, message: msg };
  }
  const host = env.DB_HOST || getDatabaseHost(connectionUrl);
  try {
    await prisma.$queryRaw`SELECT 1 as connected`;
    return { connected: true, host, message: `Connected to PostgreSQL at ${host} (via Prisma)` };
  } catch (err) {
    logger.warn(`Prisma connection check warning for host ${host}: ${err.message}`);
    return { connected: false, host, message: err.message };
  }
}

export default prisma;
