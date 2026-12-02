# Atelier Valenti Milano — Frontend Integration Guide

**Document Version:** 1.0.0  
**Target Environments:** Next.js (App Router / Pages), React SPA (Vite), React Native, Vue/Nuxt  
**Recommended HTTP Client:** Axios v1.6+  
**Audience:** Storefront Frontend Engineers, Admin Panel Engineers, Mobile Integrators, AI Agents

---

## 1. Quick Start & Client Architecture

To interact with the Atelier Valenti Milano backend cleanly, the frontend application should maintain **two separate Axios instances**:
1. `publicApi`: For public Storefront visitors (injects `x-market` regional pricing headers, does not require auth tokens, handles storefront caching).
2. `adminApi`: For Admin Panel dashboard users (injects `Authorization: Bearer <token>`, `withCredentials: true`, and features an automatic silent token refresh queue).

---

## 2. Production Axios Configuration

### 2.1 Complete TypeScript / JavaScript Client Setup

Create `src/api/client.ts` (or `.js`):

```typescript
import axios, { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from 'axios';

// Base URL resolution: Environment variable with local fallback
const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL ||
  process.env.VITE_API_URL ||
  'http://localhost:5000/api/v1';

// -------------------------------------------------------------
// 1. Public Storefront Client
// -------------------------------------------------------------
export const publicApi: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
});

// Storefront Request Interceptor: Attach Regional Market
publicApi.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  // Read market from localStorage, cookie, or state store (PK, IT, or GLOBAL)
  const currentMarket =
    (typeof window !== 'undefined' && localStorage.getItem('valenti_market')) || 'GLOBAL';
  
  config.headers['x-market'] = currentMarket;
  return config;
});

// -------------------------------------------------------------
// 2. Admin Panel Client
// -------------------------------------------------------------
export const adminApi: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  timeout: 25000,
  withCredentials: true, // Sends and receives HttpOnly cookies
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  },
});

// State tracker for silent token refresh
let isRefreshing = false;
let failedQueue: Array<{
  resolve: (token: string) => void;
  reject: (error: any) => void;
}> = [];

const processQueue = (error: any, token: string | null = null) => {
  failedQueue.forEach((prom) => {
    if (error) {
      prom.reject(error);
    } else if (token) {
      prom.resolve(token);
    }
  });
  failedQueue = [];
};

// Admin Request Interceptor: Attach Access Token
adminApi.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem('admin_access_token');
      if (token) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Admin Response Interceptor: Silent Refresh on Expiry
adminApi.interceptors.response.use(
  (response) => response,
  async (error: AxiosError<any>) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

    // Detect Token Expired condition from backend envelope
    const isTokenExpired =
      error.response?.status === 401 &&
      (error.response?.data?.errorCode === 'ERR_TOKEN_EXPIRED' ||
        error.response?.data?.message?.toLowerCase().includes('expired'));

    if (isTokenExpired && !originalRequest._retry) {
      if (isRefreshing) {
        // Queue concurrent requests until refresh completes
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        })
          .then((token) => {
            originalRequest.headers.Authorization = `Bearer ${token}`;
            return adminApi(originalRequest);
          })
          .catch((err) => Promise.reject(err));
      }

      originalRequest._retry = true;
      isRefreshing = true;

      try {
        const refreshToken =
          typeof window !== 'undefined'
            ? localStorage.getItem('admin_refresh_token')
            : null;

        // Invoke refresh endpoint
        const { data } = await axios.post(
          `${API_BASE_URL}/admin/auth/refresh`,
          { refreshToken },
          { withCredentials: true }
        );

        const newAccessToken = data.data.accessToken;
        const newRefreshToken = data.data.refreshToken;

        if (typeof window !== 'undefined') {
          localStorage.setItem('admin_access_token', newAccessToken);
          if (newRefreshToken) {
            localStorage.setItem('admin_refresh_token', newRefreshToken);
          }
        }

        adminApi.defaults.headers.common.Authorization = `Bearer ${newAccessToken}`;
        originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;

        processQueue(null, newAccessToken);
        return adminApi(originalRequest);
      } catch (refreshErr) {
        processQueue(refreshErr, null);
        // Wipe local storage and redirect to login
        if (typeof window !== 'undefined') {
          localStorage.removeItem('admin_access_token');
          localStorage.removeItem('admin_refresh_token');
          window.location.href = '/admin/login';
        }
        return Promise.reject(refreshErr);
      } finally {
        isRefreshing = false;
      }
    }

    return Promise.reject(error);
  }
);
```

---

## 3. Storefront Integration Examples

### 3.1 Fetching Published Mega Menu Navigation
```typescript
import { publicApi } from '@/api/client';

export async function getMegaMenu(department: 'men' | 'women' = 'men') {
  const response = await publicApi.get('/navigation/mega-menu', {
    params: { department },
  });
  return response.data.data;
}
```

