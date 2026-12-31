/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/only-throw-error, @typescript-eslint/require-await */

import { getItemAsync, getItemsAsync } from './get-items-async'
import { AUXScanner } from './aux-scanner'
import { AutoExport } from './auto-export'
import { Translators } from './translators'
import { get as getCollection } from './collection'
import * as Library from './library'
import { log } from './logger'
import { Preference } from './prefs'
import { orchestrator } from './orchestrator'
import { Server } from './server'
import type { CitekeyRecord } from './key-manager'
import { strcmp } from './string-compare'
import { clone } from './object'
import omit from 'lodash.omit'

import * as BBT from '../gen/build'

import { methods } from '../gen/api/json-rpc'

const OK = 200

const PARSE_ERROR = -32700 // Invalid JSON was received by the server.
const INVALID_REQUEST = -32600 // The JSON sent is not a valid Request object.
const METHOD_NOT_FOUND = -32601 // The method does not exist / is not available.
const INVALID_PARAMETERS = -32602 // Invalid method parameter(s).
const INTERNAL_ERROR = -32603 // Internal JSON-RPC error.

function getStyle(id: string): any {
  const style = Zotero.Styles.get(id)
  if (!style) throw new Error(`CSL style ${ JSON.stringify(id) } not found`)
  return style
}

function byKeys(citekeys: string[]): (key: CitekeyRecord) => boolean {
  citekeys = citekeys.map(citekey => citekey.replace('@', ''))
  const different = strcmp[Preference.citekeyCaseInsensitive ? 'base' : 'variant']

  return (key: CitekeyRecord): boolean => citekeys.find(citekey => !different(citekey, key.citationKey)) as unknown as boolean
}
function byKey(citekey: string): (key: CitekeyRecord) => boolean {
  return byKeys([citekey])
}

function find(library?: string | number): (citationKey: string) => number | undefined {
  if (typeof library === 'undefined') library = Zotero.Libraries.userLibraryID
  const libraryID = library === '*' ? undefined : getLibraryID(library)

  return (citationKey: string): number | undefined => {
    const matchKey = byKey(citationKey)
    return Zotero.BetterBibTeX.KeyManager.any(_ => (library === '*' || _.libraryID === libraryID) && matchKey(_))?.itemID
  }
}

export class NSCollection {
  /**
   * Scan an AUX file for citekeys and populate a Zotero collection from them. The target collection will be cleared if it exists.
   *
   * @param collection  The forward-slash separated path to the collection. The first part of the path must be the library name, or empty (`//`); empty is your personal library. Intermediate collections that do not exist will be created as needed.
   * @param aux         The absolute path to the AUX file on disk
   *
   */
  public async scanAUX(collection: string, aux: string): Promise<{ libraryID: number; key: string }> {
    const { libraryID, key } = await getCollection(collection, true)
    await AUXScanner.scan(aux, { collection: { libraryID, key, replace: true }})
    return { libraryID, key }
  }
}

