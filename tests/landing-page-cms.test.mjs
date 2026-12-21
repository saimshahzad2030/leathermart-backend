import test from 'node:test';
import assert from 'node:assert/strict';
import { LandingPageService } from '../src/services/landingPage.service.js';
import { prisma } from '../src/lib/prisma.js';

function createInMemoryStore() {
  const rows = new Map();
  let seq = 1;

  const originals = {
    findMany: prisma.landingPageSection.findMany,
    findUnique: prisma.landingPageSection.findUnique,
    findFirst: prisma.landingPageSection.findFirst,
    create: prisma.landingPageSection.create,
    update: prisma.landingPageSection.update,
    delete: prisma.landingPageSection.delete,
    $transaction: prisma.$transaction,
  };

  prisma.landingPageSection.findMany = async ({ where = {}, orderBy, select } = {}) => {
    let list = Array.from(rows.values());
    if (where.isPublished !== undefined) list = list.filter((r) => r.isPublished === where.isPublished);
    if (where.isVisible !== undefined) list = list.filter((r) => r.isVisible === where.isVisible);
    if (where.sectionType?.in) list = list.filter((r) => where.sectionType.in.includes(r.sectionType));
    if (where.id?.in) list = list.filter((r) => where.id.in.includes(r.id));
    list.sort((a, b) => a.sortOrder - b.sortOrder);
    if (select) {
      return list.map((r) => {
        const out = {};
        for (const k of Object.keys(select)) if (select[k]) out[k] = r[k];
        return out;
      });
    }
    return list;
  };

  prisma.landingPageSection.findUnique = async ({ where }) => {
    if (where.id) return rows.get(where.id) || null;
    if (where.sectionKey) {
      return Array.from(rows.values()).find((r) => r.sectionKey === where.sectionKey) || null;
    }
    return null;
  };

  prisma.landingPageSection.findFirst = async ({ where = {} } = {}) => {
    if (where.sectionType) {
      return Array.from(rows.values()).find((r) => r.sectionType === where.sectionType) || null;
    }
    return null;
  };

  prisma.landingPageSection.create = async ({ data }) => {
    const id = `00000000-0000-4000-8000-00000000000${seq++}`;
    const row = {
      id,
      version: 1,
      publishedContent: null,
      draftTranslationsIt: null,
      publishedTranslationsIt: null,
      itSourceHash: null,
      publishedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    };
    rows.set(id, row);
    return row;
  };

  prisma.landingPageSection.update = async ({ where, data }) => {
    const existing = rows.get(where.id);
    const updated = { ...existing, ...data, updatedAt: new Date() };
    rows.set(where.id, updated);
    return updated;
  };

  prisma.landingPageSection.delete = async ({ where }) => {
    const existing = rows.get(where.id);
    rows.delete(where.id);
    return existing;
  };

  prisma.$transaction = async (ops) => Promise.all(ops);

  return {
    restore() {
      prisma.landingPageSection.findMany = originals.findMany;
      prisma.landingPageSection.findUnique = originals.findUnique;
      prisma.landingPageSection.findFirst = originals.findFirst;
      prisma.landingPageSection.create = originals.create;
      prisma.landingPageSection.update = originals.update;
      prisma.landingPageSection.delete = originals.delete;
      prisma.$transaction = originals.$transaction;
    },
  };
}

