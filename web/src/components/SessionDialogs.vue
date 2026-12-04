<script>
// Dialogs of the view (workspace scope, folder picker, context, tool and task details, previews).
// Part of SessionView: its setup owns all state; this renders with what it provides (session-view-context.mjs).
import { inject } from 'vue'
import { SESSION_VIEW } from '../session-view-context.mjs'
import ChromeIcon from './ChromeIcon.vue'
import CwdTreeNode from './CwdTreeNode.vue'
import ReasoningSlider from './ReasoningSlider.vue'
import LoadingRing from './LoadingRing.vue'
import CompactionModelView from './CompactionModelView.vue'
import PromptConfigEditor from './PromptConfigEditor.vue'
import NeoSelect from './NeoSelect.vue'
import TaskStatusIcon from './TaskStatusIcon.vue'
import TerminalOutputReader from '../TerminalOutputReader.vue'

export default {
  name: 'SessionDialogs',
  components: { ChromeIcon, CwdTreeNode, ReasoningSlider, LoadingRing, CompactionModelView, PromptConfigEditor, NeoSelect, TaskStatusIcon, TerminalOutputReader },
  setup() { return inject(SESSION_VIEW) },
}
</script>

<template>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="state.workspaceScope.open && !state.cwdPicker.open" class="cwd-picker-backdrop" @click.self="closeWorkspaceScope">
    <section class="workspace-scope-modal" role="dialog" aria-modal="true" aria-label="工作区范围" tabindex="-1" @keydown="trapSettingsFocus">
      <header class="cwd-picker-head">
        <strong>工作区范围</strong>
        <div class="workspace-scope-actions">
          <button type="button" class="workspace-scope-add" data-tooltip="添加路径" aria-label="添加路径" :disabled="state.busy || state.workspaceScope.mutating || state.workspaceScope.loading" @click="openCwdPicker"><ChromeIcon name="plus" /></button>
          <button type="button" data-tooltip="关闭" aria-label="关闭" @click="closeWorkspaceScope"><ChromeIcon name="close" /></button>
        </div>
      </header>
      <div class="workspace-scope-list" :aria-busy="state.workspaceScope.loading">
        <div v-for="path in state.workspaceScope.paths" :key="path" class="workspace-scope-path">
          <ChromeIcon name="folder" />
          <span>{{ path }}</span>
          <button type="button" :data-tooltip="'移除 ' + path" :aria-label="'移除 ' + path" :disabled="state.busy || state.workspaceScope.mutating" @click="removeWorkspacePath(path)"><ChromeIcon name="trash" /></button>
        </div>
        <span v-if="!state.workspaceScope.paths.length" class="workspace-scope-empty">{{ state.workspaceScope.loading ? '读取中' : '暂无路径' }}</span>
      </div>
      <p v-if="state.workspaceScope.error" class="cwd-picker-error" role="alert">{{ state.workspaceScope.error }}</p>
    </section>
  </div>
