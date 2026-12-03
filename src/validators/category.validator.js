import { z } from 'zod';

export const createCategorySchema = z.object({
  slug: z.string().min(2).max(100),
  name: z.string().min(2, 'Name is required'),
  subtitle: z.string().optional().default(''),
  description: z.string().optional().default(''),
  heroImage: z.string().optional().default(''),
  featuredOrder: z.number().int().optional().default(0),
  isPublished: z.boolean().optional().default(true),
  highlightSpecs: z.array(z.string()).optional().default([]),
  seoTitle: z.string().nullable().optional(),
  seoDescription: z.string().nullable().optional(),
});

export const updateCategorySchema = createCategorySchema.partial();

export const CATEGORY_SORT_FIELDS = ['featuredOrder', 'name', 'createdAt', 'updatedAt'];

export const listCategoriesAdminQuerySchema = z.object({
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1')
    .max(100, 'Limit cannot exceed 100')
    .default(20),
  search: z.string().trim().max(100, 'Search query cannot exceed 100 characters').optional().default(''),
  status: z.enum(['all', 'published', 'draft']).optional().default('all'),
  isPublished: z.enum(['true', 'false']).optional(),
  hasProducts: z.enum(['all', 'with_products', 'without_products']).optional().default('all'),
  sortBy: z.enum(['featuredOrder', 'name', 'createdAt', 'updatedAt']).optional().default('featuredOrder'),
  sortOrder: z.enum(['asc', 'desc']).optional().default('asc'),
});

export const createCollectionSchema = z.object({
  slug: z.string().min(2).max(100),
  title: z.string().min(2, 'Title is required'),
  season: z.string().min(1, 'Season is required'),
  subtitle: z.string().optional().default(''),
  description: z.string().optional().default(''),
  heroImage: z.string().optional().default(''),
  badge: z.string().nullable().optional(),
  isActive: z.boolean().optional().default(true),
});

export const updateCollectionSchema = createCollectionSchema.partial();
