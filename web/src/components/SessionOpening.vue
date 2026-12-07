<script setup>
// The loader over a session's transcript while it opens (see session-opening.mjs for when it shows).
// Cold: rings kindle from the center out, slow, with a faint halo. Hot: a quick diagonal sweep. Accent color only.
import { OPENING_LABELS } from '../session-opening.mjs'

defineProps({
  phase: String,
  kind: String,
  /** The previous session stays behind the loader: a soft panel tint keeps it readable. */
  backdrop: Boolean,
  /** A hot open turned cold. */
  shifting: Boolean,
})
// 3×3 dots; ring: distance from the center (0-2), diag: row + column (0-4).
const dots = [0, 1, 2].flatMap(row => [0, 1, 2].map(col => ({ cx: 8 + col * 10, cy: 8 + row * 10, ring: Math.abs(row - 1) + Math.abs(col - 1), diag: row + col })))
</script>

<template>
  <div
    class="session-opening"
    :class="{ 'is-visible': phase === 'shown' || phase === 'leaving', 'is-leaving': phase === 'leaving', 'is-shifting': shifting, 'has-backdrop': backdrop }"
    :data-kind="kind"
    role="status"
    aria-live="polite"
  >
    <div class="session-opening-mark" aria-hidden="true">
      <span class="session-opening-halo"></span>
      <svg class="session-opening-matrix" viewBox="0 0 36 36">
        <circle v-for="(dot, index) in dots" :key="index" :cx="dot.cx" :cy="dot.cy" r="2.1" :style="{ '--ring': dot.ring, '--diag': dot.diag }" />
      </svg>
    </div>
    <div class="session-opening-label">
      <span v-for="(text, key) in OPENING_LABELS" :key="key" :data-for="key" :aria-hidden="key !== kind || undefined">{{ text }}</span>
    </div>
  </div>
</template>

<style scoped>
.session-opening {
  --dot: var(--chrome-accent);
  --ease-out: cubic-bezier(.2, .7, .2, 1);
  --ease-in: cubic-bezier(.4, 0, 1, 1);
  --ease-inout: cubic-bezier(.45, 0, .55, 1);
  position: absolute; inset: 0; z-index: 3;
  display: grid; place-content: center; justify-items: center;
  /* Optical center slightly above the geometric one: the 80px group (44 mark + 16 gap + 20 label) rises about 3%. */
  padding-bottom: 3%;
  pointer-events: none;
  visibility: hidden; opacity: 0;
}
.session-opening.is-visible { visibility: visible; opacity: 1; transition: opacity .2s var(--ease-out); }
.session-opening.has-backdrop::before {
  content: ''; position: absolute; left: 50%; top: 47%; width: 340px; height: 220px; margin: -110px 0 0 -170px;
  /* The app sets gradients through --neo-surface-image (neo-brutalist-soft.css); closest-side keeps them round. */
  --neo-surface-image: radial-gradient(closest-side, color-mix(in srgb, var(--appearance-surface, var(--chrome-surface)) 88%, transparent), color-mix(in srgb, var(--appearance-surface, var(--chrome-surface)) 60%, transparent) 55%, transparent);
}

.session-opening-mark { position: relative; width: 44px; height: 44px; display: grid; place-items: center; }
.session-opening-matrix { grid-area: 1 / 1; width: 44px; height: 44px; overflow: visible; }

/* Cold only: a faint accent halo breathing with the dots. */
.session-opening-halo {
  position: absolute; left: 50%; top: 50%; width: 120px; height: 120px; margin: -60px 0 0 -60px;
  --neo-surface-image: radial-gradient(closest-side, color-mix(in srgb, var(--chrome-accent) 13%, transparent), color-mix(in srgb, var(--chrome-accent) 4%, transparent) 60%, transparent);
  opacity: 0; transform: scale(.8);
  transition: opacity .6s var(--ease-out), transform .6s var(--ease-out);
}
.session-opening[data-kind='cold'].is-visible .session-opening-halo {
  opacity: 1; transform: scale(1);
  animation: opening-halo 2.4s var(--ease-inout) infinite;
}
@keyframes opening-halo { 0%, 100% { transform: scale(.9); opacity: .7; } 32% { transform: scale(1.04); opacity: 1; } }

.session-opening-matrix circle {
  fill: var(--dot); opacity: .16;
  transform-box: fill-box; transform-origin: center;
}
/* Cold: kindles ring by ring from the center, one breath per 2.4s. */
.session-opening[data-kind='cold'].is-visible .session-opening-matrix circle {
  animation: opening-kindle 2.4s var(--ease-inout) infinite;
  animation-delay: calc(var(--ring) * 190ms);
}
@keyframes opening-kindle {
  0%, 100% { opacity: .16; transform: scale(.82); }
  30% { opacity: 1; transform: scale(1.14); }
  62% { opacity: .42; transform: scale(1); }
}
/* Hot: a quick diagonal sweep, one beat per 0.84s, no halo. */
.session-opening[data-kind='hot'].is-visible .session-opening-matrix circle {
  animation: opening-flick .84s cubic-bezier(.3, 0, .2, 1) infinite;
  animation-delay: calc(var(--diag) * 55ms);
}
@keyframes opening-flick {
  0%, 100% { opacity: .18; transform: scale(.92); }
  20% { opacity: 1; transform: scale(1.06); }
  46% { opacity: .3; transform: scale(1); }
}

