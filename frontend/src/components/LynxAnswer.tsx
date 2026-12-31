import { createRef, PureComponent, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { writeClipboardText } from '../platform/services'
import type { LynxItem, LynxSource } from '../types/runs'
import { safeExternalUrl } from '../lib/externalLinks'
import { ExternalAnchor } from './ExternalAnchor'

// Answers can link out, but cannot navigate the app or address local services.
function answerUrl(value: string) {
  const safe = safeExternalUrl(value)
  if (!safe || !/^https?:\/\/[^/\\]/i.test(value)) return ''
  const host = new URL(safe).hostname.replace(/\.$/, '')
  if (!host.includes('.') || /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/.test(host)) return ''
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return ''
  }
  return safe
}

const components: Components = {
  img: ({ alt }) => alt ?? null,
  a: ({ href, children }) => href
    ? <ExternalAnchor href={href} target="_blank" rel="noopener noreferrer">{children}</ExternalAnchor>
    : <span>{children}</span>,
  table: ({ children }) => <div className="lynx-table"><table>{children}</table></div>,
}

type SelectionSnapshot = { start: number, text: string, backwards: boolean }

function textPoint(root: Node, offset: number) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent!.length
    if (offset <= length) return { node, offset }
    offset -= length
  }
}

// Updating a text node can collapse its selection before layout effects run.
// Snapshot rendered offsets before React commits, even if Markdown changes nodes.
export class LynxAnswer extends PureComponent<{ text: string }, unknown, SelectionSnapshot | null> {
  private root = createRef<HTMLDivElement>()

  getSnapshotBeforeUpdate() {
    const selection = window.getSelection()
    const root = this.root.current
    if (!selection || selection.isCollapsed || !root ||
      !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null
    const range = selection.getRangeAt(0)
    const prefix = document.createRange()
    prefix.selectNodeContents(root)
    prefix.setEnd(range.startContainer, range.startOffset)
    return {
      start: prefix.toString().length, text: range.toString(),
      backwards: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset,
    }
  }

  componentDidUpdate(_: unknown, __: unknown, snapshot?: SelectionSnapshot | null) {
    const root = this.root.current
    if (!root || !snapshot?.text) return
    const { start, text, backwards } = snapshot
    if (!root.textContent.startsWith(text, start)) return
    const first = textPoint(root, start)
    const last = textPoint(root, start + text.length)
    if (!first || !last) return
    const [anchor, focus] = backwards ? [last, first] : [first, last]
    window.getSelection()?.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset)
  }

  render() {
    return <div className="lynx-answer" ref={this.root}>
      <Markdown remarkPlugins={[remarkGfm]} skipHtml
        urlTransform={answerUrl} components={components}>{this.props.text}</Markdown>
    </div>
  }
}

export function AnswerActions({ text, sources, inspect, status, action }: {
  action?: React.ReactNode
  text: string
  sources: LynxSource[]
  inspect: (item: LynxItem) => void
  status?: string
}) {
  const [copy, setCopy] = useState('')
  async function copyAnswer() {
    try {
      await writeClipboardText(text)
      setCopy('Copied')
    } catch {
      setCopy('Copy failed')
    }
  }
  return <div className="lynx-answer-actions">
    {sources.length > 0 && <details>
      <summary>Sources consulted</summary>
      <ul>{sources.map(({ label, ...item }) =>
        <li key={JSON.stringify(item)}><button onClick={() => inspect(item)}><bdi>{label}</bdi></button></li>)}</ul>
      {status && <span role="status">{status}</span>}
    </details>}
    {action}
    <button aria-label="Copy answer" onClick={() => void copyAnswer()}>Copy</button>
    {copy && <span role="status">{copy}</span>}
  </div>
}
