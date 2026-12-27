// Check the generated, private report offline. No user scores are written to Downloads.
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { isDeepStrictEqual } = require('node:util')
const { chromium } = require('../../../web/node_modules/playwright')

const url = pathToFileURL(path.resolve(__dirname, '../../.cam05-local/diary-score06/index.html')).href

async function checkDownload(page, expected) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#download')])
  assert.equal(file.suggestedFilename(), 'FableShot-Score06-labels.json')
  let text = ''
  for await (const chunk of await file.createReadStream()) text += chunk
  const result = JSON.parse(text)
  assert.equal(result.schema, 'score06-labels/2')
  assert.deepEqual(Object.keys(result).sort(), Object.keys(expected).sort())
  assert.ok(isDeepStrictEqual(result, expected), 'Downloaded labels or trash flags differ')
}

async function checkEntry(page, index, edits) {
  await page.locator('#frames button[value="' + index + '"]').click()
  const before = await page.evaluate(() => active)
  const { sha, original } = before
  const algorithms = await page.evaluate(() => kinds)
  const originalStats = await page.innerText('#stats')
  const originalScores = await page.innerText('#scores')
  const submit = page.locator('#entry button[type=submit]')
  assert.ok(await page.isVisible('#points'))
  assert.ok(await submit.isVisible())
  assert.ok(await page.isVisible('#noMarks'))
  assert.equal(await page.isVisible('#clear'), before.kind === 'manual')
  if (before.kind === 'manual') {
    const saved = edits.scores[sha]
    if (Array.isArray(saved)) assert.deepEqual(before.expected, [...saved].sort((a, b) => a - b))
    else {
      assert.deepEqual(before.expected, saved.required)
      assert.deepEqual(before.optional, saved.optional)
    }
  }
  await page.fill('#optional', '')
  await page.fill('#points', '11')
  await submit.click()
  assert.ok(await page.innerText('#error'))
  assert.deepEqual(await page.evaluate(() => active.expected), before.expected)

  await page.fill('#points', '0 7 7,10')
  const forward = await page.isEnabled('#next')
  if (forward || await page.isEnabled('#prev')) {
    await page.click(forward ? '#next' : '#prev')
    await page.click(forward ? '#prev' : '#next')
    assert.equal(await page.inputValue('#points'), '0 7 7,10')
  }
  await submit.click()
  assert.equal(await page.innerText('#error'), '')
  assert.ok(await page.isVisible('#clear'))
  const edited = await page.evaluate(() => active)
  assert.equal(edited.sha, sha)
  assert.equal(edited.kind, 'manual')
  assert.deepEqual(edited.expected, [0, 7, 7, 10])
  assert.deepEqual(edited.points, before.points)
  assert.deepEqual(edited.original, original)
  const values = await page.locator('#scores .scoreline').first().locator('.seq span').allTextContents()
  assert.deepEqual(values, ['10', '7', '7', '0'])
  for (const key of algorithms) {
    const result = edited[key]
    assert.deepEqual(result.proposals, original[key].proposals)
    const missing = [...edited.expected]
    const extra = []
    for (const value of original[key].scores) {
      const position = missing.indexOf(value)
      if (position === -1) extra.push(value)
      else missing.splice(position, 1)
    }
    assert.equal(result.matches, edited.expected.length - missing.length)
    assert.deepEqual(result.missing, missing)
    assert.deepEqual(result.extra, extra)
    assert.equal(result.exact, !missing.length && !extra.length)
  }
  edits.scores[sha] = [0, 7, 7, 10]
  await checkDownload(page, edits)

  // An empty photo and a single zero have different denominators.
  await page.fill('#points', '0')
  await submit.click()
  assert.deepEqual(await page.evaluate(() => active.expected), [0])
  edits.scores[sha] = [0]
  await checkDownload(page, edits)
  await page.click('#noMarks')
  const empty = await page.evaluate(() => active)
  assert.equal(empty.kind, 'manual')
  assert.deepEqual(empty.expected, [])
  assert.deepEqual(empty.points, before.points)
  for (const key of algorithms) {
    assert.equal(empty[key].matches, 0)
    assert.deepEqual(empty[key].extra, original[key].scores)
    assert.equal(empty[key].exact, !original[key].scores.length)
  }
  edits.scores[sha] = []
  await checkDownload(page, edits)

  await page.click('[data-mode=original]')
  await page.click('#clear')
  const restored = await page.evaluate(() => active)
  assert.equal(restored.sha, sha)
  assert.deepEqual(restored.original, original)
  for (const key of ['kind', 'expected', ...algorithms]) {
    assert.deepEqual(restored[key], original[key])
  }
  assert.deepEqual(restored.points, before.points)
  assert.equal(await page.locator('#photo svg').count(), 0)
  assert.equal(await page.getAttribute('[data-mode=original]', 'aria-pressed'), 'true')
  assert.ok(!await page.isVisible('#clear'))
  await page.click('[data-mode=original]')
  const marks = original[algorithms[0]].proposals.length + (before.points?.length || 0)
  assert.equal(await page.locator('#photo circle').count(), 2 * marks)
  if (before.kind !== 'manual') {
    assert.equal(await page.innerText('#scores'), originalScores)
    assert.equal(await page.innerText('#stats'), originalStats)
  }
  edits.scores[sha] = null
  await checkDownload(page, edits)
}

