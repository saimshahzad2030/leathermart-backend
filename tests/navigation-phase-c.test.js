import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NavigationService } from '../src/services/navigation.service.js';
import { CategoryService } from '../src/services/category.service.js';
import { prisma } from '../src/lib/prisma.js';
import { createFeatureSchema, updateFeatureSchema } from '../src/validators/navigation.validator.js';

describe('Navigation CMS Phase C', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    NavigationService.invalidateCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves all 4 canonical menus ordered by payload.sortOrder', async () => {
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([{ count: 1 }]);
    vi.spyOn(CategoryService, 'getDynamicNavigation').mockResolvedValue({});
    vi.spyOn(prisma.navigationMenu, 'findMany').mockResolvedValue([
      {
        id: 'm4',
        menuKey: 'leather-accessories',
        department: 'leather-accessories',
        name: 'LEATHER ACCESSORIES',
        isActive: true,
        isDraft: false,
        payload: { sortOrder: 3, name: 'LEATHER ACCESSORIES', href: '/shop?category=leather-accessories' },
        sections: [],
        features: [],
      },
      {
        id: 'm1',
        menuKey: 'men',
        department: 'men',
        name: 'MEN',
        isActive: true,
        isDraft: false,
        payload: { sortOrder: 0, name: 'MEN', href: '/men' },
        sections: [],
        features: [],
      },
      {
        id: 'm3',
        menuKey: 'leather-bags',
        department: 'leather-bags',
        name: 'LEATHER BAGS',
        isActive: true,
        isDraft: false,
        payload: { sortOrder: 2, name: 'LEATHER BAGS', href: '/leather-bags' },
        sections: [],
        features: [],
      },
      {
        id: 'm2',
        menuKey: 'women',
        department: 'women',
        name: 'WOMEN',
        isActive: true,
        isDraft: false,
        payload: { sortOrder: 1, name: 'WOMEN', href: '/women' },
        sections: [],
        features: [],
      },
    ]);

    const res = await NavigationService.getPublicNavigation(undefined, 'en');
    expect(Object.keys(res)).toEqual(['men', 'women', 'leather-bags', 'leather-accessories']);
    expect(res.men.fallbackLabel).toBe('MEN');
    expect(res['leather-accessories'].href).toBe('/shop?category=leather-accessories');
  });

  it('persists top-level sortOrder in payload without overwriting unrelated payload fields', async () => {
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([{ count: 1 }]);
    vi.spyOn(NavigationService, 'getMenuById').mockResolvedValue({
      id: 'm1',
      menuKey: 'men',
      department: 'men',
      payload: { name: 'MEN', href: '/men', footerIdentity: { brand: 'AuraAdorn' } },
      sections: [],
      features: [],
    });
    vi.spyOn(prisma.navigationMenu, 'update').mockImplementation(async ({ data }) => ({ id: 'm1', ...data }));

    const updated = await NavigationService.updateMenu('m1', { sortOrder: 2 });
    expect(updated.payload).toEqual({
      name: 'MEN',
      href: '/men',
      footerIdentity: { brand: 'AuraAdorn' },
      sortOrder: 2,
    });
  });

  it('reconcileCanonicalNavigation({ dryRun: true }) reports missing, mismatched, and extra legacy records without mutating DB', async () => {
    vi.spyOn(prisma.navigationMenu, 'findMany').mockResolvedValue([
      {
        id: 'm1',
        menuKey: 'men',
        department: 'men',
        name: 'MEN',
        isActive: true,
        payload: { sortOrder: 0, name: 'MEN' },
        sections: [],
      },
      {
        id: 'm_legacy',
        menuKey: 'customize',
        department: 'customize',
        name: 'CUSTOMIZE',
        isActive: true,
        payload: {},
        sections: [],
      },
    ]);
    const updateSpy = vi.spyOn(prisma.navigationMenu, 'update');
    const createSpy = vi.spyOn(prisma.navigationMenu, 'create');

    const report = await NavigationService.reconcileCanonicalNavigation({ dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(report.isAligned).toBe(false);
    expect(report.missingMenus).toEqual(['women', 'leather-bags', 'leather-accessories']);
    expect(report.extraLegacyRecords).toEqual(['customize']);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('rejects unsafe javascript: and data: URLs in feature validators', () => {
    const parsed = createFeatureSchema.safeParse({
      menuId: '11111111-1111-4111-8111-111111111111',
      title: 'Unsafe',
      imageUrl: 'https://example.com/img.jpg',
      ctaUrl: 'javascript:alert(1)',
    });
    expect(parsed.success).toBe(false);

    const parsedUpdate = updateFeatureSchema.safeParse({
      ctaUrl: 'data:text/html,<script>alert(1)</script>',
    });
    expect(parsedUpdate.success).toBe(false);
  });
});
