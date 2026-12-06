<script setup>
import { computed, nextTick, onMounted, onUpdated, onBeforeUnmount, ref, watch } from 'vue'
import { activityContent, activityPhase } from '../tool-activity.mjs'
import ActivityPlan from './ActivityPlan.vue'
import AgentCommCard from './AgentCommCard.vue'
import FileObservation from './FileObservation.vue'
import ButlerObservation from './ButlerObservation.vue'
import TerminalObservation from './TerminalObservation.vue'
import SearchObservation from './SearchObservation.vue'
import ToolActivityIcon from './ToolActivityIcon.vue'
import CompactionMarkdown from './CompactionMarkdown.vue'
import { createObservationIdle } from '../observation-idle.mjs'
import { useSessionTransport } from '../session-transport.mjs'
const props=defineProps({renderText:Function,renderMarkdown:Function,line:Object,images:{type:Array,default:()=>[]},paused:Boolean,ownerSessionId:String,terminalRevision:Number,variant:{type:String,default:'main'},commRender:Function,commOpen:Function,continued:Boolean})
const emit=defineEmits(['height','details'])
// An expanded main agent/subagent exchange shows the communication itself (who, what, status), not tool output.
const comm=computed(()=>props.variant==='pinned'&&props.commRender&&props.line?.agentComm&&props.line.kind!=='error'?props.line.agentComm:null)
const idleHidden=ref(false)
const root=ref(null)
let sizeObserver, lastReportedHeight = -1
// Report Vue content height before paint, avoiding a second frame of
// virtual row measurement when an observation grows or shrinks.
function reportHeight(){const height=Math.ceil(root.value?.getBoundingClientRect().height||0);if(height!==lastReportedHeight){lastReportedHeight=height;emit('height',height)}}
onUpdated(() => { if (!bottomAnchored.value) reportHeight() })
onMounted(()=>{sizeObserver=new ResizeObserver(reportHeight);if(root.value)sizeObserver.observe(root.value);reportHeight()})
onBeforeUnmount(()=>sizeObserver?.disconnect())
const content=computed(()=>activityContent(props.line)),phase=computed(()=>activityPhase(props.line)),viewport=ref(null)
// Only the automatic preview follows output and hides when idle. An observation the user expanded is theirs:
// it opens at its start, never scrolls by itself and stays open until they collapse it.
const automatic=computed(()=>props.variant==='main')
// Reversed flex pins the bottom of this inert window natively (no synchronous scrollHeight
// after a Markdown append). Expanded, user-scrollable observations keep their normal order.
const bottomAnchored=computed(()=>automatic.value && content.value.mode==='markdown')
function followOutput(){if(viewport.value&&automatic.value&&!props.paused&&!bottomAnchored.value)viewport.value.scrollTop=viewport.value.scrollHeight;idle.changed();nextTick(idle.check)}
let frame=0,scrollGeneration=0
function cancel(){scrollGeneration++;cancelAnimationFrame(frame);frame=0}
const idle=createObservationIdle({
 atBottom:()=>{if(!automatic.value)return false;const el=viewport.value;return !!el && !props.paused && (bottomAnchored.value || el.scrollHeight-el.clientHeight-el.scrollTop<=2)},
 onHidden:value=>{idleHidden.value=value;nextTick(reportHeight)},
})
let contentObserver
onMounted(()=>{
 contentObserver=new MutationObserver(()=>{idle.changed();nextTick(idle.check)})
 if(viewport.value)contentObserver.observe(viewport.value,{childList:true,subtree:true,characterData:true})
 idle.check()
})
// What is actually shown, by value. Snapshots, re-projections and parent re-renders hand over new but equal
// objects (and a fresh images array); comparing identities made an idle-hidden preview reappear for nothing.
const listKey=list=>Array.isArray(list)?`${list.length}:${JSON.stringify(list.at(-1)??null)}`:''
const contentKey=computed(()=>{const c=content.value;if(c.file||c.terminal||c.search||c.mode==='butler')return c.key;return [c.mode,c.text??'',c.command??'',c.draft?1:0,c.mode==='plan'?JSON.stringify(c.items??null):'',listKey(c.entries),listKey(c.matches),listKey(c.results),listKey(c.tasks)].join('\u0000')})
const imagesKey=computed(()=>props.images.map(i=>i.imageId||i.previewUrl).join(','))
watch(()=>[props.line?.id,contentKey.value,phase.value,props.terminalRevision,imagesKey.value,props.paused].join('\u0001'),()=>{idle.changed();nextTick(idle.check)},{flush:'post'})
onBeforeUnmount(()=>{idle.dispose();contentObserver?.disconnect()})
watch(()=>[props.line?.id,contentKey.value,imagesKey.value,props.paused],async(values,old)=>{
 if(old&&values.every((value,i)=>value===old[i]))return
 cancel();if(!automatic.value)return
 const generation=scrollGeneration
 await nextTick();const el=viewport.value;if(generation!==scrollGeneration||!el||props.paused)return
 // A finished file result glides from its start through to the end, so each file header pins while its body passes.
 // A terminal step that arrives finished reads the same way, from its prompt down; live output follows the end.
 const c=content.value,fresh=!old||old[0]!==values[0]
 const glide=c.file||c.search?!c.pending&&!c.draft:c.terminal?fresh&&!c.live:false
 if(glide&&!matchMedia('(prefers-reduced-motion: reduce)').matches){const start=performance.now(),distance=Math.max(0,el.scrollHeight-el.clientHeight),duration=Math.min(3000,Math.max(1200,distance*1.6));el.scrollTop=0;const scroll=now=>{const t=Math.min(1,(now-start)/duration);el.scrollTop=(el.scrollHeight-el.clientHeight)*(t<.5?2*t*t:1-Math.pow(-2*t+2,2)/2);if(t<1)frame=requestAnimationFrame(scroll);else idle.check()};frame=requestAnimationFrame(scroll)}
 else if(content.value.mode!=='plan'&&!bottomAnchored.value)el.scrollTop=el.scrollHeight
 idle.check()
},{immediate:true})
onBeforeUnmount(cancel)
const transport = useSessionTransport()
</script>
<template><Transition name="observation-idle" @after-leave="reportHeight" @after-enter="reportHeight"><section ref="root" class="tool-observation" :class="[ 'is-'+variant, {'is-rich':content.mode==='plan'||content.search||images.length||comm,'is-comm':comm,'is-paused':paused,'is-idle':idleHidden}]" :inert="variant==='main'" :data-phase="phase" :aria-label="content.draft?'生成草稿':'活动内容'">
<div ref="viewport" class="tool-observation-viewport" :class="{'has-file':content.file||content.search,'has-terminal':content.terminal,'is-bottom-anchored':bottomAnchored}" :tabindex="variant==='pinned'?0:undefined" @scroll="idle.check" @load.capture="idle.changed" @observation-output="followOutput"><div :key="line?.id" class="observation-swap">
<AgentCommCard v-if="comm" :comm="comm" :live="line.live===true" :render="commRender" :open-agent="commOpen" :clamp="false" :has-detail="Boolean(line.toolUseId)" @detail="emit('details',line)"/>
<div v-else-if="content.mode==='thinking' && renderText" class="observation-thinking" v-html="renderText(line)"></div>
<CompactionMarkdown v-else-if="content.mode==='markdown' && renderMarkdown" :text="content.text" :render="renderMarkdown" :live-window="automatic"/>
<ActivityPlan v-else-if="content.mode==='plan'" :items="content.items"/>
<ButlerObservation v-else-if="content.mode==='butler'" :view="content"/>
<FileObservation v-else-if="content.file" :view="content" :input="line?.activity?.input"/>
<div v-else-if="content.mode==='entries'" class="observation-list"><div v-for="(entry,i) in content.entries" :key="i"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path v-if="entry.type==='directory'" d="M3 7V4h7l3 3h8v13H3z"/><path v-else d="M6 3h8l4 4v14H6zM14 3v5h4"/></svg><span>{{entry.name||entry.path}}</span></div></div>
<SearchObservation v-else-if="content.search" :view="content" :clamp="variant==='main'"/>
<div v-else-if="content.mode==='tasks'" class="observation-list"><div v-for="(task,i) in content.tasks" :key="i"><ToolActivityIcon name="subagent_run" :phase="task.status==='running'?'running':task.status==='failed'?'failed':task.status==='killed'?'interrupted':task.status==='pending'?'queued':'completed'" :paused="paused"/><span>{{task.description||task.name||task.task_id||task.agent_id}}</span></div></div>
<div v-else-if="images.length" class="observation-thumbnails"><figure v-for="(image,i) in images" :key="image.imageId||i"><img v-if="image.previewUrl" :src="transport.href(image.previewUrl)" :alt="image.label||'图片'"/><figcaption v-if="image.label">{{image.label}}</figcaption></figure></div>
<TerminalObservation v-else-if="content.terminal" :view="content" :continued="continued" :autoscroll="variant==='main'" :paused="paused"/>
<pre v-else-if="content.mode==='diff'" class="observation-diff" :class="{'is-draft':content.draft}"><span v-for="(text,i) in (content.text.trimEnd()?content.text.trimEnd().split('\n'):[])" :key="i" :class="text.startsWith('+')?'added':text.startsWith('-')?'removed':''">{{text}}</span></pre>
<ToolActivityIcon v-else-if="line?.toolName==='image_create' && !content.text" name="image_create" :phase="phase" :paused="paused"/>
<pre v-else>{{content.text.trimEnd()}}</pre>
</div></div></section></Transition></template>
<style>
.observation-idle-enter-active,.observation-idle-leave-active{transition:opacity .22s ease,max-height .3s ease,margin .3s ease,padding .3s ease;overflow:hidden;max-height:430px}
.observation-idle-enter-from,.observation-idle-leave-to{opacity:0;max-height:0!important;margin-top:0!important;margin-bottom:0!important;padding-top:0!important;padding-bottom:0!important;border-top-width:0!important;border-bottom-width:0!important}
@media(prefers-reduced-motion:reduce){.observation-idle-enter-active,.observation-idle-leave-active{transition:none}}
.tool-observation{margin:0 0 0 var(--activity-content-inset,30px);padding:6px 0 0;max-width:900px;min-width:0;color:var(--text);background:none;border:0}.tool-observation-viewport{height:auto;max-height:190px;padding:0;overflow:hidden;scrollbar-width:none;overscroll-behavior:contain;font:11px/18px Consolas,'Microsoft YaHei',monospace;opacity:.86}.tool-observation.is-main{pointer-events:none;user-select:none}.tool-observation.is-main .tool-observation-viewport{opacity:.68;mask-image:linear-gradient(to bottom,rgba(0,0,0,.3),#000 min(7px,20%),#000 max(calc(100% - 7px),80%),rgba(0,0,0,.25))}.tool-observation.is-pinned{width:fit-content;max-width:min(900px,calc(100% - var(--activity-content-inset,30px) + 9px));margin-left:calc(var(--activity-content-inset,30px) - 9px);margin-top:6px;padding:6px 8px;border:1px dashed color-mix(in srgb,currentColor 30%,transparent);border-radius:var(--appearance-radius, 4px)}.tool-observation.is-pinned .tool-observation-viewport{opacity:.9;mask-image:none;overflow:auto;outline-offset:2px}.tool-observation-viewport::-webkit-scrollbar{display:none}.tool-observation pre{font:inherit;margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.tool-observation.is-rich .tool-observation-viewport{height:auto;max-height:360px}.observation-thumbnails{display:flex;gap:10px;flex-wrap:wrap}.observation-thumbnails figure{margin:0;width:220px;flex-shrink:0;max-width:100%}.observation-thumbnails img{width:100%;height:132px;object-fit:contain;border:var(--appearance-border-width, 1px) solid color-mix(in srgb,currentColor 20%,transparent);border-radius:var(--appearance-radius, 5px);padding:4px}.observation-thumbnails figcaption{font:inherit;line-height:18px}.observation-diff span{display:block;min-height:18px}.observation-diff .added{color:var(--green);background:color-mix(in srgb,var(--green) 7%,transparent)}.observation-diff .removed{color:var(--red);background:color-mix(in srgb,var(--red) 6%,transparent)}.observation-diff.is-draft{opacity:.75}.observation-command{min-width:0}.command-running{height:2px;width:72px;background:linear-gradient(90deg,transparent,var(--purple),transparent);background-size:50% 100%;background-repeat:no-repeat;animation:command-flow 1.4s linear infinite;margin:4px 0 6px}.is-paused :not(.observation-swap){animation-play-state:paused!important}@keyframes command-flow{from{background-position:-100px 0}to{background-position:200px 0}}@media(prefers-reduced-motion:reduce){.command-running{animation:none!important}}@media(max-width:600px){.tool-observation.is-pinned{max-width:calc(100% - var(--activity-content-inset,30px) + 9px)}.tool-observation-viewport{max-height:170px}.tool-observation.is-rich .tool-observation-viewport{height:auto;max-height:300px}}
.tool-observation pre:empty{display:none}.observation-matches section:last-child,.observation-search a:last-child,.observation-search p:last-child,.activity-plan li:last-child>.activity-plan{margin-bottom:0}.observation-list>div{display:flex;gap:6px;align-items:center;min-height:22px}.observation-list svg{width:14px;height:14px;flex-shrink:0}.tool-observation .activity-icon{width:16px;height:16px;stroke-width:2.4}.tool-observation .observation-list .activity-icon{width:14px;height:14px}.observation-matches section{margin-bottom:8px}.observation-matches small{font-size:calc(10px * var(--appearance-ui-scale, 1));opacity:.6}.observation-search a{display:block;color:inherit;text-decoration:none;margin-bottom:8px}.observation-search p{margin:2px 0;opacity:.65}
.tool-observation .observation-thinking{font:inherit;color:inherit;overflow-wrap:anywhere}
.tool-observation.is-main .observation-swap{animation:observation-swap-in .26s cubic-bezier(.2,.8,.2,1) both}
/* Live preview: when idle the content dims instead of collapsing (the feed keeps its slot). */
.tool-observation.is-main .tool-observation-viewport{transition:opacity .5s ease}
.tool-observation.is-main.is-idle .tool-observation-viewport{opacity:.32}
@media(prefers-reduced-motion:reduce){.tool-observation.is-main .tool-observation-viewport{transition:none}}
@keyframes observation-swap-in{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){.tool-observation.is-main .observation-swap{animation:none}}
.tool-observation.is-main .tool-observation-viewport:is(.has-file,.has-terminal){mask-image:linear-gradient(to bottom,#000 max(calc(100% - 7px),80%),rgba(0,0,0,.25))}
.tool-observation .observation-thinking :is(h1,h2,h3,h4,h5,h6,p,strong,em,code,pre,blockquote,a,li){font:inherit;color:inherit;letter-spacing:normal;text-shadow:none}
.tool-observation .observation-thinking :is(h1,h2,h3,h4,h5,h6,p,pre,blockquote,ul,ol){margin:0 0 6px;padding-block:0}
.tool-observation .observation-thinking > :last-child{margin-bottom:0}
.tool-observation .observation-thinking :is(pre,code,blockquote){background:none;border:0;box-shadow:none}
</style>
