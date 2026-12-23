type Closer = () => void
const stack: Closer[] = []
let popping = false
let scheduled = false

function depth() {
  const value = history.state?.autobillOverlay
  return typeof value === 'number' ? value : 0
}

// Batch nested dialogs that unmount together, including React StrictMode's
// setup/cleanup cycle. Wait for history.go to finish before pushing again.
function reconcile() {
  if (scheduled || popping) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    if (popping) return
    if (depth() > stack.length) {
      popping = true
      history.go(stack.length - depth())
      return
    }
    for (let i = depth(); i < stack.length; i++) history.pushState({ autobillOverlay: i + 1 }, '')
    if (!stack.length) window.removeEventListener('popstate', onPop)
  })
}

function onPop() {
  if (!popping) {
    const target = depth()
    while (stack.length > target) stack.pop()?.()
  }
  popping = false
  reconcile()
}

export function registerOverlayBack(close: Closer): () => void {
  if (!stack.length && !popping && depth()) history.replaceState(null, '')
  stack.push(close)
  window.addEventListener('popstate', onPop)
  reconcile()
  return () => {
    const index = stack.lastIndexOf(close)
    if (index === -1) return
    stack.splice(index, 1)
    reconcile()
  }
}
