# Atelier Valenti Milano — Backend Architecture & System Design

**Project:** `leathermart-server`  
**Brand:** Atelier Valenti Milano (AVM)  
**Stack:** Node.js (ES Modules), Express.js 4, Prisma ORM 6, Supabase PostgreSQL, Supabase Storage  
**Runtime:** Node.js 20+ / Vercel Serverless Function (Amazon Linux 2023)

---

## 1. High-Level Architecture Overview

Atelier Valenti Milano is a luxury e-commerce and bespoke tailoring backend REST API. It is structured around a classic **Controller-Service-Repository/ORM layered architecture**:

```
[ Client Applications ]
  │  ├── Storefront Frontend (Next.js / React)
  │  └── Admin Panel (Next.js / Vite)
  ▼
[ Ingress & HTTP Infrastructure ]
  │  ├── Helmet (Security Headers & COOP/CORP policies)
  │  ├── CORS (Configurable whitelist + wildcard .vercel.app)
  │  ├── Rate Limiters (Global /api, strict /auth, contact limiter)
  │  ├── Compression (gzip/deflate)
  │  ├── Cookie Parser (HttpOnly JWT delivery)
  │  └── Body Parsers (express.json, express.urlencoded with 10MB limits)
  ▼
[ Express Routing Layer ]
  │  ├── /api/v1/admin/*  ──►  Admin Authentication & RBAC Middleware
  │  └── /api/v1/*        ──►  Public Catalogue, CMS, Bespoke & Interactions
  ▼
[ Request Validation Layer ]
  │  └── Zod 3 Schemas (Body, Query Params, Path Params validation)
  ▼
[ Controllers Layer (src/controllers/*) ]
  │  └── Request/Response orchestration, status codes, ApiResponse envelope
  ▼
[ Services Layer (src/services/*) ]
  │  ├── Business logic & workflows
  │  ├── Multi-market currency resolution (PricingService)
  │  ├── In-Memory Caching (L1 Mapped PDP cache, L2 Raw Product cache)
  │  ├── Storage Service (Supabase Storage + Local disk fallback)
  │  └── Transaction orchestration
  ▼
[ Data Access Layer (Prisma ORM & PostgreSQL) ]
  │  ├── Prisma Client Singleton (@prisma/client with PgBouncer transaction pooler)
  │  ├── High-performance raw SQL queries with JSON aggregation (PDP optimization)
  │  └── Supabase PostgreSQL (Normalized relational tables, UUID primary keys)
  ▼
[ Response & Serialization Layer ]
  │  └── ApiResponse.js + BigInt/Decimal safe serialization (serializeBigInt)
```

---

## 2. Directory & File Inventory

The codebase follows a modular layout under `src/`, with clear separation between routing, controllers, services, database abstractions, utilities, and validation schemas:

