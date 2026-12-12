/**
 * SocialService 查询逻辑单元测试
 *
 * 覆盖 src/service/social.ts：
 * - 所有 SQL 均通过 pool.query(text, values) 参数化形式调用（$n 占位符，
 *   无字符串拼接）——安全审查确认过的安全点，以测试固化
 * - 参数顺序：$n 编号与 values 数组顺序符合 Postgres 语义
 * - sortUsers 强制 A < B 排序（关系记录唯一性）
 * - marry 幂等性 / 指定目标校验 / 权重抽取
 * - gift 冷却与惊喜分支
 * - divorce penalty 计算
 *
 * 外部依赖处理：
 * - DB pool 通过 vi.mock 模拟（返回假 rows，不连接真实数据库）
 * - onebot 通过 vi.mock 模拟（qq 与 get_group_member_list）
 */
import { describe, it, expect, vi, beforeEach, Mock } from 'vitest';

vi.mock('../src/service/db.js', () => ({
  default: { query: vi.fn() },
}));

vi.mock('../src/onebot/index.js', () => ({
  onebot: {
    qq: 9999,
    action: vi.fn(),
  },
}));

import pool from '../src/service/db.js';
import { onebot } from '../src/onebot/index.js';
import { SocialService } from '../src/service/social.js';

const queryMock = pool.query as unknown as Mock;
const actionMock = onebot.action as unknown as Mock;

/** 提取 nth 次调用的 [sql, params] */
function nthCall(index: number): [string, unknown[]] {
  const call = queryMock.mock.calls[index];
  return [call[0] as string, call[1] as unknown[]];
}

describe('SocialService 参数化查询安全性', () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it('所有 pool.query 调用均为 (text, values) 两参数形式，无裸字符串拼接', async () => {
    // 驱动一次完整的 marry 流程（rows 需保证 addFavorability 能取到值）
    queryMock.mockResolvedValue({ rows: [{ favorability: 100 }] });
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    actionMock.mockResolvedValue({ data: [{ user_id: 1002 }] });

    await SocialService.marry(100, 1001);

    expect(queryMock.mock.calls.length).toBeGreaterThan(0);
    for (const call of queryMock.mock.calls) {
      // 第二参数必须是数组（参数化占位符 $n 的值）
      expect(Array.isArray(call[1])).toBe(true);
      // SQL 文本不包含任何动态拼接的用户输入痕迹（QQ 号不会出现在 SQL 文本中）
      expect(String(call[0])).not.toContain('1001');
    }

    vi.restoreAllMocks();
  });

  it('getTodayPartner 的 $1/$2 与 [groupId, userId] 顺序一致', async () => {
    queryMock.mockResolvedValue({ rows: [] });

    await SocialService.getTodayPartner(200, 1001);

    const [sql, params] = nthCall(0);
    expect(sql).toContain('WHERE group_id = $1');
    expect(sql).toContain('(user_id = $2 OR target_id = $2)');
    expect(params).toEqual([200, 1001]);
  });

  it('getLeaderboard 固化 LIMIT 10 与参数顺序', async () => {
    queryMock.mockResolvedValue({ rows: [] });

    await SocialService.getLeaderboard(200, 1001);

    const [sql, params] = nthCall(0);
    expect(sql).toContain('LIMIT 10');
    expect(sql).toContain(
      'WHERE group_id = $1 AND (user_id_a = $2 OR user_id_b = $2)'
    );
    expect(params).toEqual([200, 1001]);
  });
});

describe('SocialService.getTodayPartner', () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it('无记录时返回 null', async () => {
    queryMock.mockResolvedValue({ rows: [] });
    await expect(SocialService.getTodayPartner(1, 1001)).resolves.toBeNull();
  });

  it('发起者是 user_id 时返回 target_id', async () => {
    queryMock.mockResolvedValue({
      rows: [{ user_id: 1001, target_id: 2002 }],
    });
    await expect(SocialService.getTodayPartner(1, 1001)).resolves.toBe(2002);
  });

  it('发起者是 target_id 时返回 user_id', async () => {
    queryMock.mockResolvedValue({
      rows: [{ user_id: 1001, target_id: 2002 }],
    });
    await expect(SocialService.getTodayPartner(1, 2002)).resolves.toBe(1001);
  });

  it('DB 返回字符串 ID 时转换为数字', async () => {
    queryMock.mockResolvedValue({
      rows: [{ user_id: '1001', target_id: '2002' }],
    });
    await expect(SocialService.getTodayPartner(1, 2002)).resolves.toBe(1001);
  });
});