</Teleport>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="state.cwdPicker.open" class="cwd-picker-backdrop" @click.self="closeCwdPicker">
    <section class="cwd-picker-modal" role="dialog" aria-modal="true" aria-label="选择工作目录" @keydown="trapSettingsFocus">
      <header class="cwd-picker-head">
        <strong>添加路径</strong>
        <button type="button" aria-label="返回" data-tooltip="返回" @click="closeCwdPicker"><ChromeIcon name="back" /></button>
      </header>
      <form class="cwd-picker-path" @submit.prevent="browseCwd()">
        <input v-model="state.cwdPicker.input" autocomplete="off" spellcheck="false" aria-label="工作目录路径" />
        <button type="submit" :disabled="state.cwdPicker.loading" data-tooltip="前往" aria-label="前往"><ChromeIcon name="apply" /></button>
        <button type="button" :disabled="state.cwdPicker.mutating" data-tooltip="新建目录" aria-label="新建目录" @click="createCwdDirectory"><ChromeIcon name="folderPlus" /></button>
      </form>
      <div class="cwd-picker-shortcuts">
        <button v-if="state.cwdPicker.parent" type="button" data-tooltip="上级目录" aria-label="上级目录" @click="browseCwd(state.cwdPicker.parent)"><ChromeIcon name="back" /></button>
        <span>{{ state.cwdPicker.selectedPath || state.cwdPicker.cwd }}</span>
      </div>
      <div class="cwd-picker-browser">
        <nav class="cwd-picker-locations" aria-label="常用位置">
          <button
            v-for="location in state.cwdPicker.locations"
            :key="`${location.id}-${location.path}`"
            type="button"
            :class="{ active: state.cwdPicker.cwd === location.path }"
            :data-tooltip="location.path"
            @click="browseCwd(location.path)"
          >
            <ChromeIcon :name="location.kind === 'drive' || location.kind === 'volume' ? 'drive' : location.kind === 'home' ? 'home' : 'folder'" />
            <strong>{{ location.label }}</strong>
          </button>
        </nav>
        <div class="cwd-picker-tree">
          <div v-if="state.cwdPicker.loading" class="cwd-picker-empty">读取中</div>
          <div v-else-if="state.cwdPicker.error" class="cwd-picker-error">{{ state.cwdPicker.error }}</div>
          <CwdTreeNode
            v-else
            :nodes="state.cwdPicker.treeRoots"
            :children="state.cwdPicker.treeChildren"
            :expanded="state.cwdPicker.treeExpanded"
            :selected-path="state.cwdPicker.selectedPath"
            :allow-delete="false"
            @toggle="toggleCwdTree"
            @select="selectCwdTreeNode"
            @delete="deleteCwdDirectory"
          />
        </div>
      </div>
      <footer class="cwd-picker-actions">
        <button type="button" data-tooltip="取消" aria-label="取消" @click="closeCwdPicker"><ChromeIcon name="close" /></button>
        <button type="button" class="primary" :disabled="state.cwdPicker.mutating || state.cwdPicker.loading" data-tooltip="选择" aria-label="选择" @click="selectCwd"><ChromeIcon name="check" /></button>
      </footer>
    </section>
  </div>
</Teleport>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="state.projectContextOpen" class="runtime-context-modal-backdrop" @click.self="closeProjectContext">
    <section class="runtime-context-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" aria-label="项目上下文">
      <header class="runtime-context-modal-head">
        <div>
          <span v-if="state.projectContextDocument" class="runtime-context-kicker">{{ state.projectContextDocument.path }}</span>
          <strong>{{ state.projectContextDocument?.name || '项目上下文' }}</strong>
        </div>
        <button type="button" :aria-label="state.projectContextDocument ? '返回' : '关闭'" @click="closeProjectContext"><ChromeIcon name="close" /></button>
      </header>
      <div class="runtime-context-modal-content">
        <div v-if="!state.projectContextDocument" class="runtime-context-index">
          <button v-for="document in runtimeProjectDocuments" :key="document.path" type="button" class="runtime-context-index-item" @click="openProjectContextDocument(document)">
            <span><strong>{{ document.name }}</strong><small>{{ compactNumber(document.chars || 0) }} 字符</small></span>
            <b>›</b>
          </button>
        </div>
        <pre v-else class="project-context-document">{{ state.projectContextDocument.content }}</pre>
      </div>
    </section>
  </div>
</Teleport>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="state.modelModalOpen" class="context-window-backdrop" @click.self="closeModelModal">
    <section class="context-window-modal session-model-modal" role="dialog" aria-modal="true" aria-label="选择模型" @keydown="trapSettingsFocus">
      <form @submit.prevent="saveSessionModel">
        <header class="session-model-header"><h2>模型</h2><button type="button" class="ghost" aria-label="关闭模型选择" data-tooltip="关闭" @click="closeModelModal"><ChromeIcon name="close" /></button></header>
        <input id="session-model-search" v-model="state.modelSearch" type="search" placeholder="搜索模型" aria-label="搜索模型" autocomplete="off" />
        <div class="session-model-list" role="radiogroup" aria-label="模型">
          <label v-for="model in filteredModelOptions" :key="model" class="session-model-option" :class="{ selected: state.modelDraft === model }">
            <input v-model="state.modelDraft" type="radio" name="session-model" :value="model" :disabled="state.modelSaving" />
            <span>{{ model }}</span>
          </label>
        </div>
        <ReasoningSlider v-model="state.reasoningDraft" :options="modelReasoningOptions" :disabled="state.modelSaving" :empty-label="state.catalog.modelReasoningEnabled?.[state.modelDraft] === false ? '不支持推理' : '未配置档位'" />
        <p v-if="state.modelError" class="context-window-error" role="alert">{{ state.modelError }}</p>
        <div class="context-window-actions">
          <button type="button" class="ghost" data-tooltip="取消" aria-label="取消" @click="closeModelModal"><ChromeIcon name="close" /></button>
          <button type="submit" class="primary" :disabled="state.modelSaving || !state.modelDraft" :aria-busy="state.modelSaving" :aria-label="state.modelSaving ? '保存中' : '确认'" :data-tooltip="state.modelSaving ? '保存中' : '确认'"><LoadingRing v-if="state.modelSaving" /><ChromeIcon v-else name="check" /></button>
        </div>
      </form>
    </section>
  </div>