```
leathermart-server/
├── api/
│   └── index.js                         # Vercel serverless entrypoint exporting Express app
├── docs/                                # Technical specifications, migrations & architecture docs
│   └── backend/                         # Comprehensive backend documentation suite
├── prisma/
│   ├── migrations/                      # Versioned SQL migration files
│   │   ├── 20261020113543_init/
│   │   ├── 20261021083029_add_sizes_colors_regional_pricing_policies/
│   │   ├── 20261021115100_add_product_level_is_in_stock/
│   │   ├── 20261021140000_add_contact_messages/
│   │   ├── 20261022162000_add_platform_branding_fields/
│   │   └── 20261117143000_add_navigation_cms_models/
│   └── schema.prisma                    # Complete Prisma Schema with 22 models & enums
├── src/
│   ├── app.js                           # Express application assembly & global middlewares
│   ├── server.js                        # HTTP listener entrypoint with graceful shutdown
│   ├── config/
│   │   ├── constants.js                 # Roles, statuses, genders, styles, sort keys, HTTP codes
│   │   ├── env.js                       # Environment validation, DB target routing, safe host parser
│   │   └── supabase.js                  # Supabase client singleton for storage & direct operations
│   ├── controllers/
│   │   ├── auth.controller.js           # Admin login, refresh, logout, profile, user management
│   │   ├── category.controller.js       # Categories & collections CRUD, reordering
│   │   ├── color.controller.js          # Product colors taxonomy CRUD & toggle
│   │   ├── commission.controller.js     # Bespoke configurator options & commission pipeline
│   │   ├── contact.controller.js        # Contact concierge submission & inquiry management
│   │   ├── media.controller.js          # File dropzone, asset listing, deletion
│   │   ├── navigation.controller.js     # Mega menu, granular navigation menus, sections, items
│   │   ├── newsletter.controller.js     # Customer gazette subscription & subscriber listing
│   │   ├── policy.controller.js         # Reusable garment policies CRUD & toggle
│   │   ├── product.controller.js        # Products CRUD, duplicate, bulk, reviews, reorder
│   │   ├── settings.controller.js       # Site branding, announcement, shipping, footer, SEO
│   │   └── size.controller.js           # Product sizes taxonomy CRUD & toggle
│   ├── lib/
│   │   └── prisma.js                    # Global Prisma client singleton & connection health check
│   ├── middlewares/
│   │   ├── auth.js                      # JWT authenticate & RBAC authorize middlewares
│   │   ├── errorHandler.js              # Centralized error handler with Prisma & Zod mapping
│   │   ├── rateLimiter.js               # Global /api, strict /auth, and /contact rate limiters
│   │   ├── upload.js                    # Multer memory storage & MIME validation middleware
│   │   └── validate.js                  # Generic Zod request validation middleware
│   ├── routes/
│   │   ├── admin.routes.js              # All authenticated /api/v1/admin routes
│   │   ├── index.js                     # Root router mounting /v1/admin, /v1, and /health
│   │   └── public.routes.js             # Public catalogue, CMS, bespoke, contact, and settings routes
│   ├── services/
│   │   ├── auth.service.js              # User authentication, token rotation, bootstrap admin
│   │   ├── category.service.js          # Category & collection hierarchy resolution
│   │   ├── color.service.js             # Color management & assignment resolution
│   │   ├── commission.service.js        # Bespoke dossier numbering & options management
│   │   ├── contact.service.js           # Contact message persistence & email notification dispatch
│   │   ├── email.service.js             # Simulated/SMTP transactional email notification service
│   │   ├── media.service.js             # Media asset database records & Supabase storage upload
│   │   ├── navigation.service.js        # Dynamic relational navigation CMS with legacy fallback
│   │   ├── newsletter.service.js        # Customer email gazette subscription persistence
│   │   ├── policy.service.js            # Policy management & assignment resolution
│   │   ├── pricing.service.js           # Multi-market pricing resolution (PKR, EUR, Global fallback)
│   │   ├── product.service.js           # Product catalogue queries, raw SQL PDP, 2-tier caching
│   │   ├── settings.service.js          # Singleton site settings, footer, branding & SEO metadata
│   │   ├── size.service.js              # Size management & assignment resolution
│   │   └── storage.service.js           # File upload & deletion abstraction (Supabase / Local)
│   ├── utils/
│   │   ├── apiResponse.js               # Standardized API response envelopes & BigInt serializer
│   │   ├── logger.js                    # Sanitized structured logging (credentials masked)
│   │   ├── mapper.js                    # CamelCase/snake_case mapping & product data transformer
│   │   └── slugify.js                   # URL slugification utility
│   └── validators/
│       ├── auth.validator.js            # Login, password change, admin user Zod schemas
│       ├── category.validator.js        # Category & collection Zod schemas
│       ├── color.validator.js           # Color taxonomy Zod schemas
│       ├── commission.validator.js      # Commission submission & status update Zod schemas
│       ├── contact.validator.js         # Contact message Zod schemas
│       ├── navigation.validator.js      # Navigation menu, section, item, feature Zod schemas
│       ├── newsletter.validator.js      # Newsletter subscription Zod schemas
│       ├── policy.validator.js          # Policy taxonomy Zod schemas
│       ├── product.validator.js         # Product creation, update, filter, review Zod schemas
│       ├── settings.validator.js        # Branding, settings, footer, search keyword Zod schemas
│       └── size.validator.js            # Size taxonomy Zod schemas
├── tests/                               # Vitest integration test suites
├── vercel.json                          # Vercel deployment configuration with Tokyo (hnd1) region
├── package.json                         # Dependencies, scripts, and package metadata
└── README.md                            # High-level getting started guide
```

---

## 3. Entry Points & Initialization Lifecycle

### A. Local / Docker Entry Point (`src/server.js`)
When running `npm run dev` or `npm start`:
1. `src/server.js` imports `dotenv/config` and loads environment configuration from `src/config/env.js`.
2. It executes `checkPrismaConnection()` to verify database reachability and prints masked connection status.
3. Express binds to `PORT` (default `5000`) and begins listening for incoming HTTP connections.
4. It attaches process signal listeners for `SIGTERM` and `SIGINT` to gracefully shut down the HTTP server within a 10-second timeout window.

### B. Vercel Serverless Entry Point (`api/index.js`)
When running in Vercel's serverless environment:
1. Vercel uses `vercel.json` rewrites (`/(.*)` ➔ `/api/index.js`).
2. `api/index.js` imports `src/app.js` and exports the configured Express `app` as default.
3. Vercel's Node.js runtime wraps the Express app in a serverless function handler.
4. Database connections are preserved across warm lambda invocations via `globalThis.prisma`.

---

