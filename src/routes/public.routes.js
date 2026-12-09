import { Router } from 'express';
import { ProductController } from '../controllers/product.controller.js';
import { SizeController } from '../controllers/size.controller.js';
import { ColorController } from '../controllers/color.controller.js';
import { PolicyController } from '../controllers/policy.controller.js';
import { CategoryController } from '../controllers/category.controller.js';
import { CommissionController } from '../controllers/commission.controller.js';
import { SettingsController } from '../controllers/settings.controller.js';
import { ContactController } from '../controllers/contact.controller.js';
import { NewsletterController } from '../controllers/newsletter.controller.js';
import { OrderController } from '../controllers/order.controller.js';
import { PaymentController } from '../controllers/payment.controller.js';
import { InventoryController } from '../controllers/inventory.controller.js';
import { authenticate, authorize } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { contactRateLimiter } from '../middlewares/rateLimiter.js';
import { ROLES } from '../config/constants.js';
import {
  productFilterQuerySchema,
  createReviewSchema,
} from '../validators/product.validator.js';
import { createCommissionSchema } from '../validators/commission.validator.js';
import { subscribeNewsletterSchema } from '../validators/newsletter.validator.js';
import { createContactMessageSchema } from '../validators/contact.validator.js';
import { updateFooterSchema } from '../validators/settings.validator.js';
import { NavigationController } from '../controllers/navigation.controller.js';
import { LandingPageController } from '../controllers/landingPage.controller.js';
import { createCheckoutOrderSchema } from '../validators/order.validator.js';
import {
  createPayPalOrderSchema,
  capturePayPalOrderSchema,
  createStripeCheckoutSessionSchema,
} from '../validators/payment.validator.js';

const router = Router();

// 1. Navigation & Content APIs (Navigation CMS preserved)
router.get('/navigation/mega-menu', NavigationController.getPublicNavigation);
router.get('/content/navigation', SettingsController.getNavigation);
router.get('/content/homepage', LandingPageController.getPublicHomepage);

// 2. Settings & SEO APIs
router.get('/settings/branding', SettingsController.getBranding);
router.get('/settings/footer', SettingsController.getFooter);
router.put(
  '/settings/footer',
  authenticate,
  authorize(ROLES.SUPER_ADMIN, ROLES.STORE_MANAGER),
  validate(updateFooterSchema),
  SettingsController.updateFooter
);
router.patch(
  '/settings/footer',
  authenticate,
  authorize(ROLES.SUPER_ADMIN, ROLES.STORE_MANAGER),
  validate(updateFooterSchema),
  SettingsController.updateFooter
);
router.get('/settings/announcement', SettingsController.getAnnouncement);
router.get('/settings/shipping', SettingsController.getShipping);
router.get('/settings/search-keywords', SettingsController.getSearchKeywords);
router.get('/seo/metadata', SettingsController.getSeoMetadata);

// 3. Products & Catalogue APIs
router.get('/products', validate(productFilterQuerySchema, 'query'), ProductController.listProducts);
router.get('/products/facets', ProductController.getFacets);
router.get('/products/search', ProductController.search);
router.get('/products/:slug', ProductController.getProductBySlug);
router.get('/products/:slug/reviews', ProductController.listReviews);
router.post('/products/:id/reviews', contactRateLimiter, validate(createReviewSchema), ProductController.addReview);
router.get('/products/:slug/related', ProductController.getRelated);

// 3b. Public Sizes, Colors, and Policies
router.get('/sizes', SizeController.listSizesPublic);
router.get('/colors', ColorController.listColorsPublic);
router.get('/policies', PolicyController.listPoliciesPublic);

// 4. Categories & Collections APIs
router.get('/categories', CategoryController.listCategories);
router.get('/categories/:slug', CategoryController.getCategoryBySlug);
router.get('/collections', CategoryController.listCollections);

// 5. Bespoke & Interactive Studio APIs
router.get('/customization/options', CommissionController.getOptions);
router.post(
  '/customization/commissions',
  contactRateLimiter,
  validate(createCommissionSchema),
  CommissionController.createCommission
);

// 6. Newsletter Subscription
router.post(
  '/newsletter/subscribe',
  contactRateLimiter,
  validate(subscribeNewsletterSchema),
  NewsletterController.subscribeNewsletter
);

// 7. Contact Us & Client Concierge Inquiries
router.post(
  '/contact',
  contactRateLimiter,
  validate(createContactMessageSchema),
  ContactController.submitContact
);

// 8. Order Checkout & Status Tracking APIs
router.post('/orders/checkout', validate(createCheckoutOrderSchema), OrderController.checkout);
router.get('/orders/:orderNumber/status', OrderController.getStatus);

// 9. PayPal Payment & Webhook APIs
router.post('/payments/paypal/create-order', validate(createPayPalOrderSchema), PaymentController.createPayPalOrder);
router.post('/payments/paypal/capture-order', validate(capturePayPalOrderSchema), PaymentController.capturePayPalOrder);
router.post('/payments/paypal/webhook', PaymentController.handleWebhook);

// 10. Stripe Payment & Webhook APIs
router.post('/payments/stripe/create-checkout-session', validate(createStripeCheckoutSessionSchema), PaymentController.createStripeCheckoutSession);
router.post('/payments/stripe/webhook', PaymentController.handleStripeWebhook);

// 11. Internal Cron Endpoint (CRON_SECRET authenticated)
router.get('/internal/cron/cleanup-reservations', InventoryController.cleanupExpiredReservationsCron);
router.post('/internal/cron/cleanup-reservations', InventoryController.cleanupExpiredReservationsCron);

export default router;
