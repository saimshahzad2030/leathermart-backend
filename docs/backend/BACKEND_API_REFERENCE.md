# Atelier Valenti Milano — Backend API Reference

**Document Version:** 1.1.0 (Landing Page CMS Retired; Navigation CMS Preserved)  
**Stack:** Express.js (ES Modules), Node.js, Prisma ORM, PostgreSQL (Supabase)  
**Security & Standard:** RESTful JSON, Bearer JWT + HttpOnly Cookies, RBAC  
**Audience:** Admin Panel Engineers, Storefront Engineers, Mobile Developers, and AI Integrators

---

## 1. Global API Standards & Conventions

### 1.1 Base URL & Routing Architecture

The server supports two interchangeable route mounting paths configured in `src/routes/index.js` and mounted at `/api` in `src/app.js`:

1. **Versioned (Canonical):** `/api/v1/...`
   - Storefront/Public: `/api/v1/...`
   - Admin Panel: `/api/v1/admin/...`
2. **Unversioned (Legacy/Convenience):** `/api/...`
   - Storefront/Public: `/api/...`
   - Admin Panel: `/api/admin/...`

> [!NOTE]
> All examples in this document use the canonical `/api/v1` and `/api/v1/admin` paths. Both path families execute identical controllers, middlewares, and services.

### 1.2 Global Request Headers

| Header | Required | Applicable Endpoints | Description |
|---|---|---|---|
| `Content-Type` | Yes (for POST, PUT, PATCH with JSON) | All mutative JSON endpoints | Must be `application/json` (or `multipart/form-data` for file uploads). |
| `Authorization` | Yes (for protected endpoints) | All `/api/v1/admin/*` except `/auth/login`, `/auth/refresh`, `/auth/logout` | `Bearer <ACCESS_TOKEN>`. If absent, backend checks `req.cookies.token`. |
| `x-market` | Optional (Storefront default: `GLOBAL`) | Storefront catalogue endpoints | Regional market selector: `PK` (PKR, Rs.), `IT` (EUR, €), or `GLOBAL` (EUR, €). |

### 1.3 Uniform Envelope Format

Every JSON response emitted by the API adheres to the standard `ApiResponse` envelope:

#### Successful Response (`HTTP 200` / `201`)
```json
{
  "success": true,
  "message": "Operation executed successfully",
  "data": { ... },
  "pagination": {
    "page": 1,
    "limit": 15,
    "total": 42,
    "totalPages": 3,
    "hasNext": true,
    "hasPrev": false
  }
}
```
*Note: `pagination` is omitted for single-record or non-paginated operations.*

#### Error Response (`HTTP 4xx` / `5xx`)
```json
{
  "success": false,
  "message": "Descriptive human-readable error explanation",
  "errorCode": "ERR_VALIDATION | ERR_UNAUTHORIZED | ERR_NOT_FOUND | ...",
  "statusCode": 400,
  "details": [
    { "field": "email", "message": "Please provide a valid email address" }
  ]
}
```

### 1.4 Standard Error Codes

| Error Code | HTTP Status | Meaning |
|---|---|---|
| `ERR_VALIDATION` | 400 | Payload or query parameter failed Zod validation schema. |
| `ERR_BAD_REQUEST` | 400 | Malformed request, invalid ID format, or bad state transition. |
| `ERR_UNAUTHORIZED` | 401 | Missing, invalid, expired, or revoked JWT token. |
| `ERR_FORBIDDEN` | 403 | Insufficient RBAC privileges or account marked inactive. |
| `ERR_NOT_FOUND` | 404 | Requested database entity does not exist. |
| `ERR_CONFLICT` | 409 | Unique constraint violated (e.g. duplicate email, SKU, or slug). |
| `ERR_RATE_LIMIT` | 429 | Rate limit exceeded for IP/user. |
| `ERR_DATABASE_UNAVAILABLE` | 503 | Database pool exhausted or unreachable. |
| `ERR_INTERNAL_SERVER` | 500 | Unhandled internal exception. |

---

## 2. System & Health Endpoints

### 2.1 Root Health Check
- **Route:** `GET /`
- **Auth:** Public
- **Description:** Verifies server runtime is alive.

### 2.2 System & Database Diagnostic Health
- **Routes:** `GET /health` or `GET /api/health`
- **Auth:** Public
- **Description:** Performs an active Prisma `$queryRaw` probe to verify PostgreSQL connectivity.

---

## 3. Storefront (Public) API Reference

### 3.1 Navigation & Mega Menu (Navigation CMS Preserved)

