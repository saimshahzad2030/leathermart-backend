import { z } from 'zod';
import { TRANSLATABLE_FIELD_ALLOWLISTS } from '../services/translation.service.js';

export const generateTranslationSchema = z.object({
  resourceType: z.enum(Object.keys(TRANSLATABLE_FIELD_ALLOWLISTS)),
  sourceLang: z.enum(['en']).optional().default('en'),
  targetLang: z.enum(['it']).optional().default('it'),
  fields: z.record(z.any()),
});

export const uuidParamSchema = z.object({
  id: z.string().uuid('ID must be a valid UUID'),
});

export const productTranslationItSchema = z
  .object({
    name: z.string().max(250).optional(),
    tagline: z.string().max(300).optional(),
    description: z.string().max(5000).optional(),
    editorialQuote: z.string().max(1000).optional(),
    seoTitle: z.string().max(250).optional(),
    seoDescription: z.string().max(500).optional(),
  })
  .strict();

export const categoryTranslationItSchema = z
  .object({
    name: z.string().max(150).optional(),
    subtitle: z.string().max(300).optional(),
    description: z.string().max(5000).optional(),
    seoTitle: z.string().max(250).optional(),
    seoDescription: z.string().max(500).optional(),
  })
  .strict();
