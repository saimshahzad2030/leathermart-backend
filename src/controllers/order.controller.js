import { orderService } from '../services/order.service.js';
import { ApiResponse } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../config/constants.js';

export const OrderController = {
  /**
   * Public: Initiate guest checkout, compute totals, lock inventory, and create order.
   * POST /api/v1/orders/checkout
   */
  async checkout(req, res, next) {
    try {
      const { order, rawAccessToken } = await orderService.createCheckoutOrder(req.body);
      return ApiResponse.created(res, {
        data: {
          order,
          accessToken: rawAccessToken,
        },
        message: 'Order initiated successfully. Please proceed with payment.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * Public: Lookup guest order status using orderNumber and header token.
   * GET /api/v1/orders/:orderNumber/status
   */
  async getStatus(req, res, next) {
    try {
      const { orderNumber } = req.params;
      const rawToken =
        req.headers['x-order-token'] ||
        req.query.token ||
        req.headers.authorization?.replace(/^Bearer\s+/i, '');

      if (!rawToken) {
        return ApiResponse.error(res, {
          message: 'Order access token required via x-order-token header or ?token= query parameter.',
          errorCode: 'ERR_MISSING_ORDER_TOKEN',
          statusCode: HTTP_STATUS.UNAUTHORIZED,
        });
      }

      const order = await orderService.getPublicOrderStatus(orderNumber, rawToken);
      return ApiResponse.success(res, {
        data: order,
        message: 'Order status retrieved successfully.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * Admin: List orders with filters and pagination.
   * GET /api/v1/admin/orders
   */
  async getAdminOrders(req, res, next) {
    try {
      const { page, limit, search, orderStatus, paymentStatus, market, requiresAttention } = req.query;
      const result = await orderService.getAdminOrders({
        page,
        limit,
        search,
        orderStatus,
        paymentStatus,
        market,
        requiresAttention,
      });
      return ApiResponse.paginated(
        res,
        result.orders,
        result.pagination,
        'Orders retrieved successfully.'
      );
    } catch (err) {
      next(err);
    }
  },

  /**
   * Admin: Get order details by ID.
   * GET /api/v1/admin/orders/:id
   */
  async getAdminOrderById(req, res, next) {
    try {
      const { id } = req.params;
      const order = await orderService.getAdminOrderById(id);
      return ApiResponse.success(res, {
        data: order,
        message: 'Order details retrieved successfully.',
      });
    } catch (err) {
      next(err);
    }
  },

  /**
   * Admin: Update order status.
   * PATCH /api/v1/admin/orders/:id/status
   */
  async updateOrderStatus(req, res, next) {
    try {
      const { id } = req.params;
      const { status, note } = req.body;
      const adminEmail = req.admin?.email || 'admin';

      const updatedOrder = await orderService.updateOrderStatus(id, status, adminEmail, note);
      return ApiResponse.success(res, {
        data: updatedOrder,
        message: 'Order status updated successfully.',
      });
    } catch (err) {
      next(err);
    }
  },
};
