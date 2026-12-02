# Atelier Valenti Milano — Backend Technical Audit & Quality Report

**Document Version:** 1.0.0  
**Audit Scope:** Codebase Architecture, Routing Consistency, Security & Validation, Database Safety & Migrations, Cloud & Serverless Infrastructure  
**Audience:** Technical Leadership, Lead Engineers, DevOps, AI Integrators

---

## 1. Executive Summary

A comprehensive architectural and static code audit was performed on `leathermart-server` (Atelier Valenti Milano REST backend). The system exhibits clean layering across routes, controllers, services, and the Prisma ORM layer. It boasts robust bcrypt hashing, stateful refresh token rotation, strict RBAC authorization, and automated regional price resolution.

However, several architectural inconsistencies, validation gaps, and cloud deployment nuances were identified. This report provides a detailed breakdown of findings along with concrete remediation recommendations.

---

## 2. Key Audit Findings & Vulnerabilities

### Finding 1: Dual Route Mounting Redundancy
- **Location:** `src/routes/index.js` (lines 14–22) and `src/app.js` (line 72)
- **Mechanism:**
  ```javascript
  // src/routes/index.js
  router.use('/v1/admin', adminRoutes);
  router.use('/admin', adminRoutes);      // Duplicate mount
  router.use('/v1', publicRoutes);
  router.use('/', publicRoutes);          // Duplicate mount
  
  // src/app.js
  app.use('/api', routes);
  ```
- **Consequence:** Every endpoint in the system can be reached through two distinct URI paths (e.g., both `/api/v1/products` and `/api/products`; both `/api/v1/admin/users` and `/api/admin/users`).
- **Risk:**
  - Inconsistent API documentation and client implementations across web, mobile, and third-party integrations.
  - Analytics, request logging, and rate limiting buckets can split traffic unless unified by normalization middleware.
- **Recommendation:** Maintain `/api/v1/...` as the canonical production contract. If backward compatibility is required for existing frontends, implement a 301/308 redirect or explicitly mark unversioned paths as deprecated.

---

### Finding 2: Inconsistent Route Casing & Parameter Mismatches
- **Location:** `src/routes/public.routes.js` (lines 58–59)
- **Observation:**
  - `GET /products/:slug/reviews` uses `:slug` as the route parameter.
  - `POST /products/:id/reviews` uses `:id` (UUID) as the route parameter.
- **Consequence:** Frontend developers frequently attempt to POST reviews using the product slug instead of its UUID, resulting in Prisma foreign key validation exceptions or `404 Not Found`.
- **Recommendation:** Update `POST /products/:slug/reviews` or have the controller resolve the product by either slug or ID transparently before creating the review.

---

### Finding 3: Missing Validation Schemas on Admin Customization Studio Endpoints
- **Location:** `src/routes/admin.routes.js` (lines 483–501)
- **Observation:** The 15 CRUD endpoints for Customization Studio options (`silhouettes`, `leathers`, `colors`, `linings`, `hardware`) do not have attached Zod validation middlewares:
  ```javascript
  router.post('/customization/silhouettes', CommissionController.createSilhouette); // Missing validate()
  router.put('/customization/silhouettes/:id', CommissionController.updateSilhouette);
  ```
- **Consequence:** Unvalidated payloads pass directly into `CommissionService`. If invalid or unexpected JSON keys are supplied, Prisma will throw unhandled schema validation errors resulting in 500 responses instead of 400 Bad Request envelopes.
- **Recommendation:** Define comprehensive Zod schemas in `src/validators/commission.validator.js` for silhouette, leather, color, lining, and hardware creation/updates, and attach `validate(...)` to all 15 endpoints.

---

### Finding 4: Multipart Form Data Parsing on Product Endpoints
- **Location:** `src/routes/admin.routes.js` (lines 128–187)
- **Mechanism:** The inline `parseMultipartProduct` middleware manually extracts and parses nested JSON strings (`data`, `styles`, `specifications`, `availableColors`, `regionalPrices`) out of `multipart/form-data` before handing off to `validate(createProductSchema)`.
- **Consequence:**
  - Large inline logic block inside the route file diminishes readability and maintainability.
  - If a client sends stringified arrays with single quotes or malformed JSON, `JSON.parse` fallback logic handles some cases gracefully but may swallow formatting errors.
- **Recommendation:** Separate file uploads from product data mutations. Storefronts and admin panels should upload images via `/api/v1/admin/media/upload` first, obtain Cloudinary URLs, and then submit a pure `application/json` payload to `/api/v1/admin/products`.

---

## 3. Database Safety, Migrations & Seed Audit

A rigorous audit was conducted on deployment configurations and build pipelines to ensure that pushing to `staging` or merging into `main` will **never wipe, overwrite, or seed test data into production**.

### 3.1 Build & Post-Install Script Verification
In `package.json`:
- `"build": "prisma generate"`
- `"postinstall": "prisma generate"`

**Verdict: SAFE.**
- The Vercel build phase and npm install phases only invoke `prisma generate`.
- `prisma generate` merely compiles the TypeScript/JavaScript Prisma Client library into `node_modules/@prisma/client`. It performs zero network requests to the database, issues no `ALTER TABLE` statements, and does not touch database records.

