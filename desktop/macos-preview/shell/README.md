# Neo Mac Preview — shell

这是单独的 Tauri 2 工程。`ui/` 只满足 Tauri 的静态资源要求；唯一创建的窗口直接加载随包发布的 `neoctl-web`，不把这个占位页用作运行界面。

构建器需先准备 `src-tauri/payload/bin/node`（可执行的 arm64 Node）和 `src-tauri/payload/app/node_modules/neoctl-web/bin/neow.mjs`、`dist/` 及生产依赖。Tauri 保留相对树，安装位置为 `Neo Mac Preview.app/Contents/Resources/payload/`。从此目录运行构建器提供的 Tauri 2 CLI：`cargo tauri build --target aarch64-apple-darwin --bundles app`。终端用户不需要 CLI、Rust、Node 或 npm。

- **数据**：正常使用时，子进程的 HOME 位于应用专属 Application Support 目录的 `preview-home/`；工作区和 Web 数据分别位于其中的 `workspace/` 和 `web-data/`。不复用已有 `~/.neoctl`、Web 用户数据或当前目录，也不继承外层的 API 密钥、`NODE_OPTIONS` 或数据目录覆盖变量。请在预览自己的设置中配置模型。
- **端口与权限**：两枚 OS 随机空闲端口仅作为 `neow` 启动提示；窗口只使用自有子进程在实际监听成功后打印的 Web 端口。若 `neow` 遇到冲突并顺延，则跟随其实际绑定；若输出协议改变或绑定失败，则不连接。仅允许该 origin 导航，不授予远程 Tauri 权限。退出时终止自有 Node 进程组，不按端口或进程名清理。
- **smoke**：在可用的 macOS 图形会话内，将 `NEO_MAC_SMOKE_RESULT` 设为新的绝对文件路径（父目录应已存在），直接启动 `.app/Contents/MacOS/neo-mac-preview`。程序使用独立临时 HOME 和非持久化 WebKit；原生 `eval_with_callback` 读取真实 `#app[data-v-app]`、`.shell > main.workspace`、sidebar 以及同源 `/assets/` 模块，不向网页授权烟测接口。
- **验证**：等待程序退出并检查状态码、JSON 中 `ok` / `mounted`、`endpoint`、`webPort`、`runtimePort`、`marker` 和 `dom`；CI 应额外验证两枚端口均已释放。超时或错误时 JSON 提供 `error` 与已知端口，子进程 stdout/stderr 同步发送到启动终端的 stderr。此验证不要求配置模型、发起推理或访问外网。
