function setURL(id, url) {
  const element = document.getElementById(id)
  element.value = url
  element.setAttribute('style', `min-width: ${url.length / 2}em; color: blue;`)
  return element.offsetWidth
}

function update() {
  const params = window.arguments[0]
  const ext = document.getElementById('formats').value
  document.getElementById('pull-export-long-available').hidden = !params.url.long
  window.resizeTo(Math.max(
    setURL('pull-export-short', params.url.short + ext),
    setURL('pull-export-long', params.url.long + ext)
  ), window.outerHeight)
}

window.addEventListener('load', () => {
  document.getElementById('formats').addEventListener('command', update)
  update()
}, { once: true })