</Teleport>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="state.contextWindowModalOpen" class="context-window-backdrop" @click.self="closeContextWindowModal">
    <section class="context-window-modal" role="dialog" aria-modal="true" aria-label="上下文窗口" @keydown="trapSettingsFocus">
      <form @submit.prevent="saveContextWindow">
        <label for="context-window-input">上下文窗口</label>
        <div class="context-window-input-wrap">
          <input
            id="context-window-input"
            v-model="state.contextWindowDraft"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            autofocus
            aria-describedby="context-window-unit"
            @input="normalizeContextWindowDraft"
          />
          <span id="context-window-unit">k</span>
        </div>
        <p v-if="state.contextWindowError" class="context-window-error" role="alert">{{ state.contextWindowError }}</p>
        <div class="context-window-actions">
          <button type="button" class="ghost" data-tooltip="取消" aria-label="取消" @click="closeContextWindowModal"><ChromeIcon name="close" /></button>
          <button type="submit" class="primary" :disabled="state.contextWindowSaving" :aria-busy="state.contextWindowSaving" :aria-label="state.contextWindowSaving ? '保存中' : '确认'" :data-tooltip="state.contextWindowSaving ? '保存中' : '确认'"><LoadingRing v-if="state.contextWindowSaving" /><ChromeIcon v-else name="check" /></button>
        </div>
      </form>
    </section>
  </div>
</Teleport>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="state.imagePreview" class="image-preview-backdrop" @click.self="closeImagePreview">
    <section class="image-preview-modal" role="dialog" aria-modal="true" :aria-label="state.imagePreview.caption || '图片预览'">
      <button type="button" class="image-preview-close" aria-label="关闭图片预览" @click="closeImagePreview">×</button>
      <div class="image-preview-canvas">
        <img :src="state.imagePreview.src" :alt="state.imagePreview.caption || '图片预览'" />
      </div>
      <footer v-if="state.imagePreview.caption" class="image-preview-caption">{{ state.imagePreview.caption }}</footer>
    </section>
  </div>
</Teleport>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="compactionDetailLine" class="runtime-context-detail-backdrop" @click.self="closeCompactionDetail">
    <section class="runtime-context-detail-modal compaction-detail-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" aria-label="压缩上下文详情">
      <header class="runtime-context-modal-head">
        <div>
          <strong><ChromeIcon name="compact" />压缩上下文</strong>
        </div>
        <button type="button" aria-label="关闭" @click="closeCompactionDetail"><ChromeIcon name="close" /></button>
      </header>
      <div class="runtime-context-detail-content compaction-detail-content">
        <CompactionModelView
          :compaction="compactionDetailLine.compaction"
          :fetch-page="fetchCompactionDetailPage"
          :image-url="scopedImageUrl"
          :format-time="formatSessionTime"
          :compact-number="compactNumber"
          :mode-text="compactionModeText(compactionDetailLine)"
          :render-markdown="renderCompactionMarkdown"
          @preview="openImagePreview"
        />
      </div>
    </section>
  </div>
