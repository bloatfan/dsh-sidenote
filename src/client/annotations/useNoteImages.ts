import { useEffect, useRef, useState } from 'react'
import type { ClipboardEvent } from 'react'
import { imageFilesOf } from './noteImages.ts'

export type NoteImageNotice = 'added' | 'failed'

/**
 * 注解输入框的图片粘贴：图片交给宿主挂到当前消息的原生附件条，文本粘贴保持
 * 原样。成功/失败只做短暂的行内提示；图片本身不写进注解或 localStorage。
 */
export function useNoteImages(attach?: (files: readonly File[]) => boolean) {
  const [notice, setNotice] = useState<NoteImageNotice | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { if (timer.current !== undefined) clearTimeout(timer.current) }, [])
  const show = (next: NoteImageNotice): void => {
    setNotice(next)
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = setTimeout(() => setNotice(null), 2600)
  }
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = imageFilesOf(event.clipboardData)
    if (files.length === 0) return
    event.preventDefault()
    if (attach === undefined) { show('failed'); return }
    let attached = false
    try { attached = attach(files) } catch { attached = false }
    show(attached ? 'added' : 'failed')
  }
  return { notice, onPaste }
}
