import { env, getDatabaseHost } from '../src/config/env.js';
import { prisma, checkPrismaConnection } from '../src/lib/prisma.js';

console.log('--- ENV CHECK ---');
console.log('env.DATABASE_URL host:', getDatabaseHost(env.DATABASE_URL));
console.log('process.env.DATABASE_URL host:', getDatabaseHost(process.env.DATABASE_URL));
console.log('env.DIRECT_URL host:', getDatabaseHost(env.DIRECT_URL));

console.log('--- RUNNING checkPrismaConnection ---');
const start = Date.now();
try {
  const res = await checkPrismaConnection();
  console.log(`Success in ${Date.now() - start}ms:`, res);
} catch (e) {
  console.log(`Error in ${Date.now() - start}ms:`, e);
} finally {
  await prisma.$disconnect();
}
