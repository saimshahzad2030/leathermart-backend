# Atelier Valenti Milano — Authentication & RBAC Permissions Guide

**Document Version:** 1.1.0 (Landing Page CMS Retired; Navigation CMS Preserved)  
**Stack:** Express.js, JWT (`jsonwebtoken`), bcryptjs, Prisma ORM, PostgreSQL  
**Audience:** Admin Panel Developers, Frontend Engineers, Security Auditors, AI Agents

---

## 1. Authentication Architecture Overview

The Atelier Valenti Milano administrative system employs a defense-in-depth security model featuring:

1. **Dual Token Delivery:** Authentication returns tokens in both the JSON payload (for client memory storage/Authorization header) and encrypted HttpOnly cookies (for cross-origin/browser resilience).
2. **Stateless Access Tokens + Stateful Refresh Tokens:**
   - Access tokens are short/medium-lived JWTs containing identity and role claims.
   - Refresh tokens are cryptographically verified and checked against the PostgreSQL database (`refresh_tokens` table) to support instantaneous revocation and token rotation.
3. **Database-Backed Account Revocation:** The `authenticate` middleware queries the database on every authenticated request to guarantee that deactivated staff (`isActive: false`) or deleted accounts are terminated immediately without waiting for token expiry.
4. **Hierarchical RBAC:** Strict Role-Based Access Control enforced at the route level with an overarching `super_admin` bypass.

---

## 2. Token Specifications & Schemas

### 2.1 Access Token (`token`)
- **Signing Algorithm:** HMAC SHA-256 (`HS256`)
- **Signing Key:** `env.JWT_SECRET`
- **Default Lifespan:** `7d` (configured via `env.JWT_EXPIRES_IN`)
- **Claims Payload Structure:**
```json
{
  "id": "e4b9d031-7e82-4911-82d2-28e6783d2110",
  "email": "giovanni@leathermart.com",
  "role": "store_manager",
  "permissions": ["catalogue_write", "orders_read"],
  "iat": 1732712400,
  "exp": 1733317200
}
```

### 2.2 Refresh Token (`refreshToken`)
- **Signing Algorithm:** HMAC SHA-256 (`HS256`)
- **Signing Key:** `env.JWT_REFRESH_SECRET`
- **Default Lifespan:** `30d` (configured via `env.JWT_REFRESH_EXPIRES_IN`)
- **Database Storage:** Stored in `refresh_tokens` table with fields `(id, adminId, token, expiresAt, createdAt)`.
- **Token Rotation Policy:** Upon invoking `POST /api/v1/admin/auth/refresh`, the submitted refresh token is permanently deleted from the database and a brand-new access token + refresh token pair is issued and persisted.

### 2.3 Cookie Configuration
When running in production (`NODE_ENV === 'production'`), cookies are configured with strict security flags:
```javascript
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days for access token, 30 days for refresh token
};
```

---

## 3. Administrative Roles & Personas

```javascript
export const ROLES = {
  SUPER_ADMIN: 'super_admin',
  STORE_MANAGER: 'store_manager',
  CONTENT_EDITOR: 'content_editor',
  CONCIERGE: 'concierge',
};
```

| Role Key | Name | Primary Responsibilities |
|---|---|---|
| `super_admin` | **Executive Super Administrator** | Total system governance. Can create/deactivate admin staff, assign roles, configure root branding/settings, delete catalogue records, and bypass all role restrictions. |
| `store_manager` | **Atelier Store Manager** | Full operational control over inventory, product creation, pricing, regional market overrides, sizes, colors, return policies, category taxonomy, and customer orders. |
| `content_editor` | **Creative Content & Navigation Editor** | Manages multi-tier Navigation CMS (menus, sections, items, promotional features), and product publication toggling. |
| `concierge` | **Private Client Concierge** | Triages custom bespoke commission dossiers submitted through the Interactive 3D Studio, updates tailoring milestones, and responds to client inquiries. |

---

## 4. Complete RBAC Permission Matrix

