/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-shadow */

import { Translators } from '../translators'
import { Serialized } from '../../gen/typings/serialized'
import { getItemAsync, getItemsAsync } from '../get-items-async'
import { Preference } from '../prefs'
import { html as escapeHTML } from '../escape'
import { scannableCite } from '../../gen/ScannableCite'
import { citeCreators, yearFromDate } from '../../translators/Better BibTeX Citation Key Quick Copy'
import { Eta } from 'eta'
const eta = new Eta({ autoEscape: true })
import { simplifyForExport } from '../item-schema'

import { Transform } from '@retorquere/bibtex-parser'

function acceptsNotes<This, Args extends any[], Return>(formatter: (this: This, ...args: Args) => Return, _context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Return>): void {
  (formatter as typeof formatter & { acceptsNotes?: boolean }).acceptsNotes = true
}

function serialized(item) {
  if (item) {
    const ser = simplifyForExport(Zotero.Utilities.Internal.itemToExportFormat(item, false, true) as Serialized.RegularItem)
    ser.uri = Zotero.URI.getItemURI(item)
    ser.itemID = item.id
    return ser
  }
  return undefined
}

function shortLabel(label: string, options): string {
  if (typeof options[label] === 'string') return options[label]

  return {
    article: 'art.',
    chapter: 'ch.',
    subchapter: 'subch.',
    column: 'col.',
    figure: 'fig.',
    line: 'l.',
    note: 'n.',
    issue: 'no.',
    opus: 'op.',
    page: 'p.',
    paragraph: 'para.',
    subparagraph: 'subpara.',
    part: 'pt.',
    rule: 'r.',
    section: 'sec.',
    subsection: 'subsec.',
    Section: 'Sec.',
    'sub-verbo': 'sv.',
    schedule: 'sch.',
    title: 'tit.',
    verse: 'vrs.',
    volume: 'vol.',
  }[label] || label
}

let latextx: Transform | undefined
function citation2latex(citation, options) {
  latextx ??= new Transform('minimal')
  let formatted = ''
  // despite Mozilla's claim that trimStart === trimLeft, and that trimStart should be preferred, trimStart does not seem to exist in FF chrome code.
  const label = (`${ shortLabel(citation.label, { page: '', ...options }) } `).trimLeft()

  if (citation.prefix) formatted += `[${ latextx.tolatex(citation.prefix) }]`

  if (citation.locator && citation.suffix) {
    formatted += `[${ latextx.tolatex(label) }${ latextx.tolatex(citation.locator) }, ${ latextx.tolatex(citation.suffix) }]`
  }
  else if (citation.locator) {
    formatted += `[${ latextx.tolatex(label) }${ latextx.tolatex(citation.locator) }]`
  }
  else if (citation.suffix) {
    formatted += `[${ latextx.tolatex(citation.suffix) }]`
  }
  else if (citation.prefix) {
    formatted += '[]'
  }

  formatted += `{${ citation.citationKey }}`

  return formatted
}