test('LandingPageService CRUD, publication isolation, visibility, and delete guard', async () => {
  const store = createInMemoryStore();
  try {
    // Reject invalid URL scheme
    await assert.rejects(
      () =>
        LandingPageService.createSection({
          sectionKey: 'hero',
          sectionType: 'hero',
          title: 'Hero',
          draftContent: { title: 'Test', primaryCtaHref: 'javascript:alert(1)' },
        }),
      { statusCode: 400 }
    );

    // Create valid section
    const created = await LandingPageService.createSection({
      sectionKey: 'hero',
      sectionType: 'hero',
      title: 'Main Hero',
      sortOrder: 1,
      isVisible: true,
      draftContent: { title: 'Italian Leather', primaryCtaHref: '/shop' },
    });
    assert.equal(created.isPublished, false);

    // Duplicate key rejected
    await assert.rejects(
      () =>
        LandingPageService.createSection({
          sectionKey: 'hero',
          sectionType: 'hero',
          title: 'Dup',
          draftContent: { title: 'Dup' },
        }),
      { statusCode: 409 }
    );

    // Draft is not public
    const pubBefore = await LandingPageService.getPublicHomepage('en');
    assert.equal(pubBefore.sections.length, 0);

    // Publish makes it public with strict DTO
    await LandingPageService.publishSection(created.id);
    const pubAfter = await LandingPageService.getPublicHomepage('en');
    assert.equal(pubAfter.sections.length, 1);
    assert.equal(pubAfter.sections[0].content.title, 'Italian Leather');
    assert.equal('draftContent' in pubAfter.sections[0], false);

    // Updating draft does not mutate published content
    await LandingPageService.updateSectionDraft(created.id, {
      draftContent: { title: 'Updated Draft Title', primaryCtaHref: '/shop' },
    });
    const pubStillOld = await LandingPageService.getPublicHomepage('en');
    assert.equal(pubStillOld.sections[0].content.title, 'Italian Leather');

    // Cannot delete published section
    await assert.rejects(() => LandingPageService.deleteSection(created.id), { statusCode: 409 });

    // Unpublish removes public content while preserving draft
    await LandingPageService.unpublishSection(created.id);
    const pubUnpub = await LandingPageService.getPublicHomepage('en');
    assert.equal(pubUnpub.sections.length, 0);
    const adminRec = await LandingPageService.getSectionByIdAdmin(created.id);
    assert.equal(adminRec.draftContent.title, 'Updated Draft Title');

    // Now delete succeeds
    const del = await LandingPageService.deleteSection(created.id);
    assert.equal(del.deleted, true);
  } finally {
    store.restore();
  }
});

test('LandingPageService EN/IT localization, stale detection, and unsupported locale rejection', async () => {
  const store = createInMemoryStore();
  try {
    const sec = await LandingPageService.createSection({
      sectionKey: 'editorial-story',
      sectionType: 'editorial_story',
      title: 'Editorial',
      draftContent: { heading: 'Our Story', body: 'Handcrafted in Italy.' },
    });

    // Save IT translation
    await LandingPageService.updateSectionTranslationIt(sec.id, { heading: 'La Nostra Storia' });
    let admin = await LandingPageService.getSectionByIdAdmin(sec.id);
    assert.equal(admin.translationStatus.hasIt, true);
    assert.equal(admin.translationStatus.isItStale, false);

    // Publish and check IT fallback for missing body
    await LandingPageService.publishSection(sec.id);
    const pubIt = await LandingPageService.getPublicHomepage('it');
    assert.equal(pubIt.locale, 'it');
    assert.equal(pubIt.translationAvailable, true);
    assert.equal(pubIt.sections[0].content.heading, 'La Nostra Storia');
    assert.equal(pubIt.sections[0].content.body, 'Handcrafted in Italy.');

    // Editing EN marks IT stale without overwriting IT
    await LandingPageService.updateSectionDraft(sec.id, {
      draftContent: { heading: 'Our Heritage', body: 'Handcrafted in Milan.' },
    });
    admin = await LandingPageService.getSectionByIdAdmin(sec.id);
    assert.equal(admin.translationStatus.isItStale, true);
    assert.equal(admin.draftTranslationsIt.heading, 'La Nostra Storia');

    // Unsupported locale rejected
    await assert.rejects(() => LandingPageService.getPublicHomepage('de'), { statusCode: 400 });
  } finally {
    store.restore();
  }
});

