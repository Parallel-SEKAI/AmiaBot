/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * OneBot 消息层单元测试
 *
 * 覆盖 src/onebot/message/ 下的构造器与解析逻辑：
 * - SendImageMessage 等 Send* 构造器的 toMap 形态
 * - SendForwardMessage 对节点的普通对象转换
 * - text-limit 边界补充：恰好 1000 / 1001 / 多字节 emoji（代理对按 UTF-16 码元计数）
 * - RecvMessage.fromMap 解析：at 消息 / reply 消息 / 文本 content 提取 / 群聊私聊判定
 * - normalizeRawMessage：字符串消息 / 数组消息 / 其他类型
 *
 * 外部依赖处理：
 * - onebot 通过 vi.mock 模拟（不建立真实连接）
 * - stateService 通过 vi.mock 模拟（不启动定时任务）
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/onebot/index.js', () => ({
  onebot: {
    action: vi.fn(),
    qq: 9999,
    on: vi.fn(),
    registerCommand: vi.fn(),
    uploadBufferStream: vi.fn(),
    uploadFileStream: vi.fn(),
  },
}));

vi.mock('../src/service/state.js', () => ({
  stateService: {
    isRecalled: vi.fn().mockReturnValue(false),
    addMessageRelation: vi.fn(),
  },
}));

import {
  SendMessage,
  SendBaseMessage,
  SendTextMessage,
  SendImageMessage,
  SendFaceMessage,
  SendRecordMessage,
  SendVideoMessage,
  SendAtMessage,
  SendReplyMessage,
  SendMusicMessage,
  SendDiceMessage,
  SendRpsMessage,
  SendFileMessage,
  SendForwardMessage,
} from '../src/onebot/message/send.entity.js';
import {
  RecvMessage,
  RecvBaseMessage,
  RecvTextMessage,
  RecvAtMessage,
  RecvReplyMessage,
  RecvImageMessage,
  RecvNodeMessage,
  RecvLocationMessage,
} from '../src/onebot/message/recv.entity.js';
import {
  assertMessageTextWithinLimit,
  MAX_SEND_TEXT_LENGTH,
} from '../src/onebot/message/text-limit.js';

