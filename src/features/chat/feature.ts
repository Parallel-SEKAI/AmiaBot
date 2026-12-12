/* eslint-disable @typescript-eslint/no-explicit-any */
import logger from '../../config/logger.js';
import { onebot } from '../../onebot/index.js';
import {
  RecvMessage,
  RecvImageMessage,
} from '../../onebot/message/recv.entity.js';
import {
  SendMessage,
  SendTextMessage,
} from '../../onebot/message/send.entity.js';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { openai } from '../../service/openai.js';
import { config } from '../../config/index.js';
import {
  renderTemplate,
  networkImageToBase64DataURL,
  extractXmlTag,
} from '../../utils/index.js';
import { Group } from '../../onebot/group/group.entity.js';
import { User } from '../../onebot/user/user.entity.js';
import { z } from 'zod';
import {
  addChatHistory,
  getLatestChatHistory,
  getUserInfo,
  updateUserInfo,
} from './db.js';
import { safeVoid } from '../../utils/safe-async.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const prompt = readFileSync(
  join(__dirname, '../../../assets/chat/prompt.md'),
  'utf8'
);

const ChatResponseSchema = z.object({
  dialogue: z.string().describe('机器人的回复内容'),
  favor: z.number().min(-5).max(5).describe('对用户的好感度变化，范围-5到+5'),
  memory: z.string().describe('对用户的记忆'),
});

/**
 * 初始化聊天功能模块
 * 注册 'amia' 指令，用于与 AI 角色进行情境对话
 */
export async function init() {
  logger.info('[feature] Init chat feature');
  onebot.registerCommand(
    'chat',
    'amia',
    '与Amia进行对话',
    'Amia 你好',
    async (data) => {
      await chat(data);
    }
  );
}

/**
 * 核心聊天处理函数
 * 负责收集上下文（用户信息、好感度、群聊历史）、调用 AI 并更新状态
 * @param data 原始消息数据
 */