### 3.2 Product Listing with Filtering & Market Pricing
```typescript
import { publicApi } from '@/api/client';

export interface ProductFilterParams {
  category?: string;
  gender?: 'men' | 'women' | 'unisex';
  minPrice?: number;
  maxPrice?: number;
  leatherType?: string;
  sizes?: string[];
  sort?: string;
  page?: number;
  limit?: number;
}

export async function getProducts(filters: ProductFilterParams) {
  const response = await publicApi.get('/products', {
    params: {
      ...filters,
      sizes: filters.sizes?.join(','),
    },
  });
  return {
    products: response.data.data,
    pagination: response.data.pagination,
  };
}
```

### 3.3 Fetching Single Product Details with Market Resolution
```typescript
import { publicApi } from '@/api/client';

export async function getProductDetails(slug: string) {
  const response = await publicApi.get(`/products/${slug}`);
  const product = response.data.data;

  // Resolved market pricing is conveniently extracted:
  const { amount, currency, symbol, saleAmount, isDiscounted } = product.resolvedPrice;
  
  return { product, pricing: { amount, currency, symbol, saleAmount, isDiscounted } };
}
```

### 3.4 Submitting a Bespoke Atelier Commission
```typescript
import { publicApi } from '@/api/client';

export async function submitBespokeCommission(dossier: {
  silhouetteId: string;
  leatherId: string;
  colorId: string;
  liningId: string;
  hardwareId: string;
  monogramText?: string;
  customer: { name: string; email: string; phone?: string };
  measurements?: Record<string, number>;
  notes?: string;
}) {
  const response = await publicApi.post('/customization/commissions', dossier);
  return response.data;
}
```

---

## 4. Admin Panel Integration Examples

### 4.1 Admin Login Flow
```typescript
import { adminApi } from '@/api/client';

export async function loginAdmin(credentials: { email: string; password: string }) {
  const response = await adminApi.post('/admin/auth/login', credentials);
  const { admin, accessToken, refreshToken } = response.data.data;

  localStorage.setItem('admin_access_token', accessToken);
  localStorage.setItem('admin_refresh_token', refreshToken);
  localStorage.setItem('admin_user', JSON.stringify(admin));

  return admin;
}
```

### 4.2 Product Creation with Multipart Form Data & Images
```typescript
import { adminApi } from '@/api/client';

export async function createProductWithMedia(productData: any, imageFiles: File[]) {
  // Option A: Upload files first to get Cloudinary URLs (Recommended)
  const uploadedImages = [];
  for (const file of imageFiles) {
    const formData = new FormData();
    formData.append('file', file);
    const uploadRes = await adminApi.post('/admin/media/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    uploadedImages.push({
      url: uploadRes.data.data.url,
      isPrimary: uploadedImages.length === 0,
    });
  }

  // Submit complete JSON payload
  const payload = {
    ...productData,
    images: uploadedImages,
  };

  const response = await adminApi.post('/admin/products', payload);
  return response.data.data;
}
```

### 4.3 Navigation CMS Management (Menus & Sections)
```typescript
import { adminApi } from '@/api/client';

// 1. Create a new Navigation Menu (e.g. Autumn/Winter Men)
export async function createNavigationMenu(menuData: {
  name: string;
  department: string;
  menuKey: string;
  description?: string;
}) {
  const res = await adminApi.post('/admin/navigation/menus', menuData);
  return res.data.data;
}

// 2. Add a Section to the Menu
export async function addNavigationSection(menuId: string, section: {
  name: string;
  slug?: string;
  sortOrder?: number;
}) {
  const res = await adminApi.post(`/admin/navigation/menus/${menuId}/sections`, section);
  return res.data.data;
}

// 3. Publish Menu to Storefront
export async function publishNavigationMenu(menuId: string) {
  const res = await adminApi.post(`/admin/navigation/menus/${menuId}/publish`, {
    action: 'publish',
  });
  return res.data;
}
```

---

## 5. Standard Error Handling Pattern

The backend emits structured errors adhering to the `ApiResponse` envelope. You can write a centralized error extractor:

```typescript
import { AxiosError } from 'axios';

export interface ApiErrorResponse {
  success: false;
  message: string;
  errorCode: string;
  statusCode: number;
  details?: Array<{ field?: string; message: string }>;
}

export function parseApiError(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const axiosError = error as AxiosError<ApiErrorResponse>;
    const responseData = axiosError.response?.data;

    if (responseData) {
      if (responseData.details && responseData.details.length > 0) {
        return responseData.details.map((d) => d.message).join('; ');
      }
      return responseData.message || 'An unexpected server error occurred.';
    }

    if (axiosError.request) {
      return 'Database service or API server is unreachable. Please verify network connectivity.';
    }
  }

  return error instanceof Error ? error.message : 'Unknown error occurred';
}
```
