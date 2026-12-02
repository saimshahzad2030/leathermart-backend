import crypto from 'crypto';
import { prisma } from '../lib/prisma.js';
import { PricingService, MARKETS, MARKET_CURRENCIES } from './pricing.service.js';
import { SettingsService } from './settings.service.js';
import { inventoryService } from './inventory.service.js';
import { EmailService } from './email.service.js';
import { logger } from '../utils/logger.js';
import { verifySignedOrderStatusToken } from '../utils/orderLinkToken.js';

const MAX_CUSTOMIZATION_NOTE_LENGTH = 1000;

const SIZE_CANONICAL_GROUPS = [
  ['xs', 'extra small', '44', '44 (eu xs)', 'eu 44'],
  ['s', 'small', '46', '46 (eu s)', 'eu 46'],
  ['m', 'medium', '48', '48 (eu m)', 'eu 48'],
  ['l', 'large', '50', '50 (eu l)', 'eu 50'],
  ['xl', 'extra large', '52', '52 (eu xl)', 'eu 52'],
  ['xxl', '2xl', 'extra extra large', '54', '54 (eu xxl)', 'eu 54'],
];

function canonicalSizeGroup(raw) {
  const norm = String(raw || '').trim().toLowerCase();
  if (!norm) return '';
  for (let i = 0; i < SIZE_CANONICAL_GROUPS.length; i++) {
    if (SIZE_CANONICAL_GROUPS[i].includes(norm)) return `group:${i}`;
  }
  return norm;
}

export function variantSizeMatches(variantSize, submittedSize) {
  if (!submittedSize || typeof submittedSize !== 'string' || !submittedSize.trim()) return true;
  if (!variantSize) return false;
  const vNorm = variantSize.trim().toLowerCase();
  const sNorm = submittedSize.trim().toLowerCase();
  if (vNorm === sNorm) return true;
  return canonicalSizeGroup(vNorm) === canonicalSizeGroup(sNorm);
}

export function variantColorMatches(variantColor, submittedColor) {
  if (!submittedColor || typeof submittedColor !== 'string' || !submittedColor.trim()) return true;
  if (!variantColor) return false;
  const vNorm = variantColor.trim().toLowerCase();
  const sNorm = submittedColor.trim().toLowerCase();
  if (vNorm === sNorm) return true;
  const vTokens = vNorm.split(/[\s/-]+/).filter((t) => t.length >= 3);
  const sTokens = sNorm.split(/[\s/-]+/).filter((t) => t.length >= 3);
  return vTokens.some((t) => sTokens.includes(t));
}

export function normalizeCustomizationNote(raw) {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    const err = new Error('Customization note must be a plain-text string.');
    err.statusCode = 400;
    err.errorCode = 'ERR_INVALID_CUSTOMIZATION_NOTE';
    throw err;
  }
  const cleaned = raw.replace(/\0/g, '').replace(/\r\n/g, '\n').trim();
  if (cleaned.length > MAX_CUSTOMIZATION_NOTE_LENGTH) {
    const err = new Error(`Customization note cannot exceed ${MAX_CUSTOMIZATION_NOTE_LENGTH} characters.`);
    err.statusCode = 400;
    err.errorCode = 'ERR_INVALID_CUSTOMIZATION_NOTE';
    throw err;
  }
  return cleaned.length > 0 ? cleaned : null;
}

export function resolveShippingConfigForCurrency(settings, currency = 'EUR') {
  const normalizedCurrency = String(currency || 'EUR').trim().toUpperCase();
  const shipping = settings?.shipping || {};

  if (normalizedCurrency === 'PKR') {
    const rawThreshold = shipping.pkr?.freeShippingThreshold ?? shipping.freeShippingThresholdPkr;
    const rawCost = shipping.pkr?.standardShippingCost ?? shipping.standardShippingCostPkr;
    const threshold = Number(rawThreshold);
    const cost = Number(rawCost);

    if (
      rawThreshold === undefined ||
      rawThreshold === null ||
      rawCost === undefined ||
      rawCost === null ||
      !Number.isFinite(threshold) ||
      !Number.isFinite(cost) ||
      threshold < 0 ||
      cost < 0
    ) {
      const err = new Error(
        'PKR shipping rates and free-shipping threshold are not configured in site settings (shipping.pkr.freeShippingThreshold / shipping.pkr.standardShippingCost).'
      );
      err.statusCode = 400;
      err.errorCode = 'ERR_PKR_SHIPPING_NOT_CONFIGURED';
      throw err;
    }

    return { shippingThreshold: threshold, standardShippingCost: cost };
  }

  return {
    shippingThreshold: Number(shipping.freeShippingThreshold ?? 250),
    standardShippingCost: Number(shipping.standardShippingCost ?? 15),
  };
}

