# Atelier Valenti Milano — Backend Documentation Master Index

**Document Suite Version:** 1.0.0  
**Project:** `leathermart-server` (Atelier Valenti Milano REST API)  
**Primary Stack:** Express.js (ESM), Prisma ORM 6, Supabase PostgreSQL, JWT, Zod  
**Target Audience:** Software Engineers, Frontend Developers, Mobile Engineers, AI Assistants (ChatGPT, Claude, Cursor)

---

## 1. Documentation Suite Overview

This documentation suite serves as the single source of truth for the Atelier Valenti Milano backend architecture, database models, RESTful APIs, security protocols, and client integration standards.

It is organized into six specialized, cross-referenced documents located in `docs/backend/`:

```
docs/backend/
├── BACKEND_DOCUMENTATION_INDEX.md       <-- You are here (Master Directory & AI Navigation)
├── BACKEND_ARCHITECTURE.md              <-- Project anatomy, layered design & request lifecycle
├── DATABASE_SCHEMA.md                   <-- 22 Prisma models, Mermaid ERD, enums & relations
├── BACKEND_API_REFERENCE.md             <-- Exhaustive inventory of all Public & Admin endpoints
├── AUTHENTICATION_AND_PERMISSIONS.md    <-- JWT tokens, cookies, bcrypt, bootstrap & RBAC matrix
├── FRONTEND_INTEGRATION_GUIDE.md        <-- Axios clients, silent refresh, market headers, uploads
└── BACKEND_AUDIT_REPORT.md              <-- Architecture audit, safety verification & infra notes
```

---

## 2. Document Map & Detailed Summaries

### [1. Backend Architecture (`BACKEND_ARCHITECTURE.md`)](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/BACKEND_ARCHITECTURE.md)
- **Core Topics:**
  - Complete filesystem anatomy and module organization.
  - End-to-end request/response lifecycle diagram.
  - Middleware pipeline: Security (`helmet`, `cors`), Performance (`compression`), Logging (`morgan`), Validation (`validate` with Zod), and Centralized Error Handling (`errorHandler`).
  - Layered pattern: Routes -> Middlewares -> Controllers -> Services -> Prisma ORM -> PostgreSQL.
  - Regional market price resolution engine (`PricingService`).

### [2. Database Schema & Models (`DATABASE_SCHEMA.md`)](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/DATABASE_SCHEMA.md)
- **Core Topics:**
  - Complete Mermaid Entity-Relationship Diagram (ERD).
  - Exhaustive specification of all 19 active database models:
    - Identity & Staff: `AdminUser`, `RefreshToken`
    - Products & Catalogue: `Product`, `ProductVariant`, `ProductImage`, `ProductReview`, `ProductSize`, `ProductColor`, `ProductPolicy`, `ProductPrice`
    - Taxonomy: `Category`, `Collection`
    - Newsletter & Marketing: `NewsletterSubscriber`
    - Bespoke Studio & Commissions: `CustomCommission`, `CustomSilhouette`, `CustomLeather`, `CustomColor`, `CustomLining`, `CustomHardware`
    - Navigation CMS: `NavigationMenu`, `NavigationSection`, `NavigationItem`, `NavigationFeature`
    - Global Settings: `SiteSetting`
  - All foreign key relationships, cascade delete behaviors, composite indexes, and database-level business constraints.

### [3. Backend API Reference (`BACKEND_API_REFERENCE.md`)](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/BACKEND_API_REFERENCE.md)
- **Core Topics:**
  - Base URL conventions (`/api/v1` and unversioned `/api`).
  - Standard `ApiResponse` uniform envelope and error codes.
  - **Public Storefront Endpoints:**
    - Navigation (`/navigation/mega-menu`, `/content/navigation`) [Navigation CMS Preserved]
    - Global Settings & Branding (`/settings/branding`, `/settings/footer`, `/settings/announcement`, `/settings/shipping`, `/seo/metadata`)
    - Products Catalogue (`/products`, `/products/facets`, `/products/search`, `/products/:slug`, `/products/:slug/reviews`, `/products/:id/reviews`, `/products/:slug/related`)
    - Attributes (`/sizes`, `/colors`, `/policies`, `/categories`, `/collections`)
    - Bespoke Studio (`/customization/options`, `/customization/commissions`)
    - Newsletter Subscription (`/newsletter/subscribe`) & Contact Concierge (`/contact`)
  - **Admin Panel Endpoints:**
    - Authentication (`/admin/auth/login`, `/refresh`, `/logout`, `/me`, `/change-password`, `/users`)
    - Products & Reviews Management (`/admin/products`, `/admin/reviews`)
    - Attributes CRUD (`/admin/sizes`, `/admin/colors`, `/admin/policies`)
    - Categories & Collections CRUD (`/admin/categories`, `/admin/collections`)
    - Newsletter Subscribers Management (`/admin/subscribers`)
    - Bespoke Dossiers & Configurator Studio Options CRUD (15 endpoints under `/admin/customization/*`)
    - Navigation CMS Tree Management (`/admin/navigation/menus`, `/sections`, `/items`, `/features`, `/publish`) [Navigation CMS Preserved]
    - Media Dropzone (`/admin/media/upload`, `/admin/media`)
    - Client Inquiries (`/admin/contact-messages`)

