import { describe, it, expect } from 'vitest';
import { assertApprovedLocalTestDatabase } from './guards/test-database-guard.js';

describe('PostgreSQL Integration Test Preflight Guard', () => {
  it('should strictly reject remote Supabase staging or production URLs', () => {
    const remoteUrl = 'postgresql://postgres:password@aws-0-ap-northeast-2.pooler.supabase.com:6543/postgres';
    expect(() =>
      assertApprovedLocalTestDatabase(remoteUrl, remoteUrl)
    ).toThrow('TEST_GUARD_FATAL');
  });

  it('should reject development database leathermart_dev', () => {
    const devUrl = 'postgresql://postgres:password@localhost:5432/leathermart_dev';
    expect(() =>
      assertApprovedLocalTestDatabase(devUrl, devUrl)
    ).toThrow("targets database 'leathermart_dev'");
  });

  it('should reject pooler port 6543 on localhost', () => {
    const poolerLocalUrl = 'postgresql://postgres:password@localhost:6543/leathermart_test';
    expect(() =>
      assertApprovedLocalTestDatabase(poolerLocalUrl, poolerLocalUrl)
    ).toThrow('is targeting pooler port 6543');
  });

  it('should reject mismatched DATABASE_URL and DIRECT_URL', () => {
    const urlA = 'postgresql://postgres:password@localhost:5432/leathermart_test';
    const urlB = 'postgresql://postgres:password@localhost:5432/other_test';
    expect(() =>
      assertApprovedLocalTestDatabase(urlA, urlB)
    ).toThrow('DIRECT_URL targets database');
  });

  it('should pass cleanly when both URLs point strictly to localhost:5432/leathermart_test', () => {
    const approvedUrl = 'postgresql://postgres:password@localhost:5432/leathermart_test';
    expect(assertApprovedLocalTestDatabase(approvedUrl, approvedUrl)).toBe(true);
  });
});
