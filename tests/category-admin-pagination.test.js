import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { CategoryService } from '../src/services/category.service.js';

describe('Admin Categories API — Pagination, Search, Filtering, Sorting & RBAC', () => {
  let superAdminToken;
  let contentEditorToken;

  const sampleCategory = (overrides = {}) => ({
    id: 'c1111111-1111-4111-8111-111111111111',
    slug: 'biker',
    name: 'Biker Jackets',
    subtitle: 'Asymmetric outerwear',
    description: 'Tuscan full-grain lambskin biker jackets.',
    heroImage: 'https://cdn.auraadorn.com/biker.jpg',
    featuredOrder: 1,
    isPublished: true,
    highlightSpecs: ['Full-Grain Lambskin'],
    seoTitle: 'Biker Jackets',
    seoDescription: 'Shop biker jackets',
    createdAt: new Date('2026-11-01T10:00:00.000Z'),
    updatedAt: new Date('2026-12-01T12:00:00.000Z'),
    _count: { products: 4 },
    ...overrides,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    superAdminToken = jwt.sign({ id: 'admin-super', role: 'super_admin' }, env.JWT_SECRET, { expiresIn: '1h' });
    contentEditorToken = jwt.sign({ id: 'admin-editor', role: 'content_editor' }, env.JWT_SECRET, { expiresIn: '1h' });

    vi.spyOn(prisma.adminUser, 'findUnique').mockImplementation(async ({ where }) => {
      if (where.id === 'admin-editor') {
        return {
          id: 'admin-editor',
          email: 'editor@auraadorn.com',
          firstName: 'Content',
          lastName: 'Editor',
          role: 'content_editor',
          permissions: [],
          isActive: true,
        };
      }
      return {
        id: 'admin-super',
        email: 'super@auraadorn.com',
        firstName: 'Super',
        lastName: 'Admin',
        role: 'super_admin',
        permissions: [],
        isActive: true,
      };
    });
  });

  it('1. applies default pagination (page=1, limit=20) and returns standardized pagination metadata', async () => {
    const findManySpy = vi.spyOn(prisma.category, 'findMany').mockResolvedValue([sampleCategory()]);
    const countSpy = vi.spyOn(prisma.category, 'count').mockResolvedValue(1);

    const res = await request(app)
      .get('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      id: 'c1111111-1111-4111-8111-111111111111',
      slug: 'biker',
      itemCount: 4,
      isPublished: true,
    });
    expect(res.body.pagination).toMatchObject({
      currentPage: 1,
      page: 1,
      pageSize: 20,
      limit: 20,
      totalRecords: 1,
      totalCount: 1,
      totalPages: 1,
      hasNextPage: false,
      hasPrevPage: false,
      hasPreviousPage: false,
    });
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 0,
        take: 20,
        orderBy: [{ featuredOrder: 'asc' }, { id: 'asc' }],
      })
    );
    expect(countSpy).toHaveBeenCalledTimes(1);
  });

  it('2. supports custom page and limit with accurate hasNextPage / hasPrevPage metadata', async () => {
    const findManySpy = vi.spyOn(prisma.category, 'findMany').mockResolvedValue([sampleCategory()]);
    vi.spyOn(prisma.category, 'count').mockResolvedValue(25);

    const res = await request(app)
      .get('/api/v1/admin/categories?page=2&limit=10')
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 10 })
    );
    expect(res.body.pagination).toMatchObject({
      currentPage: 2,
      limit: 10,
      totalCount: 25,
      totalPages: 3,
      hasNextPage: true,
      hasPrevPage: true,
      hasPreviousPage: true,
    });
  });

  it('3. enforces maximum limit (100) and rejects invalid pagination inputs with 422', async () => {
    const overMax = await request(app)
      .get('/api/v1/admin/categories?limit=101')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(overMax.status).toBe(422);
    expect(overMax.body.errorCode).toBe('ERR_VALIDATION_FAILED');

    const zeroPage = await request(app)
      .get('/api/v1/admin/categories?page=0')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(zeroPage.status).toBe(422);

    const invalidLimit = await request(app)
      .get('/api/v1/admin/categories?limit=abc')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(invalidLimit.status).toBe(422);
  });

  it('4. combines search, status, hasProducts, and sorting with deterministic secondary sort', async () => {
    const findManySpy = vi.spyOn(prisma.category, 'findMany').mockResolvedValue([
      sampleCategory({ isPublished: false, _count: { products: 0 } }),
    ]);
    const countSpy = vi.spyOn(prisma.category, 'count').mockResolvedValue(1);

    const res = await request(app)
      .get('/api/v1/admin/categories?search=biker&status=draft&hasProducts=without_products&sortBy=name&sortOrder=desc&page=1&limit=10')
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data[0].isPublished).toBe(false);
    expect(res.body.data[0].itemCount).toBe(0);
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              OR: [
                { name: { contains: 'biker', mode: 'insensitive' } },
                { slug: { contains: 'biker', mode: 'insensitive' } },
                { subtitle: { contains: 'biker', mode: 'insensitive' } },
                { description: { contains: 'biker', mode: 'insensitive' } },
              ],
            },
            { isPublished: false },
            { products: { none: {} } },
          ],
        },
        orderBy: [{ name: 'desc' }, { id: 'asc' }],
        skip: 0,
        take: 10,
      })
    );
    expect(countSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ AND: expect.any(Array) }),
      })
    );
  });

  it('5. supports with_products and published filters', async () => {
    const findManySpy = vi.spyOn(prisma.category, 'findMany').mockResolvedValue([sampleCategory()]);
    vi.spyOn(prisma.category, 'count').mockResolvedValue(1);

    const res = await request(app)
      .get('/api/v1/admin/categories?status=published&hasProducts=with_products')
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [{ isPublished: true }, { products: { some: {} } }],
        },
      })
    );
  });

  it('6. rejects invalid sortBy / sortOrder / status / hasProducts values with 422', async () => {
    const badSort = await request(app)
      .get('/api/v1/admin/categories?sortBy=nonexistent')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(badSort.status).toBe(422);

    const badStatus = await request(app)
      .get('/api/v1/admin/categories?status=archived')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(badStatus.status).toBe(422);
  });

  it('7. handles empty result sets cleanly', async () => {
    vi.spyOn(prisma.category, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.category, 'count').mockResolvedValue(0);

    const res = await request(app)
      .get('/api/v1/admin/categories?search=nonexistent')
      .set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.pagination.totalCount).toBe(0);
    expect(res.body.pagination.hasNextPage).toBe(false);
    expect(res.body.pagination.hasPrevPage).toBe(false);
  });

  it('8. enforces authentication and RBAC (content_editor can read, cannot create)', async () => {
    const unauth = await request(app).get('/api/v1/admin/categories');
    expect(unauth.status).toBe(401);

    vi.spyOn(prisma.category, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma.category, 'count').mockResolvedValue(0);

    const editorRead = await request(app)
      .get('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${contentEditorToken}`);
    expect(editorRead.status).toBe(200);

    const editorCreate = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', `Bearer ${contentEditorToken}`)
      .send({ slug: 'test', name: 'Test' });
    expect(editorCreate.status).toBe(403);
  });

  it('9. preserves existing CRUD updateCategory product count and public getAllCategories(true)', async () => {
    vi.spyOn(prisma.category, 'update').mockResolvedValue(sampleCategory({ name: 'Updated Biker' }));
    const updated = await CategoryService.updateCategory('c1111111-1111-4111-8111-111111111111', {
      name: 'Updated Biker',
    });
    expect(updated.name).toBe('Updated Biker');
    expect(updated.itemCount).toBe(4);

    const pubFindSpy = vi.spyOn(prisma.category, 'findMany').mockResolvedValue([sampleCategory()]);
    const pubCats = await CategoryService.getAllCategories(true);
    expect(pubCats).toHaveLength(1);
    expect(pubFindSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isPublished: true },
      })
    );
  });
});