## 4. Detailed Request Lifecycle

Every HTTP request follows a deterministic 8-stage pipeline:

```
[ HTTP Request ]
       │
       ▼
1. Security & Hygiene Middlewares
   - helmet(): Injects CSP, XSS-Filter, Frameguard, and Cross-Origin Resource Policy.
   - cors(corsOptions): Validates Origin header against whitelist (frontend, admin, *.vercel.app).
   - compression(): Gzip/Deflate compression on responses > 1KB.
   - cookieParser(): Parses Cookie header into req.cookies.
   - express.json() & express.urlencoded(): Parses JSON/Form data with 10MB limit.
   - morgan(): Structured access logging in development.
       │
       ▼
2. Rate Limiting Middlewares
   - /api/* ──► Global limiter (300 requests / 15 minutes)
   - /api/v1/admin/auth/login ──► Strict auth limiter (10 requests / 15 minutes)
   - /api/v1/contact ──► Contact inquiry limiter (5 submissions / hour)
       │
       ▼
3. Routing & Route Matching (src/routes/index.js)
   - Route path resolution:
       • /api/v1/admin/* and /api/admin/* ──► admin.routes.js
       • /api/v1/* and /api/* ──► public.routes.js
       • /api/health ──► Health Check Handler
       │
       ▼
4. Authentication & RBAC (Admin routes only)
   - authenticate: Extracts Bearer token from Authorization header or req.cookies.token.
   - Verifies JWT with env.JWT_SECRET.
   - Queries admin_users by decoded.id. Verifies admin.isActive === true.
   - Attaches req.admin payload.
   - authorize(...allowedRoles): Verifies role hierarchy (SUPER_ADMIN bypasses all checks).
       │
       ▼
5. Request Body / Query Validation (src/middlewares/validate.js)
   - Passes req.body, req.query, or req.params to target Zod schema.
   - On validation error: Halts request and passes structured error to errorHandler (HTTP 422).
   - On success: Replaces validated data with parsed & stripped output.
       │
       ▼
6. Controller Execution (src/controllers/*)
   - Extracts validated parameters from req.
   - Calls corresponding Service method.
   - Wraps returned payload in ApiResponse.success(res, { data, message, pagination }).
       │
       ▼
7. Service & Database Execution (src/services/*)
   - Executes business domain logic.
   - Two-tier caching evaluation (L1 mapped PDP cache / L2 raw product cache).
   - Queries PostgreSQL via Prisma Client or single-roundtrip parallel raw SQL.
   - PricingService computes market-specific currency and fallback pricing.
       │
       ▼
8. Serialization & Error Handling
   - serializeBigInt(): Deeply traverses payload to convert BigInts (e.g. file sizes) to strings and safely format Prisma Decimal types.
   - Centralized errorHandler (src/middlewares/errorHandler.js) catches all thrown exceptions, maps Prisma codes (P2002, P2025, P1001), and emits uniform JSON error envelopes.
```

---

## 5. Middleware Layer Architecture

### A. Authentication & RBAC (`src/middlewares/auth.js`)
- `authenticate(req, res, next)`:
  - Supports dual token delivery: `Authorization: Bearer <token>` header or `req.cookies.token` / `req.cookies.accessToken`.
  - Rejects missing tokens with `ERR_UNAUTHORIZED` (401).
  - Handles expired tokens specifically with `ERR_TOKEN_EXPIRED` (401), prompting the client to use refresh token rotation.
  - Verifies user status against database; deactivated admins receive `ERR_FORBIDDEN` (403).
- `authorize(...allowedRoles)`:
  - Role-based gatekeeper.
  - `ROLES.SUPER_ADMIN` has absolute bypass privileges (`*`).
  - Unauthorized roles receive `ERR_FORBIDDEN` (403).

### B. Request Validation (`src/middlewares/validate.js`)
- Factory function `validate(schema, source = 'body')`.
- Sources supported: `'body'`, `'query'`, `'params'`.
- Replaces incoming payload with Zod's parsed and type-coerced output (`req[source] = result.data`).
- Returns standardized error envelope on failure:
  ```json
  {
    "success": false,
    "message": "Validation failed: 2 error(s) found",
    "errorCode": "ERR_VALIDATION_ERROR",
    "statusCode": 422,
    "errors": [
      { "field": "email", "message": "Valid email address is required" }
    ]
  }
  ```

### C. File Upload (`src/middlewares/upload.js`)
- Powered by `multer`.
- Storage: In-memory buffer (`multer.memoryStorage()`) to allow direct streaming to Supabase Storage without writing temporary files to serverless disks.
- Allowed MIME types: `image/jpeg`, `image/jpg`, `image/png`, `image/webp`, `image/gif`, `image/svg+xml`.
- Max file size: Configured via `MAX_FILE_SIZE_MB` (default `10MB`).

