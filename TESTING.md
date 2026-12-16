# 测试目录与执行约定

测试统一放在所属模块的 `tests/` 目录，不再与生产入口或 `src/` 混放。各模块独立管理依赖，因此不使用仓库根目录下的单一测试运行环境。

```text
engine/tests/          # 按原源码模块分组的 TypeScript 单元测试和 smoke 脚本
web/tests/             # Web 单元、协议、集成、浏览器测试及共享 fixture
web/tests/plugins/     # Web 插件测试
desktop/tests/scripts/ # 桌面构建与更新脚本的单元测试
desktop/tests/ui/      # 桌面 UI 单元和浏览器测试
desktop/tests/smoke/   # 桌面运行时安装与启动检查
desktop/tests/rust/    # Rust 单元测试；通过原模块引入，保留私有成员访问
docker_deploy/tests/   # 依赖 Docker 环境的部署验收脚本
```

## 基本规则

- 新增测试放入对应 `tests/`，测试辅助文件与 fixture 也应放在测试目录中。
- 测试引用生产代码使用相对路径；涉及资源、子进程和服务启动时，明确区分测试目录、模块根目录与仓库根目录。
- Engine 的生产构建仍输出 `engine/dist/`，不再将测试编译进生产包；测试源码使用 `tsx` 执行。
- 默认单元测试、浏览器测试、真实模型测试和部署 smoke 分开执行。不要为了让测试通过删除断言或默认调用付费模型。
- 移动测试后，同步更新 `package.json`、CI、聚合测试脚本和文档中的执行路径。

## 常用命令

在仓库根目录运行：

```sh
npm --prefix engine run typecheck
npm --prefix engine run build
npm --prefix engine test
npm --prefix web run build
npm --prefix web test
npm --prefix web run test:runtime
npm --prefix web run test:server
npm --prefix web run test:plugins
npm --prefix desktop test
npm --prefix desktop run check
```

各模块的完整测试入口和前置条件请参阅该模块的 `package.json`、README 或 `tests/README.md`。Web 测试如果选择本地核心模式，需先构建 Engine；测试和被测实现应使用同一个核心来源，不能混用 npm 包中的类与本地构建中的类。

## Web 浏览器测试（并行）

Web 浏览器测试（`web/tests/*-browser.test.mjs`）读取 `web/dist`，逐个串行运行要 20 分钟以上，统一用并行运行器：

```sh
npm --prefix web run build                         # 或在下一行加 --build
cd web
node tests/run-browser-tests.mjs                   # 默认并行实例数见下
node tests/run-browser-tests.mjs -j 4              # 指定并行实例数（也可用环境变量 NEO_TEST_JOBS）
node tests/run-browser-tests.mjs projects session  # 只跑文件名包含这些关键字的测试
node tests/run-browser-tests.mjs --list            # 只列出将要运行的文件（--build 先构建，--verbose 输出全部日志）
```

- 每个测试文件在独立进程中运行，输出按文件收集，不会交错；结束时汇总总耗时和失败文件，失败文件的输出附在汇总之后。
- 按上一次记录的耗时从长到短调度（记录在 `web/node_modules/.cache/browser-test-times.json`），缩短整体时间。
- 默认并行实例数：CPU 线程数的一半，最多 8，并按可用内存（每个实例约 0.7 GB，预留 4 GB）下调。12 线程、32 GB 的机器上为 6。
- 实测（12 线程、32 GB）：串行约 30 分钟；6 个实例约 5 分钟，结果与串行一致；8 个约 4.7 分钟；10 个时 CPU 跑满，开始出现因负载导致的失败。瓶颈是 CPU（每个实例是一个 Node 进程加一个无头 Edge），内存不是限制；剩余时间主要耗在少数几个因超时失败的慢文件上。
- `--jobs 1` 等同于串行运行，用于排查只在并行下出现的问题。
- PowerShell 里 `npm run test:browser -- --list` 会丢掉 `--`，参数被 npm 吞掉；请直接用 `node tests/run-browser-tests.mjs`。
- 新增浏览器测试必须可以并行：不用固定端口（用 `listen(0)`），临时目录用 `mkdtemp`，不写共享的固定路径；需要等界面变化时轮询等待，不依赖固定的等待时长。

## CI（GitHub 流水线）

- 云端流水线默认**不跑测试**，只做构建与发布：`desktop-release.yml`（`desktop-v*` 标签触发：校验版本、构建安装包、发布 Release）和 `desktop-rust-cache.yml`（`main` 上 `desktop/src-tauri` 变化时预热 Rust 缓存，让发布只编译改动部分）。
- 测试在本地发布前完成：按改动范围运行对应模块的单测；涉及界面时运行相关浏览器测试，必要时运行完整的 `test:browser`。
- 流水线以总时长最短为目标：单个任务内完成构建和发布，步骤按阶段细分，便于在 GitHub 上查看每一步的过程和耗时；运行摘要页列出版本、安装包大小和 SHA-256。
- 需要在云端验证构建而不发布时，手动触发 `Desktop Release` 并勾选 `dry_run`。

## 环境相关测试

- 浏览器测试需要对应浏览器或 CDP/Playwright 环境，部分测试还需要先构建 Web。
- Desktop Rust 测试需要 Rust/Cargo、Tauri 及平台构建依赖；运行时 smoke 还需要预备运行时文件。
- Docker 部署测试需要已经配置好的执行容器和构建产物，详见 `docker_deploy/README.md`；不要在普通单元测试中自动运行。
- 真实模型 smoke 需要显式提供测试凭据，并可能产生费用。