| Module / Operation | HTTP Endpoint | `super_admin` | `store_manager` | `content_editor` | `concierge` |
|---|---|:---:|:---:|:---:|:---:|
| **Staff Management: List Admins** | `GET /admin/users` | ✅ Full | ❌ Blocked | ❌ Blocked | ❌ Blocked |
| **Staff Management: Create Admin** | `POST /admin/users` | ✅ Full | ❌ Blocked | ❌ Blocked | ❌ Blocked |
| **Staff Management: Update Admin** | `PUT /admin/users/:id` | ✅ Full | ❌ Blocked | ❌ Blocked | ❌ Blocked |
| **Staff Management: Delete Admin** | `DELETE /admin/users/:id` | ✅ Full | ❌ Blocked | ❌ Blocked | ❌ Blocked |
| **Catalogue: View Products** | `GET /admin/products` | ✅ Full | ✅ Full | ✅ Full | ✅ Full |
| **Catalogue: Create Product** | `POST /admin/products` | ✅ Full | ✅ Full | ❌ Blocked | ❌ Blocked |
| **Catalogue: Edit Product** | `PUT/PATCH /admin/products/:id` | ✅ Full | ✅ Full | ❌ Blocked | ❌ Blocked |
| **Catalogue: Delete Product** | `DELETE /admin/products/:id` | ✅ Full | ✅ Full | ❌ Blocked | ❌ Blocked |
| **Catalogue: Toggle Publish** | `POST /admin/products/:id/publish`| ✅ Full | ✅ Full | ✅ Full | ❌ Blocked |
| **Catalogue: Duplicate Product** | `POST /admin/products/:id/duplicate`| ✅ Full| ✅ Full | ❌ Blocked | ❌ Blocked |
| **Catalogue: Bulk Actions** | `POST /admin/products/bulk` | ✅ Full | ✅ Full | ❌ Blocked | ❌ Blocked |
| **Catalogue: Reorder Products** | `PUT /admin/products/reorder` | ✅ Full | ✅ Full | ❌ Blocked | ❌ Blocked |
| **Reviews: View Reviews Queue** | `GET /admin/reviews` | ✅ Full | ✅ Full | ✅ Full | ✅ Full |
| **Reviews: Moderate / Approve** | `PATCH /admin/reviews/:id/approve`| ✅ Full | ✅ Full | ✅ Full | ❌ Blocked |
| **Reviews: Delete Review** | `DELETE /admin/reviews/:id` | ✅ Full | ✅ Full | ❌ Blocked | ❌ Blocked |
| **Attributes: Sizes CRUD** | `/admin/sizes/**` | ✅ Full | ✅ Full | ❌ Read Only | ❌ Read Only |
| **Attributes: Colors CRUD** | `/admin/colors/**` | ✅ Full | ✅ Full | ❌ Read Only | ❌ Read Only |
| **Attributes: Policies CRUD** | `/admin/policies/**` | ✅ Full | ✅ Full | ❌ Read Only | ❌ Read Only |
| **Taxonomy: Categories CRUD** | `/admin/categories/**` | ✅ Full | ✅ Full | ❌ Read Only | ❌ Read Only |
| **Taxonomy: Collections CRUD**| `/admin/collections/**` | ✅ Full | ✅ Full | ❌ Read Only | ❌ Read Only |
| **Newsletter: View Subscribers** | `GET /admin/subscribers` | ✅ Full | ✅ Full | ✅ Full | ✅ Full |
| **Bespoke: View Commissions** | `GET /admin/commissions/**` | ✅ Full | ✅ Full | ❌ Read Only | ✅ Full |
| **Bespoke: Update Milestone Status**| `PATCH /admin/commissions/:id/status`| ✅ Full| ✅ Full | ❌ Blocked | ✅ Full |
| **Bespoke: Configurator Options CRUD**| `/admin/customization/**` | ✅ Full | ✅ Full | ❌ Read Only | ❌ Read Only |
| **Navigation CMS: Menus CRUD**| `/admin/navigation/menus/**` | ✅ Full | ✅ Full | ✅ Full | ❌ Read Only |
| **Navigation CMS: Sections CRUD**| `/admin/navigation/sections/**`| ✅ Full | ✅ Full | ✅ Full | ❌ Read Only |
| **Navigation CMS: Items CRUD** | `/admin/navigation/items/**` | ✅ Full | ✅ Full | ✅ Full | ❌ Read Only |
| **Navigation CMS: Features CRUD**| `/admin/navigation/features/**`| ✅ Full | ✅ Full | ✅ Full | ❌ Read Only |
| **Navigation CMS: Publish Menu**| `POST /admin/navigation/menus/:id/publish`| ✅ Full| ✅ Full| ✅ Full | ❌ Blocked |
| **Settings: Branding & Platform**| `PATCH /admin/settings/branding`| ✅ Full | ✅ Full | ❌ Read Only | ❌ Read Only |
| **Settings: Global Settings** | `PATCH /admin/settings` | ✅ Full | ✅ Full | ❌ Read Only | ❌ Read Only |
| **Settings: Footer Links** | `PUT/PATCH /admin/settings/footer`| ✅ Full | ✅ Full | ❌ Read Only | ❌ Read Only |
| **Settings: Search Keywords** | `PUT /admin/settings/search-keywords`| ✅ Full| ✅ Full | ✅ Full | ❌ Read Only |
| **Media: Upload Files** | `POST /admin/media/upload` | ✅ Full | ✅ Full | ✅ Full | ✅ Full |
| **Media: Delete Media** | `DELETE /admin/media/:id` | ✅ Full | ✅ Full | ❌ Blocked | ❌ Blocked |
| **Client Inquiries: List/View**| `GET /admin/contact-messages/**`| ✅ Full | ✅ Full | ✅ Full | ✅ Full |
| **Client Inquiries: Triage/Edit**| `PATCH /admin/contact-messages/:id`| ✅ Full | ✅ Full | ✅ Full | ✅ Full |
| **Client Inquiries: Delete** | `DELETE /admin/contact-messages/:id`| ✅ Full | ✅ Full | ❌ Blocked | ❌ Blocked |
