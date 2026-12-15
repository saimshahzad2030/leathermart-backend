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
    features: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
  })
  .strict();

const editorialStoryContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    heading: z.string().min(1).max(250),
    subheading: z.string().max(300).optional(),
    quote: z.string().max(500).optional(),
    body: z.string().max(4000).optional(),
    body1: z.string().max(4000).optional(),
    body2: z.string().max(4000).optional(),
    ctaLabel: z.string().max(100).optional(),
    ctaHref: optionalSafeUrl,
    mainImage: optionalSafeUrl,
    detailImage: optionalSafeUrl,
    caption: z.string().max(250).optional(),
    macroDetail: z.string().max(250).optional(),
    primaryImage: optionalSafeUrl,
    primaryImageAlt: z.string().max(250).optional(),
    secondaryImage: optionalSafeUrl,
    secondaryImageAlt: z.string().max(250).optional(),
  })
  .strict();

const craftsmanshipPresentationSchema = z
  .object({
    columns: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
    sectionAlign: z.enum(['left', 'center']).optional(),
    cardAlign: z.enum(['left', 'center']).optional(),
    cardGap: z.enum(['compact', 'normal', 'relaxed']).optional(),
    sectionPadding: z.enum(['compact', 'normal', 'spacious']).optional(),
    maxWidth: z.enum(['5xl', '6xl', '7xl', 'full']).optional(),
    showBorders: z.boolean().optional(),
    showNumbers: z.boolean().optional(),
    showDetail: z.boolean().optional(),
    cardSurface: z.enum(['obsidian', 'glass', 'elevated', 'minimal']).optional(),
    titleVariant: z.enum(['serif-sm', 'serif-md', 'serif-lg']).optional(),
    descriptionVariant: z.enum(['xs-muted', 'sm-muted', 'xs-primary']).optional(),
    showCallout: z.boolean().optional(),
    calloutVariant: z.enum(['gradient', 'solid', 'minimal']).optional(),
  })
  .strict();

const craftsmanshipContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    heading: z.string().min(1).max(250),
    body: z.string().max(4000).optional(),
    pillars: z
      .array(
        z
          .object({
            number: z.string().max(20).optional(),
            title: z.string().min(1).max(150),
            description: z.string().min(1).max(500),
            detail: z.string().max(200).optional(),
          })
          .strict()
      )
      .max(8)
      .optional(),
    calloutHeading: z.string().max(200).optional(),
    calloutDesc: z.string().max(500).optional(),
    ctaLabel: z.string().max(100).optional(),
    ctaHref: optionalSafeUrl,
    presentation: craftsmanshipPresentationSchema.optional(),
  })
  .strict();

const leatherSpecItemSchema = z
  .object({
    label: z.string().min(1).max(120),
    value: z.string().min(1).max(300),
  })
  .strict();

const leatherFeatureCardSchema = z
  .object({
    title: z.string().min(1).max(150),
    description: z.string().min(1).max(500),
    iconName: z.string().max(60).optional(),
  })
  .strict();

const leatherDetailPresentationSchema = z
  .object({
    sectionAlign: z.enum(['left', 'center']).optional(),
    layoutDirection: z.enum(['image-left', 'image-right']).optional(),
    sectionPadding: z.enum(['compact', 'normal', 'spacious']).optional(),
    maxWidth: z.enum(['5xl', '6xl', '7xl', 'full']).optional(),
    showImageOverlay: z.boolean().optional(),
    showSpecsPanel: z.boolean().optional(),
    featureColumns: z
      .union([z.literal('auto'), z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
      .optional(),
    cardSurface: z.enum(['obsidian', 'glass', 'elevated', 'minimal']).optional(),
    showCardIcons: z.boolean().optional(),
    showBorders: z.boolean().optional(),
  })
  .strict();

const leatherDetailContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    title: z.string().max(250).optional(),
    heading: z.string().min(1).max(250),
    subheading: z.string().max(300).optional(),
    body: z.string().max(2000).optional(),
    description: z.string().max(2000).optional(),
    grainImage: optionalSafeUrl,
    grainImageAlt: z.string().max(250).optional(),
    image: optionalSafeUrl,
    imageEyebrow: z.string().max(150).optional(),
    imageTitle: z.string().max(250).optional(),
    imageCaption: z.string().max(300).optional(),
    anatomyTitle: z.string().max(200).optional(),
    specsTitle: z.string().max(200).optional(),
    anatomyDesc: z.string().max(1000).optional(),
    specsDescription: z.string().max(1000).optional(),
    specs: z.array(leatherSpecItemSchema).max(12).optional(),
    detailBullets: z.array(leatherSpecItemSchema).max(12).optional(),
    features: z.array(leatherFeatureCardSchema).max(8).optional(),
    highlights: z.array(leatherFeatureCardSchema).max(8).optional(),
    cards: z.array(leatherFeatureCardSchema).max(8).optional(),
    ctaLabel: z.string().max(100).optional(),
    ctaHref: optionalSafeUrl,
    presentation: leatherDetailPresentationSchema.optional(),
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

const trustPresentationSchema = z
  .object({
    columns: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
    sectionAlign: z.enum(['left', 'center']).optional(),
    cardAlign: z.enum(['left', 'center']).optional(),
    showIcons: z.boolean().optional(),
    showFooters: z.boolean().optional(),
    showBorders: z.boolean().optional(),
    showNumbers: z.boolean().optional(),
    showDetail: z.boolean().optional(),
    cardSurface: z.enum(['obsidian', 'glass', 'elevated', 'minimal']).optional(),
    cardGap: z.enum(['compact', 'normal', 'relaxed']).optional(),
    sectionPadding: z.enum(['compact', 'normal', 'spacious']).optional(),
    maxWidth: z.enum(['5xl', '6xl', '7xl', 'full']).optional(),
    iconSize: z.enum(['sm', 'md', 'lg']).optional(),
    titleVariant: z.enum(['serif-sm', 'serif-md', 'serif-lg', 'sans-bold']).optional(),
    descriptionVariant: z.enum(['xs-muted', 'sm-muted', 'xs-primary']).optional(),
  })
  .strict();

const trustSectionContentSchema = z
  .object({
    eyebrow: z.string().max(150).optional(),
    heading: z.string().max(250).optional(),
    description: z.string().max(1000).optional(),
    perks: z
      .array(
        z
          .object({
            id: z.string().max(100).optional(),
            iconName: z
              .enum(['Truck', 'Sparkles', 'ShieldCheck', 'RotateCcw', 'Award', 'Lock', 'Globe', 'CheckCircle2'])
              .optional(),
            title: z.string().min(1).max(150),
            description: z.string().min(1).max(500),
            subtext: z.string().max(200).optional(),
          })
          .strict()
      )
      .min(1)
      .max(8),
    presentation: trustPresentationSchema.optional(),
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
