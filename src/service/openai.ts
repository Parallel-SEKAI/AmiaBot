import OpenAI from 'openai';
import { config } from '../config/index.js';

/**
 * OpenAI API 客户端实例
 * 用于访问 Gemini 或其他兼容 OpenAI 接口的 AI 服务
 *
 * 注意：openai SDK v6 在构造时强校验 apiKey，缺失即抛错。
 * 这里在未配置时传入占位值，保持与旧版一致的行为：
 * 进程可正常启动，实际调用时由各 feature 层的 try/catch 处理 401 错误。
 */
export const openai = new OpenAI({
  apiKey: config.openai.apiKey || 'missing-OPENAI_API_KEY',
  baseURL: config.openai.baseUrl,
  defaultHeaders: {
    'User-Agent': config.openai.userAgent,
  },
});
