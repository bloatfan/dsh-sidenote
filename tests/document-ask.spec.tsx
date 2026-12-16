/** @vitest-environment jsdom */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { Context } from '../src/client/host/contracts.ts'
import { createAnnotationStore } from '../src/client/annotations/model.ts'
import { hostDiagnostics } from '../src/client/host/probes.ts'
import { sideChatBridge, type SideChatBridge } from '../src/client/bridge.ts'
import { DocumentSelectionToolbar } from '../src/client/documents/index.tsx'
import type { SidenotePreferences } from '../src/client/preferences.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// jsdom has no layout; the toolbar only needs the calls to exist, not real geometry.
Object.assign(Range.prototype, {
  getClientRects: () => ({ length: 0, item: () => null }),
  getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
})

afterEach(() => {
  sideChatBridge.current = null
  vi.unstubAllGlobals()
  window.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
})

function context(current = 'main'): Context {
  const input = {
    state: { getSnapshot: () => ({ phase: 'plain', draft: '', draftRev: 0 }), subscribe: () => () => {} },
    setDraft() {}, submit() {},
  }
  return {
    get: (name: string) => name === 'conversation' ? { input: { for: () => input } } : undefined,
    sessions: {
      list: { getSnapshot: () => ({ current }), subscribe: () => () => {} },
      scope: (id: string) => ({ sessionId: id }),
      binding: () => undefined,
    },
  } as unknown as Context
}

function preferences(showSideChatNote = true): SidenotePreferences {
  const snapshot = { hidden: false, showHeaderButton: true, showSideChatNote, status: 'ready' as const, writable: true, saving: false, failed: false }
  return { getSnapshot: () => snapshot, subscribe: () => () => {} } as unknown as SidenotePreferences
}

/** The resource URI's session is the conversation the file was opened from. */
function preview(urlSession: string): HTMLElement {
  const view = document.createElement('div')
  view.dataset.sidebarRightSession = 'main'
  view.innerHTML = '<div data-document-preview><header>doc</header><div data-document-markdown><p>First excerpt marker.</p></div></div>'
  const root = view.querySelector<HTMLElement>('[data-document-preview]')!
  root.dataset.documentPreview = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/markdown'
  root.dataset.textpreviewUrl = `dsh-resource://file/session/${urlSession}/notes.md`
  document.body.append(view)
  return view.querySelector<HTMLElement>('[data-document-markdown] p')!
}

/** Production always has the side-chat bridge; tests that have no existing side chat keep a stub. */
const noExisting: SideChatBridge = {
  captureTarget: () => ({ resolve: async () => { throw new Error('unexpected resolve') } }),
}

async function mount(urlSession: string, handler: SideChatBridge = noExisting) {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  // The add actions require the composer dock; jsdom has no host page.
  const seat = document.createElement('div')
  seat.dataset.composerSeat = ''
  document.body.append(seat)
  const ctx = context()
  hostDiagnostics(ctx).dockRegistered()
  const range = document.createRange()
  range.selectNodeContents(preview(urlSession))
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  sideChatBridge.current = handler
  const store = createAnnotationStore(() => 1, null)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(<DocumentSelectionToolbar ctx={ctx} store={store} preferences={preferences()} />)
  })
  await act(async () => { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })) })
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find(element => element.textContent === label)
  const type = async (text: string) => {
    const input = host.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })) })
  }
  return { host, store, button, type, unmount: () => act(() => root.unmount()) }
}

it('offers Add to conversation and Ask in side chat for a main-file, then opens a fresh side chat', async () => {
  const calls: unknown[] = []
  const side: SideChatBridge = {
    captureTarget: (...args) => {
      calls.push(args)
      return { resolve: async () => ({ childId: 'child', title: 'Side', isOpen: () => true }) }
    },
  }
  const view = await mount('main', side)
  try {
    expect(view.button('Add to main conversation')).toBeUndefined()
    expect(view.button('Add to conversation')?.disabled).toBe(false)
    expect(view.button('Ask in side chat')?.disabled).toBe(false)
    await act(async () => { view.button('Ask in side chat')!.click() })
    await view.type('DOC-ASK')
    // The first call pins an existing destination for the optional Add-to button;
    // Ask itself must still request a freshly minted side chat.
    expect(calls).toEqual([['main'], ['main', { fresh: true }]])
    expect(view.store.listActive('child')).toMatchObject([
      { text: 'First excerpt marker.', note: 'DOC-ASK', document: { sessionId: 'main', path: 'notes.md' }, state: 'active' },
    ])
    expect(view.store.listActive('main')).toEqual([])
  } finally { view.unmount() }
})

it('routes Add to conversation to the side chat that opened the file', async () => {
  const view = await mount('owner')
  try {
    expect(view.button('Add to main conversation')).toBeDefined()
    expect(view.button('Add to conversation')?.disabled).toBe(false)
    expect(view.button('Ask in side chat')).toBeDefined()
    await act(async () => { view.button('Add to conversation')!.click() })
    await view.type('SIDE-NOTE')
    expect(view.store.listActive('owner')).toMatchObject([
      { text: 'First excerpt marker.', note: 'SIDE-NOTE', document: { sessionId: 'owner', path: 'notes.md' } },
    ])
    expect(view.store.listActive('main')).toEqual([])
  } finally { view.unmount() }
})

it('adds an excerpt to the captured existing side chat target', async () => {
  const side: SideChatBridge = {
    captureTarget: () => ({
      childId: 'child',
      title: 'Side 1',
      resolve: async () => ({ childId: 'child', title: 'Side 1', isOpen: () => true }),
    }),
  }
  const view = await mount('main', side)
  try {
    const button = view.button('Add to Side 1')
    expect(button).toBeDefined()
    await act(async () => { button!.click() })
    await vi.waitFor(() => expect(view.store.listActive('child')).toMatchObject([
      { text: 'First excerpt marker.', note: '', document: { sessionId: 'main', path: 'notes.md' } },
    ]))
    expect(view.store.listActive('main')).toEqual([])
  } finally { view.unmount() }
})

it('keeps Add to main conversation as a quick main-conversation quote for a side-file', async () => {
  const view = await mount('owner')
  try {
    await act(async () => { view.button('Add to main conversation')!.click() })
    expect(view.store.listActive('main')).toMatchObject([
      { text: 'First excerpt marker.', note: '', document: { sessionId: 'owner', path: 'notes.md' } },
    ])
    expect(view.store.listActive('owner')).toEqual([])
    expect(view.host.querySelector('textarea')).toBeNull()
  } finally { view.unmount() }
})
