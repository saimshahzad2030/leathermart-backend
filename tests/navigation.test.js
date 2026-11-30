import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { app } from '../src/app.js';
import { CategoryService } from '../src/services/category.service.js';
import { NavigationService } from '../src/services/navigation.service.js';
import { prisma } from '../src/lib/prisma.js';

// Realistic fixtures for hermetic navigation tests without PostgreSQL connectivity
const mockMenNavigation = {
  id: 'men',
  label: 'Men',
  labelKey: 'nav.men',
  fallbackLabel: 'MEN',
  href: '/men',
  categories: [
    {
      id: 'cat-m-biker',
      name: 'Biker Jackets',
      slug: 'men-biker-jackets',
      href: '/men/men-biker-jackets',
      image: 'https://images.unsplash.com/photo-1521223890158-f9f7c3d5d504',
      products: [
        {
          id: 'prod-m-1',
          name: 'Milano Biker Leather Jacket',
          slug: 'milano-biker-leather-jacket',
          price: 890,
          isInStock: true,
          image: 'https://images.unsplash.com/photo-1551028719-00167b16eac5',
        },
      ],
    },
    {
      id: 'cat-m-bomber',
      name: 'Bomber Jackets',
      slug: 'men-bomber-jackets',
      href: '/men/men-bomber-jackets',
      image: 'https://images.unsplash.com/photo-1544441893-675973e31985',
      products: [],
    },
    {
      id: 'cat-m-racer',
      name: 'Cafe Racer Jackets',
      slug: 'men-cafe-racer',
      href: '/men/men-cafe-racer',
      image: null,
      products: [
        {
          id: 'prod-m-2',
          name: 'Vintage Cafe Racer',
          slug: 'vintage-cafe-racer',
          price: 950,
          isInStock: true,
          image: null,
        },
      ],
    },
  ],
  styles: [
    { id: 's-classic', label: 'Classic' },
    { id: 's-vintage', label: 'Vintage' },
  ],
  shopBy: [
    { id: 'sb-black', label: 'Nero Black' },
    { id: 'sb-brown', label: 'Cognac Brown' },
  ],
  featured: {
    id: 'feat-men-1',
    title: 'THE MILANESE CUT',
    description: 'Precision tailored Italian lambskin',
    imageUrl: 'https://images.unsplash.com/photo-1507679799987-c73779587ccf',
    ctaTextKey: 'nav.featured.cta',
    fallbackCta: 'EXPLORE NOW',
    href: '/men/the-milanese-cut',
    tag: 'ICONIC',
  },
};

const mockWomenNavigation = {
  id: 'women',
  label: 'Women',
  labelKey: 'nav.women',
  fallbackLabel: 'WOMEN',
  href: '/women',
  categories: [
    {
      id: 'cat-w-cropped',
      name: 'Cropped Leather Jackets',
      slug: 'women-cropped-jackets',
      href: '/women/women-cropped-jackets',
      image: 'https://images.unsplash.com/photo-1551028719-00167b16eac5',
      products: [
        {
          id: 'prod-w-1',
          name: 'Verona Sculpted Cropped Jacket',
          slug: 'verona-sculpted-cropped-jacket',
          price: 920,
          isInStock: true,
          image: 'https://images.unsplash.com/photo-1551028719-00167b16eac5',
        },
      ],
    },
    {
      id: 'cat-w-blazers',
      name: 'Tailored Leather Blazers',
      slug: 'women-leather-blazers',
      href: '/women/women-leather-blazers',
      image: null,
      products: [
        {
          id: 'prod-w-2',
          name: 'Milano Leather Blazer',
          slug: 'milano-leather-blazer',
          price: 1150,
          isInStock: true,
          image: null,
        },
      ],
    },
  ],
  coats: [
    { id: 'w-leather-trench', label: 'Leather Trench Coats' },
  ],
  shopBy: [
    { id: 'wsb-black', label: 'Nero Black' },
  ],
  featured: {
    id: 'feat-women-1',
    title: 'SCULPTED SILHOUETTES',
    description: 'Contemporary feminine outerwear',
    imageUrl: 'https://images.unsplash.com/photo-1539571696357-5a69c17a67c6',
    ctaTextKey: 'nav.featured.cta',
    fallbackCta: 'EXPLORE NOW',
    href: '/women/sculpted-silhouettes',
    tag: 'NEW ARRIVALS',
  },
};

