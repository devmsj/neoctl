import { isDesktop } from './local-resources.mjs';

// Physical webview coordinates -> CSS viewport coordinates, including DPI and page zoom.
export function dropHitsTarget(position, target, scope = globalThis.window) {
  const scale = Number(scope?.devicePixelRatio) || 1;
  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || scale <= 0 || !target) return false;
  const x = position.x / scale, y = position.y / scale;
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) return false;
  // Do not drop through dialogs or overlays covering the target.
  const hit = scope.document.elementFromPoint(x, y);
  return !!hit && target.contains(hit);
}

// The native side holds one channel per window, while a page can show several sessions side by side.
// One hub per page owns that channel and hands each event to the receiver under the pointer only.
const hubs = new WeakMap();

function createHub(scope, core, onClosed) {
  const receivers = new Set();
  const pending = new Set();
  let closed = false;
  const channel = new core.Channel();
  channel.onmessage = async (event) => {
    if (closed) return;
    let hit;
    if (event.type !== 'leave') for (const receiver of receivers) {
      if (dropHitsTarget(event.position, receiver.getTarget(), scope)) { hit = receiver; break; }
    }
    for (const receiver of receivers) receiver.onHover(event.type === 'over' && receiver === hit);
    if (event.type !== 'drop' || !hit || pending.has(event.id)) return;
    if (event.error) { hit.onError(new Error(event.error)); return; }
    pending.add(event.id);
    try {
      const files = await core.invoke('plugin:local-resources|take_file_drop', { id: event.id });
      if (!hit.disposed && files.length) await hit.onFiles(files);
    } catch (error) {
      if (!hit.disposed) hit.onError(error);
    } finally {
      pending.delete(event.id);
    }
  };
  const registration = Promise.resolve().then(() => core.invoke('plugin:local-resources|watch_file_drops', { channel }));
  registration.catch(() => {
    if (!closed) [...receivers][0]?.onError(new Error('拖拽不可用，请更新桌面端后重试'));
  });
  return {
    add(receiver) { receivers.add(receiver); },
    remove(receiver) {
      receivers.delete(receiver);
      if (receivers.size || closed) return;
      closed = true;
      channel.onmessage = () => {};
      onClosed();
      registration.then(() => core.invoke('plugin:local-resources|unwatch_file_drops', { channelId: channel.id })).catch(() => {});
    },
  };
}

// Optional, generic desktop transport; no business-plugin or upload dependencies.
// Each view registers its own target; returns synchronous cleanup even while native registration is pending.
export function connectDesktopFileDrops({ getTarget, onHover, onFiles, onError, scope = globalThis.window }) {
  if (!isDesktop(scope)) return () => {};
  const core = scope.__TAURI__.core;
  if (typeof core.Channel !== 'function') {
    onError(new Error('请更新桌面端后重试'));
    return () => {};
  }
  let hub = hubs.get(scope);
  if (!hub) {
    hub = createHub(scope, core, () => { if (hubs.get(scope) === hub) hubs.delete(scope); });
    hubs.set(scope, hub);
  }
  const owner = hub;
  const receiver = { getTarget, onHover, onFiles, onError, disposed: false };
  owner.add(receiver);
  return () => {
    if (receiver.disposed) return;
    receiver.disposed = true;
    onHover(false);
    owner.remove(receiver);
  };
}
