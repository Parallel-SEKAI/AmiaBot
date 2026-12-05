/**
 * comic feature normalizeMoeSekaiMangas 边界测试
 *
 * 覆盖 src/features/comic/api.ts 的 normalizeMoeSekaiMangas：
 * - 非法顶层输入（null / 数组 / 原始类型）返回空数组
 * - 字段类型错误（id/title/manga/url 非预期类型）丢弃条目
 * - 缺失字段（undefined）容错丢弃
 * - 空白字符串字段（仅空格）容错丢弃
 * - contributors 缺省 / 非对象 / 空对象的行为
 * - 安全备注：manga/url 仅做字符串校验，不校验协议（http/https/file 等均通过）
 *
 * 与已有 tests/comic.test.ts 互补：那边覆盖合法映射与 trim，
 * 这里集中补非法输入与容错路径。纯函数测试，无外部依赖。
 */
import { describe, it, expect } from 'vitest';
import { normalizeMoeSekaiMangas } from '../src/features/comic/api.js';

/** 一条合法的原始记录（其余用例以它为蓝本做字段破坏） */
const validRaw = {
  id: 367,
  title: '标题',
  manga: 'https://example.com/manga.png',
  url: 'https://www.bilibili.com/opus/123',
  contributors: { 翻译: '某人' },
};

describe('normalizeMoeSekaiMangas 顶层输入', () => {
  it('null 输入返回空数组', () => {
    expect(normalizeMoeSekaiMangas(null)).toEqual([]);
  });

  it('undefined 输入返回空数组', () => {
    expect(normalizeMoeSekaiMangas(undefined)).toEqual([]);
  });

  it('数组输入返回空数组（期望对象映射结构）', () => {
    expect(normalizeMoeSekaiMangas([validRaw])).toEqual([]);
  });

  it('字符串 / 数字等原始类型返回空数组', () => {
    expect(normalizeMoeSekaiMangas('bad')).toEqual([]);
    expect(normalizeMoeSekaiMangas(42)).toEqual([]);
    expect(normalizeMoeSekaiMangas(true)).toEqual([]);
  });

  it('空对象输入返回空数组', () => {
    expect(normalizeMoeSekaiMangas({})).toEqual([]);
  });
});

describe('normalizeMoeSekaiMangas 字段类型校验', () => {
  const expectDropped = (override: Record<string, unknown>) => {
    expect(
      normalizeMoeSekaiMangas({ '367': { ...validRaw, ...override } })
    ).toEqual([]);
  };

  it('id 非数字（字符串）丢弃条目', () => {
    expectDropped({ id: '367' });
  });

  it('id 缺失（undefined）丢弃条目', () => {
    expectDropped({ id: undefined });
  });

  it('title 非字符串丢弃条目', () => {
    expectDropped({ title: 123 });
    expectDropped({ title: null });
  });

  it('manga 非字符串丢弃条目', () => {
    expectDropped({ manga: 123 });
    expectDropped({ manga: null });
  });

  it('url 非字符串丢弃条目', () => {
    expectDropped({ url: [] });
    expectDropped({ url: null });
  });

  it('条目本身为 null / 原始类型 / 数组时丢弃', () => {
    expect(normalizeMoeSekaiMangas({ a: null })).toEqual([]);
    expect(normalizeMoeSekaiMangas({ a: 'text' })).toEqual([]);
    expect(normalizeMoeSekaiMangas({ a: [validRaw] })).toEqual([]);
  });

  it('多条目混合：合法保留、非法丢弃', () => {
    const result = normalizeMoeSekaiMangas({
      ok: { ...validRaw },
      badId: { ...validRaw, id: 'x' },
      badTitle: { ...validRaw, title: 1 },
      noContributors: { ...validRaw, contributors: {} },
    });
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(367);
  });
});

