import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { env } from '../src/config/env.js';
import { productImageSchema } from '../src/validators/product.validator.js';
import { buildImportedProductImages } from '../src/scripts/import-woocommerce-products.js';

describe('Product Image Contract & Legacy Hover Type Regression Suite', () => {
  const productId = '75431524-dca4-417b-b7a4-3696f46e0f04';
  let adminToken;

  beforeEach(() => {
    vi.restoreAllMocks();
    adminToken = jwt.sign({ id: 'admin-1', role: 'super_admin' }, env.JWT_SECRET, { expiresIn: '1h' });
    vi.spyOn(prisma.adminUser, 'findUnique').mockResolvedValue({
      id: 'admin-1',
      email: 'admin@auraadorn.com',
      firstName: 'Atelier',
      lastName: 'Admin',
      role: 'super_admin',
      permissions: [],
      isActive: true,
    });
  });

  it('1. productImageSchema accepts valid type="detail" with isHover=true and preserves isHover independently', () => {
    const parsedDetailHover = productImageSchema.parse({
      url: 'https://cdn.auraadorn.com/img-2.jpg',
      isPrimary: false,
      isHover: true,
      type: 'detail',
      sortOrder: 2,
    });
    expect(parsedDetailHover.type).toBe('detail');
    expect(parsedDetailHover.isHover).toBe(true);

    const parsedFrontHover = productImageSchema.parse({
      url: 'https://cdn.auraadorn.com/img-3.jpg',
      isHover: true,
      type: 'front',
      sortOrder: 3,
    });
    expect(parsedFrontHover.type).toBe('front');
    expect(parsedFrontHover.isHover).toBe(true);
  });

  it('2. productImageSchema and PUT /api/v1/admin/products/:id reject type="hover" with 422 ERR_VALIDATION_FAILED', async () => {
    const directParse = productImageSchema.safeParse({
      url: 'https://cdn.auraadorn.com/img-2.jpg',
      isPrimary: false,
      isHover: true,
      type: 'hover',
      sortOrder: 2,
    });
    expect(directParse.success).toBe(false);

    const res = await request(app)
      .put(`/api/v1/admin/products/${productId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        images: [
          {
            url: 'https://cdn.auraadorn.com/img-1.jpg',
            isPrimary: true,
            isHover: false,
            type: 'perspective',
            sortOrder: 1,
          },
          {
            url: 'https://cdn.auraadorn.com/img-2.jpg',
            isPrimary: false,
            isHover: true,
            type: 'hover',
            sortOrder: 2,
          },
        ],
      });

    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED');
    expect(res.body.errors['images.1.type'][0]).toContain("Expected 'front' | 'back' | 'detail' | 'editorial' | 'perspective', received 'hover'");
  });

  it('3. PUT /api/v1/admin/products/:id persists isHover=true independently of type="detail"', async () => {
    let createdImages = null;

    vi.spyOn(prisma.product, 'findUnique').mockResolvedValue({
      id: productId,
      sku: 'IDAHO-BLK',
      slug: 'idaho-jacket',
      name: 'Idaho Jacket',
      categorySlug: 'biker',
      price: 650,
      variants: [],
      images: [],
      prices: [],
    });

    vi.spyOn(prisma, '$transaction').mockImplementation(async (callback) => {
      const txMock = {
        product: {
          update: vi.fn().mockResolvedValue({ id: productId }),
          findUnique: vi.fn().mockResolvedValue({
            id: productId,
            sku: 'IDAHO-BLK',
            slug: 'idaho-jacket',
            name: 'Idaho Jacket',
            categorySlug: 'biker',
            price: 650,
            variants: [],
            images: createdImages || [],
            prices: [],
            sizeAssignments: [],
            colorAssignments: [],
            policyAssignments: [],
          }),
        },
        productImage: {
          deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
          createMany: vi.fn().mockImplementation(({ data }) => {
            createdImages = data;
            return { count: data.length };
          }),
        },
      };
      return callback(txMock);
    });

    const res = await request(app)
      .put(`/api/v1/admin/products/${productId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        images: [
          {
            url: 'https://cdn.auraadorn.com/img-1.jpg',
            isPrimary: true,
            isHover: false,
            type: 'perspective',
            sortOrder: 1,
          },
          {
            url: 'https://cdn.auraadorn.com/img-2.jpg',
            isPrimary: false,
            isHover: true,
            type: 'detail',
            sortOrder: 2,
          },
        ],
      });

    expect(res.status).toBe(200);
    expect(createdImages).toHaveLength(2);
    expect(createdImages[1]).toMatchObject({
      isPrimary: false,
      isHover: true,
      type: 'detail',
      sortOrder: 2,
    });
  });

  it('4. WooCommerce import mapping assigns type="detail" to image #2 while retaining isHover=true', () => {
    const mapped = buildImportedProductImages(productId, 'Idaho Jacket', [
      'https://cdn.auraadorn.com/1.jpg',
      'https://cdn.auraadorn.com/2.jpg',
      'https://cdn.auraadorn.com/3.jpg',
    ]);

    expect(mapped).toEqual([
      {
        productId,
        url: 'https://cdn.auraadorn.com/1.jpg',
        alt: 'Idaho Jacket - View 1',
        isPrimary: true,
        isHover: false,
        type: 'perspective',
        sortOrder: 1,
      },
      {
        productId,
        url: 'https://cdn.auraadorn.com/2.jpg',
        alt: 'Idaho Jacket - View 2',
        isPrimary: false,
        isHover: true,
        type: 'detail',
        sortOrder: 2,
      },
      {
        productId,
        url: 'https://cdn.auraadorn.com/3.jpg',
        alt: 'Idaho Jacket - View 3',
        isPrimary: false,
        isHover: false,
        type: 'detail',
        sortOrder: 3,
      },
    ]);
  });
});
