import { Date as CSLDate, Data as CSLItem, LooseNumber } from 'csl-json'

import type { Collected } from '../lib/collect'
import { Translation } from '../lib/translator'

import { CSLExporter } from './csl'
import { log } from '../../content/logger'
import { RichDate, century } from '../../content/dateparser'
import { parseFragment } from 'parse5'
import type { Element, TextNode } from 'parse5/dist/tree-adapters/default.js'

const autolinks = /<[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^<>\s]+>/g
const markdownTokens = new RegExp([
  /\\[\\<$]/, // escaped delimiters and backslashes
  /\$\$(?:\\[^\r\n]|[^\\$\r\n]|\$(?!\$)|\r?\n(?![ \t]*\r?\n))+\$\$/, // display math
  /(?<!\$)\$(?![\s$])(?:\\[^\r\n]|[^\\$\r\n])+(?<!\s)\$(?![\d$])/, // inline math
  autolinks,
  /([[*~^])/, // Markdown punctuation in ordinary text
].map(pattern => pattern.source).join('|'), 'g')

const htmlConverter = new class HTML {
  private markdown = ''

  public convert(html: string): string {
    this.markdown = ''
    // Keep Markdown autolinks as text when parsing embedded HTML.
    const text = html.replace(autolinks, url => `&lt;${ url.slice(1, -1) }&gt;`)
    const doc = parseFragment(text, { sourceCodeLocationInfo: true })
    this.walk(doc as Element)
    return this.markdown
  }

  private walk(tag: Element | TextNode) {
    if (!tag) return

    if ([ '#text', 'pre', 'script' ].includes(tag.nodeName)) {
      this.markdown += (tag as TextNode).value.replace(markdownTokens, (token, punctuation?: string) => punctuation ? `\\${ punctuation }` : token)
      return
    }

    const attrs = Object.fromEntries((tag as Element).attrs?.map(a => [a.name, a.value]) ?? [])

    let span_attrs = ''
    switch (tag.nodeName) {
      case 'i': case 'em': case 'italic':
        this.markdown += '*'
        break

      case 'b': case 'strong':
        this.markdown += '**'
        break

      case 'a':
        /* zotero://open-pdf/0_5P2KA4XM/7 is actually a reference. */
        if (attrs.href?.length) this.markdown += '['
        break

      case 'sup':
        this.markdown += '^'
        break

      case 'sub':
        this.markdown += '~'
        break

      case 'sc':
        this.markdown += '<span style="font-variant:small-caps;">'
        attrs.style = 'font-variant:small-caps;'
        break

      case 'span':
        if (attrs && Object.keys(attrs).length > 0) {
          for (const [ k, v ] of Object.entries(attrs)) {
            span_attrs += ` ${ k }="${ v }"`
          }
          if (span_attrs) this.markdown += `<span${ span_attrs }>`
        }
        break

      case 'tbody':
      case '#document':
      case 'html':
      case 'head':
      case 'body':
        break // ignore

      default:
        log.error(`unexpected tag '${ tag.nodeName }'`)
    }

    if ((tag as Element).childNodes) {
      for (const child of (tag as Element).childNodes) {
        this.walk(child as Element | TextNode)
      }
    }

    switch (tag.nodeName) {
      case 'i': case 'italic': case 'em':
        this.markdown += '*'
        break

      case 'b': case 'strong':
        this.markdown += '**'
        break

      case 'sup':
        this.markdown += '^'
        break

      case 'sub':
        this.markdown += '~'
        break

      case 'a':
        if (attrs.href?.length) this.markdown += `](${ attrs.href })`
        break

      case 'sc':
        this.markdown += '</span>'
        break

      case 'span':
        if (span_attrs) this.markdown += '</span>'
        break
    }
  }
}

function date2csl(date): [LooseNumber, LooseNumber?, LooseNumber?] { // fudge for CSL-YAML dates
  switch (date.type) {
    case 'open':
      return { year: 0 } as unknown as [LooseNumber, LooseNumber?, LooseNumber?]

    case 'date':
      return {
        year: date.year > 0 ? date.year : date.year - 1,
        month: date.month || undefined,
        day: date.month && date.day ? date.day : undefined,
        circa: (date.approximate || date.uncertain) ? true : undefined,
      } as unknown as [LooseNumber, LooseNumber?, LooseNumber?]

    case 'season':
      return {
        year: date.year > 0 ? date.year : date.year - 1,
        season: date.season,
        circa: (date.approximate || date.uncertain) ? true : undefined,
      } as unknown as [LooseNumber, LooseNumber?, LooseNumber?]

    default:
      throw new Error(`Expected date or open, got ${ date.type }`)
  }
}

class Exporter extends CSLExporter {
  public date2CSL(date: RichDate): CSLDate | null { // fudge for CSL-YAML dates
    switch (date.type) {
      case 'date':
      case 'open':
      case 'season':
        return [date2csl(date)] as unknown as CSLDate

      case 'interval':
        return [ date2csl(date.from), date2csl(date.to) ] as unknown as CSLDate

      case 'verbatim':
        return [{ literal: date.verbatim }] as unknown as CSLDate

      case 'century':
        return [{ literal: century(date.century) }] as unknown as CSLDate

      default:
        if (!date.type && date.orig) return null // handled by orig-handler
        throw new Error(`Unexpected date type ${ JSON.stringify(date) }`)
    }
  }

  public serialize(csl: CSLItem): string {
    // CSL-YAML does not support HTML markup, and this (in/ac)cidentally fixes a problem that in no-worker mode, the objects contained something that makes js-yaml keel over and die.
    // The roundtrip reliably removes that, even though I have no idea what "that" is.
    csl = JSON.parse(JSON.stringify(csl, (_k: string, v: unknown): unknown => (typeof v === 'string' && v.includes('<')) ? htmlConverter.convert(v) : v)) as CSLItem
    return Zotero.BetterBibTeX.yamlDump([csl])
  }

  public flush(items: string[]): string {
    return `---\nreferences:\n${ items.join('\n') }...\n`
  }
}

export function generateCSLYAML(collected: Collected): Translation {
  const translation = Translation.Export(collected)

  const exporter = new Exporter(translation)
  exporter.doExport()
  return translation
}
