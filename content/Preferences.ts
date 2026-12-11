import { Path } from './file'

import { log } from './logger'

import { Preference } from './prefs'
import { defaults as preferenceDefaults } from '../gen/preferences/meta'
import { release } from '../gen/build'
import { Formatter } from './key-manager/formatter'
import { AutoExport } from './auto-export'
import { Translators } from './translators'
import * as l10n from './l10n'
import { Events } from './events'
import { flash } from './flash'
import { icons } from './icons'
import { Cache } from './translators/worker'

const { FilePicker } = ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs')

Events.on('preference-changed', ({ data: pref }) => {
  switch (pref) {
    case 'citekeyFormatEditing':
      Zotero.BetterBibTeX.PrefPane.checkCitekeyFormat()
      break
    case 'postscript':
      Zotero.BetterBibTeX.PrefPane.checkPostscript()
      break
    case 'chinese': {
      const splitName = Zotero.BetterBibTeX.PrefPane.window?.document?.getElementById('bbt-chinese-splitname')
      if (splitName) splitName.toggleAttribute('disabled', !Preference.chinese)
      break
    }
  }
})

const AutoExportPane = new class $AutoExportPane {
  private status!: Record<string, string>

  public get window() {
    return Zotero.BetterBibTeX.PrefPane.window
  }

  public get document() {
    return this.window?.document
  }

  public load() {
    if (!this.status) {
      this.status = {}
      for (const status of [ 'scheduled', 'running', 'done', 'error', 'preparing' ]) {
        this.status[status] = l10n.localize(`better-bibtex_preferences_auto-export_status_${ status }`)
      }
    }

    this.refresh()

    Events.on('export-progress', ({ data: { pct, ae } }) => {
      if (ae) if (pct >= 100) this.refresh(ae)
    })
  }

  private label(ae) {
    let label: string = { library: icons.computer, collection: icons.folder }[ae.type]
    label += ` ${ this.name(ae, 'short') }`
    label += ` (${ Translators.byId[ae.translatorID].label })`
    label += ` ${ae.path.replace(Path.home, '~')}`
    return label
  }

  public refresh(path?: string) {
    if (!this.window) return
    const doc = this.document!

    const auto_exports = AutoExport.all()
    const details = doc.querySelector<HTMLElement>('#bbt-prefs-auto-exports')
    if (details) details.style.display = auto_exports.length ? 'grid' : 'none'
    if (!auto_exports.length) return null

    const menulist = doc.querySelector<XUL.MenuList>('#bbt-prefs-auto-export-select')!
    const menupopup = doc.querySelector('#bbt-prefs-auto-export-select menupopup')!
    let selected
    if (menulist.selectedItem) {
      const selected$path = menulist.selectedItem.value
      selected = auto_exports.find(ae => ae.path === selected$path)
    }

    if (!selected && !path) selected = auto_exports.sort((a, b) => b.updated - a.updated)[0]

    // list changed
    if (Array.from(menupopup.children).map(ae => (ae as unknown as XUL.MenuItem).value).join('\t') !== auto_exports.map(ae => ae.path).join('\t')) {
      menulist.querySelectorAll('menuitem').forEach(e => e.remove())
      for (const ae of auto_exports) {
        const menuitem = menulist.appendItem(this.label(ae), ae.path)
        if (selected && ae.path === selected.path) menulist.selectedItem = menuitem
      }
    }
    if (!selected || !menulist.selectedItem) {
      selected = auto_exports[0]
      menulist.selectedIndex = 0
    }

    if (typeof path === 'string' && path !== selected.path) return

    if (details!.getAttribute('data-ae-path') !== selected.path || details!.getAttribute('data-ae-updated') !== `${ selected.updated }`) {
      details!.setAttribute('data-ae-path', selected.path)
      details!.setAttribute('data-ae-updated', `${ selected.updated }`)

      const displayed = `bbt-autoexport-${ Translators.byId[selected.translatorID].label.replace(/ /g, '') }`
      for (const node of (Array.from(details!.getElementsByClassName('bbt-autoexport-options')) as unknown[] as XUL.Element[])) {
        node.style.display = node.classList.contains(displayed) ? 'initial' : 'none'
      }

      for (const node of Array.from(details!.querySelectorAll('*[data-ae-field]'))) {
        const field = node.getAttribute('data-ae-field')

        switch (field) {
          case 'type':
            (node as unknown as XUL.Textbox).value = `${ l10n.localize(`better-bibtex_preferences_auto-export_type_${ selected.type }`) }:`
            break

          case 'name':
            (node as unknown as XUL.Textbox).value = this.name(selected, 'long')
            break

          case 'updated':
            (node as unknown as XUL.Textbox).value = `${ new Date(selected.updated) }`
            break

          case 'translator':
            (node as unknown as XUL.Textbox).value = Translators.byId[selected.translatorID].label
            break

          case 'path':
            (node as unknown as XUL.Textbox).value = selected[field]
            break

          case 'exportNotes':
          case 'useJournalAbbreviation':
          case 'asciiBibTeX':
          case 'bibtexParticleNoOp':
          case 'asciiBibLaTeX':
          case 'biblatexExtendedNameFormat':
          case 'recursive':
          case 'biblatexAPA':
          case 'biblatexChicago':
            (node as unknown as XUL.Checkbox).checked = selected[field]
            break

          case 'DOIandURL':
          case 'bibtexURL':
            (node as unknown as XUL.MenuList).value = selected[field]
            break

          case 'cacherate':
          case 'status':
            // always set below on refresh
            break

          default:
            throw new Error(`Unexpected field in auto-export refresh: ${ field }`)
        }
      }
    }

    const status = details!.querySelector("*[data-ae-field='status']")! as unknown as XUL.Textbox
    const progress = AutoExport.progress.get(selected.path)
    if (selected.status === 'running' && typeof progress === 'number') {
      status.value = progress < 0 ? `${ icons.running } ${ this.status?.preparing || 'preparing' } ${ -progress }%` : `${ icons.running } ${ progress }%`
    }
    else {
      const icon: string = {
        running: icons.running,
        done: icons.check,
        scheduled: icons.waiting,
        error: icons.error,
        preparing: `${ icons.running }${ icons.waiting }`,
      }[selected.status] || selected.status

      status.value = `${ icon } ${ selected.error || '' }`.trim()
    }

    const cacherate = details!.querySelector("*[data-ae-field='cacherate']")! as unknown as XUL.Textbox
    cacherate.value = `${ Cache.rate[selected.path] || 0 }%`
  }

  public async remove() {
    const menulist: XUL.MenuList = this.document!.querySelector('#bbt-prefs-auto-export-select') as unknown as XUL.MenuList
    if (!menulist.selectedItem) return

    // @ts-expect-error TS2345 https://github.com/windingwind/zotero-types/issues/97
    if (!Services.prompt.confirm(null, l10n.localize('better-bibtex_auto-export_delete'), l10n.localize('better-bibtex_auto-export_delete_confirm'))) return

    const path = menulist.selectedItem.getAttribute('value')!
    await Cache.Exports.dropAutoExport(path, true)
    AutoExport.remove(path)
    this.refresh()
  }

  public run() {
    const menulist: XUL.MenuList = this.document!.querySelector('#bbt-prefs-auto-export-select') as unknown as XUL.MenuList
    if (!menulist.selectedItem) return

    AutoExport.run(menulist.selectedItem.getAttribute('value')!)
    this.refresh()
  }

  public async edit(node) {
    let path: string
    if (!(path = node.getAttribute('data-ae-path'))) {
      const menulist: XUL.MenuList = this.document!.querySelector('#bbt-prefs-auto-export-select') as unknown as XUL.MenuList
      path = menulist.selectedItem.getAttribute('value')!
    }

    await Cache.Exports.dropAutoExport(path, false)

    let value: number | boolean | string | undefined
    let disable: 'biblatexChicago' | 'biblatexAPA' | undefined

    const field = node.getAttribute('data-ae-field')
    switch (field) {
      case 'exportNotes':
      case 'useJournalAbbreviation':
      case 'asciiBibTeX':
      case 'bibtexParticleNoOp':
      case 'asciiBibLaTeX':
      case 'biblatexExtendedNameFormat':
      case 'recursive':
      case 'biblatexAPA':
      case 'biblatexChicago':
        value = node.checked
        if (node.checked && field === 'biblatexAPA') {
          disable = 'biblatexChicago'
        }
        else if (node.checked && field === 'biblatexChicago') {
          disable = 'biblatexAPA'
        }
        break

      case 'DOIandURL':
      case 'bibtexURL':
        value = node.value
        break
    }
    if (typeof value === 'undefined') {
      log.error('edit autoexport: unexpected field', field)
    }
    else {
      AutoExport.edit(path, field, value)
      if (disable) AutoExport.edit(path, disable, false)
      this.refresh()
    }
  }

  private collection(id: number | string, form: 'long' | 'short'): string {
    if (typeof id === 'string') id = parseInt(id)
    if (isNaN(id)) return ''
    const coll = Zotero.Collections.get(id)
    if (!coll) return ''

    if (form === 'long') {
      return `${this.collection(coll.parentID, form)} / ${coll.name}`
    }
    else {
      const lib = Zotero.Libraries.get(coll.libraryID)

      return `${lib ? lib.name : `:${coll.libraryID}`} : ${coll.name}`
    }
  }

  private name(ae: { type: string; id: number; path: string }, form: 'long' | 'short'): string {
    switch (ae.type) {
      case 'library': {
        const lib = Zotero.Libraries.get(ae.id)
        return lib ? lib.name : ''
      }

      case 'collection':
        return this.collection(ae.id, form)

      default:
        return ae.path
    }
  }
}

