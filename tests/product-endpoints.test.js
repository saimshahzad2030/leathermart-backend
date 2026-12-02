import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { ROLES } from '../src/config/constants.js';
import { ProductService } from '../src/services/product.service.js';

describe('Focused Product Endpoints Coverage Suite', () => {
  const sampleProductId = '11111111-1111-1111-1111-111111111111';
  const sampleProductId2 = '22222222-2222-2222-2222-222222222222';
  const missingProductId = '99999999-9999-9999-9999-999999999999';

  function generateAdminToken(role = ROLES.SUPER_ADMIN) {
    return jwt.sign(
      { id: 'admin-id-test', email: 'admin@auraadorn.com', role },
      env.JWT_SECRET,
      { expiresIn: '1h' }
    );
  }

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. GET /api/v1/admin/products/:id
  // =========================================================================
  describe('1. GET /api/v1/admin/products/:id', () => {
    it('should reject unauthenticated request with 401', async () => {
      const res = await request(app).get(`/api/v1/admin/products/${sampleProductId}`);
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    });

    it('should return 200 with product details for authorized admin', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      vi.spyOn(prisma.product, 'findUnique').mockResolvedValue({
        id: sampleProductId,
        sku: 'AVM-BKR-001',
        slug: 'milan-slate-leather-jacket',
        name: 'Milan Slate Leather Jacket',
        price: 349.0,
        isPublished: true,
        isInStock: true,
        images: [],
        variants: [],
        prices: [],
        sizeAssignments: [],
        colorAssignments: [],
        policyAssignments: [],
        reviews: [],
      });

      const res = await request(app)
        .get(`/api/v1/admin/products/${sampleProductId}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe(sampleProductId);
      expect(res.body.data.name).toBe('Milan Slate Leather Jacket');
    });

    it('should return 404 when product ID is missing/not found', async () => {
      const token = generateAdminToken(ROLES.STORE_MANAGER);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'manager@auraadorn.com',
        role: ROLES.STORE_MANAGER,
        isActive: true,
      });

      vi.spyOn(prisma.product, 'findUnique').mockResolvedValue(null);

      const res = await request(app)
        .get(`/api/v1/admin/products/${missingProductId}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
    });
  });

  // =========================================================================
  // 2. POST /api/v1/admin/products/:id/publish
  // =========================================================================
  describe('2. POST /api/v1/admin/products/:id/publish', () => {
    it('should reject unauthenticated request with 401', async () => {
      const res = await request(app).post(`/api/v1/admin/products/${sampleProductId}/publish`);
      expect(res.status).toBe(401);
    });

    it('should reject unauthorized role (e.g. concierge) with 403 Forbidden', async () => {
      const token = generateAdminToken(ROLES.CONCIERGE);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'concierge@auraadorn.com',
        role: ROLES.CONCIERGE,
        isActive: true,
      });

      const res = await request(app)
        .post(`/api/v1/admin/products/${sampleProductId}/publish`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('ERR_FORBIDDEN');
    });

    it('should toggle isPublished from false to true and return 200', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      vi.spyOn(prisma.product, 'findUnique').mockResolvedValue({
        id: sampleProductId,
        isPublished: false,
      });

      vi.spyOn(prisma.product, 'update').mockResolvedValue({
        id: sampleProductId,
        sku: 'AVM-BKR-001',
        slug: 'milan-slate-leather-jacket',
        name: 'Milan Slate Leather Jacket',
        price: 349.0,
        isPublished: true,
        isInStock: true,
        images: [],
        variants: [],
        prices: [],
        sizeAssignments: [],
        colorAssignments: [],
        policyAssignments: [],
      });

      const res = await request(app)
        .post(`/api/v1/admin/products/${sampleProductId}/publish`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.isPublished).toBe(true);
      expect(res.body.message).toContain('published');
    });

    it('should toggle isPublished from true to false (draft) and return 200', async () => {
      const token = generateAdminToken(ROLES.CONTENT_EDITOR);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'editor@auraadorn.com',
        role: ROLES.CONTENT_EDITOR,
        isActive: true,
      });

      vi.spyOn(prisma.product, 'findUnique').mockResolvedValue({
        id: sampleProductId,
        isPublished: true,
      });

      vi.spyOn(prisma.product, 'update').mockResolvedValue({
        id: sampleProductId,
        sku: 'AVM-BKR-001',
        slug: 'milan-slate-leather-jacket',
        name: 'Milan Slate Leather Jacket',
        price: 349.0,
        isPublished: false,
        isInStock: true,
        images: [],
        variants: [],
        prices: [],
        sizeAssignments: [],
        colorAssignments: [],
        policyAssignments: [],
      });

      const res = await request(app)
        .post(`/api/v1/admin/products/${sampleProductId}/publish`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.isPublished).toBe(false);
      expect(res.body.message).toContain('draft');
    });

    it('should return 404 when product ID is not found', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      vi.spyOn(prisma.product, 'findUnique').mockResolvedValue(null);

      const res = await request(app)
        .post(`/api/v1/admin/products/${missingProductId}/publish`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
    });
  });

  // =========================================================================
  // 3. POST /api/v1/admin/products/bulk
  // =========================================================================
  describe('3. POST /api/v1/admin/products/bulk', () => {
    it('should reject unauthenticated request with 401', async () => {
      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .send({ action: 'publish', ids: [sampleProductId] });
      expect(res.status).toBe(401);
    });

    it('should reject unauthorized role (e.g. content_editor) with 403 Forbidden', async () => {
      const token = generateAdminToken(ROLES.CONTENT_EDITOR);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'editor@auraadorn.com',
        role: ROLES.CONTENT_EDITOR,
        isActive: true,
      });

      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'publish', ids: [sampleProductId] });

      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('ERR_FORBIDDEN');
    });

    it('should reject invalid action with 422 validation failure', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'unsupported_action', ids: [sampleProductId] });

      expect(res.status).toBe(422);
      expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED');
    });

    it('should reject empty ids array with 422 validation failure', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'publish', ids: [] });

      expect(res.status).toBe(422);
      expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED');
    });

    it('should reject invalid non-UUID product IDs with 422 before touching the database', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      const updateManySpy = vi.spyOn(prisma.product, 'updateMany');

      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'publish', ids: ['not-a-valid-uuid'] });

      expect(res.status).toBe(422);
      expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED');
      expect(updateManySpy).not.toHaveBeenCalled();
    });

    it('should reject mixed valid and invalid IDs with 422 without performing partial destructive operations', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      const deleteManySpy = vi.spyOn(prisma.product, 'deleteMany');

      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'delete', ids: [sampleProductId, 'corrupted-id'] });

      expect(res.status).toBe(422);
      expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED');
      expect(deleteManySpy).not.toHaveBeenCalled();
    });

    it('should successfully execute bulk publish with 200 OK', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      vi.spyOn(prisma.product, 'updateMany').mockResolvedValue({ count: 2 });

      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'publish', ids: [sampleProductId, sampleProductId2] });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('2 products published successfully');
    });

    it('should successfully execute bulk unpublish with 200 OK', async () => {
      const token = generateAdminToken(ROLES.STORE_MANAGER);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'manager@auraadorn.com',
        role: ROLES.STORE_MANAGER,
        isActive: true,
      });

      vi.spyOn(prisma.product, 'updateMany').mockResolvedValue({ count: 1 });

      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'unpublish', ids: [sampleProductId] });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('1 products set to draft successfully');
    });

    it('should successfully execute bulk delete with 200 OK', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      vi.spyOn(prisma.product, 'deleteMany').mockResolvedValue({ count: 2 });

      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'delete', ids: [sampleProductId, sampleProductId2] });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('2 products deleted successfully');
    });

    it('should safely handle missing products in DB without error and report 0 modified', async () => {
      const token = generateAdminToken(ROLES.SUPER_ADMIN);

      vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
        id: 'admin-id-test',
        email: 'admin@auraadorn.com',
        role: ROLES.SUPER_ADMIN,
        isActive: true,
      });

      vi.spyOn(prisma.product, 'updateMany').mockResolvedValue({ count: 0 });

      const res = await request(app)
        .post('/api/v1/admin/products/bulk')
        .set('Authorization', `Bearer ${token}`)
        .send({ action: 'publish', ids: [missingProductId] });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('0 products published successfully');
    });
  });

  // =========================================================================
  // 4. GET /api/v1/products/:slug/reviews
  // =========================================================================
  describe('4. GET /api/v1/products/:slug/reviews', () => {
    it('should return 200 with approved reviews array for existing product', async () => {
      vi.spyOn(ProductService, 'getProductBySlug').mockResolvedValue({
        id: sampleProductId,
        slug: 'milan-slate-leather-jacket',
        name: 'Milan Slate Leather Jacket',
        reviews: [
          {
            id: 'rev-1',
            author: 'Alessandro R.',
            rating: 5,
            comment: 'Exceptional craftsmanship and buttery leather.',
            isApproved: true,
          },
        ],
      });

      const res = await request(app).get('/api/v1/products/milan-slate-leather-jacket/reviews');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].author).toBe('Alessandro R.');
    });

    it('should return 404 when product slug is not found', async () => {
      vi.spyOn(ProductService, 'getProductBySlug').mockImplementation(async () => {
        const err = new Error('Product not found');
        err.statusCode = 404;
        err.errorCode = 'ERR_PRODUCT_NOT_FOUND';
        throw err;
      });

      const res = await request(app).get('/api/v1/products/non-existent-slug/reviews');

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
    });
  });

  // =========================================================================
  // 5. GET /api/v1/products/:slug/related
  // =========================================================================
  describe('5. GET /api/v1/products/:slug/related', () => {
    it('should return 200 with related products array for existing product', async () => {
      vi.spyOn(ProductService, 'getProductBySlug').mockResolvedValue({
        id: sampleProductId,
        slug: 'milan-slate-leather-jacket',
        name: 'Milan Slate Leather Jacket',
        relatedProducts: [
          {
            id: sampleProductId2,
            slug: 'corsa-racer-jacket',
            name: 'Corsa Racer Jacket',
            price: 399.0,
          },
        ],
      });

      const res = await request(app).get('/api/v1/products/milan-slate-leather-jacket/related');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].slug).toBe('corsa-racer-jacket');
    });

    it('should return 404 when product slug is not found', async () => {
      vi.spyOn(ProductService, 'getProductBySlug').mockImplementation(async () => {
        const err = new Error('Product not found');
        err.statusCode = 404;
        err.errorCode = 'ERR_PRODUCT_NOT_FOUND';
        throw err;
      });

      const res = await request(app).get('/api/v1/products/non-existent-slug/related');

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
    });
  });
});
