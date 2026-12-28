import { defineConfig } from 'astro/config'
import starlight from '@astrojs/starlight'
import redirects from './redirects.json' with { type: 'json' }

const base = '/zotero-better-bibtex'

export default defineConfig({
  site: 'https://retorque.re',
  base,
  trailingSlash: 'always',
  outDir: './public',
  publicDir: './static',
  redirects: Object.fromEntries(
    Object.entries(redirects).map(([source, destination]) => [
      source,
      `${base}${destination}`,
    ]),
  ),
  integrations: [
    starlight({
      title: 'Better BibTeX for Zotero',
      favicon: '/better-bibtex.ico',
      customCss: ['./src/styles/citekey-fields.css'],
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/retorquere/zotero-better-bibtex' },
      ],
      sidebar: [
        {
          label: 'Start here',
          items: [
            { label: 'Overview', link: '/' },
            { label: 'Installation', link: '/installation/' },
          ],
        },
        { label: 'Citation keys', items: [{ autogenerate: { directory: 'citing' } }] },
        { label: 'Exporting', items: [{ autogenerate: { directory: 'exporting' } }] },
        { label: 'Preferences', items: [{ autogenerate: { directory: 'preferences' } }] },
        { label: 'Support', items: [{ autogenerate: { directory: 'support' } }] },
        {
          label: 'Project',
          items: [
            { label: 'Sponsoring', link: '/sponsoring/' },
            { label: 'Changelog', link: '/changelog/' },
            { label: 'Download', link: 'https://github.com/retorquere/zotero-better-bibtex/releases/latest' },
          ],
        },
      ],
    }),
  ],
})
