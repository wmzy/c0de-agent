import '@testing-library/jest-dom/vitest'

if (typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover !== 'function') {
  const dispatchToggle = (el: HTMLElement, newState: 'open' | 'closed') => {
    const ev = new Event('toggle')
    Object.defineProperty(ev, 'newState', { value: newState })
    el.dispatchEvent(ev)
  }
  HTMLElement.prototype.showPopover = function (this: HTMLElement) {
    if (!this.hasAttribute('popover')) this.setAttribute('popover', 'auto')
    this.removeAttribute('hidden')
    dispatchToggle(this, 'open')
  }
  HTMLElement.prototype.hidePopover = function (this: HTMLElement) {
    this.setAttribute('hidden', '')
    dispatchToggle(this, 'closed')
  }
  HTMLElement.prototype.togglePopover = function (this: HTMLElement, force?: boolean) {
    const open = force ?? this.hasAttribute('hidden')
    if (open) this.showPopover()
    else this.hidePopover()
    return open
  }
}