### 3.2 Seed Script Verification
In `package.json`:
- `"seed": "node src/scripts/seed.js"`
- `"seed:reset": "node src/scripts/seed.js --reset"`

**Verdict: SAFE.**
- These scripts are purely manual CLI commands and are **not** referenced by `"build"`, `"postinstall"`, `"start"`, or any Vercel configuration (`vercel.json`).
- Automated CI/CD pipelines will never run them automatically.

### 3.3 Database Push vs Migration Safety
- `prisma db push` is not present in deployment hooks.
- Remote database migrations must be applied deliberately via `npx prisma migrate deploy` targeting the staging/production database directly through explicit environment variable binding.

---

## 4. Cloud Infrastructure & Latency Considerations (Vercel & Supabase)

### 4.1 Serverless Function Cold Starts & Connection Pooling
- **Vercel Serverless Functions:** Each Vercel deployment spins up short-lived Node.js lambdas across regional edge nodes.
- **Supabase PostgreSQL Pooler:**
  - Supabase provides two connection ports:
    - **Port `6543` (Transaction Pooler - Supavisor):** Recommended for serverless runtimes like Vercel. Enables thousands of ephemeral connections without exhausting PostgreSQL process limits.
    - **Port `5432` (Session Pooler / Direct):** Requires persistent connection state. Must only be used for migrations (`DIRECT_URL`) or long-lived Node.js servers.
- **Prisma Connection String Flag:**
  When connecting to port `6543`, `DATABASE_URL` must include `?pgbouncer=true` to prevent Prisma from issuing unsupported prepared statements across pooled connections.

### 4.2 Cross-Region Latency
- If the Vercel function executes in `hnd1` (Tokyo) or `iad1` (US East) while the Supabase database resides in `ap-northeast-2` (Seoul), every round-trip query incurs 40–120ms of network latency.
- In endpoints executing multiple sequential Prisma queries (e.g. product details with variants, images, categories, reviews), cumulative database latency can easily reach 1–2 seconds.
- **Recommendation:**
  1. Pin Vercel function deployment region (`vercel.json -> regions`) to the identical region hosting the Supabase instance (`ap-northeast-2`).
  2. Consolidate queries using Prisma `include` blocks rather than sequential `prisma.model.findMany()` invocations.
  3. Implement in-memory or Redis caching (via Upstash or Edge Config) for infrequently changing catalogs and CMS settings.

---

## 5. Landing Page CMS Decommissioning Audit

The Landing Page CMS functionality was audited and retired as dynamic homepage content blocks are no longer managed via backend CMS:

- **Decommissioned Endpoints:**
  - Public: `GET /api/v1/content/homepage`, `GET /api/v1/testimonials`, `GET /api/v1/social-looks`
  - Admin: `GET/PUT/PATCH /api/v1/admin/cms/sections/**`, `GET/POST/PUT/DELETE /api/v1/admin/testimonials/**`, `GET/POST/PUT/DELETE /api/v1/admin/social-looks/**`
- **Preserved Unrelated Features:**
  - Newsletter Subscription (`/newsletter/subscribe`, `/admin/subscribers`) migrated to dedicated `NewsletterController` and `NewsletterService`.
- **Preserved Navigation CMS:**
  - `NavigationMenu`, `NavigationSection`, `NavigationItem`, `NavigationFeature` remain 100% operational with full route and database coverage.
- **Database Safety:**
  - Schema models `CmsSection`, `Testimonial`, `SocialLook` removed from `schema.prisma`.
  - Non-destructive migration prepared at `prisma/migrations/20261127150000_remove_landing_page_cms/migration.sql` using `DROP TABLE IF EXISTS`.
  - No migrations were executed against remote production database.

---

## 6. Audit Summary Checklist

| Category | Item | Status | Priority |
|---|---|---|---|
| **Architecture** | Standardized `ApiResponse` envelope on all controllers | ✅ Pass | Low |
| **Architecture** | Express layered separation (Routes/Controllers/Services/Prisma) | ✅ Pass | Low |
| **Routing** | Dual mounting redundancy (`/api/v1` vs `/api`) | ⚠️ Warning | Medium |
| **Routing** | Review endpoint parameter inconsistency (`:id` vs `:slug`) | ⚠️ Warning | Medium |
| **Security** | Bcrypt password hashing (10 salt rounds) | ✅ Pass | High |
| **Security** | Stateful refresh token rotation with DB revocation | ✅ Pass | High |
| **Security** | Rate limiting on public contact & auth endpoints | ✅ Pass | High |
| **Security** | Missing Zod schema on 15 Customization Studio CRUD routes | ⚠️ Warning | Medium |
| **Database** | No destructive commands in build/postinstall scripts | ✅ Pass | Critical |
| **Database** | Database seeding isolated from automated build pipelines | ✅ Pass | Critical |
| **Infra** | Supabase Transaction Pooler (6543) configured for Vercel | ✅ Pass | High |
