import styles from './visual-theme.css?raw'

// A sandboxed frame may still navigate itself. Only the fixed outer document
// can load a child, and its CSP restricts even child navigations to data URLs.
const head = (frames, scripts = "'unsafe-inline'") => `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; script-src ${scripts}; style-src 'unsafe-inline'; img-src data:; media-src data:; font-src data:; connect-src 'none'; worker-src 'none'; frame-src ${frames}">`

// Both URLs MUST stay data: each receives its own opaque origin, unrelated to
// the host and to the other frame. Keeping that intrinsic origin avoids a
// second sandbox-origin override that breaks Chromium's emulated viewport.
// Never substitute srcdoc, blob or a host URL with these sandbox flags.
export const visualSandbox = 'allow-scripts allow-same-origin'
const shell = `${head('data:')}<style>html,body,iframe{display:block;border:0;margin:0;width:100%;height:100%;overflow:hidden}</style></head>
<body><iframe sandbox="${visualSandbox}" referrerpolicy="no-referrer" title="图示内容"></iframe><script>
const view=document.querySelector('iframe');let loaded=false,theme,preview;
addEventListener('message',({source,data})=>{
  if(source===parent){
    if(data?.theme)theme=data.theme;
    if(typeof data?.preview==='string')preview=data.preview;
    if(typeof data?.content==='string'){
      loaded=false;preview=data.preview;
      view.src='data:text/html;charset=utf-8,'+encodeURIComponent(data.content);
    }else if(loaded)view.contentWindow.postMessage(data,'*');
  }else if(source===view.contentWindow){
    if(data?.ready && !loaded){loaded=true;view.contentWindow.postMessage({theme,preview},'*')}
    if(Number.isFinite(data?.height))parent.postMessage({height:data.height,wide:data.wide===true},'*');
  }
});
parent.postMessage({ready:true},'*');
</script></body></html>`
export const frameUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(shell)

// Executed only inside the preview's opaque origin. The model never supplies
// code to this script. The browser parses unfinished markup in an inert template.
function previewBridge() {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  function patch(parent, next) {
    let index = 0
    for (const node of Array.from(next.childNodes)) {
      const old = parent.childNodes[index++]
      if (old?.isEqualNode(node)) continue
      if (old?.nodeType === 1 && node.nodeType === 1 && old.cloneNode(false).isEqualNode(node.cloneNode(false))) {
        patch(old, node)
      } else {
        if (old) old.replaceWith(node)
        else parent.append(node)
        if (!reduce.matches && node.nodeType === 1 && !node.matches('style,defs,metadata')) {
          node.animate([{ opacity: 0, translate: '0 5px' }, { opacity: 1, translate: '0 0' }], { duration: 220, easing: 'ease-out' })
        }
      }
    }
    while (parent.childNodes.length > index) parent.lastChild.remove()
  }
  addEventListener('message', ({ source, data }) => {
    if (source !== window.parent || typeof data?.preview !== 'string') return
    const template = document.createElement('template')
    template.innerHTML = data.preview
    template.content.querySelectorAll('script,meta,link,base,iframe,object,embed').forEach(el => el.remove())
    patch(document.body, template.content)
  })
}

function documentBridge() {
  // RTC is not covered by connect-src in all webviews.
  for (const key of ['RTCPeerConnection','webkitRTCPeerConnection','RTCIceTransport','WebTransport']) Object.defineProperty(window, key, { value: undefined, configurable: false })
  const root = document.documentElement
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || !data?.theme) return
    const { mode, font, size, colors } = data.theme
    root.dataset.theme = mode
    root.style.colorScheme = mode
    root.style.fontFamily = font
    root.style.fontSize = size
    for (const [key, value] of Object.entries(colors)) root.style.setProperty('--' + key, value)
  })
  addEventListener('DOMContentLoaded', () => {
    const body = document.body
    let previous = -1, wide = false
    function measure() {
      const rect = body.getBoundingClientRect()
      const height = Math.ceil(Math.max(rect.height, body.scrollHeight) + rect.top + (parseFloat(getComputedStyle(body).marginBottom) || 0))
      const overflow = body.scrollWidth > root.clientWidth + 3
      if (height !== previous || overflow !== wide) {
        previous = height; wide = overflow
        parent.postMessage({ height, wide }, '*')
      }
    }
    new ResizeObserver(measure).observe(body)
    measure()
  })
  parent.postMessage({ ready: true }, '*')
}

export function visualDocument(source) {
  if (source === undefined) {
    // No inline handlers, script elements, or javascript: URLs during streaming.
    const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('')
    return `${head("'none'", "'nonce-" + nonce + "'")}<style>${styles}</style><script nonce="${nonce}">(${previewBridge})();(${documentBridge})();</script></head><body inert></body></html>`
  }
  return `${head("'none'")}<style>${styles}</style><script>(${documentBridge})();</script></head><body>${source.toWellFormed()}</body></html>`
}

export function visualTheme(element) {
  const css = getComputedStyle(element)
  const colors = Object.fromEntries(['accent', 'accent-soft', 'text', 'strong', 'muted', 'line', 'bg', 'surface']
    .map(key => [key, css.getPropertyValue('--chrome-' + key).trim()]))
  colors.radius = css.getPropertyValue('--appearance-radius').trim() || '7px'
  return { mode: document.documentElement.dataset.theme || 'light', font: css.fontFamily, size: css.fontSize, colors }
}