</Teleport>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="state.runtimeContextModal" class="runtime-context-modal-backdrop" @click.self="closeRuntimeContextModal">
    <section class="runtime-context-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" aria-label="运行上下文">
      <header class="runtime-context-modal-head">
        <div>
          <strong>{{ state.runtimeContextModal === 'prompt' ? '系统提示词' : state.runtimeContextModal === 'tools' ? '可用工具' : '会话插件' }}</strong>
        </div>
        <button type="button" aria-label="关闭" @click="closeRuntimeContextModal"><ChromeIcon name="close" /></button>
      </header>

      <div class="runtime-context-modal-content">
        <PromptConfigEditor
          v-if="!env.access.isolated() && state.runtimeContextModal === 'prompt'"
          :endpoint="runtimeUrl('/api/session-prompt')"
          session
          :runtime-prompt="state.runtimeContext?.prompt"
          @saved="onPromptConfigSaved"
        />

        <div v-else-if="state.runtimeContextModal === 'tools'" class="runtime-plugin-list">
          <div v-if="state.sessionTools.loading" class="runtime-context-empty">同步中</div>
          <template v-else>
            <div class="runtime-tool-status"><span>可用 {{ effectiveSessionToolCount }} / {{ state.sessionTools.items.length }}</span></div>
            <div v-for="tool in state.sessionTools.items" :key="tool.name" class="runtime-plugin-row">
              <button type="button" class="runtime-tool-detail-button" :disabled="!runtimeTools.some((item) => item.name === tool.name)" @click="openRuntimeToolDetail(runtimeTools.find((item) => item.name === tool.name))">
                <code>{{ tool.name }}</code><small>{{ tool.available === false ? `${tool.pluginName || tool.pluginId}（未启用）` : tool.source === 'plugin' ? `${tool.pluginName || tool.pluginId}` : tool.source === 'external' ? '外部工具' : '内置工具' }}</small>
              </button>
              <NeoSelect
                class="runtime-plugin-control"
                :model-value="tool.mode"
                :options="SESSION_PLUGIN_MODE_OPTIONS"
                :disabled="state.busy || state.sessionTools.busy || tool.available === false"
                :aria-label="`${tool.name}状态`"
                :data-mode="tool.mode"
                @update:model-value="updateSessionTool(tool, $event)"
              />
            </div>
          </template>
        </div>

        <div v-else class="runtime-plugin-list">
          <div v-if="state.sessionPlugins.loading" class="runtime-context-empty">同步中</div>
          <template v-else>
            <div v-for="plugin in state.sessionPlugins.items" :key="plugin.id" class="runtime-plugin-row">
              <span><strong>{{ plugin.name }}</strong><small>{{ plugin.tools.length }} 个工具</small></span>
              <NeoSelect
                class="runtime-plugin-control"
                :model-value="plugin.mode"
                :options="SESSION_PLUGIN_MODE_OPTIONS"
                :disabled="state.sessionPlugins.busy || !plugin.globallyEnabled"
                :aria-label="`${plugin.name}状态`"
                :data-mode="plugin.mode"
                @update:model-value="updateSessionPlugin(plugin, $event)"
              />
            </div>
          </template>
        </div>

      </div>
    </section>
  </div>
</Teleport>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="state.runtimeContextDetail" class="runtime-context-detail-backdrop" @click.self="closeRuntimeContextDetail">
    <section class="runtime-context-detail-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" :aria-label="state.runtimeContextDetail.title">
      <header class="runtime-context-modal-head">
        <div>
          <span v-if="state.runtimeContextDetail.meta" class="runtime-context-kicker">{{ state.runtimeContextDetail.meta }}</span>
          <strong>{{ state.runtimeContextDetail.title }}</strong>
        </div>
        <button type="button" aria-label="返回" @click="closeRuntimeContextDetail"><ChromeIcon name="close" /></button>
      </header>
      <div class="runtime-context-detail-content">
        <template v-if="state.runtimeContextDetail.kind === 'tool'">
          <p v-if="state.runtimeContextDetail.description">{{ state.runtimeContextDetail.description }}</p>
          <pre>{{ state.runtimeContextDetail.schema }}</pre>
        </template>
        <pre v-else>{{ state.runtimeContextDetail.content }}</pre>
      </div>
    </section>
  </div>