export class NSAutoExport {
  /**
   * Add an auto-export for the given collection. The target collection will be created if it does not exist
   *
   * @param collection                             The forward-slash separated path to the collection. The first part of the path must be the library name, or empty (`//`); empty is your personal library. Intermediate collections that do not exist will be created as needed.
   * @param translator                             The name or GUID of a BBT translator
   * @param path                                   The absolute path to which the collection will be auto-exported
   * @param displayOptions                         Options which you would be able to select during an interactive export; `exportNotes`, default `false`, and `useJournalAbbreviation`, default `false`
   * @param replace                                Replace the auto-export if it exists, default `false`
   * @returns                                      Collection ID of the target collection
   */
  public async add(collection: string, translator: string, path: string, displayOptions: Record<string, boolean> = {}, replace = false): Promise<{ libraryID: number; key: string; id: number }> {
    const translatorID = Translators.getTranslatorId(translator)
    if (!Translators.byId[translatorID]) throw { code: INVALID_PARAMETERS, message: `Unknown translator '${ translator }'` }

    const coll = await getCollection(collection, true)

    const ae = AutoExport.get(path)
    if (ae && ae.translatorID === translatorID && ae.type === 'collection' && ae.id === coll.id) {
      AutoExport.schedule(ae.type, [ae.id])
    }
    else if (ae && !replace) {
      throw { code: INVALID_PARAMETERS, message: 'Auto-export exists with incompatible parameters, but no \'replace\' was requested' }
    }
    else {
      await AutoExport.add({
        enabled: true,
        type: 'collection',
        id: coll.id,
        path,
        status: 'done',
        recursive: false,
        created: Date.now(),
        updated: Date.now(),
        error: '',
        translatorID,
        exportNotes: displayOptions.exportNotes,
        useJournalAbbreviation: displayOptions.useJournalAbbreviation,
      }, true)
    }

    return { libraryID: coll.libraryID, key: coll.key, id: coll.id }
  }
}

export class NSUser {
  /**
   * List the libraries (also known as groups) the user has in Zotero
   *
   * @param includeCollections Wether or not the result should include a list of collection for each library (default is false)
   */
  public async groups(includeCollections?: boolean): Promise<{ id: number; name: string; collections: null | any[] }[]> {
    return Zotero.Libraries
      .getAll()
      .map(lib => ({
        id: lib.libraryID,
        name: lib.name,
        collections: includeCollections ? Zotero.Collections.getByLibrary(lib.libraryID, true) : null,
      }))
  }
}

function isNumber(v: string | number | undefined) {
  switch (typeof v) {
    case 'number': return true
    case 'string': return Boolean(v.match(/^\d+$/))
    default: return false
  }
}
function getLibraryID(term: string | number | undefined): number {
  const library = Library.get([
    { field: 'name', value: typeof term === 'string' ? term : undefined },
    { field: 'libraryID', value: isNumber(term) ? term : undefined },
    { field: 'groupID', value: isNumber(term) ? term : undefined },
  ])
  if (!library) throw new Error(`could not find library ${term}`)
  return library.libraryID
}