describe('SocialService.getLeaderboard', () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it('映射对方 ID、tag 默认空数组、按好感度原样透传', async () => {
    queryMock.mockResolvedValue({
      rows: [
        {
          user_id_a: 111,
          user_id_b: 222,
          favorability: 50,
          tags: ['挚友'],
          updated_at: '2024-01-01',
        },
        {
          user_id_a: 333,
          user_id_b: 111,
          favorability: 30,
          tags: null,
          updated_at: '2024-01-02',
        },
      ],
    });

    const result = await SocialService.getLeaderboard(1, 111);

    expect(result).toEqual([
      {
        userId: 222,
        favorability: 50,
        tags: ['挚友'],
        updatedAt: '2024-01-01',
      },
      {
        userId: 333,
        favorability: 30,
        tags: [],
        updatedAt: '2024-01-02',
      },
    ]);
  });
});

describe('SocialService.marry', () => {
  beforeEach(() => {
    queryMock.mockReset();
    actionMock.mockReset();
  });

  it('今日已匹配时直接返回旧结果（幂等）', async () => {
    queryMock.mockResolvedValue({
      rows: [{ user_id: 1001, target_id: 2002, favorability: 88 }],
    });

    const result = await SocialService.marry(1, 1001);

    expect(result).toEqual({
      targetId: 2002,
      isNew: false,
      favorability: 88,
      success: true,
    });
    // 幂等路径只应有一次查询（不写入新互动）
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it('指定娶自己返回 INVALID_TARGET', async () => {
    queryMock.mockResolvedValue({ rows: [] });

    const result = await SocialService.marry(1, 1001, 1001);
    expect(result).toEqual({ success: false, reason: 'INVALID_TARGET' });
    // 校验在 getTodayPartner 查询之前完成
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it('指定娶机器人返回 INVALID_TARGET', async () => {
    queryMock.mockResolvedValue({ rows: [] });

    const result = await SocialService.marry(1, 1001, 9999);
    expect(result).toEqual({ success: false, reason: 'INVALID_TARGET' });
  });

  it('指定对象今日已被娶返回 TARGET_TAKEN', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [] }) // marry checkQuery：无今日记录
      .mockResolvedValueOnce({
        rows: [{ user_id: 3003, target_id: 2002 }], // 对象已与他人匹配
      });

    const result = await SocialService.marry(1, 1001, 2002);
    expect(result).toEqual({ success: false, reason: 'TARGET_TAKEN' });
  });

  it('50% 概率被拒绝返回 REJECTED', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [] }) // marry checkQuery
      .mockResolvedValueOnce({ rows: [] }); // 对象今日无匹配
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.3); // < 0.5 拒绝

    const result = await SocialService.marry(1, 1001, 2002);
    expect(result).toEqual({ success: false, reason: 'REJECTED' });

    randomSpy.mockRestore();
  });

  it('指定对象成功：写入互动并增加好感，INSERT 参数顺序正确', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [] }) // marry checkQuery
      .mockResolvedValueOnce({ rows: [] }) // 对象今日无匹配
      .mockResolvedValueOnce({ rows: [] }) // INSERT 互动记录
      .mockResolvedValueOnce({ rows: [{ favorability: 100 }] }); // addFavorability RETURNING
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.9); // >= 0.5 成功

    const result = await SocialService.marry(1, 1001, 2002);

    expect(result).toEqual({
      targetId: 2002,
      isNew: true,
      bonus: expect.any(Number),
      favorability: 100,
      success: true,
    });

    // 第 3 次调用：INSERT user_daily_interactions，$1=group $2=user $3=target
    const [insertSql, insertParams] = nthCall(2);
    expect(insertSql).toContain(
      "INSERT INTO user_daily_interactions (group_id, user_id, interaction_type, target_id) VALUES ($1, $2, 'MARRY', $3)"
    );
    expect(insertParams).toEqual([1, 1001, 2002]);

    // 第 4 次调用：addFavorability，sortUsers 强制小 ID 在前
    const [favorSql, favorParams] = nthCall(3);
    expect(favorSql).toContain('INSERT INTO user_relationships');
    expect(favorSql).toContain(
      'DO UPDATE SET favorability = LEAST(5000, GREATEST(-1000, user_relationships.favorability + $4))'
    );
    // 1001 < 2002，参数顺序 [idA, idB, groupId, bonus]
    expect(favorParams[0]).toBe(1001);
    expect(favorParams[1]).toBe(2002);
    expect(favorParams[2]).toBe(1);
    expect(typeof favorParams[3]).toBe('number');

    randomSpy.mockRestore();
  });

  it('指定对象成功时 sortUsers 强制 A < B：传入 (2002, 1001) 写入仍为 (1001, 2002)', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ favorability: 10 }] });
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.9);

    // userId=2002 娶 target=1001（大 ID 娶小 ID）
    await SocialService.marry(1, 2002, 1001);

    const [, favorParams] = nthCall(3);
    // 无论调用方顺序，关系记录恒为 (1001, 2002)
    expect(favorParams[0]).toBe(1001);
    expect(favorParams[1]).toBe(2002);

    randomSpy.mockRestore();
  });

  it('随机抽取：排除自己与机器人后无可选成员返回 null', async () => {
    queryMock.mockResolvedValue({ rows: [] });
    actionMock.mockResolvedValue({
      data: [{ user_id: 1001 }, { user_id: 9999 }],
    });

    const result = await SocialService.marry(1, 1001);
    expect(result).toBeNull();
  });

  it('随机抽取：排除今日已匹配用户后无可选成员返回 null', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [] }) // checkQuery
      .mockResolvedValueOnce({
        rows: [{ user_id: 1002, target_id: 1003 }], // 已匹配集合
      });
    actionMock.mockResolvedValue({
      data: [{ user_id: 1002 }, { user_id: 1003 }],
    });

    const result = await SocialService.marry(1, 1001);
    expect(result).toBeNull();
  });

  it('随机抽取：正常路径返回目标并写入（好感 >100 权重 1.2）', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [] }) // checkQuery
      .mockResolvedValueOnce({ rows: [] }) // excludeQuery
      .mockResolvedValueOnce({
        rows: [{ user_id_a: 1001, user_id_b: 1002, favorability: 200 }], // relQuery
      })
      .mockResolvedValueOnce({ rows: [] }) // INSERT 互动
      .mockResolvedValueOnce({ rows: [{ favorability: 201 }] }); // addFavorability
    actionMock.mockResolvedValue({
      data: [{ user_id: 1001 }, { user_id: 1002 }, { user_id: 1003 }],
    });
    // Fisher-Yates 不触发（members <= 500），仅抽取一枚随机数
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.9);

    const result = await SocialService.marry(1, 1001);

    expect(result).toMatchObject({
      targetId: 1003, // random=0.9*totalWeight 落在最后一个区间
      isNew: true,
      success: true,
    });

    // relQuery 参数顺序：$1=group $2=user
    const [, relParams] = nthCall(2);
    expect(relParams).toEqual([1, 1001]);

    randomSpy.mockRestore();
  });
});

