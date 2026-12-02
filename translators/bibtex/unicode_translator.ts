/**
 * Convert HTML or pseudo-HTML to LaTeX in phases:
 * 1. Replace configured quote pairs, escape unsupported pseudo-HTML and entities when needed, then parse with parse5.
 * 2. Build fragments and a title-case input string, recording each text fragment's position and whether to use its cased text.
 *    Put case-protection braces around formatting commands containing protected text.
 * 3. Title-case eligible text and render fragments through the selected BibTeX/BibLaTeX transform.
 * 4. Resolve command spacers when needed and normalize paragraph and line-break commands.
 *
 * Raw script and math-pre content bypass text conversion; text transforms collect required packages.
 */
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
const quotePatterns = new Map<string, { re: RegExp; repl: string }>

type Wrapper = [prefix: string, suffix: string]

// Keep structured LaTeX output pieces separate until title casing and case-protection hoisting are complete.
type Fragment =
  | {
    kind: 'element'
    wrap: Wrapper
    protectCase: boolean
    discard: boolean
    lineBreak: boolean
    smallcaps: boolean
    relax: boolean
    enquote: boolean
    children: Fragment[]
  }
  | {
    kind: 'text'
    value: string
    offset: number // UTF-16 start index in titleText
    applyTitleCase: boolean
  }
  | { kind: 'raw'; value: string }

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
  // Title-case the text as a whole. Each fragment's offset lets walk() find its
  // corresponding text in the title-cased result.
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

    const fragments = this.fragments(parseFragment(source, { sourceCodeLocationInfo: true }), false, true)
    // Hoisting case protection can split the root into multiple fragments.
    if (fragments.length === 1) return fragments[0]
    return {
      kind: 'element',
      wrap: ['', ''],
      protectCase: false,
      discard: false,
      lineBreak: false,
      smallcaps: false,
      relax: false,
      enquote: false,
      children: fragments,
    }
  }

  /** Render the transformed tree, substituting title-cased text where allowed. */
  private walk(fragment: Fragment, title: string, isCaseProtected: boolean): void {
    if (fragment.kind === 'text') {
      this.chars(title && fragment.applyTitleCase ? title.substr(fragment.offset, fragment.value.length) : fragment.value, isCaseProtected)
      return
    }
    if (fragment.kind === 'raw') {
      this.latex += fragment.value
      return
    }

    // Suppress redundant protection inside an already protected ancestor.
    const protectCase = fragment.protectCase && !(this.options.exportCaseProtection && isCaseProtected)
    // Discard redundant structural wrappers rather than emitting extra LaTeX
    // around their only child. Derived flags are not checked here.
    const discard = fragment.discard && !protectCase && fragment.children.length === 1
    let [prefix, suffix] = ['', '']
    if (!discard) {
      [prefix, suffix] = fragment.wrap
      // Line breaks on an empty line make LaTeX unhappy.
      if (fragment.lineBreak && this.latex && !this.latex.endsWith('\n')) prefix = `\\\\${prefix}`
      if (prefix || suffix) [prefix, suffix] = this.embrace([prefix, suffix], /^\\[a-z]+{$/.test(prefix) && suffix === '}')
      if (fragment.smallcaps) [prefix, suffix] = this.embrace([`\\textsc{${prefix}`, `${suffix}}`], true)
      if (protectCase) [prefix, suffix] = [`{{${prefix}`, `${suffix}}}`]
      if (fragment.relax) [prefix, suffix] = [`{\\relax ${prefix}`, `${suffix}}`]
      if (fragment.enquote) {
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
    }

    for (const child of fragment.children) {
      this.walk(child, title, isCaseProtected || protectCase)
    }

    this.latex += suffix
  }

  /**
   * Convert a parse5 node to fragments, collecting title text and hoisting protected children.
   * A node can produce several siblings when protection splits its wrapper.
   */
  private fragments(node: DefaultTreeAdapterTypes.Node, isCaseProtected: boolean, applyTitleCase: boolean): Fragment[] {
    // Document fragments and non-element nodes do not have attrs.
    const attr: Record<string, string> = {}
    if ('attrs' in node) {
      for (const { name, value } of node.attrs) attr[name] = value
    }
    let wrap: Wrapper = ['', '']
    let protectCase = false
    let discard = false
    let lineBreak = false
    let smallcaps = false
    let relax = false
    let enquote = false
    let childrenApplyTitleCase = applyTitleCase
    const classes = (attr.class || '').trim().split(/\s+/)
    if (node.nodeName.match(/^h\d+$/)) {
      wrap = [`\n\n\\${ 'sub'.repeat(parseInt(node.nodeName[1]) - 1) }section{`, '}\n\n']
    }
    else {
      switch (node.nodeName) {
        case 'script':
          // Raw LaTeX bypasses text conversion and title casing.
          return this.raw(serialize(node))

        case 'pre':
          // Pseudo-HTML pre and math pre are raw; other HTML pre is monospaced.
          if (!this.options.html || classes.includes('math')) {
            return this.raw(serialize(node))
          }
          wrap = ['\\texttt{', '}']
          break

        case 'tt':
        case 'code':
          wrap = ['\\texttt{', '}']
          break

        case 'nc':
          attr.nocase = 'nocase'
          break

        case 'sc':
          attr.smallcaps = 'smallcaps'
          break

        case 'i':
        case 'em':
        case 'italic':
        case 'emphasis':
          // BibLaTeX uses its bibliography-aware emphasis command.
          wrap = this.translation.BetterBibTeX ? ['\\emph{', '}'] : ['\\mkbibemph{', '}']
          break

        case 'b':
        case 'strong':
          wrap = ['\\textbf{', '}']
          break

        case 'a':
          /* zotero://open-pdf/0_5P2KA4XM/7 is actually a reference. */
          if (attr.href) wrap = [`\\href{${ attr.href.replace(/[{}]/g, '').replace(/([\\%#])/g, '\\$1') }}{`, '}']
          break

        case 'sup':
          wrap = ['\\textsuperscript{', '}']
          childrenApplyTitleCase = false
          break

        case 'sub':
          wrap = ['\\textsubscript{', '}']
          childrenApplyTitleCase = false
          break

        case 'br':
          wrap = ['\n', '']
          lineBreak = true
          break

        case 'p':
        case 'table':
        case 'tr':
          wrap = ['\n\\par\n', '\n\\par\n']
          break

        case 'div':
          wrap = ['\n\\par\n', '\n\\par\n']
          discard = true
          break

        case 'ol':
          wrap = ['\n\n\\begin{enumerate}\n', '\n\n\\end{enumerate}\n']
          break

        case 'ul':
          wrap = ['\n\n\\begin{itemize}\n', '\n\n\\end{itemize}\n']
          break

        case 'li':
          wrap = ['\n\\item ', '']
          break

        case 'span':
          discard = true
          break

        case 'address':
          break

        case 'header':
        case 'section':
          break

        case 'td':
        case 'th':
          wrap = [' ', ' ']
          break

        case '#document':
        case '#document-fragment':
          discard = true
          break

        case '#comment':
        case 'tbody':
        case 'html':
        case 'head':
        case 'body':
          break

        case 'blockquote':
          wrap = ['\n\n\\begin{quotation}\n', '\n\n\\end{quotation}\n']
          break

        case 'img':
          // latex does not support remote images
          // if (attr.src) latex = `\\includegraphics{${attr.src}}`
          wrap = ['', attr.title || '']
          break

        default:
          log.error(`unexpected tag '${ node.nodeName }' (${ Object.keys(node) })`)
          break
      }
    }

    // Explicit attributes, classes and CSS can carry formatting flags.
    if (attr.nocase || classes.includes('nocase')) protectCase = !isCaseProtected
    if (protectCase) childrenApplyTitleCase = false
    if (attr.relax || classes.includes('relax')) relax = true
    if (classes.includes('enquote') || attr.enquote) enquote = true
    if (!attr.smallcaps && (attr.style || '').match(/small-caps/i)) attr.smallcaps = 'smallcaps'
    if (classes.includes('smallcaps') || attr.smallcaps) smallcaps = true

    // Superscripts, subscripts and protected text contribute to title-case
    // context but must not themselves be title-cased.
    const children: Fragment[] = []
    for (const child of ('childNodes' in node ? node.childNodes : [])) {
      if (child.nodeName !== '#text' || !('value' in child)) {
        children.push(...this.fragments(child, isCaseProtected || protectCase, childrenApplyTitleCase))
        continue
      }

      // Do not infer more case-protected words when protection is disabled or
      // an ancestor already protects this text.
      if (!this.options.exportCaseProtection || isCaseProtected) {
        this.plaintext(children, child.value, childrenApplyTitleCase)
        continue
      }

      let text: string = child.value
      let match: RegExpExecArray | null
      while (text) {
        // Leading whitespace, colons and question marks do not consume sentence-start state.
        if ((match = leadingWhitespace.exec(text)) || (match = /^[:?]/.exec(text))) {
          this.plaintext(children, match[0], childrenApplyTitleCase)
          text = text.substring(match[0].length)
          continue
        }
        // The initial capital of an ordinary sentence is not evidence that the
        // first word needs case protection.
        if (this.sentenceStart && (match = leadingUnprotectedWord.exec(`${text} `))) {
          this.sentenceStart = false
          this.plaintext(children, match[1], childrenApplyTitleCase)
          text = text.substring(match[1].length)
          continue
        }
        this.sentenceStart = false
        // Protect mixed-case words when enabled, and URLs regardless of that preference.
        if ((this.translation.collected.preferences.exportBraceProtection && (match = protectedWords.exec(text))) || (match = /^(https?|mailto):\/\/[^\s]+/.exec(text))) {
          const value = match[0]
          children.push({
            kind: 'element',
            wrap: ['', ''],
            protectCase: true,
            discard: false,
            lineBreak: false,
            smallcaps: false,
            relax: false,
            enquote: false,
            children: [{ kind: 'text', value, offset: this.titleText.length, applyTitleCase: false }],
          })
          this.titleText += value
          text = text.substring(value.length)
        }
        else {
          // Consume unprotected words together, or a single remaining character.
          match = unprotectedWord.exec(text)
          const value = match ? match[0] : text[0]
          this.plaintext(children, value, childrenApplyTitleCase)
          text = text.substring(value.length)
        }
      }
    }

    const element: Fragment = {
      kind: 'element',
      wrap,
      protectCase,
      discard: discard && Object.keys(attr).length === 0,
      lineBreak,
      smallcaps,
      relax,
      enquote,
      children,
    }

    // Move protected children outside this wrapper, splitting the wrapper
    // around its siblings so case protection surrounds formatting commands.
    if (this.options.exportCaseProtection && !protectCase && children.some(child => child.kind === 'element' && child.protectCase)) {
      return children.map(child => {
        if (child.kind === 'element' && child.protectCase) {
          const inner: Fragment = { ...element, children: child.children }
          return { ...child, children: [inner] }
        }
        return { ...element, children: [child] }
      })
    }
    return [element]
  }

  /** Preserve serialized raw content while retaining its position in title-case context. */
  private raw(value: string): Fragment[] {
    // Use lowercase placeholder text so TeX syntax does not affect title-case word detection.
    // Its length keeps later text offsets aligned; the raw fragment is still emitted unchanged.
    this.titleText += ''.padStart(value.length, 'latex')
    return [{ kind: 'raw', value }]
  }

  /** Expand ligatures and append text, recording its UTF-16 title offset. */
  private plaintext(children: Fragment[], text: string, applyTitleCase: boolean): void {
    text = text.replace(ligatureRE, ligature => ligatures[ligature])
    const previous = children.at(-1)
    if (previous?.kind === 'text') {
      previous.value += text
    }
    else {
      children.push({
        kind: 'text',
        value: text,
        offset: this.titleText.length,
        applyTitleCase,
      })
    }
    this.titleText += text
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
  private chars(text, isCaseProtected) {
    // Full HTML mode decodes an additional layer of entities after parse5.
    if (this.options.html) text = decodeHTMLAttribute(text)
    this.latex += this.tx.tolatex(text, { bracemath: !isCaseProtected, preservemacrospacers: true, packages: this.packages })
  }
}
