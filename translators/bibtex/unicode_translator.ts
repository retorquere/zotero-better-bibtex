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

type Wrapper = [prefix: string, suffix: string]

export type ConverterOptions = {
  exportCaseProtection?: boolean
  exportTitleCase?: boolean
  html?: boolean
  creator?: boolean
  commandspacers?: boolean
}

/**
 * Resolve temporary NUL markers after LaTeX fragments have been joined.
 *
 * A TeX control word can absorb following text as part of its name. Markers
 * therefore survive until the next character is known: whitespace needs an
 * empty group to preserve it, some following characters need a separating
 * space, and delimiters need no separator. An empty group cannot itself be
 * the marker: it may be a genuine empty argument to a multi-argument macro.
 */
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

  /** Configure text and creator transforms for the selected export mode. */
  constructor(translation: Translation) {
    this.translation = translation

    const options = {
      math: this.translation.collected.preferences.mapMath,
      text: this.translation.collected.preferences.mapText,
      charmap: translation.charmap,
      ascii: this.translation.collected.preferences.ascii,
      packages: this.translation.collected.preferences.packages.trim().split(/\s*,\s*/),
    }

    // BibTeX creator names have a separate transform; other modes share one.
    const mode = translation.unicode ? 'minimal' : (translation.BetterBibTeX ? 'bibtex' : 'biblatex')
    this.txt = new Transform(mode, options)
    this.txc = mode === 'bibtex' ? new Transform('bibtex-creator', options) : this.txt
  }

  /** Convert a fragment to LaTeX, returning the packages used by its text transforms. */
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

    // Callers joining multiple results can defer spacer resolution until after joining.
    if (!options.commandspacers) this.latex = replace_command_spacers(this.latex)

    // Normalize paragraph and line-break commands after all fragments have been joined.
    this.latex = this.latex
      // .replace(/(\\\\)+[^\S\n]*\n\n/g, '\n\n') // I don't recall why I had the middle match, replaced by match below until I figure it out
      .replace(/(\\\\)+\n\n/g, '\n\n') // paragraph breaks followed by line breaks == line breaks
      .replace(/\n\n\n+/g, '\n\n') // line breaks > 3 is the same as two line breaks.
      .replace(/(\\par[\n\s~]+)+/g, '\\par\n')
      .replace(/\n*\\par\n*$/, '')
      .replace(/^\n*\\par\n*/, '')

    return { latex: this.latex, raw: false, packages: [...this.packages] }
  }

  /** Preprocess quotes and pseudo-HTML, then build the transformed fragment tree. */
  private parse(source: string): Fragment {
    const csquotes = this.translation.collected.preferences.csquotes
    if (csquotes) {
      // Quote pairs are literal delimiters; cache the pattern for each preference.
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

    // Pseudo-HTML accepts only a small markup subset; preserve other tags and
    // entities as text rather than letting parse5 interpret them.
    if (!this.options.html) {
      source = source.replace(/&/g, '&amp;')
      source = source.replace(/<(\/?)([^<>]*)>/g, (match, close, body) => {
        if (body.match(/^(pre|emphasis|span|nc|sc|i|b|sup|sub|script)($|\n|\s)/i)) return match
        return match.replace(/</g, '&lt;').replace(/>/g, '&gt;')
      })
    }

    const fragments = this.parseNode(parseFragment(source, { sourceCodeLocationInfo: true }), false, false)
    // Hoisting case protection can split the root into multiple fragments.
    if (fragments.length === 1) return fragments[0]
    return { kind: 'element', tag: this.retag('span'), children: fragments }
  }

  /** Render the transformed tree, substituting title-cased text where allowed. */
  private walk(fragment: Fragment, title: string, nocased: boolean): void {
    if (fragment.kind === 'text') {
      this.chars(title && fragment.title ? title.substr(fragment.offset, fragment.value.length) : fragment.value, nocased)
      return
    }
    if (fragment.kind === 'raw') {
      this.latex += fragment.value
      return
    }

    // Suppress redundant protection inside an already protected ancestor.
    const tag = this.options.exportCaseProtection && nocased && fragment.tag.nocase ? { ...fragment.tag, nocase: false } : fragment.tag
    // Discard redundant structural wrappers rather than emitting extra LaTeX
    // around their only child. Historically this includes document, div and
    // span nodes with no attributes or case protection; skipping a div also
    // suppresses its paragraph template. Derived flags are not checked here.
    const spurious = spuriousNodes.has(tag.nodeName) && Object.keys(tag.attr).length === 0 && !tag.nocase && fragment.children.length === 1
    const postfix = spurious ? '' : this.open(tag, this.latexForTag(tag))
    for (const child of fragment.children) this.walk(child, title, nocased || !!tag.nocase)
    this.latex += postfix
  }

  /** Create normalized tag metadata from a parse5 node or a synthetic tag name. */
  private retag(node: DefaultTreeAdapterTypes.Node | string): Tag {
    const tag: Tag = { nodeName: typeof node === 'string' ? node : node.nodeName, attr: {} }
    if (typeof node !== 'string' && 'attrs' in node) {
      for (const { name, value } of node.attrs) tag.attr[name] = value
    }
    return tag
  }

  /**
   * Normalize a parse5 node, collect title text and hoist protected children.
   * A node can produce several siblings when protection splits its wrapper.
   */
  private parseNode(node: DefaultTreeAdapterTypes.Node, isNocased: boolean, noTitle: boolean): Fragment[] {
    const tag = this.retag(node)
    const classes = (tag.attr.class || '').trim().split(/\s+/)
    switch (node.nodeName) {
      case '#document':
      case '#document-fragment':
        tag.nodeName = 'span'
        break
      case 'script':
        // Raw LaTeX bypasses text conversion and title casing.
        if ('childNodes' in node) return this.raw(tag, serialize(node))
        break
      case 'pre':
        // Pseudo-HTML pre and math pre are raw; other HTML pre nodes use the
        // monospaced formatting path, subject to spurious-wrapper handling.
        if ((!this.options.html || classes.includes('math')) && 'childNodes' in node) {
          tag.nodeName = 'script'
          return this.raw(tag, serialize(node))
        }
        tag.nodeName = 'span'
        tag.tt = true
        break
      case 'nc':
        // Normalize the CSL shorthand tags to the equivalent span or emphasis.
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

    // Explicit attributes, classes and CSS can carry formatting flags.
    if (tag.attr.nocase || classes.includes('nocase')) tag.nocase = !isNocased
    if (tag.attr.relax || classes.includes('relax')) tag.relax = true
    if (classes.includes('enquote') || tag.attr.enquote) tag.enquote = true
    if (!tag.attr.smallcaps && (tag.attr.style || '').match(/small-caps/i)) tag.attr.smallcaps = 'smallcaps'
    if (classes.includes('smallcaps') || tag.attr.smallcaps) tag.smallcaps = true

    // Superscripts, subscripts and protected text contribute to title-case
    // context but must not themselves be title-cased.
    const children: Fragment[] = []
    const skipTitle = noTitle || !!tag.nocase || tag.nodeName === 'sup' || tag.nodeName === 'sub'
    for (const child of ('childNodes' in node ? node.childNodes : [])) {
      if (child.nodeName !== '#text' || !('value' in child)) {
        children.push(...this.parseNode(child, isNocased || !!tag.nocase, skipTitle))
        continue
      }

      // Do not infer more case-protected words when protection is disabled or
      // an ancestor already protects this text.
      if (!this.options.exportCaseProtection || isNocased) {
        this.plaintext(children, child.value, skipTitle)
        continue
      }

      let text: string = child.value
      let match: RegExpExecArray | null
      while (text) {
        // Leading whitespace, colons and question marks do not consume sentence-start state.
        if ((match = leadingWhitespace.exec(text)) || (match = /^[:?]/.exec(text))) {
          this.plaintext(children, match[0], skipTitle)
          text = text.substring(match[0].length)
          continue
        }
        // The initial capital of an ordinary sentence is not evidence that the
        // first word needs case protection.
        if (this.sentenceStart && (match = leadingUnprotectedWord.exec(`${text} `))) {
          this.sentenceStart = false
          this.plaintext(children, match[1], skipTitle)
          text = text.substring(match[1].length)
          continue
        }
        this.sentenceStart = false
        // Protect mixed-case words when enabled, and URLs regardless of that preference.
        if ((this.translation.collected.preferences.exportBraceProtection && (match = protectedWords.exec(text))) || (match = /^(https?|mailto):\/\/[^\s]+/.exec(text))) {
          const value = match[0]
          const protectedTag = this.retag('span')
          protectedTag.nocase = true
          const protectedText: Fragment = { kind: 'text', tag: this.retag('#text'), value, offset: this.titleText.length, title: false }
          this.titleText += value
          children.push({ kind: 'element', tag: protectedTag, children: [protectedText] })
          text = text.substring(value.length)
        }
        else {
          // Consume unprotected words together, or a single remaining character.
          match = unprotectedWord.exec(text)
          const value = match ? match[0] : text[0]
          this.plaintext(children, value, skipTitle)
          text = text.substring(value.length)
        }
      }
    }

    // Move protected children outside this wrapper, splitting the wrapper
    // around its siblings so case protection surrounds formatting commands.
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

  /** Preserve serialized raw content while retaining its position in title-case context. */
  private raw(tag: Tag, value: string): Fragment[] {
    // The title-caser sees same-length placeholder text, not the raw LaTeX.
    this.titleText += ''.padStart(value.length, 'latex')
    return [{ kind: 'raw', tag, value }]
  }

  /** Expand ligatures and append text, recording its UTF-16 title offset. */
  private plaintext(children: Fragment[], text: string, noTitle: boolean): void {
    text = text.replace(ligatureRE, ligature => ligatures[ligature])
    const previous = children.at(-1)
    if (previous?.kind === 'text') {
      previous.value += text
    }
    else {
      children.push({
        kind: 'text',
        tag: this.retag('#text'),
        value: text,
        offset: this.titleText.length,
        title: !noTitle,
      })
    }
    this.titleText += text
  }

  /** Map an element to the LaTeX emitted before and after its children. */
  private latexForTag(tag: Tag): Wrapper {
    // HTML heading levels map to section commands
    if (tag.nodeName.match(/^h\d+$/)) {
      return [`\n\n\\${ 'sub'.repeat(parseInt(tag.nodeName[1]) - 1) }section{`, '}\n\n']
    }
    switch (tag.nodeName) {
      case 'i':
      case 'em':
      case 'italic':
      case 'emphasis':
        // BibLaTeX uses its bibliography-aware emphasis command.
        if (this.translation.BetterBibTeX) {
          return ['\\emph{', '}']
        }
        else {
          return ['\\mkbibemph{', '}']
        }

      case 'b':
      case 'strong':
        return ['\\textbf{', '}']

      case 'tt':
      case 'code':
        return ['\\texttt{', '}']

      case 'a':
        /* zotero://open-pdf/0_5P2KA4XM/7 is actually a reference. */
        if (tag.attr?.href && tag.attr.href.length) {
          return [`\\href{${ tag.attr.href.replace(/[{}]/g, '').replace(/([\\%#])/g, '\\$1') }}{`, '}']
        }
        else {
          return ['', '']
        }

      case 'sup':
        return ['\\textsuperscript{', '}']

      case 'sub':
        return ['\\textsubscript{', '}']

      case 'br':
        return ['\n', '']

      case 'p':
      case 'div':
      case 'table':
      case 'tr':
        return ['\n\\par\n', '\n\\par\n']

      case 'ol':
        return ['\n\n\\begin{enumerate}\n', '\n\n\\end{enumerate}\n']
      case 'ul':
        return ['\n\n\\begin{itemize}\n', '\n\n\\end{itemize}\n']
      case 'li':
        return ['\n\\item ', '']

      case 'span':
      case 'sc':
      case 'nc':
        return ['', ''] // ignore, handled by the relax/nocase/smallcaps handler below

      case 'address':
        return ['', ''] // take only contents

      case 'header':
      case 'section':
        return ['', ''] // not really a good analogue for this

      case 'td':
      case 'th':
        return [' ', ' ']

      case '#comment':
      case '#document':
      case '#document-fragment':
      case 'tbody':
      case 'html':
      case 'head':
      case 'body':
        return ['', ''] // ignore

      case 'blockquote':
        return ['\n\n\\begin{quotation}\n', '\n\n\\end{quotation}\n']

      case 'img':
        // latex does not support remote images
        // if (tag.attr.src) latex = `\\includegraphics{${tag.attr.src}}`
        return ['', tag.attr.title || '']

      default:
        log.error(`unexpected tag '${ tag.nodeName }' (${ Object.keys(tag) })`)
        return ['', '']
    }
  }

  /** Apply formatting flags, emit the prefix and return the suffix. */
  private open(tag: Tag, [prefix, suffix]: Wrapper): string {
    // Line breaks on an empty line make LaTeX unhappy.
    if (tag.nodeName === 'br' && this.latex !== '' && this.latex.at(-1) !== '\n') prefix = `\\\\${prefix}`
    if (prefix || suffix) [prefix, suffix] = this.embrace([prefix, suffix], /^\\[a-z]+{$/.test(prefix) && suffix === '}')
    if (tag.smallcaps) [prefix, suffix] = this.embrace([`\\textsc{${prefix}`, `${suffix}}`], true)
    if (tag.tt) [prefix, suffix] = this.embrace([`\\texttt{${prefix}`, `${suffix}}`], true)
    if (tag.nocase) [prefix, suffix] = [`{{${prefix}`, `${suffix}}}`]
    if (tag.relax) [prefix, suffix] = [`{\\relax ${prefix}`, `${suffix}}`]
    if (tag.enquote) {
      // BibLaTeX provides its own bibliography-aware quotation command.
      if (this.translation.BetterBibTeX) {
        prefix = `\\enquote{${prefix}`
      }
      else {
        prefix = `\\mkbibquote{${prefix}`
      }
      suffix += '}'
    }

    this.latex += prefix
    return suffix
  }

  /** Apply the export mode's outer brace-protection rules to a LaTeX wrapper. */
  private embrace([prefix, suffix]: Wrapper, condition: boolean): Wrapper {
    /* holy mother of %^$#^%$@ the bib(la)tex case conversion rules are insane */
    /* https://github.com/retorquere/zotero-better-bibtex/issues/541 */
    /* https://github.com/plk/biblatex/issues/459 ... oy! */
    // With case protection enabled, BibTeX starts embracing immediately;
    // BibLaTeX does so when output does not begin with a command. Only
    // templates selected by the caller are wrapped.
    if (!this.embraced) {
      this.embraced = (this.options.exportCaseProtection && (((this.latex || prefix)[0] !== '\\') || this.translation.BetterBibTeX)) as boolean
    }
    if (!this.embraced || !condition) return [prefix, suffix]
    return [`{${prefix}`, `${suffix}}`]
  }

  /** Convert text to LaTeX, collecting packages and preserving command spacers. */
  private chars(text, nocased) {
    // Full HTML mode decodes an additional layer of entities after parse5.
    if (this.options.html) text = decodeHTMLAttribute(text)
    this.latex += this.tx.tolatex(text, { bracemath: !nocased, preservemacrospacers: true, packages: this.packages })
  }
}