export class NSItem {
  /**
   * Search for items in Zotero.
   *
   * Examples
   *
   * - search('') or search([]): return every entries
   * - search('Zotero'): quick search for 'Zotero'
   * - search([['title', 'contains', 'Zotero']]): search for 'Zotero' in the Title
   * - search([['library', 'is', 'My Library']]): search for entries in 'My Library'
   *   (this function try to resolve the string 'My Library' into is own libraryId number)
   * - search([['ignore_feeds']]): custom action for ignoring the feeds
   * - search([['ignore_feeds'], ['quicksearch-titleCreatorYear', 'contains', 'Zotero']]): quick search for 'Zotero' ignoring the Feeds
   * - search([['creator', 'contains', 'Johnny'], ['title', 'contains', 'Zotero']]): search for entries with Creator 'Johnny' AND Title 'Zotero'
   * - search([['joinMode', 'any'], ['creator', 'contains', 'Johnny'], ['title', 'contains', 'Zotero']]): search for entries with Creator 'Johnny' OR Title 'Zotero'
   * - search([['joinMode', 'any'], ['creator', 'contains', 'Johnny'], ['title', 'contains', 'Zotero'], ['creator', 'contains', 'Smith', true]]): search for entries with (Creator 'Johnny' OR Title 'Zotero') AND (Creator 'Smith')
   *
   * @param terms  Single string as typed into the search box in Zotero (search for Title Creator Year)
   *               Array of tuples similar as typed into the advanced search box in Zotero
   *               (https://github.com/zotero/zotero/blob/9971f15e617f19f1bc72f8b24bb00b72d2a4736f/chrome/content/zotero/xpcom/data/searchConditions.js#L72-L610)
   */
  public async search(
    terms: string | ([string] | [string, string] | [string, string, string | number] | [string, string, string | number, boolean])[],
    library?: string | number
  ): Promise<any> {
    const search = new Zotero.Search

    if (!terms.length) {
      // empty string or empty array
    }
    else if (typeof terms === 'string') {
      // Custom action for only string.
      // Similar behavior as quicksearch-titleCreateorYear, but search also in citationKey and ignore feeds and attachments

      // Ignore Feeds
      for (const feed of Zotero.Feeds.getAll()) {
        search.addCondition('libraryID', 'isNot', feed.libraryID)
      }

      // Do not list attachments
      search.addCondition('itemType', 'isNot', 'attachment')

      if (typeof library !== 'undefined' && library !== '*') {
        try {
          search.addCondition('libraryID', 'is', getLibraryID(library))
        }
        catch {
          throw new Error(`library ${ JSON.stringify(library) } not found`)
        }
      }

      search.addCondition('groupStart', 'true', '')
      search.addCondition('joinMode', 'any')
      // Credit #2740
      const fields = [
        // search the quicksearch-titleCreatorYear fields
        'title',
        'publicationTitle',
        'shortTitle',
        'court',
        'year',

        // plus the citationKey
        'citationKey',
      ]
      for (const field of fields) {
        search.addCondition(field, 'contains', terms, false)
      }
      search.addCondition('groupEnd', 'true', '')
    }
    else {
      blk: for (const term of terms) {
        // Custom Actions
        if ((term.length === 1)) {
          switch (term[0]) {
            case 'ignore_feeds': {
              for (const feed of Zotero.Feeds.getAll()) {
                search.addCondition('libraryID', 'isNot', feed.libraryID)
              }
              continue blk
            }
          }
        }
        // libraryId can be provided as Library Name
        else if ((term.length >= 3) && (term[0] === 'libraryID')) {
          try {
            term[2] = getLibraryID(term[2])
          }
          catch {
            throw new Error(`library ${ JSON.stringify(term[2]) } not found`)
          }
        }
        // @ts-expect-error I don't know why this spread fails type checking
        search.addCondition(...term)
      }
    }

    const ids = new Set(await search.search())

    const items = await getItemsAsync(Array.from(ids))
    const libraries = {}

    return items.map(item => {
      if (!libraries[item.libraryID]) {
        const lib = Zotero.Libraries.get(item.libraryID)
        libraries[item.libraryID] = lib ? lib.name : `library#${item.libraryID}`
      }

      return {
        ...Zotero.Utilities.Item.itemToCSLJSON(item),
        library: libraries[item.libraryID],
        citekey: Zotero.BetterBibTeX.KeyManager.get(item.id)?.citationKey || '',
      }
    })
  }

  /**
   * List attachments for an item with the given citekey
   *
   * @param citekey  The citekey to search for
   * @param library  The libraryID to search in (optional). Pass `*` to search across your library and all groups.
   */
  public async attachments(citekey: string, library?: string | number): Promise<any> {
    const citationKey = citekey.replace(/^@/, '')
    const libraryID = library === '*' ? undefined : getLibraryID(library)
    const key = Zotero.BetterBibTeX.KeyManager.any(_ => _.citationKey === citationKey && (library === '*' || _.libraryID === libraryID))

    if (!key) throw { code: INVALID_PARAMETERS, message: `${ citekey } not found` }
    const item = await getItemAsync(key.itemID)
    const attachments = await getItemsAsync(item.getAttachments())
    const output: Record<string, any>[] = []

    for (const att of attachments) {
      const data: Record<string, any> = {
        open: `zotero://open-pdf/${Zotero.API.getLibraryPrefix(item.libraryID || Zotero.Libraries.userLibraryID)}/items/${att.key}`,
        path: att.getFilePath(),
      }

      if (att.isFileAttachment()) {
        const rawAnnotations = att.getAnnotations()

        if (rawAnnotations.length) {
          const annotations: Record<string, any>[] = []

          for (const raw of rawAnnotations) {
            const annot = raw.toJSON()

            if (annot.annotationType === 'image') {
              if (!await Zotero.Annotations.hasCacheImage(raw)) {
                await Zotero.PDFWorker.renderAttachmentAnnotations(raw.parentID)
              }
              annot.annotationImagePath = Zotero.Annotations.getCacheImagePath(raw)
            }

            if (annot.annotationPosition && typeof annot.annotationPosition === 'string') {
              annot.annotationPosition = JSON.parse(annot.annotationPosition)
            }

            annotations.push(annot)
          }

          data.annotations = annotations
        }
      }

      output.push(data)
    }

    return output
  }

