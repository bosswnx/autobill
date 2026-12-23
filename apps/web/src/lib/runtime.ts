export function initOverlayScroll(): void {
  let timer = 0
  const root = document.documentElement
  const hide = () => root.classList.remove('is-scrolling')
  const onScroll = () => {
    root.classList.add('is-scrolling')
    window.clearTimeout(timer)
    timer = window.setTimeout(hide, 800)
  }
  window.addEventListener('scroll', onScroll, { passive: true })
}
