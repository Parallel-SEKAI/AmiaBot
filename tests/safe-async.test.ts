import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/config/logger.js', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import logger from '../src/config/logger.js';
import { safeVoid, safeAsync } from '../src/utils/safe-async.js';

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('safe-async', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('safeVoid', () => {
    it('logs rejection instead of leaking an unhandled rejection', async () => {
      const unhandled = vi.fn();
      process.on('unhandledRejection', unhandled);
      try {
        safeVoid(Promise.reject(new Error('boom')), 'test');
        await flush();
        expect(logger.error).toHaveBeenCalledTimes(1);
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
      }
    });

    it('does not log when the promise resolves', async () => {
      safeVoid(Promise.resolve('ok'), 'test');
      await flush();
      expect(logger.error).not.toHaveBeenCalled();
    });
  });

  describe('safeAsync', () => {
    it('passes arguments through and resolves', async () => {
      const fn = vi.fn().mockResolvedValue(undefined);
      await safeAsync(fn, 'test')(1, 'a');
      expect(fn).toHaveBeenCalledWith(1, 'a');
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('swallows async errors and logs them', async () => {
      const wrapped = safeAsync(async () => {
        throw new Error('async fail');
      }, 'test');
      await expect(wrapped()).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('swallows synchronous throws and logs them', async () => {
      const wrapped = safeAsync(() => {
        throw new Error('sync fail');
      }, 'test');
      await expect(wrapped()).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalledTimes(1);
    });
  });
});
