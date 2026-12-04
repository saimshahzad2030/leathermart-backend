import { HTTP_STATUS } from '../config/constants.js';

/**
 * Recursively converts BigInt values to strings for safe JSON serialization.
 * Also preserves Dates, handles custom toJSON implementations (like Prisma.Decimal),
 * and safely processes nested objects and arrays.
 *
 * @param {any} value
 * @param {WeakSet} [seen]
 * @returns {any}
 */
export function serializeBigInt(value, seen = new WeakSet()) {
  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  // Preserve Date instances as they serialize cleanly via Date.prototype.toJSON
  if (value instanceof Date) {
    return value;
  }

  // If the object implements a custom toJSON method (e.g. Prisma.Decimal), evaluate it
  if (typeof value.toJSON === 'function') {
    return serializeBigInt(value.toJSON(), seen);
  }

  // Guard against circular structures
  if (seen.has(value)) {
    return value;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => serializeBigInt(item, seen));
  }

  const result = {};
  for (const [key, val] of Object.entries(value)) {
    result[key] = serializeBigInt(val, seen);
  }

  return result;
}

// Global safeguard for BigInt serialization across any JSON.stringify invocations
if (typeof BigInt.prototype.toJSON !== 'function') {
  BigInt.prototype.toJSON = function () {
    return this.toString();
  };
}

export class ApiResponse {
  static success(res, {
    data = null,
    message = 'Operation completed successfully',
    statusCode = HTTP_STATUS.OK,
    pagination = null,
    category = undefined,
    emptyState = undefined,
  } = {}) {
    const payload = {
      success: true,
      message,
      data,
    };

    if (pagination) {
      payload.pagination = pagination;
    }

    if (category !== undefined) {
      payload.category = category;
    }

    if (emptyState !== undefined) {
      payload.emptyState = emptyState;
    }

    return res.status(statusCode).json(serializeBigInt(payload));
  }

  static created(res, { data, message = 'Resource created successfully' } = {}) {
    return this.success(res, {
      data,
      message,
      statusCode: HTTP_STATUS.CREATED,
    });
  }

  /**
   * Standardized paginated response helper.
   * Supports both:
   * 1. Positional arguments:
   *    ApiResponse.paginated(res, data, pagination, message, statusCode)
   * 2. Options object:
   *    ApiResponse.paginated(res, { data, pagination, message, statusCode })
   *
   * Automatically normalizes pagination metadata conforming to the project's contract:
   * - currentPage / page
   * - pageSize / limit
   * - totalRecords / totalCount / total
   * - totalPages
   * - hasNextPage
   * - hasPrevPage
   */
  static paginated(
    res,
    dataOrOptions = [],
    paginationArg = null,
    messageArg = 'Resources retrieved successfully',
    statusCodeArg = HTTP_STATUS.OK
  ) {
    let data;
    let pagination;
    let message;
    let statusCode;

    if (
      dataOrOptions &&
      typeof dataOrOptions === 'object' &&
      !Array.isArray(dataOrOptions) &&
      ('data' in dataOrOptions || 'pagination' in dataOrOptions)
    ) {
      data = dataOrOptions.data ?? [];
      pagination = dataOrOptions.pagination ?? null;
      message = dataOrOptions.message ?? 'Resources retrieved successfully';
      statusCode = dataOrOptions.statusCode ?? HTTP_STATUS.OK;
    } else {
      data = dataOrOptions ?? [];
      pagination = paginationArg ?? null;
      message = messageArg ?? 'Resources retrieved successfully';
      statusCode = statusCodeArg ?? HTTP_STATUS.OK;
    }

    let formattedPagination = null;
    if (pagination && typeof pagination === 'object') {
      const page = Number(pagination.currentPage ?? pagination.page ?? 1) || 1;
      const limit = Number(pagination.pageSize ?? pagination.limit ?? 20) || 20;
      const total = Number(pagination.totalRecords ?? pagination.totalCount ?? pagination.total ?? 0) || 0;
      const totalPages = Number(pagination.totalPages ?? (limit > 0 ? Math.ceil(total / limit) || 1 : 1)) || 1;

      formattedPagination = {
        currentPage: page,
        page,
        pageSize: limit,
        limit,
        totalRecords: total,
        totalCount: total,
        total,
        totalPages,
        hasNextPage: typeof pagination.hasNextPage === 'boolean'
          ? pagination.hasNextPage
          : page < totalPages,
        hasPrevPage: typeof pagination.hasPrevPage === 'boolean'
          ? pagination.hasPrevPage
          : page > 1,
        hasPreviousPage: typeof pagination.hasPreviousPage === 'boolean'
          ? pagination.hasPreviousPage
          : typeof pagination.hasPrevPage === 'boolean'
            ? pagination.hasPrevPage
            : page > 1,
      };
    }

    return this.success(res, {
      data,
      pagination: formattedPagination,
      message,
      statusCode,
    });
  }

  static error(res, {
    message = 'An unexpected error occurred',
    errors = null,
    details = null,
    errorCode = 'ERR_SERVER_ERROR',
    statusCode = HTTP_STATUS.INTERNAL_SERVER_ERROR,
  } = {}) {
    const payload = {
      success: false,
      message,
      errorCode,
      statusCode,
    };

    if (errors !== null) {
      payload.errors = errors;
    }

    if (details !== null) {
      payload.details = details;
    }

    return res.status(statusCode).json(serializeBigInt(payload));
  }
}

