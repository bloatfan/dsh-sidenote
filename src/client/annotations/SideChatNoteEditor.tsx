/**
 * 「Ask in side chat」的注解编辑器（新建态同构：输入框 + ✓，允许空注解）。
 * 放在 annotations/ 共享层：聊天划选（annotate/overlay）与文件摘录
 * （documents/）都从这里引用，避免 feature 之间互引。
 * bridge 失败时不关编辑器、给出内联错误——用户写好的注解不丢。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { IconCheckOutline16 } from '../host/icons.ts'
import { t } from '../locales.ts'
import { useLocaleTick } from '../locale-tick.ts'
import { popoverLeft, popoverTop, popoverWidth, useAutoGrowingNote, type Bounds } from './editor.tsx'
import { saveNoteOnShortcut } from './noteKeys.ts'
import css from '../annotate/annotate.module.css'

export function SideChatNoteEditor(props: {
  x: number
  y: number
  targetTitle?: string
  bounds?: Bounds
  skipNote?: boolean
  onSave: (note: string) => boolean | Promise<boolean>
  onCancel: () => void
}): ReactNode {
  useLocaleTick()
  const [note, setNote] = useState('')
  const [showNote, setShowNote] = useState(!props.skipNote)
  const noteInputRef = useAutoGrowingNote(note)
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const latest = useRef({ note, onSave: props.onSave, onCancel: props.onCancel })
  latest.current = { note, onSave: props.onSave, onCancel: props.onCancel }
  const saved = useRef(false)
  const failedRef = useRef(false)
  const cancelled = useRef(false)
  useEffect(() => { cancelled.current = false; return () => { cancelled.current = true } }, [])
  const save = (outside = false): void => {
    if (saved.current || cancelled.current || (outside && failedRef.current)) return
    // Lock before the bridge runs: focusing its composer must not submit twice.
    saved.current = true
    const finish = (ok: boolean): void => {
      if (cancelled.current) return
      saved.current = ok
      failedRef.current = !ok
      if (!ok) setShowNote(true)
      setFailed(!ok)
      setPending(false)
    }
    try {
      const result = latest.current.onSave(latest.current.note)
      if (typeof result === 'boolean') finish(result)
      else { setPending(true); void result.then(finish, () => { finish(false) }) }
    } catch { finish(false) }
  }
  const saveRef = useRef(save)
  saveRef.current = save
  useEffect(() => {
    if (props.skipNote) saveRef.current()
  }, [props.skipNote])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        cancelled.current = true
        latest.current.onCancel()
      }
    }
    const onMouseDown = (event: MouseEvent): void => {
      const root = rootRef.current
      if (root === null || !(event.target instanceof Node)) return
      if (root.contains(event.target)) return
      if (event.target instanceof Element && event.target.closest('[data-dsh-sidenote]') !== null) return
      saveRef.current(true)
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('mousedown', onMouseDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('mousedown', onMouseDown, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const width = popoverWidth(320, props.bounds)
  const left = popoverLeft(props.x, width, props.bounds)
  const top = popoverTop(props.y, 120, props.bounds)

  return (
    <div ref={rootRef} className={css.editorAsk} style={{ left, top, width, maxHeight: (props.bounds?.bottom ?? window.innerHeight) - top - 8, overflowY: 'auto' }}>
      {props.targetTitle !== undefined && props.targetTitle !== '' && (
        <div className={css.editorTarget}>{t('sendToTarget', { title: props.targetTitle })}</div>
      )}
      {showNote && (
        <div className={css.editorAskRow}>
          <textarea
            ref={noteInputRef}
            rows={1}
            className={css.editorInput}
            value={note}
            placeholder={t('sideNotePlaceholder')}
            aria-label={t('sideNoteAria')}
            autoFocus
            disabled={pending}
            onChange={(event) => {
              setNote(event.target.value)
              failedRef.current = false
              setFailed(false)
            }}
            onKeyDown={(event) => saveNoteOnShortcut(event, save)}
          />
          <button
            type="button"
            className={css.confirmButton}
            title={t('confirmTitle')}
            aria-label={t('confirmAskAria')}
            onClick={() => { save() }}
            disabled={pending}
          >
            <IconCheckOutline16 size={14} />
          </button>
        </div>
      )}
      {failed && <div className={css.editorError}>{t('openSideFailed')}</div>}
      {pending && <div className={css.editorTarget} role="status">{t('sideTargetWaiting')}</div>}
    </div>
  )
}
