import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import type { Context } from '../host/contracts.ts'
import { excerptSource } from '../host/documents.ts'
import { currentSessionIdOf } from '../host/currentSession.ts'
import { focusSideComposer, quoteClipOf } from '../host/dom.ts'
import { probeInput } from '../host/input.ts'
import { hostDiagnostics } from '../host/probes.ts'
import type { AnnotationStore } from '../annotations/model.ts'
import { SelectionToolbarFrame } from '../annotations/SelectionToolbarFrame.tsx'
import { AnnotationBoundary } from '../annotations/boundary.tsx'
import { useLocaleTick } from '../locale-tick.ts'
import { t } from '../locales.ts'
import { captureDocumentSelection, type DocumentSelection } from './selection.ts'
import { AnnotationEditor } from '../annotations/editor.tsx'
import { SideChatNoteEditor } from '../annotations/SideChatNoteEditor.tsx'
import { sideChatBridge, type SideChatBridge } from '../bridge.ts'
import { attachImagesToInput } from '../host/attachments.ts'
import type { SidenotePreferences } from '../preferences.ts'
import css from '../annotations/selection.module.css'

/** 「Ask in side chat」的投递草稿：摘录先留在本地，等目标侧聊真实就绪后
 *  再作为文档引用写入该侧聊；正文保持干净。 */
interface DocumentSideDraft {
  readonly selection: DocumentSelection
  readonly x: number
  readonly y: number
  /** 目标侧边聊天 Tab 标题（编辑器上标明「发送至：侧边 N」）。 */
  readonly targetTitle?: string
  readonly bounds: { left: number; top: number; right: number; bottom: number }
  readonly target: ReturnType<SideChatBridge['captureTarget']> | undefined
  readonly skipNote: boolean
  readonly abort: AbortController
}