test('LandingPageService reorder validates duplicate and missing IDs', async () => {
  const store = createInMemoryStore();
  try {
    const s1 = await LandingPageService.createSection({
      sectionKey: 'hero',
      sectionType: 'hero',
      title: 'Hero',
      sortOrder: 1,
      draftContent: { title: 'Hero' },
    });
    const s2 = await LandingPageService.createSection({
      sectionKey: 'trust-section',
      sectionType: 'trust_section',
      title: 'Trust',
      sortOrder: 2,
      draftContent: { perks: [{ title: 'Free Shipping', description: 'Worldwide' }] },
    });

    await assert.rejects(
      () => LandingPageService.reorderSections([{ id: s1.id, sortOrder: 1 }, { id: s1.id, sortOrder: 2 }]),
      { statusCode: 400 }
    );

    await assert.rejects(
      () => LandingPageService.reorderSections([{ id: '00000000-0000-4000-8000-000000000099', sortOrder: 1 }]),
      { statusCode: 404 }
    );

    const res = await LandingPageService.reorderSections([
      { id: s2.id, sortOrder: 0 },
      { id: s1.id, sortOrder: 1 },
    ]);
    assert.equal(res.reordered, 2);
  } finally {
    store.restore();
  }
});

import {
  safeUrlSchema,
  landingSectionIdParamSchema,
} from '../src/validators/landingPage.validator.js';

test('Phase 2C hardening: protocol-relative URLs, Italian partial validation, and UUID param validation', async () => {
  assert.equal(safeUrlSchema.safeParse('//evil.com').success, false);
  assert.equal(safeUrlSchema.safeParse('/shop').success, true);
  assert.equal(safeUrlSchema.safeParse('https://auraadorn.com/shop').success, true);

  assert.equal(landingSectionIdParamSchema.safeParse({ id: 'not-a-uuid' }).success, false);
  assert.equal(landingSectionIdParamSchema.safeParse({ id: '11111111-1111-4111-8111-111111111111' }).success, true);

  const store = createInMemoryStore();
  try {
    const sec = await LandingPageService.createSection({
      sectionKey: 'hero',
      sectionType: 'hero',
      title: 'Hero',
      draftContent: { title: 'Hero Title', primaryCtaHref: '/shop' },
    });

    await assert.rejects(
      () => LandingPageService.updateSectionTranslationIt(sec.id, { primaryCtaHref: 'javascript:alert(1)' }),
      { statusCode: 400 }
    );

    const updated = await LandingPageService.updateSectionTranslationIt(sec.id, { title: 'Titolo Hero' });
    assert.equal(updated.draftTranslationsIt.title, 'Titolo Hero');
  } finally {
    store.restore();
  }
});

test('LandingPageService.publishSection preserves signature_banner image in publishedContent and public homepage', async () => {
  const store = createInMemoryStore();
  try {
    const imageUrl =
      'https://vkgxxzwridblughncypm.supabase.co/storage/v1/object/public/auraadorn-bucket/editorial/test.png';
    const sec = await LandingPageService.createSection({
      sectionKey: 'signature-banner',
      sectionType: 'signature_banner',
      title: 'Signature Collection Banner',
      draftContent: {
        eyebrow: 'SIGNATURE SERIES',
        heading: 'Timeless Outerwear, Built for Life',
        body: 'Discover our flagship biker, bomber, and trench silhouettes.',
        ctaLabel: 'Shop Signature',
        ctaHref: '/shop?collection=signature',
        image: imageUrl,
      },
    });

    const published = await LandingPageService.publishSection(sec.id);
    assert.equal(published.publishedContent.image, imageUrl);

    const pub = await LandingPageService.getPublicHomepage('en');
    assert.equal(pub.sections[0].content.image, imageUrl);
  } finally {
    store.restore();
  }
});

