// Modified by Chord contributors, 2026-12-06: a frame's blank page on its way to an extension's own document (Chord's main, extensions/fresh-frames.ts) is no navigation of its (only a frame main holds), nor is a start Chord's main stops as it starts (#941). See CHORD-CHANGES.md in this package.
import * as electron from 'electron'
import { ExtensionContext } from '../context'
import { ExtensionEvent } from '../router'
import debug from 'debug'

const d = debug('electron-chrome-extensions:webNavigation')

type DocumentLifecycle = 'prerender' | 'active' | 'cached' | 'pending_deletion'
type WebNavigationParentedDetails = Omit<
  chrome.webNavigation.WebNavigationFramedCallbackDetails,
  'documentId'
> & {
  parentFrameId: number
  documentId?: string
}
type WebNavigationTransitionDetails = Omit<
  chrome.webNavigation.WebNavigationTransitionCallbackDetails,
  'documentId'
> & {
  parentFrameId: number
  documentId?: string
}

/** Chord: the blank page a frame shows on its way to an extension's own document (Chord's main has the same address). */
const FRESH_FRAME = 'about:blank?chord-fresh-frame'
// The frames Chord's main holds on that page, by page (fresh-frames.ts has the same key): only their blank page is unheard.
const HOLDS = Symbol.for('chord.freshFrameHolds')
const heldBlank = (tab: Electron.WebContents, frame: Electron.WebFrameMain | null | undefined, url: string): boolean => {
  if (!frame || (url !== FRESH_FRAME && !url.startsWith(`${FRESH_FRAME}#`))) return false
  try {
    return ((globalThis as any)[HOLDS] as WeakMap<object, (id: number) => boolean> | undefined)?.get(tab)?.(frame.frameTreeNodeId) === true
  } catch {
    return false
  }
}
// A navigation's start Chord's main stops as it starts (holds or refuses): not reported (fresh-frames.ts has the same key).
const STOPPED_START = Symbol.for('chord.stoppedStart')

const getFrame = (frameProcessId: number, frameRoutingId: number) =>
  electron.webFrameMain.fromId(frameProcessId, frameRoutingId)

const getFrameId = (frame: Electron.WebFrameMain) =>
  frame === frame.top ? 0 : frame.frameTreeNodeId

const getParentFrameId = (frame: Electron.WebFrameMain) => {
  const parentFrame = frame?.parent
  return parentFrame ? getFrameId(parentFrame) : -1
}

// TODO(mv3): fenced_frame getter API needed
const getFrameType = (frame: Electron.WebFrameMain) =>
  !frame.parent ? 'outermost_frame' : 'sub_frame'

// TODO(mv3): add WebFrameMain API to retrieve this
const getDocumentLifecycle = (frame: Electron.WebFrameMain): DocumentLifecycle => 'active' as const

const getFrameDetails = (
  frame: Electron.WebFrameMain,
): chrome.webNavigation.GetFrameResultDetails => ({
  // TODO(mv3): implement new properties
  url: frame.url,
  documentId: 'not-implemented',
  documentLifecycle: getDocumentLifecycle(frame),
  errorOccurred: false,
  frameType: getFrameType(frame),
  // FIXME: frameId is missing from @types/chrome
  ...{
    frameId: getFrameId(frame),
  },
  parentDocumentId: undefined,
  parentFrameId: getParentFrameId(frame),
})

export class WebNavigationAPI {
  constructor(private ctx: ExtensionContext) {
    const handle = this.ctx.router.apiHandler()
    this.ctx.router.apiEvents()([
      'webNavigation.onBeforeNavigate',
      'webNavigation.onCommitted',
      'webNavigation.onCompleted',
      'webNavigation.onCreatedNavigationTarget',
      'webNavigation.onDOMContentLoaded',
      'webNavigation.onHistoryStateUpdated',
    ], { permission: 'webNavigation' })
    handle('webNavigation.getFrame', this.getFrame.bind(this), { permission: 'webNavigation' })
    handle('webNavigation.getAllFrames', this.getAllFrames.bind(this), { permission: 'webNavigation' })

    this.ctx.store.on('tab-added', this.observeTab.bind(this))
  }

  private observeTab(tab: Electron.WebContents) {
    tab.once('will-navigate', this.onCreatedNavigationTarget.bind(this, tab))
    tab.on('did-start-navigation', this.onBeforeNavigate.bind(this, tab))
    tab.on('did-frame-finish-load', this.onFinishLoad.bind(this, tab))
    tab.on('did-frame-navigate', this.onCommitted.bind(this, tab))
    tab.on('did-navigate-in-page', this.onHistoryStateUpdated.bind(this, tab))

    tab.on('frame-created', (_e, { frame }) => {
      if (!frame || frame.top === frame) return

      frame.on('dom-ready', () => {
        this.onDOMContentLoaded(tab, frame)
      })
    })

    // Main frame dom-ready event
    tab.on('dom-ready', () => {
      if ('mainFrame' in tab) {
        this.onDOMContentLoaded(tab, tab.mainFrame)
      }
    })
  }

  private getFrame(
    event: ExtensionEvent,
    details: chrome.webNavigation.GetFrameDetails,
  ): chrome.webNavigation.GetFrameResultDetails | null {
    if (typeof details.tabId !== 'number') return null
    const tab = this.ctx.store.getTabById(details.tabId)
    if (!tab) return null

    let targetFrame: Electron.WebFrameMain | undefined

    if (typeof details.frameId === 'number') {
      const mainFrame = tab.mainFrame
      targetFrame = mainFrame.framesInSubtree.find((frame: any) => {
        const isMainFrame = frame === frame.top
        return isMainFrame ? details.frameId === 0 : details.frameId === frame.frameTreeNodeId
      })
    }

    return targetFrame ? getFrameDetails(targetFrame) : null
  }