#### `GET /api/v1/navigation/mega-menu`
- **Controller:** `NavigationController.getMegaMenu`
- **Service:** `NavigationService.getPublishedMegaMenu(department)`
- **Query Parameters:**
  - `department` (optional, default: `'men'`). Values: `'men'` or `'women'`.
  - `menu` (optional, legacy alias for department).
- **Description:** Returns the active published mega menu navigation tree with sections, items, and promotional features. Automatically falls back to legacy department navigation if no CMS navigation menu is found.
- **Response `200`:**
```json
{
  "success": true,
  "data": {
    "id": "c1f7b8d4-5a2e-4e3f-9a1b-2c3d4e5f6a7b",
    "department": "men",
    "menuKey": "men-mega-menu",
    "name": "Men's Luxury Outerwear",
    "sections": [
      {
        "id": "s1a2b3c4-...",
        "name": "Featured Silhouettes",
        "slug": "featured-silhouettes",
        "sortOrder": 0,
        "items": [
          {
            "id": "i1a2b3c4-...",
            "label": "Milan Slate Biker",
            "type": "PRODUCT",
            "url": "/products/milan-slate-leather-jacket",
            "productId": "p1a2b3c4-...",
            "badge": "Iconic",
            "sortOrder": 0
          }
        ]
      }
    ],
    "features": [
      {
        "id": "f1a2b3c4-...",
        "title": "Autumn/Winter 2026",
        "description": "Vegetable-tanned full-grain lambskin handcrafted in Lombardy.",
        "imageUrl": "https://res.cloudinary.com/valenti/image/upload/v1/hero-editorial.webp",
        "ctaText": "Discover Collection",
        "ctaUrl": "/collections/aw-2026",
        "badge": "New Season",
        "sortOrder": 0
      }
    ]
  }
}
```

#### `GET /api/v1/content/navigation`
- **Controller:** `SettingsController.getNavigation`
- **Service:** `CategoryService.getNavigationTree()`
- **Description:** Returns catalog-driven department navigation structured by gender (`men`, `women`, `unisex`) and categories.

---

### 3.2 Settings, Branding & Policies

#### `GET /api/v1/settings/branding`
- **Response `200`:**
```json
{
  "success": true,
  "data": {
    "platformName": "Atelier Valenti Milano",
    "platformShortName": "Valenti",
    "logoUrl": "/assets/brand/valenti-logo.svg",
    "logoDarkUrl": "/assets/brand/valenti-logo-dark.svg",
    "logoLightUrl": "/assets/brand/valenti-logo-light.svg",
    "faviconUrl": "/favicon.ico"
  }
}
```

#### `GET /api/v1/settings/footer`
- **Description:** Returns footer columns, links, atelier address, certification note, and social links.

#### `PUT /api/v1/settings/footer` / `PATCH /api/v1/settings/footer`
- **Auth:** Requires JWT (`super_admin` or `store_manager`)
- **Body:** Matches `updateFooterSchema`.

#### `GET /api/v1/settings/announcement`
- **Response `200`:** Returns announcement bar state, message, badge, and destination.

#### `GET /api/v1/settings/shipping`
- **Response `200`:** Returns shipping thresholds, costs, and country-specific lead times.

#### `GET /api/v1/settings/search-keywords`
- **Response `200`:** Returns array of popular and trending storefront search terms.

#### `GET /api/v1/seo/metadata`
- **Response `200`:** Returns default meta titles, descriptions, and OpenGraph defaults.

---

### 3.3 Products & Catalogue

#### `GET /api/v1/products`
- **Controller:** `ProductController.listProducts`
- **Validation:** `productFilterQuerySchema`
- **Query Parameters:** `page`, `limit`, `category`, `gender`, `collection`, `minPrice`, `maxPrice`, `leatherType`, `sizes`, `colors`, `isFeatured`, `isBestseller`, `isNewArrival`, `sort`, `market`.

#### `GET /api/v1/products/facets`
- **Controller:** `ProductController.getFacets`

#### `GET /api/v1/products/search`
- **Query Parameters:** `q` (string, required), `market` (optional).

#### `GET /api/v1/products/:slug`
- **Parameters:** `slug` (product slug)
- **Query / Header:** `market` / `x-market`

#### `GET /api/v1/products/:slug/reviews`
- **Description:** Returns paginated list of approved customer reviews for the product.

#### `POST /api/v1/products/:id/reviews`
- **Validation:** `createReviewSchema`

#### `GET /api/v1/products/:slug/related`
- **Description:** Returns up to 4 related products sharing category or collection.

---

### 3.4 Product Attributes & Standard Metadata

