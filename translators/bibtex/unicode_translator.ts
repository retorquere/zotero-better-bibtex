import { Translation } from '../lib/translator'
import { titleCase } from '../../content/text'

import { log } from '../../content/logger'
import { regex as escapeRE } from '../../content/escape'
import { decodeHTMLAttribute } from 'entities'
import { Transform } from '@retorquere/bibtex-parser'
import { parseFragment, serialize } from 'parse5'
import type { DefaultTreeAdapterTypes } from 'parse5'

const punctuation = /\.\u002D\u2000-\u206F\u2E00-\u2E7F\\'!"#\$%&\(\)\*\+,\/:;<=>\?@\[\]^_`{\|}~/.source
const lower = '\\p{Ll}\\p{Lt}\\p{Lm}\\p{Lo}\\p{Mn}\\p{Mc}\\p{Nd}\\p{Nl}'
const letters = `\\p{Lu}${lower}`
const whitespace = ' \t\n\r\u00A0'
const protectedWord = `[${lower}]*[\\p{Lu}][${letters}]*`
const leadingUnprotectedWord = new RegExp(`^([\\p{Lu}][${lower}]*)[${whitespace}${punctuation}]`, 'u')
const protectedWords = new RegExp(`^(${protectedWord})((([-${whitespace}])(${protectedWord}))|(-\\d+))*`, 'u')
const unprotectedWord = new RegExp(`^[${letters}]+`, 'u')
const leadingWhitespace = new RegExp(`^[${whitespace}]+`)
const ligatures: Record<string, string> = { ǳ: 'dz', ﬀ: 'ff', ﬁ: 'fi', ﬂ: 'fl', ﬃ: 'ffi', ﬄ: 'ffl', ﬆ: 'st', ĳ: 'ij', ǉ: 'lj', ǌ: 'nj' }
const ligatureRE = new RegExp(`[${Object.keys(ligatures).join('')}]`, 'g')
const spuriousNodes = new Set([ '#document-fragment', '#document', 'div', 'span' ])
const quotePatterns = new Map<string, { re: RegExp; repl: string }>

type Tag = {
  nodeName: string
  attr: Record<string, string>
  class: Record<string, boolean>
  smallcaps?: boolean
  nocase?: boolean
  relax?: boolean
  enquote?: boolean
  tt?: boolean
}

type Fragment =
  | { kind: 'element'; tag: Tag; children: Fragment[] }
  | { kind: 'text'; tag: Tag; value: string; offset: number; title: boolean }
  | { kind: 'raw'; tag: Tag; value: string }

export type ConverterOptions = {
  exportCaseProtection?: boolean
  exportTitleCase?: boolean
  html?: boolean
  creator?: boolean
  commandspacers?: boolean
}

export function replace_command_spacers(latex: string): string {
  return latex.replace(/\0(\s)/g, '{}$1').replace(/\0([^;.,!?${}_^\\/])/g, ' $1').replace(/\0/g, '')
}

export type TeX = { latex: string; raw: boolean; packages: string[] }

export class HTMLConverter {
  private latex = ''
  private tx!: Transform
  private txt!: Transform
  private txc!: Transform
  private options: ConverterOptions = {}
  private embraced!: boolean
  private packages: Set<string> = new Set
  private translation: Translation
  private sentenceStart = true
  private titleText = ''

  constructor(translation: Translation) {
    this.translation = translation

    const options = {
      math: this.translation.collected.preferences.mapMath,
      text: this.translation.collected.preferences.mapText,
      charmap: translation.charmap,
      ascii: this.translation.collected.preferences.ascii,
      packages: this.translation.collected.preferences.packages.trim().split(/\s*,\s*/),
    }

    const mode = translation.unicode ? 'minimal' : (translation.BetterBibTeX ? 'bibtex' : 'biblatex')
    this.txt = new Transform(mode, options)
    this.txc = mode === 'bibtex' ? new Transform('bibtex-creator', options) : this.txt
  }

