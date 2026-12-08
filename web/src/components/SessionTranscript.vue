<script>
// The transcript: runtime context bar, virtualized message rows and the loading / finished state.
// Part of SessionView: its setup owns all state; this renders with what it provides (session-view-context.mjs).
import { inject } from 'vue'
import { SESSION_VIEW } from '../session-view-context.mjs'
import ChromeIcon from './ChromeIcon.vue'
import LoadingRing from './LoadingRing.vue'
import ToolTurnConnector from "./ToolTurnConnector.vue"
import ProcessFoldRow from "./ProcessFoldRow.vue"
import SystemNotice from './SystemNotice.vue'
import ToolActivityRow from "./ToolActivityRow.vue"
import ToolActivityIcon from "./ToolActivityIcon.vue"
import AgentCommCard from './AgentCommCard.vue'
import StreamingMarkdown from './StreamingMarkdown.vue'
import ObservationFeed from "./ObservationFeed.vue"
import ToolObservation from "./ToolObservation.vue"
import ElapsedClock from './ElapsedClock.vue'
import ExecutionSignal from './ExecutionSignal.vue'
import SessionOpening from './SessionOpening.vue'
import AgentCountBadge from './AgentCountBadge.vue'

export default {
  name: 'SessionTranscript',
  components: { ChromeIcon, LoadingRing, ToolTurnConnector, ProcessFoldRow, SystemNotice, ToolActivityRow, ToolActivityIcon, AgentCommCard, StreamingMarkdown, ObservationFeed, ToolObservation, ElapsedClock, ExecutionSignal, SessionOpening, AgentCountBadge },
  setup() { return inject(SESSION_VIEW) },
}
</script>

