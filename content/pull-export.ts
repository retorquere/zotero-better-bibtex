/* eslint-disable @typescript-eslint/no-unsafe-return */
const OK = 200
const SERVER_ERROR = 500
const NOT_FOUND = 404
// const CONFLICT = 409
const BAD_REQUEST = 400

import { uri } from './escape'
import { selectedLibraryID } from './library'
import { selectedCollection } from './collection'

function nullify(obj) {
  return obj ? obj : undefined
}
export function showURLs(mode: 'collection' | 'library', selection?: { collection?: Zotero.Collection; libraryID?: number }): void {
  let collection: Zotero.Collection | undefined = mode === 'collection' ? (selection ? selection.collection : selectedCollection()) : undefined
  const libraryID = mode === 'collection' ? collection?.libraryID : (selection ? selection.libraryID : selectedLibraryID())
  const library = nullify(typeof libraryID === 'number' ? Zotero.Libraries.get(libraryID) : undefined)

  if (typeof library === 'undefined' || (mode === 'collection' && typeof collection === 'undefined')) return

  const root = `http://127.0.0.1:${Zotero.Prefs.get('httpServer.port')}/better-bibtex/export?`
  const params = {
    url: {
      long: root,
      short: root,
    },
  }

  if (library.groupID) {
    params.url.short += `/group;id:${library.groupID}`
    params.url.long += `/group;name:${uri.encode(library.name)}`
  }
  else {
    params.url.short += `/library;id:${library.libraryID}`
    params.url.long += `/library;name:${uri.encode(library.name)}`
  }

  if (mode === 'collection') {
    params.url.short += `/collection;key:${collection!.key}/${collection!.name}`

    let path = `/${uri.encode(collection!.name)}`
    while (collection && typeof collection.parentID === 'number') {
      collection = Zotero.Collections.get(collection.parentID) || undefined
      if (collection) path = `/${uri.encode(collection.name)}${path}`
    }
    params.url.long += `/collection${path}`
  }
  else {
    params.url.short += `/${uri.encode(library.name) || 'library'}`
    params.url.long += `/${uri.encode(library.name) || 'library'}`
  }

  Zotero.getMainWindow().openDialog('chrome://zotero-better-bibtex/content/server-url.xhtml', '', 'chrome,dialog,centerscreen,modal', params)
}

import { Translators } from './translators'
import * as Collection from './collection'
import * as Library from './library'
import { getItemsAsync } from './get-items-async'
import { fromPairs, clone } from './object'
import { orchestrator } from './orchestrator'
import { Server } from './server'
import { log } from './logger'
import { Preferences } from '../gen/preferences/meta'

function displayOptions(request) {
  const query = Server.queryParams(request)
  if (!query.worker) query.worker = 'y'

  const options = clone(request.data || {})
  if (request.data?.config?.preferences) options.cache = false
  for (const option of ['exportNotes', 'useJournalAbbreviation', 'worker']) {
    if (query[option]) options[option] = !!query[option].match(/^(y(es)?|true)$/)
  }

  return options
}

function exportPreferences(request): Partial<Preferences> {
  const preferences = request.data?.config?.preferences // set for POST
  return preferences ? { ...preferences, cache: false } : {}
}

class Handler {
  public supportedMethods = ['GET', 'POST']
  public supportedDataTypes = ['application/json']

  public async init(request) {
    let urlpath: string = Server.queryParams(request)['']
    if (urlpath[0] === '/') urlpath = urlpath.substring(1)
    if (!urlpath) return [ NOT_FOUND, 'text/plain', 'Could not export bibliography: no path' ]

    let m = urlpath.match(/[.]([^.]+)$/)
    if (!m) return [ NOT_FOUND, 'text/plain', 'Could not export bibliography: no type' ]
    const ext = m[1]
    const translatorID = Translators.getTranslatorId(ext)
    urlpath = urlpath.slice(0, -1 * m[0].length)

    let library = Zotero.Libraries.get(Zotero.Libraries.userLibraryID) || undefined
    if (m = urlpath.match(/^(group|library);(id|name):([^/]+)[/]/)) {
      urlpath = urlpath.substring(m[0].length)

      if (m[2] === 'id' && !m[3].match(/^\d+$/)) return [ NOT_FOUND, 'text/plain', `${m[1]} ID is not a number` ]

      switch (`${m[1]}.${m[2]}`) {
        case 'library.id':
          library = Library.get({ field: 'libraryID', value: parseInt(m[3]) })
          break
        case 'library.name':
          library = Library.get({ field: 'library', value: m[3] })
          break
        case 'group.id':
          library = Library.get({ field: 'groupID', value: parseInt(m[3]) })
          break
        case 'group.name':
          library = Library.get({ field: 'group', value: m[3] })
          break
      }
    }
    if (!library) return [ NOT_FOUND, 'text/plain', `Could not export bibliography: library ${m?.[3]} does not exist` ]

    if (m = urlpath.match(/^collection(?:;(id|key):(.+?)[/])?/)) {
      urlpath = urlpath.substring(m[0].length)
      let collection: Zotero.Collection | undefined
      switch (m[1]) {
        case 'id':
          if (!m[2].match(/^\d+$/)) return [ NOT_FOUND, 'text/plain', `${m[2]} ID is not a number` ]
          collection = Zotero.Collections.get(parseInt(m[2])) || undefined
          break
        case 'key':
          collection = Zotero.Collections.getByLibraryAndKey(library.libraryID, m[2]) || undefined
          break
        default:
          try {
            collection = await Collection.resolve(library, urlpath)
          }
          catch (err) {
            if ((err as any).code) return [ (err as any).code, 'text/plain', (err as any).message ]
            throw err
          }
          break
      }
      if (!collection) return [ NOT_FOUND, 'text/plain', `Could not export bibliography: path '${ urlpath }' not found` ]

      return [
        OK,
        {
          'Content-Disposition': `attachment; filename=${JSON.stringify(collection.name + '.' + ext)}`,
          'Content-Type': 'text/plain',
        },
        await Translators.queueJob({
          translatorID,
          displayOptions: displayOptions(request),
          preferences: exportPreferences(request),
          scope: { type: 'collection', collection },
        }),
      ]
    }

    return [
      OK,
      {
        'Content-Disposition': `attachment; filename=${JSON.stringify(library.name + '.' + ext)}`,
        'Content-Type': 'text/plain',
      },
      await Translators.exportItems({
        translatorID,
        displayOptions: displayOptions(request),
        preferences: exportPreferences(request),
        scope: { type: 'library', id: library.libraryID },
      }),
    ]
  }
}

