import { ApiResponse } from '../utils/apiResponse.js';
import { HTTP_STATUS } from '../config/constants.js';
import { logger } from '../utils/logger.js';
import { env } from '../config/env.js';

function sanitizeUrlForLogs(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
  return rawUrl.replace(/([?&](?:token|access_token|accessToken)=)[^&]*/gi, '$1[REDACTED]');
}

export function errorHandler(err, req, res, next) {
  logger.error(`Unhandled Error: ${err.message}`, {
    stack: env.isDev ? err.stack : undefined,
    url: sanitizeUrlForLogs(req.originalUrl),
    method: req.method,
    code: err.code,
  });

  // PostgreSQL Unique Key Violation (Code 23505)
  if (err.code === '23505' || err.message?.includes('duplicate key value')) {
    return ApiResponse.error(res, {
      message: 'A record with this unique identifier or slug already exists',
      errorCode: 'ERR_DUPLICATE_RECORD',
      statusCode: HTTP_STATUS.CONFLICT,
    });
  }

  // PostgreSQL Invalid Input Syntax / UUID (Code 22P02 or Prisma P2023)
  if (err.code === '22P02' || err.code === 'P2023' || err.message?.includes('invalid input syntax for type uuid')) {
    return ApiResponse.error(res, {
      message: 'Invalid ID format provided',
      errorCode: 'ERR_INVALID_ID',
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  }

  // Prisma Foreign Key Constraint (Code P2003) / PostgreSQL (Code 23503)
  if (err.code === 'P2003' || err.code === '23503') {
    const isCategoryDelete =
      req.method === 'DELETE' &&
      (req.originalUrl?.includes('/categories') || err.message?.includes('delete on table "categories"'));

    if (isCategoryDelete) {
      return ApiResponse.error(res, {
        message: 'Cannot delete category because it is being used by products.',
        errorCode: 'CATEGORY_IN_USE',
        statusCode: HTTP_STATUS.CONFLICT,
        details: err.details || null,
      });
    }

    if (err.message?.includes('products_category_slug_fkey')) {
      return ApiResponse.error(res, {
        message: 'The specified category does not exist.',
        errorCode: 'ERR_INVALID_CATEGORY',
        statusCode: HTTP_STATUS.BAD_REQUEST,
        details: err.details || null,
      });
    }

    return ApiResponse.error(res, {
      message: err.message || 'Cannot perform operation because this record is referenced by or references other resources',
      errorCode: err.errorCode || 'ERR_FOREIGN_KEY_VIOLATION',
      statusCode: HTTP_STATUS.CONFLICT,
      details: err.details || null,
    });
  }

  // Prisma Connection Error (Code P1001 / PrismaClientInitializationError)
  if (
    err.name === 'PrismaClientInitializationError' ||
    err.code === 'P1001' ||
    err.message?.includes("Can't reach database server")
  ) {
    return ApiResponse.error(res, {
      message: 'Database service is currently unreachable. Please check connection configuration.',
      errorCode: 'ERR_DATABASE_UNAVAILABLE',
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    });
  }

  // Prisma Record Not Found (Code P2025)
  if (err.code === 'P2025') {
    return ApiResponse.error(res, {
      message: err.message || 'Record not found',
      errorCode: err.errorCode || 'CATEGORY_NOT_FOUND',
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  }

  // Multer Errors (e.g. file size exceeded)
  if (err.name === 'MulterError') {
    let message = 'File upload error';
    if (err.code === 'LIMIT_FILE_SIZE') {
      message = `File size exceeds the maximum limit of ${env.MAX_FILE_SIZE_MB}MB`;
    }
    return ApiResponse.error(res, {
      message,
      errorCode: 'ERR_UPLOAD_FAILED',
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  }

  // Custom HTTP status code attached to error
  const statusCode = err.statusCode || HTTP_STATUS.INTERNAL_SERVER_ERROR;
  const message =
    env.isProd && statusCode === HTTP_STATUS.INTERNAL_SERVER_ERROR
      ? 'An internal server error occurred'
      : err.message || 'Internal Server Error';

  return ApiResponse.error(res, {
    message,
    errorCode: err.errorCode || 'ERR_INTERNAL_SERVER',
    statusCode,
    details: err.details !== undefined ? err.details : null,
  });
}