- `GET /api/v1/sizes`: Active product sizes.
- `GET /api/v1/colors`: Active product colors.
- `GET /api/v1/policies`: Active reusable product policies.

---

### 3.5 Categories & Collections

- `GET /api/v1/categories`: Published categories with product counts and hero images.
- `GET /api/v1/categories/:slug`: Single category details and metadata.
- `GET /api/v1/collections`: Seasonal collections.

---

### 3.6 Bespoke & Interactive Studio

- `GET /api/v1/customization/options`: Returns active configurator options (silhouettes, leathers, colors, linings, hardware).
- `POST /api/v1/customization/commissions`: Submits a customer bespoke dossier (`createCommissionSchema`).

---

### 3.7 Newsletter Subscription & Client Concierge

#### `POST /api/v1/newsletter/subscribe`
- **Controller:** `NewsletterController.subscribeNewsletter`
- **Validation:** `subscribeNewsletterSchema`
- **Body:** `{ "email": "client@example.com", "locale": "en" }`
- **Response `200`:** `{ "success": true, "message": "Thank you for subscribing to the Atelier Valenti newsletter." }`

#### `POST /api/v1/contact`
- **Controller:** `ContactController.submitContact`
- **Rate Limit:** 5 requests per 15 minutes per IP (`contactRateLimiter`).
- **Validation:** `createContactMessageSchema`

---

## 4. Admin Panel API Reference

### 4.1 Authentication & Profile

- `POST /api/v1/admin/auth/login`: Authenticate admin user with JWT and HttpOnly cookies.
- `POST /api/v1/admin/auth/refresh`: Rotate access and refresh tokens.
- `POST /api/v1/admin/auth/logout`: Revoke refresh token and clear cookies.
- `GET /api/v1/admin/auth/me`: Current logged-in user profile.
- `POST /api/v1/admin/auth/change-password`: Change password.

### 4.2 Admin User Management (`super_admin` Only)

- `GET /api/v1/admin/users`: List administrative staff accounts.
- `POST /api/v1/admin/users`: Create staff user (`createAdminUserSchema`).
- `PUT /api/v1/admin/users/:id`: Update staff user (`updateAdminUserSchema`).
- `DELETE /api/v1/admin/users/:id`: Delete staff user account.

### 4.3 Catalogue Management (Products & Reviews)

- `GET /api/v1/admin/products`: List admin products with stock and publish status.
- `POST /api/v1/admin/products`: Create product (`createProductSchema`).
- `GET /api/v1/admin/products/:id`: Get product details.
- `PUT/PATCH /api/v1/admin/products/:id`: Update product.
- `DELETE /api/v1/admin/products/:id`: Delete product.
- `POST /api/v1/admin/products/:id/publish`: Toggle published status.
- `POST /api/v1/admin/products/:id/duplicate`: Duplicate product.
- `POST /api/v1/admin/products/bulk`: Bulk publish/unpublish/delete.
- `PUT /api/v1/admin/products/reorder`: Reorder products.
- `GET /api/v1/admin/reviews`: Reviews moderation queue.
- `PATCH /api/v1/admin/reviews/:id/approve`: Approve/moderate review.
- `DELETE /api/v1/admin/reviews/:id`: Delete review.

### 4.4 Attributes Management (Sizes, Colors, Policies)

- `GET/POST /api/v1/admin/sizes`: Sizes management.
- `GET/PUT/POST:toggle-active/DELETE /api/v1/admin/sizes/:id`
- `GET/POST /api/v1/admin/colors`: Colors management.
- `GET/PUT/POST:toggle-active/DELETE /api/v1/admin/colors/:id`
- `GET/POST /api/v1/admin/policies`: Policies management.
- `GET/PUT/POST:toggle-active/DELETE /api/v1/admin/policies/:id`

### 4.5 Categories & Collections Management

- `GET /api/v1/admin/categories`: Paginated, searchable, filterable, and sortable category management (`page`, `limit` 1–100, `search`, `status`, `isPublished`, `hasProducts`, `sortBy`, `sortOrder`).
- `POST /api/v1/admin/categories`: Create category (`super_admin`, `store_manager`).
- `PUT/DELETE /api/v1/admin/categories/:id`
- `PUT /api/v1/admin/categories/reorder`
- `GET/POST /api/v1/admin/collections`: Collection management.
- `PUT/DELETE /api/v1/admin/collections/:id`

### 4.6 Newsletter Subscribers Management

- `GET /api/v1/admin/subscribers`: List all newsletter subscribers (`NewsletterController.listSubscribers`).