class CollectionHandler {
  public supportedMethods = ['GET', 'POST']
  public supportedDataTypes = ['application/json']

  public async init(request) {
    const urlpath: string = Server.queryParams(request)['']
    if (!urlpath) return [ NOT_FOUND, 'text/plain', 'Could not export bibliography: no path' ]

    const m = urlpath.match(/^\/(?:(\d+)\/)?(.*)\.([-0-9a-z]+)$/i)
    if (!m) return [ BAD_REQUEST, 'text/plain', `no library/path/translator found in ${urlpath}` ]
    const [ , lib, path, translator ] = m

    const libraryID = Library.get([ { field: 'libraryID', value: lib }, { field: 'groupID', value: lib } ])?.libraryID
    let collection

    try {
      if (typeof libraryID === 'number') {
        try {
          collection = Zotero.Collections.getByLibraryAndKey(libraryID, path)
        }
        catch (err) {
          log.error('pull-export: resolve by key error:', err)
        }
        if (!collection) {
          try {
            collection = await Collection.get(`/${ libraryID }/${ path }`)
          }
          catch (err) {
            log.error('pull-export: resolve by path error:', err)
          }
        }
      }
    }
    catch (err) {
      if ((err as any).code) return [ (err as any).code, 'text/plain', (err as any).message ]
      throw err
    }

    if (!collection) return [ NOT_FOUND, 'text/plain', `Could not export bibliography: path '${ path }' not found` ]

    return [ OK, 'text/plain', await Translators.exportItems({
      translatorID: Translators.getTranslatorId(translator),
      displayOptions: displayOptions(request),
      preferences: exportPreferences(request),
      scope: { type: 'collection', collection },
    }) ]
  }
}

class LibraryHandler {
  public supportedMethods = ['GET', 'POST']
  public supportedDataTypes = ['application/json']

  public async init(request) {
    const urlpath: string = Server.queryParams(request)['']
    if (!urlpath) return [ NOT_FOUND, 'text/plain', 'Could not export library: no path' ]

    try {
      const m = urlpath.match(/\/?(?:([0-9]+)\/)?library\.([-0-9a-z]+)$/i)
      if (!m) return [ BAD_REQUEST, 'text/plain', `no library/translator found in ${urlpath}` ]
      const [ , libraryID, translator ] = m

      const library = Library.get([{ field: 'libraryID', value: libraryID }, { field: 'groupID', value: libraryID }])
      if (!library) return [ NOT_FOUND, 'text/plain', `Could not export bibliography: library '${ urlpath }' does not exist` ]

      return [ OK, 'text/plain', await Translators.exportItems({
        translatorID: Translators.getTranslatorId(translator),
        displayOptions: displayOptions(request),
        preferences: exportPreferences(request),
        scope: { type: 'library', id: library.libraryID },
      }) ]
    }
    catch (err) {
      return [ SERVER_ERROR, 'text/plain', `${ err }` ]
    }
  }
}

class SelectedHandler {
  public supportedMethods = ['GET', 'POST']
  public supportedDataTypes = ['application/json']