  /**
   * Fetch the collections containing a range of citekeys
   *
   * @param citekeys An array of citekeys
   * @param includeParents Include all parent collections back to the library root
   */
  public async collections(citekeys: string[], includeParents?: boolean): Promise<Record<string, { key: string; name: string }>> {
    const keys = Zotero.BetterBibTeX.KeyManager.all(byKeys(citekeys))
    if (!keys.length) throw { code: INVALID_PARAMETERS, message: `zero matches for ${ citekeys.join(',') }` }

    const seen: Record<string, any> = {}
    const recurseParents = (libraryID: number, key: string): string => {
      if (!seen[key]) {
        let col = (Zotero.Collections.getByLibraryAndKey(libraryID, key) || null)?.toJSON()

        if (col) {
          col = clone(col)
        }
        else {
          return ''
        }

        if (col.parentCollection) {
          col.parentCollection = recurseParents(libraryID, col.parentCollection)
        }

        seen[key] = omit(col, [ 'relations', 'version' ])
      }

      return seen[key]
    }

    const collections = {}
    for (const key of keys) {
      const item = await getItemAsync(key.itemID)
      collections[key.citationKey] = item.getCollections().map(id => {
        const maybeCol = Zotero.Collections.get(id)
        if (!maybeCol) return undefined
        const col = clone(maybeCol.toJSON())

        seen[id] = col

        if (includeParents && col.parentCollection) {
          col.parentCollection = recurseParents(item.libraryID, col.parentCollection)
        }

        return omit(col, [ 'relations', 'version' ])
      })
    }

    return collections
  }

  /**
   * Fetch the notes for a range of citekeys
   *
   * @param citekeys An array of citekeys
   */
  public async notes(citekeys: string[]): Promise<Record<string, { note: string }[]>> {
    const keys = Zotero.BetterBibTeX.KeyManager.all(byKeys(citekeys))
    if (!keys.length) throw { code: INVALID_PARAMETERS, message: `zero matches for ${ citekeys.join(',') }` }

    const notes = {}
    for (const key of keys) {
      const item = await getItemAsync(key.itemID)
      notes[key.citationKey] = (await getItemsAsync(item.getNotes())).map(note => note.getNote())
    }
    return notes
  }

  /**
   * Generate a bibliography for the given citekeys
   *
   * @param citekeys An array of citekeys
   * @param format   A specification of how the bibliography should be formatted
   * @param format.quickCopy    Format as specified in the Zotero quick-copy settings
   * @param format.contentType  Output as HTML or text
   * @param format.locale       Locale to use to generate the bibliography
   * @param format.id           CSL style to use
   *
   * @returns  A formatted bibliography
   */
  public async bibliography(citekeys: string[], format: { quickCopy?: boolean; contentType?: 'html' | 'text'; locale?: string; id?: string } = {}, library?: string | number): Promise<string> {
    const qc = format.quickCopy ? Zotero.QuickCopy.unserializeSetting(Zotero.Prefs.get('export.quickCopy.setting')) : {}
    delete format.quickCopy

    format = {
      contentType: 'text', // can be 'html'
      locale: '',
      id: '',
      ...qc,
      ...format,
    }

    if (!format.id) throw new Error('no style specified')
    if (!format.id.includes('/')) format.id = `http://www.zotero.org/styles/${ format.id }`
    getStyle(format.id)

    if (((format as any).mode || 'bibliography') !== 'bibliography') throw new Error(`mode must be bibliograpy, not ${ (format as any).mode }`)

    const resolve = find(library)
    const items = await getItemsAsync(citekeys.map(resolve).filter(itemID => typeof itemID === 'number'))

    const bibliography = Zotero.QuickCopy.getContentFromItems(items, { ...format, mode: 'bibliography' }, null, false)
    return bibliography[format.contentType || 'html']
  }

