import { pgDb } from '../postgresDatabase.js';
import { MemoryStorage } from '../memoryStorage.js';
import { logger } from '../logger.js';
import { validateGuildConfigOrThrow } from '../schemas.js';
import { getEconomyPrefix } from './keys.js';

class DatabaseWrapper {
    constructor() {
        this.initialized = false;
        this.db = null;
        this.useFallback = false;
        this.connectionType = 'none';
        this.degradedModeWarningShown = false;
        this.degradedReason = null;
    }

    async initialize() {
        if (this.initialized) {
            return;
        }

        try {
            logger.info('Attempting to connect to PostgreSQL...');
            const pgConnected = await pgDb.connect();
            if (pgConnected) {
                this.db = pgDb;
                this.connectionType = 'postgresql';
                this.degradedReason = null;
                logger.info('✅ PostgreSQL Database initialized - using persistent database');
                this.initialized = true;
                return;
            }

            const pgFailure = pgDb.getLastFailure?.();
            if (pgFailure?.reason === 'SCHEMA_VERSION_MISMATCH') {
                const schemaError = new Error(
                    `Schema version mismatch detected (${pgFailure.message}). Run migrations before startup.`,
                );
                schemaError.code = 'SCHEMA_VERSION_MISMATCH';
                throw schemaError;
            }
        } catch (error) {
            logger.warn('PostgreSQL connection failed:', error.message);

            if (error.code === 'SCHEMA_VERSION_MISMATCH') {
                throw error;
            }
        }

        this.db = new MemoryStorage();
        this.useFallback = true;
        this.connectionType = 'memory';
        this.degradedReason = 'POSTGRES_UNAVAILABLE';
        logger.warn('⚠️ DATABASE DEGRADED MODE ENABLED - Using in-memory storage (data will be lost on restart)');
        logger.warn('⚠️ Please check PostgreSQL connection and restart the bot when fixed');
        this.initialized = true;
        this.degradedModeWarningShown = true;
    }

    async set(key, value, ttl = null) {
        if (this.useFallback) {
            logger.debug(`[DEGRADED] Writing to memory: ${key}`);
        }

        if (typeof key === 'string' && /^guild:[^:]+:config$/.test(key)) {
            const guildId = key.split(':')[1];
            validateGuildConfigOrThrow(value, {
                guildId,
                errorCode: 'VALIDATION_FAILED',
            });
        }

        return this.db.set(key, value, ttl);
    }

    async setIfAbsent(key, value, ttl = 30) {
        if (this.db?.setIfAbsent) {
            return this.db.setIfAbsent(key, value, ttl);
        }
        return null;
    }

    async withTransaction(callback) {
        if (!this.db || this.useFallback) {
            throw new Error('Persistent PostgreSQL is unavailable for transactional operations');
        }
        if (typeof this.db.withTransaction !== 'function') {
            throw new Error('PostgreSQL transactions are unavailable');
        }
        return this.db.withTransaction(callback);
    }

    async getStrict(key, defaultValue = null) {
        if (!this.db || this.useFallback) {
            throw new Error('Persistent PostgreSQL is unavailable for strict data reads');
        }
        if (typeof this.db.getStrict !== 'function') {
            throw new Error('Strict database reads are unavailable');
        }
        return this.db.getStrict(key, defaultValue);
    }

    async getEconomyData(key, defaultValue = {}) {
        if (!this.db) {
            throw new Error('Database is not initialized');
        }
        if (this.useFallback) {
            throw new Error('Persistent PostgreSQL is unavailable for economy data reads');
        }
        if (typeof this.db.getEconomyDataStrict !== 'function') {
            throw new Error('Strict PostgreSQL economy reads are unavailable');
        }
        return this.db.getEconomyDataStrict(key, defaultValue);
    }

    async get(key, defaultValue = null) {
        return this.db.get(key, defaultValue);
    }

    async delete(key) {
        if (this.useFallback) {
            logger.debug(`[DEGRADED] Deleting from memory: ${key}`);
        }
        return this.db.delete(key);
    }

    async list(prefix) {
        return this.db.list(prefix);
    }

    async exists(key) {
        if (this.db.exists) {
            return this.db.exists(key);
        }
        const value = await this.db.get(key);
        return value !== null;
    }

    async increment(key, amount = 1) {
        if (this.useFallback) {
            logger.debug(`[DEGRADED] Incrementing in memory: ${key}`);
        }
        if (this.db.increment) {
            return this.db.increment(key, amount);
        }
        const current = await this.db.get(key, 0);
        const newValue = current + amount;
        await this.db.set(key, newValue);
        return newValue;
    }

    async decrement(key, amount = 1) {
        if (this.useFallback) {
            logger.debug(`[DEGRADED] Decrementing in memory: ${key}`);
        }
        if (this.db.decrement) {
            return this.db.decrement(key, amount);
        }
        const current = await this.db.get(key, 0);
        const newValue = current - amount;
        await this.db.set(key, newValue);
        return newValue;
    }

    async getEconomyLeaderboard(guildId) {
        if (!this.db) {
            return [];
        }

        if (!this.useFallback && typeof this.db.getEconomyLeaderboard === 'function') {
            return this.db.getEconomyLeaderboard(guildId);
        }

        const prefix = getEconomyPrefix(guildId);
        const keys = await this.db.list(prefix);
        const entries = await Promise.all(keys.map(async (key) => {
            const userId = key.slice(prefix.length);
            if (!userId) return null;

            const account = await this.db.get(key, {});
            const wallet = Number(account?.wallet ?? 0);
            const bank = Number(account?.bank ?? 0);
            return {
                userId,
                wallet: Number.isFinite(wallet) && wallet > 0 ? Math.floor(wallet) : 0,
                bank: Number.isFinite(bank) && bank > 0 ? Math.floor(bank) : 0,
            };
        }));

        return entries.filter(Boolean);
    }

    isDegraded() {
        return this.useFallback;
    }

    isAvailable() {
        return this.db && !this.useFallback;
    }

    getStatus() {
        return {
            initialized: this.initialized,
            connectionType: this.connectionType,
            isDegraded: this.useFallback,
            isAvailable: this.isAvailable(),
            degradedReason: this.degradedReason,
        };
    }

    getConnectionType() {
        return this.connectionType;
    }
}

export const db = new DatabaseWrapper();

export async function initializeDatabase() {
    try {
        logger.info('Initializing Database (PostgreSQL > Memory fallback)...');
        await db.initialize();
        logger.info('✅ Database initialized');
        return { db };
    } catch (error) {
        logger.error('❌ Database Initialization Error:', error);

        if (error.code === 'SCHEMA_VERSION_MISMATCH') {
            throw error;
        }

        return { db };
    }
}

export async function getFromDb(key, defaultValue = null) {
    try {
        const value = await db.get(key);
        return value === null ? defaultValue : value;
    } catch (error) {
        logger.error(`Error getting value for key ${key}:`, error);
        return defaultValue;
    }
}

export async function setInDb(key, value, ttl = null) {
    try {
        await db.set(key, value, ttl);
        return true;
    } catch (error) {
        logger.error(`Error setting value for key ${key}:`, error);
        return false;
    }
}

export async function deleteFromDb(key) {
    try {
        await db.delete(key);
        return true;
    } catch (error) {
        logger.error(`Error deleting key ${key}:`, error);
        return false;
    }
}