  public async init(request) {
    const translator: string = Server.queryParams(request)['']

    if (!translator) return [ NOT_FOUND, 'text/plain', 'Could not export bibliography: no format' ]

    try {
      const items = Zotero.getActiveZoteroPane()?.getSelectedItems()
      if (!items?.length) return [ NOT_FOUND, 'text/plain', 'Could not export bibliography: no selection' ]

      if (translator === 'quick-copy') {
        const format = Zotero.Prefs.get('export.quickCopy.setting')
        if (Zotero.QuickCopy.unserializeSetting(format).mode !== 'bibliography') throw new Error('formatted-citations requires the Zotero default quick-copy format to be set to a citation style')
        return [ OK, 'text/plain', Zotero.QuickCopy.getContentFromItems(items, format, null, true).text ]
      }

      return [ OK, 'text/plain', await Translators.exportItems({
        translatorID: Translators.getTranslatorId(translator),
        displayOptions: displayOptions(request),
        preferences: exportPreferences(request),
        scope: { type: 'items', items },
      }) ]
    }
    catch (err) {
      return [ SERVER_ERROR, 'text/plain', `${ err }` ]
    }
  }
}

class ItemHandler {
  public supportedMethods = ['GET', 'POST']
  public supportedDataTypes = ['application/json']

  public async init(request) {
    await Zotero.BetterBibTeX.ready

    try {
      const params = Server.queryParams(request)
      const { libraryID, library, groupID, group, translator } = params as unknown as { libraryID?: number; library?: string; groupID?: number; group: string; translator: string }
      const $libraryID = Library.get([
        { field: 'libraryID', value: libraryID },
        { field: 'library', value: library },
        { field: 'groupID', value: groupID },
        { field: 'group', value: group },
      ])?.libraryID

      if (typeof $libraryID !== 'number') return [ BAD_REQUEST, 'text/plain', `${JSON.stringify({ libraryID, library, groupID, group })} not found` ]

      const citationKeys: string[] = Array.from(new Set(params.citationKeys.split(',').filter(k => k)))
      if (!citationKeys.length) return [ SERVER_ERROR, 'text/plain', 'no citation keys provided' ]

      if (!translator) return [ SERVER_ERROR, 'text/plain', 'no translator selected' ]
      const translatorID = Translators.getTranslatorId(translator)
      if (!translatorID) return [ SERVER_ERROR, 'text/plain', `translator ${translator} not found` ]

      const response: {
        items: Record<string, any>
        zotero: Record<string, { itemID: number; uri: string }>
        errors: Record<string, string>
      } = { items: {}, zotero: {}, errors: {}}

      const itemIDs: Record<string, number> = {}
      for (const citationKey of citationKeys) {
        const key = Zotero.BetterBibTeX.KeyManager.all(_ => _.libraryID === $libraryID && _.citationKey === citationKey)

        switch (key.length) {
          case 0:
            response.errors[citationKey] = 'not found'
            break
          case 1:
            itemIDs[citationKey] = key[0].itemID
            break
          default:
            response.errors[citationKey] = `${ key.length } items found with key "${ citationKey }"`
            break
        }
      }

      if (!Object.keys(itemIDs).length) return [ SERVER_ERROR, 'text/plain', 'no items found' ]

      // itemID => zotero item
      const items = fromPairs((await getItemsAsync(Object.values(itemIDs))).map(item => [ item.itemID, item ]))
      let contents = await Translators.exportItems({
        translatorID,
        displayOptions: displayOptions(request),
        preferences: exportPreferences(request),
        scope: { type: 'items', items: Object.values(items) },
      })

      if (params.pandocFilterData) {
        let filtered_items
        switch (Translators.byId[translatorID]?.label) {
          case 'Better CSL JSON':
            filtered_items = JSON.parse(contents)
            break
          case 'BetterBibTeX JSON':
            filtered_items = JSON.parse(contents).items
            break
          default:
            throw new Error(`Unexpected translator ${ translatorID } from ${ translator }`)
        }

        for (const item of filtered_items) {
          // jzon gives citationKey, CSL gives id
          const citekey = item.citationKey || item.id
          response.items[citekey] = item
          response.zotero[citekey] = {
            itemID: itemIDs[citekey],
            uri: Zotero.URI.getItemURI(items[itemIDs[citekey]]),
          }
        }

        contents = JSON.stringify(response)
      }

      return [ OK, 'text/plain', contents ]
    }
    catch (err) {
      return [ SERVER_ERROR, 'text/plain', `${ err }` ]
    }
  }
}

export function startup(): void {
  orchestrator.add({
    id: 'pull-export',
    description: 'JSON-RPC endpoint',
    needs: ['translators'],

    startup: async () => { // eslint-disable-line @typescript-eslint/require-await
      Server.register('/better-bibtex/export', Handler)
      Server.register('/better-bibtex/export/item', ItemHandler)
      Server.register([ '/better-bibtex/export/collection', '/better-bibtex/collection' ], CollectionHandler)
      Server.register([ '/better-bibtex/export/library', '/better-bibtex/library' ], LibraryHandler)
      Server.register([ '/better-bibtex/export/selected', '/better-bibtex/select' ], SelectedHandler)
      Server.startup()
    },

    shutdown: async () => { // eslint-disable-line @typescript-eslint/require-await
      Server.shutdown()
    },
  })
}