  /**
   * Fetch citationkeys given item keys
   *
   * @param item_keys  A list of [libraryID]:[itemKey] strings. If [libraryID] is omitted, 'My Library' is searched first; if the item key is not found there, the other libraries are searched and the citationkey is returned only when the item key matches in exactly one of them
   */
  public async citationkey(item_keys: string[] | 'selected'): Promise<Record<string, string>> {
    const keys = {}

    if (item_keys === 'selected') {
      for (const item of (Zotero.getActiveZoteroPane()?.getSelectedItems() || [])) {
        if (item.isFeedItem) continue
        if (item.isRegularItem()) {
          keys[item.key] = Zotero.BetterBibTeX.KeyManager.any(_ => _.libraryID === item.libraryID && _.itemKey === item.key)?.citationKey || null
        }
        else if (item.isAttachment() && typeof item.parentID === 'number') {
          keys[item.key] = Zotero.BetterBibTeX.KeyManager.any(_ => _.libraryID === item.libraryID && _.itemID === item.parentID)?.citationKey || null
        }
      }
      return keys
    }

    let libraryIDstr: string
    let libraryID: number
    let itemKey: string

    for (const key of item_keys) {
      if (key.includes(':')) {
        [ libraryIDstr, itemKey ] = key.split(':')
        libraryID = parseInt(libraryIDstr)
        if (isNaN(libraryID)) throw new Error(`Could not parse library ID from ${ key }`)

        keys[key] = Zotero.BetterBibTeX.KeyManager.any(_ => _.libraryID === libraryID && _.itemKey === itemKey)?.citationKey || null
      }
      else {
        itemKey = key

        // Unprefixed keys historically mean 'My Library', and item keys can
        // repeat between libraries, so My Library keeps priority. Callers
        // that cannot send a library prefix (eg RStudio's visual editor)
        // would otherwise never resolve group-library items, so fall back
        // to the other libraries when there is no match in My Library --
        // but only when the key is unambiguous there.
        const userMatch = Zotero.BetterBibTeX.KeyManager.any(_ => _.libraryID === Zotero.Libraries.userLibraryID && _.itemKey === itemKey)
        if (userMatch) {
          keys[key] = userMatch.citationKey || null
        }
        else {
          const otherMatches = Zotero.BetterBibTeX.KeyManager.all(_ => _.libraryID !== Zotero.Libraries.userLibraryID && _.itemKey === itemKey)
          keys[key] = otherMatches.length === 1 ? otherMatches[0].citationKey || null : null
        }
      }
    }

    return keys
  }

