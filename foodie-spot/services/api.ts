// services/api.ts
import * as SecureStore from 'expo-secure-store';
import axios from 'axios';
import NetInfo from '@react-native-community/netinfo';

import { cache } from '@/services/cache';
import { storage, STORAGE_KEYS } from '@/services/storage';
import { Dish, Order, Restaurant, SearchFilters, User } from '@/types';
import log from './logger';

// ============================================
// Axios instance — exportée en default pour auth.ts
// ============================================
const api = axios.create({
    baseURL: 'http://localhost:4000',
    timeout: 10000,
    headers: {
        'Content-Type': 'application/json',
    },
});

// Intercepteur : inject le token JWT stocké dans SecureStore
api.interceptors.request.use(
    async (requestConfig) => {
        try {
            const token = await SecureStore.getItemAsync('auth_access_token');
            if (token) {
                requestConfig.headers.Authorization = `Bearer ${token}`;
            }
        } catch (e) {
            // SecureStore peut échouer sur web/simulateur — on ignore
        }
        return requestConfig;
    },
    (error) => Promise.reject(error)
);

// Intercepteur réponse : si 401, on nettoie le token
api.interceptors.response.use(
    (response) => response,
    async (error) => {
        if (error.response?.status === 401) {
            try {
                await SecureStore.deleteItemAsync('auth_access_token');
            } catch (_) {}
        }
        return Promise.reject(error);
    }
);

export default api;

// ============================================
// Helpers
// ============================================
const checkConnection = async (): Promise<boolean> => {
    const state = await NetInfo.fetch();
    return state.isConnected ?? false;
};

// Extrait le tableau de données depuis { success, data } ou directement
function extractData<T>(response: any): T {
    return response.data?.data ?? response.data;
}

// ============================================
// Mappers : back → types front
// ============================================
const PRICE_RANGE_MAP: Record<number, string> = { 1: '€', 2: '€€', 3: '€€€' };

function mapRestaurant(r: any): Restaurant {
    return {
        id: r.id,
        name: r.name,
        // Le back renvoie cuisine en tableau, le front attend une string
        cuisine: Array.isArray(r.cuisine) ? r.cuisine[0] : r.cuisine ?? '',
        description: r.description ?? '',
        image: r.image ?? '',
        rating: r.rating ?? 0,
        // reviewCount côté back, reviewsCount côté front
        reviewsCount: r.reviewCount ?? r.reviewsCount ?? 0,
        // deliveryTime est { min, max } côté back, number côté front
        deliveryTime:
            typeof r.deliveryTime === 'object'
                ? r.deliveryTime?.max ?? 30
                : r.deliveryTime ?? 30,
        distance: r.distance ?? 0,
        // priceRange est un number (1/2/3) côté back, '€'/'€€'/'€€€' côté front
        priceRange:
            typeof r.priceRange === 'number'
                ? PRICE_RANGE_MAP[r.priceRange] ?? '€€'
                : r.priceRange ?? '€€',
        address: r.address ?? '',
        phone: r.phone ?? '',
        coordinates: {
            latitude: r.latitude ?? r.coordinates?.latitude ?? 0,
            longitude: r.longitude ?? r.coordinates?.longitude ?? 0,
        },
        isOpen: r.isOpen ?? true,
        isFavorite: r.isFavorite ?? false,
    };
}

function mapDish(item: any, restaurantId: string): Dish {
    return {
        id: item.id,
        resurantId: restaurantId,
        name: item.name ?? '',
        description: item.description ?? '',
        price: item.price ?? 0,
        image: item.image ?? '',
        category: item.category ?? '',
        allergens: item.allergens ?? [],
        isAvailable: item.isAvailable ?? true,
    };
}

function mapOrder(o: any): Order {
    // Adresse : le back envoie un objet, le front attend une string
    const deliveryAddress =
        typeof o.deliveryAddress === 'string'
            ? o.deliveryAddress
            : o.deliveryAddress
            ? `${o.deliveryAddress.street}, ${o.deliveryAddress.city}`
            : '';

    return {
        id: o.id,
        restaurantId: o.restaurantId,
        restaurantName: o.restaurantName ?? '',
        items: (o.items ?? []).map((item: any) => ({
            dish: {
                id: item.menuItemId ?? item.menuItem?.id ?? '',
                resurantId: o.restaurantId,
                name: item.menuItem?.name ?? '',
                description: '',
                price: item.menuItem?.price ?? 0,
                image: item.menuItem?.image ?? '',
                category: '',
                isAvailable: true,
            },
            quantity: item.quantity ?? 1,
        })),
        total: o.total ?? 0,
        deliveryFee: o.deliveryFee ?? 0,
        status: o.status as Order['status'],
        createdAt: new Date(o.createdAt),
        estimatedDeliveryTime: o.estimatedDelivery
            ? new Date(o.estimatedDelivery)
            : undefined,
        deliveryAddress,
        driverInfo: o.driverInfo
            ? {
                  name: o.driverInfo.name ?? '',
                  phone: o.driverInfo.phone ?? '',
                  photo: o.driverInfo.avatar ?? o.driverInfo.photo,
              }
            : undefined,
    };
}