async function checkRanges(page, edits) {
  const {sha, kind} = await page.evaluate(() => active)
  const note = 'Несколько строк\nПроверить спорную оценку <b>текст</b> и «кавычки»'
  await page.fill('#comment', note)
  await page.locator('#comment').press('ArrowLeft')
  assert.equal(await page.evaluate(() => active.sha), sha)
  assert.equal(await page.evaluate(() => active.kind), kind)
  edits.comments[sha] = note
  await checkDownload(page, edits)
  const submit = page.locator('#entry button[type=submit]')
  await page.fill('#points', '10, 9 - 10, 8, 5, 2–3')
  await page.fill('#optional', '7–8, 6, 6')
  await submit.click()
  assert.equal(await page.innerText('#error'), '')
  assert.deepEqual(await page.evaluate(() => active.optional), [[7,8],6,6])
  const many = await page.evaluate(() =>
    compareExpected([...Array(33).fill(8),9],[...Array(32).fill(8),[8,9]],[9]))
  assert.deepEqual(many.optionalIndices,[33])
  assert.equal(many.matches,32)
  assert.equal(many.rangeIssues[0].index,32)
  assert.equal(many.rangeIssues[0].slot,32)
  await page.fill('#optional', Array(await page.evaluate(() => data.reviewLimit)).fill('6').join(','))
  await submit.click()
  assert.ok(await page.innerText('#error'))
  assert.deepEqual(await page.evaluate(() => active.optional), [[7,8],6,6])
  await page.fill('#optional', '9-7')
  await submit.click()
  assert.ok(await page.innerText('#error'))
  await page.fill('#optional', '7—8')
  await submit.click()
  assert.equal(await page.innerText('#error'), '')
  const required = [10, [9,10], 8, 5, [2,3]], optional = [[7,8]]
  edits.scores[sha] = { required, optional }
  await checkDownload(page, edits)
  assert.deepEqual(await page.evaluate(() => active.expected), required)
  assert.deepEqual(await page.evaluate(() => active.optional), optional)
  assert.match(await page.innerText('#scores'), /Необязательно/)
  assert.ok(!(await page.innerText('#scores')).includes('NaN'))
  const comparisons = await page.evaluate(() => [
    compareExpected([2,5,8,9,10],active.expected,active.optional,[[2,3],null,null,[9,10],null]),
    compareExpected([3,5,7,8,10,10],active.expected,active.optional,[[2,3],null,[7,8],null,[9,10],null]),
    compareExpected([2,5,7,9,10],active.expected,active.optional,[[2,3],null,[7,8],[9,10],null]),
    compareExpected([2,5,8,9,10,10],active.expected,active.optional,[[2,3],null,null,[9,10],null,null]),
    compareExpected([8,9],[[8,9]],[8],[null,[8,9]])
  ])
  assert.equal(comparisons[0].matches, 5)
  assert.equal(comparisons[0].exact, true)
  assert.equal(comparisons[0].optionalMatches, 0)
  assert.deepEqual(comparisons[1].optionalScores, [7])
  assert.equal(comparisons[1].exact, true)
  assert.deepEqual(comparisons[2].missing, [8])
  assert.deepEqual(comparisons[3].extra, [10])
  assert.deepEqual(comparisons[4].optionalScores, [8])
  await page.selectOption('#group','comments')
  assert.ok(await page.locator('#frames button').count())
  await page.selectOption('#group','all')
  assert.equal(await page.inputValue('#comment'), note)
  assert.equal(await page.inputValue('#optional'), '7–8')
  await page.click('#clear')
  assert.equal(await page.inputValue('#comment'), note)
  assert.equal(await page.inputValue('#optional'), '')
  edits.scores[sha] = null
  await page.fill('#comment', '')
  edits.comments[sha] = null
  if (edits.statuses?.[sha]) edits.statuses[sha] = null
  await checkDownload(page, edits)
}

