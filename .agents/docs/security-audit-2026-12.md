# AmiaBot 安全审查报告（2026-12-05）

本报告由两轮独立审查合并而成：GitHub Dependabot 依赖漏洞（80 项告警）与代码级安全审查（src/ 全量 110 个 TS/TSX 文件）。审查为只读操作，未修改任何源码。

## 第一部分：依赖漏洞（Dependabot，共 80 项）

### 总览

| 严重程度 | 数量 | 生产运行时依赖         | 构建工具链                  |
| -------- | ---- | ---------------------- | --------------------------- |
| critical | 5    | 3（全部为 handlebars） | 2（vitest / cross-spawn×2） |
| high     | 37   | 8                      | 29                          |
| medium   | 33   | 0                      | 33                          |
| low      | 5    | 0                      | 5                           |

### 生产依赖中的关键漏洞（按优先级）

| 依赖                | 严重程度         | 问题                                                             | 修复版本 | 说明                                                 |
| ------------------- | ---------------- | ---------------------------------------------------------------- | -------- | ---------------------------------------------------- |
| `handlebars ^4.7.8` | critical ×3      | JavaScript Injection via AST Type Confusion / Own Property Check | 4.7.10   | **实际上 src/ 中零引用（未使用依赖），直接移除即可** |
| `ws ^8.19.0`        | high ×2          | 内存耗尽 DoS（pong 帧 / 微小分片）                               | 8.23.0   | OneBot WebSocket 连接使用                            |
| `sharp ^0.34.5`     | high ×5          | 继承 libvips / libheif / librsvg 的 CVE                          | 0.35.5   | 处理外部图片（B 站封面等）                           |
| `zod ^4.3.6`        | high             | 校验超大常量时内存耗尽                                           | 4.6.6    | 配置与 chat 解析使用                                 |
| `joi ^18.0.2`       | high ×2 + medium | ReDoS / 原型替换                                                 | 18.3.1   | **src/ 中零引用，可移除**                            |
| `js-yaml ^4.1.1`    | high ×3          | YAML merge key 二次方 CPU DoS                                    | 4.3.2    | auto-reply 读取本地 YAML                             |

### 构建工具链漏洞（摘要）

集中在 `vite`（×9，任意文件读取/fs.deny 绕过/NTLM 泄露）、`vitest`（×4，文件读取）、`esbuild`、`postcss`、`minimatch`、`brace-expansion` 等，均为 devDependencies，生产镜像不包含（Dockerfile 多阶段无区分，但最终镜像运行时用不到这些包）。风险主要影响开发环境，集中升级即可。

### 修复方案

1. `pnpm remove handlebars joi`（零引用，直接消除 5 critical + 2 high）
2. `pnpm update ws sharp zod js-yaml --latest`（生产依赖升到修复版本）
3. devDependencies 集中 `pnpm up -L --dev` 一次拉动（vite 7.3.7+ / vitest 4.1.12+ / esbuild 0.25+）
4. 升级后跑 `pnpm test:run` + `pnpm build` 验证，Dependabot 告警将自动关闭

## 第二部分：代码级安全审查

威胁模型：QQ 群不可信用户输入（消息、命令、URL）、外部 API 响应、OneBot 事件数据。

### 高危

#### H-1 管理命令无鉴权，任意群员可开关全部功能

