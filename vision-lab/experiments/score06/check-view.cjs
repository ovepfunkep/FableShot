// Offline browser check. No screenshots, traces, or copies of the report.
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('../../../web/node_modules/playwright')

const url = pathToFileURL(path.resolve(__dirname, '../../.cam05-local/deep-score06/index.html')).href

async function check(browser, width, height) {
  const page = await browser.newPage({
    viewport: { width, height }, offline: true, isMobile: width < 600, hasTouch: width < 600
  })
  const errors = []
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  page.on('request', req => { if (!/^(file|data):/.test(req.url())) errors.push('External request') })
  await page.goto(url)
  await page.waitForSelector('#frames button')
  const count = selector => page.locator(selector).count()
  const n = await count('#frames button')
  const methods = await count('#variant option')
  assert.ok(n > 0 && methods > 1)
  assert.equal(await count('#methods button'), methods)
  let stages = 0
  for (let i = 0; i < n; i++) {
    await page.locator('#frames button').nth(i).click()
    await page.waitForFunction(i => {
      const img = document.getElementById('image'), f = data.frames[i]
      return img.getAttribute('src') === f.image && img.complete &&
        img.naturalWidth === f.width && img.naturalHeight === f.height &&
        document.getElementById('failure').hidden
    }, i)
    for (const gate of [5, 10, 15]) {
      await page.locator('#gates button[value="' + gate + '"]').click()
      // Exercise every select change synchronously, without reloading the same PNG.
      await page.evaluate(({ i, gate }) => {
        const el = id => document.getElementById(id)
        const select = el('variant'), f = data.frames[i]
        for (const key of Object.keys(data.variants)) {
          select.value = key
          select.dispatchEvent(new Event('change', { bubbles: true }))
          const r = f.results[key].byGate[gate]
          const counts = (row, s) => [s.tp, s.fp, s.fn].every((v, j) => +row.cells[j + 1].textContent === v)
          if (el('heading').textContent !== data.variants[key].title ||
              !counts(el('counts').rows[0], r.stats) ||
              !counts(el('counts').rows[1], data.summary[key][gate]) ||
              !counts(el('methods').querySelector('.active'), data.summary[key][gate]) ||
              el('observations').children.length !== f.truth.length + r.fp.length ||
              el('marks').querySelectorAll('text').length !== f.truth.length ||
              document.documentElement.scrollWidth > innerWidth) {
            throw new Error('Review mismatch ' + [innerWidth, i + 1, key, gate].join('/'))
          }
        }
      }, { i, gate })
    }
    await page.uncheck('#showTruth')
    await page.uncheck('#showPred')
    assert.equal(await count('#marks > *'), 0)
    for (const [name, size] of await page.evaluate(i =>
      Object.entries(data.frames[i].stages).map(([k, pts]) => [k, pts.length]), i)) {
      await page.selectOption('#stage', name)
      assert.ok(await page.isVisible('#stageLegend'))
      if (size) assert.ok(await count('#marks path') > 0)
      stages++
    }
    await page.selectOption('#stage', '')
    assert.equal(await count('#marks > *'), 0)
    await page.check('#showTruth')
    await page.check('#showPred')
  }
  assert.ok(stages > 0)
  await page.check('#rings')
  assert.equal(await count('#marks polyline'), 10)
  await page.uncheck('#rings')
  assert.ok(await count('#stress tr') > 0)
  await page.click('#original')
  assert.equal(await count('#marks > *'), 0)
  await page.click('#original')
  assert.ok(await count('#marks path') > 0)
  await page.click('#plus')
  assert.equal(await page.textContent('#scale'), '150%')
  await page.click('#minus')
  assert.equal(await page.textContent('#scale'), '100%')
  await page.locator('#observations button').first().click()
  assert.ok(await page.isVisible('#focus strong'))
  assert.ok(parseInt(await page.textContent('#scale')) > 100)
  await page.click('#fit')
  assert.equal(await page.textContent('#scale'), '100%')
  await page.selectOption('#scope', '0')
  await page.locator('#methods button').first().click()
  assert.equal(await page.getAttribute('#frames button[aria-pressed=true]', 'value'), '0')
  assert.deepEqual(errors, [])
  await page.close()
  console.log(width + '×' + height, n * methods * 3, 'states,', stages, 'stage switches, offline checks passed')
}

async function run() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    await check(browser, 1280, 900)
    await check(browser, 390, 844)
  } finally { await browser.close() }
}
run().catch(e => { console.error(e.message.slice(0, 900)); process.exitCode = 1 })