async function checkClarifications(page) {
  const cases = await page.evaluate(() => ({
    single: compareExpected([6], [[5,6]], []),
    different: compareExpected([6], [[5,6]], [], [[6,7]]),
    correct: compareExpected([5], [[5,6]], [], [[5,6]]),
    exactScore: compareExpected([6], [6], [], [[5,6]]),
    repeated: compareExpected([8,6,6], [8,[5,6],[5,6]], [], [null,[5,6],[6,7]]),
    reversed: compareExpected([6,6], [[6,7],[5,6]], [], [[5,6],[6,7]]),
    optionalAbsent: compareExpected([], [], [[5,6]]),
    optionalWrong: compareExpected([6], [], [[5,6]], [null]),
    optionalCorrect: compareExpected([8,6], [8], [[5,6]], [null,[5,6]]),
    requiredFirst: compareExpected([6], [6], [[5,6]], [[5,6]])
  }))
  for (const [result, actual] of [[cases.single, [6,6]], [cases.different, [6,7]]]) {
    assert.equal(result.exact, false)
    assert.equal(result.matches, 0)
    assert.deepEqual(result.rangeIssues, [
      { index: 0, slot: 0, optional: false, score: 6, expected: [5,6], actual }
    ])
    assert.deepEqual(result.missing, [])
    assert.deepEqual(result.extra, [])
  }
  assert.ok(cases.correct.exact)
  assert.ok(cases.exactScore.exact)
  assert.ok(cases.reversed.exact)
  assert.equal(cases.repeated.matches, 2)
  assert.equal(cases.repeated.rangeIssues.length, 1)
  assert.equal(cases.repeated.rangeIssues[0].index, 1)
  assert.deepEqual(cases.repeated.rangeIssues[0].actual, [6,7])
  assert.ok(cases.optionalAbsent.exact)
  assert.equal(cases.optionalWrong.exact, false)
  assert.equal(cases.optionalWrong.optionalMatches, 0)
  assert.ok(cases.optionalWrong.rangeIssues[0].optional)
  assert.ok(cases.optionalCorrect.exact)
  assert.deepEqual(cases.optionalCorrect.optionalIndices, [0])
  assert.equal(cases.requiredFirst.matches, 1)
  assert.equal(cases.requiredFirst.optionalMatches, 0)

  // Use only synthetic predictions in this page, after checking the real export.
  await page.selectOption('#group', 'all')
  await page.click('[data-filter=all]')
  await page.locator('#frames button').first().click()
  await page.click('[data-mode=rings]')
  const index = await page.evaluate(() => {
    const prediction = range => ({
      status: 'ok', scores: [6], ranges: [range], ms: 1, pending: 0,
      proposals: [{ pt: [100, 100], score: 6, range }]
    })
    active.original = {
      kind: 'unknown', expected: null,
      rings: prediction([6,6]), classic: prediction([6,7]),
      ...(kinds.includes('shafts') ? {shafts: prediction([5,6])} : {})
    }
    active.owner = 'Тест выбора алгоритма'
    return active.index
  })
  const selected = page.locator('#frames button[value="' + index + '"]')
  const submit = page.locator('#entry button[type=submit]')
  await page.fill('#optional', '')
  await page.fill('#points', '5–6')
  await submit.click()
  assert.match(await page.innerText('#verdict'), /Не спросил/)
  await page.selectOption('#group','by:Тест выбора алгоритма')
  await page.click('[data-filter=diff]')
  assert.equal(await selected.getAttribute('aria-current'), 'true')
  await page.click('[data-mode=classic]')
  assert.match(await page.innerText('#verdict'), /Другой диапазон/)
  if (await page.locator('[data-mode=shafts]').isVisible()) {
    await page.click('[data-mode=shafts]')
    assert.ok(await page.isVisible('#empty'))
    assert.equal(await selected.count(), 0)
    assert.equal(await page.innerText('[data-filter=diff] span'), '0')
    assert.equal(await page.innerText('[data-filter=exact] span'), '1')
    await page.click('[data-filter=exact]')
    assert.equal(await page.innerText('#verdict'), 'Полное совпадение')
    await page.click('[data-filter=diff]')
  }
  await page.click('[data-mode=rings]')
  assert.equal(await selected.getAttribute('aria-current'), 'true')
  assert.equal(await selected.locator('em').innerText(),'0/1 ?')
  await page.evaluate(() => {
    const result = active.original.rings
    result.ranges = [[5, 6]]
    result.proposals[0].range = [5, 6]
  })
  await submit.click()
  assert.equal(await page.innerText('#verdict'), 'Полное совпадение')
  await page.click('[data-filter=diff]')
  assert.equal(await selected.count(), 0)
  await page.click('[data-filter=exact]')
  assert.ok(await selected.isVisible())
}

