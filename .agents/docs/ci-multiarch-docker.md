# CI 多架构 Docker 镜像构建交接文档

## 变更目的

AmiaBot 的 `.github/workflows/push-main.yml` 负责在推送 `main` 分支时构建多架构 Docker 镜像（`linux/amd64` + `linux/arm64`）并推送至 Docker Hub `xiaocaoooo/amia-bot`，使 arm64 设备（Apple Silicon、树莓派、ARM 服务器等）可直接拉取运行。此前该镜像仅有 amd64 单架构版本。方案已迭代两版，当前生效第二版。

## 演进概览

|                | 第一版（QEMU，已废弃）                    | 第二版（当前生效）                                                         |
| -------------- | ----------------------------------------- | -------------------------------------------------------------------------- |
| 拓扑           | 单个 `docker-build-push` job              | `docker-build-amd64` 与 `docker-build-arm64` 并行 + `merge-and-push` 合并  |
| arm64 构建方式 | amd64 运行器 + QEMU 用户态模拟            | GitHub 原生 arm64 运行器（`ubuntu-24.04-arm`），原生执行                   |
| 产物整合       | 单次构建内直接生成 manifest list 并打标签 | 各架构以匿名 digest 推送，`docker buildx imagetools create` 二次合并打标签 |
| 并行性         | 两架构串行（同一运行器）                  | 两架构并行（不同运行器）                                                   |
| 主要风险       | QEMU 模拟编译慢 3~10 倍、可能超时         | 无模拟风险；结构略复杂                                                     |

## 第一版方案：QEMU 模拟（已废弃，演进记录）

第一版在单个 `ubuntu-latest` 运行器上使用 `docker/setup-qemu-action@v3`（binfmt_misc 注册 QEMU 用户态模拟器），由 `docker/setup-buildx-action` 的 BuildKit 构建器在同一次构建中以 `platforms: linux/amd64,linux/arm64` 产出双架构镜像，配 `cache-from: type=gha` / `cache-to: type=gha,mode=max` 缓存，直接推送为 `latest` 与 `sha-<commit>` 两个标签的 manifest list。

废弃原因：

1. **模拟极慢**：arm64 镜像构建的每个步骤（依赖安装、`tsc` 编译等 CPU 密集任务）均在用户态模拟下执行，通常慢 3~10 倍。
2. **模拟编译风险**：若平台预编译包解析失败，原生依赖（sharp、`@parcel/watcher`）回退 node-gyp 源码编译时，QEMU 下可能耗时数十分钟甚至触发 job 6 小时上限。
3. **串行瓶颈**：两架构在同一运行器上先后构建，总时长为两者之和。

### 兼容性排查结论（两版通用，仍然有效）

- `sharp@^0.34.5`、`esbuild`（tsx/vitepress/tailwindcss 间接依赖）、`@parcel/watcher` 三个原生依赖均有 `linux-arm64-musl` 预编译二进制包（`.npmrc` 的 `only-built-dependencies` 已显式放行其安装脚本），alpine + arm64 组合无需 node-gyp 源码编译，风险低；`pg`、`ws`、`winston`、`react*`、`playwright-core` 等其余依赖为纯 JS，与架构无关。
- 基础镜像 `node:25-alpine` 与 `apk add ffmpeg` 均有官方 arm64 变体。
- 该结论同样适用于第二版：arm64 原生运行时镜像内的依赖安装行为不变，且不再叠加模拟开销，风险进一步降低。

### 既有问题记录（与多架构无关，两版均未修改）

Dockerfile 使用 `npm install -g pnpm@8`，而 `pnpm-lock.yaml` 为 lockfile v9 格式（pnpm 9/10）、CI 的 `build-and-check` job 使用 pnpm 10，`package.json` 无 `packageManager`/`engines` 约束。镜像内依赖还原因此存在版本漂移风险。建议后续将 Dockerfile 中 pnpm 升级为 10 并补充 `packageManager` 字段。

## 第二版方案：原生 arm64 运行器 + 分布式构建（当前生效）

### Job 拓扑与依赖关系

```
build-and-check (ubuntu-latest)
 ├─> docker-build-amd64  (ubuntu-latest)      ┐ 并行
 └─> docker-build-arm64  (ubuntu-24.04-arm)   ┘
        │（两者完成后）
        └─> merge-and-push (ubuntu-latest)
```

