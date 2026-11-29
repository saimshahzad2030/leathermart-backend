import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import fs from 'fs';

const parsed = dotenv.parse(fs.readFileSync('.env', 'utf8'));
const baseDbUrl = parsed.DATABASE_URL;

// Test with connect_timeout=15
const tunedDbUrl = baseDbUrl.includes('?') 
  ? `${baseDbUrl}&connect_timeout=15&pool_timeout=15`
  : `${baseDbUrl}?connect_timeout=15&pool_timeout=15`;

console.log('Testing with connect_timeout=15...');

for (let i = 1; i <= 3; i++) {
  const prisma = new PrismaClient({
    datasourceUrl: tunedDbUrl,
  });

  const start = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1 as connected`;
    console.log(`[Run ${i}] SUCCESS in ${Date.now() - start}ms`);
  } catch (err) {
    console.log(`[Run ${i}] FAILED in ${Date.now() - start}ms:`, err.message);
  } finally {
    await prisma.$disconnect();
  }
}