async function checkRangeGroup(page) {
  const first = await page.evaluate(() => kinds[0])
  await page.selectOption('#group','ranges')
  for (const key of await page.evaluate(() => kinds)) {
    await page.click('[data-mode='+key+']')
    const expected = await page.evaluate(key => {
      const questions = rows.map(r => [r.index,r[key].ranges.filter(([lo,hi]) =>
        hi > lo && (lo !== 0 || hi === 1)).length]).filter(([,n]) => n)
      return {indices:questions.map(([i]) => i),total:questions.reduce((s,[,n]) => s+n,0)}
    },key)
    assert.deepEqual(await page.locator('#frames button').evaluateAll(nodes => nodes.map(n => +n.value)),expected.indices)
    assert.ok((await page.innerText('#coverage')).endsWith('вопросов об очках '+expected.total))
    assert.equal(await page.isVisible('#empty'),!expected.indices.length)
    if (!expected.indices.length) continue
    await page.locator('#frames button').first().click()
    if (expected.indices.length > 1) {
      await page.click('#next')
      assert.equal(await page.evaluate(() => active.index),expected.indices[1])
      await page.click('#prev')
    }
    assert.equal(await page.locator('#scores button.question').count(),
      await page.evaluate(() => active[mode].proposals.filter(hasRange).length))
  }
  await page.selectOption('#group','all')
  await page.click('[data-mode='+first+']')
}