  public tolatex(source: string, options: ConverterOptions): TeX {
    this.tx = options.creator ? this.txc : this.txt

    this.embraced = false
    this.options = options
    this.latex = ''
    this.packages = new Set
    this.sentenceStart = true
    this.titleText = ''

    // Collect the complete title and hoist nocase during the parse5 tree walk;
    // render the resulting tree only after title casing and wrapper order are known.
    const tree = this.parse(source)
    const title = options.exportCaseProtection && options.exportTitleCase !== false ? titleCase(this.titleText) : ''
    this.walk(tree, title, false)

    if (!options.commandspacers) this.latex = replace_command_spacers(this.latex)

    this.latex = this.latex
      // .replace(/(\\\\)+[^\S\n]*\n\n/g, '\n\n') // I don't recall why I had the middle match, replaced by match below until I figure it out
      .replace(/(\\\\)+\n\n/g, '\n\n') // paragraph breaks followed by line breaks == line breaks
      .replace(/\n\n\n+/g, '\n\n') // line breaks > 3 is the same as two line breaks.
      .replace(/(\\par[\n\s~]+)+/g, '\\par\n')
      .replace(/\n*\\par\n*$/, '')
      .replace(/^\n*\\par\n*/, '')

    return { latex: this.latex, raw: false, packages: [...this.packages] }
  }

  private parse(source: string): Fragment {
    const csquotes = this.translation.collected.preferences.csquotes
    if (csquotes) {
      let action = quotePatterns.get(csquotes)
      if (!action) {
        const patterns: string[] = []
        let repl = '<span class="enquote">'
        for (const pair of csquotes.match(/../g) || []) {
          const open = escapeRE(pair[0])
          const close = escapeRE(pair[1])
          patterns.push(`${open}\\s*([^${close}]*?)\\s*${close}`)
          repl += `$${patterns.length}`
        }
        action = { re: new RegExp(patterns.join('|'), 'g'), repl: patterns.length ? `${repl}</span>` : '' }
        quotePatterns.set(csquotes, action)
      }
      if (action.repl) source = source.replace(action.re, action.repl)
    }

    if (!this.options.html) {
      source = source.replace(/&/g, '&amp;')
      source = source.replace(/<(\/?)([^<>]*)>/g, (match, close, body) => {
        if (body.match(/^(pre|emphasis|span|nc|sc|i|b|sup|sub|script)($|\n|\s)/i)) return match
        return match.replace(/</g, '&lt;').replace(/>/g, '&gt;')
      })
    }

    const fragments = this.parseNode(parseFragment(source, { sourceCodeLocationInfo: true }), false, false)
    if (fragments.length === 1) return fragments[0]
    return { kind: 'element', tag: this.tag('span'), children: fragments }
  }

  private walk(fragment: Fragment, title: string, nocased: boolean): void {
    if (fragment.kind === 'text') {
      this.chars(title && fragment.title ? title.substr(fragment.offset, fragment.value.length) : fragment.value, nocased)
      return
    }
    if (fragment.kind === 'raw') {
      this.latex += fragment.value
      return
    }

    const tag = this.options.exportCaseProtection && nocased && fragment.tag.nocase ? { ...fragment.tag, nocase: false } : fragment.tag
    const spurious = spuriousNodes.has(tag.nodeName) && Object.keys(tag.attr).length === 0 && !tag.nocase && fragment.children.length === 1
    const postfix = spurious ? '' : this.open(tag, this.template(tag))
    for (const child of fragment.children) this.walk(child, title, nocased || !!tag.nocase)
    this.latex += postfix
  }

  private tag(nodeName: string): Tag {
    return { nodeName, attr: {}, class: {} }
  }