### 4.7 Bespoke Commission Management & Studio Options CRUD

- `GET /api/v1/admin/commissions`: Filter and list customer commissions.
- `GET /api/v1/admin/commissions/:id`: Commission dossier details.
- `PATCH /api/v1/admin/commissions/:id/status`: Update tailoring status.
- `POST /api/v1/admin/commissions/bulk-status`: Bulk status update.
- Studio Options CRUD (Silhouettes, Leathers, Colors, Linings, Hardware):
  - `/api/v1/admin/customization/silhouettes`
  - `/api/v1/admin/customization/leathers`
  - `/api/v1/admin/customization/colors`
  - `/api/v1/admin/customization/linings`
  - `/api/v1/admin/customization/hardware`

### 4.8 Navigation CMS (Menus, Sections, Items, Features — Fully Preserved)

#### Menus Management
- `GET /api/v1/admin/navigation/menus`: List all navigation menus.
- `POST /api/v1/admin/navigation/menus`: Create navigation menu (`createMenuSchema`).
- `GET /api/v1/admin/navigation/menus/:id`: Single menu with complete section, item, and feature tree.
- `PUT /api/v1/admin/navigation/menus/:id`: Update menu metadata.
- `DELETE /api/v1/admin/navigation/menus/:id`: Delete menu.
- `POST /api/v1/admin/navigation/menus/:id/publish`: Publish draft menu to storefront.

#### Sections Management
- `GET /api/v1/admin/navigation/menus/:menuId/sections`: List sections belonging to a menu.
- `POST /api/v1/admin/navigation/menus/:menuId/sections`: Create section.
- `PUT /api/v1/admin/navigation/sections/:id`: Update section.
- `DELETE /api/v1/admin/navigation/sections/:id`: Delete section.
- `PUT /api/v1/admin/navigation/sections/reorder`: Reorder sections.

#### Items Management
- `GET /api/v1/admin/navigation/sections/:sectionId/items`: List items in a section.
- `POST /api/v1/admin/navigation/sections/:sectionId/items`: Create item (supports `CUSTOM_LINK`, `CATEGORY`, `PRODUCT`).
- `PUT /api/v1/admin/navigation/items/:id`: Update item.
- `DELETE /api/v1/admin/navigation/items/:id`: Delete item.
- `PUT /api/v1/admin/navigation/items/reorder`: Reorder items.

#### Features Management
- `GET /api/v1/admin/navigation/menus/:menuId/features`: List promotional cards for menu.
- `POST /api/v1/admin/navigation/menus/:menuId/features`: Create promotional feature card.
- `PUT /api/v1/admin/navigation/features/:id`: Update feature card.
- `DELETE /api/v1/admin/navigation/features/:id`: Delete feature card.
- `PUT /api/v1/admin/navigation/features/reorder`: Reorder feature cards.

### 4.9 Media & File Uploads

- `POST /api/v1/admin/media/upload`: Upload single file to Cloudinary / storage.
- `GET /api/v1/admin/media`: List media library assets.
- `DELETE /api/v1/admin/media/:id`: Delete media asset.

### 4.10 Contact Messages & Concierge Inquiries

- `GET /api/v1/admin/contact-messages`: List client inquiries.
- `GET /api/v1/admin/contact-messages/:id`: Single inquiry with internal notes.
- `PATCH /api/v1/admin/contact-messages/:id`: Update inquiry status / notes.
- `DELETE /api/v1/admin/contact-messages/:id`: Delete inquiry.

---

## 5. Order Management & PayPal Sandbox Payment System

### 5.1 Storefront Public Checkout & Order Tracking

#### 5.1.1 Initiate Guest Checkout Order
- **Route:** `POST /api/v1/orders/checkout`
- **Auth:** Public
- **Description:** Initiates an order with server-computed regional pricing, applies shipping thresholds from `SiteSetting`, locks stock with an atomic inventory reservation, and returns the order details alongside a one-time guest access token.
- **Request Body:**
```json
{
  "customerEmail": "customer@example.com",
  "customerName": "Alessandro Rossi",
  "customerPhone": "+39 02 1234567",
  "market": "GLOBAL",
  "shippingAddress": {
    "firstName": "Alessandro",
    "lastName": "Rossi",
    "street": "Via Montenapoleone 27",
    "city": "Milano",
    "postalCode": "20121",
    "country": "Italy"
  },
  "items": [
    {
      "productId": "11111111-1111-1111-1111-111111111111",
      "variantId": "22222222-2222-2222-2222-222222222222",
      "quantity": 1
    }
  ]
}
```
- **Response (`HTTP 201 Created`):**
```json
{
  "success": true,
  "message": "Order initiated successfully. Please proceed with payment.",
  "data": {
    "order": {
      "id": "33333333-3333-3333-3333-333333333333",
      "orderNumber": "AVM-20261128-4821",
      "customerEmail": "customer@example.com",
      "customerName": "Alessandro Rossi",
      "market": "GLOBAL",
      "currency": "EUR",
      "subtotal": 349.00,
      "shippingAmount": 0.00,
      "taxAmount": 0.00,
      "discountAmount": 0.00,
      "totalAmount": 349.00,
      "orderStatus": "PENDING",
      "paymentStatus": "PENDING"
    },
    "accessToken": "a9f8e7d6c5b4...<64-character-hex-token>"
  }
}
```