/** 导出供单测直接挂载（tests/document-ask.spec.tsx）。 */
export function DocumentSelectionToolbar({ ctx, store, preferences }: { ctx: Context; store: AnnotationStore; preferences: SidenotePreferences }) {
  useLocaleTick()
  const preference = useSyncExternalStore(preferences.subscribe, preferences.getSnapshot)
  const [selection, setSelection] = useState<DocumentSelection | null>(null)
  const [editor, setEditor] = useState<{
    annotationId: number
    x: number
    y: number
    bounds: { left: number; top: number; right: number; bottom: number }
  } | null>(null)
  const [sideDraft, setSideDraft] = useState<DocumentSideDraft | null>(null)
  // Pin the existing destination to this selection, including while switching tabs.
  const target = useMemo(() => selection && sideChatBridge.current?.captureTarget(selection.sessionId), [selection])
  const transfer = useRef<AbortController>()
  useEffect(() => () => transfer.current?.abort(), [])
  const [notice, setNotice] = useState('')
  const diagnostics = hostDiagnostics(ctx)
  const capabilities = useSyncExternalStore(diagnostics.subscribe, diagnostics.getSnapshot)
  useEffect(() => {
    let captured: DocumentSelection | null = null
    const capture = () => {
      const next = captureDocumentSelection(currentSessionIdOf(ctx))
      captured = next
      setSelection(previous => previous?.body === next?.body && previous?.address === next?.address
        && previous?.sessionId === next?.sessionId && previous?.text === next?.text
        && previous?.range.startContainer === next?.range.startContainer && previous?.range.startOffset === next?.range.startOffset
        && previous?.range.endContainer === next?.range.endContainer && previous?.range.endOffset === next?.range.endOffset ? previous : next)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && captureDocumentSelection(currentSessionIdOf(ctx))) { window.getSelection()?.removeAllRanges(); setSelection(null) } }
    // Main-chat streaming must not repeatedly scan a selected, unchanged document.
    const observer = new MutationObserver(records => {
      if (captured && (!captured.body.isConnected || captured.sessionId !== currentSessionIdOf(ctx)
        || records.some(record => captured!.view.contains(record.target) || record.target.contains(captured!.view)))) capture()
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-textpreview-url', 'data-document-preview', 'data-sidebar-right-session', 'hidden'] })
    document.addEventListener('selectionchange', capture)
    document.addEventListener('mouseup', capture)
    document.addEventListener('keyup', capture)
    document.addEventListener('keydown', escape)
    return () => {
      observer.disconnect()
      document.removeEventListener('selectionchange', capture); document.removeEventListener('mouseup', capture)
      document.removeEventListener('keyup', capture); document.removeEventListener('keydown', escape)
    }
  }, [ctx])
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 1600); return () => clearTimeout(timer) }, [notice])
  const dockReady = capabilities.capabilities.some(capability => capability.id === 'dock' && capability.state === 'available')
  const inputReady = (sessionId: string) => sessionId !== '' && probeInput(ctx, sessionId).state === 'available'
  const currentSessionId = selection?.sessionId ?? ''
  const ownerSessionId = selection?.source.sessionId ?? ''
  // 文件属于当前（在屏）会话时，「Add to conversation」就是主对话引用，不再重复
  // 显示「Add to main conversation」；文件由侧聊打开时，两个 Add 分别发往主对话
  // 与该侧聊，Ask 始终新建一条侧聊。
  const ownedByCurrent = selection !== null && ownerSessionId === currentSessionId
  const conversationTarget = ownerSessionId !== '' ? ownerSessionId : currentSessionId
  const addMainAvailable = selection !== null && dockReady && inputReady(currentSessionId)
  const addConversationAvailable = selection !== null && dockReady && inputReady(conversationTarget)
  const sameSelection = (current: DocumentSelection | null): current is DocumentSelection => selection !== null && current !== null
    && current.sessionId === selection.sessionId && current.body === selection.body
    && current.address === selection.address && current.text === selection.text
  const excerptDocument = (current: DocumentSelection) => excerptSource(current.source,
    ctx.sessions.list.getSnapshot().byId?.[current.source.sessionId]?.cwd)
  const addToMain = () => {
    // Re-read after the click: navigation, session changes and PDF rerenders end an old selection.
    const current = captureDocumentSelection(currentSessionIdOf(ctx))
    if (!sameSelection(current) || !addMainAvailable) { setSelection(null); return }
    store.add({ sessionId: current.sessionId, text: current.text, document: excerptDocument(current), note: '' })
    window.getSelection()?.removeAllRanges()
    setSelection(null); setNotice(t('documentAdded'))
  }
  // 「Add to conversation」：同日文摘录先入 store，再用共享编辑器补注解；
  // 备注随后随摘录一起发送（见 format.ts 的 documentNotesOf）。文件由侧聊
  // 打开时，摘录进入该侧聊的「文档引用」标签。
  const annotate = () => {
    const current = captureDocumentSelection(currentSessionIdOf(ctx))
    if (!sameSelection(current) || !addConversationAvailable) { setSelection(null); return }
    const target = current.source.sessionId !== '' ? current.source.sessionId : current.sessionId
    const rect = current.range.getBoundingClientRect()
    const annotation = store.add({ sessionId: target, text: current.text, document: excerptDocument(current), note: '' })
    // 编辑器落在选区下方、与选区左缘对齐：文件正文多从顶部开始，沿用聊天
    // 角标的上方落点会盖住刚选中的文字。
    setEditor({ annotationId: annotation.id, x: rect.left, y: rect.bottom + 28,
      bounds: quoteClipOf(current.body, current.view) })
    window.getSelection()?.removeAllRanges()
    setSelection(null)
  }
  // 「Add to {title}」：把摘录发往已选中的侧边聊天 Tab，保留它的草稿与来源；
  // 目标在划选时固定，等待期间会话切换或目标变化时放弃并提示重新选择。
  const addToSide = async () => {
    if (transfer.current || !target?.childId) return
    const sourceTarget = target
    const pinnedId = sourceTarget.childId
    const current = captureDocumentSelection(currentSessionIdOf(ctx))
    if (!sameSelection(current) || !addMainAvailable) { setSelection(null); return }
    const controller = new AbortController()
    transfer.current = controller
    try {
      const destination = await sourceTarget.resolve(controller.signal)
      if (controller.signal.aborted) return
      if (currentSessionIdOf(ctx) !== current.sessionId || !destination.isOpen() || destination.childId !== pinnedId) {
        setNotice(t('documentTargetLost')); return
      }
      store.add({ sessionId: destination.childId, text: current.text, document: excerptDocument(current), note: '' })
      setSelection(null)
      setNotice(t('documentSideAdded', { title: destination.title }))
    } catch {
      if (!controller.signal.aborted) setNotice(t('documentTargetLost'))
    } finally { transfer.current = undefined }
  }
  // 「Ask in side chat」每次新建一条侧聊，不复用当前选中的标签。
  const ask = () => {
    const bridge = sideChatBridge.current
    const current = captureDocumentSelection(currentSessionIdOf(ctx))
    if (!sameSelection(current) || bridge === null) { setSelection(null); return }
    const rect = current.range.getBoundingClientRect()
    const target = bridge.captureTarget(current.sessionId, { fresh: true })
    setSideDraft({ selection: current, x: rect.left, y: rect.bottom + 28,
      bounds: quoteClipOf(current.body, current.view), target, skipNote: !preference.showSideChatNote,
      abort: new AbortController(), ...(target.title !== undefined ? { targetTitle: target.title } : {}) })
    window.getSelection()?.removeAllRanges()
    setSelection(null)
  }
  const commitSideDraft = async (note: string): Promise<boolean> => {
    if (sideDraft === null || sideDraft.target === undefined) return false
    try {
      const target = await sideDraft.target.resolve(sideDraft.abort.signal)
      if (sideDraft.abort.signal.aborted || currentSessionIdOf(ctx) !== sideDraft.selection.sessionId || !target.isOpen()) return false
      store.add({ sessionId: target.childId, text: sideDraft.selection.text, document: excerptDocument(sideDraft.selection), note })
      setSideDraft(current => current === sideDraft ? null : current)
      if (sideDraft.skipNote) {
        const view = [...document.querySelectorAll<HTMLElement>('[data-sidenote-chat-session]')]
          .find(element => element.dataset.sidenoteChatSession === target.childId)
        if (view) focusSideComposer(view)
      }
      return true
    } catch { return false }
  }
  const edited = editor === null ? undefined : store.get(editor.annotationId)
  return <>{selection && editor === null && sideDraft === null && <SelectionToolbarFrame range={selection.range} view={selection.view} clip={() => quoteClipOf(selection.body, selection.view)}>
    {!ownedByCurrent && <button type="button" className={css.toolbarButton} disabled={!addMainAvailable} title={!addMainAvailable ? t('documentWaiting') : undefined}
      onMouseDown={event => event.preventDefault()} onClick={addToMain}>{t('documentAdd')}</button>}
    <button type="button" className={css.toolbarButton} disabled={!addConversationAvailable} title={!addConversationAvailable ? t('documentWaiting') : t('documentAnnotateHint')}
      onMouseDown={event => event.preventDefault()} onClick={annotate}>{t('addToConversation')}</button>
    {target?.childId && target.title && <button type="button" className={css.toolbarButton} disabled={!addMainAvailable}
      onMouseDown={event => event.preventDefault()} onClick={() => { void addToSide() }}>{t('documentSideAdd', { title: target.title })}</button>}
    {sideChatBridge.current !== null && <button type="button" className={css.toolbarButton}
      onMouseDown={event => event.preventDefault()} onClick={ask}>{t('askInSideChat')}</button>}
    {!addMainAvailable && !addConversationAvailable && <span className={css.toolbarStatus} role="status">{t('documentWaiting')}</span>}
  </SelectionToolbarFrame>}
  {editor !== null && edited !== undefined && edited.document !== undefined && <AnnotationEditor
    annotation={edited}
    mode="new"
    x={editor.x}
    y={editor.y}
    bounds={editor.bounds}
    onPasteImages={files => attachImagesToInput(ctx, edited.sessionId, files)}
    onSave={note => { store.setNote(editor.annotationId, note); setEditor(null) }}
    onDelete={() => { store.remove(editor.annotationId); setEditor(null) }}
    onCancel={() => { store.remove(editor.annotationId); setEditor(null) }}
  />}
  {sideDraft !== null && <SideChatNoteEditor
    x={sideDraft.x}
    y={sideDraft.y}
    targetTitle={sideDraft.targetTitle}
    skipNote={sideDraft.skipNote}
    bounds={sideDraft.bounds}
    onSave={commitSideDraft}
    onCancel={() => { sideDraft.abort.abort(); setSideDraft(null) }}
  />}
  {notice && <span className={css.selectionNotice} role="status">{notice}</span>}</>
}

export function registerDocumentQuotes(ctx: Context, store: AnnotationStore, preferences: SidenotePreferences): void {
  ctx.effect(() => {
    const host = document.createElement('div')
    host.dataset.sidenoteDocumentUi = ''
    host.dataset.sidenoteNoQuote = ''
    document.body.append(host)
    const root = createRoot(host)
    root.render(<AnnotationBoundary><DocumentSelectionToolbar ctx={ctx} store={store} preferences={preferences} /></AnnotationBoundary>)
    return () => { setTimeout(() => root.unmount()); host.remove() }
  }, 'dsh-sidenote: document quotes')
}
