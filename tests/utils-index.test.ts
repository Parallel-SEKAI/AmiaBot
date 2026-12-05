/**
 * utils 层纯函数单元测试
 *
 * 覆盖 src/utils/index.ts 的公开导出：
 * safeUnlink / parseCommandLineArgs / imageToBase64DataURL /
 * networkImageToBase64DataURL / hexToRgba / renderTemplate /
 * extractAfterCaseInsensitive / levenshtein_similarity /
 * emojiToFaceId / extractXmlTag / faceIdToEmoji
 *
 * 外部依赖处理：
 * - logger 通过 vi.mock 替换，避免真实控制台输出并支持断言
 * - networkImageToBase64DataURL 通过 vi.stubGlobal 模拟 fetch（不发起真实网络请求）
 * - 文件系统用例使用 node:fs/promises 操作真实临时文件（无网络、无 DB）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

vi.mock('../src/config/logger.js', () => ({
  default: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
  },
}));

import logger from '../src/config/logger.js';
import {
  safeUnlink,
  parseCommandLineArgs,
  imageToBase64DataURL,
  networkImageToBase64DataURL,
  hexToRgba,
  renderTemplate,
  extractAfterCaseInsensitive,
  levenshtein_similarity,
  emojiToFaceId,
  extractXmlTag,
  faceIdToEmoji,
} from '../src/utils/index.js';

describe('safeUnlink', () => {
  beforeEach(() => {
    vi.mocked(logger.warn).mockClear();
  });

  it('删除存在的文件且不产生告警', async () => {
    const filePath = join(tmpdir(), `amiabot-test-${Date.now()}.txt`);
    await fs.writeFile(filePath, 'hello');

    await expect(safeUnlink(filePath)).resolves.toBeUndefined();
    await expect(fs.access(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('文件不存在时静默忽略（ENOENT 不告警、不抛错）', async () => {
    const filePath = join(tmpdir(), `amiabot-not-exist-${Date.now()}.txt`);

    await expect(safeUnlink(filePath)).resolves.toBeUndefined();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('非 ENOENT 错误（如对目录执行 unlink）记录告警但不抛出', async () => {
    // unlink 一个目录在大多数平台上会返回 EISDIR/EPERM
    await expect(safeUnlink(tmpdir())).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('parseCommandLineArgs', () => {
  it('解析普通位置参数（多个 token）', () => {
    const [args, kwargs] = parseCommandLineArgs('/bot feat on');
    expect(args).toEqual(['/bot', 'feat', 'on']);
    expect(kwargs).toEqual({});
  });

  it('解析 key=value 命名参数', () => {
    const [args, kwargs] = parseCommandLineArgs('cmd key=value');
    expect(args).toEqual(['cmd']);
    expect(kwargs).toEqual({ key: 'value' });
  });

  it('value 中包含 = 时整体作为值', () => {
    const [, kwargs] = parseCommandLineArgs('k=v=x');
    expect(kwargs).toEqual({ k: 'v=x' });
  });

  it('双引号 value 可以包含空格', () => {
    const [args, kwargs] = parseCommandLineArgs('cmd k="a b"');
    expect(args).toEqual(['cmd']);
    expect(kwargs).toEqual({ k: 'a b' });
  });

  it('单引号 value 可以包含空格', () => {
    const [, kwargs] = parseCommandLineArgs("k='c d'");
    expect(kwargs).toEqual({ k: 'c d' });
  });

  it('引号与位置参数混合时正确分流', () => {
    const [args, kwargs] = parseCommandLineArgs(
      'cmd k="a b" j=\'c d\' plain'
    );
    expect(args).toEqual(['cmd', 'plain']);
    expect(kwargs).toEqual({ k: 'a b', j: 'c d' });
  });

  it('未闭合引号时按 [^\\s]+ 形态匹配值，引号保留在值中（现状固化）', () => {
    // "k=\"a" 无法满足 "..." 闭合形态，落入 ([^\s]+) 捕获组，引号原样保留
    const [args, kwargs] = parseCommandLineArgs('k="a');
    expect(args).toEqual([]);
    expect(kwargs).toEqual({ k: '"a' });
  });

  it('key 后无值（k=）整体降级为位置参数', () => {
    // 现状固化：[^\s]+ 要求至少一个字符，"k=" 无法构成命名参数
    const [args, kwargs] = parseCommandLineArgs('k=');
    expect(args).toEqual(['k=']);
    expect(kwargs).toEqual({});
  });

  it('key 含非 \\w 字符（如连字符、中文）不做命名参数解析', () => {
    const [args, kwargs] = parseCommandLineArgs('a-b=c 名字=小明');
    expect(args).toEqual(['a-b=c', '名字=小明']);
    expect(kwargs).toEqual({});
  });

  it('空字符串输入返回空结构', () => {
    const [args, kwargs] = parseCommandLineArgs('');
    expect(args).toEqual([]);
    expect(kwargs).toEqual({});
  });

  it('多余空白不影响解析', () => {
    const [args, kwargs] = parseCommandLineArgs('  a   b=1  ');
    expect(args).toEqual(['a']);
    expect(kwargs).toEqual({ b: '1' });
  });
});

describe('imageToBase64DataURL', () => {
  const tmpFile = (name: string): string =>
    join(tmpdir(), `amiabot-test-${Date.now()}-${name}`);

  it('png 文件转换为 data URL 且带正确 MIME', async () => {
    const content = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const filePath = tmpFile('img.png', content);
    await fs.writeFile(filePath, content);
    try {
      const result = await imageToBase64DataURL(filePath);
      expect(result).toBe(
        `data:image/png;base64,${content.toString('base64')}`
      );
    } finally {
      await fs.unlink(filePath).catch(() => undefined);
    }
  });

  it('noHeader 为 true 时仅返回纯 base64 内容', async () => {
    const content = Buffer.from('fake-jpeg');
    const filePath = tmpFile('img.jpg', content);
    await fs.writeFile(filePath, content);
    try {
      const result = await imageToBase64DataURL(filePath, true);
      expect(result).toBe(content.toString('base64'));
      expect(result).not.toContain('data:');
    } finally {
      await fs.unlink(filePath).catch(() => undefined);
    }
  });

  it('未知扩展名回退到 application/octet-stream', async () => {
    const content = Buffer.from('raw');
    const filePath = tmpFile('img.bin', content);
    await fs.writeFile(filePath, content);
    try {
      const result = await imageToBase64DataURL(filePath);
      expect(result.startsWith('data:application/octet-stream;base64,')).toBe(
        true
      );
    } finally {
      await fs.unlink(filePath).catch(() => undefined);
    }
  });

  it('文件不存在时抛出 ENOENT', async () => {
    await expect(
      imageToBase64DataURL(join(tmpdir(), `amiabot-missing-${Date.now()}.png`))
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('networkImageToBase64DataURL', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Buffer.from() 的小缓冲区可能来自 Node 的共享内存池，.buffer 会指向整个池。
  // 这里手动拷贝得到字节精确的独立 ArrayBuffer。
  const toArrayBuffer = (bytes: Buffer): ArrayBuffer => {
    const ab = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(ab).set(bytes);
    return ab;
  };

  const stubFetch = (options: {
    ok?: boolean;
    status?: number;
    body?: string;
    contentType?: string | null;
  }) => {
    const bodyBytes = options.body ?? '';
    const fetchMock = vi.fn().mockResolvedValue({
      ok: options.ok ?? true,
      status: options.status ?? 200,
      statusText: 'OK',
      arrayBuffer: async () => toArrayBuffer(Buffer.from(bodyBytes)),
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-type' ? options.contentType : null,
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('远端图片转换为带 content-type 的 data URL', async () => {
    stubFetch({ body: 'image-bytes', contentType: 'image/webp' });

    const result = await networkImageToBase64DataURL('https://x/y.webp');
    const expected = Buffer.from('image-bytes').toString('base64');
    expect(result).toBe(`data:image/webp;base64,${expected}`);
  });

  it('noHeader 为 true 时仅返回纯 base64', async () => {
    stubFetch({ body: 'abc', contentType: 'image/png' });

    const result = await networkImageToBase64DataURL('https://x/y.png', true);
    expect(result).toBe(Buffer.from('abc').toString('base64'));
  });

  it('响应缺少 content-type 时回退到 application/octet-stream', async () => {
    stubFetch({ body: 'abc', contentType: null });

    const result = await networkImageToBase64DataURL('https://x/y');
    expect(result.startsWith('data:application/octet-stream;base64,')).toBe(
      true
    );
  });

  it('非 2xx 响应抛出错误', async () => {
    stubFetch({ ok: false, status: 404 });

    await expect(
      networkImageToBase64DataURL('https://x/missing.png')
    ).rejects.toThrow('Failed to fetch image: 404');
  });
});

describe('hexToRgba', () => {
  it('6 位十六进制转换为 RGBA（默认不透明）', () => {
    expect(hexToRgba('#FF8000')).toEqual([255, 128, 0, 255]);
  });

  it('支持小写十六进制', () => {
    expect(hexToRgba('#ff8000')).toEqual([255, 128, 0, 255]);
  });

  it('8 位十六进制包含 Alpha 通道', () => {
    expect(hexToRgba('#FF800080')).toEqual([255, 128, 0, 128]);
  });

  it('允许省略 # 前缀', () => {
    expect(hexToRgba('FF8000')).toEqual([255, 128, 0, 255]);
  });

  it('长度非法（3/5/7 位、空串）时抛出错误', () => {
    expect(() => hexToRgba('#FFF')).toThrow('无效的十六进制颜色格式');
    expect(() => hexToRgba('#FFFF')).toThrow('无效的十六进制颜色格式');
    expect(() => hexToRgba('#FFFFF')).toThrow('无效的十六进制颜色格式');
    expect(() => hexToRgba('')).toThrow('无效的十六进制颜色格式');
  });

  it('双 # 前缀时长度非法抛出错误', () => {
    // replace('#','') 仅移除第一个 #，剩余长度 7 仍非法
    expect(() => hexToRgba('##FF8000')).toThrow('无效的十六进制颜色格式');
  });

  it('非十六进制字符不抛错但解析为 NaN（现状固化）', () => {
    // 现状：未校验字符合法性，parseInt 产出 NaN
    expect(hexToRgba('#GGGGGG')).toEqual([NaN, NaN, NaN, 255]);
  });
});

describe('renderTemplate', () => {
  it('替换 {{key}} 占位符', () => {
    expect(renderTemplate('Hello {{name}}', { name: 'World' })).toBe(
      'Hello World'
    );
  });

  it('支持 {{ key }} 带空格的占位符', () => {
    expect(renderTemplate('Hello {{ name }}', { name: 'World' })).toBe(
      'Hello World'
    );
  });

  it('同一模板多次出现同一占位符全部替换', () => {
    expect(renderTemplate('{{a}}+{{a}}', { a: 1 })).toBe('1+1');
  });

  it('数字与 null 值被转换为字符串', () => {
    expect(renderTemplate('{{n}}', { n: 42 })).toBe('42');
    expect(renderTemplate('{{x}}', { x: null })).toBe('null');
  });

  it('值为 undefined 时输出字符串 "undefined"（现状固化）', () => {
    expect(renderTemplate('{{x}}', { x: undefined })).toBe('undefined');
  });

  it('缺失的占位符保持原样', () => {
    expect(renderTemplate('{{missing}} world', {})).toBe('{{missing}} world');
  });

  it('值为 $& 等替换特殊符号时不被二次解释', () => {
    // replace 回调返回值不做 $ 模式替换，$& 应原样输出
    expect(renderTemplate('{{k}}', { k: '$&' })).toBe('$&');
    expect(renderTemplate('{{k}}', { k: "$'$`" })).toBe("$'$`");
  });

  it('占位符 key 含连字符等非 \\w 字符时不匹配、保持原样', () => {
    expect(renderTemplate('{{user-name}}', { 'user-name': 'x' })).toBe(
      '{{user-name}}'
    );
  });

  it('三重大括号 {{{key}}} 内层仍被替换（现状固化）', () => {
    expect(renderTemplate('{{{name}}}', { name: 'X' })).toBe('{X}');
  });

  it('原型链上的属性不算作模板数据', () => {
    // hasOwnProperty 防御：{} 不含自有 toString，占位符应保留
    expect(renderTemplate('{{toString}}', {})).toBe('{{toString}}');
  });

  it('无占位符的模板原样返回、空模板返回空串', () => {
    expect(renderTemplate('plain text', { a: 1 })).toBe('plain text');
    expect(renderTemplate('', { a: 1 })).toBe('');
  });
});

describe('extractAfterCaseInsensitive', () => {
  it('不区分大小写提取匹配点之后的内容', () => {
    expect(extractAfterCaseInsensitive('hello World test', 'world')).toBe(
      ' test'
    );
  });

  it('匹配词本身也忽略大小写', () => {
    expect(extractAfterCaseInsensitive('HELLO world', 'WoRlD')).toBe('');
  });

  it('未匹配时返回原串', () => {
    expect(extractAfterCaseInsensitive('abcdef', 'xyz')).toBe('abcdef');
  });

  it('多次出现时取第一次匹配', () => {
    expect(extractAfterCaseInsensitive('aXbXc', 'x')).toBe('bXc');
  });

  it('匹配在开头时返回剩余全部', () => {
    expect(extractAfterCaseInsensitive('key: value', 'key:')).toBe(' value');
  });
});

describe('levenshtein_similarity', () => {
  it('两个空串相似度为 1', () => {
    expect(levenshtein_similarity('', '')).toBe(1);
  });

  it('一空一非空相似度为 0', () => {
    expect(levenshtein_similarity('', 'abc')).toBe(0);
    expect(levenshtein_similarity('abc', '')).toBe(0);
  });

  it('相同字符串相似度为 1', () => {
    expect(levenshtein_similarity('kitten', 'kitten')).toBe(1);
  });

  it('经典 kitten/sitting 编辑距离为 3，相似度 4/7', () => {
    expect(levenshtein_similarity('kitten', 'sitting')).toBeCloseTo(4 / 7, 10);
  });

  it('结果与参数顺序无关', () => {
    expect(levenshtein_similarity('sitting', 'kitten')).toBeCloseTo(4 / 7, 10);
  });

  it('单字符替换按比例扣分', () => {
    expect(levenshtein_similarity('abc', 'abd')).toBeCloseTo(2 / 3, 10);
  });

  it('完全不同时相似度为 0', () => {
    expect(levenshtein_similarity('aaa', 'bbb')).toBe(0);
  });
});

describe('emojiToFaceId / faceIdToEmoji', () => {
  it('单码点 emoji 转为 UTF-32 BE 整数', () => {
    // ❤️ 去掉变体选择符 U+FE0F 后剩 U+2764 = 10084
    expect(emojiToFaceId('❤️')).toBe('10084');
    expect(emojiToFaceId('😀')).toBe(String(0x1f600));
  });

  it('普通字符同样按码点编码', () => {
    expect(emojiToFaceId('A')).toBe('65');
  });

  it('多码点 emoji（ZWJ 序列）往返转换保持一致', () => {
    const family = '👨‍👩‍👦';
    expect(faceIdToEmoji(emojiToFaceId(family))).toBe(family);
  });

  it('变体选择符在往返后丢失（现状固化）', () => {
    // faceIdToEmoji 无法还原被移除的 U+FE0F，输出不带变体符的 ❤
    expect(faceIdToEmoji(emojiToFaceId('❤️'))).toBe('❤');
  });

  it('非法 FaceId 输入返回 [faceId] 兜底格式', () => {
    expect(faceIdToEmoji('not-a-number')).toBe('[not-a-number]');
  });

  it('FaceId 为 0 时返回空字符串（现状固化）', () => {
    expect(faceIdToEmoji('0')).toBe('');
  });
});

describe('extractXmlTag', () => {
  it('提取标签内文本', () => {
    expect(extractXmlTag('<a>hello</a>', 'a')).toBe('hello');
  });

  it('标签带属性时仍可提取', () => {
    expect(extractXmlTag('<a href="x">hi</a>', 'a')).toBe('hi');
  });

  it('多个同名标签时取第一个（非贪婪）', () => {
    expect(extractXmlTag('<a>1</a><a>2</a>', 'a')).toBe('1');
  });

  it('标签不存在时返回空字符串', () => {
    expect(extractXmlTag('<b>x</b>', 'a')).toBe('');
  });

  it('匹配忽略大小写', () => {
    expect(extractXmlTag('<A>x</A>', 'a')).toBe('x');
    expect(extractXmlTag('<a>x</a>', 'A')).toBe('x');
  });

  it('支持多行内容', () => {
    expect(extractXmlTag('<t>line1\nline2</t>', 't')).toBe('line1\nline2');
  });
});
