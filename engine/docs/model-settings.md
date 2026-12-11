# Model settings

The Web **模型** page configures one active composition with three independent bindings:

- Main model: OpenAI-compatible Responses or Anthropic-compatible Messages.
- Image generation: one optional service (`composition.image.service`); empty disables `image_create`.
- Search: one optional service (`composition.search.service`): OpenAI, Claude or Exa; empty disables `web_search`. The model sees the same `web_search` tool whichever service answers: no service name, no backend errors. Failures reach it as a category (temporarily unavailable, timed out, rejected, not configured) without retries by the framework; the model decides what to do. The backend's own message is shown to the user only.
  - OpenAI and Claude run the search inside a model call (server-side tool), so they need a model; DeepSeek and Exa do not.
  - DeepSeek uses its Search API (`POST {origin}/v1/tools/search`, DeepSeek's recommendation for agents) with the key of a connection chosen in the service settings (`usesConnection` in the catalog; `search.api` is that connection, which must be enabled). Domains and dates become `site:`/`-site:`/`after:`/`before:` operators; the query, operators included, is limited to 128 characters.
  - Domain filters are enforced on the results at the tool, whichever service answered (Exa's default tool and OpenAI apply them only as a hint).
  - Claude uses the Messages API with `web_search_20250305` (the basic version, available on every platform), `max_uses: 1`, thinking off where the model allows it, otherwise adaptive at the lowest effort.
  - Exa works without a key at Exa's free rate limit; an optional key (sent as `x-api-key`, or `EXA_API_KEY`) uses the key's plan. The key is stored like connection keys: clients see `hasExaKey`, an empty field keeps it, `null` clears it.
  - Every optional parameter may stay blank: timeout 120 s; tool names and the Exa URL use the service defaults; output tokens 16384, lowered to the model's own limit from the model library. The budget is a cap, not a cost (a cited answer uses about 600–1500 tokens), and stays below the size Anthropic advises against for non-streaming requests.

Services are declared in `src/services/catalog.ts` (id, capability, protocol, whether it needs a connection/model) and implemented in `src/services/runtime.ts`. Adding a service means one catalog entry plus one runtime entry; the Web page renders from the catalog. Current services: image `openai-images`; search `openai`, `exa`. Older settings migrate on load: an image model means OpenAI Images; a search model means OpenAI search, otherwise the Exa switch means Exa; an ordered search list keeps its first service.

API connections are named archives. Saving an archive does not change an applied connection snapshot. **应用** publishes the composition and copies its referenced connections. An in-flight API request and its tool batch keep their snapshot; the next model-turn boundary picks up the published configuration. Idle Web snapshots refresh the active configuration as well. Existing environment configuration remains in use until the first explicit application.

## Persistent files

Both files live in `~/.neoctl`, independently of the installation and Web workspace locations:

- `model-settings.json`: API connection archives, composition and applied snapshot.
- `model-metadata.json`: editable model IDs/aliases, limits and capabilities.

API keys are stored in the settings file. An empty key in the edit dialog preserves the existing key. API responses expose `hasKey`, not the stored key.

Package installation initializes metadata when the compiled module is available. Runtime startup also initializes it for portable/source distributions. Initialization preserves existing entries, adds missing bundled IDs and naturally sorts IDs. Existing user aliases take precedence over aliases introduced by a new bundled entry. Metadata saves use optimistic concurrency and are read on subsequent capability/limit lookups without restarting.

`NEO_MODEL_CONFIG_DIR` overrides the configuration location for tests/embedders. Ordinary installations should leave it unset. Tests must use temporary directories rather than changing the user's configuration.

## Detection

Detection uses independent test messages, not the current conversation. Main detection checks streaming, a tool call and its continuation. Image-input detection checks that an image request returns a complete reply. Search requires real source URLs; OpenAI search additionally requires a `web_search_call` record. Selecting image generation runs one image request and removes its temporary generated files afterward. Detection can consume upstream quota and cannot guarantee future account availability or all provider-specific behavior.

Metadata is a capability declaration, not proof that an endpoint implements it. Unknown models can be added from the model library. Reasoning starts at `high`; unsupported values require an explicit selection. Non-reasoning models omit reasoning parameters. Explicitly text-only models cannot accept attached images and do not receive `image_inspect`.

The isolated Web host restricts global model settings to administrators. No changes to telemetry, account login, or provider risk-control behavior are included.


## 协议、档位与生效边界

- API 存档可用 `protocols: ["openai", "anthropic"]` 声明双协议；旧 `kind` 保留为迁移默认。编排的 `main.protocol` 明确选择 `responses` 或 `messages`，图片与 OpenAI 搜索只使用 OpenAI 接口。
- 模型元数据的 `protocols` 与供应商独立。未设置时仅按旧供应商分类迁移；之后以显式兼容接口为准。会话列表按本会话当前生效协议过滤。
- `reasoningEfforts` 为可编辑列表，不限定七个预设值；每项是 1–64 位接口标识（字母、数字、点、连字符、下划线），`off/default` 为保留控制值。自定义档位不代表上游一定支持，使用检测验证。旧版 Claude 的 token-budget 推理仍只能使用可映射档位，不编造预算。
- 保存 API 存档不自动应用。应用方案和保存元数据会通知本服务已加载的会话：空闲立即更新，运行中保持当前请求与工具批次，在下一轮模型调用前更新。切换连接清除旧 response ID；子任务有独立边界。独立 CLI 进程在下一轮读取文件。
- 当前使用档位被删除时不静默降档；下一请求提示重新选择。新请求按最新元数据校验，已发出的请求不改写。
- 隔离部署仅超管可读写全局模型配置；通知覆盖本服务全部用户的运行时，不广播 Key。普通用户只能选择当前连接允许的模型/档位。
- 返回 `activation.deferred` 决定“已生效”或“正在运行中的会话下一轮 API 调用时生效”；只保存连接则仅提示“已保存”。运行计数限当前服务进程，不声称跨独立 CLI 进程统计。

## 会话内切换模型（随时，含 OpenAI ⇄ Claude）

- 模型选择器与 `/model <id> [effort]`（Web、REPL）走同一条会话设置路径，只改当前会话，不写 env、不替换全局连接；修改默认模型用 `/login` 或模型页“应用”。运行中输入 `/model` 立即受理，不进入输入队列。
- 检查点（`QueryEngine.updateSessionSettings`/`getSettingsCheckpoint`）：
  - 空闲 / 已暂停 / 已停止 / 已中断且停止已结束：立即生效。
  - 运行中（`next_model_call`）：当前流及其整批工具保持旧快照，下一次模型调用前（beforeTurn）生效。
  - 停止或暂停仍在收尾（`stop_settled`）：运行结束（terminal/finally，已提交的工具结果已落盘，缺失结果在下一请求中按失败配对，不重跑工具）时自动生效。
  - 空闲手动压缩写入中（`compaction_settled`）：压缩提交或干净中止后生效，不重启、不破坏压缩。
  - 请求提交边界：每次主请求先做无副作用、可重做的准备（工具、上下文构建、预算/计数、投影、压缩判断），再一次性提交消息记录、通知与 ACK、运行时记录、request context。准备或提交后、发出前受理的切换会按新模型重做准备，结果与一开始就用新模型准备一致（大窗口切小窗口时对已提交的压缩结果重新判断预算，同一压缩不重复提交）。若本请求输入已提交后才重做，这批输入（排队消息、通知、request context、本次时间）计入预算但不参与压缩，按原顺序与 ID 原样接在历史（及新压缩检查点）之后，只发送一次，目标模型的动态 context 在其后重算；重做中再次选择以最后一次为准。真实请求发出前的最后一次同步检查之后受理的切换在下一次请求生效。
  - 所有宿主（含斜杠输入按字面处理的工作区宿主、Ink CLI）中 `/model` 都是设置操作：不作为聊天/排队/续接/立即发送/唤醒输入，不改变前台运行。Web 中不区分大小写，参数错误或带附件时报错且不发送；Ink 已有排队消息时仍可输入 `/model`，排队文本保留；结果摘要首行显示待生效模型与生效时机。
- Web 状态 `modelSettings` 为生效模型，`pendingSessionSettings` 为待生效值，`settingsCheckpoint` 为生效时机；模型标签提示显示“何时生效、当前仍为何模型”。
- 真实切换丢弃 provider 私有状态（previous_response_id、签名 thinking 回放、增量输入缓存、token 校准）；任务意图（续写原因、唤醒议程、恢复提示）作为持久化的 runtime request context 保留，max-output 续写也一样。
- 会话的模型选择记录在 transcript（`session-model`）：已受理但未生效的切换带 `pending`，生效时记为已应用，后记录覆盖前者。恢复/重启会话（无在途请求）时使用最后一条选择；若当前配置（应用的方案或 env 提供方）不提供该模型则回退默认模型。新会话与没有选择的会话使用当前默认模型。
- provider 纪元（`provider-epoch` 记录，仅存模型与连接身份的哈希，不含密钥）：生效模型改变或同一模型改由另一连接（id/端点/协议）提供时开始新纪元；等效重绑、重载/重启、未生效即被替代的设置不开始新纪元。新产物带纪元标记，签名/redacted thinking 只在请求携带相同纪元且模型、fingerprint 匹配时回放，覆盖主请求及其计数；未携带纪元的出站请求（摘要/压缩等）只发可见内容，摘要请求连无标记的旧产物也不回放。旧纪元与无标记的旧产物在主会话请求中只保留可见内容（不使用纪元的子代理照常回放自身产物），历史不改写。连接身份取自与 gateway 一起绑定的不可变配置（启动、应用新方案、`/login` 重绑时成对更新），不在请求中途读盘；固定 composition 也按连接 id/端点/协议区分，不含密钥。
- 无 transcript 时会话选择保存在内存中，首次绑定已应用配置不会覆盖它。
- env 单连接模式下切到另一协议的模型会被拒绝，并提示在模型页配置并应用同时提供两种接口的连接；不修改进程 env。
