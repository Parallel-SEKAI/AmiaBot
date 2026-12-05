/**
 * db.ts 查询封装参数化安全测试
 *
 * 覆盖 src/service/db.ts 的导出查询函数：
 * checkFeatureEnabled / setFeatureEnabled / getGameState / setGameState /
 * deleteGameState / initDb
 *
 * 断言所有用户输入（群号、功能名、开关值、游戏数据）均通过
 * pool.query(text, values) 的 $n 占位符传递，SQL 文本中不含动态拼接值。
 * 这是安全审查的固化测试。
 *
 * 外部依赖处理：
 * - config 通过 vi.mock 替换（避免读取真实 .env 并创建真实 Pool）
 * - pg 模块通过 vi.mock 替换为轻量假 Pool（不建立任何连接）
 */
import { describe, it, expect, vi, beforeEach, Mock } from 'vitest';

vi.mock('../src/config/index.js', () => ({
  config: {
    db: { host: '', port: 0, name: '', user: '', password: '' },
    featuresDefaultEnabled: true,
  },
}));

vi.mock('../src/config/logger.js', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

const queryMock = vi.hoisted(() => vi.fn());

vi.mock('pg', () => {
  class FakePool {
    public on(): void {}
    public async query(...args: unknown[]): Promise<unknown> {
      return queryMock(...args);
    }
  }
  return {
    default: {
      Pool: FakePool,
      types: { setTypeParser: (): void => undefined },
    },
  };
});

import {
  checkFeatureEnabled,
  setFeatureEnabled,
  getGameState,
  setGameState,
  deleteGameState,
  initDb,
} from '../src/service/db.js';

describe('db.ts 全部查询走参数化传值', () => {
  beforeEach(() => {
    queryMock.mockReset();
    queryMock.mockResolvedValue({ rows: [] });
  });

  it('checkFeatureEnabled：$1=group $2=feature，结果缓存后不再查询', async () => {
    queryMock.mockResolvedValue({ rows: [{ is_enabled: true }] });

    const first = await checkFeatureEnabled(100, 'bilibili');
    expect(first).toBe(true);

    const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('WHERE group_id = $1 AND feature_name = $2');
    expect(params).toEqual([100, 'bilibili']);

    // 第二次命中内存缓存，不产生新查询
    await checkFeatureEnabled(100, 'bilibili');
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it('checkFeatureEnabled：无记录时返回全局默认值', async () => {
    queryMock.mockResolvedValue({ rows: [] });

    await expect(checkFeatureEnabled(100, 'bilibili')).resolves.toBe(true);
  });

  it('checkFeatureEnabled：不同群/功能的缓存互相隔离', async () => {
    queryMock.mockResolvedValue({ rows: [{ is_enabled: false }] });

    await checkFeatureEnabled(100, 'dice');

    await checkFeatureEnabled(200, 'dice');
    expect(queryMock).toHaveBeenCalledTimes(2);

    const [, params2] = queryMock.mock.calls[1] as [string, unknown[]];
    expect(params2).toEqual([200, 'dice']);
  });

  it('checkFeatureEnabled 写入缓存后 setFeatureEnabled 更新同一缓存键', async () => {
    queryMock.mockResolvedValue({ rows: [{ is_enabled: false }] });
    await checkFeatureEnabled(300, 'wordle'); // 缓存 false
    queryMock.mockClear();

    await setFeatureEnabled(300, 'wordle', true);
    // on/off 切换后立即读取应命中新值（不再发查询）
    await expect(checkFeatureEnabled(300, 'wordle')).resolves.toBe(true);
    // 只有 setFeatureEnabled 的一次查询
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it('setFeatureEnabled：$1/$2/$3 = group/feature/enabled', async () => {
    await setFeatureEnabled(100, 'dice', false);

    const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain(
      'INSERT INTO group_features (group_id, feature_name, is_enabled)'
    );
    expect(sql).toContain('VALUES ($1, $2, $3)');
    expect(params).toEqual([100, 'dice', false]);
  });

  it('getGameState：$1=group $2=gameType', async () => {
    await getGameState(100, 'guess-card');

    const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('WHERE group_id = $1 AND game_type = $2');
    expect(params).toEqual([100, 'guess-card']);
  });

  it('setGameState：gameType 与 JSON 化的 answerData 均为参数', async () => {
    await setGameState(100, 'wordle', { answer: ['word'] });

    const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('VALUES ($1, $2, $3)');
    expect(params).toEqual([100, 'wordle', '{"answer":["word"]}']);
  });

  it('deleteGameState：$1=group $2=gameType', async () => {
    await deleteGameState(100, 'wordle');

    const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('DELETE FROM amia_game_state');
    expect(sql).toContain('WHERE group_id = $1 AND game_type = $2');
    expect(params).toEqual([100, 'wordle']);
  });

  it('initDb：读取仓库内 init.sql 并以单参数-less query 执行', async () => {
    const fsReal = await import('fs/promises');
    const initSqlReal = await fsReal.readFile('db/init.sql', 'utf8');

    await initDb();

    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql, params] = queryMock.mock.calls[0] as [string, unknown[]];
    // initSql 是静态脚本文件，不含用户输入，允许无参数调用
    expect(params).toBeUndefined();
    // 内容即磁盘中 init.sql 原文
    expect(sql).toBe(initSqlReal);
  });

  it('所有携带用户输入的查询：SQL 文本中不出现输入值', async () => {
    const markerGroup = 987654321;
    const markerFeature = "evil'; DROP TABLE group_features; --";

    // 注意：不使用 mockClear——累积全部调用后统一断言
    await checkFeatureEnabled(markerGroup, markerFeature);
    await setFeatureEnabled(markerGroup, markerFeature, true);
    await getGameState(markerGroup, markerFeature);
    await setGameState(markerGroup, markerFeature, { x: 1 });
    await deleteGameState(markerGroup, markerFeature);

    // checkFeatureEnabled 1 次 + set/get/setState/delete 各 1 次 = 5 次
    expect(queryMock).toHaveBeenCalledTimes(5);
    for (const call of queryMock.mock.calls) {
      const sql = String(call[0]);
      // 注入串完整地作为参数值传入，SQL 文本保持占位符形态
      expect(sql).not.toContain('DROP TABLE');
      expect(Array.isArray(call[1])).toBe(true);
      expect(call[1]).toContain(markerFeature);
    }
  });
});

// 抑制未使用变量 lint（queryMock 在 vi.mock 闭包内使用）
void (queryMock as unknown as Mock);