test('trust_section extended schema retains eyebrow, description, perks.iconName/subtext, and presentation through publish', async () => {
  const store = createInMemoryStore();
  try {
    await assert.rejects(
      () =>
        LandingPageService.createSection({
          sectionKey: 'trust-section',
          sectionType: 'trust_section',
          title: 'Trust',
          draftContent: {
            perks: [{ title: 'T', description: 'D', iconName: 'InvalidIcon' }],
          },
        }),
      { statusCode: 400 }
    );

    const sec = await LandingPageService.createSection({
      sectionKey: 'trust-section',
      sectionType: 'trust_section',
      title: 'Trust',
      draftContent: {
        eyebrow: 'STANDARDS',
        heading: 'The AuraAdorn Standard',
        description: 'Built for longevity.',
        perks: [
          {
            iconName: 'ShieldCheck',
            title: 'AZO-Free',
            description: 'Certified safe leather.',
            subtext: 'EU REACH',
          },
        ],
        presentation: {
          columns: 3,
          sectionAlign: 'center',
          cardSurface: 'obsidian',
          showIcons: true,
        },
      },
    });

    await LandingPageService.publishSection(sec.id);
    const pub = await LandingPageService.getPublicHomepage('en');
    assert.equal(pub.sections[0].content.eyebrow, 'STANDARDS');
    assert.equal(pub.sections[0].content.perks[0].iconName, 'ShieldCheck');
    assert.equal(pub.sections[0].content.perks[0].subtext, 'EU REACH');
    assert.equal(pub.sections[0].content.presentation.cardSurface, 'obsidian');
  } finally {
    store.restore();
  }
});

test('leather_detail_showcase extended schema retains specs, captions, and feature cards through publish', async () => {
  const store = createInMemoryStore();
  try {
    const sec = await LandingPageService.createSection({
      sectionKey: 'leather-detail-showcase',
      sectionType: 'leather_detail_showcase',
      title: 'Leather Detail Showcase',
      draftContent: {
        eyebrow: 'MATERIALITY',
        heading: 'Supple Grain, Architectural Form',
        imageEyebrow: 'FULL-GRAIN',
        imageTitle: 'Italian Calfskin',
        imageCaption: 'Drum-dyed finish',
        anatomyTitle: 'Material Anatomy',
        specs: [{ label: 'Origin', value: 'Tuscany, Italy' }],
        cards: [{ title: 'Breathable', description: 'Natural pores', iconName: 'Feather' }],
      },
    });

    await LandingPageService.publishSection(sec.id);
    const pub = await LandingPageService.getPublicHomepage('en');
    assert.equal(pub.sections[0].content.imageCaption, 'Drum-dyed finish');
    assert.equal(pub.sections[0].content.specs[0].value, 'Tuscany, Italy');
    assert.equal(pub.sections[0].content.cards[0].iconName, 'Feather');

    // Update with presentation + reload + publish + legacy compatibility + invalid URL rejection
    await LandingPageService.updateSectionDraft(sec.id, {
      draftContent: {
        eyebrow: 'MATERIALITY',
        heading: 'Supple Grain, Architectural Form',
        specsTitle: 'Material Anatomy',
        specsDescription: 'Finest layer of the hide.',
        specs: [
          { label: 'Hide', value: 'Sheep Nappa' },
          { label: 'Dyes', value: 'AZO-Free' },
        ],
        features: [
          { title: 'Organic Patina', description: 'Ages richly', iconName: 'Sparkles' },
          { title: 'Featherweight', description: 'Supple drape', iconName: 'Feather' },
        ],
        presentation: {
          layoutDirection: 'image-right',
          featureColumns: 2,
          showImageOverlay: false,
          showSpecsPanel: true,
          cardSurface: 'elevated',
        },
      },
    });
    const reloaded = await LandingPageService.getSectionByIdAdmin(sec.id);
    assert.equal(reloaded.draftContent.presentation.layoutDirection, 'image-right');
    assert.equal(reloaded.draftContent.specs.length, 2);
    assert.equal(reloaded.draftContent.features[0].iconName, 'Sparkles');

    await LandingPageService.publishSection(sec.id);
    const pub2 = await LandingPageService.getPublicHomepage('en');
    assert.equal(pub2.sections[0].content.presentation.featureColumns, 2);
    assert.equal(pub2.sections[0].content.presentation.showImageOverlay, false);

    // Reject invalid URL
    await assert.rejects(
      () =>
        LandingPageService.updateSectionDraft(sec.id, {
          draftContent: {
            heading: 'Test',
            grainImage: 'javascript:alert(1)',
          },
        }),
      (err) => err.statusCode === 422 || err.statusCode === 400
    );

    // Legacy compatibility (no specs/features/presentation)
    const legacy = await LandingPageService.updateSectionDraft(sec.id, {
      draftContent: {
        eyebrow: 'LEGACY',
        heading: 'Classic Grain',
        body: 'Timeless.',
        grainImage: 'https://cdn.example.com/grain.jpg',
        ctaLabel: 'Shop',
        ctaHref: '/shop',
      },
    });
    assert.equal(legacy.draftContent.heading, 'Classic Grain');
  } finally {
    store.restore();
  }
});