| job                  | runs-on          | needs                                                   | 步骤概要                                                                                                               |
| -------------------- | ---------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `build-and-check`    | ubuntu-latest    | —                                                       | 代码检查（未改动）                                                                                                     |
| `docker-build-amd64` | ubuntu-latest    | build-and-check                                         | Checkout → Buildx → Login → build-push-action（仅 amd64，push-by-digest）→ 导出 digest → 上传 artifact `digests-amd64` |
| `docker-build-arm64` | ubuntu-24.04-arm | build-and-check                                         | 与 amd64 job 完全对称，仅运行器、平台、artifact 名（`digests-arm64`）不同                                              |
| `merge-and-push`     | ubuntu-latest    | build-and-check, docker-build-amd64, docker-build-arm64 | 下载全部 digest（merge-multiple）→ Buildx → Login → `imagetools create` 合并打标签 → `inspect` 验证                    |

两个构建 job 互不依赖、并行执行，这是本方案提速的直接来源；总时长由第一版的"两架构之和"降为"两者之最大值"。

### push-by-digest 原理

各构建 job 的 `docker/build-push-action@v7` 不再用 `tags` 直接打标签，改为：

```yaml
outputs: type=image,name=xiaocaoooo/amia-bot,push-by-digest=true,name-canonical=true,push=true
```

- `push-by-digest=true`：镜像以匿名形式（仅 `sha256:<digest>` 寻址，不带任何 tag）推送到 Docker Hub registry，是分布式构建的关键。若两个并行 job 各自把单架构镜像推到同一 tag（如 `latest`），后推者的 manifest 会覆盖先推者，最终该 tag 只剩单架构（manifest 竞态）。匿名 digest 推送完全避开了标签写入，两个 job 之间零冲突。
- `name-canonical=true`：构建输出中附加 `name@digest` 规范引用，确保 action 的 `steps.build.outputs.digest` 输出正确产出。
- `push=true` 为 image exporter 参数：确保结果立即推送（此模式由 build-push-action 自动推断，显式写出以保持明确）。
- GHA 缓存（`cache-from: type=gha` / `cache-to: type=gha,mode=max`）在每个构建 job 中保留，amd64 与 arm64 的缓存按 job 隔离、各自生效。

### digest 通过 artifact 跨 job 传递

构建 job 侧（以 amd64 为例）：

```yaml
- name: Export digest
  run: |
    mkdir -p ${{ runner.temp }}/digests
    touch "${{ runner.temp }}/digests/${{ steps.build.outputs.digest }}"

- name: Upload digest
  uses: actions/upload-artifact@v4
  with:
    name: digests-amd64
    path: ${{ runner.temp }}/digests/*
    if-no-files-found: error
  if: always()
```

- `steps.build.outputs.digest` 的输出格式为 `sha256:<hex>`，以其整体作为文件名（Linux 文件名允许冒号）。
- `if: always()` 保证构建失败时仍执行上传；配合 `if-no-files-found: error`，digest 文件缺失会显式报错，不会静默产出空 artifact。
- merge job 侧用 `actions/download-artifact@v5` 的 `pattern: digests-*` + `merge-multiple: true` 把两个 artifact 的文件合并进同一目录。`merge-multiple: true` 必须开启，否则每个 artifact 会各自落到独立子目录，后续通配拼接将找不到文件。
- 与 Docker 官方 recipe 的等价差异：官方在导出时用 `${digest@sha256:}` 剥离 `sha256:` 前缀、合并时再补回；本仓库两端一致地使用完整 digest 文件名 + `%s` 占位（见下），效果等价。

### `imagetools create` 合并原理

```yaml
- name: Create manifest list and push
  working-directory: ${{ runner.temp }}/digests
  run: |
    docker buildx imagetools create \
      -t xiaocaoooo/amia-bot:latest \
      -t xiaocaoooo/amia-bot:sha-${{ github.sha }} \
      $(printf 'xiaocaoooo/amia-bot@%s ' *)
```

