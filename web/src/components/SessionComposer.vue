<script>
// The queued message, the composer and the agent switch menu.
// Part of SessionView: its setup owns all state; this renders with what it provides (session-view-context.mjs).
import { inject } from 'vue'
import { SESSION_VIEW } from '../session-view-context.mjs'
import ComposerRunButton from './ComposerRunButton.vue'
import ChromeIcon from './ChromeIcon.vue'
import LoadingRing from './LoadingRing.vue'
import AgentTreeIcon from './AgentTreeIcon.vue'
import TaskStatusIcon from './TaskStatusIcon.vue'

export default {
  name: 'SessionComposer',
  components: { ComposerRunButton, ChromeIcon, LoadingRing, AgentTreeIcon, TaskStatusIcon },
  setup() { return inject(SESSION_VIEW) },
}
</script>

<template>
<div v-if="(state.queuedInput !== undefined || state.queuedAttachments.length) && !adminViewing" class="queued-message" role="group" aria-label="排队消息" :aria-busy="composerActionPending">
  <span class="queued-message-marker" data-tooltip="等待发送" aria-label="等待发送"><ChromeIcon name="queue" /></span>
  <div class="queued-message-preview" role="status">
    <div v-if="queuedDisplayText" class="queued-message-text">{{ queuedDisplayText }}</div>
    <div v-if="queuedImages.length" class="message-image-attachments chat-image-thumbnails queued-images">
      <figure v-for="item in queuedImages" :key="item.imageId" class="message-image-attachment">
        <button type="button" class="image-preview-trigger" :data-preview-src="runtimeUrl(item.previewUrl)" aria-label="放大预览图片"><img :src="runtimeUrl(item.previewUrl)" alt="图片" /></button>
      </figure>
    </div>
    <div v-if="queuedFiles.length" class="message-file-attachments"><span v-for="(file, index) in queuedFiles" :key="index" class="message-file-attachment">{{ file.name }}</span></div>
  </div>
  <div class="queued-message-actions">
    <button type="button" :disabled="composerActionPending" data-tooltip="立即发送" aria-label="立即发送" @click="sendQueuedNow"><ChromeIcon name="sendNow" /></button>
    <button type="button" :disabled="composerActionPending" data-tooltip="取消排队" aria-label="取消排队" @click="retractQueuedInput"><ChromeIcon name="close" /></button>
  </div>
</div>

<form
  ref="composerForm"
  v-show="controls.composer"
  v-if="!adminViewing"
  :class="['composer', { 'drop-active': state.composerDropActive, 'composer-observing': !!state.observing, 'is-idle': composerIdle, 'is-folding': composerFolding, 'run-visible': composerRunVisible }]"
  :aria-readonly="state.observing ? 'true' : undefined"
  @submit.prevent="!state.observing && submit()"
  @focusin="handleComposerFocusIn"
  @focusout="handleComposerFocusOut"
  @pointerdown="composerIdle && handleComposerSurfacePress($event)"