describe('SocialService.gift', () => {
  beforeEach(() => {
    queryMock.mockReset();
    actionMock.mockReset();
  });

  it('每小时 3 次冷却上限返回 COOLDOWN', async () => {
    queryMock.mockResolvedValue({ rows: [{ count: '3' }] });

    const result = await SocialService.gift(1, 1001, 2002);
    expect(result).toEqual({ success: false, reason: 'COOLDOWN' });
  });

  it('冷却查询后不产生任何写入', async () => {
    queryMock.mockResolvedValue({ rows: [{ count: '3' }] });

    await SocialService.gift(1, 1001, 2002);
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it('普通送礼：写入互动记录并按普通增量加分', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [{ count: '2' }] }) // 冷却查询
      .mockResolvedValueOnce({ rows: [] }) // INSERT GIFT_LIMIT
      .mockResolvedValueOnce({ rows: [{ favorability: 200 }] }); // addFavorability
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5); // >= 0.1 无惊喜

    const result = await SocialService.gift(1, 1001, 2002);

    expect(result).toEqual({
      success: true,
      bonus: expect.any(Number), // Math.floor(0.5 * 15) + 1 = 8
      isSurprise: false,
      newFavor: 200,
    });
    expect(result.bonus).toBe(8);

    // INSERT GIFT_LIMIT 参数顺序 [group, user, target]
    const [insertSql, insertParams] = nthCall(1);
    expect(insertSql).toContain("'GIFT_LIMIT'");
    expect(insertParams).toEqual([1, 1001, 2002]);

    randomSpy.mockRestore();
  });

  it('惊喜送礼：10% 概率使用 20-50 高增量', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [{ count: '0' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ favorability: 250 }] });
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.05); // < 0.1 触发惊喜

    const result = await SocialService.gift(1, 1001, 2002);

    expect(result.isSurprise).toBe(true);
    // bonus = Math.floor(0.05 * 31) + 20 = 21
    expect(result.bonus).toBe(21);
    expect(result.newFavor).toBe(250);

    randomSpy.mockRestore();
  });
});