### D. Centralized Error Handler (`src/middlewares/errorHandler.js`)
Maps low-level exceptions into clean, client-safe error payloads:
- **Zod Validation Errors:** Returns HTTP 422 with structured field error array.
- **Prisma P2002 (Unique Constraint Violation):** Returns HTTP 409 `ERR_CONFLICT` (e.g. duplicate SKU or slug).
- **Prisma P2003 (Foreign Key Violation):** Returns HTTP 409 `ERR_FOREIGN_KEY_VIOLATION` (e.g. preventing deletion of category with active products).
- **Prisma P2025 (Record Not Found):** Returns HTTP 404 `CATEGORY_NOT_FOUND` / `RECORD_NOT_FOUND`.
- **Prisma P1001 / Initialization Error:** Returns HTTP 503 `ERR_DATABASE_UNAVAILABLE`.
- **Prisma P2023 (Invalid UUID syntax):** Returns HTTP 400 `ERR_INVALID_ID`.
- **Multer Limit Errors:** Returns HTTP 400 `ERR_UPLOAD_FAILED`.

---

## 6. Services & Business Domain Layer

| Service Name | Primary Responsibilities | Data Dependencies |
| :--- | :--- | :--- |
| **`AuthService`** | Password hashing (bcrypt, salt 10), JWT access/refresh token generation, refresh token rotation, super-admin bootstrapping, profile updates. | `admin_users`, `refresh_tokens` |
| **`ProductService`** | Catalogue filtering, attribute facets, text search, high-performance PDP with parallel SQL & two-tier caching, product cloning, reordering, reviews moderation. | `products`, `product_images`, `product_variants`, `product_reviews`, `product_prices`, `product_sizes`, `product_colors`, `product_policies` |
| **`PricingService`** | Multi-market price calculation. Resolves regional pricing (`PKR` for Pakistan, `EUR` for Italy/Europe) with fallback to `GLOBAL`. Formats currency symbols. | `product_prices`, `products` |
| **`CategoryService`** | Category and collection management, slug normalization, category hierarchy, category deletion protection. | `categories`, `collections`, `products` |
| **`NewsletterService`** | Customer newsletter subscription registration, deduplication, and subscriber listing. | `newsletter_subscribers` |
| **`CommissionService`**| Bespoke atelier configurator options (silhouettes, leathers, colors, linings, hardware), dossier code generation (`AV-2026-Cxxx`), status transitions. | `custom_silhouettes`, `custom_leathers`, `custom_colors`, `custom_linings`, `custom_hardware`, `custom_commissions` |
| **`NavigationService`**| Dynamic Relational Navigation CMS (menus, sections, items, features), legacy schema capability detection (`checkCmsSchemaSupport`), draft/publish workflows. | `navigation_menus`, `navigation_sections`, `navigation_items`, `navigation_features` |
| **`SettingsService`** | Global singleton platform settings, branding logos, announcement bar, shipping rules, footer configuration, dynamic SEO metadata generation. | `site_settings` |
| **`ContactService`** | Client contact form inquiry persistence, inquiry status workflow, admin notes, email notification dispatch. | `contact_messages` |
| **`EmailService`** | Notification formatting and transactional dispatch for contact inquiries and bespoke commissions. | External SMTP / Notification transport |
| **`StorageService`** | Supabase Storage bucket abstraction, CDN URL resolution, file deletion. | Supabase Storage API (`media` bucket) |
| **`MediaService`** | Media asset management, metadata extraction, dropzone asset uploads. | `media_assets`, Supabase Storage |

---

## 7. Performance Optimizations & Caching Architecture

### Product Details Page (PDP) Two-Tier Cache:
In [`src/services/product.service.js`](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/src/services/product.service.js):
- **Tier 1 (L1 Mapped Cache):** Keyed by `${slug}:${market}:${isPublic ? 'pub' : 'admin'}`. Cache hits return formatted storefront data in **< 0.05 ms**.
- **Tier 2 (L2 Raw Cache):** Keyed by `${slug}`. Stores raw database records. When a customer toggles currency or market (`market=PK` ➔ `market=IT`), the raw data is reused and re-mapped with zero database round trips in **< 2 ms**.
- **Single-Roundtrip SQL Aggregation:** Consolidates 25 sequential Prisma relation queries into **1 single roundtrip** using PostgreSQL `json_agg` subqueries executed concurrently with `Promise.all([fetchProductRaw(...), fetchRelatedProductsRaw(...)])`.
- **Targeted Cache Invalidation:** Mutation methods (`createProduct`, `updateProduct`, `deleteProduct`, `bulkAction`, `reorderProducts`, `moderateReview`) invalidate specific slug entries and flush dependent caches automatically.
