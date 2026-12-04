<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue'
import ChromeIcon from './ChromeIcon.vue'
import { normalizeBlockMarkdown, splitContinuationState } from '../incremental-markdown.mjs'
import { checkpointPages } from '../checkpoint-pages.mjs'

/**
 * What the model sees after one compaction, in the order it receives it: preserved user messages, then the
 * continuation checkpoint. Fetched on demand (never inlined in history/SSE); user messages are paged from
 * the newest, thumbnails load lazily.
 */
const props = defineProps({
  compaction: { type: Object, required: true },
  /** (before?: number) => Promise<payload>; payload as returned by /api/compaction-detail. */
  fetchPage: { type: Function, required: true },
  imageUrl: { type: Function, default: (src) => src },
  formatTime: { type: Function, default: (value) => value || '' },
  compactNumber: { type: Function, default: (value) => String(value ?? 0) },
  modeText: { type: String, default: '' },
  /** (markdown: string) => sanitized html, cached by text by the caller. Without it the checkpoint stays plain text. */
  renderMarkdown: { type: Function, default: undefined },
})
const emit = defineEmits(['preview'])

const PAGE = 20
const root = ref(null)
const view = reactive({ loading: false, loadingEarlier: false, error: '', detail: null, users: [], start: 0, total: 0 })
const rawIds = reactive(new Set())
let request = 0

const offset = computed(() => Number.isSafeInteger(props.compaction?.transcriptOffset) ? props.compaction.transcriptOffset : undefined)
const windowFacts = computed(() => view.detail?.window)
const checkpointText = computed(() => view.detail?.checkpoint?.text || props.compaction?.continuationState || props.compaction?.summary || '')
const checkpointRaw = ref(false)
// The organized view shows the summary inside the model-facing wrapper as Markdown; the raw view is the
// exact text. Parsed only while shown, and memoized: unrelated updates of the dialog never re-parse.
const pages = computed(() => checkpointPages(splitContinuationState(checkpointText.value).body))
const pageIndex = ref(0)
const page = computed(() => pages.value[pageIndex.value])
const checkpointHtml = computed(() => {
  if (checkpointRaw.value || !props.renderMarkdown || !page.value || page.value.literal) return ''
  return props.renderMarkdown(normalizeBlockMarkdown(page.value.text))
})
watch(checkpointText, () => { pageIndex.value = 0 }, { flush: 'sync' })
function changePage(by) {
  pageIndex.value = Math.max(0, Math.min(pages.value.length - 1, pageIndex.value + by))
  nextTick(() => { const box = root.value?.querySelector('.compaction-checkpoint'); if (box) box.scrollTop = 0 })
}

watch(offset, () => { void loadLatest() }, { immediate: true })

async function loadLatest() {
  const token = ++request
  rawIds.clear()
  checkpointRaw.value = false
  Object.assign(view, { loading: offset.value !== undefined, loadingEarlier: false, error: '', detail: null, users: [], start: 0, total: 0 })
  if (offset.value === undefined) return
  try {
    const payload = await props.fetchPage(undefined, PAGE)
    if (token !== request) return
    Object.assign(view, { detail: payload, users: payload.users.items, start: payload.users.start, total: payload.users.total })
  } catch (error) {
    if (token === request) view.error = error?.message || '加载失败'
  } finally {
    if (token === request) view.loading = false
  }
}

async function loadEarlier() {
  if (view.loadingEarlier || view.start <= 0) return
  const token = request
  view.loadingEarlier = true
  try {
    const payload = await props.fetchPage(view.start, PAGE)
    if (token !== request) return
    // Keep the reading position: prepended cards must not push the visible ones down.
    const scroller = root.value?.closest('.runtime-context-detail-content')
    const before = scroller ? scroller.scrollHeight - scroller.scrollTop : 0
    view.users = [...payload.users.items, ...view.users]
    view.start = payload.users.start
    await nextTick()
    if (scroller) scroller.scrollTop = scroller.scrollHeight - before
  } catch (error) {
    if (token === request) view.error = error?.message || '加载失败'
  } finally {
    if (token === request) view.loadingEarlier = false
  }
}

function toggleRaw(id) {
  if (rawIds.has(id)) rawIds.delete(id)
  else rawIds.add(id)
}

/** Consecutive images of a message share one row; text keeps its position between them. */
function segments(item) {
  const result = []
  for (const block of item.blocks || []) {
    const previous = result.at(-1)
    if (block.type === 'image') {
      if (previous?.type === 'images') previous.images.push(block)
      else result.push({ type: 'images', images: [block] })
    } else if (block.text?.trim()) result.push({ type: 'text', text: block.text })
  }
  return result
}

