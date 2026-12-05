/**
 * Bilibili 视频识别正则测试
 *
 * 覆盖 src/features/bilibili/const.ts 的四个导出正则：
 * AV_PATTERN / BV_PATTERN / URL_PATTERN / SHORT_URL_PATTERN
 *
 * 这些正则是 bilibili feature 自动解析消息中视频链接的入口，
 * 用例固化当前匹配行为（含转义斜杠的 b23.tv 短链形态）。
 * 纯正则测试，无外部依赖。
 */
import { describe, it, expect } from 'vitest';
import {
  AV_PATTERN,
  BV_PATTERN,
  URL_PATTERN,
  SHORT_URL_PATTERN,
} from '../src/features/bilibili/const.js';

describe('BV_PATTERN', () => {
  it('BV 开头标准 BV 号', () => {
    expect('BV1xx411c7mD'.match(BV_PATTERN)?.[1]).toBe('BV1xx411c7mD');
  });

  it('混群消息中匹配 BV 号', () => {
    expect('快看这个视频 BV1xx411c7mD 超好玩'.match(BV_PATTERN)?.[1]).toBe(
      'BV1xx411c7mD'
    );
  });

  it('URL 路径中的 BV 号', () => {
    expect(
      'https://www.bilibili.com/video/BV1xx411c7mD/?p=1'.match(BV_PATTERN)?.[1]
    ).toBe('BV1xx411c7mD');
  });

  it('小写 bv 前缀也匹配（大小写不敏感）', () => {
    expect('bv1xx411c7mD'.match(BV_PATTERN)?.[1]).toBe('bv1xx411c7mD');
  });

  it('多个 BV 号时只取第一个（match 单次）', () => {
    const text = 'BV1xx411c7mD 和 BV1aa411c7mD 哪个好';
    expect(text.match(BV_PATTERN)?.[1]).toBe('BV1xx411c7mD');
  });

  it('正则无 g 标志，matchAll 会抛 TypeError（现状固化，单条消息只取首个 BV）', () => {
    const text = 'BV1xx411c7mD 和 BV1aa411c7mD 哪个好';
    // BV_PATTERN 不带全局标志，matchAll 按规范抛出 TypeError
    expect(() => Array.from(text.matchAll(BV_PATTERN))).toThrow(TypeError);
    // feature 中的用法是 String.match 单次匹配
    expect(text.match(BV_PATTERN)?.[1]).toBe('BV1xx411c7mD');
  });

  it('BV1 开头后跟空格时只匹配前缀段（\\b 边界）', () => {
    // 现状固化：空格前的前缀 "BV1xx" 本身构不成 \b 边界匹配吗？
    // "BV1xx 411c7mD" -> BV 后 [a-z0-9]+ 匹配 "1xx"，随后空格结束
    expect('BV1xx 411c7mD'.match(BV_PATTERN)?.[1]).toBe('BV1xx');
  });

  it('前缀 ABV 不应误匹配（\\b 要求词边界）', () => {
    // "ABV1xx" 中 B 前无边界，整体不匹配
    expect('ABV1xx411c7mD'.match(BV_PATTERN)).toBeNull();
  });

  it('中文字符紧邻 BV 时仍可匹配（中文不属于 \\w）', () => {
    expect('看BV1xx411c7mD喵'.match(BV_PATTERN)?.[1]).toBe('BV1xx411c7mD');
  });

  it('纯 BV 无后缀不匹配', () => {
    expect('BV'.match(BV_PATTERN)).toBeNull();
    expect('BV '.match(BV_PATTERN)).toBeNull();
  });
});

