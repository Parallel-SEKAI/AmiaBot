/**
 * t2s 繁简转换单元测试
 *
 * 覆盖 src/utils/t2s.ts 的 convertToSimplified。
 * opencc-js 是纯 JS 本地字典库（无网络、无 DB），直接使用真实库调用。
 *
 * 注意：t->cn 是字符级转换 + 部分词汇修正。「伺服器」这类简繁同形
 * 字符组成的词不会被转换，此处固化该现状。
 */
import { describe, it, expect } from 'vitest';
import { convertToSimplified } from '../src/utils/t2s.js';

describe('convertToSimplified', () => {
  describe('常用繁体词条转换为简体', () => {
    it('簡體 -> 简体', () => {
      expect(convertToSimplified('簡體')).toBe('简体');
    });

    it('繁體中文 -> 繁体中文', () => {
      expect(convertToSimplified('繁體中文')).toBe('繁体中文');
    });

    it('客戶端 -> 客户端', () => {
      expect(convertToSimplified('客戶端')).toBe('客户端');
    });

    it('郵件 -> 邮件', () => {
      expect(convertToSimplified('郵件')).toBe('邮件');
    });

    it('軟體 -> 软体', () => {
      expect(convertToSimplified('軟體')).toBe('软体');
    });

    it('記憶體 -> 记忆体', () => {
      expect(convertToSimplified('記憶體')).toBe('记忆体');
    });
  });

  describe('繁体句子片段', () => {
    it('整句繁体正确转换为简体', () => {
      expect(convertToSimplified('這裡的風景真美，我們一起去看龍馬精神')).toBe(
        '这里的风景真美，我们一起去看龙马精神'
      );
    });

    it('萬聖節快樂 -> 万圣节快乐', () => {
      expect(convertToSimplified('萬聖節快樂')).toBe('万圣节快乐');
    });

    it('中英数字混排时仅转换中文部分', () => {
      expect(convertToSimplified('Hello 世界 123 號')).toBe(
        'Hello 世界 123 号'
      );
    });
  });

  describe('简体与边界输入', () => {
    it('简体文本原样返回', () => {
      expect(convertToSimplified('你好世界')).toBe('你好世界');
      expect(convertToSimplified('简体字不会被改变')).toBe('简体字不会被改变');
    });

    it('ASCII 与数字原样返回', () => {
      expect(convertToSimplified('Hello World 123!')).toBe('Hello World 123!');
    });

    it('空字符串输入返回空字符串', () => {
      expect(convertToSimplified('')).toBe('');
    });

    it('标点符号与空格原样保留', () => {
      expect(convertToSimplified('測試，試試。')).toBe('测试，试试。');
    });
  });

  describe('现状固化：字符级转换的局限', () => {
    it('「伺服器」输出不变的字符（简繁同形，词汇级不修正）', () => {
      // TODO: 若未来切换到支持词汇级转换的库，「伺服器」应转为「服务器」
      expect(convertToSimplified('伺服器')).toBe('伺服器');
    });
  });
});
