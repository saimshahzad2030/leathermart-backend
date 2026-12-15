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
    leatherType: z.string().max(250).optional(),
    hardware: z.string().max(250).optional(),
    lining: z.string().max(250).optional(),
    modelInfo: z.string().max(300).optional(),
    specifications: z.array(z.string().max(500)).max(50).optional(),
    careInstructions: z.array(z.string().max(500)).max(50).optional(),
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

export const navigationTranslationItSchema = z
  .object({
    name: z.string().max(150).optional(),
    bottomCtaLabel: z.string().max(150).optional(),
    footerDepartmentLabel: z.string().max(150).optional(),
    groups: z
      .record(
        z.object({
          title: z.string().max(150).optional(),
          items: z.record(z.string().max(150)).optional(),
        }).strict()
      )
      .optional(),
    featured: z
      .object({
        title: z.string().max(200).optional(),
        description: z.string().max(1000).optional(),
        ctaText: z.string().max(150).optional(),
      })
      .strict()
      .optional(),
    overwrite: z.boolean().optional(),
  })
  .strict();

export const footerTranslationItSchema = z
  .object({
    brandDescription: z.string().max(1000).optional(),
    infoHeading: z.string().max(150).optional(),
    infoLinks: z.record(z.string().max(150)).optional(),
    certificationLine: z.string().max(300).optional(),
    atelierAddress: z.string().max(300).optional(),
    copyrightText: z.string().max(300).optional(),
    overwrite: z.boolean().optional(),
  })
  .strict();
