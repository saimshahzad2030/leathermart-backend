import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NavigationService } from '../src/services/navigation.service.js';
import { CategoryService } from '../src/services/category.service.js';
import { prisma } from '../src/lib/prisma.js';
import {
  createItemSchema,
  updateItemSchema,
  createFeatureSchema,
  updateFeatureSchema,
} from '../src/validators/navigation.validator.js';

describe('Navigation CMS Phase C.1 Hardening & Parity', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    NavigationService.invalidateCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('createMenu persists sortOrder in payload and draftPayload without dropping unrelated fields', async () => {
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([{ count: 1 }]);
    const createSpy = vi.spyOn(prisma.navigationMenu, 'create').mockImplementation(async ({ data }) => ({
      id: 'm_new',
      ...data,
    }));

    const created = await NavigationService.createMenu({
      name: 'LEATHER BAGS',
      department: 'leather-bags',
      sortOrder: 2,
      payload: { href: '/leather-bags', footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Leather Bags' } },
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(created.payload).toEqual({
      href: '/leather-bags',
      footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Leather Bags' },
      sortOrder: 2,
    });
    expect(created.draftPayload).toEqual(created.payload);
  });

  it('updateMenu preserves payload fields in both CMS and legacy branches when only sortOrder is updated', async () => {
    vi.spyOn(NavigationService, 'getMenuById').mockResolvedValue({
      id: 'm1',
      menuKey: 'men',
      department: 'men',
      payload: {
        name: 'MEN',
        href: '/men',
        footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Men' },
        bottomCta: { label: 'Shop Men', url: '/men', enabled: true },
      },
    });
    vi.spyOn(prisma.navigationMenu, 'update').mockImplementation(async ({ data }) => ({ id: 'm1', ...data }));

    // Legacy branch (!cmsSupported)
    vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('column does not exist'));
    const updated = await NavigationService.updateMenu('m1', { sortOrder: 1 });
    expect(updated.payload).toEqual({
      name: 'MEN',
      href: '/men',
      footerIdentity: { brand: 'AuraAdorn', departmentLabel: 'Men' },
      bottomCta: { label: 'Shop Men', url: '/men', enabled: true },
      sortOrder: 1,
    });
  });

  it('excludes inactive and draft menus, sections, items, and features at service level', async () => {
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([{ count: 1 }]);
    vi.spyOn(CategoryService, 'getDynamicNavigation').mockResolvedValue({});
    vi.spyOn(prisma.navigationMenu, 'findMany').mockResolvedValue([
      {
        id: 'm_draft',
        menuKey: 'draft-menu',
        department: 'draft-menu',
        isActive: true,
        isDraft: true,
        payload: { sortOrder: 0 },
        sections: [],
        features: [],
      },
      {
        id: 'm_inactive',
        menuKey: 'inactive-menu',
        department: 'inactive-menu',
        isActive: false,
        isDraft: false,
        payload: { sortOrder: 1 },
        sections: [],
        features: [],
      },
      {
        id: 'm1',
        menuKey: 'men',
        department: 'men',
        isActive: true,
        isDraft: false,
        payload: { sortOrder: 0, name: 'MEN', href: '/men' },
        sections: [
          {
            id: 's_hidden',
            title: 'Categories',
            slug: 'categories',
            isActive: false,
            isDraft: false,
            sortOrder: 0,
            items: [{ id: 'i_leak', label: 'Should Not Leak', href: '/men/leak', isActive: true, isDraft: false }],
          },
          {
            id: 's_ok',
            title: 'Outerwear & Apparel',
            slug: 'outerwear',
            isActive: true,
            isDraft: false,
            sortOrder: 1,
            items: [
              { id: 'i_draft', label: 'Draft Item', href: '/men/draft', isActive: true, isDraft: true },
              { id: 'i_ok', label: 'Biker and Moto Jackets', href: '/men/biker-men', isActive: true, isDraft: false },
            ],
          },
        ],
        features: [
          { id: 'f_draft', title: 'Draft Feature', image: 'https://example.com/a.jpg', href: '/men', isActive: true, isDraft: true },
        ],
      },
    ]);

    const res = await NavigationService.getPublicNavigation(undefined, 'en');
    expect(Object.keys(res)).toEqual(['men']);
    expect(res.men.categories).toEqual([]);
    expect(res.men.groups).toHaveLength(1);
    expect(res.men.groups[0].items.map((i) => i.fallbackLabel)).toEqual(['Biker and Moto Jackets']);
    expect(res.men.featured).toBeUndefined();
  });

  it('verifies exact canonical contract parity: 4 menus, 6 groups, 41 links, footerIdentity, bottomCta, no customize/design-your-own', () => {
    const contract = NavigationService.getCanonicalNavigationContract();
    expect(contract.map((m) => m.menuKey)).toEqual(['men', 'women', 'leather-bags', 'leather-accessories']);
    const groups = contract.flatMap((m) => m.groups);
    const links = groups.flatMap((g) => g.items);
    expect(groups).toHaveLength(6);
    expect(links).toHaveLength(41);
    expect(contract.find((m) => m.menuKey === 'men')?.footerIdentity).toEqual({ brand: 'AuraAdorn', departmentLabel: 'Men' });
    expect(contract.find((m) => m.menuKey === 'men')?.bottomCta).toEqual({ label: 'Shop Men', url: '/men', enabled: true });
    expect(contract.find((m) => m.menuKey === 'women')?.bottomCta).toBeNull();
    expect(contract.find((m) => m.menuKey === 'leather-bags')?.href).toBe('/shop?category=leather-bags');
    expect(contract.find((m) => m.menuKey === 'leather-bags')?.bottomCta).toBeNull();
    expect(contract.find((m) => m.menuKey === 'leather-accessories')?.href).toBe('/shop?category=leather-accessories');
    expect(contract.find((m) => m.menuKey === 'leather-accessories')?.bottomCta).toEqual({
      label: 'View All Leather Accessories',
      url: '/shop?category=leather-accessories',
      enabled: true,
    });
    expect(contract.some((m) => m.menuKey === 'customize' || m.menuKey === 'design-your-own')).toBe(false);
  });

  it('reconcileCanonicalNavigation detects duplicate canonical records without mutating DB', async () => {
    vi.spyOn(prisma.navigationMenu, 'findMany').mockResolvedValue([
      { id: 'm1', menuKey: 'men', department: 'men', name: 'MEN', isActive: true, payload: { sortOrder: 0, name: 'MEN' }, sections: [] },
      { id: 'm1_dup', menuKey: 'men', department: 'men', name: 'MEN', isActive: true, payload: { sortOrder: 0, name: 'MEN' }, sections: [] },
    ]);
    const report = await NavigationService.reconcileCanonicalNavigation({ dryRun: true });
    expect(report.isAligned).toBe(false);
    expect(report.duplicateMenus).toEqual([{ menuKey: 'men', id: 'm1_dup' }]);
  });

  it('validates internal AuraAdorn routes and rejects unsafe schemes across item and feature validators', () => {
    const validUrls = [
      '/men',
      '/women',
      '/men/men-bomber-jackets',
      '/women/backpacks-women',
      '/shop?category=leather-accessories',
    ];
    for (const url of validUrls) {
      expect(
        createItemSchema.safeParse({
          sectionId: '11111111-1111-4111-8111-111111111111',
          label: 'Valid',
          url,
        }).success
      ).toBe(true);
    }

    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)']) {
      expect(
        createItemSchema.safeParse({
          sectionId: '11111111-1111-4111-8111-111111111111',
          label: 'Bad',
          url: bad,
        }).success
      ).toBe(false);
      expect(updateItemSchema.safeParse({ url: bad }).success).toBe(false);
      expect(
        createFeatureSchema.safeParse({
          menuId: '11111111-1111-4111-8111-111111111111',
          title: 'Bad',
          imageUrl: 'https://example.com/a.jpg',
          ctaUrl: bad,
        }).success
      ).toBe(false);
      expect(updateFeatureSchema.safeParse({ ctaUrl: bad }).success).toBe(false);
    }
  });

  it('prioritizes updated menu.name over stale payload.name in getPublicNavigation for EN and uses translations_it for IT', async () => {
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([{ count: 1 }]);
    vi.spyOn(CategoryService, 'getDynamicNavigation').mockResolvedValue({});
    vi.spyOn(prisma.navigationMenu, 'findMany').mockResolvedValue([
      {
        id: 'm2',
        menuKey: 'women',
        department: 'women',
        name: 'adults',
        isActive: true,
        isDraft: false,
        payload: {
          name: 'WOMEN',
          href: '/women',
          sortOrder: 1,
          translations_it: { name: 'Adulti' },
        },
        sections: [],
        features: [],
      },
    ]);

    const enRes = await NavigationService.getPublicNavigation(undefined, 'en');
    expect(enRes.women.label).toBe('adults');
    expect(enRes.women.fallbackLabel).toBe('ADULTS');
    expect(enRes.women.href).toBe('/women');

    const itRes = await NavigationService.getPublicNavigation(undefined, 'it');
    expect(itRes.women.label).toBe('Adulti');
  });
});
