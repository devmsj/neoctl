# Neo Mac Preview：Apple Silicon 测试包

本目录是独立的 Tauri 2 / 系统 WKWebView 壳。它带有 ARM64 Node、仓库指定版本的已发布 `neoctl-web`、`neoctl` 和生产依赖。运行已下载的 App 不需要预装 Node、npm、Rust 或 Rosetta。此流程不调用 Windows 桌面构建或发布脚本。

## 获取和核验测试包

1. 在 GitHub **Actions → macOS ARM64 preview → Run workflow** 选择 `main`。仅手动运行；其他分支会跳过构建。使用标准 `macos-15` ARM64 runner，不创建 Release、tag 或 npm 包。
2. 成功后在本次 run 的 **Artifacts** 下载 `neo-mac-preview-arm64-…`，解开外层归档。在文件所在目录运行 `shasum -a 256 --check SHA256SUMS.txt`。使用 `.dmg` 或 `.app.zip` 二者之一即可；后者用 Finder 或 `ditto -x -k Neo-Mac-Preview-arm64.app.zip .` 解开。不要传递裸 `.app` 目录，传递 ZIP 或 DMG 才能保留资源链接和权限。
3. DMG 中的 `Neo Mac Preview.app` 即 CI 验证的 App，可以拖至“应用程序”。它只做本地 ad-hoc 签名，**无 Developer ID、无 Apple 公证**；Gatekeeper 可能拦截网络下载件。仅在确认来源和校验值后按系统给出的“仍要打开”等单 App 提示测试，不要关闭系统安全机制。Artifacts 保留 7 天。

## 绿色检查具体意味着什么

- Runner 必须是原生 Apple Silicon；Node 22.12.0 的归档必须同时匹配官方 SHASUMS 和仓库固定摘要。生产依赖在干净目录按 `web/package-lock.json` 安装；发布 Web/Core 的版本和依赖须与仓库一致。
- `LSMinimumSystemVersion` 为 11.0，并在所有 Mach-O（含壳、Node、rg、PTY addon 和 spawn helper）上核查 ARM64 及 `minos <= 11.0`。嵌套代码先签，外层最后签，再创建只读 DMG。
- CI 从**挂载的 DMG** 启动 App，在临时 HOME 上通过 WKWebView 回读已发布 Vue 页的真实 DOM。只有窗口挂载、应用正常退出、Web 和 runtime 两个环回端口都已关闭才上传。`webview-smoke.json` 记录 DOM/端口证据，`build-info.json` 记录本次系统版本、源提交和各 Mach-O 的最低系统版本。ZIP 直接由此 DMG 内已测试的 App 生成。
- **macOS 15 的通过不等于已实测 Big Sur。** 最终验收应在实际 macOS 11.x / Apple Silicon 上从下载包启动，观察工作区渲染、基本交互和退出后端口回收。系统 WebKit 版本随 OS / Safari 更新可能不同；该检查不覆盖 Intel、账号登录和所有第三方工具。
