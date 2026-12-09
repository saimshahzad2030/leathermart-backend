import { z } from 'zod';

export const LANDING_SECTION_TYPES = [
  'hero',
  'editorial_story',
  'craftsmanship',
  'leather_detail_showcase',
  'signature_banner',
  'trust_section',
  'social_editorial',
];

export const safeUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(
    (val) =>
      (val.startsWith('/') && !val.startsWith('//')) ||
      val.startsWith('https://') ||
      val.startsWith('http://'),
    { message: 'URL must start with / (not //), https://, or http://' }
  );

const optionalSafeUrl = safeUrlSchema.optional().or(z.literal(''));

const heroContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    title: z.string().min(1).max(250),
    subtitle: z.string().max(1000).optional(),
    primaryCtaLabel: z.string().max(100).optional(),
    primaryCtaHref: optionalSafeUrl,
    secondaryCtaLabel: z.string().max(100).optional(),
    secondaryCtaHref: optionalSafeUrl,
    backgroundImage: optionalSafeUrl,
    backgroundImageAlt: z.string().max(250).optional(),
  })
  .strict();

const editorialStoryContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    heading: z.string().min(1).max(250),
    body: z.string().min(1).max(4000),
    ctaLabel: z.string().max(100).optional(),
    ctaHref: optionalSafeUrl,
    primaryImage: optionalSafeUrl,
    primaryImageAlt: z.string().max(250).optional(),
    secondaryImage: optionalSafeUrl,
    secondaryImageAlt: z.string().max(250).optional(),
  })
  .strict();

const craftsmanshipContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    heading: z.string().min(1).max(250),
    body: z.string().max(4000).optional(),
    pillars: z
      .array(
        z.object({
          title: z.string().min(1).max(150),
          description: z.string().min(1).max(500),
        })
      )
      .max(8)
      .optional(),
    ctaLabel: z.string().max(100).optional(),
    ctaHref: optionalSafeUrl,
  })
  .strict();

const leatherDetailContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    heading: z.string().min(1).max(250),
    body: z.string().max(2000).optional(),
    grainImage: optionalSafeUrl,
    grainImageAlt: z.string().max(250).optional(),
    ctaLabel: z.string().max(100).optional(),
    ctaHref: optionalSafeUrl,
  })
  .strict();

const signatureBannerContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    heading: z.string().min(1).max(250),
    body: z.string().max(1000).optional(),
    image: optionalSafeUrl,
    imageAlt: z.string().max(250).optional(),
    ctaLabel: z.string().max(100).optional(),
    ctaHref: optionalSafeUrl,
  })
  .strict();

const trustSectionContentSchema = z
  .object({
    heading: z.string().max(250).optional(),
    perks: z
      .array(
        z.object({
          title: z.string().min(1).max(150),
          description: z.string().min(1).max(500),
        })
      )
      .min(1)
      .max(8),
  })
  .strict();

const socialEditorialContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    heading: z.string().min(1).max(250),
    handle: z.string().max(100).optional(),
    looks: z
      .array(
        z.object({
          image: safeUrlSchema,
          alt: z.string().max(250).optional(),
          caption: z.string().max(300).optional(),
          instagramUrl: optionalSafeUrl,
        })
      )
      .max(12)
      .optional(),
  })
  .strict();

export const SECTION_CONTENT_SCHEMAS = {
  hero: heroContentSchema,
  editorial_story: editorialStoryContentSchema,
  craftsmanship: craftsmanshipContentSchema,
  leather_detail_showcase: leatherDetailContentSchema,
  signature_banner: signatureBannerContentSchema,
  trust_section: trustSectionContentSchema,
  social_editorial: socialEditorialContentSchema,
};

export function validateSectionContent(sectionType, content) {
  const schema = SECTION_CONTENT_SCHEMAS[sectionType];
  if (!schema) {
    return { success: false, error: `Unsupported section type: ${sectionType}` };
  }
  const parsed = schema.safeParse(content);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues.map((i) => `${i.path.join('.') || 'content'}: ${i.message}`).join('; '),
    };
  }
  return { success: true, data: parsed.data };
}

export function validatePartialSectionContent(sectionType, content) {
  const schema = SECTION_CONTENT_SCHEMAS[sectionType];
  if (!schema) {
    return { success: false, error: `Unsupported section type: ${sectionType}` };
  }
  const parsed = schema.partial().strict().safeParse(content);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues.map((i) => `${i.path.join('.') || 'content'}: ${i.message}`).join('; '),
    };
  }
  return { success: true, data: parsed.data };
}

export const landingSectionIdParamSchema = z.object({
  id: z.string().uuid('Section ID must be a valid UUID'),
});

export const createLandingSectionSchema = z.object({
  sectionKey: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[a-z0-9-]+$/, 'sectionKey must contain lowercase letters, numbers, and hyphens only'),
  sectionType: z.enum(LANDING_SECTION_TYPES),
  title: z.string().trim().min(1).max(150),
  sortOrder: z.number().int().min(0).max(1000).optional().default(0),
  isVisible: z.boolean().optional().default(true),
  draftContent: z.record(z.any()),
});

export const updateLandingSectionSchema = z.object({
  title: z.string().trim().min(1).max(150).optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
  isVisible: z.boolean().optional(),
  draftContent: z.record(z.any()).optional(),
});

export const updateLandingTranslationItSchema = z.object({
  content: z.record(z.any()),
});

export const reorderLandingSectionsSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().uuid('Each section ID must be a valid UUID'),
        sortOrder: z.number().int().min(0).max(1000),
      })
    )
    .min(1, 'At least one section is required for reordering'),
});