#### 5.1.2 Guest Order Status Lookup
- **Route:** `GET /api/v1/orders/:orderNumber/status`
- **Auth:** Public (Requires token via `x-order-token` header or `?token=` query param)
- **Description:** Securely looks up an order using SHA-256 hash comparison. Sensitive tokens and hashes are excluded from the response.
- **Response (`HTTP 200 OK`):**
```json
{
  "success": true,
  "message": "Order status retrieved successfully.",
  "data": {
    "id": "33333333-3333-3333-3333-333333333333",
    "orderNumber": "AVM-20261128-4821",
    "orderStatus": "CONFIRMED",
    "paymentStatus": "PAID",
    "totalAmount": 349.00,
    "currency": "EUR",
    "items": [...],
    "payments": [...]
  }
}
```

### 5.2 PayPal Payment Integration & Webhook Handling

#### 5.2.1 Create PayPal Payment Session
- **Route:** `POST /api/v1/payments/paypal/create-order`
- **Auth:** Public
- **Description:** Generates a PayPal Orders v2 session with `intent: 'CAPTURE'`. Verifies currency and strictly rejects `PKR` with `ERR_PAYPAL_UNSUPPORTED_CURRENCY`.
- **Request Body:**
```json
{
  "orderId": "33333333-3333-3333-3333-333333333333"
}
```
- **Response (`HTTP 200 OK`):**
```json
{
  "success": true,
  "message": "PayPal payment session initiated successfully.",
  "data": {
    "paypalOrderId": "9AB12345CD67890EF",
    "paymentId": "44444444-4444-4444-4444-444444444444",
    "approvalUrl": "https://www.sandbox.paypal.com/checkoutnow?token=9AB12345CD67890EF"
  }
}
```

#### 5.2.2 Server-Side Capture of PayPal Payment
- **Route:** `POST /api/v1/payments/paypal/capture-order`
- **Auth:** Public
- **Description:** Authoritative server-side capture of approved PayPal payments. Idempotent: safe against duplicate requests. Atomically marks Payment `PAID`, Order `CONFIRMED`, and consumes inventory reservations.
- **Request Body:**
```json
{
  "paypalOrderId": "9AB12345CD67890EF"
}
```
- **Response (`HTTP 200 OK`):**
```json
{
  "success": true,
  "message": "Payment captured and order confirmed successfully.",
  "data": {
    "payment": {
      "id": "44444444-4444-4444-4444-444444444444",
      "provider": "PAYPAL",
      "providerCaptureId": "CAP-123456789",
      "paymentStatus": "PAID"
    },
    "order": {
      "id": "33333333-3333-3333-3333-333333333333",
      "orderStatus": "CONFIRMED",
      "paymentStatus": "PAID"
    }
  }
}
```

#### 5.2.3 PayPal Webhook Receiver
- **Route:** `POST /api/v1/payments/paypal/webhook`
- **Auth:** Public with cryptographic signature verification (fails closed in production if unconfigured)
- **Description:** Processes asynchronous notifications (`PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.DENIED`). Ignores unverified frontend assertions (`CHECKOUT.ORDER.APPROVED` is logged only without marking orders paid) and protects against duplicate or out-of-order deliveries.

### 5.3 Admin Order Management Endpoints

- `GET /api/v1/admin/orders`: List orders with pagination, search, status, and market filters (`ROLES.SUPER_ADMIN`, `STORE_MANAGER`, `CONCIERGE`).
- `GET /api/v1/admin/orders/:id`: Full order inspection with items, payments, status history, and inventory holds (`ROLES.SUPER_ADMIN`, `STORE_MANAGER`, `CONCIERGE`).
- `PATCH /api/v1/admin/orders/:id/status`: Update order lifecycle status with audit notes (`ROLES.SUPER_ADMIN`, `STORE_MANAGER`).