  private parseNode(node: DefaultTreeAdapterTypes.Node, isNocased: boolean, noTitle: boolean): Fragment[] {
    const tag = this.tag(node.nodeName)
    for (const { name, value } of ('attrs' in node ? node.attrs : [])) tag.attr[name] = value
    for (const cls of (tag.attr.class || '').trim().split(/\s+/)) {
      if (cls) tag.class[cls] = true
    }
    switch (node.nodeName) {
      case '#document':
      case '#document-fragment':
        tag.nodeName = 'span'
        break
      case 'script':
        if ('childNodes' in node) return this.raw(tag, serialize(node))
        break
      case 'pre':
        if ((!this.options.html || tag.class.math) && 'childNodes' in node) {
          tag.nodeName = 'script'
          return this.raw(tag, serialize(node))
        }
        tag.nodeName = 'span'
        tag.tt = true
        break
      case 'nc':
        tag.nodeName = 'span'
        tag.attr.nocase = 'nocase'
        break
      case 'emphasis':
        tag.nodeName = 'i'
        break
      case 'sc':
        tag.nodeName = 'span'
        tag.attr.smallcaps = 'smallcaps'
        break
    }

    if (tag.attr.nocase || tag.class.nocase) tag.nocase = !isNocased
    if (tag.attr.relax || tag.class.relax) tag.relax = true
    if (tag.class.enquote || tag.attr.enquote) tag.enquote = true
    if (!tag.attr.smallcaps && (tag.attr.style || '').match(/small-caps/i)) tag.attr.smallcaps = 'smallcaps'
    if (tag.class.smallcaps || tag.attr.smallcaps) tag.smallcaps = true

    const children: Fragment[] = []
    const skipTitle = noTitle || !!tag.nocase || tag.nodeName === 'sup' || tag.nodeName === 'sub'
    for (const child of ('childNodes' in node ? node.childNodes : [])) {
      if (child.nodeName !== '#text' || !('value' in child)) {
        children.push(...this.parseNode(child, isNocased || !!tag.nocase, skipTitle))
        continue
      }

      if (!this.options.exportCaseProtection || isNocased) {
        this.plaintext(children, child.value, skipTitle)
        continue
      }

      let text: string = child.value
      let match: RegExpExecArray | null
      while (text) {
        if ((match = leadingWhitespace.exec(text)) || (match = /^[:?]/.exec(text))) {
          this.plaintext(children, match[0], skipTitle)
          text = text.substring(match[0].length)
          continue
        }
        if (this.sentenceStart && (match = leadingUnprotectedWord.exec(`${text} `))) {
          this.sentenceStart = false
          this.plaintext(children, match[1], skipTitle)
          text = text.substring(match[1].length)
          continue
        }
        this.sentenceStart = false
        if ((this.translation.collected.preferences.exportBraceProtection && (match = protectedWords.exec(text))) || (match = /^(https?|mailto):\/\/[^\s]+/.exec(text))) {
          const value = match[0]
          const protectedTag = this.tag('span')
          protectedTag.nocase = true
          const protectedText: Fragment = { kind: 'text', tag: this.tag('#text'), value, offset: this.titleText.length, title: false }
          this.titleText += value
          children.push({ kind: 'element', tag: protectedTag, children: [protectedText] })
          text = text.substring(value.length)
        }
        else {
          match = unprotectedWord.exec(text)
          const value = match ? match[0] : text[0]
          this.plaintext(children, value, skipTitle)
          text = text.substring(value.length)
        }
      }
    }

    if (this.options.exportCaseProtection && !tag.nocase && children.some(child => child.tag.nocase)) {
      return children.map(child => {
        if (child.kind === 'element' && child.tag.nocase) {
          const inner: Fragment = { kind: 'element', tag, children: child.children }
          return { kind: 'element', tag: child.tag, children: [inner] }
        }
        return { kind: 'element', tag, children: [child] }
      })
    }
    return [{ kind: 'element', tag, children }]
  }

  private raw(tag: Tag, value: string): Fragment[] {
    this.titleText += ''.padStart(value.length, 'latex')
    return [{ kind: 'raw', tag, value }]
  }

  private plaintext(children: Fragment[], text: string, noTitle: boolean): void {
    text = text.replace(ligatureRE, ligature => ligatures[ligature])
    const previous = children.at(-1)
    if (previous?.kind === 'text') {
      previous.value += text
    }
    else {
      children.push({
        kind: 'text',
        tag: this.tag('#text'),
        value: text,
        offset: this.titleText.length,
        title: !noTitle,
      })
    }
    this.titleText += text
  }