  private getAllFrames(
    event: ExtensionEvent,
    details: chrome.webNavigation.GetFrameDetails,
  ): chrome.webNavigation.GetAllFrameResultDetails[] | null {
    if (typeof details.tabId !== 'number') return []
    const tab = this.ctx.store.getTabById(details.tabId)
    if (!tab || !('mainFrame' in tab)) return []
    return (tab as any).mainFrame.framesInSubtree.map(getFrameDetails)
  }

  private sendNavigationEvent = (eventName: string, details: { url: string }, tab?: Electron.WebContents, frame?: Electron.WebFrameMain | null) => {
    if (tab && heldBlank(tab, frame, details.url)) return
    d(`${eventName} [url: ${details.url}]`)
    this.ctx.router.broadcastEvent(`webNavigation.${eventName}`, details)
  }

  private onCreatedNavigationTarget = (
    tab: Electron.WebContents,
    { url, frame }: Electron.Event<Electron.WebContentsWillNavigateEventParams>,
  ) => {
    if (!frame) return

    const details: chrome.webNavigation.WebNavigationSourceCallbackDetails = {
      sourceTabId: tab.id,
      sourceProcessId: frame ? frame.processId : -1,
      sourceFrameId: getFrameId(frame),
      url,
      tabId: tab.id,
      timeStamp: Date.now(),
    }
    this.sendNavigationEvent('onCreatedNavigationTarget', details)
  }

  private onBeforeNavigate = (
    tab: Electron.WebContents,
    start: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
  ) => {
    const { url, isSameDocument, frame } = start
    if (isSameDocument || (start as unknown as Record<symbol, unknown>)[STOPPED_START]) return
    if (!frame) return

    const details: WebNavigationParentedDetails = {
      frameId: getFrameId(frame),
      frameType: getFrameType(frame),
      documentLifecycle: getDocumentLifecycle(frame),
      parentFrameId: getParentFrameId(frame),
      processId: frame ? frame.processId : -1,
      tabId: tab.id,
      timeStamp: Date.now(),
      url,
    }

    this.sendNavigationEvent('onBeforeNavigate', details, tab, frame)
  }

  private onCommitted = (
    tab: Electron.WebContents,
    _event: Electron.Event,
    url: string,
    _httpResponseCode: number,
    _httpStatusText: string,
    _isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ) => {
    const frame = getFrame(frameProcessId, frameRoutingId)
    if (!frame) return

    const details: WebNavigationTransitionDetails = {
      frameId: getFrameId(frame),
      // NOTE: workaround for property missing in type
      ...{
        parentFrameId: getParentFrameId(frame),
      },
      frameType: getFrameType(frame),
      transitionType: '' as chrome.webNavigation.WebNavigationTransitionCallbackDetails['transitionType'], // TODO(mv3)
      transitionQualifiers: [], // TODO(mv3)
      documentLifecycle: getDocumentLifecycle(frame),
      processId: frameProcessId,
      tabId: tab.id,
      timeStamp: Date.now(),
      url,
    }
    this.sendNavigationEvent('onCommitted', details, tab, frame)
  }

  private onHistoryStateUpdated = (
    tab: Electron.WebContents,
    event: Electron.Event,
    url: string,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ) => {
    const frame = getFrame(frameProcessId, frameRoutingId)
    if (!frame) return

    const details: WebNavigationTransitionDetails = {
      transitionType: '' as chrome.webNavigation.WebNavigationTransitionCallbackDetails['transitionType'], // TODO
      transitionQualifiers: [], // TODO
      frameId: getFrameId(frame),
      parentFrameId: getParentFrameId(frame),
      frameType: getFrameType(frame),
      documentLifecycle: getDocumentLifecycle(frame),
      processId: frameProcessId,
      tabId: tab.id,
      timeStamp: Date.now(),
      url,
    }
    this.sendNavigationEvent('onHistoryStateUpdated', details, tab, frame)
  }

  private onDOMContentLoaded = (tab: Electron.WebContents, frame: Electron.WebFrameMain) => {
    const details: WebNavigationParentedDetails = {
      frameId: getFrameId(frame),
      parentFrameId: getParentFrameId(frame),
      frameType: getFrameType(frame),
      documentLifecycle: getDocumentLifecycle(frame),
      processId: frame.processId,
      tabId: tab.id,
      timeStamp: Date.now(),
      url: frame.url,
    }
    this.sendNavigationEvent('onDOMContentLoaded', details, tab, frame)

    if (!tab.isLoadingMainFrame()) {
      this.sendNavigationEvent('onCompleted', details, tab, frame)
    }
  }

  private onFinishLoad = (
    tab: Electron.WebContents,
    event: Electron.Event,
    isMainFrame: boolean,
    frameProcessId: number,
    frameRoutingId: number,
  ) => {
    const frame = getFrame(frameProcessId, frameRoutingId)
    if (!frame || heldBlank(tab, frame, frame.url)) return

    const url = tab.getURL()
    const details: WebNavigationParentedDetails = {
      frameId: getFrameId(frame),
      parentFrameId: getParentFrameId(frame),
      frameType: getFrameType(frame),
      documentLifecycle: getDocumentLifecycle(frame),
      processId: frameProcessId,
      tabId: tab.id,
      timeStamp: Date.now(),
      url,
    }
    this.sendNavigationEvent('onCompleted', details)
  }
}