</Teleport>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="state.backgroundTaskDetail" class="tool-result-modal-backdrop" @click.self="closeBackgroundTaskDetail">
    <section class="tool-result-modal background-task-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" aria-label="后台任务">
      <header class="tool-result-modal-head">
        <div class="tool-result-modal-title">
          <ChromeIcon name="tasks" /><strong>后台任务</strong>
          <span class="background-task-modal-count">{{ allBackgroundTasks.length }}</span>
        </div>
        <button type="button" class="tool-result-modal-close" aria-label="关闭" data-tooltip="关闭" @click="closeBackgroundTaskDetail"><ChromeIcon name="close" /></button>
      </header>
      <div :class="['tool-result-modal-content', 'background-task-page', { single: allBackgroundTasks.length <= 1 }]">
        <nav v-if="allBackgroundTasks.length > 1" class="background-task-index" aria-label="后台任务列表">
          <button
            v-for="task in allBackgroundTasks"
            :key="backgroundTaskKey(task)"
            type="button"
            :class="['background-task-index-item', { active: backgroundTaskKey(task) === backgroundTaskKey(state.backgroundTaskDetail) }]"
            :aria-current="backgroundTaskKey(task) === backgroundTaskKey(state.backgroundTaskDetail) ? 'true' : undefined"
            :data-tooltip="backgroundTaskTitle(task)"
            @click="openBackgroundTaskDetail(task)"
          >
            <TaskStatusIcon :status="task.status" />
            <span class="background-task-index-copy">
              <strong>{{ backgroundTaskDisplayTitle(task) }}</strong>
            </span>
          </button>
        </nav>
        <article class="background-task-detail">
          <header class="background-task-detail-head">
            <div class="background-task-detail-title">
              <TaskStatusIcon :status="state.backgroundTaskDetail.status" />
              <strong :data-tooltip="backgroundTaskTitle(state.backgroundTaskDetail)">{{ backgroundTaskTitle(state.backgroundTaskDetail) }}</strong>
            </div>

          </header>
          <dl class="background-task-meta" :class="{ empty: !backgroundTaskElapsed(state.backgroundTaskDetail) }">
            <div v-if="backgroundTaskElapsed(state.backgroundTaskDetail)"><dt data-tooltip="耗时" aria-label="耗时"><ChromeIcon name="clock" /></dt><dd>{{ backgroundTaskElapsed(state.backgroundTaskDetail) }}</dd></div>

          </dl>
          <div class="background-task-detail-body">
            <section v-if="backgroundTaskPrompt(state.backgroundTaskDetail)" class="background-task-command-section">
              <header class="chrome-label"><ChromeIcon name="terminal" /><span>命令</span></header>
              <pre class="background-task-command" tabindex="0" aria-label="运行命令">{{ backgroundTaskPrompt(state.backgroundTaskDetail) }}</pre>
            </section>
            <TerminalOutputReader v-if="state.backgroundTaskDetail.kind === 'terminal'" :owner-session-id="state.backgroundTaskDetail.ownerSessionId || state.session?.sessionId" :run-id="state.backgroundTaskDetail.sessionId" />
          </div>
        </article>
      </div>
    </section>
  </div>

  <div v-if="toolDetailLine" class="tool-result-modal-backdrop" @click.self="closeToolDetail">
    <section class="tool-result-modal" @keydown="toolDetailKeydown" role="dialog" aria-modal="true" :aria-label="`${lineTitle(toolDetailLine)}详情`">
      <header class="tool-result-modal-head">
        <div>
          <div class="tool-result-modal-title">
            <strong>{{ lineTitle(toolDetailLine) }}</strong>
            <span :class="['tool-result-modal-status', `status-${toolResultStatus(toolDetailLine).key}`]">{{ toolResultStatus(toolDetailLine).label }}</span>
          </div>
          <p v-if="toolResultSummary(toolDetailLine)">{{ toolResultSummary(toolDetailLine) }}</p>
        </div>
        <button type="button" class="tool-result-modal-close" aria-label="关闭工具结果" @click="closeToolDetail">×</button>
      </header>
      <div class="tool-result-modal-content">
        <div v-if="isImageCreateResultLine(toolDetailLine)" class="message-text markdown tool-detail-markdown" v-html="renderToolDetail(toolDetailLine)"></div>

      </div>
      <footer class="tool-result-modal-footer">
        <button type="button" class="primary" @click="closeToolDetail">关闭</button>
      </footer>
    </section>
  </div>
</Teleport>
</template>
