import React from 'react';
import { config } from '../../config/index.js';
import logger from '../../config/logger.js';
import { onebot } from '../../onebot/index.js';
import { RecvMessage } from '../../onebot/message/recv.entity.js';
import {
  SendMessage,
  SendImageMessage,
  SendTextMessage,
} from '../../onebot/message/send.entity.js';
import { ReactRenderer } from '../../service/render/react.js';
import { HelpCard, CommandInfo } from '../../components/ui/HelpCard.js';
import { featureManager } from '../feature-manager.js';
import { safeVoid } from '../../utils/safe-async.js';

/**
 * 初始化帮助功能模块
 * 注册 'help' 指令，通过 React 渲染生成精美的指令列表图片
 */
export async function init() {
  logger.info('[feature] Init help feature');
  onebot.registerCommand(
    'help',
    'help',
    '显示帮助信息',
    'help',
    async (data) => {
      const message = RecvMessage.fromMap(data);
      logger.info(
        '[feature.help][Group: %d][User: %d] %s',
        message.groupId,
        message.userId,
        message.rawMessage
      );

      const helpText = config.helpText.replace(/\\n/g, '\n');
      try {
        const groupedCommands: Record<string, CommandInfo[]> = {};
        for (const cmd of onebot.commands) {
          const feature = cmd.featureName
            ? featureManager.getFeature(cmd.featureName)
            : undefined;
          const groupName = feature?.description || feature?.name || '通用指令';

          if (!groupedCommands[groupName]) {
            groupedCommands[groupName] = [];
          }
          groupedCommands[groupName].push({
            pattern: cmd.pattern,
            description: cmd.description,
            example: cmd.example,
          });
        }

        const imageBuffer = await ReactRenderer.renderToImage(
          React.createElement(HelpCard, {
            helpText,
            groupedCommands,
          })
        );

        safeVoid(
          new SendMessage({
            message: [
              new SendTextMessage(helpText),
              new SendImageMessage(imageBuffer),
            ],
          }).reply(message),
          'features/help/feature.ts'
        );
      } catch (error) {
        logger.error('[feature.help] Failed to render help info: %s', error);
        safeVoid(
          new SendMessage({
            message: new SendTextMessage(helpText),
          }).reply(message),
          'features/help/feature.ts'
        );
      }
    }
  );
}