.session-opening-label {
  display: grid; margin-top: 16px;
  font-size: 14px; font-weight: 500; line-height: 20px; color: var(--chrome-muted);
  letter-spacing: .12em; white-space: nowrap;
}
/* Both labels share one cell and cross-fade; padding-left balances the trailing letter-spacing. */
.session-opening-label > span { grid-area: 1 / 1; padding-left: .12em; text-align: center; transition: opacity .28s var(--ease-out), transform .28s var(--ease-out); }
.session-opening[data-kind='cold'] [data-for='hot'],
.session-opening[data-kind='hot'] [data-for='cold'] { opacity: 0; transform: translateY(-3px); }

.session-opening.is-visible .session-opening-mark { animation: opening-mark-in .42s var(--ease-out) both; }
.session-opening.is-visible .session-opening-label { animation: opening-text-in .42s .07s var(--ease-out) both; }
.session-opening[data-kind='hot'].is-visible .session-opening-mark { animation-duration: .18s; }
.session-opening[data-kind='hot'].is-visible .session-opening-label { animation-duration: .18s; animation-delay: 0s; }
@keyframes opening-mark-in { from { opacity: 0; transform: scale(.86); } }
@keyframes opening-text-in { from { opacity: 0; transform: translateY(4px); } }
.session-opening.is-shifting .session-opening-mark { animation: opening-shift .4s var(--ease-out); }
@keyframes opening-shift { 0% { opacity: 1; } 35% { opacity: .55; transform: scale(.94); } 100% { opacity: 1; transform: none; } }

.session-opening.is-leaving {
  opacity: 0; transform: scale(.975);
  transition: opacity .22s var(--ease-in) .12s, transform .26s var(--ease-in) .12s;
}
/* Cold: ignition completes (all dots lit, halo brightens), then the group gathers and fades. */
.session-opening[data-kind='cold'].is-leaving .session-opening-matrix circle { animation: opening-ignite .2s var(--ease-out) forwards; }
.session-opening[data-kind='cold'].is-leaving .session-opening-halo { animation: none; opacity: 1; transform: scale(1.08); transition-duration: .2s; }
@keyframes opening-ignite { to { opacity: 1; transform: scale(1.16); } }
/* Hot: rises and fades, no finale. */
.session-opening[data-kind='hot'].is-leaving { transform: translateY(-3px); transition: opacity .15s var(--ease-in), transform .15s var(--ease-in); }

/* Reduced motion: no loops, movement or scaling, only short fades; still the accent color, told apart by a still shape.
   Cold = brightest at the center, fading outward; hot = fading along the diagonal. */
@media (prefers-reduced-motion: reduce) {
  .session-opening, .session-opening * { animation: none !important; }
  .session-opening.is-visible { transition: opacity .14s linear; }
  .session-opening.is-leaving { transform: none; transition: opacity .14s linear; }
  .session-opening-label > span { transform: none !important; transition: opacity .14s linear; }
  .session-opening[data-kind='cold'] .session-opening-matrix circle { opacity: calc(.95 - var(--ring) * .32); transform: none; }
  .session-opening[data-kind='hot'] .session-opening-matrix circle { opacity: calc(.95 - var(--diag) * .17); transform: none; }
  .session-opening[data-kind='cold'].is-visible .session-opening-halo { opacity: .8; transform: none; }
}
</style>

<style>
/* The transcript behind the loader: a kept session steps back; the arriving one waits, then its rows enter. */
.transcript.is-opening-dimmed { opacity: .24; filter: saturate(.5); transition: opacity .3s ease, filter .3s ease; }
.transcript.is-opening-hidden { opacity: 0; transition: opacity .14s cubic-bezier(.4, 0, 1, 1); }
.transcript.is-entering .virtual-message-row > * { animation: session-row-in .34s cubic-bezier(.2, .7, .2, 1) both; animation-delay: calc(min(var(--enter-i, 0), 12) * 38ms); }
@keyframes session-row-in { from { opacity: 0; translate: 0 6px; } }
@media (prefers-reduced-motion: reduce) {
  .transcript.is-opening-dimmed, .transcript.is-opening-hidden { transition: none; }
  .transcript.is-entering .virtual-message-row > * { animation: session-row-fade .16s linear both; animation-delay: 0s; }
  @keyframes session-row-fade { from { opacity: 0; } }
}
</style>
