const fs = require('fs')
const path = require('path')
const puppeteer = require('puppeteer')

async function run() {
  const url = process.argv[2] || 'http://localhost:5173'
  const out = path.resolve('/tmp/frontend_screenshot.png')
  const logs = []
  try {
    const browser = await puppeteer.launch({ args: ['--no-sandbox','--disable-setuid-sandbox'] })
    const page = await browser.newPage()
    page.on('console', (msg) => {
      logs.push({ type: 'console', text: msg.text(), location: msg.location() })
      console.log('CONSOLE>', msg.type(), msg.text())
    })
    page.on('pageerror', (err) => {
      logs.push({ type: 'pageerror', text: err.message, stack: err.stack })
      console.error('PAGEERROR>', err.stack)
    })
    page.on('requestfailed', (req) => {
      logs.push({ type: 'requestfailed', url: req.url(), err: req.failure() })
      console.error('REQFAILED>', req.url(), req.failure())
    })

    await page.setViewport({ width: 1280, height: 900 })
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 15000 }).catch(e => console.error('goto error', e && e.message))
    await page.screenshot({ path: out, fullPage: true })
    console.log('Saved screenshot to', out)
    await browser.close()
    fs.writeFileSync('/tmp/frontend_console.log', JSON.stringify(logs, null, 2))
    console.log('Wrote logs to /tmp/frontend_console.log')
  } catch (e) {
    console.error('ERROR RUNNING PUPPETEER', e.stack || e)
  }
}

run()
