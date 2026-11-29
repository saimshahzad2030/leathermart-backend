import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { ApiResponse } from '../src/utils/apiResponse.js';

import { ROLES } from '../src/config/constants.js';

describe('Admin Orders & ApiResponse.paginated Test Suite', () => {
  const superAdminId = '99999999-9999-9999-9999-999999999999';
  const superAdminToken = jwt.sign(
    { id: superAdminId, email: 'admin@ateliervalenti.com', role: ROLES.SUPER_ADMIN },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  const mockAdminUser = {
    id: superAdminId,
    email: 'admin@ateliervalenti.com',
    role: ROLES.SUPER_ADMIN,
    isActive: true,
  };

  const sampleOrderId1 = '11111111-1111-1111-1111-111111111111';
  const sampleOrderId2 = '22222222-2222-2222-2222-222222222222';
  const sampleOrderId3 = '33333333-3333-3333-3333-333333333333';

  const mockOrders = [
    {
      id: sampleOrderId1,
      orderNumber: 'AA-20261128-0001',
      customerEmail: 'customer1@example.com',
      customerName: 'Customer One',
      market: 'GLOBAL',
      currency: 'EUR',
      totalAmount: 1250,
      orderStatus: 'CONFIRMED',
      paymentStatus: 'PAID',
      isArchived: false,
      createdAt: new Date('2026-11-28T10:00:00Z'),
      items: [],
      payments: [{ id: 'p1', provider: 'PAYPAL', amount: 1250, currency: 'EUR', paymentStatus: 'PAID', paidAt: new Date() }],
      statusHistory: [{ note: 'Payment captured' }],
    },
    {
      id: sampleOrderId2,
      orderNumber: 'AA-20261128-0002',
      customerEmail: 'customer2@example.com',
      customerName: 'Customer Two',
      market: 'GLOBAL',
      currency: 'EUR',
      totalAmount: 850,
      orderStatus: 'PENDING',
      paymentStatus: 'PENDING',
      isArchived: false,
      createdAt: new Date('2026-11-28T11:00:00Z'),
      items: [],
      payments: [],
      statusHistory: [],
    },
    {
      id: sampleOrderId3,
      orderNumber: 'AA-20261128-0003',
      customerEmail: 'customer3@example.com',
      customerName: 'Customer Three',
      market: 'IT',
      currency: 'EUR',
      totalAmount: 2100,
      orderStatus: 'PROCESSING',
      paymentStatus: 'PAID',
      isArchived: false,
      createdAt: new Date('2026-11-28T12:00:00Z'),
      items: [],
      payments: [{ id: 'p3', provider: 'PAYPAL', amount: 2100, currency: 'EUR', paymentStatus: 'PAID', paidAt: new Date() }],
      statusHistory: [{ note: '[ALERT] Inventory reallocated to another customer' }],
    },
  ];

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue(mockAdminUser);
  });

  describe('1. ApiResponse.paginated Unit Tests', () => {
    it('should correctly format response when called with positional arguments', () => {
      let capturedStatus = null;
      let capturedJson = null;
      const res = {
        status: (s) => {
          capturedStatus = s;
          return {
            json: (j) => {
              capturedJson = j;
              return j;
            },
          };
        },
      };

      ApiResponse.paginated(res, [{ id: 1 }], { page: 1, limit: 10, total: 25 }, 'Custom message');

      expect(capturedStatus).toBe(200);
      expect(capturedJson.success).toBe(true);
      expect(capturedJson.message).toBe('Custom message');
      expect(capturedJson.data).toEqual([{ id: 1 }]);
      expect(capturedJson.pagination).toEqual({
        currentPage: 1,
        page: 1,
        pageSize: 10,
        limit: 10,
        totalRecords: 25,
        totalCount: 25,
        total: 25,
        totalPages: 3,
        hasNextPage: true,
        hasPrevPage: false,
      });
    });

    it('should correctly format response when called with options object', () => {
      let capturedStatus = null;
      let capturedJson = null;
      const res = {
        status: (s) => {
          capturedStatus = s;
          return {
            json: (j) => {
              capturedJson = j;
              return j;
            },
          };
        },
      };

      ApiResponse.paginated(res, {
        data: [{ id: 2 }],
        pagination: { currentPage: 2, limit: 10, totalCount: 20 },
        message: 'Options object message',
      });

      expect(capturedStatus).toBe(200);
      expect(capturedJson.success).toBe(true);
      expect(capturedJson.message).toBe('Options object message');
      expect(capturedJson.data).toEqual([{ id: 2 }]);
      expect(capturedJson.pagination).toEqual({
        currentPage: 2,
        page: 2,
        pageSize: 10,
        limit: 10,
        totalRecords: 20,
        totalCount: 20,
        total: 20,
        totalPages: 2,
        hasNextPage: false,
        hasPrevPage: true,
      });
    });

    it('should gracefully handle empty or null pagination metadata', () => {
      let capturedJson = null;
      const res = {
        status: () => ({
          json: (j) => {
            capturedJson = j;
            return j;
          },
        }),
      };

      ApiResponse.paginated(res, [], null);

      expect(capturedJson.success).toBe(true);
      expect(capturedJson.data).toEqual([]);
      expect(capturedJson.pagination).toBeUndefined();
    });
  });

  describe('2. GET /api/v1/admin/orders Endpoint', () => {
    it('should return 401 Unauthorized when no auth token is provided', async () => {
      const res = await request(app).get('/api/v1/admin/orders');
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.errorCode).toBe('ERR_UNAUTHORIZED');
    });

    it('should successfully return paginated orders with default parameters (page=1, limit=20)', async () => {
      vi.spyOn(prisma.order, 'count').mockResolvedValue(3);
      vi.spyOn(prisma.order, 'findMany').mockResolvedValue(mockOrders);

      const res = await request(app)
        .get('/api/v1/admin/orders?page=1&limit=20')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toBe('Orders retrieved successfully.');
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBe(3);

      expect(res.body.pagination).toBeDefined();
      expect(res.body.pagination.page).toBe(1);
      expect(res.body.pagination.currentPage).toBe(1);
      expect(res.body.pagination.limit).toBe(20);
      expect(res.body.pagination.pageSize).toBe(20);
      expect(res.body.pagination.total).toBe(3);
      expect(res.body.pagination.totalRecords).toBe(3);
      expect(res.body.pagination.totalPages).toBe(1);
      expect(res.body.pagination.hasNextPage).toBe(false);
      expect(res.body.pagination.hasPrevPage).toBe(false);

      // Verify manual review flag on reallocated order
      const alertOrder = res.body.data.find((o) => o.id === sampleOrderId3);
      expect(alertOrder.requiresManualReview).toBe(true);
      expect(alertOrder.manualReviewReason).toContain('Inventory reallocated');
    });

    it('should handle empty orders result correctly', async () => {
      vi.spyOn(prisma.order, 'count').mockResolvedValue(0);
      vi.spyOn(prisma.order, 'findMany').mockResolvedValue([]);

      const res = await request(app)
        .get('/api/v1/admin/orders')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual([]);
      expect(res.body.pagination.total).toBe(0);
      expect(res.body.pagination.totalRecords).toBe(0);
      expect(res.body.pagination.totalPages).toBe(1);
      expect(res.body.pagination.hasNextPage).toBe(false);
      expect(res.body.pagination.hasPrevPage).toBe(false);
    });

    it('should sanitize invalid pagination parameters gracefully', async () => {
      vi.spyOn(prisma.order, 'count').mockResolvedValue(10);
      vi.spyOn(prisma.order, 'findMany').mockResolvedValue([mockOrders[0]]);

      // Negative page and string limit
      const res = await request(app)
        .get('/api/v1/admin/orders?page=-5&limit=invalid')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.pagination.page).toBe(1);
      expect(res.body.pagination.limit).toBe(20);
    });

    it('should handle multiple pages correctly with pagination flags', async () => {
      vi.spyOn(prisma.order, 'count').mockResolvedValue(10);
      vi.spyOn(prisma.order, 'findMany').mockResolvedValue([mockOrders[0], mockOrders[1]]);

      const res = await request(app)
        .get('/api/v1/admin/orders?page=2&limit=2')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.pagination.page).toBe(2);
      expect(res.body.pagination.limit).toBe(2);
      expect(res.body.pagination.total).toBe(10);
      expect(res.body.pagination.totalPages).toBe(5);
      expect(res.body.pagination.hasNextPage).toBe(true);
      expect(res.body.pagination.hasPrevPage).toBe(true);
    });

    it('should support search and status filters', async () => {
      vi.spyOn(prisma.order, 'count').mockResolvedValue(1);
      vi.spyOn(prisma.order, 'findMany').mockResolvedValue([mockOrders[0]]);

      const res = await request(app)
        .get('/api/v1/admin/orders?search=AA-20261128-0001&orderStatus=CONFIRMED&paymentStatus=PAID')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.length).toBe(1);
      expect(res.body.data[0].orderNumber).toBe('AA-20261128-0001');
    });
  });

  describe('3. GET /api/v1/admin/orders/:id Endpoint', () => {
    it('should return order details for an existing order ID', async () => {
      vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
        ...mockOrders[0],
        reservations: [],
      });

      const res = await request(app)
        .get(`/api/v1/admin/orders/${sampleOrderId1}`)
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe(sampleOrderId1);
      expect(res.body.data.orderNumber).toBe('AA-20261128-0001');
    });

    it('should return 404 for nonexistent order ID', async () => {
      vi.spyOn(prisma.order, 'findUnique').mockResolvedValue(null);

      const res = await request(app)
        .get('/api/v1/admin/orders/00000000-0000-0000-0000-000000000000')
        .set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.errorCode).toBe('ERR_ORDER_NOT_FOUND');
    });
  });

  describe('4. PATCH /api/v1/admin/orders/:id/status Endpoint', () => {
    it('should update order status with audit history', async () => {
      vi.spyOn(prisma.order, 'findUnique').mockResolvedValue({
        id: sampleOrderId1,
        orderStatus: 'CONFIRMED',
        paymentStatus: 'PAID',
      });

      vi.spyOn(prisma, '$transaction').mockImplementation(async (cb) => {
        const tx = {
          order: {
            update: vi.fn().mockResolvedValue({
              id: sampleOrderId1,
              orderStatus: 'SHIPPED',
            }),
          },
          orderStatusHistory: {
            create: vi.fn().mockResolvedValue({ id: 'hist-1' }),
          },
        };
        return cb(tx);
      });

      const res = await request(app)
        .patch(`/api/v1/admin/orders/${sampleOrderId1}/status`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          status: 'SHIPPED',
          note: 'Dispatched via DHL Express Tracking #123456',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.orderStatus).toBe('SHIPPED');
    });

    it('should reject invalid status with 422 validation error', async () => {
      const res = await request(app)
        .patch(`/api/v1/admin/orders/${sampleOrderId1}/status`)
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          status: 'INVALID_STATUS',
        });

      expect(res.status).toBe(422);
    });
  });
});
