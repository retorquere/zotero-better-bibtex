#!/usr/bin/env python3

import re

with open('README.md') as f:
  readme = f.read()
warning = '<!-- WARNING: GENERATED FROM https://github.com/retorquere/zotero-better-bibtex/blob/master/README.md. EDITS WILL BE OVERWRITTEN -->'

page = f"""
---
title: Better BibTeX for Zotero
weight: 5
aliases:
  - /Home
---
{warning}
""".lstrip().split('\n')

sponsoring = f"""
---
title: Sponsoring BBT
---
{warning}
""".lstrip().split('\n')

appendto = page
for line in readme.split('\n'):
  if 'gitter' in line: continue
  if line.startswith('# Better BibTeX for Zotero'): continue
  if line.startswith('## ') and 'sponsor' in line.lower():
    appendto = sponsoring
    continue

  line = re.sub(r'\[!\[.*', '', line)

  line = re.sub(r'\(https:\/\/(retorquere\.github\.io|retorque\.re)\/zotero-better-bibtex(\/.*?)\/?\)', "({{< ref \"\\2\" >}})", line)
  appendto.append(line)

with open('site/docs-source/index.md', 'w') as f:
  print("\n".join(page), file=f)
with open('site/docs-source/sponsoring.md', 'w') as f:
  print("\n".join(sponsoring), file=f)

with open('CHANGELOG.md') as f:
  page = f.read()
warning = '<!-- WARNING: GENERATED FROM https://github.com/retorquere/zotero-better-bibtex/blob/master/CHANGELOG.md. EDITS WILL BE OVERWRITTEN -->'
page = f"""
---
title: Changelog
weight: 500
---
{warning}
{page}
"""
with open('site/docs-source/changelog.md', 'w') as f:
  print(page, file=f)