  /**
   * Regenerate citekeys from current item metadata. For each input citekey, the
    * underlying item's key is recomputed using the configured `citekeyFormat`.
   *
   * Useful when items were created in two phases — initial record from partial
   * metadata, enrichment landing later — and the key generated during phase one
   * no longer matches what current metadata would produce.
   *
   * Returns an old → new mapping per input citekey. The value is `null` only
   * when the input citekey cannot be resolved to an item. Otherwise the value
   * is the resulting citekey — equal to the input if the recomputed key is
   * unchanged, or the new citekey if it changed.
   *
   * Read-only library handling is deferred to #3430; until that lands, scope
   * the call to a writeable library via `library` to avoid touching read-only
   * items.
   *
   * Counterpart to the read-only `item.citationkey` lookup. Internally calls
   * the same `KeyManager.fill(..., { replace: true })` path the `Regenerate
   * BibTeX key` right-click menu item invokes.
   *
   * @param citekeys  Array of citekeys whose items should be regenerated.
   * @param library   The libraryID to search in (optional). Pass `*` to search across your library and all groups.
   */
  public async regenerate_key(citekeys: string[], library?: string | number): Promise<Record<string, string | null>> {
    if (typeof library === 'undefined') library = Zotero.Libraries.userLibraryID
    const libraryID = library === '*' ? undefined : getLibraryID(library)

    const result: Record<string, string | null> = {}
    const resolved: { citekey: string; itemID: number; oldKey: string }[] = []

    for (const citekey of citekeys) {
      const matchKey = byKey(citekey)
      const matched = Zotero.BetterBibTeX.KeyManager.any(_ => (library === '*' || _.libraryID === libraryID) && matchKey(_))
      if (!matched) {
        result[citekey] = null
        continue
      }
      resolved.push({ citekey, itemID: matched.itemID, oldKey: matched.citationKey })
    }

    if (!resolved.length) return result

    const items = await getItemsAsync(resolved.map(r => r.itemID))
    const eligible = items.filter(item => !item.isFeedItem && item.isRegularItem())
    const eligibleIDs = new Set(eligible.map(item => item.id))

    for (const r of resolved) {
      if (!eligibleIDs.has(r.itemID)) result[r.citekey] = r.oldKey
    }

    if (!eligible.length) return result

    await Zotero.BetterBibTeX.KeyManager.fill(eligible.map(item => item.id), { replace: true })

    for (const r of resolved) {
      if (!eligibleIDs.has(r.itemID)) continue
      result[r.citekey] = Zotero.BetterBibTeX.KeyManager.get(r.itemID)?.citationKey || r.oldKey
    }

    return result
  }

  /**
   * Generate an export for a list of citekeys
   *
   * @param citekeys      Array of citekeys
   * @param translator    BBT translator name or GUID
   * @param libraryID     ID of library to select the items from. When omitted, assume 'My Library'
   */
  public async export(citekeys: string[], translator: string, libraryID?: string | number): Promise<string> {
    libraryID = getLibraryID(libraryID)
    const keyMatch = byKeys(citekeys)
    const found = Zotero.BetterBibTeX.KeyManager.all(_ => _.libraryID === libraryID && keyMatch(_))

    const status: Record<string, number> = {}
    for (const citekey of citekeys) {
      status[citekey] = 0
    }
    for (const item of found) {
      status[item.citationKey] += 1
    }
    const error = { missing: [] as string[], duplicates: [] as string[] }
    for (const [ citekey, n ] of Object.entries(status)) {
      switch (n) {
        case 0:
          error.missing.push(citekey)
          break
        case 1:
          break
        default:
          error.duplicates.push(citekey)
          break
      }
    }

    if (error.missing.length || error.duplicates.length) {
      const message = [
        error.missing.length ? `not found: ${ error.missing.join(', ') }` : '',
        error.duplicates.length ? `duplicates found: ${ error.duplicates.join(', ') }` : '',
      ].filter(msg => msg).join('\n')
      throw { code: INVALID_PARAMETERS, message }
    }

    return await Translators.queueJob({
      translatorID: Translators.getTranslatorId(translator),
      displayOptions: { worker: true },
      scope: { type: 'items', items: await getItemsAsync(found.map(key => key.itemID)) },
    })
  }

