/**
 * controller feature isAtBot 校验测试
 *
 * 覆盖 src/features/controller/feature.ts 导出的 isAtBot：
 * - 消息首段为 at 机器人 -> true
 * - 首段 at 他人 -> false
 * - 非 at 消息 -> false
 * - at 数组形态（多个 at 段）只检查第一个
 *
 * 安全审查备注（H-1）：controller 模块当前没有角色/权限校验，
 * 任何群成员 @机器人 即可执行 feat on/off。本测试仅固化 isAtBot
 * 的现状行为；role 校验待修复后需补充权限相关测试。
 *
 * 外部依赖处理：
 * - onebot 通过 vi.mock 模拟（qq 固定 9999）
 * - featureManager / db / send 等模块链均 mock，仅测纯函数
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/onebot/index.js', () => ({
  onebot: {
    qq: 9999,
    action: vi.fn(),
    on: vi.fn(),
    registerCommand: vi.fn(),
  },
}));

vi.mock('../src/features/feature-manager.js', () => ({
  featureManager: { getAllFeatures: vi.fn().mockReturnValue([]) },
}));

vi.mock('../src/service/db.js', () => ({
  checkFeatureEnabled: vi.fn(),
  setFeatureEnabled: vi.fn(),
}));

vi.mock('../src/onebot/message/send.entity.js', () => ({
  SendMessage: class {},
  SendTextMessage: class {},
}));

import { isAtBot } from '../src/features/controller/feature.js';
import { RecvMessage } from '../src/onebot/message/recv.entity.js';

let nextMessageId = 9000;

/** 构造一个仅含指定消息段的 RecvMessage（绕过缓存用递增 ID） */
function makeMessage(message: unknown): RecvMessage {
  nextMessageId += 1;
  return RecvMessage.fromMap({
    message_id: nextMessageId,
    message_type: 'group',
    user_id: 1001,
    group_id: 2001,
    message,
    raw_message: '',
    sender: { nickname: '测试者' },
  });
}

describe('isAtBot', () => {
  it('首段 @机器人（qq 为数字 9999）返回 true', () => {
    const msg = makeMessage([{ type: 'at', data: { qq: 9999 } }]);
    expect(isAtBot(msg)).toBe(true);
  });

  it('首段 @机器人（qq 为字符串 "9999"）返回 true', () => {
    const msg = makeMessage([{ type: 'at', data: { qq: '9999' } }]);
    expect(isAtBot(msg)).toBe(true);
  });

  it('首段 @机器人并跟随文本指令返回 true', () => {
    const msg = makeMessage([
      { type: 'at', data: { qq: 9999 } },
      { type: 'text', data: { text: ' /bot feat on bilibili' } },
    ]);
    expect(isAtBot(msg)).toBe(true);
  });

  it('首段 @他人返回 false', () => {
    const msg = makeMessage([
      { type: 'at', data: { qq: 1001 } },
      { type: 'text', data: { text: ' 你看这个' } },
    ]);
    expect(isAtBot(msg)).toBe(false);
  });

  it('非 at 消息（纯文本）返回 false', () => {
    const msg = makeMessage([{ type: 'text', data: { text: 'bot feat on' } }]);
    expect(isAtBot(msg)).toBe(false);
  });

  it('at 数组形态：第一个是他人、第二个是机器人也返回 false（仅看首段）', () => {
    // 现状固化：isAtBot 只检查消息第一段
    const msg = makeMessage([
      { type: 'at', data: { qq: 1001 } },
      { type: 'at', data: { qq: 9999 } },
    ]);
    expect(isAtBot(msg)).toBe(false);
  });

  it('先 reply 再 @机器人返回 false（reply 段在首位）', () => {
    const msg = makeMessage([
      { type: 'reply', data: { id: 4242 } },
      { type: 'at', data: { qq: 9999 } },
    ]);
    expect(isAtBot(msg)).toBe(false);
  });

  it('image 段开头返回 false', () => {
    const msg = makeMessage([
      { type: 'image', data: { url: 'https://x/y.png' } },
    ]);
    expect(isAtBot(msg)).toBe(false);
  });

  it('空消息数组返回 false', () => {
    const msg = makeMessage([]);
    expect(isAtBot(msg)).toBe(false);
  });

  it('全体成员 at（qq=all）返回 false', () => {
    const msg = makeMessage([{ type: 'at', data: { qq: 'all' } }]);
    expect(isAtBot(msg)).toBe(false);
  });
});
