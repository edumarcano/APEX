import { ImageViewer } from './ImageViewer'
import ReactMarkdown from 'react-markdown'

import type { DesktopFilePreview } from '../platform/contracts'

export default function ProjectFileContent({ preview }: { preview: DesktopFilePreview }) {
  if (preview.format === 'image') return <ImageViewer data={preview.text} title="Image preview" />
  if (preview.format === 'text') return <pre>{preview.text}</pre>

  return <div className="prose prose-invert prose-sm max-w-none">
    <ReactMarkdown skipHtml components={{
      a: ({ children }) => <span>{children}</span>,
      img: ({ alt }) => <span>{alt ? `Image omitted: ${alt}` : 'Image omitted.'}</span>,
    }}>{preview.text}</ReactMarkdown>
  </div>
}
