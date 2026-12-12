import { initDb } from './service/db.js';
import pool from './service/db.js';
import logger from './config/logger.js';
import { init as initFeatures } from './features/index.js';
import { onebot } from './onebot/index.js';
import { startHealthCheckServer } from './server/health.js';
import { installGlobalErrorHandlers } from './utils/safe-async.js';

// 进程级兜底：记录未处理的 rejection / 异常，避免单个功能出错导致整个 Bot 退出
installGlobalErrorHandlers();

/**
 * 应用程序主入口函数
 * 负责顺序初始化数据库、功能模块并启动 OneBot 客户端
 */
async function main(): Promise<void> {
  await initDb();
  await initFeatures();
  await onebot.run();
  await startHealthCheckServer(onebot, pool);
}

main().catch((e) => {
  logger.error('[main] Fatal error during startup: %s', e);
  process.exit(1);
});
