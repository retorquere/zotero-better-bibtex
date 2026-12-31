(() => {
  const choice = {}

  function gate() {
    const ok = document.getElementById('ok')

    document.querySelectorAll('input[type="radio"][name="overwrite"]').forEach(radio => {
      radio.disabled = choice.migrate === 'none'
    })

    const dynamic = typeof choice.dynamic === 'boolean'
    const overwrite = typeof choice.overwrite === 'boolean'
    switch (choice.migrate || '') {
      case '':
        ok.disabled = true
        break
      case 'none':
        ok.disabled = !dynamic
        break
      default:
        ok.disabled = !overwrite || !dynamic
        break
    }
  }

  function migrate(element) {
    choice.migrate = element.value
    gate()
  }

  function overwrite(element) {
    choice.overwrite = element.value === 'yes'
    gate()
  }

  function dynamic(element) {
    choice.dynamic = element.value === 'yes'
    gate()
  }

  function finish(value) {
    choice.migrate = value || choice.migrate
    Object.assign(window.arguments[0], choice)
    window.close()
  }

  function init() {
    window.sizeToContent()
    const params = window.arguments[0]
    if (!params.pinned) document.getElementById('pinned')?.style.setProperty('display', 'none')

    document.querySelectorAll('.header').forEach(header => {
      header.innerHTML = header.innerHTML.replace(/[{]([a-z]+)[}]/g, (_, property) => `${params[property]}`)
    })
  }

  document.addEventListener('change', event => {
    const element = event.target
    if (!(element instanceof HTMLInputElement)) return

    switch (element.name) {
      case 'migrate':
        migrate(element)
        break
      case 'overwrite':
        overwrite(element)
        break
      case 'dynamic':
        dynamic(element)
        break
    }
  })

  document.getElementById('postpone').addEventListener('click', () => finish('postpone'))
  document.getElementById('ok').addEventListener('click', () => finish())
  window.addEventListener('load', init, { once: true })
})()
