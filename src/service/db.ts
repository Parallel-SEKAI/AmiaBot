import pkg from 'pg';
const { Pool, types } = pkg;
import type { PoolConfig } from 'pg';
import * as fs from 'fs/promises';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { config } from '../config/index.js';
import logger from '../config/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TIMESTAMP_OID = 1114;

types.setTypeParser(TIMESTAMP_OID, (value: string) => new Date(`${value}Z`));

// 数据库连接配置
const dbConfig: PoolConfig = {
  host: config.db.host,
  port: config.db.port,
  database: config.db.name,
  user: config.db.user,
  password: config.db.password,
  options: '-c timezone=UTC',
  // 连接超时设置
  connectionTimeoutMillis: 5000,
  // 客户端超时设置
  idleTimeoutMillis: 30000,
  // 最大连接数
  max: 10,
};

// 创建连接池
const pool = new Pool(dbConfig);

// 功能开关缓存: key = `${groupId}:${featureName}`, value = boolean
const featureEnabledCache = new Map<string, boolean>();

// 监听连接池错误事件
// pg 的连接池会自行丢弃出错的空闲连接，并在下次查询时创建新连接。
// 因此这里只记录日志：不能销毁或重新创建连接池，否则其他模块持有的
// `export default pool` 引用会指向已关闭的旧连接池，导致后续查询持续失败。
pool.on('error', (err) => {
  logger.error('[db] Idle database client error: %s', err);
});

// 监听连接池获取连接事件
pool.on('connect', () => {
  logger.info('[db] Database connected successfully');
});

export default pool;

/**
 * 初始化数据库
 * 读取并执行 db/init.sql 脚本以建立基础表结构
 */
export async function initDb() {
  const initSqlPath = path.resolve(__dirname, '../../db/init.sql');
  const initSql = await fs.readFile(initSqlPath, 'utf8');
  await pool.query(initSql);
}

/**
 * 检查特定功能在指定群组中是否开启
 * @param groupId 群组 QQ 号
 * @param feature 功能模块名称
 * @returns 是否开启（若无记录则遵循默认配置）
 */
export async function checkFeatureEnabled(groupId: number, feature: string) {
  const cacheKey = `${groupId}:${feature}`;
  if (featureEnabledCache.has(cacheKey)) {
    return featureEnabledCache.get(cacheKey)!;
  }

  const query = `
    SELECT is_enabled
    FROM group_features
    WHERE group_id = $1 AND feature_name = $2
  `;
  const result = await pool.query(query, [groupId, feature]);
  const isEnabled =
    result.rows.length > 0
      ? result.rows[0].is_enabled
      : config.featuresDefaultEnabled;

  featureEnabledCache.set(cacheKey, isEnabled);
  return isEnabled;
}

/**
 * 设置群组中功能模块的开关状态
 * @param groupId 群组 QQ 号
 * @param feature 功能模块名称
 * @param enabled 目标状态
 */
export async function setFeatureEnabled(
  groupId: number,
  feature: string,
  enabled: boolean
) {
  const query = `
    INSERT INTO group_features (group_id, feature_name, is_enabled)
    VALUES ($1, $2, $3)
    ON CONFLICT (group_id, feature_name)
    DO UPDATE SET is_enabled = EXCLUDED.is_enabled
  `;
  await pool.query(query, [groupId, feature, enabled]);

  // 更新缓存
  const cacheKey = `${groupId}:${feature}`;
  featureEnabledCache.set(cacheKey, enabled);
}

export async function getGameState(groupId: number, gameType: string) {
  const query = `
    SELECT answer_data, start_time
    FROM amia_game_state
    WHERE group_id = $1 AND game_type = $2
  `;
  const result = await pool.query(query, [groupId, gameType]);
  return result.rows[0];
}

export async function setGameState(
  groupId: number,
  gameType: string,
  answerData: unknown
) {
  const query = `
    INSERT INTO amia_game_state (group_id, game_type, answer_data)
    VALUES ($1, $2, $3)
    ON CONFLICT (group_id, game_type)
    DO UPDATE SET answer_data = EXCLUDED.answer_data, start_time = CURRENT_TIMESTAMP
  `;
  await pool.query(query, [groupId, gameType, JSON.stringify(answerData)]);
}

export async function deleteGameState(groupId: number, gameType: string) {
  const query = `
    DELETE FROM amia_game_state
    WHERE group_id = $1 AND game_type = $2
  `;
  await pool.query(query, [groupId, gameType]);
}