export const PrefPane = new class $PrefPane {
  public autoexport = AutoExportPane
  #window: Window | undefined

  private timer: ReturnType<typeof setInterval> | undefined

  public get window(): Window | undefined {
    if (this.#window?.closed) this.#window = undefined
    if (this.#window?.document.readyState !== 'complete') return undefined
    return this.#window
  }
  public set window(win: Window) {
    this.#window = win
  }
  public get document() {
    return this.window?.document
  }

  public async exportPrefs(): Promise<void> {
    const fp = new FilePicker
    fp.init(this.window || Zotero.getMainWindow(), Zotero.getString('fileInterface.export'), fp.modeSave)
    fp.defaultExtension = 'json'
    fp.appendFilter('BBT JSON file', '*.json')

    const rv = await fp.show()
    let file = rv === fp.returnOK || rv === fp.returnReplace ? fp.file || '' : ''
    if (!file) return
    if (!file.match(/.json$/)) file = `${file}.json`

    const clear = {
      exportDir: undefined,
      exportPath: undefined,
      keepUpdated: undefined,
      worker: undefined,
    }
    Zotero.File.putContents(Zotero.File.pathToFile(file), JSON.stringify({
      config: {
        options: Zotero.BetterBibTeX.exportOptions.map(eo => ({ ...eo.displayOptions, clear })),
        preferences: Preference.all,
      },
    }, null, 2))
  }

  public async importPrefs(): Promise<void> {
    const fp = new FilePicker
    fp.init(this.window || Zotero.getMainWindow(), Zotero.getString('fileInterface.import'), fp.modeOpen)
    fp.appendFilter('BBT JSON file', '*.json')

    const rv = await fp.show()
    const preferences: { path: string; contents?: string; parsed?: any } = {
      path: rv === fp.returnOK || rv === fp.returnReplace ? fp.file || '' : '',
    }
    if (!preferences.path) return

    try {
      preferences.contents = (await Zotero.File.getContentsAsync(preferences.path, 'utf-8')) as string
    }
    catch {
      flash(`could not read contents of ${ preferences.path }`)
      return
    }

    try {
      preferences.parsed = JSON.parse(preferences.contents)
    }
    catch {
      flash(`could not parse contents of ${ preferences.path }`)
      return
    }

    if (typeof preferences.parsed?.config?.preferences !== 'object' && !Array.isArray(preferences.parsed.items)) {
      flash(`no preferences or items in ${ preferences.path }`)
      return
    }

    try {
      for (let [ pref, value ] of Object.entries(preferences.parsed.config.preferences || {})) {
        if (pref === 'citekeyFormatEditing') continue
        if (pref === 'citekeyFormat') pref = 'citekeyFormatEditing'

        if (typeof value === 'undefined' || typeof value !== typeof preferenceDefaults[pref]) {
          flash(`Invalid ${ typeof value } value for ${ pref }, expected ${ preferenceDefaults[pref] }`)
        }
        else if (Preference[pref] !== value) {
          Preference[pref] = value
          flash(`${ pref } set`, `${ pref } set to ${ JSON.stringify(value) }`)
        }
      }
    }
    catch (err) {
      flash((err as any).message)
    }
  }

  public checkCitekeyFormat(): void {
    if (!this.window || Zotero.BetterBibTeX.starting) return // itemTypes not available yet

    const error = Formatter.test(Preference.citekeyFormatEditing || Preference.citekeyFormat)
    const editing = this.document!.getElementById('bbt-preferences-citekeyFormatEditing')!
    editing.classList[error ? 'add' : 'remove']('bbt-prefs-error')
    editing.setAttribute('title', error)
    editing.setAttribute('tooltip', 'html-tooltip')

    const msg = this.document!.getElementById('bbt-citekeyFormat-error') as HTMLInputElement
    msg.value = error
    msg.style.display = error ? 'initial' : 'none'

    const active = this.document!.getElementById('bbt-preferences-citekeyFormat')!
    const label = this.document!.getElementById('bbt-label-citekeyFormat')!
    active.style.display = label.style.display = Preference.citekeyFormat === Preference.citekeyFormatEditing ? 'none' : 'initial'

    if (!error) Formatter.update([ Preference.citekeyFormatEditing, Preference.citekeyFormat ])

    const preview = this.document!.getElementById('bbt-citekey-preview') as HTMLInputElement
    preview.style.display = 'initial'
    const azp = Zotero.getActiveZoteroPane()
    if (azp) {
      const previews = azp
        .getSelectedItems()
        .slice(0, 10)
        .map(item => Zotero.BetterBibTeX.KeyManager.propose(item))
        .map(key => key) || []
      preview.value = previews.join(', ')
    }
  }

  public checkPostscript(): void {
    if (!this.window) return

    let error = ''
    try {
      // don't care about the return value, just if it throws an error
      new Function(Preference.postscript)
    }
    catch (err) {
      log.error('PrefPane.checkPostscript: error compiling postscript:', err)
      error = `${ err }`
    }

    const postscript = this.document!.getElementById('bbt-postscript')!
    postscript.setAttribute('style', (error ? '-moz-appearance: none !important; background-color: DarkOrange' : ''))
    postscript.setAttribute('title', error)
    postscript.setAttribute('tooltip', 'html-tooltip')
    this.document!.getElementById('bbt-cache-warn-postscript')!.hidden = !Preference.postscript.includes('Translator.options.exportPath')
  }

  public async cacheReset(): Promise<void> {
    Preference.cacheDelete = true
    await Cache.drop()
  }

  public load(win: Window): void {
    this.#window = win

    win.document.addEventListener('command', event => {
      const element = event.target as Element
      switch (element.getAttribute('data-bbt-command')) {
        case 'check-citekey-format':
          this.checkCitekeyFormat()
          break
        case 'export-prefs':
          void this.exportPrefs()
          break
        case 'import-prefs':
          void this.importPrefs()
          break
        case 'refresh-autoexport':
          this.autoexport.refresh()
          break
        case 'edit-autoexport':
          void this.autoexport.edit(element)
          break
        case 'remove-autoexport':
          void this.autoexport.remove()
          break
        case 'run-autoexport':
          this.autoexport.run()
          break
        case 'reset-cache':
          void this.cacheReset()
          break
      }
    })
    win.document.addEventListener('input', event => {
      if ((event.target as Element).id === 'bbt-postscript') this.checkPostscript()
    })
    win.document.addEventListener('click', event => {
      if ((event.target as Element).closest('[data-bbt-action="eta-template-link"]')) {
        Zotero.launchURL('https://retorque.re/zotero-better-bibtex/installation/preferences/export/#eta-template')
      }
    })

    win.addEventListener('unload', _event => {
      this.#window = undefined
      if (typeof this.timer !== 'undefined') {
        clearInterval(this.timer)
        this.timer = undefined
      }
    })

    this.document!.getElementById('bbt-chinese-splitname')!.toggleAttribute('disabled', !Preference.chinese)

    // startup is always profiled on non-release builds, regardless of the preference
    if (!release) {
      const profileStartup = this.document!.getElementById('bbt-preferences-profile-startup') as HTMLInputElement
      profileStartup.checked = true
      profileStartup.disabled = true
    }

    this.autoexport.load()

    this.document!.getElementById('bbt-preferences-quickcopy')!.addEventListener('command', () => this.showQuickCopyDetails())
    this.showQuickCopyDetails()

    this.checkCitekeyFormat()
    this.checkPostscript()
    this.refresh()
    if (typeof this.timer === 'undefined') this.timer = setInterval(this.refresh.bind(this), 500)
  }

  private showQuickCopyDetails() {
    const quickcopy = 'bbt-preferences-quickcopy-details'
    const selected = `${ quickcopy }-${ Zotero.Prefs.get('translators.better-bibtex.quickCopyMode') }`
    for (const details of ([...this.document!.querySelectorAll(`.${ quickcopy }`)] as HTMLElement[])) {
      details.style.display = details.id === selected ? 'initial' : 'none'
    }
  }

  public refresh(): void {
    if (!this.window) return
    this.showQuickCopyDetails()
    this.autoexport.refresh()
  }
}