// export singleton: https://k94n.com/es6-modules-single-instance-pattern
export const Formatter = new class {
  public async typst(citations, options): Promise<string> {
    const cite = citation => {
      let cited = citation.citationKey.match(/^[a-z0-9_\-:.]+$/i) ? `<${ citation.citationKey }>` : `label(${ JSON.stringify(citation.citationKey) })`
      if (citation.locator) cited += `,${ JSON.stringify(`${ shortLabel(citation.label, options) } ${ citation.locator }`) }`
      if (citation.suppressAuthor) cited += citation.locator ? ',"year"' : ', form: "year"'
      return `#cite(${ cited })`
    }
    return await citations.map(cite).join('')
  }

  public async citationLinks(citations, _options): Promise<string> {
    return await citations.map(citation => `cites: ${ citation.citationKey }`).join('\n')
  }

  public async cite(citations, options) { return this.natbib(citations, options) }
  public async citet(citations, options) { return this.natbib(citations, { command: 'citet', ...options }) }
  public async citep(citations, options) { return this.natbib(citations, { command: 'citep', ...options }) }
  public async latex(citations, options) { return this.natbib(citations, options) }

  public async natbib(citations, options) {
    if (!options.command) options.command = 'cite'

    if (citations.length === 0) return ''

    // test for simple case where multiple entries can be put in a single cite
    if (citations.length > 1) {
      const state = citations.reduce((acc, cit) => {
        for (const field of [ 'prefix', 'suffix', 'suppressAuthor', 'locator', 'label' ]) {
          acc[field] = (acc[field] || 0) + (cit[field] ? 1 : 0)
        }
        return acc
      }, {})

      if (state.suffix === 0 && state.prefix === 0 && state.locator === 0 && (state.suppressAuthor === 0 || state.suppressAuthor === citations.length)) {
        return `\\${ citations[0].suppressAuthor ? 'citeyear' : options.command }{${ citations.map(citation => citation.citationKey).join(',') }}`
      }
    }

    let formatted = ''
    for (const citation of citations) {
      formatted += `\\${ citation.suppressAuthor ? 'citeyear' : options.command }${ citation2latex(citation, options) }`
    }

    return formatted
  }

  public async biblatex(citations, options) {
    if (citations.length === 0) return ''

    let command = options.command ? options.command : 'autocite'

    if (citations.length === 1) {
      const citation = citations[0]
      // NOTE: suppressAuthor is only honored when citations.length === 1 and
      // the command is one of \cite, \autocite or \parencite; for other
      // commands, suppressAuthor doesn't make sense, and for multiple
      // citations, biblatex doesn't support suppressing authors on a case by
      // case basis
      const suppressAuthor = citation.suppressAuthor && /^(auto|paren|)cite$/.exec(command) ? '*' : ''
      return `\\${ command }${ suppressAuthor }${ citation2latex(citation, options) }`
    }

    citations = citations.map(citation2latex).join('')
    if (citations.includes('[')) {
      // there are some pre/post notes → generate a full \XYcites command
      command = command.endsWith('s') ? command : `${ command }s`
    }
    else {
      // there are no pre/post-notes, the citations can be a simple
      // comma-separated list of keys
      citations = citations.replace(/\}\{/g, ',')
    }
    return `\\${ command }${ citations }`
  }

  public async mmd(citations, _options) {
    const formatted: string[] = []

    for (const citation of citations) {
      if (citation.prefix) {
        formatted.push(`[${ citation.prefix }][#${ citation.citationKey }]`)
      }
      else {
        formatted.push(`[#${ citation.citationKey }][]`)
      }
    }
    return formatted.join('')
  }

  public async jekyll(citations, _options) {
    return citations.map(cit => `{% cite ${ cit.citationKey } %}`).join('')
  }

  public async pandoc(citations, options) {
    const formatted = citations
      .map(citation => {
        let cite = ''
        if (citation.prefix) cite += `${citation.prefix} `
        if (citation.suppressAuthor) cite += '-'
        cite += citation.citationKey.match(/^[a-zA-Z0-9_](?:[a-zA-Z0-9_]*[:.#$%&\-+?<>~/]?[a-zA-Z0-9_]+)*$/) ? `@${citation.citationKey}` : `@{${citation.citationKey}}`
        if (typeof citation.locator === 'number' || citation.locator) {
          let locator = citation.locator + ''
          const label = shortLabel(citation.label, options) || ''
          if (label || !locator.match(/^\d+$/)) {
            locator = `${label} ${locator}`.replace(/\s+/, ' ')
            if (options.brackets) locator = `{${locator}}`
          }
          cite += `, ${locator}`
        }
        if (citation.suffix) cite += ` ${citation.suffix}`
        return cite
      })
      .join('; ')

    return options.brackets ? `[${formatted}]` : formatted
  }

  public async 'asciidoctor-bibtex'(citations, options) {
    const formatted: string[] = []
    for (const citation of citations) {
      let cite = citation.citationKey
      if (citation.locator) {
        const label = `${ shortLabel(citation.label, { page: '', ...options }) } ${ citation.locator }`.trim()
        cite += `(${ label })`
      }
      formatted.push(cite)
    }

    return `${ options.cite || 'cite' }:[${ formatted.join(', ') }]`
  }

  public async 'scannable-cite'(citations, options) {
    let markers = ''
    for (const citation of citations) {
      const scannable = scannableCite(await getItemAsync(citation.id))

      const enriched = [
        citation.prefix || '',
        `${ citation.suppressAuthor ? '-' : '' }${ scannable.label }`,
        citation.locator ? `${ shortLabel(citation.label, options) } ${ citation.locator }`.trim() : '',
        citation.suffix || '',
        Preference.testing ? 'zu:0:ITEMKEY' : scannable.id,
      ].join(' | ').replace(/ +/g, ' ')

      markers += `{ ${ enriched.trim() } }`
    }
    return markers
  }

  public async 'formatted-citation'(citations, options) {
    const format = {
      mode: 'bibliography',
      contentType: options.contentType,
      id: options.style,
      locale: options.locale,
    }

    // items must be pre-loaded for the citation processor
    await getItemsAsync(citations.map(item => item.id))

    const csl = Zotero.Styles.get(format.id).getCiteProc(format.locale)
    csl.updateItems(citations.map(item => item.id))

    const citation = {
      citationItems: citations.map(item => ({ ...item, 'suppress-author': item.suppressAuthor })),
      properties: {},
    }

    const output = csl.previewCitationCluster(citation, [], [], format.contentType)
    return output
  }

  public async 'formatted-bibliography'(citations, options) {
    const format = {
      mode: 'bibliography',
      contentType: options.contentType,
      id: options.style,
      locale: options.locale,
    }

    const items = await getItemsAsync(citations.map(item => item.id))

    return Zotero.QuickCopy.getContentFromItems(items, format, null, false)[format.contentType]
  }

  public async jupyter(citations, _options) {
    const items = await getItemsAsync(citations.map(cit => cit.id))
    let picked = ''
    for (const cit of citations) {
      const i = items.find(item => item.id === cit.id)
      const item = i ? { creators: i.getCreatorsJSON(), date: i.getField('date') } : {}
      picked += `<cite data-cite="${ escapeHTML(cit.citationKey) }">(${ escapeHTML(citeCreators(item.creators)) }, ${ escapeHTML(yearFromDate(item.date)) })</cite>`
    }
    return picked
  }

  public async eta(citations, options) {
    if (!options.template) throw new Error('No template provided')
    const items = await getItemsAsync(citations.map(cit => cit.id))
    for (const cit of citations) {
      cit.item = serialized(items.find(item => item.id === cit.id))
    }
    return eta.renderString(options.template, { items: citations })
  }

  @acceptsNotes
  public async translate(citations, options) {
    const items = citations.length ? await getItemsAsync(citations.map(citation => citation.id)) : []

    const label = (options.translator || 'biblatex').replace(/\s/g, '').toLowerCase().replace('better', '')
    const translatorID = Object.keys(Translators.byId).find(id => Translators.byId[id].label.replace(/\s/g, '').toLowerCase().replace('better', '') === label) || options.translator

    const displayOptions = {
      exportNotes: [ 'yes', 'y', 'true' ].includes((options.exportNotes || '').toLowerCase()),
      useJournalAbbreviation: [ 'yes', 'y', 'true' ].includes((options.useJournalAbbreviation || '').toLowerCase()),
      worker: !options.worker || [ 'yes', 'y', 'true' ].includes((options.worker || '').toLowerCase()),
    }
    Zotero.debug(`cayw.translate: ${JSON.stringify({ options, displayOptions })}`)

    return items.length ? await Translators.queueJob({ translatorID, displayOptions, scope: { type: 'items', items }}) : ''
  }

  @acceptsNotes
  public async json(citations, _options) {
    const items = await getItemsAsync(citations.map(cit => cit.id))
    for (const cit of citations) {
      cit.item = serialized(items.find(item => item.id === cit.id))
    }
    return JSON.stringify(citations)
  }

  @acceptsNotes
  public async pick(citations, _options) {
    return JSON.stringify(citations)
  }
}