describe('SocialService.divorce', () => {
  beforeEach(() => {
    queryMock.mockReset();
    actionMock.mockReset();
  });

  it('今日无婚姻记录返回 null', async () => {
    queryMock.mockResolvedValue({ rows: [] });

    await expect(SocialService.divorce(1, 1001)).resolves.toBeNull();
  });

  it('有婚姻记录：删除记录并按当前好感 20% 扣分（下限 50）', async () => {
    queryMock
      .mockResolvedValueOnce({
        rows: [{ id: 777, user_id: 1001, target_id: 2002 }], // findQuery
      })
      .mockResolvedValueOnce({ rows: [] }) // DELETE
      .mockResolvedValueOnce({
        rows: [{ favorability: 1000 }], // relQuery
      })
      .mockResolvedValueOnce({ rows: [{ favorability: 800 }] }); // addFavorability(-200)

    const result = await SocialService.divorce(1, 1001);

    expect(result).toEqual({ targetId: 2002, penalty: 200, newFavor: 800 });

    // DELETE 参数为记录主键
    const [deleteSql, deleteParams] = nthCall(1);
    expect(deleteSql).toContain(
      'DELETE FROM user_daily_interactions WHERE id = $1'
    );
    expect(deleteParams).toEqual([777]);

    // relQuery 以 sortUsers 排序后的 (idA, idB) 查询
    const [relSql, relParams] = nthCall(2);
    expect(relSql).toContain('user_id_a = $2 AND user_id_b = $3');
    expect(relParams).toEqual([1, 1001, 2002]);

    // addFavorability 传入负的 penalty
    const [, favorParams] = nthCall(3);
    expect(favorParams[3]).toBe(-200);
  });

  it('好感较低时 penalty 固定为 50（20% 不足下限时）', async () => {
    queryMock
      .mockResolvedValueOnce({
        rows: [{ id: 1, user_id: 1001, target_id: 2002 }],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ favorability: 100 }] }) // 20% = 20 < 50
      .mockResolvedValueOnce({ rows: [{ favorability: 50 }] });

    const result = await SocialService.divorce(1, 1001);
    expect(result.penalty).toBe(50);
  });

  it('无关系记录时 penalty 固定 50', async () => {
    queryMock
      .mockResolvedValueOnce({
        rows: [{ id: 1, user_id: 1001, target_id: 2002 }],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] }) // relQuery 无记录
      .mockResolvedValueOnce({ rows: [{ favorability: 1 }] });

    const result = await SocialService.divorce(1, 1001);
    expect(result.penalty).toBe(50);
  });

  it('record 中 user_id 是对方时正确换算 targetId', async () => {
    queryMock
      .mockResolvedValueOnce({
        rows: [{ id: 1, user_id: 2002, target_id: 1001 }],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ favorability: 0 }] });

    const result = await SocialService.divorce(1, 1001);
    // 发起者是 target_id=1001，对方是 user_id=2002
    expect(result.targetId).toBe(2002);
  });
});