  /**
   * Generate an export for a list of citekeys, tailored for the pandoc zotero filter
   *
   * @param citekeys      Array of citekeys
   * @param asCSL         Return the items as CSL
   * @param libraryID     ID of library to select the items from. When omitted, assume 'My Library'
   */
  public async pandoc_filter(citekeys: string[], asCSL: boolean, libraryID?: string | number | string[], style?: string, locale?: string): Promise<any> {
    citekeys = [...(new Set(citekeys))]
    const result: { errors: Record<string, number>; items: Record<string, any> } = { errors: {}, items: {}}

    const libraryIDs: Set<number> = new Set(Array.isArray(libraryID) ? libraryID.map(getLibraryID) : [ getLibraryID(libraryID) ])
    const itemIDs: number[] = []

    for (const citationKey of citekeys) {
      const keyMatch = byKey(citationKey)
      const found = Zotero.BetterBibTeX.KeyManager.all(_ => libraryIDs.has(_.libraryID) && keyMatch(_))
      if (found.length === 1) {
        itemIDs.push(found[0].itemID)
      }
      else {
        result.errors[citationKey] = found.length
      }
    }

    if (!itemIDs.length) return result

    const items = await getItemsAsync(itemIDs)

    if (asCSL) {
      // I need the cleanup BCJ does
      const csl = JSON.parse(await Translators.queueJob({
        translatorID: Translators.getTranslatorId('Better CSL JSON'),
        displayOptions: { worker: true, custom: true },
        scope: { type: 'items', items },
      }))

      style = style || 'apa'
      if (!style.includes('/')) style = `http://www.zotero.org/styles/${ style }`
      locale = locale || Zotero.Prefs.get('export.quickCopy.locale') as string
      const citeproc = getStyle(style).getCiteProc(locale)

      for (const item of csl) {
        result.items[item['citation-key']] = item

        let [ authorDate, date ] = [ false, true ].map(suppress => {
          citeproc.updateItems([item.custom.itemID])
          const citation = {
            citationItems: [{ id: item.custom.itemID, 'suppress-author': suppress }],
            properties: {},
          }
          return citeproc.previewCitationCluster(citation, [], [], 'text') as string
        })

        while (authorDate.length && date.length && authorDate[0] === date[0] && !authorDate.endsWith(date)) {
          authorDate = authorDate.slice(1)
          date = date.slice(1)
        }

        if (authorDate.endsWith(date)) {
          item.custom.author = authorDate.replace(date, '').replace(/\s*,\s*$/, '')
        }
        else {
          item.custom.author = items.find(i => i.id === item.custom.itemID)?.getField('firstCreator')
          item.custom.author = item.custom.author || [ 'author', 'creators', 'reporter' ]
            .map(cr => item[cr] as { literal: string; family: string } [])
            .find(cr => cr)
            ?.map(cr => cr.literal || cr.family)
            .filter(cr => cr)
            .join(', ')
            .replace(/(, )(?!.*\1)/, ' and ')
          item.custom.author = item.custom.author || ''
        }
      }

      try {
        citeproc.free()
      }
      catch (err) {
        log.error('pandoc_filter: soft error on citeproc.free()', err)
      }
    }
    else {
      for (const item of items.map(i => Zotero.Utilities.Internal.itemToExportFormat(i, false, true))) {
        result.items[item.citationKey] = item
      }
    }

    return result
  }
}

export class NSViewer {
  /**
   * Open the PDF associated with an entry with a given id.
   * the id can be retrieve with e.g. item.search("mypdf") -> result[0].id
   *
   * @param id      id in the form of http://zotero.org/users/12345678/items/ABCDEFG0
   * @param page    Page Number, counting from zero
   */
  public async viewPDF(id: string, page: number): Promise<void> {
    const item = await Zotero.URI.getURIItem(id)
    if (!item) throw { code: INVALID_PARAMETERS, message: `invalid URI ${ id }` }
    let attachments = await item.getBestAttachments()

    attachments = attachments.filter(x => x.isPDFAttachment())

    if (!attachments.length) throw { code: INVALID_PARAMETERS, message: `no PDF found for URI ${ id }` }
    return await Zotero.OpenPDF.openToPage(attachments[0], page + 1)
  }
}

