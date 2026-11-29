# Atelier Valenti Milano — Database Schema Reference

**Document Version:** 1.2.0 (Order Management & PayPal Sandbox Payment System Added)  
**ORM:** Prisma 6  
**Database:** PostgreSQL 15+ (Hosted on Supabase)  
**Total Active Models:** 25 models (Orders, OrderItems, Payments, Webhooks, StatusHistory, Reservations added)

---

## 1. Visual Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    AdminUser ||--o{ RefreshToken : "owns"
    Category ||--o{ Product : "categorizes"
    Category ||--o{ NavigationItem : "referenced_in"
    Collection ||--o{ Product : "groups"
    Product ||--o{ ProductImage : "has_media"
    Product ||--o{ ProductVariant : "has_variants"
    Product ||--o{ ProductReview : "has_reviews"
    Product ||--o{ ProductPrice : "regional_pricing"
    Product ||--o{ ProductSizeAssignment : "size_links"
    Product ||--o{ ProductColorAssignment : "color_links"
    Product ||--o{ ProductPolicyAssignment : "policy_links"
    Product ||--o{ NavigationItem : "featured_in"
    Product ||--o{ OrderItem : "ordered_in"
    Product ||--o{ InventoryReservation : "reserved_in"

    ProductVariant ||--o{ OrderItem : "variant_ordered"
    ProductVariant ||--o{ InventoryReservation : "variant_reserved"

    ProductSize ||--o{ ProductSizeAssignment : "assigned_to"
    ProductColor ||--o{ ProductColorAssignment : "assigned_to"
    ProductPolicy ||--o{ ProductPolicyAssignment : "assigned_to"

    CustomSilhouette ||--o{ CustomCommission : "configured_silhouette"
    CustomLeather ||--o{ CustomCommission : "configured_leather"
    CustomColor ||--o{ CustomCommission : "configured_color"
    CustomLining ||--o{ CustomCommission : "configured_lining"
    CustomHardware ||--o{ CustomCommission : "configured_hardware"

    NavigationMenu ||--o{ NavigationSection : "contains"
    NavigationMenu ||--o{ NavigationFeature : "promotes"
    NavigationSection ||--o{ NavigationItem : "contains"

    Order ||--o{ OrderItem : "contains_items"
    Order ||--o{ Payment : "has_payments"
    Order ||--o{ OrderStatusHistory : "audit_trail"
    Order ||--o{ InventoryReservation : "stock_holds"
    Payment ||--o{ PaymentWebhookEvent : "webhook_events"
```

---

## 2. Active Models Specification

### 2.1 Identity & Staff
1. **`AdminUser` (`admin_users`):** Stores administrative staff credentials, salted password hash (`bcrypt`), role (`super_admin`, `store_manager`, `content_editor`, `concierge`), and active status.
2. **`RefreshToken` (`refresh_tokens`):** Stores hashed/persisted refresh tokens linked to `AdminUser` with expiration dates for stateful token rotation and revocation.

### 2.2 Taxonomy
3. **`Category` (`categories`):** Primary product categories (`bomber`, `biker`, `racer`, `trench`) with SEO tags, hero images, and highlight specs.
4. **`Collection` (`collections`):** Seasonal capsules and lookbooks (`inverno-26`, `signature-series`).

### 2.3 Products & Catalogue
5. **`Product` (`products`):** Core product record with SKU, slug, base price, sale price, leather type, hardware, lining, care instructions, specifications, stock flags, and publication status.
6. **`ProductImage` (`product_images`):** Product media gallery with sort order, primary flag, hover flag, and perspective classification.
7. **`ProductVariant` (`product_variants`):** Stock-keeping units per size and color combination with price overrides.
8. **`ProductReview` (`product_reviews`):** Verified customer reviews with star ratings and approval flags.
9. **`ProductSize` (`product_sizes`):** Master sizing table.
10. **`ProductSizeAssignment` (`product_size_assignments`):** Many-to-many relationship between products and sizes.
11. **`ProductColor` (`product_colors`):** Master color palette with HEX codes.
12. **`ProductColorAssignment` (`product_color_assignments`):** Many-to-many relationship between products and colors.
13. **`ProductPrice` (`product_prices`):** Regional market pricing table (`PK`, `IT`, `GLOBAL`).
14. **`ProductPolicy` (`product_policies`):** Reusable craftsmanship, delivery, and return policies.
15. **`ProductPolicyAssignment` (`product_policy_assignments`):** Many-to-many relationship between products and policies.

### 2.4 Navigation CMS System (Fully Preserved)
16. **`NavigationMenu` (`navigation_menus`):** Department navigation roots (`men`, `women`). Holds active/draft states and backward-compatibility payload columns.
17. **`NavigationSection` (`navigation_sections`):** Grouping columns/sections within a navigation menu.
18. **`NavigationItem` (`navigation_items`):** Individual navigation links with support for `CUSTOM_LINK`, `CATEGORY`, or `PRODUCT` relations, badges, and sort orders.
19. **`NavigationFeature` (`navigation_features`):** Promotional cards within the navigation menu displaying image, title, description, and call-to-action button.

### 2.5 Bespoke Studio & Client Inquiries
20. **`CustomSilhouette` (`custom_silhouettes`):** Base configurator silhouettes.
21. **`CustomLeather` (`custom_leathers`):** Material choices with price deltas.
22. **`CustomColor` (`custom_colors`):** Bespoke leather colorways.
23. **`CustomLining` (`custom_linings`):** Silk, cupro, or wool lining options.
24. **`CustomHardware` (`custom_hardware`):** Zippers and snaps finishes.
25. **`CustomCommission` (`custom_commissions`):** Customer custom order dossiers with measurements and tailoring milestones.
26. **`ContactMessage` (`contact_messages`):** Customer inquiries and concierge triage notes.
27. **`NewsletterSubscriber` (`newsletter_subscribers`):** Customer marketing newsletter subscriptions.
28. **`MediaAsset` (`media_assets`):** Media library assets and upload records.
29. **`SiteSetting` (`site_settings`):** Global singleton for platform branding, shipping rules, announcement banner, and footer links.

### 2.6 Order Management & PayPal Sandbox Payment System
30. **`Order` (`orders`):** Customer purchase order with immutable customer contact details, server-computed financial breakdown (`subtotal`, `shippingAmount`, `taxAmount`, `discountAmount`, `totalAmount`), `orderStatus` (`PENDING`, `CONFIRMED`, `PROCESSING`, `SHIPPED`, `DELIVERED`, `CANCELLED`, `REFUNDED`), `paymentStatus`, structured JSON shipping/billing addresses, SHA-256 guest `accessTokenHash`, and soft deletion support (`isArchived`, `deletedAt`).
31. **`OrderItem` (`order_items`):** Historical line items preserving immutable product snapshots (`productName`, `productSlug`, `sku`, `size`, `color`, `unitPrice`, `totalPrice`, `productImage`) with `ON DELETE SET NULL` on product and variant references.
32. **`Payment` (`payments`):** Financial transactions decoupled from Orders with provider details (`PAYPAL`), `providerOrderId`, `providerCaptureId`, payment method, status, failure notes, and audit timestamps.
33. **`PaymentWebhookEvent` (`payment_webhook_events`):** Persistent event log for incoming webhooks with raw payloads, processing status (`PENDING`, `PROCESSED`, `FAILED`), and duplicate deduplication.
34. **`OrderStatusHistory` (`order_status_history`):** Complete state-machine audit log for order lifecycle transitions with `previousStatus` (nullable for creation), `newStatus`, `changedBy`, and notes.
35. **`InventoryReservation` (`inventory_reservations`):** Concurrency-safe holding records for ready-to-wear pieces with `ACTIVE`, `RELEASED`, or `CONSUMED` statuses and 20-minute expiration windows.


---

## 3. Retired Landing Page CMS Tables

The following models and database tables have been decommissioned as landing page dynamic CMS management is no longer needed:

- **`CmsSection` (`cms_sections`):** Previously stored modular homepage blocks (`hero`, `editorial`, `craftsmanship`, `macro_detail`, `signature_banner`, `brand_story`, `trust_quality`).
- **`Testimonial` (`testimonials`):** Previously stored homepage customer review quotes.
- **`SocialLook` (`social_looks`):** Previously stored homepage Instagram editorial looks.

A safe migration file has been created at `prisma/migrations/20261127150000_remove_landing_page_cms/migration.sql` containing idempotent `DROP TABLE IF EXISTS` statements for deployment review.
