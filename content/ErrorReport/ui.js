document.addEventListener('command', event => {
  const command = event.target.getAttribute('data-bbt-command')
  switch (command) {
    case 'restart-with-debug':
      window.ErrorReport.restartWithDebugEnabled()
      break
    case 'stop-profiling':
      window.ErrorReport.stopRuntimeProfiling()
      break
    case 'save-report':
      void window.ErrorReport.save()
      break
  }
})

document.addEventListener('click', event => {
  if (event.target.closest('[data-bbt-action="open-issues"]')) {
    Zotero.launchURL('https://github.com/retorquere/zotero-better-bibtex/issues/new/choose')
  }
})

window.addEventListener('load', () => {
  Zotero.BetterBibTeX.ErrorReport.load(window).catch(err => Zotero.debug(`BBT.ErrorReport: error: ${err}\n${err.stack}`))
}, { once: true })