- 目录下 `*` 经 shell 通配展开为两个 digest 文件名（`sha256:<hex>` …），`printf 'xiaocaoooo/amia-bot@%s '` 逐个格式化为独立词元，最终命令行展开为：

  `docker buildx imagetools create -t xiaocaoooo/amia-bot:latest -t xiaocaoooo/amia-bot:sha-<commit> xiaocaoooo/amia-bot@sha256:aaa… xiaocaoooo/amia-bot@sha256:bbb…`

  已本地模拟验证：两个文件名恰好展开为两个 `name@digest` 独立参数（占位为 `%s` 而非 `sha256:%s`，因为文件名本身已含 `sha256:` 前缀）。

- `imagetools create` 在 registry API 层面操作：把两个单架构镜像的 manifest 以 descriptor（含 `platform` 字段）列入一个新 OCI image index（manifest list），并为其打上 `-t` 指定的全部标签。全程不下载镜像层，秒级完成。
- `docker pull xiaocaoooo/amia-bot:latest` 时，客户端按 manifest list 中的 platform descriptor 自动选取当前架构的镜像。
- 业务标签（`latest`、`sha-<commit>`）仅在 `merge-and-push` 中一次性创建，从机制上消除了并行构建的标签覆盖竞态。
- 末步 `docker buildx imagetools inspect xiaocaoooo/amia-bot:latest` 打印合并结果，供 CI 日志人工核对两个平台均在列。

### 为何移除 QEMU

1. **免模拟开销**：arm64 镜像在真 arm64 硬件上原生构建，无用户态指令翻译损失，编译类步骤恢复原生速度。
2. **更快**：两架构并行构建，总耗时大幅缩短，`tsc`/依赖安装在 arm64 侧不再有 3~10 倍模拟减速。
3. **零成本**：本仓库为 PUBLIC，GitHub 对公共仓库免费提供原生 arm64 运行器（`ubuntu-24.04-arm`），与 amd64 运行器同样免费。
4. **更稳**：消除 QEMU 模拟偶发的编译失败、超时与段错误类问题。

### 注意事项

1. **私有仓库计费**：原生 arm64 运行器对私有仓库按分钟计费，且 arm64 费率倍数高于标准 Linux x64。若仓库转为私有，需重新评估构建成本（届时可考虑回退 QEMU 方案或引入自托管 arm64 runner）。
2. **arm64 运行器规格**：`ubuntu-24.04-arm` 为 4 vCPU / 16 GB RAM，SSD 可用空间（约 10 GB）略低于标准 x64 运行器（约 14 GB）。本项目构建（node:25-alpine + pnpm install + tsc + CSS）在预算内；未来若引入大体积构建产物需留意 arm64 侧磁盘余量。
3. **运行器标签固定**：`ubuntu-24.04-arm` 是 GitHub 托管原生 arm64 运行器的指定标签，不能用 `ubuntu-latest` 系列替代（后者恒为 x64）。
4. **merge job 不需要 Checkout**：`imagetools create` 只操作 registry，不读取仓库构建上下文；`setup-buildx-action` 在该 job 中仅提供 `imagetools` CLI。
5. **构建 job 中不可再出现 `tags`/顶层 `push` 与 `outputs` 混用**：`outputs` 明确接管了导出行为，改造时注意不要回填旧字段。

## 验证方式与后续观察点

1. **YAML 语法**：已在本地通过系统 Ruby（`YAML.load_file`）校验，4 个 job 的 runs-on / needs / 步骤数均符合预期。
2. **首次运行**（推送到 `main` 后在 GitHub Actions 观察）：
   - 两个构建 job 是否并行启动（`build-and-check` 通过后同时进入）；
   - `docker-build-arm64` 的 `Runner Image` 日志应显示 arm64 环境；
   - 两个构建 job 均产出 `digests-amd64` / `digests-arm64` artifact；
   - `merge-and-push` 中 `imagetools create` 输出正常，`inspect` 步骤列出 `linux/amd64` 与 `linux/arm64` 两个 manifest；
   - GHA 缓存从第二次构建起命中（日志显示 layer cache hit）。
3. **镜像验证**：不同架构机器 `docker pull xiaocaoooo/amia-bot:latest`，或执行 `docker buildx imagetools inspect xiaocaoooo/amia-bot:latest` 确认双架构 manifest list。
4. **耗时对比**：与第一版 QEMU 构建记录对比两架构各自及总体耗时，验证提速预期。