>
  <div v-if="state.appPrompt?.hasActivePrompt && !state.observing" class="composer-app-prompt">
    <span class="composer-app-prompt-label" data-tooltip="当前提示词" aria-label="当前提示词"><ChromeIcon name="prompts" /></span>
    <strong>{{ activeAppPromptTitle }}</strong>
    <button type="button" class="mini-button danger chrome-icon-button" data-tooltip="清空当前提示词" aria-label="清空当前提示词" @click="clearAppPrompt"><ChromeIcon name="close" /></button>
  </div>
  <div v-if="fileAttachments().length && !state.observing" class="attachments file-attachments">
    <figure v-for="(item, index) in fileAttachments()" :key="item.label" class="file-attachment">
      <figcaption>
        <strong :data-tooltip="item.localReference ? item.absolutePath : undefined">{{ fileAttachmentLabel(item, index) }}</strong>
        <span>{{ fileAttachmentMeta(item) }}</span>
      </figcaption>
      <button type="button" aria-label="移除附件" data-tooltip="移除附件" @click="removeAttachment(item.label)"><ChromeIcon name="close" /></button>
    </figure>
  </div>
  <div v-if="imageAttachments().length && !state.observing" class="attachments image-attachments">
    <figure v-for="(item, index) in imageAttachments()" :key="item.label" class="image-attachment">
      <img :src="transport.href(item.previewUrl)" :alt="item.name || `图片 ${index + 1}`" />
      <figcaption>图片 {{ index + 1 }}</figcaption>
      <button type="button" aria-label="移除图片" data-tooltip="移除图片" @click="removeAttachment(item.label)"><ChromeIcon name="close" /></button>
    </figure>
  </div>
  <input ref="fileInput" type="file" multiple hidden @change="handleFileInputChange" />
  <textarea v-show="!state.observing" ref="composer" v-model="input" placeholder="有什么想做的？" aria-label="消息" @keydown="handleKeydown" @paste="handlePaste" @input="autosize" @compositionend="handleComposerCompositionEnd"></textarea>
  <div class="composer-footer">
    <div id="composer-session-metrics" class="composer-metrics" aria-label="运行状态指标">
      <div class="composer-usage" role="group" aria-label="模型与用量">
      <button type="button" class="metric-chip model-chip context-window-trigger model-trigger" :class="{ 'is-pending': modelPending }" :data-tooltip="modelHint" :aria-label="state.observing ? `子代理模型 ${modelName}` : modelPending ? `选择模型，${modelHint}` : '选择模型'" :tabindex="state.observing ? -1 : undefined" @click="!state.observing && openModelModal()"><strong>{{ modelName }}</strong><span v-if="modelPending" class="model-pending" aria-hidden="true">待生效</span></button>
      <!-- What the session runs with besides the model: tools, plugins and prompt, behind one entry. -->
      <template v-if="!state.observing">
        <button
          v-if="state.runtimeContext" type="button" class="metric-chip runtime-chip"
          :data-tooltip="`工具 ${runtimeTools.length}，插件 ${effectiveSessionPluginCount}`" :aria-label="`运行上下文：工具 ${runtimeTools.length}，插件 ${effectiveSessionPluginCount}`"
          @click="openRuntimeContextModal('tools')"
        ><ChromeIcon name="tools" /><strong>{{ runtimeTools.length }}</strong></button>
        <button v-else-if="state.runtimeContextError" type="button" class="metric-chip runtime-chip" data-tooltip="重新加载运行上下文" aria-label="重新加载运行上下文" @click="fetchRuntimeContext"><ChromeIcon name="refresh" /></button>
        <span v-else-if="state.runtimeContextLoading" class="metric-chip runtime-chip is-syncing" role="status" aria-label="同步运行上下文"><LoadingRing /></span>
      </template>
      <button
        type="button" :class="['metric-chip', 'context-ring', 'context-window-trigger', composerContextLevel && `is-${composerContextLevel}`]"
        :data-tooltip="composerContextHint" :aria-label="state.observing ? composerContextHint : `${composerContextHint}，调整上下文窗口`"
        :data-context-share="composerContextValue" :tabindex="state.observing ? -1 : undefined" @click="!state.observing && openContextWindowModal()"
      ><svg class="context-ring-meter" viewBox="0 0 20 20" aria-hidden="true"><circle class="context-ring-track" cx="10" cy="10" r="7" pathLength="100" /><circle class="context-ring-fill" cx="10" cy="10" r="7" pathLength="100" :stroke-dasharray="`${composerContextShare} 100`" /></svg></button>
      <span class="metric-chip numeric token-chip token-input" role="img" :data-tooltip="composerInputHint" :aria-label="composerInputHint"><svg class="token-arrow" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 16V5m-4.5 4.5L10 5l4.5 4.5" /></svg><strong>{{ composerInputTokens }}</strong></span>
      <span class="metric-chip numeric token-chip token-output" role="img" :data-tooltip="composerOutputHint" :aria-label="composerOutputHint"><svg class="token-arrow" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4v11m-4.5-4.5L10 15l4.5-4.5" /></svg><strong>{{ composerOutputTokens }}</strong></span>
      <!-- How the conversation shows (detail or brief): a view setting of this session, beside its other state. -->
      <button
        v-if="showModeToggle" type="button" :class="['metric-chip', 'transcript-mode-button', 'transcript-mode-chip', { brief: transcriptMode === 'brief' }]"
        :aria-pressed="transcriptMode === 'brief'" aria-label="简略显示" :data-tooltip="transcriptMode === 'brief' ? '简略显示' : '详尽显示'" @click="toggleTranscriptMode"
      ><svg viewBox="0 0 20 20" aria-hidden="true"><g class="tm-a"><circle cx="4.5" cy="5" r="1.3" /><path d="M8 5h8" /></g><g class="tm-b"><circle cx="4.5" cy="10" r="1.3" /><path d="M8 10h8" /></g><g class="tm-c"><circle cx="4.5" cy="15" r="1.3" /><path d="M8 15h8" /></g></svg></button>
      </div>
    </div>
    <div v-show="!state.observing" class="composer-actions">
      <button type="button" class="workspace-scope-trigger" data-tooltip="工作区范围" aria-label="工作区范围" @click="openWorkspaceScope"><ChromeIcon name="folder" /></button>
      <button
        type="button"
        :class="['fast-mode-button', { active: selectedFastMode, syncing: state.fastModeMutating }]"
        :aria-pressed="selectedFastMode"
        aria-label="快速模式"
        :data-tooltip="selectedFastMode ? '关闭当前会话的快速模式' : '为当前会话启动快速模式'"
        @click="toggleFastMode"
      >
        <ChromeIcon name="fast" />
      </button>
      <span class="compress-wrap">
        <button type="button" class="compact-button" :class="{ 'is-compacting': state.status?.phase === 'compacting' || (state.compactSaving && !state.busy), 'is-pending': state.pendingSessionSettings.compact || (state.compactSaving && state.busy) }" :data-tooltip="compactButtonLabel" :aria-label="compactButtonLabel" :disabled="state.compactSaving || state.pendingSessionSettings.compact === true || state.status?.phase === 'compacting'" @click="compressSession"><LoadingRing v-if="state.pendingSessionSettings.compact || state.compactSaving" /><ChromeIcon v-else name="compact" /></button>
      </span>

      <button
        type="button"
        class="ghost upload-button"
        :style="{ '--upload-progress': state.uploadProgress + '%' }"
        :disabled="state.uploadingFiles"
        :aria-busy="state.uploadingFiles"
        :aria-label="state.uploadingFiles ? `上传中 ${state.uploadProgress}%` : '上传附件'"
        :data-tooltip="state.uploadingFiles ? `上传中 ${state.uploadProgress}%` : '上传附件'"
        @click="triggerFilePicker"
      >
        <svg class="composer-button-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="m7 10 5-5a3 3 0 0 1 4 4l-7 7a4.25 4.25 0 0 1-6-6l7-7M6 11l6-6" /></svg>
      </button>
      <button
        v-if="composerRunning && (composerHasDraft || state.queuedInput) && state.runControl.canPause"
        type="button" class="ghost composer-pause-toggle"
        :disabled="composerActionPending" @click="toggleRunPause" data-tooltip="立即暂停当前执行" aria-label="暂停"
      ><svg class="composer-button-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4v12M14 4v12" stroke-width="3" /></svg></button>
      <ComposerRunButton :key="state.session?.sessionId" :action="composerAction" :running="composerRunning && controls.composer && !state.observing"
        :background-tasks="state.backgroundTasks" :teleport-to="teleportTo" @activate="handleComposerAction" @choose="performRunAction" />
    </div>
  </div>
