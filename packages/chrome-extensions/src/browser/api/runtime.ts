// Modified by Chord contributors, 2026-12-03: native hosts are their own page's or service worker's (NativeMessagingHosts). See CHORD-CHANGES.md in this package.
import { EventEmitter } from 'node:events'
import { ExtensionContext } from '../context'
import { ExtensionEvent } from '../router'
import { getExtensionManifest } from './common'
import { NativeMessagingHosts } from './lib/native-messaging-host'

export class RuntimeAPI extends EventEmitter {
  private hosts: NativeMessagingHosts

  constructor(private ctx: ExtensionContext) {
    super()

    this.hosts = new NativeMessagingHosts(ctx.session)
    const handle = this.ctx.router.apiHandler()
    this.ctx.router.apiEvents()(['runtime.onInstalled'], { permission: 'none' })
    handle('runtime.connectNative', this.connectNative, { permission: 'nativeMessaging' })
    handle('runtime.disconnectNative', this.disconnectNative, { permission: 'nativeMessaging' })
    handle('runtime.openOptionsPage', this.openOptionsPage, { permission: 'none' })
    handle('runtime.sendNativeMessage', this.sendNativeMessage, { permission: 'nativeMessaging' })
  }

  async dispatchInstalled(extensionId: string, details: chrome.runtime.InstalledDetails) {
    return await this.ctx.router.queueAndSendEvent(extensionId, 'runtime.onInstalled', details)
  }

  hasNativeHost(extensionId: string) {
    return this.hosts.has(extensionId)
  }

  private connectNative = (event: ExtensionEvent, connectionId: unknown, application: unknown) =>
    this.hosts.connect(event, connectionId, application)

  private disconnectNative = (event: ExtensionEvent, connectionId: unknown) =>
    this.hosts.disconnect(event.extension.id, connectionId)

  private sendNativeMessage = (event: ExtensionEvent, application: unknown, message: unknown) =>
    this.hosts.sendOnce(event, application, message)

  private openOptionsPage = async ({ extension }: ExtensionEvent) => {
    // TODO: options page shouldn't appear in Tabs API
    // https://developer.chrome.com/extensions/options#tabs-api

    const manifest = getExtensionManifest(extension)

    if (manifest.options_ui) {
      // Embedded option not support (!options_ui.open_in_new_tab)
      const url = `chrome-extension://${extension.id}/${manifest.options_ui.page}`
      await this.ctx.store.createTab({ url, active: true })
    } else if (manifest.options_page) {
      const url = `chrome-extension://${extension.id}/${manifest.options_page}`
      await this.ctx.store.createTab({ url, active: true })
    }
  }
}