- 位置：[src/features/controller/feature.ts](src/features/controller/feature.ts#L27-L33)
- 唯一校验是 `isAtBot`（消息段为 @机器人），不检查发送者角色。任意群员发 `@bot /bot feat off all` 即可让该群所有功能立即下线，可反复开关骚扰。
- 修复：增加 `sender.role` ∈ {owner, admin} 校验（OneBot 群消息事件自带该字段），约 5 行改动；对 `all` 操作额外限频。

### 中危

#### M-1 第三方 API 返回的 URL 直接下发（供应链信任 + OneBot 端 SSRF 面）

- [src/features/chat/functions.ts](src/features/chat/functions.ts#L105-L160)：`sendMusic` 向第三方 `wyapi-1.toubiec.cn` 请求歌曲 URL，响应中的 `data.data[0].url` 未经验证直接进 `SendRecordMessage`。
- [src/features/comic/api.ts](src/features/comic/api.ts#L115-L171) / message.ts：漫画图片 `manga`/`url` 字段来自第三方 GitHub 仓库 JSON，仅校验"是字符串"，直接进 `SendImageMessage` / 群文本广播。
- 利用条件：第三方接口被劫持时，OneBot（NapCat）宿主机会请求任意指定 URL（含内网地址），且钓鱼链接可广播进群。
- 修复：对一切"外部响应再下发"的 URL 做协议白名单（仅 https）+ 域名后缀白名单（`*.music.126.net`、`storage.sekai.best` 等），构造 `SendRecordMessage`/`SendImageMessage` 前统一校验。

#### M-2 渲染浏览器 `--no-sandbox` + 允许加载任意外链

- [src/service/browser.ts](src/service/browser.ts#L80-L88)：Chromium 以 `--no-sandbox` 启动；`page.route` 仅拦截 `assets://`，其余请求放行。
- React renderToString 自动转义（无 script 注入路径，已确认），但 `<img src>` 等值最终来自 B 站/网易云 API 响应，上游数据被污染时可诱导渲染浏览器请求任意 URL；`--no-sandbox` 降低内核漏洞逃逸门槛。
- 修复：渲染 Context 沿用 `page.route` 机制加域名白名单（非白名单 `route.abort()`）；容器以非特权用户运行后移除 `--no-sandbox`。

#### M-3 Chat 功能 Prompt 注入面（标注性）

- [src/features/chat/feature.ts](src/features/chat/feature.ts#L141-L200)：用户昵称/群名片/消息全部拼入 system prompt；模型生成的 `<memory>` 原样持久化并在后续对话注入（可被污染放大）；解析失败降级路径直接回发模型原始输出。
- 建议：memory 写入加长度/内容约束；降级路径静默丢弃而非回发。

### 低危

| 编号 | 问题                                                                                                      | 位置                                                 | 修复                                                                                    |
| ---- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| L-1  | 健康检查 8080 监听所有接口、异常回显 error.message                                                        | [src/server/health.ts](src/server/health.ts#L80-L85) | 绑定 `127.0.0.1`；异常仅返回 "DOWN"                                                     |
| L-2  | 任意消息触发对外请求：b23.tv 短链（放大请求量）；`owner/repo` 宽松正则携带 GITHUB_TOKEN 触发 API 消耗配额 | bilibili/const.ts、github/feature.ts                 | github 解析收紧为 `github.com/` 前缀；加全局限速（现有 1s/用户冷却 + 5 分钟去重已缓解） |
| L-3  | debug 日志全量打印消息明文与 base64 上传块                                                                | onebot.client.ts:170/261-282/474                     | 生产不输出（现状 level=warn 已缓解）；对 chunk_data/params.message 做截断脱敏           |

### 未发现问题的类别（已确认）

| 类别          | 结论                                                                                   |
| ------------- | -------------------------------------------------------------------------------------- |
| 硬编码密钥    | 全部凭据经环境变量 + Zod 校验；`.env` 已被 gitignore，git 仅追踪空白模板               |
| 命令注入      | 唯一 `spawn('ffmpeg', [...])` 数组参数形式、输入全为本地临时文件路径                   |
| 路径遍历      | BV 号被 `BV_PATTERN` 限定字母数字；浏览器 `assets://` 路由有规范的遍历防护（正面实践） |
| SQL 注入      | 全部查询 `$n` 参数化；唯一插值 `timeField` 为代码内白名单常量                          |
| XSS/HTML 注入 | 无 dangerouslySetInnerHTML / innerHTML / triple-stache；React renderToString 自动转义  |
| eval/反序列化 | 无 eval/new Function/vm；js-yaml v4 默认 safe schema 且输入为本地配置                  |

### 正面实践（值得保持）

- fetch 均显式 timeout；发送消息有长度上限；`pnpm.onlyBuiltDependencies` 限制安装期脚本；sharp/ffmpeg 临时文件 finally 清理；DB 凭据完全外置。

### 依赖配置补充发现

- 未使用依赖：`handlebars`、`joi`、`zod-to-json-schema`（src 零引用）；`@types/node-fetch` v2 与 v3 运行时不匹配。均建议移除/修正。

## 修复优先级路线图

1. **立即**：H-1 鉴权（~5 行）；`pnpm remove handlebars joi`（消除 5 critical）
2. **短期**：生产依赖升级（ws/sharp/zod/js-yaml）；M-1 域名白名单工具函数；L-1 绑定 127.0.0.1
3. **中期**：M-2 渲染白名单 + 沙箱恢复；devDependencies 集中升级；L-2/L-3
4. **持续**：M-3 memory 约束；CI 引入 `pnpm audit` 自动检查

## 附：验证方式

- 依赖修复后 Dependabot 告警自动关闭，`gh api repos/Parallel-SEKAI/AmiaBot/dependabot/alerts?state=open` 应归零
- H-1 修复后以普通群员身份发送 `@bot /bot feat off` 应被拒绝
- 完整证据（文件行号、代码片段、利用条件）见本报告各条目