<template>
<div class="transcript-pane">
<div ref="transcript" @scroll.passive="onTranscriptHistoryScroll" class="transcript" :class="{'rows-transcript':historyView==='rows','agent-view-switching':agentView.switching,'agent-view-entering':agentView.entering,'mode-leaving':modeMotion==='leave','mode-entering':modeMotion==='enter','is-opening-dimmed':openingContent==='dimmed','is-opening-hidden':openingContent==='hidden','is-entering':state.opening.entering}" tabindex="0" :aria-label="state.observing ? `子代理对话记录（只读）：${agentDisplayName(state.observing)}` : '对话记录'" :aria-busy="agentView.switching">
  <section v-if="state.runtimeContext || state.runtimeContextLoading || state.runtimeContextError" class="runtime-context-bar">
    <div class="runtime-context-bar-title">
      <ChromeIcon name="context" /><strong data-demo-trigger role="button" tabindex="0" @click="onRuntimeContextClick" @keydown.enter.prevent="onRuntimeContextClick" @keydown.space.prevent="onRuntimeContextClick">运行上下文</strong>
    </div>
    <div v-if="state.runtimeContext" class="runtime-context-bar-actions">
      <button v-if="!env.access.isolated()" type="button" :data-tooltip="'系统提示词 ' + runtimePromptSections.length" :aria-label="'系统提示词 ' + runtimePromptSections.length" @click="openRuntimeContextModal('prompt')"><ChromeIcon name="prompts" /><strong>{{ runtimePromptSections.length }}</strong></button>
      <button type="button" :data-tooltip="'工具 ' + runtimeTools.length" :aria-label="'工具 ' + runtimeTools.length" @click="openRuntimeContextModal('tools')"><ChromeIcon name="tools" /><strong>{{ runtimeTools.length }}</strong></button>
      <button type="button" :data-tooltip="'插件 ' + effectiveSessionPluginCount" :aria-label="'插件 ' + effectiveSessionPluginCount" @click="openRuntimeContextModal('plugins')"><ChromeIcon name="plugins" /><strong>{{ effectiveSessionPluginCount }}</strong></button>
    </div>
    <button v-else-if="state.runtimeContextError" type="button" class="runtime-context-retry" data-tooltip="重新加载上下文" aria-label="重新加载上下文" @click="fetchRuntimeContext"><ChromeIcon name="refresh" /></button>
    <span v-else class="runtime-context-syncing" role="status" aria-label="同步运行上下文" data-tooltip="同步运行上下文"><LoadingRing /></span>
  </section>
  <section v-if="runtimeProjectDocuments.length" class="runtime-context-bar project-context-bar">
    <div class="runtime-context-bar-title"><ChromeIcon name="document" /><strong>项目上下文</strong></div>
    <div class="runtime-context-bar-actions">
      <button type="button" :data-tooltip="'项目文档 ' + runtimeProjectDocuments.length" :aria-label="'项目文档 ' + runtimeProjectDocuments.length" @click="openProjectContext"><ChromeIcon name="document" /><strong>{{ runtimeProjectDocuments.length }}</strong></button>
    </div>
  </section>

  <div v-if="historyStatus.error" class="history-retry" role="status"><button type="button" @click="loadEarlierHistory">历史加载失败，点击重试</button></div>
  <div ref="messageList" class="virtual-message-list" :class="{'rows-history':historyView==='rows'}" :style="{ height: `${virtualMessageTotalHeight}px` }">
  <ToolTurnConnector v-if="historyView==='rows'" :connections="turnConnections" :host="messageList" />
  <template v-for="(virtualRow, rowIndex) in virtualMessageRows" :key="virtualRow.key">
    <div
      :ref="measureVirtualMessageElement"
      class="virtual-message-row"
      :class="foldRowMotion(visibleLines[virtualRow.index])?.class"
      :data-index="virtualRow.index"
      :data-line-id="visibleLines[virtualRow.index]?.id"
      :style="{ transform: `translateY(${virtualRow.start - virtualScrollMargin}px)`, '--fold-index': foldRowMotion(visibleLines[virtualRow.index])?.index ?? 0, '--enter-i': rowIndex }"
    >
    <template v-for="line in [visibleLines[virtualRow.index]]" :key="line.id">

    <ProcessFoldRow v-if="line.kind==='process-fold'" :fold="line" :expanded="foldOpen(line)" :running="showTranscriptLoading && line.foldKey===liveFoldKey" :paused="activityPaused" @toggle="toggleProcessFold(line, $event)" />
    <SystemNotice v-else-if="isSystemNotice(line)" :text="lineText(line)" />
    <div v-else-if="historyView==='rows' && isActivityLine(line)" class="tool-history-entry" :class="{'is-tool-group-start':!isActivityLine(visibleLines[virtualRow.index-1]) && visibleLines[virtualRow.index-1]?.kind!=='thinking' && visibleLines[virtualRow.index-1]?.kind!=='process-fold' && !isAgentCommNotice(visibleLines[virtualRow.index-1])}">
      <ToolActivityRow :line="line" :entering="activityEntranceIds.has(line.id)" @entered="activityEntranceIds.delete(line.id)" :terminal-task="activityTerminalTask(line)" :pinned="activityPinned===line.id" :paused="activityPaused" :images="lineImagePreviews(line)" :download-name="imageDownloadName" :resource-url="pluginResourceUrl" :resource-height="pluginResourceHeight" @observe="toggleActivityPin" @details="openToolDetail" />
      <div v-if="line.id===activityPinned" :ref="setActivityPinnedAnchor" class="tool-pinned-observation-anchor"></div>
    </div>
    <div v-else-if="historyView==='rows' && isAgentCommNotice(line)" class="tool-history-entry agent-comm-entry" :class="{'is-tool-group-start':!isActivityLine(visibleLines[virtualRow.index-1]) && visibleLines[virtualRow.index-1]?.kind!=='thinking' && visibleLines[virtualRow.index-1]?.kind!=='process-fold' && !isAgentCommNotice(visibleLines[virtualRow.index-1])}">
      <div class="tool-activity-entry" data-tool="subagent_report" :data-phase="commNoticePhase(line)">
        <button class="tool-activity-row" type="button" :aria-pressed="expandedCommNotices.has(line.id)" :aria-expanded="expandedCommNotices.has(line.id)" :data-tooltip="commNoticePurpose(line)" @click="toggleCommNotice($event, line)"><ToolActivityIcon name="subagent_report" :phase="commNoticePhase(line)" :paused="activityPaused"/><span class="activity-purpose">{{ commNoticePurpose(line) }}</span><svg v-if="expandedCommNotices.has(line.id)" class="activity-pin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 3h8l-1 7 4 4v2H5v-2l4-4zM12 16v6"/></svg></button>
      </div>
      <section v-if="expandedCommNotices.has(line.id)" class="tool-observation is-pinned is-rich is-comm" aria-label="活动内容"><div class="tool-observation-viewport" tabindex="0"><AgentCommCard :comm="line.agentComm" :render="renderAgentCommMarkdown" :open-agent="observeAgent" :clamp="false" /></div></section>
    </div>
    <div v-else-if="historyView==='rows' && line.kind==='thinking'" class="thinking-history-entry">
      <button type="button" class="tool-activity-row thinking-activity-row" :data-live="line.live===true||undefined" :aria-pressed="activityPinned===line.id" @click="toggleActivityPin(line, $event)"><ToolActivityIcon class="reasoning-icon" name="thinking" :phase="line.live?'running':'completed'" :paused="activityPaused"/><span class="activity-purpose">思考</span><svg v-if="activityPinned===line.id" class="activity-pin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 3h8l-1 7 4 4v2H5v-2l4-4zM12 16v6"/></svg></button>
      <div v-if="line.id===activityPinned" :ref="setActivityPinnedAnchor" class="tool-pinned-observation-anchor"></div>
    </div>
    <article v-else-if="isToolGroup(line)" :class="['message', 'tool-group-message', { live: line.live, expanded: toolGroupExpanded(line) }]">
      <div class="tool-group-shell">
        <button type="button" class="tool-group-trigger" :aria-expanded="toolGroupExpanded(line)" @click="toggleToolGroup(line, $event)">
          <span class="tool-group-label">
            <template v-for="(label, labelIndex) in toolGroupLabels(line)" :key="label.name">
              <span class="tool-group-label-name">{{ label.name }}</span><span v-if="label.count > 1" class="tool-group-label-count">×{{ label.count }}</span><span v-if="labelIndex < toolGroupLabels(line).length - 1" class="tool-group-label-separator">、</span>
            </template>
          </span>
          <span class="tool-group-chevron" aria-hidden="true"></span>
        </button>
        <TransitionGroup v-if="!toolGroupExpanded(line) && toolGroupPurposes(line).length" name="tool-purpose" tag="div" class="tool-group-purposes">
          <div
            v-for="(purpose, purposeIndex) in toolGroupPurposes(line)"
            :key="purpose.id"
            :class="['tool-group-purpose', { live: purpose.live }]"
            :style="{ '--purpose-index': purposeIndex }"
          >
            <span>{{ purpose.text }}</span>
          </div>
        </TransitionGroup>
        <div v-if="toolGroupExpanded(line)" class="tool-group-lines">
          <div v-for="item in line.lines" :key="item.id" :class="['tool-group-result', `kind-${item.kind || 'system'}`]">
            <details v-if="item.kind === 'thinking'" class="reasoning-sheet" :open="item.live || undefined">
              <summary>
                <ToolActivityIcon class="reasoning-icon" name="thinking" :phase="item.live ? 'running' : 'completed'" :paused="activityPaused" />
                <span class="reasoning-heading">思考</span>
              </summary>
              <div v-if="String(item.text || '').trim()" class="reasoning-reveal">
                <div class="reasoning-paper">
                  <div class="message-text markdown reasoning-text" v-html="renderLine(item)"></div>
                </div>
              </div>
            </details>
            <section v-else-if="isCompactionLine(item)" :class="['compaction-context-bar', { current: item.compaction.current }]" role="button" tabindex="0" aria-label="查看压缩上下文" @click="openCompactionDetail(item)" @keydown.enter.prevent="openCompactionDetail(item)" @keydown.space.prevent="openCompactionDetail(item)">
          <div class="compaction-context-title"><ChromeIcon name="compact" /><strong>上下文已压缩</strong></div>
          <div class="compaction-context-actions">
            <span :data-tooltip="'摘要 ' + String(item.compaction.summary || '').length + ' 字符'"><ChromeIcon name="document" /><strong>{{ compactNumber(String(item.compaction.summary || '').length) }}</strong></span>
            <span v-if="item.compaction.imageCount" :data-tooltip="'图片引用 ' + item.compaction.imageCount"><ChromeIcon name="image" /><strong>{{ item.compaction.imageCount }}</strong></span>
            <ChromeIcon class="context-chevron" name="chevron" />
          </div>
        </section>
            <div v-else-if="shouldCollapseToolLine(item)" :class="['tool-result-summary', `status-${toolResultStatus(item).key}`]">
              <div class="tool-result-title-row">
                <svg :class="['tool-result-diamond', { spinning: item.live }]" viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M10 2.75 17.25 10 10 17.25 2.75 10Z" />
                </svg>
                <strong class="tool-result-name">{{ lineTitle(item) }}</strong>
                <span v-if="lineElapsedText(item)" class="elapsed-pill">{{ lineElapsedText(item) }}</span>
                <span v-if="toolResultStatus(item).key === 'failed'" class="tool-result-failure-mark" aria-label="执行失败">×</span>

              </div>
              <div class="tool-result-detail-row">
                <p v-if="item.toolDisplay?.purpose || item.toolDisplay?.subject" class="tool-result-primary">{{ item.toolDisplay?.purpose || item.toolDisplay?.subject }}</p>
                <p v-if="item.toolError">{{ item.toolError }}</p>
                <div v-if="isAgentToolLine(item) && toolStreamSteps(item).length" class="tool-group-shell">
                  <button type="button" class="tool-group-trigger" :aria-expanded="agentToolExpanded(item)" @click="toggleAgentTool(item, $event)">
                    <span class="tool-group-label">
                      <template v-for="(tool, toolIndex) in agentToolSummary(item)" :key="tool.name">
                        <span class="tool-group-label-name">{{ tool.label }}</span><span v-if="tool.count > 1" class="tool-group-label-count">×{{ tool.count }}</span><span v-if="toolIndex < agentToolSummary(item).length - 1" class="tool-group-label-separator">、</span>
                      </template>
                    </span>
                    <span class="tool-group-chevron" aria-hidden="true"></span>
                  </button>
                  <div v-if="agentToolExpanded(item)" class="tool-group-purposes">
                    <div v-for="(purpose, purposeIndex) in agentToolPurposes(item)" :key="purpose.key" class="tool-group-purpose" :style="{ '--purpose-index': purposeIndex }"><span>{{ purpose.purpose }}</span></div>
                  </div>
                </div>
                <p v-else-if="!isFileMutationLine(item) && toolStreamCurrentText(item)" class="tool-result-primary">{{ toolStreamCurrentText(item) }}<span v-if="toolStreamProgressText(item)"> {{ toolStreamProgressText(item) }}</span></p>
                <div v-if="!isFileMutationLine(item) && !isAgentToolLine(item) && toolStreamSteps(item).length" class="tool-result-previews">
                  <section class="tool-result-preview kind-list"><pre tabindex="0">{{ toolStreamStepsText(item) }}</pre></section>
                </div>
                <div v-if="!isAgentToolLine(item) && toolStreamOutput(item) && (!isTerminalToolLine(item) || item.live === true)" class="tool-result-previews">
                  <section class="tool-result-preview kind-code"><pre tabindex="0">{{ toolStreamOutput(item) }}</pre></section>
                </div>
                <div v-if="!isAgentToolLine(item) && showToolResultPreviews(item)" class="tool-result-previews">
                  <section v-for="(preview, previewIndex) in visibleToolPreviews(item)" :key="`${preview.kind}-${previewIndex}`" :class="['tool-result-preview', `kind-${preview.kind}`]">

                    <pre tabindex="0">{{ preview.content }}</pre>
                  </section>
                </div>
              </div>
            </div>
            <div v-else>
              <div v-if="!isPlanToolLine(item)" class="message-head"><strong>{{ lineTitle(item) }}</strong><span v-if="item.toolName && toolResultStatus(item).key === 'failed'" class="tool-result-failure-mark" aria-label="执行失败">×</span></div>
              <div class="message-text markdown" v-html="renderLine(item)"></div>
            </div>
          </div>
        </div>
      </div>
    </article>
    <article v-else :aria-label="historyView==='rows' && ['user','assistant'].includes(line.kind)?lineTitle(line):undefined" :class="['message', line.kind || 'system', { live: line.live, 'prompt-usage': isPromptUsageLine(line), 'context-compaction': isCompactionLine(line), 'compact-tool': shouldCollapseToolLine(line) }]">
    <div v-if="!isCompactionLine(line) && !(historyView==='rows' && ['user','assistant'].includes(line.kind))" :class="['message-marker', { spinning: line.live }]">
      <svg class="message-marker-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.75 17.25 10 10 17.25 2.75 10Z" /></svg>
    </div>
    <div v-if="isCompactionLine(line)" class="message-body compaction-message-body">
      <section :class="['compaction-context-bar', { current: line.compaction.current }]" role="button" tabindex="0" aria-label="查看压缩上下文" @click="openCompactionDetail(line)" @keydown.enter.prevent="openCompactionDetail(line)" @keydown.space.prevent="openCompactionDetail(line)">
          <div class="compaction-context-title"><ChromeIcon name="compact" /><strong>上下文已压缩</strong></div>
          <div class="compaction-context-actions">
            <span :data-tooltip="'摘要 ' + String(line.compaction.summary || '').length + ' 字符'"><ChromeIcon name="document" /><strong>{{ compactNumber(String(line.compaction.summary || '').length) }}</strong></span>
            <span v-if="line.compaction.imageCount" :data-tooltip="'图片引用 ' + line.compaction.imageCount"><ChromeIcon name="image" /><strong>{{ line.compaction.imageCount }}</strong></span>
            <ChromeIcon class="context-chevron" name="chevron" />
          </div>
        </section>
    </div>
    <div v-else-if="line.kind === 'thinking'" class="message-body reasoning-body">
      <details class="reasoning-sheet" :open="line.live || undefined">
        <summary>
          <ToolActivityIcon class="reasoning-icon" name="thinking" :phase="line.live ? 'running' : 'completed'" :paused="activityPaused" />
          <span class="reasoning-heading">思考</span>
          <span v-if="lineElapsedText(line)" class="reasoning-elapsed">{{ lineElapsedText(line) }}</span>
        </summary>
        <div v-if="String(line.text || '').trim()" class="reasoning-reveal">
          <div class="reasoning-paper">
            <div class="message-text markdown reasoning-text" v-html="renderLine(line)"></div>
          </div>
        </div>
      </details>
    </div>
    <div v-else class="message-body">
      <div v-if="!(historyView==='rows' && ['user','assistant'].includes(line.kind)) && !isPlanToolLine(line) && (line.kind !== 'tool' || lineResources(line).length) && !shouldCollapseToolLine(line)" class="message-head">
        <strong>{{ lineTitle(line) }}</strong>
        <span v-if="line.toolName && toolResultStatus(line).key === 'failed'" class="tool-result-failure-mark" aria-label="执行失败">×</span>
        <span v-if="!line.toolName && line.titleStatus">{{ line.titleStatus }}</span>
        <span v-if="lineElapsedText(line)" class="elapsed-pill">{{ lineElapsedText(line) }}</span>
      </div>
      <div v-if="isImageCreateLine(line)" class="image2-result-shell">
        <div class="message-text markdown image2-stage-wrap" v-html="renderImageCreateStage(line)"></div>
        <template v-for="images in [lineImagePreviews(line)]" :key="`${line.id}-image2-images`">
          <div v-if="images.length" class="message-image-attachments image2-output-images">
            <figure v-for="(item, index) in images" :key="imagePreviewIdentity(item) || item.previewUrl || index" :class="['message-image-attachment', { 'image-unavailable': !item.available }]">
              <button v-if="item.available && item.previewUrl" type="button" class="image-preview-trigger" :data-preview-src="transport.href(item.originalUrl || item.previewUrl)" :aria-label="`预览 ${imageCaption(item, index)}`">
                <img :src="transport.href(item.previewUrl)" :alt="imageCaption(item, index)" loading="lazy" decoding="async" />
              </button>
              <div v-else class="image-unavailable-placeholder" role="status">图片不可用</div>
              <figcaption>{{ imageCaption(item, index) }}</figcaption>
              <div class="image-card-actions">
                <a v-if="item.available && item.previewUrl" class="image-download" :data-tooltip="resourceActionTitle(imageCaption(item, index))" :aria-label="resourceActionTitle(imageCaption(item, index))" :href="transport.href(item.originalUrl || item.previewUrl)" :download="imageDownloadName(item, index)" data-resource-download="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path :d="isDesktop() ? 'M3 7V5h6l2 2h10v13H3V7Zm0 3h18' : 'M12 3v12m-4-4 4 4 4-4M5 16v5h14v-5'" /></svg>{{ isDesktop() ? '' : '下载' }}<span v-if="item.sizeBytes !== undefined" class="attachment-size">{{ formatBytes(item.sizeBytes) }}</span></a>
                <button v-if="index === 0 && isImageCreateResultLine(line)" type="button" class="image2-detail-button" @click="openToolDetail(line)">详情</button>
              </div>
            </figure>
          </div>
          <button v-else-if="isImageCreateResultLine(line)" type="button" class="image2-detail-button" @click="openToolDetail(line)">详情</button>
        </template>
      </div>
      <div v-else-if="shouldCollapseToolLine(line)" :class="['tool-result-summary', `status-${toolResultStatus(line).key}`]">
        <div class="tool-result-title-row">
          <svg :class="['tool-result-diamond', { spinning: line.live }]" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M10 2.75 17.25 10 10 17.25 2.75 10Z" />
          </svg>
          <strong class="tool-result-name">{{ lineTitle(line) }}</strong>
          <span v-if="lineElapsedText(line)" class="elapsed-pill">{{ lineElapsedText(line) }}</span>
          <span v-if="toolResultStatus(line).key === 'failed'" class="tool-result-failure-mark" aria-label="执行失败">×</span>

        </div>
        <div class="tool-result-detail-row">
          <p v-if="line.toolDisplay?.purpose || line.toolDisplay?.subject" class="tool-result-primary">
            {{ line.toolDisplay?.purpose || line.toolDisplay?.subject }}
          </p>
          <p v-if="line.toolError">{{ line.toolError }}</p>
          <div v-if="isAgentToolLine(line) && toolStreamSteps(line).length" class="tool-group-shell">
            <button type="button" class="tool-group-trigger" :aria-expanded="agentToolExpanded(line)" @click="toggleAgentTool(line, $event)">
              <span class="tool-group-label">
                <template v-for="(tool, toolIndex) in agentToolSummary(line)" :key="tool.name">
                  <span class="tool-group-label-name">{{ tool.label }}</span><span v-if="tool.count > 1" class="tool-group-label-count">×{{ tool.count }}</span><span v-if="toolIndex < agentToolSummary(line).length - 1" class="tool-group-label-separator">、</span>
                </template>
              </span>
              <span class="tool-group-chevron" aria-hidden="true"></span>
            </button>
            <div v-if="agentToolExpanded(line)" class="tool-group-purposes">
              <div v-for="(purpose, purposeIndex) in agentToolPurposes(line)" :key="purpose.key" class="tool-group-purpose" :style="{ '--purpose-index': purposeIndex }"><span>{{ purpose.purpose }}</span></div>
            </div>
          </div>
          <p v-else-if="!isFileMutationLine(line) && toolStreamCurrentText(line)" class="tool-result-primary">{{ toolStreamCurrentText(line) }}<span v-if="toolStreamProgressText(line)"> {{ toolStreamProgressText(line) }}</span></p>
          <div v-if="!isFileMutationLine(line) && !isAgentToolLine(line) && toolStreamSteps(line).length" class="tool-result-previews">
            <section class="tool-result-preview kind-list"><pre tabindex="0">{{ toolStreamStepsText(line) }}</pre></section>
          </div>
          <div v-if="!isAgentToolLine(line) && toolStreamOutput(line) && (!isTerminalToolLine(line) || line.live === true)" class="tool-result-previews">
            <section class="tool-result-preview kind-code"><pre tabindex="0">{{ toolStreamOutput(line) }}</pre></section>
          </div>
          <div v-if="!isAgentToolLine(line) && showToolResultPreviews(line)" class="tool-result-previews">
            <section v-for="(preview, previewIndex) in visibleToolPreviews(line)" :key="`${preview.kind}-${previewIndex}`" :class="['tool-result-preview', `kind-${preview.kind}`]">

              <pre tabindex="0">{{ preview.content }}</pre>
            </section>
          </div>
        </div>
      </div>
      <template v-else>
        <template v-if="embeddedLineResources(line).length">
          <div class="plugin-resource-stack">
            <iframe
              v-for="resource in embeddedLineResources(line)"
              :key="resource.url"
              class="plugin-resource-frame"
              :src="pluginResourceUrl(resource)"
              :title="resource.label || '插件资源'"
              :style="{ height: `${pluginResourceHeight(resource)}px` }"
              loading="lazy"
              allow="fullscreen"
              allowfullscreen
            ></iframe>
          </div>
          <div v-if="linkedLineResources(line).length" class="message-text markdown" v-html="renderLineResources(line)"></div>
        </template>
        <div v-else-if="line.kind === 'assistant' && line.live" class="message-text markdown streaming-markdown">
          <StreamingMarkdown :text="line.text || ''" :exposed-resources="exposedResourcesBeforeLine(line)" />
        </div>
        <div v-else-if="!removeOmittedImageDetails(line)" class="message-text markdown" v-html="renderLine(line)"></div>
        <div v-if="lineFileAttachments(line).length" class="message-file-attachments">
          <span v-for="file in lineFileAttachments(line)" :key="file.url" class="message-file-attachment">{{ file.name }}</span>
        </div>
        <template v-for="images in [lineImagePreviews(line)]" :key="`${line.id}-images`">
          <div v-if="images.length" class="message-image-attachments chat-image-thumbnails">
            <figure v-for="(item, index) in images" :key="imagePreviewIdentity(item) || item.previewUrl || index" :class="['message-image-attachment', { 'image-unavailable': !item.available }]">
              <button v-if="item.available && item.previewUrl" type="button" class="image-preview-trigger" :data-preview-src="transport.href(item.originalUrl || item.previewUrl)" aria-label="放大预览图片">
                <img :src="transport.href(item.previewUrl)" alt="图片" loading="lazy" decoding="async" />
              </button>
              <div v-else class="image-unavailable-placeholder" role="status">图片不可用</div>
            </figure>
          </div>
        </template>
      </template>
    </div>
    </article>
    </template>
    </div>
  </template>
  </div>
  <!-- The live preview sits after the rows, not inside one: a new step never moves it between rows,
       and its height never feeds back into virtual row measurement. -->
  <Transition name="main-observation" appear><div v-if="historyView==='rows' && showMainObservation" class="observation-presence main-observation-presence"><div class="observation-presence-content">
    <ObservationFeed :entries="observationFeed" :current-id="activityObserved?.id" :render-text="renderLine" :owner-session-id="viewTerminalOwnerId" :paused="activityPaused" :revision-of="line => terminalOutputRevisions.get(line?.observation?.session_id || line?.activity?.input?.session_id)||0" :images-of="observationImages" />
  </div></div></Transition>
  <Teleport v-if="historyView==='rows' && activityPinnedAnchor" :to="activityPinnedAnchor">
    <ToolObservation @height="measureObservationRow(activityPinnedAnchor)" :render-text="renderLine" v-if="pinnedActivityLine" variant="pinned" :line="pinnedActivityLine" :terminal-revision="terminalOutputRevisions.get(pinnedActivityLine?.observation?.session_id || pinnedActivityLine?.activity?.input?.session_id)||0" :owner-session-id="viewTerminalOwnerId" :images="observationImages(activityPinnedLine)" :paused="activityPaused" :comm-render="renderAgentCommMarkdown" :comm-open="observeAgent" @details="openToolDetail" />
  </Teleport>
  <ToolObservation v-if="compactionObservation" class="compaction-observation" variant="main" :line="compactionObservation" :render-markdown="renderMarkdownFragment" :owner-session-id="state.session?.sessionId" :paused="activityPaused" />
  <!-- One persistent status row: the run state on the left changes while streaming, the agent switch on the right stays mounted. -->
  <div v-if="!openingCovers && (showTranscriptLoading || showFinishedClock || showAgentSwitch)" class="message-loading" role="status" :aria-live="showTranscriptLoading ? 'polite' : undefined">
    <div class="message-loading-body">
      <ElapsedClock v-if="!showTranscriptLoading && showFinishedClock" :elapsed-ms="transcriptElapsedMs" :completed="state.coreQueryTiming?.outcome === 'completed'" />
      <template v-if="showTranscriptLoading">
      <ElapsedClock :elapsed-ms="transcriptElapsedMs" :show-zero="true" />
      <span v-if="transcriptElapsedMs !== undefined" class="execution-signal-divider" aria-hidden="true"></span>
      <button v-if="retrySeconds !== undefined" class="execution-retry" type="button" :disabled="composerActionPending || adminViewing || !!state.observing" :aria-label="`取消自动重试（${retrySeconds} 秒）`" :data-tooltip="`${retrySeconds} 秒后自动重试，点击取消`" @click="toggleRunPause()">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 4 10 6-10 6Z" /></svg>
        <span class="execution-retry-count" aria-hidden="true">{{ retrySeconds }}</span>
      </button>
      <button v-else-if="state.runControl.canResume || state.runControl.state === 'resuming'" class="execution-resume" type="button" :disabled="composerActionPending || adminViewing || state.runControl.state === 'resuming'" :aria-busy="composerActionPending || state.runControl.state === 'resuming'" aria-label="继续执行" data-tooltip="继续执行" @click="state.runControl.canResume && toggleRunPause()">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 4 10 6-10 6Z" /></svg>
      </button>
      <ExecutionSignal v-else :mode="transcriptSignal.mode" :tools="transcriptSignal.tools" :wait-started-at="state.status?.responseWaitStartedAt" :session-key="agentViewKey" :paused="!state.connected || transcriptSignal.mode === 'paused'" :label="transcriptLoadingLabel" />
      </template>
      <span v-if="showAgentSwitch && (showTranscriptLoading || showFinishedClock)" class="execution-signal-divider" aria-hidden="true"></span>
      <button v-if="showAgentSwitch" ref="agentSwitchButton" type="button" :class="['agent-switch-button', { observing: !!state.observing, open: agentView.menuOpen }]" aria-haspopup="menu" :aria-expanded="agentView.menuOpen" :aria-label="agentSwitchLabel" :data-tooltip="agentSwitchLabel" @click.stop="toggleAgentMenu"><AgentCountBadge :active="state.observing ? 'sub' : 'main'" :count="runningAgentCount" /></button>
    </div>
    <!-- 彩色旋转方块暂时停用，保留模板和样式以便恢复。
    <span class="message-loading-emblem" aria-hidden="true">
      <i></i><i></i><i></i>
    </span>
    -->
  </div>
</div>
<SessionOpening v-if="state.opening.phase !== 'idle'" :phase="state.opening.phase" :kind="state.opening.kind" :backdrop="state.opening.keep" :shifting="state.opening.escalated" />
</div>
</template>