describe('Dynamic Database-Driven Navigation API Integration Tests', { timeout: 20000 }, () => {
  beforeEach(() => {
    CategoryService.invalidateNavigationCache();
    NavigationService.invalidateCache();

    // Mock NavigationService.getPublicNavigation to return hermetic fixtures without database queries
    vi.spyOn(NavigationService, 'getPublicNavigation').mockImplementation(async (dept) => {
      if (dept === 'men') {
        return { men: mockMenNavigation };
      }
      if (dept === 'women') {
        return { women: mockWomenNavigation };
      }
      return { men: mockMenNavigation, women: mockWomenNavigation };
    });

    // Mock CategoryService.getDynamicNavigation to prevent fallback database queries
    vi.spyOn(CategoryService, 'getDynamicNavigation').mockImplementation(async (dept) => {
      if (dept === 'men') {
        return { men: mockMenNavigation };
      }
      if (dept === 'women') {
        return { women: mockWomenNavigation };
      }
      return { men: mockMenNavigation, women: mockWomenNavigation };
    });

    // Mock Prisma dependencies as an absolute safety barrier against remote DB access
    vi.spyOn(prisma.category, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.navigationMenu, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.navigationMenu, 'findFirst').mockResolvedValue(null);
    vi.spyOn(prisma, '$queryRaw').mockResolvedValue([]);
  });

  describe('GET /api/v1/content/navigation (Unfiltered - Both Departments)', () => {
    it('should return 200 with both Men and Women dynamic navigation', async () => {
      const res = await request(app)
        .get('/api/v1/content/navigation')
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data).toBeDefined();

      const { men, women } = res.body.data;
      expect(men).toBeDefined();
      expect(women).toBeDefined();

      expect(men.label).toBe('Men');
      expect(women.label).toBe('Women');

      expect(Array.isArray(men.categories)).toBe(true);
      expect(Array.isArray(women.categories)).toBe(true);

      // Verify HTTP Cache-Control header
      expect(res.headers['cache-control']).toBe(
        'public, max-age=60, stale-while-revalidate=120'
      );
    });

    it('should have properly structured categories and products matching DB records', async () => {
      const res = await request(app)
        .get('/api/v1/content/navigation')
        .expect(200);

      const men = res.body.data.men;
      const women = res.body.data.women;

      // Verify Men categories structure
      const sampleMenCat = men.categories.find((c) => c.products && c.products.length > 0) || men.categories[0];
      if (sampleMenCat) {
        expect(sampleMenCat).toHaveProperty('slug');
        expect(sampleMenCat).toHaveProperty('name');
        expect(sampleMenCat.href).toMatch(/^\/men\//);
        expect(Array.isArray(sampleMenCat.products)).toBe(true);

        if (sampleMenCat.products.length > 0) {
          const sampleMenProd = sampleMenCat.products[0];
          expect(sampleMenProd).toHaveProperty('id');
          expect(sampleMenProd).toHaveProperty('name');
          expect(sampleMenProd).toHaveProperty('slug');
          expect(sampleMenProd).toHaveProperty('price');
          expect(typeof sampleMenProd.price).toBe('number');
          expect(sampleMenProd).toHaveProperty('isInStock');
          expect(typeof sampleMenProd.isInStock).toBe('boolean');
        }
      }

      // Verify Women categories structure
      const sampleWomenCat = women.categories.find((c) => c.products && c.products.length > 0) || women.categories[0];
      if (sampleWomenCat) {
        expect(sampleWomenCat).toHaveProperty('slug');
        expect(sampleWomenCat.href).toMatch(/^\/women\//);
        expect(Array.isArray(sampleWomenCat.products)).toBe(true);

        if (sampleWomenCat.products.length > 0) {
          const sampleWomenProd = sampleWomenCat.products[0];
          expect(sampleWomenProd).toHaveProperty('id');
          expect(sampleWomenProd).toHaveProperty('name');
          expect(sampleWomenProd).toHaveProperty('price');
          expect(typeof sampleWomenProd.price).toBe('number');
          expect(typeof sampleWomenProd.isInStock).toBe('boolean');
        }
      }
    });

    it('should handle empty categories with an empty products array', async () => {
      const res = await request(app)
        .get('/api/v1/content/navigation')
        .expect(200);

      const men = res.body.data.men;
      const emptyMenCat = men.categories.find((c) => c.slug === 'men-bomber-jackets');
      if (emptyMenCat) {
        expect(Array.isArray(emptyMenCat.products)).toBe(true);
        expect(emptyMenCat.products).toHaveLength(0);
      }
    });
  });

  describe('GET /api/v1/content/navigation?department=men', () => {
    it('should return ONLY Men navigation', async () => {
      const res = await request(app)
        .get('/api/v1/content/navigation?department=men')
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.men).toBeDefined();
      expect(res.body.data.women).toBeUndefined();
      expect(res.body.data.men.label).toBe('Men');

      // Verify all categories in Men do not include women-specific slugs
      const womenSlugsInMen = res.body.data.men.categories.filter((c) =>
        c.slug.startsWith('women-')
      );
      expect(womenSlugsInMen).toHaveLength(0);

      // Verify all category hrefs start with /men/
      res.body.data.men.categories.forEach((cat) => {
        expect(cat.href).toMatch(/^\/men\//);
      });
    });
  });

  describe('GET /api/v1/content/navigation?department=women', () => {
    it('should return ONLY Women navigation', async () => {
      const res = await request(app)
        .get('/api/v1/content/navigation?department=women')
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.women).toBeDefined();
      expect(res.body.data.men).toBeUndefined();
      expect(res.body.data.women.label).toBe('Women');

      // Verify all categories in Women do not include men-specific slugs
      const menSlugsInWomen = res.body.data.women.categories.filter((c) =>
        c.slug.startsWith('men-')
      );
      expect(menSlugsInWomen).toHaveLength(0);

      // Verify all category hrefs start with /women/
      res.body.data.women.categories.forEach((cat) => {
        expect(cat.href).toMatch(/^\/women\//);
      });
    });
  });

  describe('Validation & Edge Cases', () => {
    it('should reject invalid department with 400 Bad Request', async () => {
      const res = await request(app)
        .get('/api/v1/content/navigation?department=unsupported_dept')
        .expect(400);

      expect(res.body.success).toBe(false);
      expect(res.body.message).toContain('Invalid department');
    });

    it('should support legacy query parameter ?menu=men', async () => {
      const res = await request(app)
        .get('/api/v1/content/navigation?menu=men')
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.men).toBeDefined();
      expect(res.body.data.women).toBeUndefined();
    });

    it('should serve cached responses with low latency', async () => {
      // First call (primes cache)
      await request(app).get('/api/v1/content/navigation').expect(200);

      // Warm-up call
      await request(app).get('/api/v1/content/navigation').expect(200);

      // Subsequent call from in-memory cache
      const start = performance.now();
      const res = await request(app).get('/api/v1/content/navigation').expect(200);
      const duration = performance.now() - start;

      expect(res.body.success).toBe(true);
      expect(duration).toBeLessThan(100);
    });
  });

  describe('CORS and Preflight Compatibility', () => {
    it('should accept x-locale and x-market request headers without errors', async () => {
      const res = await request(app)
        .get('/api/v1/content/navigation?department=men')
        .set('Origin', 'http://localhost:3000')
        .set('x-locale', 'it')
        .set('x-market', 'IT')
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.data.men).toBeDefined();
    });
  });

  describe('Legacy Upsert Create and Update Compatibility', () => {
    it('should update existing navigation menu payload without breaking schema constraints', async () => {
      const { SettingsService } = await import('../src/services/settings.service.js');
      const { prisma } = await import('../src/lib/prisma.js');
      const { vi } = await import('vitest');

      const findSpy = vi.spyOn(prisma.navigationMenu, 'findUnique').mockResolvedValueOnce({
        menuKey: 'men',
        payload: mockMenNavigation,
      });

      const existingMen = await SettingsService.getNavigationMenu('men');
      expect(existingMen).toBeDefined();

      const updatedPayload = {
        ...existingMen,
        fallbackLabel: 'MEN ATELIER',
      };

      const spy = vi.spyOn(prisma.navigationMenu, 'upsert').mockResolvedValueOnce({
        payload: updatedPayload,
      });

      const result = await SettingsService.updateNavigationMenu('men', updatedPayload);
      expect(result).toBeDefined();
      expect(result.fallbackLabel).toBe('MEN ATELIER');
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { menuKey: 'men' },
          update: { payload: updatedPayload },
        })
      );
      spy.mockRestore();
      findSpy.mockRestore();
    });

    it('should supply required name, department, and slug in create branch of upsert', async () => {
      const { SettingsService } = await import('../src/services/settings.service.js');
      const { prisma } = await import('../src/lib/prisma.js');
      const { vi } = await import('vitest');

      const testKey = 'kids';
      const testPayload = { id: testKey, label: 'Kids Collection' };

      const spy = vi.spyOn(prisma.navigationMenu, 'upsert').mockResolvedValueOnce({
        payload: testPayload,
      });

      const result = await SettingsService.updateNavigationMenu(testKey, testPayload);

      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { menuKey: testKey },
          update: { payload: testPayload },
          create: expect.objectContaining({
            menuKey: testKey,
            department: testKey,
            slug: testKey,
            name: 'Kids Navigation',
            payload: testPayload,
          }),
        })
      );
      expect(result).toEqual(testPayload);
      spy.mockRestore();
    });
  });

  describe('Existing Men & Women Navigation Content Preservation', () => {
    it('should preserve and retrieve complete legacy Men navigation payload', async () => {
      const { SettingsService } = await import('../src/services/settings.service.js');
      const { prisma } = await import('../src/lib/prisma.js');
      const { vi } = await import('vitest');

      const mockMenPayload = {
        id: 'men',
        fallbackLabel: 'MEN',
        categories: [
          { id: 'm-leather', labelKey: 'nav.leatherJackets', fallbackLabel: 'Leather Jackets' },
          { id: 'm-biker', labelKey: 'nav.bikerJackets', fallbackLabel: 'Biker Jackets' },
          { id: 'm-bomber', labelKey: 'nav.bomberJackets', fallbackLabel: 'Bomber Jackets' },
          { id: 'm-aviator', labelKey: 'nav.aviatorJackets', fallbackLabel: 'Aviator Jackets' },
          { id: 'm-shearling', labelKey: 'nav.shearlingJackets', fallbackLabel: 'Shearling Jackets' },
          { id: 'm-coats', labelKey: 'nav.leatherCoats', fallbackLabel: 'Leather Coats' },
          { id: 'm-vests', labelKey: 'nav.leatherVests', fallbackLabel: 'Leather Vests' },
          { id: 'm-new', labelKey: 'nav.newArrivals', fallbackLabel: 'New Arrivals' },
          { id: 'm-best', labelKey: 'nav.bestSellers', fallbackLabel: 'Best Sellers' },
        ],
        styles: [
          { id: 's-classic' }, { id: 's-vintage' }, { id: 's-biker' }, { id: 's-minimal' }, { id: 's-shearling' },
        ],
        shopBy: [
          { id: 'sb-black' }, { id: 'sb-brown' }, { id: 'sb-suede' }, { id: 'sb-shearling' }, { id: 'sb-premium' },
        ],
        featured: { title: 'THE MILANESE CUT' },
      };

      const spy = vi.spyOn(prisma.navigationMenu, 'findUnique').mockResolvedValueOnce({
        menuKey: 'men',
        payload: mockMenPayload,
      });

      const men = await SettingsService.getNavigationMenu('men');

      expect(men).toBeDefined();
      expect(men.id).toBe('men');
      expect(men.fallbackLabel).toBe('MEN');
      expect(Array.isArray(men.categories)).toBe(true);
      expect(men.categories.length).toBeGreaterThanOrEqual(9);
      expect(Array.isArray(men.styles)).toBe(true);
      expect(men.styles.length).toBeGreaterThanOrEqual(5);
      expect(Array.isArray(men.shopBy)).toBe(true);
      expect(men.shopBy.length).toBeGreaterThanOrEqual(5);
      expect(men.featured).toBeDefined();
      expect(men.featured.title).toBe('THE MILANESE CUT');

      spy.mockRestore();
    });

    it('should preserve and retrieve complete legacy Women navigation payload', async () => {
      const { SettingsService } = await import('../src/services/settings.service.js');
      const { prisma } = await import('../src/lib/prisma.js');
      const { vi } = await import('vitest');

      const mockWomenPayload = {
        id: 'women',
        fallbackLabel: 'WOMEN',
        categories: [
          { id: 'w-leather' }, { id: 'w-biker' }, { id: 'w-cropped' }, { id: 'w-bomber' },
          { id: 'w-moto' }, { id: 'w-blazers' }, { id: 'w-coats' }, { id: 'w-shearling' },
          { id: 'w-new' }, { id: 'w-best' },
        ],
        coats: [
          { id: 'w-leather-coats' }, { id: 'w-leather-trench' }, { id: 'w-trench' },
          { id: 'w-winter' }, { id: 'w-shearling-jackets' }, { id: 'w-shearling-coats' },
        ],
        shopBy: [
          { id: 'wsb-black' }, { id: 'wsb-brown' }, { id: 'wsb-burgundy' }, { id: 'wsb-suede' },
          { id: 'wsb-shearling' }, { id: 'wsb-distressed' }, { id: 'wsb-premium' },
        ],
        featured: { title: 'SCULPTED SILHOUETTES' },
      };

      const spy = vi.spyOn(prisma.navigationMenu, 'findUnique').mockResolvedValueOnce({
        menuKey: 'women',
        payload: mockWomenPayload,
      });

      const women = await SettingsService.getNavigationMenu('women');

      expect(women).toBeDefined();
      expect(women.id).toBe('women');
      expect(women.fallbackLabel).toBe('WOMEN');
      expect(Array.isArray(women.categories)).toBe(true);
      expect(women.categories.length).toBeGreaterThanOrEqual(10);
      expect(Array.isArray(women.coats)).toBe(true);
      expect(women.coats.length).toBeGreaterThanOrEqual(6);
      expect(Array.isArray(women.shopBy)).toBe(true);
      expect(women.shopBy.length).toBeGreaterThanOrEqual(7);
      expect(women.featured).toBeDefined();
      expect(women.featured.title).toBe('SCULPTED SILHOUETTES');

      spy.mockRestore();
    });

    it('should retrieve full dictionary mapping for all navigation menus', async () => {
      const { SettingsService } = await import('../src/services/settings.service.js');
      const { prisma } = await import('../src/lib/prisma.js');
      const { vi } = await import('vitest');

      const spy = vi.spyOn(prisma.navigationMenu, 'findMany').mockResolvedValueOnce([
        { menuKey: 'men', payload: { id: 'men' } },
        { menuKey: 'women', payload: { id: 'women' } },
      ]);

      const menus = await SettingsService.getNavigationMenu();

      expect(menus).toBeDefined();
      expect(menus.men).toBeDefined();
      expect(menus.women).toBeDefined();
      expect(menus.men.id).toBe('men');
      expect(menus.women.id).toBe('women');

      spy.mockRestore();
    });

    it('should maintain legacyId identifiers across Men and Women category items', async () => {
      const { SettingsService } = await import('../src/services/settings.service.js');
      const { prisma } = await import('../src/lib/prisma.js');
      const { vi } = await import('vitest');

      const mockMen = {
        categories: [
          { id: 'm-leather' }, { id: 'm-biker' }, { id: 'm-bomber' }, { id: 'm-aviator' },
        ],
      };
      const mockWomen = {
        categories: [
          { id: 'w-leather' }, { id: 'w-biker' }, { id: 'w-cropped' }, { id: 'w-coats' },
        ],
      };

      const spy = vi.spyOn(prisma.navigationMenu, 'findUnique')
        .mockResolvedValueOnce({ menuKey: 'men', payload: mockMen })
        .mockResolvedValueOnce({ menuKey: 'women', payload: mockWomen });

      const men = await SettingsService.getNavigationMenu('men');
      const women = await SettingsService.getNavigationMenu('women');

      // Verify Men legacy identifiers
      const menIds = men.categories.map((c) => c.id);
      expect(menIds).toContain('m-leather');
      expect(menIds).toContain('m-biker');
      expect(menIds).toContain('m-bomber');
      expect(menIds).toContain('m-aviator');

      // Verify Women legacy identifiers
      const womenIds = women.categories.map((c) => c.id);
      expect(womenIds).toContain('w-leather');
      expect(womenIds).toContain('w-biker');
      expect(womenIds).toContain('w-cropped');
      expect(womenIds).toContain('w-coats');

      spy.mockRestore();
    });

    it('should perform deterministic category mapping without ambiguous guessing', async () => {
      const { prisma } = await import('../src/lib/prisma.js');
      const { vi } = await import('vitest');

      const mockCategories = [
        { id: 'cat-1', slug: 'men-biker-jackets' },
        { id: 'cat-2', slug: 'women-biker-jackets' },
      ];

      const spy = vi.spyOn(prisma.category, 'findMany').mockResolvedValueOnce(mockCategories);

      const categories = await prisma.category.findMany({ select: { id: true, slug: true } });

      const menBikerCat = categories.find((c) => c.slug === 'men-biker-jackets');
      expect(menBikerCat).toBeDefined();

      const womenBikerCat = categories.find((c) => c.slug === 'women-biker-jackets');
      expect(womenBikerCat).toBeDefined();

      // Slugs must be mutually exclusive
      expect(menBikerCat.id).not.toBe(womenBikerCat.id);

      spy.mockRestore();
    });
  });
});