  private template(tag: Tag): string {
    let latex = '\x1D' // default to no-op
    switch (tag.nodeName) {
      case 'i':
      case 'em':
      case 'italic':
      case 'emphasis':
        if (this.translation.BetterBibTeX) {
          latex = '\\emph{\x1D}'
        }
        else {
          latex = '\\mkbibemph{\x1D}'
        }
        break

      case 'b':
      case 'strong':
        latex = '\\textbf{\x1D}'
        break

      case 'tt':
      case 'code':
        latex = '\\texttt{\x1D}'
        break

      case 'a':
        /* zotero://open-pdf/0_5P2KA4XM/7 is actually a reference. */
        if (tag.attr?.href && tag.attr.href.length) latex = `\\href{${ tag.attr.href.replace(/[{}]/g, '').replace(/([\\%#])/g, '\\$1') }}{\x1D}`
        break

      case 'sup':
        latex = '\\textsuperscript{\x1D}'
        break

      case 'sub':
        latex = '\\textsubscript{\x1D}'
        break

      case 'br':
        latex = '\n\x1D'
        break

      case 'p':
      case 'div':
      case 'table':
      case 'tr':
        latex = '\n\\par\n\x1D\n\\par\n'
        break

      case 'ol':
        latex = '\n\n\\begin{enumerate}\n\x1D\n\n\\end{enumerate}\n'
        break
      case 'ul':
        latex = '\n\n\\begin{itemize}\n\x1D\n\n\\end{itemize}\n'
        break
      case 'li':
        latex = '\n\\item \x1D'
        break

      case 'span':
      case 'sc':
      case 'nc':
        break // ignore, handled by the relax/nocase/smallcaps handler below

      case 'address':
        latex = '\x1D'
        break // take only contents

      case 'header':
      case 'section':
        break // not really a good analogue for this

      case 'td':
      case 'th':
        latex = ' \x1D '
        break

      case '#comment':
      case '#document':
      case '#document-fragment':
      case 'tbody':
      case 'html':
      case 'head':
      case 'body':
        break // ignore

      case 'blockquote':
        latex = '\n\n\\begin{quotation}\n\x1D\n\n\\end{quotation}\n'
        break

      case 'img':
        // latex does not support remote images
        // if (tag.attr.src) latex = `\\includegraphics{${tag.attr.src}}`
        break

      default:
        if (tag.nodeName.match(/^h\d+$/)) {
          latex = `\n\n\\${ 'sub'.repeat(parseInt(tag.nodeName[1]) - 1) }section{\x1D}\n\n`
        }
        else {
          log.error(`unexpected tag '${ tag.nodeName }' (${ Object.keys(tag) })`)
        }
        break
    }

    return latex
  }

  private open(tag: Tag, latex: string): string {
    // Line breaks on an empty line make LaTeX unhappy.
    if (tag.nodeName === 'br' && this.latex !== '' && this.latex.at(-1) !== '\n') latex = `\\\\${latex}`
    if (latex !== '\x1D') latex = this.embrace(latex, /^\\[a-z]+{\x1D}$/.test(latex)) // eslint-disable-line no-control-regex
    if (tag.smallcaps) latex = this.embrace(`\\textsc{${ latex }}`, true)
    if (tag.tt) latex = this.embrace(`\\texttt{${ latex }}`, true)
    if (tag.nocase) latex = `{{${ latex }}}`
    if (tag.relax) latex = `{\\relax ${ latex }}`
    if (tag.enquote) {
      if (this.translation.BetterBibTeX) {
        latex = `\\enquote{${ latex }}`
      }
      else {
        latex = `\\mkbibquote{${ latex }}`
      }
    }

    const [ prefix, postfix ] = latex.split('\x1D')

    this.latex += prefix
    return postfix
  }

  private embrace(latex: string, condition: boolean): string {
    /* holy mother of %^$#^%$@ the bib(la)tex case conversion rules are insane */
    /* https://github.com/retorquere/zotero-better-bibtex/issues/541 */
    /* https://github.com/plk/biblatex/issues/459 ... oy! */
    if (!this.embraced) {
      this.embraced = (this.options.exportCaseProtection && (((this.latex || latex)[0] !== '\\') || this.translation.BetterBibTeX)) as boolean
    }
    if (!this.embraced || !condition) return latex
    return `{${ latex }}`
  }

  private chars(text, nocased) {
    if (this.options.html) text = decodeHTMLAttribute(text)
    this.latex += this.tx.tolatex(text, { bracemath: !nocased, preservemacrospacers: true, packages: this.packages })
  }
}