describe('Send* 构造器 toMap 形态', () => {
  it('SendTextMessage 输出 text 段并 trim 文本', () => {
    const msg = new SendTextMessage('  hello  ');
    expect(msg.toMap()).toEqual({ type: 'text', data: { text: 'hello' } });
  });

  it('SendImageMessage 接受 URL 与 Buffer', () => {
    const urlMsg = new SendImageMessage('https://example.com/a.png');
    expect(urlMsg.toMap()).toEqual({
      type: 'image',
      data: { file: 'https://example.com/a.png' },
    });

    const buf = Buffer.from('fake');
    const bufMsg = new SendImageMessage(buf);
    expect(bufMsg.toMap()).toEqual({ type: 'image', data: { file: buf } });
  });

  it('SendAtMessage qq 为 all 时表示全体成员', () => {
    expect(new SendAtMessage('all').toMap()).toEqual({
      type: 'at',
      data: { qq: 'all' },
    });
  });

  it('SendAtMessage 带名称时包含 name 字段', () => {
    expect(new SendAtMessage(12345, '小明').toMap()).toEqual({
      type: 'at',
      data: { qq: 12345, name: '小明' },
    });
    expect(new SendAtMessage(12345).toMap()).toEqual({
      type: 'at',
      data: { qq: 12345 },
    });
  });

  it('SendReplyMessage id 保持数字类型', () => {
    expect(new SendReplyMessage(5678).toMap()).toEqual({
      type: 'reply',
      data: { id: 5678 },
    });
  });

  it('SendFaceMessage / SendMusicMessage 输出对应字段', () => {
    expect(new SendFaceMessage(178).toMap()).toEqual({
      type: 'face',
      data: { id: 178 },
    });
    expect(new SendMusicMessage('163', '25906164').toMap()).toEqual({
      type: 'music',
      data: { type: '163', id: '25906164' },
    });
  });

  it('SendRecordMessage / SendVideoMessage / SendFileMessage 输出 file 字段', () => {
    expect(new SendRecordMessage('/tmp/a.mp3').toMap()).toEqual({
      type: 'record',
      data: { file: '/tmp/a.mp3' },
    });
    expect(new SendVideoMessage('/tmp/a.mp4').toMap()).toEqual({
      type: 'video',
      data: { file: '/tmp/a.mp4' },
    });
    expect(new SendFileMessage('/tmp/a.zip', '打包.zip').toMap()).toEqual({
      type: 'file',
      data: { file: '/tmp/a.zip', name: '打包.zip' },
    });
    expect(new SendFileMessage('/tmp/a.zip').toMap()).toEqual({
      type: 'file',
      data: { file: '/tmp/a.zip' },
    });
  });

  it('SendDiceMessage / SendRpsMessage 不传结果时不带 result 字段', () => {
    expect(new SendDiceMessage().toMap()).toEqual({ type: 'dice', data: {} });
    expect(new SendDiceMessage(6).toMap()).toEqual({
      type: 'dice',
      data: { result: 6 },
    });
    expect(new SendRpsMessage().toMap()).toEqual({ type: 'rps', data: {} });
    expect(new SendRpsMessage(3).toMap()).toEqual({
      type: 'rps',
      data: { result: 3 },
    });
  });

  it('SendMessage 包装单条消息为数组、保留 userId/groupId', () => {
    const single = new SendMessage({
      message: new SendTextMessage('hi'),
      userId: 100,
    });
    expect(single.messages).toHaveLength(1);
    expect(single.messages[0]).toBeInstanceOf(SendTextMessage);
    expect(single.userId).toBe(100);
    expect(single.groupId).toBeNull();

    const multi = new SendMessage({
      message: [new SendTextMessage('a'), new SendTextMessage('b')],
      groupId: 200,
    });
    expect(multi.messages).toHaveLength(2);
    expect(multi.userId).toBeNull();
    expect(multi.groupId).toBe(200);
  });

  it('SendForwardMessage 将节点 content 转换为普通对象', () => {
    const forward = new SendForwardMessage([
      {
        type: 'node',
        data: {
          userId: 123,
          nickname: '小明',
          content: [new SendTextMessage('hello'), new SendImageMessage('u')],
        },
      },
    ]);

    expect(forward.toMap()).toEqual({
      type: 'forward',
      data: {
        messages: [
          {
            type: 'node',
            data: {
              userId: 123,
              nickname: '小明',
              content: [
                { type: 'text', data: { text: 'hello' } },
                { type: 'image', data: { file: 'u' } },
              ],
            },
          },
        ],
      },
    });
  });

  it('SendBaseMessage 可作为基类自定义 type', () => {
    const custom = new SendBaseMessage('json', { data: 'x' });
    expect(custom.toMap()).toEqual({ type: 'json', data: { data: 'x' } });
  });
});

describe('text-limit 边界补充', () => {
  it('恰好 1000 字符不抛错', () => {
    expect(() =>
      assertMessageTextWithinLimit([
        { type: 'text', data: { text: 'a'.repeat(MAX_SEND_TEXT_LENGTH) } },
      ])
    ).not.toThrow();
  });

  it('恰好 1001 字符抛错', () => {
    expect(() =>
      assertMessageTextWithinLimit([
        {
          type: 'text',
          data: { text: 'a'.repeat(MAX_SEND_TEXT_LENGTH + 1) },
        },
      ])
    ).toThrow('Error: Text Too Long');
  });

  it('多字节 emoji 按 UTF-16 码元计算长度（代理对各计 1）', () => {
    // 😀 是 U+1F600，UTF-16 中占 2 个码元
    const emoji = '😀';
    expect(emoji.length).toBe(2);

    // 499 个 emoji = 998 码元，加 2 个 ASCII = 1000，恰好不超
    expect(() =>
      assertMessageTextWithinLimit([
        { type: 'text', data: { text: emoji.repeat(499) + 'ab' } },
      ])
    ).not.toThrow();

    // 500 个 emoji = 1000 码元 + 1 个 ASCII = 1001，超限
    expect(() =>
      assertMessageTextWithinLimit([
        { type: 'text', data: { text: emoji.repeat(500) + 'a' } },
      ])
    ).toThrow('Error: Text Too Long');
  });

  it('非文本段不计入长度：纯图片/纯 at 消息永不超限', () => {
    expect(() =>
      assertMessageTextWithinLimit([
        { type: 'image', data: { file: 'x'.repeat(2000) } },
        { type: 'at', data: { qq: 'all' } },
      ])
    ).not.toThrow();
  });

  it('text 段 data.text 非字符串时长度计 0', () => {
    expect(() =>
      assertMessageTextWithinLimit([
        { type: 'text', data: { text: 12345 } as any },
      ])
    ).not.toThrow();
  });
});