</form>
<Teleport :to="teleportTo" :defer="teleportTo !== 'body'">
  <div v-if="agentView.menuOpen" class="agent-switch-backdrop" @pointerdown="closeAgentMenu"></div>
  <Transition name="agent-switch-menu">
    <div v-if="agentView.menuOpen" ref="agentSwitchMenu" class="session-context-menu agent-switch-menu" role="menu" aria-label="切换观察代理" :style="{ left: `${agentView.menuX}px`, bottom: `${agentView.menuY}px` }">
      <div v-for="item in [{ taskId: '' }, ...agentMenuItems]" :key="item.taskId || 'main'" class="agent-switch-row">
        <button type="button" role="menuitemradio" :aria-checked="(state.observing?.taskId || '') === item.taskId" :class="['session-menu-item', { current: (state.observing?.taskId || '') === item.taskId }]" @click="observeAgent(item.taskId)">
          <AgentTreeIcon v-if="!item.taskId" active="main" /><TaskStatusIcon v-else :status="item.status" />
          <span class="agent-switch-name">{{ item.taskId ? agentDisplayName(item) : mainAgentName }}</span>
        </button>
        <button v-if="canOpenAgentBeside && (state.observing?.taskId || '') !== item.taskId" type="button" role="menuitem" class="agent-switch-split" aria-label="分屏打开" data-tooltip="分屏打开" @click="openAgentBeside(item.taskId)"><ChromeIcon name="split" /></button>
      </div>
    </div>
  </Transition>
</Teleport>
</template>