async function chat(data: Record<string, any>) {
  const message = RecvMessage.fromMap(data);
  logger.info(
    '[feature.chat][Group: %d][User: %d] %s',
    message.groupId,
    message.userId,
    message.rawMessage
  );

  try {
    // 1. 读取用户信息
    const userInfo = await getUserInfo(message.userId!);
    logger.info(
      '[feature.chat][User: %d] favor: %d, memory: %s',
      message.userId,
      userInfo?.favor || 0,
      userInfo?.memory || 'none'
    );

    const group = new Group(message.groupId!);
    const user = new User(message.userId, message.groupId!);

    // 2. 并行获取Onebot历史记录和数据库历史记录
    const [, , onebotHistory, dbHistory] = await Promise.all([
      group.init(),
      user.init(),
      group.getHistory({ count: 5 }), // Onebot获取的历史记录
      getLatestChatHistory(message.groupId!, 5), // 数据库获取的历史记录
    ]);

    // 3. 格式化Onebot历史记录
    const formattedOnebotHistory = onebotHistory
      .map((msg) => msg.toString())
      .join('\n');

    // 4. 格式化数据库历史记录
    const formattedDbHistory = dbHistory
      .map((history) => {
        return `(${history.user_nick}/${history.user_id})[${history.time.toLocaleString()}]${history.message}`;
      })
      .join('\n');

    type ContentPart =
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } };

    // 构建内容数组，包含文本和图片
    const content: Array<ContentPart> = [
      { type: 'text', text: message.toString() },
    ];

    // 处理消息中的图片
    for (const msg of message.message) {
      if (msg instanceof RecvImageMessage && msg.url) {
        try {
          const base64Image = await networkImageToBase64DataURL(msg.url, true);
          content.push({
            type: 'image_url',
            image_url: {
              url: `data:image/jpeg;base64,${base64Image}`,
            },
          });
        } catch (error) {
          logger.error('[feature.chat] Failed to process image:', error);
          // 如果图片处理失败，添加文本提示
          content.push({
            type: 'text',
            text: '[Unable to process image]',
          });
        }
      }
    }

    const system = renderTemplate(prompt, {
      group: group.name,
      group_history: formattedOnebotHistory, // Onebot获取的历史记录
      history: formattedDbHistory, // 数据库获取的历史记录
      group_info: `
群名称: ${group.name}
群主ID: ${group.ownerId}
成员数量: ${group.memberCount}
最大成员数量: ${group.maxMemberCount}
群描述: ${group.description}
创建时间: ${group.createTime}
群等级: ${group.level}
活跃成员数量: ${group.activeMemberCount}
      `.trim(),
      time: new Date().toLocaleString(),
      user: `
昵称: ${user.nickname}
备注: ${user.remark}
性别: ${user.sex}
年龄: ${user.age}
QQ等级: ${user.qqLevel}
生日: ${user.birthday ? user.birthday.toLocaleDateString() : '未知'}
个性签名: ${user.longNick}
国家: ${user.country}
省份: ${user.province}
城市: ${user.city}
邮箱: ${user.email}
注册年份: ${user.regYear}
是否VIP: ${user.isVip}
是否年费VIP: ${user.isYearsVip}
VIP等级: ${user.vipLevel}
群名片: ${user.card}
群等级: ${user.groupLevel}
加入时间: ${user.joinTime ? user.joinTime.toLocaleString() : '未知'}
最后发言时间: ${user.lastSentTime ? user.lastSentTime.toLocaleString() : '未知'}
是否机器人: ${user.isRobot}
群角色: ${user.role}
群头衔: ${user.title}
好感度: ${userInfo?.favor || 0}
记忆: ${userInfo?.memory || ''}
      `.trim(),
      // message: JSON.stringify(content), // 修改：将完整内容（包括图片）作为消息
      favor: userInfo?.favor || 0,
      memory: userInfo?.memory || '',
    });

    // writeFileSync('prompt.input.md', system, 'utf8');

    // 调用OpenAI API
    const response = await openai.chat.completions.create({
      model: config.openai.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: content }, // 添加包含图片的消息内容
      ],
      // response_format: { type: 'json_object' }, // 移除 JSON 限制
      ...(config.openai.maxToken > 0
        ? { max_tokens: config.openai.maxToken }
        : {}),
    });

    const usage = response.usage;
    if (usage) {
      const usageInfo = `Token Usage: Prompt: ${usage.prompt_tokens || 0}, Completion: ${usage.completion_tokens || 0}, Total: ${usage.total_tokens || 0}`;
      logger.info('[OpenAI] %s', usageInfo);
    }

    const responseText = response.choices[0]?.message?.content || '';

    if (responseText) {
      try {
        // 清理可能存在的 markdown 代码块标记
        let cleanedResponse = responseText.trim();
        if (cleanedResponse.startsWith('```')) {
          cleanedResponse = cleanedResponse
            .replace(/^```(?:xml)?\s*|```$/g, '')
            .trim();
        }

        // 提取 XML 标签内容
        const dialogue = extractXmlTag(cleanedResponse, 'dialogue');
        const favorStr = extractXmlTag(cleanedResponse, 'favor');
        const memory = extractXmlTag(cleanedResponse, 'memory');

        if (!dialogue) {
          throw new Error('Missing <dialogue> tag in response');
        }

        const favor = favorStr ? parseInt(favorStr, 0) : 0;

        // 构建解析后的对象
        const parsedResponse = {
          dialogue,
          favor: isNaN(favor) ? 0 : favor,
          memory: memory || userInfo?.memory || '',
        };

        // 使用Zod schema验证响应
        const validatedResponse = ChatResponseSchema.parse(parsedResponse);

        // 5. 存储用户的聊天记录
        await addChatHistory(
          message.groupId!,
          message.userId!,
          message.nickname!,
          message.rawMessage
        );

        // 6. 发送验证后的响应内容
        safeVoid(
          new SendMessage({
            message: new SendTextMessage(validatedResponse.dialogue),
          }).send({
            recvMessage: message,
          }),
          'features/chat/feature.ts'
        );

        // 7. 存储机器人的回复
        await addChatHistory(
          message.groupId!,
          0, // 机器人ID，使用0表示
          'Amia', // 机器人昵称
          validatedResponse.dialogue
        );

        // 8. 更新用户的好感度和记忆
        await updateUserInfo(
          message.userId!,
          validatedResponse.favor,
          validatedResponse.memory
        );

        logger.info(
          '[feature.chat] Favor change: %d, memory: %s',
          validatedResponse.favor,
          validatedResponse.memory
        );
      } catch (error) {
        logger.error('[feature.chat] Failed to parse JSON response:', error);
        // 如果解析失败，回退到直接发送原始文本
        safeVoid(
          new SendMessage({
            message: new SendTextMessage(responseText),
          }).send({
            recvMessage: message,
          }),
          'features/chat/feature.ts'
        );
      }
    }
  } catch (error) {
    logger.error('[feature.chat] Failed to process chat message:', error);
    // 发送错误提示
    safeVoid(
      new SendMessage({
        message: new SendTextMessage('抱歉，我现在有点忙，稍后再和你聊吧。'),
      }).send({
        recvMessage: message,
      }),
      'features/chat/feature.ts'
    );
  }
}
