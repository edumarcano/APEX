import { memo, useEffect, useRef, useState } from 'react'
import { ImagePlus } from 'lucide-react'
import type { WorkspaceProject } from './types'
import type { WorkspaceClient } from './workspaceData'

async function pixels(file: File) {
  if (file.size > 5 * 1024 * 1024) throw new Error()
  const bytes = new DataView(await file.slice(0, 24).arrayBuffer())
  if (
    bytes.getUint32(0) !== 0x89504e47 ||
    bytes.getUint32(4) !== 0x0d0a1a0a ||
    bytes.getUint32(8) !== 13 ||
    bytes.getUint32(12) !== 0x49484452 ||
    !bytes.getUint32(16) || !bytes.getUint32(20) ||
    Math.max(bytes.getUint32(16), bytes.getUint32(20)) > 4096
  )
    throw new Error()
  const image = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 64
    const ctx = canvas.getContext('2d')!
    const scale = 64 / Math.max(image.width, image.height)
    const w = image.width * scale,
      h = image.height * scale
    ctx.drawImage(image, (64 - w) / 2, (64 - h) / 2, w, h)
    return Array.from(ctx.getImageData(0, 0, 64, 64).data, (byte) => byte.toString(16).padStart(2, '0')).join(
      '',
    )
  } finally {
    image.close()
  }
}

export const Logo = memo(function Logo({ value }: { value: string }) {
  return (
    <canvas
      className="project-logo"
      aria-hidden="true"
      width="64"
      height="64"
      ref={(canvas) => {
        const ctx = canvas?.getContext('2d')
        if (!ctx) return
        const img = ctx.createImageData(64, 64)
        for (let i = 0; i < img.data.length; i++) img.data[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16)
        ctx.putImageData(img, 0, 0)
      }}
    />
  )
})

export function ProjectLogo({ project, client }: { project: WorkspaceProject; client: WorkspaceClient }) {
  if (!project.has_logo) return null
  return <VisibleLogo key={project.id + ':' + project.revision} id={project.id} client={client} />
}

function VisibleLogo({ id, client }: { id: string; client: WorkspaceClient }) {
  const slot = useRef<HTMLSpanElement>(null)
  const [value, setValue] = useState<string | null>()
  useEffect(() => {
    const controller = new AbortController()
    const load = () => {
      void client.logo(id, controller.signal).then(
        (data) => { if (!controller.signal.aborted) setValue(data) },
        () => { if (!controller.signal.aborted) setValue(null) },
      )
    }
    // The project picker stays mounted while closed. Only read rows that enter view.
    if (typeof IntersectionObserver === 'undefined') {
      load()
      return () => controller.abort()
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      load()
    })
    observer.observe(slot.current!)
    return () => {
      observer.disconnect()
      controller.abort()
    }
  }, [id, client])
  if (value === null) return null
  return <span ref={slot} className="project-logo" aria-hidden="true">{value && <Logo value={value} />}</span>
}

export function LogoPicker({ value, change, busy, error, archived }: {
  value?: string | null
  change: (value: string | null) => void
  busy: (pending: boolean) => void
  error: (message: string) => void
  archived?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <section className="catalog-row logo-picker">
      {value ? <Logo value={value} /> : <ImagePlus />}Project logo
      {!archived && <>
        <input ref={input} hidden aria-label="Project logo PNG" type="file" accept="image/png"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file) return
            busy(true)
            error('')
            try {
              change(await pixels(file))
            } catch {
              error('Choose a PNG up to 5 MB and 4096 pixels per side.')
            } finally {
              busy(false)
            }
          }}
        />
        <button type="button" disabled={value === undefined} onClick={() => input.current?.click()}>
          {value ? 'Replace' : 'Add PNG'}
        </button>
        {value && <button type="button" onClick={() => change(null)}>Remove</button>}
      </>}
    </section>
  )
}