import { validateSectionContent } from '../src/validators/landingPage.validator.js';

test('signature_banner rejects presentation while leather_detail_showcase accepts its presentation', () => {
  const sigInvalid = validateSectionContent('signature_banner', {
    heading: 'Signature',
    presentation: { layout: 'split' },
  });
  assert.equal(sigInvalid.success, false);

  const sigValid = validateSectionContent('signature_banner', {
    heading: 'Signature',
    ctaHref: '/shop',
  });
  assert.equal(sigValid.success, true);

  const leatherValid = validateSectionContent('leather_detail_showcase', {
    heading: 'Supple Grain',
    presentation: {},
  });
  assert.equal(leatherValid.success, true);
});

test('Publishing an edited published section updates storefront immediately in a single publish without draft/republish cycle', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const store = createInMemoryStore();
  try {
    const created = await LandingPageService.createSection({
      sectionKey: 'hero-main',
      sectionType: 'hero',
      title: 'Hero Main',
      sortOrder: 0,
      isVisible: true,
      draftContent: { title: 'Initial Title', subtitle: 'Initial Sub' },
    });
    const firstPub = await LandingPageService.publishSection(created.id);
    assert.equal(firstPub.isPublished, true);
    assert.equal(firstPub.hasUnpublishedChanges, false);

    // Edit English draft & Italian translation on already-published section
    await LandingPageService.updateSectionDraft(created.id, {
      draftContent: { title: 'Updated Title', subtitle: 'Updated Sub' },
    });
    await LandingPageService.updateSectionTranslationIt(created.id, {
      title: 'Titolo Aggiornato',
    });

    const listBeforePublish = await LandingPageService.listSectionsAdmin();
    assert.equal(listBeforePublish[0].isPublished, true);
    assert.equal(listBeforePublish[0].hasUnpublishedChanges, true);

    // Storefront still serves v1 published content before publish
    const pubEnBefore = await LandingPageService.getPublicHomepage('en');
    assert.equal(pubEnBefore.sections[0].content.title, 'Initial Title');

    // Single publish action (no unpublish/draft cycle)
    const secondPub = await LandingPageService.publishSection(created.id);
    assert.equal(secondPub.isPublished, true);
    assert.equal(secondPub.hasUnpublishedChanges, false);
    assert.equal(secondPub.publishedContent.title, 'Updated Title');
    assert.equal(secondPub.publishedTranslationsIt.title, 'Titolo Aggiornato');

    // Admin list refresh shows no unpublished changes
    const listAfterPublish = await LandingPageService.listSectionsAdmin();
    assert.equal(listAfterPublish[0].isPublished, true);
    assert.equal(listAfterPublish[0].hasUnpublishedChanges, false);

    // Storefront API immediately reflects updated EN & IT content
    const pubEnAfter = await LandingPageService.getPublicHomepage('en');
    const pubItAfter = await LandingPageService.getPublicHomepage('it');
    assert.equal(pubEnAfter.sections[0].content.title, 'Updated Title');
    assert.equal(pubItAfter.sections[0].content.title, 'Titolo Aggiornato');

    // Controller disables stale public HTTP caching on /content/homepage
    const ctrlSrc = fs.readFileSync(path.resolve('src/controllers/landingPage.controller.js'), 'utf8');
    assert.ok(ctrlSrc.includes("res.set('Cache-Control', 'private, no-cache')"));
  } finally {
    store.restore();
  }
});