describe('normalizeMoeSekaiMangas 空白与 trim 行为', () => {
  it('title 仅空白字符丢弃条目', () => {
    expect(
      normalizeMoeSekaiMangas({ '1': { ...validRaw, title: '   ' } })
    ).toEqual([]);
  });

  it('manga 仅空白字符丢弃条目', () => {
    expect(
      normalizeMoeSekaiMangas({ '1': { ...validRaw, manga: ' \t ' } })
    ).toEqual([]);
  });

  it('url 仅空白字符丢弃条目', () => {
    expect(
      normalizeMoeSekaiMangas({ '1': { ...validRaw, url: '  ' } })
    ).toEqual([]);
  });

  it('合法条目的 title/manga/url 输出经过 trim', () => {
    const result = normalizeMoeSekaiMangas({
      '1': {
        ...validRaw,
        title: '  标题  ',
        manga: '  https://x/1.png  ',
        url: '  https://bilibili.com/opus/1  ',
      },
    });
    expect(result[0].title).toBe('标题');
    expect(result[0].imageUrl).toBe('https://x/1.png');
    expect(result[0].url).toBe('https://bilibili.com/opus/1');
  });
});

describe('normalizeMoeSekaiMangas contributors 处理', () => {
  it('contributors 缺省（undefined）时条目被丢弃（归一化为空）', () => {
    // 现状：normalizeContributors(undefined) 返回 {}，无贡献者 -> 条目丢弃
    expect(
      normalizeMoeSekaiMangas({
        '1': { ...validRaw, contributors: undefined },
      })
    ).toEqual([]);
  });

  it('contributors 为数组时按空处理，条目丢弃', () => {
    expect(
      normalizeMoeSekaiMangas({
        '1': { ...validRaw, contributors: ['翻译'] },
      })
    ).toEqual([]);
  });

  it('contributors 为字符串时按空处理，条目丢弃', () => {
    expect(
      normalizeMoeSekaiMangas({
        '1': { ...validRaw, contributors: '翻译' },
      })
    ).toEqual([]);
  });

  it('空值贡献者被过滤，非空贡献者保留并 trim', () => {
    const result = normalizeMoeSekaiMangas({
      '1': {
        ...validRaw,
        contributors: {
          翻译: '  张三  ',
          校对: '',
          嵌字: '   ',
          修音: undefined,
        },
      },
    });
    expect(result).toHaveLength(1);
    expect(result[0].contributors).toEqual({ 翻译: '张三' });
  });

  it('纯空白 key（trim 后为空）的贡献者被过滤', () => {
    const result = normalizeMoeSekaiMangas({
      '1': {
        ...validRaw,
        contributors: { '  ': '张三', 翻译: '李四' },
      },
    });
    expect(result).toHaveLength(1);
    expect(result[0].contributors).toEqual({ 翻译: '李四' });
  });

  it('非字符串贡献者值被过滤', () => {
    const result = normalizeMoeSekaiMangas({
      '1': {
        ...validRaw,
        contributors: { 翻译: 123, 校对: '李四' },
      },
    });
    expect(result[0].contributors).toEqual({ 校对: '李四' });
  });

  it('贡献者角色名（key）有空白时被 trim', () => {
    const result = normalizeMoeSekaiMangas({
      '1': {
        ...validRaw,
        contributors: { '  翻译  ': '张三' },
      },
    });
    expect(result[0].contributors).toEqual({ 翻译: '张三' });
  });
});

describe('normalizeMoeSekaiMangas URL 协议现状', () => {
  it('TODO(安全)：manga/url 仅做字符串校验，不校验协议', () => {
    // 安全审查指出 manga/url 未校验协议前缀。现状固化：
    // http / https / javascript: / file:// 等任意字符串均通过校验
    const result = normalizeMoeSekaiMangas({
      '1': {
        ...validRaw,
        manga: 'javascript:alert(1)',
        url: 'file:///etc/passwd',
      },
    });
    expect(result).toHaveLength(1);
    expect(result[0].imageUrl).toBe('javascript:alert(1)');
    expect(result[0].url).toBe('file:///etc/passwd');
  });

  it('http 与 https 均正常通过', () => {
    const result = normalizeMoeSekaiMangas({
      '1': { ...validRaw, manga: 'http://x/1.png' },
      '2': { ...validRaw, id: 368, url: 'https://y/2' },
    });
    expect(result).toHaveLength(2);
    expect(result[0].imageUrl).toBe('http://x/1.png');
    expect(result[1].url).toBe('https://y/2');
  });
});
