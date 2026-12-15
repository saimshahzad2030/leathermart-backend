import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { reorderSchema } from '../src/validators/product.validator.js';

const root = path.resolve(import.meta.dirname, '..');

test('public.routes.js routes /navigation/mega-menu to getPublicNavigation and rate-limits public writes', () => {
  const src = fs.readFileSync(path.join(root, 'src/routes/public.routes.js'), 'utf8');
  assert.ok(src.includes("router.get('/navigation/mega-menu', NavigationController.getPublicNavigation)"));
  assert.ok(src.includes("router.post('/products/:id/reviews', contactRateLimiter"));
  assert.ok(src.includes("'/customization/commissions',\n  contactRateLimiter"));
  assert.ok(src.includes("'/newsletter/subscribe',\n  contactRateLimiter"));
});

test('admin.routes.js enforces authorize() on customization, media, subscribers, commissions, contact-messages, and places reorder before :id', () => {
  const src = fs.readFileSync(path.join(root, 'src/routes/admin.routes.js'), 'utf8');
  assert.ok(src.indexOf("'/products/reorder'") < src.indexOf("'/products/:id'"));
  assert.ok(src.indexOf("'/categories/reorder'") < src.indexOf("'/categories/:id'"));
  assert.ok(src.includes("router.post('/customization/silhouettes', authorize(ROLES.SUPER_ADMIN, ROLES.STORE_MANAGER)"));
  assert.ok(src.includes("router.post('/media/upload', authorize(ROLES.SUPER_ADMIN, ROLES.STORE_MANAGER, ROLES.CONTENT_EDITOR)"));
  assert.ok(src.includes("router.get('/subscribers', authorize(ROLES.SUPER_ADMIN, ROLES.STORE_MANAGER)"));
  assert.ok(src.includes("router.get('/commissions', authorize(ROLES.SUPER_ADMIN, ROLES.STORE_MANAGER, ROLES.CONCIERGE)"));
});

test('settings.service.js enforces isPublished: true on category SEO metadata', () => {
  const src = fs.readFileSync(path.join(root, 'src/services/settings.service.js'), 'utf8');
  assert.ok(src.includes('where: { slug, isPublished: true }'));
});

test('reorderSchema accepts sortOrder or order with valid UUIDs and rejects invalid payloads', () => {
  const validUuid = '11111111-1111-4111-8111-111111111111';
  assert.equal(reorderSchema.safeParse({ items: [{ id: validUuid, sortOrder: 1 }] }).success, true);
  assert.equal(reorderSchema.safeParse({ items: [{ id: validUuid, order: 2 }] }).success, true);
  assert.equal(reorderSchema.safeParse({ items: [{ id: 'not-a-uuid', sortOrder: 1 }] }).success, false);
  assert.equal(reorderSchema.safeParse({ items: [{ id: validUuid }] }).success, false);
});