### [4. Authentication & Permissions (`AUTHENTICATION_AND_PERMISSIONS.md`)](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/AUTHENTICATION_AND_PERMISSIONS.md)
- **Core Topics:**
  - Dual token delivery (JSON body + HttpOnly secure cookies).
  - Stateless Access Token + Stateful Database Refresh Token with rotation.
  - Role definitions: `super_admin`, `store_manager`, `content_editor`, `concierge`.
  - Comprehensive Role-Based Access Control (RBAC) permission matrix table across all modules.
  - Deactivation safeguards (`isActive: false` halts access immediately).
  - Atomic, idempotent Super Admin account bootstrap flow (`AuthService.bootstrapSuperAdmin`).

### [5. Frontend Integration Guide (`FRONTEND_INTEGRATION_GUIDE.md`)](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/FRONTEND_INTEGRATION_GUIDE.md)
- **Core Topics:**
  - Production Axios client architecture (`publicApi` vs `adminApi`).
  - Request interceptors: automatic `Authorization: Bearer <token>` and `x-market` header injection.
  - Response interceptor: robust queueing mechanism for silent token refresh on `ERR_TOKEN_EXPIRED`.
  - Storefront integration code samples (Mega Menu, Product Listing, Product Details, Custom Commission).
  - Admin Panel integration code samples (Login, Multipart Product Creation with Media, Navigation CMS).
  - Centralized API error parsing utility.

### [6. Backend Audit & Quality Report (`BACKEND_AUDIT_REPORT.md`)](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/BACKEND_AUDIT_REPORT.md)
- **Core Topics:**
  - Identified routing redundancies (`/api/v1` vs `/api`).
  - Review route parameter mismatch (`:slug` vs `:id`).
  - Missing Zod validations on Admin Customization Studio options.
  - Verification of database safety: zero risk of wiping or seeding production on git push/merge.
  - Vercel Serverless Function latency considerations and Supabase transaction pooler configuration (port 6543 vs port 5432).

---

## 3. How AI Agents & ChatGPT Should Navigate This Suite

When answering developer questions or generating code:

1. **For API Questions (Payloads, URLs, Parameters):**
   - Consult [BACKEND_API_REFERENCE.md](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/BACKEND_API_REFERENCE.md).
   - Check exact HTTP methods and whether authentication/roles are required.
2. **For Database & Data Modeling Questions:**
   - Consult [DATABASE_SCHEMA.md](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/DATABASE_SCHEMA.md).
   - Verify model field types, nullable states, enums, and foreign key relations before writing Prisma queries.
3. **For Auth, Tokens & RBAC Questions:**
   - Consult [AUTHENTICATION_AND_PERMISSIONS.md](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/AUTHENTICATION_AND_PERMISSIONS.md).
   - Ensure role checks align with the RBAC table before suggesting route handlers.
4. **For Frontend/Client Calling Code (React, Next.js, Axios):**
   - Consult [FRONTEND_INTEGRATION_GUIDE.md](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/FRONTEND_INTEGRATION_GUIDE.md).
   - Use the provided dual-instance Axios setup and response envelope format.
5. **For Architecture, Middleware & Server Internals:**
   - Consult [BACKEND_ARCHITECTURE.md](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/BACKEND_ARCHITECTURE.md).
6. **For Known Issues, Safety Checks & DevOps Notes:**
   - Consult [BACKEND_AUDIT_REPORT.md](file:///c:/Users/Mubashir/Desktop/Saim/leathermart-server/docs/backend/BACKEND_AUDIT_REPORT.md).
