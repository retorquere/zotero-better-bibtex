import fs from 'node:fs'
import path from 'node:path'
import { parse, stringify } from 'yaml'

const docs = 'site/docs-source'
const output = 'site/src/content/docs'

function markdownFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) return markdownFiles(file)
    return file.endsWith('.md') ? [file] : []
  })
}

function routeFor(file) {
  const relative = path.posix.relative(docs, file).replace(/\\/g, '/').replace(/\.md$/, '')
  if (relative === 'index' || relative.endsWith('/index')) {
    const directory = relative.replace(/(^|\/)index$/, '')
    return directory ? `/${directory}/` : '/'
  }
  return `/${relative}/`
}

function normalizedRoute(route) {
  return route.replace(/\/+$/, '').toLocaleLowerCase() || '/'
}

function splitFrontmatter(content) {
  const match = content.match(/^\s*---\s*\n([\s\S]*?)\n---\s*\n?/)
  if (!match) return { data: {}, body: content, prefix: '' }
  return {
    data: parse(match[1]) || {},
    body: content.slice(match[0].length),
    prefix: match[0],
  }
}

const files = markdownFiles(docs)
const routes = new Map(files.map(file => [normalizedRoute(routeFor(file)), routeFor(file)]))
const redirects = {}

fs.rmSync(output, { recursive: true, force: true })

for (const file of files) {
  const { data } = splitFrontmatter(fs.readFileSync(file, 'utf8'))
  for (const alias of data.aliases || []) {
    const source = `/${String(alias).replace(/^\/+|\/+$/g, '')}`
    const destination = routeFor(file)
    const sourceKey = normalizedRoute(source)
    const existing = redirects[source]
    if (routes.has(sourceKey)) {
      console.warn(`Skipping redirect ${source} -> ${destination}: it conflicts with a page`)
    }
    else if (existing && normalizedRoute(existing) !== normalizedRoute(destination)) {
      console.warn(`Skipping redirect ${source} -> ${destination}: it conflicts with ${existing}`)
    }
    else {
      redirects[source] = destination
    }
  }
}

fs.writeFileSync('site/redirects.json', `${JSON.stringify(redirects, null, 2)}\n`)

function resolveReference(reference, file) {
  const [referencePath, ...fragment] = reference.split('#')
  const normalized = referencePath.replace(/^\/+/, '').replace(/\.md$/, '').replace(/(^|\/)_index$/, '$1index')
  const candidates = referencePath.startsWith('/')
    ? [path.resolve(docs, normalized)]
    : [path.resolve(path.dirname(file), normalized), path.resolve(docs, normalized)]
  const basename = path.posix.basename(normalized)
  const matches = files.filter(candidate => path.basename(candidate, '.md') === basename)
  if (matches.length === 1) candidates.push(path.resolve(matches[0]))

  let target
  for (const candidate of candidates) {
    const possibilities = [
      candidate,
      `${candidate}.md`,
      path.join(candidate, 'index.md'),
    ]
    target = possibilities.find(possibility => fs.existsSync(possibility) && fs.statSync(possibility).isFile())
    if (target) break
  }

  if (!target || !target.startsWith(`${path.resolve(docs)}${path.sep}`) && target !== path.join(docs, 'index.md')) {
    throw new Error(`Could not resolve Hugo ref ${JSON.stringify(reference)} in ${file}`)
  }

  let relative = path.posix.relative(routeFor(file), routeFor(target))
  if (!relative) relative = './'
  else if (!relative.startsWith('.')) relative = `./${relative}`
  if (!relative.endsWith('/')) relative += '/'
  return `${relative}${fragment.length ? `#${fragment.join('#')}` : ''}`
}

function htmlTable(rows) {
  return `<table>\n<tbody>\n${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('\n')}\n</tbody>\n</table>`
}

function htmlList(rows) {
  return `<ul class="citekey-fields">\n${rows.flat().map(field => `<li>${field}</li>`).join('\n')}\n</ul>`
}

function formatters(name) {
  return JSON.parse(fs.readFileSync(`site/data/citekeyformatters/${name}.json`, 'utf8'))
    .map(entry => [
      `<article class="citekey-function"><h3>${entry.summary}</h3>`,
      entry.description ? `<p>${entry.description}</p>` : '',
      entry.parameters,
      '</article>',
    ].join(''))
    .join('\n')
}

