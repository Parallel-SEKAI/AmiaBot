/**
 * StateService 内存状态服务单元测试
 *
 * 覆盖 src/service/state.ts：
 * - B站解析去重（5 分钟窗口、同视频同群返回 true）
 * - 不同群隔离（同视频不同群不受影响）
 * - 消息关联（addMessageRelation / getRelatedMessages）
 * - 撤回状态（markAsRecalled / isRecalled）
 *
 * StateService 为纯内存 Map 实现（logger 通过 vi.mock 替换、
 * 定时清理任务间隔 1 小时不会在测试期间触发），直接测真实逻辑。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/config/logger.js', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

import { StateService } from '../src/service/state.js';

describe('StateService', () => {
  let service: StateService;

  beforeEach(() => {
    service = new (StateService as unknown as {
      new (): StateService;
    })();
  });

  describe('B站解析去重 hasBilibiliParsedInGroup', () => {
    it('未记录过的视频返回 false', () => {
      expect(service.hasBilibiliParsedInGroup(100, 'BV1xx411c7mD')).toBe(
        false
      );
    });

    it('同群同视频记录后 5 分钟内返回 true', () => {
      service.addBilibiliParseRecord(100, 'BV1xx411c7mD');
      expect(service.hasBilibiliParsedInGroup(100, 'BV1xx411c7mD')).toBe(true);
    });

    it('同视频另一群未记录，返回 false（群隔离）', () => {
      service.addBilibiliParseRecord(100, 'BV1xx411c7mD');
      expect(service.hasBilibiliParsedInGroup(200, 'BV1xx411c7mD')).toBe(
        false
      );
    });

    it('同群另一视频未记录，返回 false', () => {
      service.addBilibiliParseRecord(100, 'BV1xx411c7mD');
      expect(service.hasBilibiliParsedInGroup(100, 'BV1yy411c7mD')).toBe(
        false
      );
    });

    it('超过 5 分钟窗口后返回 false', () => {
      const nowSpy = vi.spyOn(Date, 'now');
      let now = 1_000_000;

      // addBilibiliParseRecord 内部会多次调用 Date.now()
      nowSpy.mockImplementation(() => now);
      service.addBilibiliParseRecord(100, 'BV1xx411c7mD');
      now += 5 * 60 * 1000; // 5 分钟后
      expect(service.hasBilibiliParsedInGroup(100, 'BV1xx411c7mD')).toBe(
        false
      );

      nowSpy.mockRestore();
    });

    it('恰好 5 分钟边界（严格大于才有效）返回 false', () => {
      const nowSpy = vi.spyOn(Date, 'now');
      let now = 1_000_000;

      nowSpy.mockImplementation(() => now);
      service.addBilibiliParseRecord(100, 'BV1xx411c7mD');
      // 记录判定条件是 record.timestamp > now - 5min，恰好等于时不算
      now += 5 * 60 * 1000 - 1;
      expect(service.hasBilibiliParsedInGroup(100, 'BV1xx411c7mD')).toBe(true);
      now += 1;
      expect(service.hasBilibiliParsedInGroup(100, 'BV1xx411c7mD')).toBe(
        false
      );

      nowSpy.mockRestore();
    });

    it('同群重复记录多次，任一记录仍在窗口内即返回 true', () => {
      const nowSpy = vi.spyOn(Date, 'now');
      let now = 1_000_000;

      nowSpy.mockImplementation(() => now);
      service.addBilibiliParseRecord(100, 'BV1xx411c7mD');
      const firstTimestamp = now;

      // 4 分钟后再次记录
      now = firstTimestamp + 4 * 60 * 1000;
      service.addBilibiliParseRecord(100, 'BV1xx411c7mD');

      // 第一条已过期、第二条仍在窗口内
      now = firstTimestamp + 5 * 60 * 1000 + 1;
      expect(service.hasBilibiliParsedInGroup(100, 'BV1xx411c7mD')).toBe(true);

      nowSpy.mockRestore();
    });
  });

  describe('消息关联 addMessageRelation / getRelatedMessages', () => {
    it('未关联过的消息返回空数组', () => {
      expect(service.getRelatedMessages(42)).toEqual([]);
    });

    it('关联一条消息后可查询到', () => {
      service.addMessageRelation(42, '100');
      const related = service.getRelatedMessages(42);
      expect(related).toHaveLength(1);
      expect(related[0].messageId).toBe('100');
      expect(typeof related[0].timestamp).toBe('number');
    });

    it('同一原始消息多次关联按顺序累积', () => {
      service.addMessageRelation(42, '100');
      service.addMessageRelation(42, '101');
      const related = service.getRelatedMessages(42);
      expect(related.map((r) => r.messageId)).toEqual(['100', '101']);
    });

    it('不同原始消息的关联互相隔离', () => {
      service.addMessageRelation(1, 'a');
      service.addMessageRelation(2, 'b');
      expect(service.getRelatedMessages(1).map((r) => r.messageId)).toEqual([
        'a',
      ]);
      expect(service.getRelatedMessages(2).map((r) => r.messageId)).toEqual([
        'b',
      ]);
    });
  });

  describe('撤回状态 markAsRecalled / isRecalled', () => {
    it('默认未撤回', () => {
      expect(service.isRecalled(7)).toBe(false);
    });

    it('标记撤回后返回 true', () => {
      service.markAsRecalled(7);
      expect(service.isRecalled(7)).toBe(true);
    });

    it('标记撤回一个 ID 不影响其他 ID', () => {
      service.markAsRecalled(7);
      expect(service.isRecalled(8)).toBe(false);
    });

    it('重复标记同一 ID 保持 true', () => {
      service.markAsRecalled(7);
      service.markAsRecalled(7);
      expect(service.isRecalled(7)).toBe(true);
    });
  });
});