export class NSAPI {
  /**
   * Returns the Zotero and BetterBibTeX version to show the JSON-RPC API is ready.
   */
  public async ready(): Promise<{ zotero: string; betterbibtex: string }> {
    return { zotero: Zotero.version, betterbibtex: BBT.version }
  }
}

const api = new class API {
  public $user = new NSUser
  public $item = new NSItem
  public $items: NSItem
  public $collection = new NSCollection
  public $autoexport = new NSAutoExport
  public $viewer = new NSViewer
  public $api = new NSAPI

  constructor() {
    this.$items = this.$item
  }

  private invalid(message) {
    return {
      jsonrpc: '2.0',
      error: {
        code: INVALID_PARAMETERS,
        message,
      },
      id: null,
    }
  }
  public async handle(request) {
    if (!this.validRequest(request)) return { jsonrpc: '2.0', error: { code: INVALID_REQUEST, message: 'Invalid Request' }, id: null }

    const [ namespace, methodName ] = request.method.split('.')
    const method = this[`$${ namespace }`]?.[methodName]
    if (!method) return { jsonrpc: '2.0', error: { code: METHOD_NOT_FOUND, message: `Method not found: ${ request.method }` }, id: null }
    const schema = methods[request.method]
    if (!schema) return { jsonrpc: '2.0', error: { code: METHOD_NOT_FOUND, message: `Method schema not found: ${ request.method }` }, id: null }

    if (!request.params) request.params = []
    if (!Array.isArray(request.params)) {
      const params = request.params
      request.params = schema.parameters.map(_ => undefined)
      for (const [k, v] of Object.entries(params)) {
        const i = schema.parameters.indexOf(k)
        if (i < 0) return this.invalid(`unsupported argument ${k} for ${method}`)
        request.params[i] = v
      }
    }

    const errors = schema.parameters.map((p, i) => {
      const v = request.params[i]
      if (schema.required.includes(p) && typeof v === 'undefined') return `required argument ${p} missing`
      if (typeof v === 'undefined') return
      if (!schema.validate[p](v)) return schema.validate[p].errors as string[]
    }).filter((_?: string[]) => _) as string[][]
    if (errors.length) return this.invalid(JSON.stringify(errors))

    try {
      return { jsonrpc: '2.0', result: await method(...request.params), id: request.id || null }
    }
    catch (err) {
      log.error('JSON-RPC:', err, (err as any).stack)
      if ((err as any).code) {
        return { jsonrpc: '2.0', error: { code: (err as any).code, message: (err as any).message }, id: null }
      }
      else {
        return { jsonrpc: '2.0', error: { code: INTERNAL_ERROR, message: `${ err }` }, id: null }
      }
    }
  }

  private validRequest(req) {
    if (typeof req !== 'object') return false
    if (req.jsonrpc !== '2.0') return false
    if (typeof req.method !== 'string') return false
    return true
  }
}

class Handler {
  public supportedMethods = [ 'GET', 'POST' ]
  public supportedDataTypes = ['application/json']
  public permitBookmarklet = false

  public async init(request) {
    const query = Server.queryParams(request)
    await Zotero.BetterBibTeX.ready

    try {
      if (request.method === 'GET') request.data = JSON.parse(query[''])

      const response = await (Array.isArray(request.data) ? Promise.all(request.data.map(req => api.handle(req))) : api.handle(request.data))
      return [ OK, 'application/json', JSON.stringify(response) ]
    }
    catch (err) {
      return [ OK, 'application/json', JSON.stringify({ jsonrpc: '2.0', error: { code: PARSE_ERROR, message: `Parse error: ${ err } in ${ request.data }` }, id: null }) ]
    }
  }
}

export function startup(): void {
  orchestrator.add({
    id: 'json-rpc',
    description: 'JSON-RPC endpoint',
    needs: ['translators'],

    startup: async () => {
      Server.register('/better-bibtex/json-rpc', Handler)
      Server.startup()
    },

    shutdown: async () => {
      Server.shutdown()
    },
  })
}
