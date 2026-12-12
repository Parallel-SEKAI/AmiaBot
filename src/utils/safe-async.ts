import logger from '../config/logger.js';

/**
 * 以“发出即不等待”的方式执行 Promise，同时确保任何 rejection 都会被记录而不是逃逸为 unhandledRejection。
 * 用于替代裸 `void promise`，避免运行期因未捕获异常导致进程退出。
 * @param promise 需要在后台执行的 Promise（或返回 Promise 的值）
 * @param context 日志上下文标签，用于定位来源
 */
export function safeVoid(promise: PromiseLike<unknown>, context: string): void {
  Promise.resolve(promise).then(undefined, (error: unknown) => {
    logger.error('[safe-async][%s] Unhandled async error: %s', context, error);
  });
}

/**
 * 包装一个异步函数，使其内部抛出的异常被捕获并记录，永不 reject。
 * 适用于 setTimeout / setInterval / EventEmitter 监听器等不会处理 rejected Promise 的场景。
 * @param fn 需要被保护的异步函数
 * @param context 日志上下文标签
 */
export function safeAsync<Args extends unknown[]>(
  fn: (...args: Args) => unknown,
  context: string
): (...args: Args) => Promise<void> {
  return async (...args: Args): Promise<void> => {
    try {
      await fn(...args);
    } catch (error: unknown) {
      logger.error(
        '[safe-async][%s] Unhandled async error: %s',
        context,
        error
      );
    }
  };
}

let globalHandlersInstalled = false;

/**
 * 注册进程级兜底处理器：记录未处理的 rejection 与未捕获异常，但不让进程退出。
 * 重复调用是安全的（只会注册一次）。
 */
export function installGlobalErrorHandlers(): void {
  if (globalHandlersInstalled) return;
  globalHandlersInstalled = true;

  process.on('unhandledRejection', (reason: unknown) => {
    logger.error('[process] Unhandled promise rejection: %s', reason);
  });

  process.on('uncaughtException', (error: Error) => {
    logger.error('[process] Uncaught exception: %s', error);
  });
}
