# 未捕获异常审查报告（2026-12-13）

审查范围：src/ 全量。审查为只读操作，未修改任何源码。

## 背景

- 运行环境为 Node 25（Dockerfile 为 `node:25-alpine`）。Node 15 起，未处理的 Promise rejection 默认等同于 uncaughtException，会直接终止进程。
- `src/main.ts` 只对启动阶段做了 `.catch`，没有注册全局的 `process.on('unhandledRejection')` 与 `process.on('uncaughtException')`。因此运行期任何一处漏捕获都会导致整个 Bot 退出。
- `pnpm lint` 通过。`@typescript-eslint/no-floating-promises` 无法发现“把 async 函数交给 EventEmitter / setTimeout / setInterval”以及 `void promise` 这类情况，因此这些位置需要人工审查。

## 一、高风险（运行期可导致进程退出）

### 1. `void new SendMessage(...).send()/reply()`（约 32 处）

`SendMessage.send()` 与 `reply()` 在以下情况会 throw：无法确定消息类型、原消息已被撤回（`was recalled`）、HTTP 请求失败或超时、文本超长（`Text Too Long`）、响应中缺少 message_id。

使用 `void` 抛弃 Promise 后，上述任一情况都会产生 unhandled rejection，进程退出。

涉及文件（均在 src/features/ 下）：controller、chat（feature.ts、functions.ts）、pjsk-sticker、poke（functions.ts）、dice、joke、choice、help、ping、comic、like 等。

### 2. WebSocket `onmessage` 同步回调（onebot.client.ts 约 470-579 行）

- `JSON.parse(dataStr)` 无 try/catch，收到非法 JSON 会同步抛出，触发 uncaughtException。
- `RecvMessage.fromMap`、`convertToSimplified`、正则匹配以及 `this.emit(...)` 的同步监听器抛错，都会逃逸到进程层。
- `void message.like(...)`（第 553 行）调用 `onebot.action`，失败时为 unhandled rejection。

### 3. 通过 `onebot.on(...)` 注册的 async 监听器

EventEmitter 不会处理 async 监听器返回的 rejected Promise。

- `features/poke/feature.ts`：整个监听器无 try/catch，`checkFeatureEnabled` 或 `func(...)` 抛错即崩溃。
- `features/welcome/feature.ts`：`checkFeatureEnabled` 位于 try 之外。
- `onebot.client.ts` 的 `echoMessage`（`this.on('all', ...)`）：访问 `eventData.sender.card`，若 `sender` 缺失会抛 TypeError，且无任何 catch。
- `features/auto-recall/feature.ts`：已有 try/catch，安全。

### 4. 未包裹的异步定时器回调

- `features/guess-card/feature.ts` 第 126 行：`setTimeout(async () => ...)`，内部 `getGameState`、`sendAnswer`、`deleteGameState` 抛错即崩溃。
- `features/guess-event/feature.ts` 第 327 行：同上。
- `features/guess-song/feature.ts` 第 440 行：`void (async () => ...)()` 无 try/catch，同上。
- guess-event 的 catch 块里又 `await new SendMessage(...).send()`，失败会从 catch 中再次抛出，不过它位于 command handler 内，会被 client 的 `.catch` 吞掉，影响较小。

## 二、中低风险

| 位置                                                           | 问题                                                                                                                                                           |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `features/bilibili/download.ts` 约 125-129 行                  | `body.pipe(fileStream)` 没有监听 `fileStream` 的 `error`，磁盘满或权限问题会触发未监听的 error 事件，进程退出                                                  |
| `features/guess-song/feature.ts` `downloadFile`（约 60-92 行） | `createWriteStream` 的 `error` 监听器只在收到响应后才注册；`response` 自身没有 `error` 监听；状态码非 200 时 fileStream 未关闭                                 |
| `service/browser.ts` `setupLifecycle`（约 116-125 行）         | `void cleanup()` 中 `this.close()` 抛错会成为 unhandled rejection                                                                                              |
| `service/browser.ts` `usePage` 的超时 Promise                  | `setTimeout` 未清理，`finally` 中 `context.close()` 抛错会覆盖原始异常                                                                                         |
| `server/health.ts`                                             | `http.Server` 没有 `error` 监听，8080 端口被占用会直接抛 uncaughtException                                                                                     |
| `service/db.ts` `pool.on('error')`                             | 重连后 `pool = new Pool(...)`，但 `export default pool` 导出的是旧对象，其他模块仍使用已 `end()` 的旧连接池，后续查询持续失败；新池也未重新绑定 `connect` 监听 |

## 三、已确认安全的位置

- `onebot.client.ts` 中命令分发使用了 `cmd.handler(...).catch(...)`。
- `registerCommand` 的包装函数返回的 Promise 由上述 `.catch` 兜底。
- `initLoginInfo().catch`、`pool.end().catch`、health 检查路由内的 try/catch、`getHealthStatus` 的 try/catch/finally。
- `state.ts`、`recv.entity.ts`、`netease/commands.ts`、`reply/db.ts` 中的 `setInterval` 回调均为同步的 Map 清理，没有异步风险。
- `netease/api.ts` 中的 `JSON.parse` 均在 try 块内。
- `chat/functions.ts` 的 `https.request` 已监听 `error`，`JSON.parse` 在 try 内。

## 四、建议修复方案（尚未实施）

1. 在 `src/main.ts` 注册 `process.on('unhandledRejection')` 与 `process.on('uncaughtException')`，使用 `logger.error` 记录后继续运行，作为最后一道兜底。
2. 新增统一工具函数，例如 `safeVoid(promise, context)`，内部执行 `promise.catch(err => logger.error(...))`，并替换全部 `void new SendMessage(...)` 与 `void message.like(...)`。
3. 将 `ws.onmessage` 的整个函数体用 try/catch 包裹，并对 JSON.parse 单独处理。
4. 为 poke、welcome、echoMessage 加 try/catch；封装 `safeOn(event, handler)`，统一捕获 async 监听器的异常。
5. 为 guess-card、guess-event、guess-song 的计时器回调增加 try/catch。
6. 为文件流补充 `error` 监听，为 health server 增加 `server.on('error')`。
7. 修复 db.ts 连接池重连后的导出引用问题，改为导出可重建的包装对象。
8. 可选：启用 ESLint 规则 `@typescript-eslint/no-misused-promises`，并为 `void` 使用增加约束。