describe('RecvBaseMessage.fromMap 分发', () => {
  it('text 段解析为 RecvTextMessage', () => {
    const msg = RecvBaseMessage.fromMap({
      type: 'text',
      data: { text: 'hello' },
    });
    expect(msg).toBeInstanceOf(RecvTextMessage);
    expect((msg as RecvTextMessage).text).toBe('hello');
  });

  it('at 段解析为 RecvAtMessage，qq 转字符串', () => {
    const msg = RecvBaseMessage.fromMap({
      type: 'at',
      data: { qq: 10086, name: '某人' },
    });
    expect(msg).toBeInstanceOf(RecvAtMessage);
    expect((msg as RecvAtMessage).qq).toBe('10086');
    expect((msg as RecvAtMessage).name).toBe('某人');
  });

  it('reply 段解析为 RecvReplyMessage，id 转字符串', () => {
    const msg = RecvBaseMessage.fromMap({
      type: 'reply',
      data: { id: 4242 },
    });
    expect(msg).toBeInstanceOf(RecvReplyMessage);
    expect((msg as RecvReplyMessage).id).toBe('4242');
  });

  it('image 段解析为 RecvImageMessage', () => {
    const msg = RecvBaseMessage.fromMap({
      type: 'image',
      data: { url: 'https://x/y.png', file: 'y.png' },
    });
    expect(msg).toBeInstanceOf(RecvImageMessage);
    expect((msg as RecvImageMessage).url).toBe('https://x/y.png');
  });

  it('node 段递归解析 content 为消息对象数组', () => {
    const msg = RecvBaseMessage.fromMap({
      type: 'node',
      data: {
        user_id: 100,
        nickname: 'nn',
        content: [
          { type: 'text', data: { text: 'a' } },
          { type: 'at', data: { qq: 'all' } },
        ],
      },
    });
    expect(msg).toBeInstanceOf(RecvNodeMessage);
    const content = (msg as RecvNodeMessage).content as RecvBaseMessage[];
    expect(content).toHaveLength(2);
    expect(content[0]).toBeInstanceOf(RecvTextMessage);
    expect(content[1]).toBeInstanceOf(RecvAtMessage);
  });

  it('location 段的经纬度字符串解析为数字', () => {
    const msg = RecvBaseMessage.fromMap({
      type: 'location',
      data: { latitude: '31.23', longitude: '121.47', title: '上海' },
    });
    expect(msg).toBeInstanceOf(RecvLocationMessage);
    const loc = msg as RecvLocationMessage;
    expect(loc.latitude).toBe(31.23);
    expect(loc.longitude).toBe(121.47);
    expect(loc.title).toBe('上海');
  });

  it('未知 type 回退为 RecvBaseMessage 且携带 data', () => {
    const msg = RecvBaseMessage.fromMap({
      type: 'unknown-type',
      data: { foo: 'bar' },
    });
    expect(msg).toBeInstanceOf(RecvBaseMessage);
    expect(msg.type).toBe('unknown-type');
    expect(msg.data).toEqual({ foo: 'bar' });
  });

  it('at 段 qq 为字符串 all 时保持 "all"', () => {
    const msg = RecvBaseMessage.fromMap({
      type: 'at',
      data: { qq: 'all' },
    });
    expect((msg as RecvAtMessage).qq).toBe('all');
  });
});

