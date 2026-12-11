/* eslint-disable prefer-rest-params */

declare const rootURI: string
const pluginID = 'better-bibtex@iris-advies.com'

import { Deferred } from './promise'
const Ready = new Deferred<boolean>
import { profiler } from './audit'

import { DisplayOptions } from '../gen/translators'
import type { Reason } from './bootstrap'
import { fillTouched, startup as cacheStartup } from './cache'
import { Elements } from './create-element'
import { ErrorReport } from './ErrorReport'
import * as ExportOptions from './ExportOptions'
import { flash } from './flash'
import * as MenuHelper from './menu-helper'
import { orchestrator } from './orchestrator'
import { PrefPane } from './Preferences'
import { prompt } from './prompt'
import { Scheduler } from './scheduler'
import { TeXstudio } from './tex-studio'
import { Cache } from './translators/worker'
import type { ExportedItem, ExportedItemMetadata } from './worker/cache'

import { Preference } from './prefs'

import { showURLs as showPullExportURLs, startup as pullExportStartup } from './pull-export'
pullExportStartup()

import { startup as JSONRPCStartup } from './json-rpc'
JSONRPCStartup()

import { AUXScanner } from './aux-scanner'
import * as Extra from './extra'
import { sentenceCase } from './text'

import { AutoExport, Job } from './auto-export'
import { uri } from './escape'

import { Events } from './events'
import { log } from './logger'

import * as CSL from 'citeproc'
import { fix as fixExportFormat } from './item-export-format'
import { CitekeyRecord, KeyManager } from './key-manager'
import { remigrate } from './key-manager/migrate'
import * as l10n from './l10n'
import { TestSupport } from './test-support'
import { ExportScope, Translators } from './translators'
import { Exporter } from './translators/worker'

import init from '@retorquere/bibtex-parser'
import { generateBibLaTeX } from '../translators/bibtex/biblatex'
import { generateBibTeX, importBibTeX } from '../translators/bibtex/bibtex'
import { generateCSLJSON } from '../translators/csl/json'
import { generateCSLYAML } from '../translators/csl/yaml'
import { generateBBTJSON, importBBTJSON } from '../translators/lib/bbtjson'
import type { Collected } from '../translators/lib/collect'
import { generateHayagriva } from '../translators/lib/hayagriva'
import * as yaml from './yaml'

// MONKEY PATCHES

/*
monkey.patch(Zotero.Utilities.Item?.itemToCSLJSON ? Zotero.Utilities.Item : Zotero.Utilities, 'itemToCSLJSON', original => function itemToCSLJSON(zoteroItem: { itemID: any }) {
  const cslItem = original.apply(this, arguments)

  try {
    if (typeof Zotero.Item !== 'undefined' && !(zoteroItem instanceof Zotero.Item)) {
      const citekey = Zotero.BetterBibTeX.KeyManager.get(zoteroItem.itemID)
      if (citekey?.citationKey) {
        cslItem['citation-key'] = citekey.citationKey
      }
    }
  }
  catch (err) {
    log.error('failed patching CSL-JSON:', err)
  }

  // eslint-disable-next-line @typescript-eslint/no-unsafe-return
  return cslItem
})
*/

import { selectedCollection } from './collection'
import { readonly } from './library'

monkey.patch(Zotero.Item.prototype, 'clone', original =>
  function Zotero_Item_prototype_clone(this: Zotero.Item) {
    const clone: Zotero.Item = original.apply(this, arguments)
    if (this.isRegularItem()) clone.setField('citationKey', '')
    return clone
  })

