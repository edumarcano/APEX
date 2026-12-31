export function fileType(filename: string) {
  if (/\.(png|jpe?g)$/i.test(filename)) return 'image'
  if (/\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp)$/i.test(filename)) return 'external'
  return 'text'
}

export function fileProblemMessage(error: unknown) {
  if (error === 'oversized')
    return 'Use text up to 512 KiB or an image up to 16 MiB, 20 megapixels and 8192 pixels per side.'
  if (error === 'unsupported') return 'Choose a supported document or a valid PNG or JPEG on a local drive.'
  if (error === 'busy') return 'Another file is opening. Try again in a moment.'
  if (error === 'association') return 'Choose a default Windows app for this file type and try again.'
  if (error === 'missing') return 'File unavailable. Relink it in Projects under Sources.'
}