describe('RecvMessage.fromMap 解析', () => {
  /** 每个 raw 数据使用唯一的 message_id，避免实例缓存串扰 */
  let nextMessageId = 100;

  /** 构造一条群消息原始数据 */
  const makeGroupRaw = (
    opts: {
      message?: unknown;
      rawMessage?: string;
      sender?: any;
    } = {}
  ) => {
    nextMessageId += 1;
    return {
      message_id: nextMessageId,
      message_type: 'group',
      self_id: 9999,
      user_id: 1001,
      group_id: 2001,
      time: 1700000000,
      message: opts.message ?? [{ type: 'text', data: { text: 'hi' } }],
      raw_message: opts.rawMessage ?? 'hi',
      sender: opts.sender ?? { nickname: '测试者' },
    };
  };

  it('群消息解析：isGroup 为 true、字段填充正确', () => {
    const msg = RecvMessage.fromMap(makeGroupRaw());
    expect(msg.isGroup).toBe(true);
    expect(msg.isPrivate).toBe(false);
    expect(msg.userId).toBe(1001);
    expect(msg.groupId).toBe(2001);
    expect(msg.nickname).toBe('测试者');
    expect(msg.rawMessage).toBe('hi');
  });

  it('私聊消息解析：isPrivate 为 true、groupId 为 null', () => {
    const msg = RecvMessage.fromMap({
      message_id: 5001,
      message_type: 'private',
      user_id: 1001,
      message: [{ type: 'text', data: { text: '私聊' } }],
      raw_message: '私聊',
      sender: { nickname: '私聊者' },
    });
    expect(msg.isPrivate).toBe(true);
    expect(msg.isGroup).toBe(false);
    expect(msg.groupId).toBeNull();
  });

  it('at 消息：content getter 过滤 at 段只保留文本', () => {
    const msg = RecvMessage.fromMap(
      makeGroupRaw({
        message: [
          { type: 'at', data: { qq: '9999' } },
          { type: 'text', data: { text: ' 你好 ' } },
          { type: 'text', data: { text: '机器人' } },
        ],
        rawMessage: '[CQ:at,qq=9999] 你好机器人',
      })
    );
    // content 拼接后 trim
    expect(msg.content).toBe('你好 机器人');
  });

  it('at 数组形态：多个 at 段与文本混合时全部保留结构', () => {
    const msg = RecvMessage.fromMap(
      makeGroupRaw({
        message: [
          { type: 'at', data: { qq: 1001, name: '甲' } },
          { type: 'at', data: { qq: 1002, name: '乙' } },
          { type: 'text', data: { text: '比心' } },
        ],
      })
    );
    const ats = msg.message.filter((m) => m.type === 'at');
    expect(ats).toHaveLength(2);
    expect((ats[0] as RecvAtMessage).qq).toBe('1001');
    expect((ats[1] as RecvAtMessage).name).toBe('乙');
    expect(msg.content).toBe('比心');
  });

  it('reply 消息：提取回复的 id 字段', () => {
    const msg = RecvMessage.fromMap(
      makeGroupRaw({
        message: [
          { type: 'reply', data: { id: 424242 } },
          { type: 'text', data: { text: '回复内容' } },
        ],
        rawMessage: '[CQ:reply,id=424242]回复内容',
      })
    );
    const reply = msg.message.find((m) => m.type === 'reply');
    expect(reply).toBeInstanceOf(RecvReplyMessage);
    expect((reply as RecvReplyMessage).id).toBe('424242');
    // reply 段不是 text，content 只包含文本
    expect(msg.content).toBe('回复内容');
  });

  it('message 为字符串时规范化为单个 text 段', () => {
    const msg = RecvMessage.fromMap(
      makeGroupRaw({ message: '纯文本消息', rawMessage: '纯文本消息' })
    );
    expect(msg.message).toHaveLength(1);
    expect(msg.message[0]).toBeInstanceOf(RecvTextMessage);
    expect(msg.content).toBe('纯文本消息');
  });

  it('message 非字符串非数组时规范化为空数组', () => {
    const msg = RecvMessage.fromMap(
      makeGroupRaw({ message: 12345 as unknown as any })
    );
    expect(msg.message).toEqual([]);
    expect(msg.content).toBe('');
  });

  it('缺失字段时使用默认值（user_id 0、groupId null 等）', () => {
    const msg = RecvMessage.fromMap({ message_id: 5002 });
    expect(msg.userId).toBe(0);
    expect(msg.groupId).toBeNull();
    expect(msg.messageType).toBe('');
    expect(msg.nickname).toBeNull();
    expect(msg.rawMessage).toBe('');
    expect(msg.isGroup).toBe(false);
    expect(msg.isPrivate).toBe(false);
  });

  it('同一 message_id 返回同一实例（缓存复用）', () => {
    const raw = makeGroupRaw();
    const msg1 = RecvMessage.fromMap(raw);
    const msg2 = RecvMessage.fromMap(raw);
    expect(msg1).toBe(msg2);
  });

  it('text 段缺失 text 字段时 text 属性为空字符串', () => {
    const msg = RecvMessage.fromMap(
      makeGroupRaw({ message: [{ type: 'text', data: {} }] })
    );
    expect((msg.message[0] as RecvTextMessage).text).toBe('');
    expect(msg.content).toBe('');
  });
});