const notice = computed(() => view.detail?.historicalNotice || null)
/** Step numbers follow the order the model receives the window. */
const steps = computed(() => {
  let next = 1
  const notice = view.detail?.historicalNotice ? next++ : 0
  const users = next++
  const others = view.detail?.others?.length ? next++ : 0
  return { notice, users, others, checkpoint: next }
})

function imageCaption(image) {
  return [image.ref, image.label && image.label !== image.ref ? image.label : ''].filter(Boolean).join(' ')
}

function preview(image) {
  if (image.src) emit('preview', props.imageUrl(image.src), imageCaption(image))
}
</script>

<template>
  <div ref="root" class="compaction-model-view">
    <dl class="compaction-detail-stats">
      <div><dt>压缩方式</dt><dd :data-tooltip="compaction.fallbackReason || undefined">{{ modeText }}</dd></div>
      <div><dt>发生时间</dt><dd>{{ formatTime(compaction.createdAt) }}</dd></div>
      <div><dt>新窗口消息</dt><dd>{{ windowFacts?.messages ?? compaction.newWindowMessages }}</dd></div>
      <div><dt>保留用户消息</dt><dd>{{ windowFacts?.userMessages ?? compaction.preservedUserMessages }}</dd></div>
      <div><dt>释放字符</dt><dd>{{ compactNumber(compaction.charsFreed) }}</dd></div>
      <div><dt>图片目录</dt><dd>{{ compaction.imageCount || 0 }}</dd></div>
    </dl>

    <div v-if="view.loading" class="compaction-model-state" role="status">正在加载…</div>
    <div v-else-if="view.error" class="compaction-model-state error" role="alert">
      {{ view.error }}
      <button type="button" class="compaction-inline-button" @click="loadLatest">重试</button>
    </div>

    <ol v-if="view.detail" class="compaction-sequence" aria-label="模型收到的内容，按顺序">
      <li v-if="notice" class="compaction-model-section" aria-label="历史消息说明">
        <header class="compaction-model-section-head">
          <h3><span class="compaction-step">{{ steps.notice }}</span>历史消息说明</h3>
          <span :class="['compaction-tag', notice.repeats > 1 ? 'warn' : '']">{{ notice.repeats > 1 ? `逐条重复 ${notice.repeats} 次` : '1 次' }}</span>
        </header>
        <pre class="compaction-notice" tabindex="0">{{ notice.text }}</pre>
      </li>

      <li class="compaction-model-section" aria-label="保留的用户消息">
        <header class="compaction-model-section-head">
          <h3><span class="compaction-step">{{ steps.users }}</span>保留的用户消息</h3>
          <span class="compaction-facts">
            <span class="compaction-tag">历史 {{ windowFacts.historicalUserMessages }}</span>
            <span v-if="windowFacts.pendingUserMessages" class="compaction-tag pending">待处理 {{ windowFacts.pendingUserMessages }}</span>
            <span v-if="windowFacts.images" class="compaction-tag">图片 {{ windowFacts.images }}</span>
          </span>
        </header>
        <button v-if="view.start > 0" type="button" class="compaction-load-earlier" :disabled="view.loadingEarlier" @click="loadEarlier">
          <ChromeIcon name="chevron" />
          {{ view.loadingEarlier ? '正在加载…' : `更早 ${Math.min(PAGE, view.start)} 条，剩余 ${view.start}` }}
        </button>
        <div v-if="!view.users.length" class="compaction-model-state">无</div>
        <ol v-else class="compaction-user-list" :start="view.start + 1">
          <li v-for="(item, index) in view.users" :key="item.id" :class="['compaction-user-card', item.status]">
            <header class="compaction-user-head">
              <span class="compaction-user-index">#{{ view.start + index + 1 }}</span>
              <span :class="['compaction-tag', item.status]">{{ item.status === 'pending' ? '待处理' : '历史' }}</span>
              <span v-if="item.truncated" class="compaction-tag truncated">节选</span>
              <time v-if="item.createdAt" :datetime="item.createdAt">{{ formatTime(item.createdAt) }}</time>
              <button type="button" class="compaction-raw-toggle" :aria-pressed="rawIds.has(item.id)" :aria-label="rawIds.has(item.id) ? '切换到整理视图' : '查看模型原文'" @click="toggleRaw(item.id)">
                <ChromeIcon :name="rawIds.has(item.id) ? 'document' : 'context'" />{{ rawIds.has(item.id) ? '整理' : '原文' }}
              </button>
            </header>
            <pre v-if="rawIds.has(item.id)" class="compaction-user-raw" tabindex="0" aria-label="模型原文">{{ item.modelText }}</pre>
            <div v-else class="compaction-user-body">
              <template v-for="(segment, segmentIndex) in segments(item)" :key="segmentIndex">
                <p v-if="segment.type === 'text'" class="compaction-user-text">{{ segment.text }}</p>
                <div v-else class="compaction-image-row">
                  <figure v-for="image in segment.images" :key="image.imageId || image.ref || image.label" class="compaction-image">
                    <button type="button" class="compaction-image-thumb" :disabled="!image.src" :aria-label="'预览 ' + imageCaption(image)" @click="preview(image)">
                      <img v-if="image.src" :src="imageUrl(image.src)" :alt="imageCaption(image)" loading="lazy" decoding="async" />
                      <ChromeIcon v-else name="image" />
                    </button>
                    <figcaption>
                      <code v-if="image.ref">{{ image.ref }}</code>
                      <span v-if="image.label && image.label !== image.ref" class="compaction-image-label">{{ image.label }}</span>
                      <span :class="['compaction-delivery', image.delivery]" :data-tooltip="image.modelText">
                        {{ image.delivery === 'placeholder' ? '按需查看' : '随请求发送' }}
                      </span>
                    </figcaption>
                  </figure>
                </div>
              </template>
            </div>
          </li>
        </ol>
      </li>

      <li v-if="view.detail.others?.length" class="compaction-model-section" aria-label="其他保留内容">
        <header class="compaction-model-section-head">
          <h3><span class="compaction-step">{{ steps.others }}</span>其他保留内容</h3>
          <span class="compaction-tag">{{ view.detail.others.length }} 条</span>
        </header>
        <pre v-for="(other, index) in view.detail.others" :key="index" tabindex="0">{{ other.role }}: {{ other.text }}</pre>
      </li>

      <li class="compaction-model-section" aria-label="续接检查点">
        <header class="compaction-model-section-head">
          <h3><span class="compaction-step">{{ steps.checkpoint }}</span>续接检查点</h3>
          <span class="compaction-facts">
            <span class="compaction-tag">{{ compactNumber(windowFacts.checkpointChars) }} 字符</span>
            <button v-if="renderMarkdown && checkpointText.trim()" type="button" class="compaction-raw-toggle" :aria-pressed="checkpointRaw" :aria-label="checkpointRaw ? '切换到整理视图' : '查看模型原文'" @click="checkpointRaw = !checkpointRaw">
              <ChromeIcon :name="checkpointRaw ? 'document' : 'context'" />{{ checkpointRaw ? '整理' : '原文' }}
            </button>
          </span>
        </header>
        <div v-if="checkpointHtml" class="compaction-checkpoint compaction-markdown markdown" tabindex="0" role="region" aria-label="续接检查点" v-html="checkpointHtml"></div>
        <pre v-else class="compaction-checkpoint" tabindex="0" aria-label="续接检查点">{{ checkpointRaw || !renderMarkdown ? (checkpointText || '无') : (page?.text || '无') }}</pre>
      </li>
    </ol>

    <section v-else-if="!view.loading && offset === undefined" class="compaction-model-section" aria-label="续接检查点">
      <header class="compaction-model-section-head">
        <h3>续接检查点</h3>
        <span class="compaction-facts">
          <span class="compaction-tag">仅摘要</span>
          <button v-if="renderMarkdown && checkpointText.trim()" type="button" class="compaction-raw-toggle" :aria-pressed="checkpointRaw" :aria-label="checkpointRaw ? '切换到整理视图' : '查看模型原文'" @click="checkpointRaw = !checkpointRaw">
            <ChromeIcon :name="checkpointRaw ? 'document' : 'context'" />{{ checkpointRaw ? '整理' : '原文' }}
          </button>
        </span>
      </header>
      <div v-if="checkpointHtml" class="compaction-checkpoint compaction-markdown markdown" tabindex="0" role="region" aria-label="续接检查点" v-html="checkpointHtml"></div>
      <pre v-else class="compaction-checkpoint" tabindex="0">{{ checkpointRaw || !renderMarkdown ? (checkpointText || '无') : (page?.text || '无') }}</pre>
    </section>
    <nav v-if="renderMarkdown && !checkpointRaw && pages.length > 1 && !view.loading && !view.error" class="checkpoint-pages" aria-label="检查点分页">
      <button type="button" aria-label="上一页" :disabled="pageIndex === 0" @click="changePage(-1)"><ChromeIcon name="left" /></button>
      <span aria-live="polite">{{ pageIndex + 1 }} / {{ pages.length }}</span>
      <button type="button" aria-label="下一页" :disabled="pageIndex === pages.length - 1" @click="changePage(1)"><ChromeIcon name="right" /></button>
    </nav>
  </div>
</template>