describe('AV_PATTERN', () => {
  it('小写 av 号匹配并捕获数字', () => {
    expect('av170001'.match(AV_PATTERN)?.[1]).toBe('170001');
  });

  it('大写 AV 号匹配（大小写不敏感）', () => {
    expect('AV170001'.match(AV_PATTERN)?.[1]).toBe('170001');
  });

  it('混在消息中匹配', () => {
    expect('推荐 av928863 经典'.match(AV_PATTERN)?.[1]).toBe('928863');
  });

  it('av 后无数字不匹配', () => {
    expect('av'.match(AV_PATTERN)).toBeNull();
    expect('avabc'.match(AV_PATTERN)).toBeNull();
  });

  it('前缀字母不误匹配（如 rav123）', () => {
    // "rav123" 中 av 前是字母 r，无 \b 边界
    expect('rav123'.match(AV_PATTERN)).toBeNull();
  });

  it('URL 路径中的 av 号', () => {
    expect(
      'https://www.bilibili.com/video/av170001'.match(AV_PATTERN)?.[1]
    ).toBe('170001');
  });

  it('av 号后紧跟字母时整体不匹配（数字与字母间无 \\b 边界）', () => {
    // 现状固化：\b 要求数字之后是非词字符；"av123abc" 中 3-a 均为词字符
    expect('av123abc'.match(AV_PATTERN)).toBeNull();
    // 非词字符（空格/标点）构成的边界正常捕获
    expect('av123 '.match(AV_PATTERN)?.[1]).toBe('123');
    expect('av123!'.match(AV_PATTERN)?.[1]).toBe('123');
  });
});

describe('SHORT_URL_PATTERN', () => {
  it('https 形式的 b23.tv 短链', () => {
    expect('https://b23.tv/abc123'.match(SHORT_URL_PATTERN)?.[1]).toBe(
      'abc123'
    );
  });

  it('http 形式的 b23.tv 短链', () => {
    expect('http://b23.tv/abc123'.match(SHORT_URL_PATTERN)?.[1]).toBe(
      'abc123'
    );
  });

  it('转义斜杠形态（CQ 码 / JSON 转义）：https:\\/\\/b23.tv\\/xyz789', () => {
    expect('https:\\/\\/b23.tv\\/xyz789'.match(SHORT_URL_PATTERN)?.[1]).toBe(
      'xyz789'
    );
  });

  it('带 www 的完整域名不匹配（仅 b23.tv）', () => {
    expect('https://www.b23.tv/abc123'.match(SHORT_URL_PATTERN)).toBeNull();
  });

  it('消息中间出现短链也可匹配', () => {
    expect(
      '看这个 https://b23.tv/abc123 很有趣'.match(SHORT_URL_PATTERN)?.[1]
    ).toBe('abc123');
  });

  it('b23.tv 后无路径不匹配', () => {
    expect('https://b23.tv'.match(SHORT_URL_PATTERN)).toBeNull();
    expect('https://b23.tv/'.match(SHORT_URL_PATTERN)).toBeNull();
  });

  it('大写字母短码也匹配（大小写不敏感）', () => {
    expect('https://b23.tv/ABC123'.match(SHORT_URL_PATTERN)?.[1]).toBe(
      'ABC123'
    );
  });

  it('短码含特殊字符（-、_）时不匹配（仅 [a-z0-9]）', () => {
    expect('https://b23.tv/ab-cd'.match(SHORT_URL_PATTERN)?.[1]).toBe('ab');
    expect('https://b23.tv/ab_cd'.match(SHORT_URL_PATTERN)?.[1]).toBe('ab');
  });

  it('相似域名不误匹配（notb23.tv / b23.tvv）', () => {
    expect('https://notb23.tv/abc'.match(SHORT_URL_PATTERN)).toBeNull();
    // b23.tvv 中域名后无斜杠路径
    expect('https://b23.tvv/abc'.match(SHORT_URL_PATTERN)).toBeNull();
  });
});

describe('URL_PATTERN（bilibili.com/video 完整链接）', () => {
  it('BV 形式完整链接（捕获组为中间部分）', () => {
    // 现状固化：捕获组嵌套使 [1] 仅含 BV 号数字部分，只验证能匹配
    const m = 'https://www.bilibili.com/video/BV1xx411c7mD'.match(URL_PATTERN);
    expect(m).not.toBeNull();
  });

  it('av 形式完整链接捕获 av 号数字', () => {
    expect(
      'https://www.bilibili.com/video/av170001'.match(URL_PATTERN)?.[1]
    ).toBe('170001');
  });

  it('不带 www 的链接同样匹配', () => {
    expect(
      'https://bilibili.com/video/BV1xx411c7mD'.match(URL_PATTERN)
    ).not.toBeNull();
  });

  it('非 bilibili.com 域名不匹配', () => {
    expect(
      'https://example.com/video/BV1xx411c7mD'.match(URL_PATTERN)
    ).toBeNull();
  });

  it('bilibili.com 非 /video 路径不匹配', () => {
    expect(
      'https://www.bilibili.com/bangumi/BV1xx411c7mD'.match(URL_PATTERN)
    ).toBeNull();
  });
});