class OrderService {
  /**
   * Generates a unique, human-readable luxury order number for AuraAdorn.
   * Format: AA-YYYYMMDD-XXXX (e.g. AA-20261128-4821)
   */
  generateOrderNumber() {
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4);
    return `AA-${dateStr}-${rand}`;
  }

  /**
   * Generates a raw guest access token and its SHA-256 hash.
   * Only the hash is persisted to the database.
   */
  generateAccessToken() {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    return { rawToken, tokenHash };
  }

  /**
   * Hashes a provided guest access token using SHA-256.
   */
  hashToken(token) {
    if (!token) return '';
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /**
   * Resolves order pricing, shipping, and totals strictly server-side.
   * Never trusts client-submitted prices or amounts.
   */
  async calculateCheckoutTotals(items, requestedMarket = MARKETS.GLOBAL) {
    const market = PricingService.normalizeMarket(requestedMarket);
    const currency = MARKET_CURRENCIES[market] || 'EUR';

    // Fetch site shipping settings (currency/market-aware; never apply EUR defaults to PKR)
    const settings = await SettingsService.getSettings();
    const { shippingThreshold, standardShippingCost } = resolveShippingConfigForCurrency(settings, currency);

    // Aggregate duplicate (productId, variantId, customizationNote) lines so identical lines merge
    // cleanly while preserving separate OrderItem records when customization notes differ.
    // Note: inventoryService.reserveItems() independently aggregates by (productId, variantId)
    // so combined inventory capacity across split customization lines is still enforced atomically.
    const mergedItemsMap = new Map();
    for (const item of items) {
      const { productId, variantId = null, size = null, color = null, quantity = 1 } = item;
      const customizationNote = normalizeCustomizationNote(item.customizationNote);

      if (!productId) {
        const err = new Error('Product ID is required for each item.');
        err.statusCode = 400;
        err.errorCode = 'ERR_INVALID_ITEM';
        throw err;
      }

      const normalizedQty = Number(quantity);
      if (!Number.isInteger(normalizedQty) || normalizedQty < 1) {
        const err = new Error('Item quantity must be a whole number of at least 1.');
        err.statusCode = 400;
        err.errorCode = 'ERR_INVALID_QUANTITY';
        throw err;
      }

      const key = `${productId}::${variantId || ''}::${customizationNote ?? ''}`;
      if (mergedItemsMap.has(key)) {
        mergedItemsMap.get(key).quantity += normalizedQty;
      } else {
        mergedItemsMap.set(key, {
          productId,
          variantId: variantId || null,
          size: typeof size === 'string' && size.trim() ? size.trim() : null,
          color: typeof color === 'string' && color.trim() ? color.trim() : null,
          quantity: normalizedQty,
          customizationNote,
        });
      }
    }

    let subtotal = 0;
    const validatedItems = [];

    for (const item of mergedItemsMap.values()) {
      const { productId, variantId, size: submittedSize, color: submittedColor, quantity, customizationNote } = item;

      // Fetch product with prices, images, and variants (to enforce variant requirement)
      const product = await prisma.product.findUnique({
        where: { id: productId },
        include: {
          prices: true,
          images: { orderBy: { sortOrder: 'asc' }, take: 1 },
          variants: true,
        },
      });

      if (!product) {
        const err = new Error(`Product with ID ${productId} not found.`);
        err.statusCode = 404;
        err.errorCode = 'ERR_PRODUCT_NOT_FOUND';
        throw err;
      }

      if (!product.isPublished) {
        const err = new Error(`Product "${product.name}" is currently unavailable.`);
        err.statusCode = 400;
        err.errorCode = 'ERR_PRODUCT_UNAVAILABLE';
        throw err;
      }

      if (product.isInStock === false) {
        const err = new Error(`Product "${product.name}" is currently out of stock.`);
        err.statusCode = 409;
        err.errorCode = 'ERR_PRODUCT_OUT_OF_STOCK';
        throw err;
      }

      const productVariants = Array.isArray(product.variants) ? product.variants : [];
      let selectedVariant = null;
      if (productVariants.length > 0 && !variantId) {
        const err = new Error(`A valid variant selection (size/color) is required for "${product.name}".`);
        err.statusCode = 400;
        err.errorCode = 'ERR_VARIANT_REQUIRED';
        throw err;
      }

      if (variantId) {
        selectedVariant = productVariants.find((v) => v.id === variantId) || null;
        if (!selectedVariant) {
          const err = new Error(`Variant ID ${variantId} does not belong to Product ${productId}.`);
          err.statusCode = 400;
          err.errorCode = 'ERR_VARIANT_PRODUCT_MISMATCH';
          throw err;
        }
        if (selectedVariant.inStock === false) {
          const err = new Error(`Selected size/color for "${product.name}" is currently out of stock.`);
          err.statusCode = 409;
          err.errorCode = 'ERR_VARIANT_OUT_OF_STOCK';
          throw err;
        }
        if (
          !variantSizeMatches(selectedVariant.size, submittedSize) ||
          !variantColorMatches(selectedVariant.color, submittedColor)
        ) {
          const err = new Error(
            `Selected size/color (${submittedSize || selectedVariant.size} / ${submittedColor || selectedVariant.color}) does not match variant "${selectedVariant.sku}" (${selectedVariant.size} / ${selectedVariant.color}).`
          );
          err.statusCode = 400;
          err.errorCode = 'ERR_VARIANT_OPTION_MISMATCH';
          throw err;
        }
      }

      // Server-side authoritative price resolution
      const resolvedPricing = PricingService.resolvePrice(product, market);
      if (!resolvedPricing || String(resolvedPricing.currency || '').toUpperCase() !== currency) {
        const err = new Error(
          `${currency} regional pricing is not configured for "${product.name}". Cannot fall back to ${resolvedPricing?.currency || 'EUR'} for ${market} checkout.`
        );
        err.statusCode = 400;
        err.errorCode = currency === 'PKR' ? 'ERR_PKR_PRICE_NOT_CONFIGURED' : 'ERR_REGIONAL_PRICE_NOT_CONFIGURED';
        throw err;
      }
      const unitPrice = Number(resolvedPricing.effectivePrice);
      const lineTotal = Math.round(unitPrice * quantity * 100) / 100;
      subtotal = Math.round((subtotal + lineTotal) * 100) / 100;

      validatedItems.push({
        productId: product.id,
        variantId: selectedVariant ? selectedVariant.id : null,
        productName: product.name,
        productSlug: product.slug,
        sku: selectedVariant?.sku || product.sku,
        size: selectedVariant?.size || (product.availableSizes?.[0] || 'Standard'),
        color: selectedVariant?.color || 'Classic',
        colorHex: selectedVariant?.colorHex || null,
        productImage: product.images?.[0]?.url || null,
        quantity,
        unitPrice,
        totalPrice: lineTotal,
        customizationNote: customizationNote ?? null,
      });
    }

    // Shipping calculation
    const shippingAmount = subtotal >= shippingThreshold ? 0.0 : standardShippingCost;
    const taxAmount = 0.0;
    const discountAmount = 0.0;
    const totalAmount = subtotal + shippingAmount + taxAmount - discountAmount;

    return {
      market,
      currency,
      subtotal,
      shippingAmount,
      taxAmount,
      discountAmount,
      totalAmount,
      items: validatedItems,
    };
  }

  /**
   * Creates a pending Order and places an atomic inventory reservation.
   *
   * @param {Object} checkoutData
   * @returns {Promise<{order: Object, rawAccessToken: string}>}
   */
  async createCheckoutOrder(checkoutData) {
    const {
      customerEmail,
      customerName,
      customerPhone,
      market: reqMarket,
      shippingAddress,
      billingAddress,
      customerNotes,
      items: rawItems,
    } = checkoutData;

    if (!rawItems || !Array.isArray(rawItems) || rawItems.length === 0) {
      const err = new Error('Checkout must contain at least one item.');
      err.statusCode = 400;
      err.errorCode = 'ERR_EMPTY_CART';
      throw err;
    }

    // Authoritative calculation
    const calculated = await this.calculateCheckoutTotals(rawItems, reqMarket);
    const orderNumber = this.generateOrderNumber();
    const { rawToken, tokenHash } = this.generateAccessToken();

    // Execute atomic transaction for Order creation, initial history, and inventory reservation
    const createdOrder = await prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          orderNumber,
          customerEmail,
          customerName,
          customerPhone: customerPhone || null,
          market: calculated.market,
          currency: calculated.currency,
          subtotal: calculated.subtotal,
          shippingAmount: calculated.shippingAmount,
          taxAmount: calculated.taxAmount,
          discountAmount: calculated.discountAmount,
          totalAmount: calculated.totalAmount,
          orderStatus: 'PENDING',
          paymentStatus: 'PENDING',
          customerNotes: customerNotes || null,
          shippingAddress,
          billingAddress: billingAddress || shippingAddress,
          accessTokenHash: tokenHash,
          items: {
            create: calculated.items.map((item) => ({
              productId: item.productId,
              variantId: item.variantId,
              productName: item.productName,
              productSlug: item.productSlug,
              sku: item.sku,
              size: item.size,
              color: item.color,
              colorHex: item.colorHex,
              productImage: item.productImage,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              totalPrice: item.totalPrice,
              customizationNote: item.customizationNote ?? null,
            })),
          },
        },
        include: {
          items: true,
        },
      });

      // Record initial OrderStatusHistory with previousStatus = null
      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          previousStatus: null,
          newStatus: 'PENDING',
          changedBy: 'system',
          note: 'Order initiated at checkout.',
        },
      });

      // Place atomic inventory reservations with strict locks and variant validation
      await inventoryService.reserveItems(tx, calculated.items, order.id);

      return order;
    });

    // Send order confirmation / initiated email notification with tracking link (non-blocking)
    try {
      await EmailService.sendOrderStatusLink({
        order: createdOrder,
        rawAccessToken: rawToken,
        eventType: 'ORDER_CREATED',
      });
    } catch (e) {
      logger.warn('Non-fatal: Failed to send order initiated notification', { error: e.message });
    }

    return {
      order: createdOrder,
      rawAccessToken: rawToken,
    };
  }

  /**
   * Public lookup for guest order status using orderNumber and raw guest token.
   */
  async getPublicOrderStatus(orderNumber, rawToken) {
    if (!orderNumber || !rawToken) {
      const err = new Error('Order number and access token are required.');
      err.statusCode = 400;
      err.errorCode = 'ERR_INVALID_CREDENTIALS';
      throw err;
    }

    const tokenHash = this.hashToken(rawToken);

    const order = await prisma.order.findUnique({
      where: { orderNumber },
      include: {
        items: true,
        payments: {
          select: {
            id: true,
            provider: true,
            amount: true,
            currency: true,
            paymentStatus: true,
            paymentMethod: true,
            paidAt: true,
            createdAt: true,
          },
        },
        statusHistory: {
          where: {
            OR: [
              { changedBy: null },
              { changedBy: { not: 'email_service' } },
            ],
          },
          select: {
            previousStatus: true,
            newStatus: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    const isRawTokenValid = Boolean(order && order.accessTokenHash === tokenHash);
    const isSignedLinkValid = Boolean(order && !isRawTokenValid && verifySignedOrderStatusToken(rawToken, order));

    if (!order || (!isRawTokenValid && !isSignedLinkValid)) {
      const err = new Error('Order not found or invalid access credentials.');
      err.statusCode = 404;
      err.errorCode = 'ERR_ORDER_NOT_FOUND';
      throw err;
    }

    // Omit sensitive hash from response
    const { accessTokenHash, ...safeOrder } = order;
    return safeOrder;
  }

  /**
   * Admin: List orders with pagination, search, status, and market filters.
   */
  async getAdminOrders({ page = 1, limit = 20, search = '', orderStatus, paymentStatus, market, requiresAttention }) {
    const numPage = parseInt(page, 10);
    const parsedPage = isNaN(numPage) || numPage < 1 ? 1 : numPage;

    const numLimit = parseInt(limit, 10);
    const parsedLimit = isNaN(numLimit) || numLimit < 1 ? 20 : Math.min(100, numLimit);

    const skip = (parsedPage - 1) * parsedLimit;
    const take = parsedLimit;

    const where = {
      isArchived: false,
    };

    if (search) {
      where.OR = [
        { orderNumber: { contains: search, mode: 'insensitive' } },
        { customerEmail: { contains: search, mode: 'insensitive' } },
        { customerName: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (orderStatus) where.orderStatus = orderStatus;
    if (paymentStatus) where.paymentStatus = paymentStatus;
    if (market) where.market = market.toUpperCase();
    if (requiresAttention === 'true' || requiresAttention === true) {
      where.orderStatus = 'PROCESSING';
      where.paymentStatus = 'PAID';
    }

    const [total, orders] = await Promise.all([
      prisma.order.count({ where }),
      prisma.order.findMany({
        where,
        skip,
        take,
        include: {
          items: true,
          payments: {
            select: {
              id: true,
              provider: true,
              amount: true,
              currency: true,
              paymentStatus: true,
              paidAt: true,
            },
          },
          statusHistory: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const formattedOrders = orders.map((order) => {
      const isManualReview = order.orderStatus === 'PROCESSING' && order.paymentStatus === 'PAID';
      return {
        ...order,
        requiresManualReview: isManualReview,
        manualReviewReason: isManualReview
          ? (order.statusHistory?.[0]?.note || 'Inventory reallocated or customer payment captured late. Manual action required.')
          : null,
      };
    });

    const totalPages = Math.ceil(total / take) || 1;

    return {
      orders: formattedOrders,
      pagination: {
        page: parsedPage,
        currentPage: parsedPage,
        limit: take,
        pageSize: take,
        total,
        totalCount: total,
        totalRecords: total,
        totalPages,
        hasNextPage: skip + orders.length < total,
        hasPrevPage: parsedPage > 1,
      },
    };
  }

  /**
   * Admin: Fetch order by ID with full relations.
   */
  async getAdminOrderById(id) {
    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: true,
        payments: true,
        statusHistory: { orderBy: { createdAt: 'asc' } },
        reservations: true,
      },
    });

    if (!order) {
      const err = new Error(`Order not found with ID ${id}`);
      err.statusCode = 404;
      err.errorCode = 'ERR_ORDER_NOT_FOUND';
      throw err;
    }

    const isManualReview = order.orderStatus === 'PROCESSING' && order.paymentStatus === 'PAID';
    const latestAlert = order.statusHistory?.slice().reverse().find(
      (h) => h.note?.includes('[ALERT]') || h.note?.includes('MANUAL_REVIEW') || h.note?.includes('reallocated')
    );

    return {
      ...order,
      requiresManualReview: isManualReview,
      manualReviewReason: isManualReview
        ? (latestAlert?.note || 'Inventory reallocated or customer payment captured late. Manual action required.')
        : null,
    };
  }

  /**
   * Admin: Update order status with audit history.
   */
  async updateOrderStatus(id, newStatus, changedBy = 'admin', note = '') {
    const currentOrder = await prisma.order.findUnique({ where: { id } });
    if (!currentOrder) {
      const err = new Error(`Order not found with ID ${id}`);
      err.statusCode = 404;
      err.errorCode = 'ERR_ORDER_NOT_FOUND';
      throw err;
    }

    if (currentOrder.orderStatus === newStatus) {
      return currentOrder;
    }

    return await prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id },
        data: {
          orderStatus: newStatus,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: id,
          previousStatus: currentOrder.orderStatus,
          newStatus,
          changedBy,
          note: note || `Status updated from ${currentOrder.orderStatus} to ${newStatus}`,
        },
      });

      // If status changed to CANCELLED and payment was not completed, release reservations
      if (newStatus === 'CANCELLED' && currentOrder.paymentStatus !== 'PAID') {
        await inventoryService.releaseReservations(tx, id);
      }

      return updated;
    });
  }
}

export const orderService = new OrderService();