function expandShortcodes(content, file) {
  const replacements = [
    [/\{\{[%<]\s*preferences\/header\s*[%>]\}\}/g,
      'The Better BibTeX Configuration can be found under the regular Zotero preferences pane, tab \'Better BibTeX\'.\n\nThe configuration of Better BibTeX is a little baroque compared to the standard Zotero Bib(La)TeX exporters (which only have hidden preferences). The defaults should just work, but here is an attempt to describe what they do.\n\n**Making any change here will drop your entire export cache.** This is usually not a problem unless you have a really large library, but you can read about what is involved [here]({{< ref . "performance" >}}).'],
    [/\{\{[%<]\s*json-rpc\s*[%>]\}\}/g, fs.readFileSync('build/docs/json-rpc.md', 'utf8')],
    [/\{\{[%<]\s*extra-fields\s*[%>]\}\}/g, fs.readFileSync('build/docs/extra-fields.md', 'utf8')],
    [/\{\{<\s*citekey-formatters\/functions\s*>\}\}/g, formatters('functions')],
    [/\{\{<\s*citekey-formatters\/filters\s*>\}\}/g, formatters('filters')],
    [/\{\{<\s*citekey-formatters\/fields\s*>\}\}/g,
      htmlList(JSON.parse(fs.readFileSync('site/data/citekeyformatters/fields.json', 'utf8')))],
    [/\{\{<\s*postscript\/fields\s*>\}\}/g,
      htmlTable(JSON.parse(fs.readFileSync('site/data/postscript/fields.json', 'utf8')))],
    [/\{\{<\s*postscript\/itemtypes\s*>\}\}/g,
      htmlTable(JSON.parse(fs.readFileSync('site/data/postscript/itemTypes.json', 'utf8')))],
  ]

  for (const [pattern, replacement] of replacements) content = content.replace(pattern, replacement)
  content = content.replace(/\{\{[%<]\s*citekey-formatters\/creatortypes\s*[%>]\}\}/g,
    fs.readFileSync('build/docs/creatortypes.md', 'utf8'))

  content = content.replace(/\{\{[%<]\s*gravizo(?:\s+["']([^"']*)["'])?\s*[%>]\}\}([\s\S]*?)\{\{[%<]\s*\/\s*gravizo\s*[%>]\}\}/g,
    (_match, title, diagram) => {
      title = title?.trim() || 'Diagram'
      const source = `https://g.gravizo.com/svg?${encodeURIComponent(diagram.trim())}`
      return `<figure><img src="${source}" alt="${title}" /><figcaption>${title}</figcaption></figure>`
    })

  content = content.replace(/\{\{[<%]\s*ref\b([\s\S]*?)\s*[>%]\}\}/g, (match, arguments_) => {
    const reference = arguments_.match(/["']([^"']+)["']/)?.[1]
    if (!reference) throw new Error(`Could not parse Hugo ref ${match} in ${file}`)
    return resolveReference(reference, file)
  })

  content = content.replace(/\]\(((?!https?:\/\/)[^)\s]+\.md(?:#[^)\s]*)?)\)/g,
    (_match, reference) => `](${resolveReference(reference, file)})`)

  return content
}

for (const file of files) {
  const original = fs.readFileSync(file, 'utf8')
  const { data, body } = splitFrontmatter(original)
  delete data.weight
  delete data.linktitle
  delete data['tex.origtitle']
  if (data.tex && typeof data.tex === 'object') {
    delete data.tex.origtitle
    if (Object.keys(data.tex).length === 0) delete data.tex
  }
  const transformed = `---\n${stringify(data)}---\n${expandShortcodes(body, file)}`
  if (transformed.includes('{{<') || transformed.includes('{{%')) {
    throw new Error(`Unconverted Hugo shortcode remains in ${file}`)
  }
  const generated = path.join(output, path.relative(docs, file))
  fs.mkdirSync(path.dirname(generated), { recursive: true })
  fs.writeFileSync(generated, transformed)
}