// ============================================
// API Restaurants
// ============================================
export const restaurantAPI = {
    async getRestaurants(filters?: SearchFilters): Promise<Restaurant[]> {
        try {
            const response = await api.get('/restaurants', { params: filters });
            const data = extractData<any[]>(response);
            const restaurants = Array.isArray(data) ? data.map(mapRestaurant) : [];
            await cache.set('restaurants', restaurants);
            return restaurants;
        } catch (error) {
            log.error('Failed to fetch restaurants', error);
            const cached = await cache.get<Restaurant[]>('restaurants');
            return cached ?? [];
        }
    },

    async searchRestaurants(query: string): Promise<Restaurant[]> {
        try {
            const response = await api.get('/restaurants/search', {
                params: { q: query },
            });
            const data = extractData<any[]>(response);
            return Array.isArray(data) ? data.map(mapRestaurant) : [];
        } catch (error) {
            log.error('Failed to search restaurants', error);
            return [];
        }
    },

    async getRestaurantById(id: string): Promise<Restaurant | null> {
        try {
            const response = await api.get(`/restaurants/${id}`);
            const data = extractData<any>(response);
            if (!data) return null;
            const restaurant = mapRestaurant(data);
            await cache.set(`restaurant_${id}`, restaurant);
            return restaurant;
        } catch (error) {
            log.error(`Failed to fetch restaurant ${id}`, error);
            return (await cache.get<Restaurant>(`restaurant_${id}`)) ?? null;
        }
    },

    // Le back renvoie un tableau de CATÉGORIES { id, name, items: [...plats] }
    // → on aplatit en Dish[]
    async getMenu(restaurantId: string): Promise<Dish[]> {
        try {
            const response = await api.get(`/restaurants/${restaurantId}/menu`);
            const data = extractData<any[]>(response);

            let dishes: Dish[] = [];
            if (Array.isArray(data)) {
                if (data.length > 0 && Array.isArray(data[0]?.items)) {
                    // Format catégories imbriquées
                    dishes = data.flatMap((category: any) =>
                        (category.items ?? []).map((item: any) =>
                            mapDish(item, restaurantId)
                        )
                    );
                } else {
                    // Format plat plat (compatibilité)
                    dishes = data.map((item: any) => mapDish(item, restaurantId));
                }
            }
            await cache.set(`menu_${restaurantId}`, dishes);
            return dishes;
        } catch (error) {
            log.error(`Failed to fetch menu for restaurant ${restaurantId}`, error);
            return (await cache.get<Dish[]>(`menu_${restaurantId}`)) ?? [];
        }
    },
};

// ============================================
// API Utilisateur
// ============================================
export const userAPI = {
    // Lecture depuis SecureStore (même endroit que auth.ts)
    async getCurrentUser(): Promise<User | null> {
        try {
            const userJson = await SecureStore.getItemAsync('auth_user');
            return userJson ? (JSON.parse(userJson) as User) : null;
        } catch {
            return null;
        }
    },

    async toggleFavorite(restaurantId: string): Promise<void> {
        await api.post(`/user/favorites/${restaurantId}`);
    },

    async updateProfile(updates: Partial<User>): Promise<User> {
        const response = await api.patch('/user/profile', updates);
        const user = extractData<User>(response);
        // Synchroniser dans SecureStore pour getCurrentUser()
        await SecureStore.setItemAsync('auth_user', JSON.stringify(user));
        return user;
    },

    async logout(): Promise<void> {
        try {
            await api.post('/auth/logout');
        } catch (_) {}
        // Nettoyage local complet
        await SecureStore.deleteItemAsync('auth_access_token');
        await SecureStore.deleteItemAsync('auth_refresh_token');
        await SecureStore.deleteItemAsync('auth_user');
        await storage.removeItem(STORAGE_KEYS.USER);
        await storage.removeItem(STORAGE_KEYS.AUTH_TOKEN);
        await cache.clearAll();
        log.info('User logged out, cache cleared');
    },
};

// ============================================
// API Commandes
// ============================================
export const orderAPI = {
    async getOrders(): Promise<Order[]> {
        try {
            const response = await api.get('/orders');
            const data = extractData<any[]>(response);
            return Array.isArray(data) ? data.map(mapOrder) : [];
        } catch (error) {
            log.error('Failed to fetch orders', error);
            return [];
        }
    },

    async getOrderById(id: string): Promise<Order | null> {
        try {
            const response = await api.get(`/orders/${id}`);
            const data = extractData<any>(response);
            return data ? mapOrder(data) : null;
        } catch (error) {
            log.error(`Failed to fetch order ${id}`, error);
            return null;
        }
    },

    // Stub pour le hook use-offline (aucune commande offline à sync)
    async syncOfflineOrders(): Promise<void> {
        await storage.removeItem(STORAGE_KEYS.OFFLINE_ORDERS);
    },
};

// ============================================
// API Upload
// ============================================
export const uploadAPI = {
    async uploadImage(uri: string, type: 'profile' | 'review'): Promise<string> {
        const formData = new FormData();
        formData.append('image', {
            uri,
            name: `${type}_${Date.now()}.jpg`,
            type: 'image/jpeg',
        } as any);

        const response = await api.post('/upload', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
        });

        return response.data?.url ?? response.data?.data?.url ?? '';
    },
};