async function checkIntegratedMarks(page) {
  // Synthetic marks in this offline tab only. Editing an expectation cannot
  // add or remove a mark from the proposed score sheet.
  await page.selectOption('#group','all')
  await page.click('[data-filter=all]')
  await page.locator('#frames button').first().click()
  await page.click('[data-mode=rings]')
  const proposals = [
    {pt:[50,70], score:8, range:[8,8], positionUncertain:true},
    {pt:[90,80], score:6, range:[5,6], positionUncertain:true},
    {pt:[65,70], score:7, range:[7,8], reason:'nearby'},
    {pt:[85,70], score:9, range:[9,9], reason:'nearby'}
  ]
  await page.evaluate(points => {
    Object.assign(active.original.rings, {
      proposals:points, scores:[6,7,8,9], ranges:[[5,6],[7,8],[8,8],[9,9]], damageAdjusted:true
    })
  }, proposals)
  const submit = page.locator('#entry button[type=submit]')
  await page.fill('#optional', '7–8')
  await page.fill('#points', '9, 8, 6')
  await submit.click()
  assert.equal(await page.inputValue('#optional'), '7–8')
  assert.deepEqual(await page.evaluate(() => active.expected), [9,8,6])
  assert.equal(await page.locator('#damage').count(), 0)
  assert.equal(await page.locator('#photo circle').count(), 2*(proposals.length+(await page.evaluate(() => active.points?.length || 0))))
  const contours = 'circle[stroke="#ff94a0"]'
  assert.deepEqual(await page.locator('#photo '+contours).evaluateAll(list =>
    list.map(c => [+c.getAttribute('cx'),+c.getAttribute('cy')])), proposals.slice(0,2).map(p => p.pt))
  const line = page.locator('#scores .scoreline').filter({ hasText:'Кольца' })
  assert.equal(await line.locator('.presence').count(),0)
  assert.equal(await line.locator('.seq span').count(),4)
  assert.equal(await line.locator('.seq span').first().innerText(),'9')
  assert.equal(await line.locator('.optional small').innerText(),'7–8?')
  assert.equal(await line.locator('strong').innerText(),'30')
  assert.match(await line.innerText(), /1 необяз/)
  assert.equal(await page.evaluate(() => active.rings.optionalMatches),1)
  await page.selectOption('#group','ranges')
  assert.equal(await page.locator('#photo circle').count(),4+2*(await page.evaluate(() => active.points?.length || 0)))
  assert.equal(await line.locator('button.question').count(),2)
  await line.locator('button.question').first().click()
  await page.locator('#large img').evaluate(img => img.decode())
  assert.equal(await page.locator('#large svg').count(),0)
  assert.ok(await page.evaluate(([x,y]) => {
    const img = $('large').querySelector('img').getBoundingClientRect()
    const crop = $('large').getBoundingClientRect()
    return Math.abs(img.left+img.width*x/active.width-crop.left-crop.width/2)<1 &&
      Math.abs(img.top+img.height*y/active.height-crop.top-crop.height/2)<1
  },proposals[2].pt))
  await page.keyboard.press('Escape')
  await page.selectOption('#group','all')
  assert.equal(await page.locator('#photo circle[stroke="#ffcf74"]').count(), 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const initial = await page.evaluate(() => [reviewData(), $('stats').textContent, $('scores').textContent])
  await page.click('#enlarge')
  assert.equal(await page.locator('#zoom '+contours).count(), 2)
  assert.equal(await page.locator('#zoom circle[stroke="#38ffbd"]').count(), 2)
  await page.keyboard.press('Escape')
  await page.click('[data-mode=classic]')
  await page.click('[data-mode=rings]')
  assert.deepEqual(await page.evaluate(() => [reviewData(), $('stats').textContent, $('scores').textContent]), initial)
  await page.fill('#points','9, 8, 7, 5')
  await page.fill('#optional','')
  await submit.click()
  assert.match(await line.innerText(),/3\/4 → 4\/4 с уточнением/)
  assert.equal(await line.locator('strong').innerText(),'30')
  assert.deepEqual(await page.evaluate(() => active.rings.proposals),proposals)
  // Plain score lists are stored in ascending order, regardless of entry order.
  assert.deepEqual(await page.evaluate(() => active.expected),[5,7,8,9])
  assert.deepEqual(await page.evaluate(() => active.rings.withQuestions.answers),[{index:0,slot:0,score:5}])
  await page.evaluate(() => {
    active.original.rings.proposals[2].range = [7,7]
    active.original.rings.ranges[1] = [7,7]
  })
  await page.fill('#points','9, 8, 6')
  await page.fill('#optional','7–8')
  await submit.click()
  assert.equal(await page.evaluate(() => active.rings.exact),false)
  assert.equal(await line.locator('.issue').innerText(),'7')
  assert.equal(await page.innerText('#verdict'),'Не спросил')

  // Only actual grade choices count, even if the answer sheet contains a range.
  await page.evaluate(() => {
    rows.splice(0,rows.length,active)
    const proposals = [
      {pt:[45,45],score:6,range:[6,6],positionUncertain:true},
      {pt:[55,50],score:7,range:[0,7],reason:'nearby'},
      {pt:[85,90],score:10,range:[10,10],checkX:true}
    ]
    Object.assign(active.original.rings,{proposals,scores:[6,7,10],ranges:proposals.map(p => p.range)})
    applyToRow(active,{required:[[5,6],7,10],optional:[]})
    updateGroups()
  })
  await page.selectOption('#group','ranges')
  assert.ok(await page.isVisible('#empty'))
  await page.evaluate(() => {
    const result = active.original.rings
    result.proposals.push({pt:[25,75],score:6,range:[5,6]},{pt:[80,100],score:0,range:[0,1]})
    result.scores = [6,7,10,6,0]
    result.ranges = result.proposals.map(p => p.range)
    applyToRow(active,{required:[6,7,10,6,0],optional:[]})
    updateGroups()
    drawList()
  })
  assert.deepEqual(await line.locator('button.question small').allTextContents(),['5–6?','0–1?'])
  assert.equal(await page.locator('#frames button').count(),1)
}

async function check(browser, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, offline: true,
    isMobile: width < 600, hasTouch: width < 600 })
  const errors = []
  page.setDefaultTimeout(7500)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 100)) })
  page.on('request', req => { if (!/^(file|data|blob):/.test(req.url())) errors.push('External request') })
  await page.goto(url)
  const buttons = page.locator('#frames button')
  const count = await buttons.count()
  assert.equal(await page.isVisible('#timing'), count > 0)
  if (!count) {
    assert.ok(await page.isVisible('#openTrash'))
    await page.click('#openTrash')
    assert.ok(await page.isVisible('#trashList button'))
    assert.deepEqual(errors, [])
    await page.close()
    return
  }
  const timing = await page.innerText('#timing')
  assert.equal(await page.innerText('#runCount'), 'Всего '+count+' фото')
  const algorithms = ['rings','classic']
  if (await page.evaluate(() => data.rows.every(r => r.shafts && r.original.shafts))) algorithms.unshift('shafts')
  const labels = {shafts:'Древки', rings:'Кольца', classic:'Классический'}
  assert.deepEqual(await page.locator('#algorithms button').allTextContents(),algorithms.map(k => labels[k]))
  assert.equal(await page.innerText('#algorithms [aria-pressed=true]'),labels[algorithms[0]])
  await page.click('[data-filter=diff]')
  for (const [i,key] of algorithms.entries()) {
    if (i) await page.click('[data-mode='+key+']')
    assert.equal(await page.innerText('#timing [aria-current=true] th'), labels[key])
    assert.equal(await page.locator('#timing tbody th').nth(i).innerText(), labels[key])
    const expected = await page.evaluate(key => {
      const graded = data.rows.filter(r => r.kind !== 'unknown')
      const diff = graded.filter(r => !r[key].exact).map(r => r.index)
      const hits = ['manual','diary','points','owner'].map(kind => {
        const set = graded.filter(r => r.kind === kind && (kind !== 'diary' || r.final))
        if (kind === 'owner' && !set.length) return
        const total = set.reduce((n,r) => n + (kind === 'points' ? r.points : r.expected).length,0)
        return total ? set.reduce((n,r) => n+r[key].matches,0)+' / '+total : '—'
      }).filter(Boolean)
      return {diff,exact:graded.length-diff.length,hits}
    },key)
    assert.deepEqual(await buttons.evaluateAll(list => list.map(b => +b.value)),expected.diff)
    assert.equal(await page.innerText('[data-filter=diff] span'),String(expected.diff.length))
    assert.equal(await page.innerText('[data-filter=exact] span'),String(expected.exact))
    assert.deepEqual(await page.locator('#stats strong').allTextContents(),expected.hits)
    const times = await page.evaluate(key => data.rows.map(row => row[key].ms),key)
    const cells = await page.locator('#timing tbody tr').nth(i).locator('td').allTextContents()
    assert.equal(cells.length, 4)
    const good = await page.evaluate(key => data.rows.map(r => r[key])
      .filter(r => r.status === 'ok' && r.scores.length).map(r => r.ms),key)
    const [success] = cells.splice(1,1)
    if (!good.length) assert.equal(success,'—')
    else assert.ok(Math.abs(Number(success.replace(/[\sмс]/g,'').replace(',','.')) -
      good.reduce((a,b) => a+b,0)/good.length) < .050001)
    for (const cell of cells) assert.match(cell, /^\d[\d\s]*(,\d)? мс$/)
    const [mean,min,max] = cells.map(cell => Number(cell.replace(/[\sмс]/g,'').replace(',','.')))
    assert.ok(Math.abs(mean - times.reduce((a,b) => a+b,0)/count) < .050001)
    assert.equal(min, Math.min(...times))
    assert.equal(max, Math.max(...times))
  }
  await page.click('[data-filter=all]')
  const checked = await page.evaluate(async () => {
    const byId = id => document.getElementById(id)
    let variants = 0
    for (const mode of [...kinds.slice(1),kinds[0],'original']) {
      const key = mode === 'original' ? kinds[0] : mode
      document.querySelector('[data-mode="' + mode + '"]').click()
      for (const [i, button] of [...byId('frames').children].entries()) {
        button.click()
        const row = rows.find(row => row.index === Number(button.value))
        const color = row.kind === 'unknown' ? 'small' : row[key].exact ? 'mint' : 'amber'
        if (button.querySelector('em').className !== color ||
            (row.kind !== 'unknown' && !byId('explain').textContent.startsWith(modeLabels[key]+' · ')))
          throw Error('Wrong algorithm in frame list or verdict at '+[i,mode].join('/'))
        const image = document.querySelector('#photo img')
        await image.decode()
        if (image.src !== data.images[row.sha] || image.naturalWidth !== row.width
            || image.naturalHeight !== row.height || button.getAttribute('aria-current') !== 'true'
            || document.documentElement.scrollWidth > innerWidth
            || !byId('entry').getClientRects().length || !byId('points').getClientRects().length
            || (mode === 'original' && byId('photo').querySelector('svg'))) {
          throw Error('Frame layout or data mismatch at ' + [innerWidth, i, mode].join('/'))
        }
        if (byId('damage') || row.rings.damageReview) throw Error('Separate damage layer still present')
        const marks = mode === 'original' ? 0 : row[mode].proposals.length + (row.points?.length || 0)
        if (document.querySelectorAll('#photo circle').length !== 2*marks) throw Error('Overlay mismatch')
        const disputed = mode === 'original' ? 0 : row[mode].proposals.filter(p => p.positionUncertain).length
        if (document.querySelectorAll('#photo circle[stroke="#ff94a0"]').length !== disputed ||
            byId('legend').textContent.includes('проверьте положение') !== !!disputed)
          throw Error('Position warning mismatch')
        const positionCheck = row[key].positions
        if (byId('provenance').textContent.includes('от точек дневника') !== !!positionCheck)
          throw Error('Diary position summary mismatch')
        if (document.querySelector('#photo circle[stroke="#ffcf74"], #scores .presence') ||
            byId('legend').textContent.includes('ещё одно попадание') || row.rings.nearby)
          throw Error('Obsolete presence question')
        if (row.kind === 'manual') {
          const result = row[key]
          const after = compareExpected(result.scores,row.expected,row.optional || [],result.ranges,true)
          const expected = after.matches > result.matches ? after : undefined
          if (JSON.stringify(expected) !== JSON.stringify(result.withQuestions))
            throw Error('Inconsistent score comparison')
        }
        variants++
      }
    }
    return variants
  })
  assert.equal(checked, count*(algorithms.length+1))
  await page.click('[data-mode=original]')
  await buttons.first().click()
  await page.locator('#preview').scrollIntoViewIfNeeded()
  const switcher = await page.locator('#algorithms').boundingBox()
  assert.ok(switcher.y >= 0 && switcher.y + switcher.height <= height)
  await page.click('[data-mode=classic]')
  const beforeHide = await page.evaluate(() => [$('stats').textContent,$('explain').textContent,$('tools').textContent])
  await page.click('[data-mode=original]')
  assert.equal(await page.locator('#photo svg').count(),0)
  assert.equal(await page.innerText('#algorithms [aria-pressed=true]'),labels.classic)
  assert.deepEqual(await page.evaluate(() => [$('stats').textContent,$('explain').textContent,$('tools').textContent]),beforeHide)
  await page.click('[data-mode=original]')
  await page.click('[data-mode='+algorithms[0]+']')
  await page.click('#enlarge')
  assert.ok(await page.isVisible('#zoom img'))
  await page.keyboard.press('Escape')
  assert.ok(!await page.isVisible('#zoom'))
  const edits = await page.evaluate(() => {
    const scores = { ...data.edits }
    for (const row of rows) {
      if (row.kind === 'manual' && Array.isArray(scores[row.sha])) {
        scores[row.sha] = [...scores[row.sha]].sort((a, b) => a - b)
      }
    }
    return { schema: 'score06-labels/2', scores, removed: { ...data.removed }, comments: {...data.comments},
      ...(Object.keys(data.statuses || {}).length ? {statuses:{ ...data.statuses }} : {}) }
  })
  const firstSha = await page.evaluate(() => active.sha)
  const initialTotals = await page.innerText('#stats')
  await page.click('#remove')
  assert.equal(await buttons.count(), count-1)
  assert.equal(await page.innerText('#timing'), timing)
  edits.removed[firstSha] = true
  await checkDownload(page, edits)
  await page.click('#undo')
  assert.equal(await buttons.count(), count)
  assert.equal(await page.innerText('#stats'), initialTotals)
  await page.click('#remove')
  await page.click('#openTrash')
  await page.locator('#trashList button').first().click()
  assert.equal(await buttons.count(), count)
  edits.removed[firstSha] = false
  await checkDownload(page, edits)
  if (count > 1) {
    await buttons.first().click()
    await page.click('#next')
    assert.equal(await buttons.nth(1).getAttribute('aria-current'), 'true')
    await page.click('#prev')
  }
  let filtered = 0
  for (const f of ['diff', 'exact', 'unknown']) {
    await page.click('[data-filter="' + f + '"]')
    assert.equal(await page.innerText('#timing'), timing)
    filtered += await buttons.count()
    assert.equal(await page.isVisible('#empty'), (await buttons.count()) === 0)
  }
  assert.equal(filtered, count)
  await page.click('[data-filter=all]')
  await checkRangeGroup(page)
  // Deleted photos leave gaps in the original numbers. Exercise each available
  // source, including saved overrides of a diary entry or annotated photo.
  const examples = await page.evaluate(() =>
    [...new Map(rows.map(r => [r.kind + '/' + r.original.kind, r.index])).values()])
  for (const index of examples) await checkEntry(page, index, edits)
  await checkRanges(page, edits)
  const groups = await page.locator('#group option').count()
  for (let index = 0; index < groups; index++) {
    await page.selectOption('#group', {index})
    assert.equal(await page.innerText('#timing'), timing)
    const label = await page.locator('#group option:checked').innerText()
    assert.equal(await buttons.count(), Number(label.split(' · ').at(-1)))
  }
  await checkClarifications(page)
  await checkIntegratedMarks(page)
  assert.deepEqual(errors, [])
  console.log(width, count, 'frames,', checked, 'views,', groups, 'groups OK')
  await page.close()
}

async function main() {
  const browser = await chromium.launch({channel: 'chrome', headless: true})
  try {
    await check(browser, 1440, 940)
    await check(browser, 360, 800)
  } finally { await browser.close() }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
