import { icon, type IconName } from './icons'

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  return node
}

export function btn(label: string, className?: string): HTMLButtonElement {
  const b = el('button', className ?? 'btn')
  b.type = 'button'
  b.textContent = label
  b.dataset.ngBtn = '1'
  return b
}

export function clear(node: HTMLElement) {
  while (node.firstChild) node.removeChild(node.firstChild)
}

export function hr(): HTMLDivElement {
  return el('div', 'ng-hr')
}

export function kv(k: string, v: string, mono = false, extraClass?: string, iconName?: IconName): HTMLDivElement {
  const box = el('div', 'kv' + (extraClass ? ` ${extraClass}` : ''))
  const kk = el('div', 'k')
  if (iconName) {
    const ic = el('span', 'kv-icon')
    ic.innerHTML = icon(iconName, 12)
    kk.appendChild(ic)
  }
  kk.appendChild(document.createTextNode(k))
  const vv = el('div', 'v' + (mono ? ' mono' : ''))
  vv.textContent = v
  box.append(kk, vv)
  return box
}