// https://github.com/retorquere/zotero-better-bibtex/issues/1221
monkey.patch(Zotero.Items, 'merge', original =>
  async function Zotero_Items_merge(this: any, item: Zotero.Item, otherItems: Zotero.Item[]) {
    try {
      // log.verbose = true
      const merge = {
        citationKey: Preference.extraMergeCitekeys,
        tex: Preference.extraMergeTeX,
        kv: Preference.extraMergeCSL,
      }

      if (merge.citationKey || merge.tex || merge.kv) {
        const extra = Extra.get(item.getField('extra'), 'zotero', { aliases: merge.citationKey, tex: merge.tex, kv: merge.kv })
        // get citekeys of other items
        if (merge.citationKey) {
          const otherIDs = otherItems.map(i => i.id)
          extra.extraFields.aliases = [
            ...extra.extraFields.aliases!,
            ...Zotero.BetterBibTeX.KeyManager.all(_ => otherIDs.includes(_.itemID)).map((key: CitekeyRecord) => key.citationKey),
          ]
        }

        // add any aliases they were already holding
        for (const i of otherItems) {
          const otherExtra = Extra.get(i.getField('extra'), 'zotero', { aliases: merge.citationKey, tex: merge.tex, kv: merge.kv })

          if (merge.citationKey) {
            extra.extraFields.aliases = [...extra.extraFields.aliases!, ...otherExtra.extraFields.aliases!]
          }

          if (merge.tex) {
            for (const [name, value] of Object.entries(otherExtra.extraFields.tex!)) {
              if (!extra.extraFields.tex![name]) extra.extraFields.tex![name] = value
            }
          }

          if (extra.extraFields.kv) {
            for (const [name, value] of Object.entries(otherExtra.extraFields.kv!)) {
              const existing = extra.extraFields.kv[name]
              if (!existing) {
                extra.extraFields.kv[name] = value
              }
              else if (Array.isArray(existing) && Array.isArray(value)) {
                for (const creator of value) {
                  if (!existing.includes(creator)) existing.push(creator)
                }
              }
            }
          }
        }

        if (extra.extraFields.aliases) {
          const citekey = Zotero.BetterBibTeX.KeyManager.get(item.id)?.citationKey
          extra.extraFields.aliases = extra.extraFields.aliases.filter(alias => alias !== citekey)
        }

        item.setField(
          'extra',
          Extra.set(extra.extra, {
            aliases: merge.citationKey ? extra.extraFields.aliases : undefined,
            tex: merge.tex ? extra.extraFields.tex : undefined,
            kv: merge.kv ? extra.extraFields.kv : undefined,
          })
        )
      }
    }
    catch (err) {
      log.error('Zotero.Items.merge:', err)
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return await original.apply(this, arguments)
  })

// https://github.com/retorquere/zotero-better-bibtex/issues/769
function parseLibraryKeyFromCitekey(libraryKey) {
  const decoded = uri.decode(libraryKey)
  const m = decoded.match(/^@(.+)|bbt:(?:[{](\d+)[}])?(.+)/)
  if (!m) return

  const [, solo, library, combined] = m
  const citationKey = solo || combined
  const libraryID = library ? parseInt(library) : Zotero.Libraries.userLibraryID
  const item = Zotero.BetterBibTeX.KeyManager.any(_ => _.libraryID === libraryID && _.citationKey === citationKey)
  return item ? { libraryID: item.libraryID, key: item.itemKey } : false
}

monkey.patch(Zotero.API, 'getResultsFromParams', original =>
  function Zotero_API_getResultsFromParams(this: any, params: Record<string, any>) {
    const libraryID = params.libraryID || Zotero.Libraries.userLibraryID
    function ck(key: string): string {
      const m = key.match(/^(bbt:|@)(.+)/)
      if (!m) return key
      const citekey: CitekeyRecord | undefined = Zotero.BetterBibTeX.KeyManager.any(_ => _.libraryID === libraryID && _.citationKey === m[2])
      return citekey ? citekey.itemKey : key
    }

    if (params.objectType === 'item' && params.objectKey) {
      params.objectKey = ck(params.objectKey)
    }
    else if (Array.isArray(params.itemKey)) {
      params.itemKey = params.itemKey.map(ck)
      params.url = params.url.replace(/itemKey=.*/, `itemKey=${params.itemKey.join(',')}`)
    }

    return original.apply(this, arguments) as Record<string, any>
  })

// @ts-expect-error TS2339 not defined in zotero-types
monkey.patch(Zotero.DataObjects.prototype, 'parseLibraryKeyHash', original =>
  function Zotero_DataObjects_prototype_parseLibraryKeyHash(this: any, libraryKey: string) {
    const item = parseLibraryKeyFromCitekey(libraryKey)
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return typeof item === 'undefined' ? original.apply(this, arguments) : item
  })

// @ts-expect-error TS2339 not defined in zotero-types
monkey.patch(Zotero.DataObjects.prototype, 'parseLibraryKey', original =>
  function Zotero_DataObjects_prototype_parseLibraryKey(this: any, libraryKey: string) {
    const item = parseLibraryKeyFromCitekey(libraryKey)
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return typeof item === 'undefined' ? original.apply(this, arguments) : item
  })

import * as DateParser from './dateparser'
import type { RichDate } from './dateparser'

Zotero.Translate.Export.prototype.Sandbox.BetterBibTeX = {
  clientName: Zotero.clientName,
  clientVersion: Zotero.version,

  strToISO(_sandbox: any, str: string) {
    return DateParser.strToISO(str)
  },
  getContents(_sandbox: any, path: string): string {
    return Zotero.BetterBibTeX.getContents(path)
  },

  generateBibLaTeX(_sandbox: any, collected: Collected) {
    return generateBibLaTeX(collected)
  },
  generateBibTeX(_sandbox: any, collected: Collected) {
    return generateBibTeX(collected)
  },
  generateCSLYAML(_sandbox: any, collected: Collected) {
    return generateCSLYAML(collected)
  },
  generateCSLJSON(_sandbox: any, collected: Collected) {
    return generateCSLJSON(collected)
  },
  generateHayagriva(_sandbox: any, collected: Collected) {
    return generateHayagriva(collected)
  },
  generateBBTJSON(_sandbox: any, collected: Collected) {
    return generateBBTJSON(collected)
  },

  yamlDump(_sandbox: any, data: any): string {
    return yaml.dump(data)
  },
  yamlLoad(_sandbox: any, input: string): any {
    return yaml.load(input)
  },

  parseDate(_sandbox: any, date: string): RichDate {
    return DateParser.parse(date)
  },
}

Zotero.Translate.Import.prototype.Sandbox.BetterBibTeX = {
  clientName: Zotero.clientName,
  clientVersion: Zotero.version,

  parseDate(_sandbox: any, date: string): RichDate {
    return DateParser.parse(date)
  },

  async importBibTeX(_sandbox: any, collected: Collected) {
    return await importBibTeX(collected)
  },
  async importBBTJSON(_sandbox: any, collected: Collected) {
    return await importBBTJSON(collected)
  },
  yamlDump(_sandbox: any, data: any): string {
    return yaml.dump(data)
  },
  yamlLoad(_sandbox: any, input: string): any {
    return yaml.load(input)
  },
}

monkey.patch(Zotero.Utilities.Internal, 'itemToExportFormat', original =>
  function Zotero_Utilities_Internal_itemToExportFormat(this: any, zoteroItem: any, _legacy: any, _skipChildItems: any) {
    const serialized = original.apply(this, arguments)
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return typeof zoteroItem.id === 'number' ? fixExportFormat(serialized, zoteroItem) : serialized
  })

// so BBT-JSON can be imported without extra-field meddling
monkey.patch(Zotero.Utilities.Internal, 'extractExtraFields', original =>
  function Zotero_Utilities_Internal_extractExtraFields(this: any, extra: string, _item: any, _additionalFields: any) {
    if (extra && extra.startsWith('\x1BBBT\x1B')) {
      return { itemType: null, fields: new Map, creators: [], extra: extra.replace('\x1BBBT\x1B', '') }
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return original.apply(this, arguments)
  })

monkey.patch(Zotero.Translate.Export.prototype, 'translate', original =>
  function Zotero_Translate_Export_prototype_translate(this: any) {
    let translatorID = this.translator[0]
    if (translatorID.translatorID) translatorID = translatorID.translatorID
    // requested translator
    const translator = Translators.byId[translatorID]
    if (this.noWait || !translator) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-return
      return original.apply(this, arguments)
    }

    const displayOptions = this._displayOptions = this._displayOptions || {}

    Zotero.BetterBibTeX.exportOptions = [...Zotero.BetterBibTeX.exportOptions, { translatorID, displayOptions }].slice(-5)

    if (this.location) {
      if (displayOptions.exportFileData) { // when exporting file data, the user was asked to pick a directory rather than a file
        displayOptions.exportDir = this.location.path
        displayOptions.exportPath = PathUtils.join(this.location.path, `${this.location.leafName}.${translator.target}`)
        displayOptions.cache = false
      }
      else {
        displayOptions.exportDir = this.location.parent.path
        displayOptions.exportPath = this.location.path
        displayOptions.cache = true
      }
    }

    // {"type":"collections","collections":[{"key":"KZR573XL","version":0,"name":"coll2","parentCollection":false,"relations":{}}]}
    if (this._export && displayOptions.keepUpdated) {
      let scope: ExportScope
      switch (this._export.type) {
        case 'collection':
          scope = { type: 'collection', collection: this._export.collection }
          break
        case 'collections':
          if (this._export.collections.length === 1) {
            scope = { type: 'collection', collection: this._export.collections[0] }
          }
          else {
            scope = { type: 'collections', collections: this._export.collections }
          }
          break
        default:
          scope = { type: this._export.type as 'library', id: this._export.id }
          break
      }

      if (scope.type === 'collections') {
        flash('Auto-export of multiple collections at once is not supported')
      }
      else {
        void AutoExport.register({ translatorID, displayOptions, scope, path: this.location.path })
      }
    }

    let useWorker = typeof translator.displayOptions!.worker === 'boolean' && displayOptions.worker

    if (useWorker && !Exporter.ready) {
      // there wasn't an error starting a worker earlier
      flash('failed to start a chromeworker')
      useWorker = false
    }

    if (useWorker) {
      return Translators.queueJob({
        translatorID,
        displayOptions: { ...displayOptions, worker: true },
        translate: this,
        scope: this._export,
        path: this.location?.path,
      })
    }
    else {
      return original.apply(this, arguments) // eslint-disable-line @typescript-eslint/no-unsafe-return
    }
  })

const scheduler = new Scheduler<'column-refresh'>(500)

function autoHide<M extends _ZoteroTypes.MenuManager.MenuData<any>>(config: M): M {
  return {
    ...config,
    menuType: 'submenu',
    onShowing: (event: Event, context: _ZoteroTypes.MenuManager.MenuContext) => {
      // Run the parent's own onShowing if defined
      config.onShowing?.(event, context as any)

      // Check if at least one child is visible
      let hasVisibleChild = false

      for (const child of config.menus || []) {
        if (!child.onShowing) {
          hasVisibleChild = true
          break
        }

        let isChildVisible = true
        // eslint-disable-next-line @typescript-eslint/unbound-method
        const originalSetVisible = context.setVisible

        context.setVisible = (visible: boolean) => {
          isChildVisible = !!visible
        }

        try {
          child.onShowing(event, context as any)
        }
        finally {
          context.setVisible = originalSetVisible
        }

        if (isChildVisible) {
          hasVisibleChild = true
          break
        }
      }

      // Update the real parent visibility
      context.setVisible(hasVisibleChild)
    },
  }
}

export class BetterBibTeX {
  public clientName = Zotero.clientName
  public clientVersion = Zotero.version

  public uninstalled = false
  public Orchestrator = orchestrator
  public Cache = {
    fetch(_itemID: number): ExportedItem | null {
      return null
    },
    store(_itemID: number, _entry: string, _metadata: ExportedItemMetadata): void {
      return
    },
  }

  public exportOptions: { translatorID: string; displayOptions: DisplayOptions }[] = []

  public CSL() { // eslint-disable-line @typescript-eslint/explicit-module-boundary-types
    return CSL // eslint-disable-line @typescript-eslint/no-unsafe-return
  }
  public TestSupport!: TestSupport
  public KeyManager = KeyManager
  public AutoExport = AutoExport
  public Text = { sentenceCase }

  // panes
  public ErrorReport = new ErrorReport
  public PrefPane = PrefPane
  public Translators = Translators
  public MenuHelper = MenuHelper

  public ready: Promise<boolean> = Ready.promise
  public dir!: string

  public debugEnabledAtStart = Zotero.Debug.storing

  public generateCSLJSON = generateCSLJSON

  constructor() {
    if (Preference.testing) this.TestSupport = new TestSupport
    log.info('Zotero logging', this.debugEnabledAtStart ? 'was' : 'was not', 'enabled at start')
  }

  public get starting(): boolean {
    return Ready.pending
  }

  public async scanAUX(target: string, selection?: { libraryID?: number; collection?: { libraryID: number; key: string } }): Promise<void> {
    await this.ready

    const aux = await AUXScanner.pick()
    if (!aux) return

    switch (target) {
      case 'collection':
        if (selection) {
          if (selection.collection) await AUXScanner.scan(aux, { collection: selection.collection })
          else if (typeof selection.libraryID === 'number') await AUXScanner.scan(aux, { libraryID: selection.libraryID })
          else {
            flash('Could not determine library for AUX scan')
            return
          }
        }
        else await AUXScanner.scan(aux)
        break

      case 'library':
        if (selection && typeof selection.libraryID === 'number') await AUXScanner.scan(aux, { libraryID: selection.libraryID })
        else if (selection) {
          flash('Could not determine library for AUX scan')
          return
        }
        else await AUXScanner.scan(aux)
        break

      case 'collection-replace': {
        const selected = selection
          ? selection.collection && Zotero.Collections.getByLibraryAndKey(selection.collection.libraryID, selection.collection.key)
          : selectedCollection()
        if (!selected) {
          flash('No collection selected for AUX scan')
          return
        }
        await AUXScanner.scan(aux, { collection: { libraryID: selected.libraryID, key: selected.key, replace: true } })
        break
      }

      case 'tag':
        // eslint-disable-next-line no-case-declarations
        let name = PathUtils.filename(aux)
        name = name.lastIndexOf('.') > 0 ? name.substr(0, name.lastIndexOf('.')) : name
        // eslint-disable-next-line no-case-declarations
        const tag = prompt({
          title: l10n.localize(`better-bibtex_aux-scan_title_${aux.endsWith('.aux') ? 'aux' : 'md'}`),
          text: l10n.localize('better-bibtex_aux-scan_prompt'),
          value: name,
        })
        if (!tag) return

        await AUXScanner.scan(aux, { tag })
        break

      default:
        flash(`Unsupported aux-scan target ${target}`)
        break
    }
  }

  public openDialog(url: string, title: string, properties: string, params: Record<string, any>): void {
    ;(Zotero.getMainWindow() as any)?.openDialog(url, title, properties, params)
  }

  public setProgress(progress: number, msg: string): void {
    const doc = Zotero.getMainWindow()?.document
    if (!doc) return

    if (!doc.getElementById('better-bibtex-progress')) {
      const elements = new Elements(doc)
      // progress bar
      const progressToolbar = elements.create('hbox', {
        id: 'better-bibtex-progress',
        hidden: 'true',
        align: 'left',
        pack: 'start',
        flex: '1',
      })
      const container = doc.getElementById('zotero-pane-progressmeter-container')!
      // after hbox-before-zotero-pq-buttons
      container.insertBefore(progressToolbar, container.firstChild!.nextSibling)
      progressToolbar.appendChild(elements.create('hbox', {
        id: 'better-bibtex-progress-meter',
        width: '16px',
        height: '16px',
        style: `
          position: absolute;
          left: 0;
          top:  0;

          width: 16px;
          height: 16px;

          background-image: url(chrome://zotero/skin/progress_arcs.png);

          background-position: 0 0;
        `,
      }))
      progressToolbar.appendChild(elements.create('label', {
        id: 'better-bibtex-progress-label',
        value: 'nothing to see here',
      }))
    }

    const progressbox = doc.getElementById('better-bibtex-progress')!
    if (progressbox.hidden = progress >= 100 || progress < 0) return

    const progressmeter: XUL.Element = doc.getElementById('better-bibtex-progress-meter') as unknown as XUL.Element
    const nArcs = 20
    progressmeter.style.backgroundPosition = `-${Math.round(progress / 100 * nArcs) * 16}px 0`
    const progressbar: XUL.Element = doc.getElementById('better-bibtex-progress') as unknown as XUL.Element
    progressbar.style.opacity = `${progress / 200 + 0.5}`

    const label: XUL.Label = doc.getElementById('better-bibtex-progress-label') as unknown as XUL.Label
    label.setAttribute('value', `better bibtex: ${msg}`)
  }

  public async startup(reason: Reason): Promise<void> {
    orchestrator.add({
      id: 'start',
      description: 'foundation',
      startup: async () => {
        await init({ module_or_path: 'chrome://zotero-better-bibtex/content/resource/bibtex_parser_bg.wasm' })
        await Promise.all([
          Zotero.initializationPromise,
          Zotero.unlockPromise,
          // Zotero.uiReadyPromise,
        ])

        if ((await Translators.needsInstall()).length) await Zotero.Translators.init()

        await l10n.initialize()

        this.dir = PathUtils.join(Zotero.DataDirectory.dir, 'better-bibtex')
        await IOUtils.makeDirectory(this.dir, { ignoreExisting: true, createAncestors: true })
        await Preference.startup(this.dir)

        Events.startup()
        Events.on('export-progress', ({ data: { pct, message } }) => {
          this.setProgress(pct, message)
        })
        cacheStartup()
        Events.addIdleListener('cache-purge', Preference.autoExportIdleWait)
        Events.on('idle', async ({ data: state }) => {
          if (state.topic === 'cache-purge' && Cache.ready) {
            await Cache.Serialized.purge()
            if (Preference.cacheTouch === 'drop') await fillTouched()
          }
        })
      },
    })

    orchestrator.add({
      id: 'done',
      description: 'user interface',
      startup: async () => {
        Ready.resolve(true)

        void Zotero.PreferencePanes.register({
          pluginID,
          src: `${rootURI}content/preferences.xhtml`,
          stylesheets: [`${rootURI}content/preferences.css`],
          scripts: [`${rootURI}content/Preferences/ui.js`],
          label: 'Better BibTeX',
          defaultXUL: true,
        })

        ExportOptions.enable()
        Zotero.getMainWindows().forEach(win => {
          this.onMainWindowLoad({ window: win })
        })

        Zotero.MenuManager.registerMenu({
          menuID: `${pluginID}-menu-file`,
          pluginID,
          target: 'main/menubar/file',
          menus: [
            {
              menuType: 'submenu',
              l10nID: 'better-bibtex',
              menus: [
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_aux-scanner',
                  onCommand: (_event, _context) => void Zotero.BetterBibTeX.scanAUX('tag'),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_report-errors',
                  onCommand: (_event, _context) => void Zotero.BetterBibTeX.ErrorReport.open(),
                },
              ],
            },
          ],
        })

        Zotero.MenuManager.registerMenu({
          menuID: `${pluginID}-menu-tools`,
          pluginID,
          target: 'main/menubar/tools',
          menus: [
            autoHide({
              menuType: 'submenu',
              l10nID: 'better-bibtex',
              menus: [
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_tag_duplicates',
                  onShowing: (event, context) => {
                    context.setVisible(Preference.keyScope === 'global')
                  },
                  onCommand: (_event, _context) => void Zotero.BetterBibTeX.KeyManager.tagDuplicates(),
                },
              ],
            }),
          ],
        })

        Zotero.MenuManager.registerMenu({
          menuID: `${pluginID}-menu-help`,
          pluginID,
          target: 'main/menubar/help',
          menus: [
            {
              menuType: 'menuitem',
              l10nID: 'better-bibtex_report-errors',
              onCommand: (_event, _context) => void Zotero.BetterBibTeX.ErrorReport.open(),
            },
            {
              menuType: 'menuitem',
              l10nID: 'better-bibtex_remigrate',
              onShowing: (event, context) => context.setVisible(Preference.remigrate),
              onCommand: (_event, _context) => void Zotero.BetterBibTeX.remigrate(),
            },
          ],
        })

        function selectedItems(items?: Zotero.Item[]) {
          return (items || []).filter(item => !readonly(item) && !item.isFeedItem && item.isRegularItem())
        }
        const itemsSelected = (_event, context) => {
          context.setVisible(selectedItems(context.items).length !== 0)
        }
        Zotero.MenuManager.registerMenu({
          menuID: `${pluginID}-menu-item`,
          pluginID,
          target: 'main/library/item',
          menus: [
            {
              menuType: 'submenu',
              l10nID: 'better-bibtex',
              icon: 'chrome://zotero-better-bibtex/content/skin/bibtex-menu.svg',
              menus: [
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_citekey_pin_inspire-hep',
                  onShowing: itemsSelected,
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.KeyManager.fill((context.items || []).map(item => item.id), { warn: true, inspireHEP: true, replace: true }),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_citekey_fill',
                  onShowing: (_event, context) => context.setVisible(!!(selectedItems(context.items).find(item => !item.getField('citationKey')))),
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.KeyManager.fill((context.items || []).map(item => item.id)),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_citekey_refresh',
                  onShowing: itemsSelected,
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.KeyManager.fill((context.items || []).map(item => item.id), { warn: true, replace: true }),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_citekey_move_from_extra',
                  onShowing: (_event, context) => context.setVisible(Zotero.BetterBibTeX.MenuHelper.selectedItemsHaveCitationKeyInExtra(context.items || [])),
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.MenuHelper.applyCitationKeyFromExtra(true, context.items || []),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_citekey_clear_from_extra',
                  onShowing: (_event, context) => context.setVisible(Zotero.BetterBibTeX.MenuHelper.selectedItemsHaveCitationKeyInExtra(context.items || [])),
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.MenuHelper.applyCitationKeyFromExtra(false, context.items || []),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_biblatex_to_clipboard',
                  onShowing: itemsSelected,
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.MenuHelper.clipSelected(Translators.bySlug.BetterBibLaTeX.translatorID, context.items || []),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_bibtex_to_clipboard',
                  onShowing: itemsSelected,
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.MenuHelper.clipSelected(Translators.bySlug.BetterBibTeX.translatorID, context.items || []),
                },
                {
                  menuType: 'separator',
                  onShowing: itemsSelected,
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_patch-dates',
                  onShowing: itemsSelected,
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.MenuHelper.patchDates(context.items || []),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_migrate-tex',
                  onShowing: itemsSelected,
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.MenuHelper.migrateTeX(selectedItems(context.items)).catch((err: Error) => {
                    log.error('migrateTeX:', err)
                    flash('Migrate TeX to extra failed', err.message)
                  }),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_sentence-case',
                  onShowing: itemsSelected,
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.MenuHelper.sentenceCase(context.items || []),
                },
                /*
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_add-citation-links',
                  onShowing: itemsSelected,
                  onCommand: (_event, _context) => void Zotero.BetterBibTeX.MenuHelper.addCitationLinks(),
                },
                */
                {
                  menuType: 'separator',
                  onShowing: (_event, context) => context.setVisible(selectedItems(context.items).length !== 0 && TeXstudio.enabled),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_tex-studio',
                  onShowing: (_event, context) => context.setVisible(selectedItems(context.items).length !== 0 && TeXstudio.enabled),
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.MenuHelper.toTeXstudio(context.items || []),
                },
                {
                  menuType: 'separator',
                  onShowing: itemsSelected,
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_report-errors',
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.ErrorReport.open('items', { type: 'items', items: context.items || [] }),
                },
              ],
            },
          ],
        })

        class Row {
          #row?: _ZoteroTypes.CollectionTree

          constructor(context: any) {
            if (context.collectionTreeRows) {
              this.#row = context.collectionTreeRows.length === 1 ? context.collectionTreeRows[0] : undefined
            }
            else {
              this.#row = context.collectionTreeRow
            }
          }

          static isLibrary(context): boolean {
            return new this(context).type === 'library'
          }
          static isCollection(context): boolean {
            return new this(context).type === 'collection'
          }

          static replace(context, setVisible = false): boolean {
            function visible(v: boolean): boolean {
              if (setVisible) context.setVisible(v)
              return v
            }

            const row = new this(context)
            if (row.type !== 'collection') return visible(false)
            const coll = Zotero.Collections.get(row.collection!)
            if (!coll) return visible(false)
            return visible(coll.hasChildItems())
          }

          static autoexports(context): Job[] {
            const row = new this(context)
            const type = row.type
            const id = type === 'collection' ? row.collection : (type === 'library' ? row.library : undefined)
            const jobs = AutoExport.db.values(ae => ae.type === type && ae.id === id)
            return jobs
          }

          static type(context, setVisible = false): 'collection' | 'library' | '' {
            const type = (new this(context)).type
            if (setVisible) context.setVisible(!!type)
            return type
          }

          static library(context): number | undefined {
            return (new this(context)).library
          }

          static selection(context): { libraryID?: number; collection?: Zotero.Collection } {
            const row = new this(context)
            const found = row.type === 'collection' && row.collection ? Zotero.Collections.get(row.collection) : undefined
            const collection = found || undefined
            return {
              libraryID: collection?.libraryID ?? row.library,
              collection,
            }
          }

          get type(): 'collection' | 'library' | '' {
            switch (this.#row?.type) {
              case 'library':
              case 'collection':
                return this.#row.type as 'collection' | 'library'
              case 'group':
                return 'library'
            }

            return ''
          }

          get library(): number | undefined {
            switch (this.#row?.type) {
              case 'library':
              case 'group':
                return this.#row.ref.libraryID as number
            }
          }

          get collection(): number | undefined {
            if (this.#row?.type === 'collection') return this.#row.ref.id as number
          }
        }

        type LibraryMenuContext = _ZoteroTypes.MenuManager.LibraryMenuContext
        Zotero.MenuManager.registerMenu({
          menuID: `${pluginID}-menu-collection`,
          pluginID,
          target: 'main/library/collection',
          menus: [
            autoHide({
              menuType: 'submenu',
              l10nID: 'better-bibtex',
              icon: 'chrome://zotero-better-bibtex/content/skin/bibtex-menu.svg',
              menus: [
                autoHide({
                  menuType: 'submenu',
                  l10nID: 'better-bibtex_collection-menu_auto-export',
                  menus: Array.from({ length: 10 }).map((_, i) => ({
                    menuType: 'menuitem',
                    // l10nID: 'better-bibtex_collection-menu_auto-export_path',
                    onShowing: (event: Event, context: any) => {
                      const ae = Row.autoexports(context)[i]
                      context.setVisible(!!ae)
                      if (ae) context.menuElem.setAttribute('label', ae.path || '[path not set]')
                    },
                    onCommand: (_event: Event, context: LibraryMenuContext) => {
                      const ae = Row.autoexports(context)[i]
                      if (ae) Zotero.BetterBibTeX.AutoExport.run(ae.path)
                    },
                  })),
                }),
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_show_collection-key',
                  onShowing: (_event, context) => Row.type(context, true),
                  onCommand: (_event, context) => {
                    const type = Row.type(context)
                    if (type) {
                      showPullExportURLs(type, Row.selection(context))
                    }
                  },
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_aux-scanner',
                  onShowing: (_event, context) => Row.type(context, true),
                  onCommand: (_event, context) => {
                    void Zotero.BetterBibTeX.scanAUX(Row.type(context), Row.selection(context))
                  },
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_aux-scanner_replace-collection',
                  onShowing: (_event, context) => Row.replace(context, true),
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.scanAUX('collection-replace', Row.selection(context)),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_zotero-pane_tag_duplicates',
                  onShowing: (_event, context) => {
                    context.setVisible(Preference.keyScope === 'library' && Row.isLibrary(context))
                  },
                  onCommand: (_event, context) => void Zotero.BetterBibTeX.KeyManager.tagDuplicates(Row.library(context)),
                },
                {
                  menuType: 'menuitem',
                  l10nID: 'better-bibtex_report-errors',
                  onCommand: (_event, context) => {
                    const type = Row.type(context)
                    if (!type) return
                    const selection = Row.selection(context)
                    const scope = selection.collection
                      ? { type: 'collection' as const, collection: selection.collection }
                      : typeof selection.libraryID === 'number' ? { type: 'library' as const, id: selection.libraryID } : undefined
                    if (!scope) return
                    void Zotero.BetterBibTeX.ErrorReport.open(type, scope)
                  },
                },
              ],
            }),
          ],
        })

        Zotero.ItemPaneManager.registerInfoRow({
          rowID: 'better-bibtex-citation-key',
          pluginID,
          label: { l10nID: 'better-bibtex_item-pane_info_citation-key_label' },
          position: 'start',
          multiline: false,
          nowrap: false,
          editable: true,
          onGetData({ item }) {
            return item.getField('citationKey')
          },
          onSetData({ item, value }) {
            if (!readonly(item)) {
              item.setField('citationKey', value)
              void item.saveTx()
            }
          },
          onItemChange: ({ item, setEnabled, setEditable }) => {
            setEnabled(!item.isFeedItem && item.isRegularItem())
            setEditable(!readonly(item.libraryID))
          },
        })

        monkey.enable()

        await KeyManager.fillMissing()
      },
      shutdown: async () => {
        Zotero.getMainWindows().forEach(win => {
          this.onMainWindowUnload({ window: win })
        })
        scheduler.clear()
        ExportOptions.disable()
        Events.shutdown()
        Elements.removeAll()
        monkey.disable()
        Preference.shutdown()
        for (const endpoint of Object.keys(Zotero.Server.Endpoints)) {
          if (endpoint.startsWith('/better-bibtex/')) delete Zotero.Server.Endpoints[endpoint]
        }
        if (profiler.active) await profiler.stop('shutdown')
      },
    })

    await orchestrator.startup(reason, (phase: string, name: string, done: number, total: number, message?: string): void => {
      this.setProgress(done * 100 / total, message || name)
    })
    this.setProgress(100, 'finished')
  }

  public async shutdown(reason: Reason): Promise<void> {
    await orchestrator.shutdown(reason)
    log.info('better bibtex shutdown finished')
  }

  public async remigrate(): Promise<void> {
    try {
      await remigrate()
    }
    catch (err) {
      flash(`Better BibTeX remigrate: ${(err as any).message}`)
    }
  }

  private hideNativeField = 'bbt-hide-citationkey'
  public onMainWindowLoad({ window }: { window: Window }): void {
    window.MozXULElement.insertFTLIfNeeded('better-bibtex.ftl')

    const doc = window.document
    const style = doc.createElement('style')
    style.id = this.hideNativeField
    style.textContent = `
      .meta-row:has([fieldname="citationKey"]) {
        display: none !important;
      }
    `
    doc.documentElement.append(style)
  }

  public onMainWindowUnload({ window }: { window: Window }): void {
    window.document.querySelector('[href="better-bibtex.ftl"]')?.remove()
    window.document.querySelector(`#${this.hideNativeField}`)?.remove()
  }

  public yamlDump(data: unknown): string {
    return yaml.dump(data)
  }
  public yamlLoad(input: string): any {
    return yaml.load(input)
  }

  public parseDate(date: string): RichDate {
    return DateParser.parse(date)
  }

  getContents(path: string): string {
    if (!path) {
      log.error('BetterBibTeX.getContents: no path')
      return ''
    }

    const file = new FileUtils.File(path)
    // cannot use await File.exists here because we may be invoked in noWait mod
    if (!file.exists()) {
      log.error('BetterBibTeX.getContents:', path, 'does not exist')
      return ''
    }

    try {
      return Zotero.File.getContents(file)
    }
    catch (err) {
      log.error('BetterBibTeX.getContents:', path, `${err}`)
      return ''
    }
  }
}

Zotero.BetterBibTeX ??= new BetterBibTeX
