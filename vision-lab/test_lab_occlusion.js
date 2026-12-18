"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const sourcePath = fs.existsSync("vision-lab/lab.js") ? "vision-lab/lab.js" : "lab.js";
const source = fs.readFileSync(sourcePath, "utf8");

test("workbench exposes every scripted control with CAM-02 selected by default", () => {
  const html = fs.readFileSync(sourcePath.replace(/\.js$/, ".html"), "utf8");
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, id] of source.matchAll(/(?:\$|getElementById)\("([^"]+)"\)/g)) assert.ok(ids.includes(id), id);
  assert.match(html, /<select id="algorithm"><option value="cam02">/);
  assert.match(html, /<option value="cam05">/);
  assert.match(html, /<option value="cam06">/);
  assert.match(html, /<option value="cam07">/);
  assert.match(html, /<option value="cam09">/);
  assert.match(html, /<input id="arcs" type="checkbox">/);
  assert.match(html, /<input id="rejected" type="checkbox">/);
});

function element(id = "") {
  const children = [], handlers = {}, attributes = {}, drawing = [];
  const ctx = new Proxy({}, { get: (target, key) => target[key] ?? ((...args) => drawing.push([key, ...args])) });
  return {
    value: "", checked: ["overlay", "traces", "rings"].includes(id), children, handlers, attributes, drawing,
    files: [], validity: { valid: true }, checkValidity: () => true,
    classList: { toggle() {} }, getContext: () => ctx, setAttribute(key, value) { attributes[key] = value; }, click() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 240 }),
    addEventListener(name, fn) { handlers[name] = fn; },
    replaceChildren(...items) { children.splice(0, children.length, ...items); }, append(...items) { children.push(...items); },
  };
}

function pngHeader(width, height) {
  const bytes = Buffer.alloc(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  bytes.write("IHDR", 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return "data:image/png;base64," + bytes.toString("base64");
}

class ImageMock {
  async decode() {
    const header = Buffer.from(this.src.split(",")[1], "base64");
    this.naturalWidth = header.readUInt32BE(16);
    this.naturalHeight = header.readUInt32BE(20);
  }
}

function result() {
  const matrix = [[.01, 0, -1.6], [0, .01, -1.2], [0, 0, 1]];
  const range = (min, max) => ({ status: "bounded", min, max,
    possible_scores: Array.from({ length: max - min + 1 }, (_, i) => min + i) });
  const track = (y) => ({
    shaft_ends: [[45, y], [143, y]].map((original_px) => ({ original_px, normalized: null })),
    fragments_original_px: [[[45, y], [143, y]]], entry_alternatives: [],
    shaft_diagnostics: { end_reasons: ["widened_tail", "clean_cutoff"], entry_state: "hypothesis",
      merge_reason: "single_fragment", fragment_count: 1 },
  });
  const candidates = [10, 10, 10, 9].map((points, i) => ({
    ...track(70 + 12 * i), entry: { original_px: [143, 70 + 12 * i], normalized: [.07, .05] },
    predicted_score: { points, code: String(points) }, predicted_score_range: range(points, points),
  }));
  const hidden = track(121);
  hidden.shaft_diagnostics.entry_state = "occluded";
  Object.assign(hidden, { entry: null, predicted_score: null, predicted_score_range: range(8, 9),
    contact_interval: { status: "bounded", reason: "bounded_shaft_overlap",
      bounds_original_px: [[142, 118], [152, 118], [152, 124], [142, 124]] } });
  candidates.push(hidden);
  return {
    schema_version: 1, algorithm: "cam03", data_kind: "synthetic", status: "not_ready",
    frame: { original_size: [320, 240], work_size: [320, 240], kind: "photo", index: 0, id: "a".repeat(64) },
    calibration: { status: "calibrated", scoring_eligible: false, diagnostics: { hypotheses: [] },
      original_to_normalized: matrix, normalized_to_work: matrix,
      outline_original_px: Array.from({ length: 96 }, () => [1, 1]), observed_color_boundary_radii: [],
      center_original_px: [160, 120], rectified_center_px: [256, 256], rectified_radius_px: 216 },
    assets: { frame_png: pngHeader(320, 240), rectified_png: pngHeader(512, 512) },
    candidates, warnings: [], counts: { shaft_candidates: 5, entry_hypotheses: 4, occluded_contact_intervals: 1 },
    expected_count: 5, shaft_diameter_mm: 6, timing_ms: { total: 10 },
    target: { profile: "wa-indoor-outer-v1", declared_diameter_mm: 400 },
    shaft_diagnostics: { line_proposals: 5, supported_fragments: 5, rejection_events: {} },
    predicted_series_score_range: { status: "bounded", bounded_tracks: 5, unknown_tracks: 0, min: 47, max: 48 },
  };
}

function run(body) {
  const nodes = new Map(), downloads = [];
  const context = vm.createContext({
    assert, sample: result(), Image: ImageMock, Blob, atob, downloads, structuredClone, setTimeout() {},
    crypto: webcrypto, confirm: () => true,
    URL: { createObjectURL(blob) { downloads.push(blob); return "blob:test"; }, revokeObjectURL() {} },
    document: { createElement: element, getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, element(id));
      return nodes.get(id);
    } },
  });
  vm.runInContext(source, context);
  return vm.runInContext(`(async () => { ${body} })()`, context);
}

test("CAM-09 projects accumulated observations, withholds a series total and resets", () => run(`
  sample.algorithm = "cam09";
  sample.candidates = [];
  sample.scan = { registration_status: "registered", counts: {new:0, stable:1, provisional:1, ambiguous:0},
    reference_to_current_original: [[100,0,160],[0,100,120],[0,0,1]],
    contacts: [
      {id:1, status:"stable", position_normalized:[.1,.2],
        predicted_score_range:{status:"bounded", min:8, max:8, possible_scores:[8]}},
      {id:2, status:"provisional", position_normalized:[-.3,.2],
        predicted_score_range:{status:"unknown", reason:"awaiting_independent_approach"}}
    ]
  };
  await showResult(sample);
  assert.match($("scan-status").textContent, /Стабильных 1 · Предварительных 1/);
  assert.ok(original.drawing.some(([op, label]) => op === "fillText" && label === "С1 · ≈8"));
  assert.ok($("series-prediction").hidden);
  $("scan-reset").handlers.click();
  assert.ok(state.scanId);
  assert.equal(state.result.scan, undefined);
`));

for (const algorithm of ["cam06", "cam07"]) {
  test(`${algorithm} preserves a ring-only estimate through reanalysis`, () => run(`
  sample.algorithm = "${algorithm}";
  sample.shaft_diagnostics.anchored_axes = 1;
  sample.shaft_diagnostics.contact_pixel_source = "original";
  const hidden = sample.candidates[4];
  sample.candidates = [hidden];
  hidden.anchor_original_px = [45, 121];
  hidden.contact_localization = null;
  hidden.shaft_diagnostics.contact_review = [];
  if (sample.algorithm === "cam07") {
    hidden.shaft_diagnostics.association_alternatives = [];
    hidden.shaft_diagnostics.association_gap_px = 5;
  }
  hidden.score_state = "exact";
  hidden.predicted_score_range = {status:"bounded", min:9, max:9, possible_scores:[9]};
  hidden.path_evidence = {state:"observed", observed_original_px:[[[50,121],[68,121]],[[122,121],[143,121]]],
    gaps_original_px:[[[68,121],[122,121]]], gap_states:["unobserved"]};
  sample.predicted_series_score_range = {status:"bounded", bounded_tracks:1, unknown_tracks:0, min:9, max:9};
  await showResult(sample);
  assert.equal($("algorithm").value, "${algorithm}");
  assert.equal(arrowView(hidden).label, "Оценка кольца");
  assert.equal(arrowView(hidden).score, "≈ 9");
  assert.equal($("localized").textContent, "0");
  assert.equal(closestArrow([94,121], {width:320,height:240}, [320,240]), null);
  draftArrow(hidden, 9);
  assert.equal(state.rows[0].point, null);
  assert.equal(state.rows[0].verified, false);
  const annotation = {original_px:null, manual_score:9, manually_verified:true, source_track_key:trackKey(hidden)};
  await showResult(structuredClone(sample), false, [annotation]);
  assert.equal(arrowView(state.result.candidates[0]).kind, "verified");
  assert.equal(state.rows[0].point, null);
  const malformed = structuredClone(sample);
  malformed.candidates[0].score_state = "range";
  await assert.rejects(showResult(malformed), /Некорректная трасса CAM-0[67]/);
`));
}

test("score choices remain drafts without a coordinate through export and import", () => run(`
  await showResult(sample);
  assert.match($('series-prediction').textContent, /Оценка суммы · 47–48/);
  assert.equal($('localized').textContent, '5');
  assert.equal($('subtotal').textContent, '≈ 39');
  const card = () => $('predictions').children.at(-1);
  const choices = () => card().children[1].children.at(-1).children;
  assert.equal(card().children[0].attributes['aria-expanded'], 'false');
  card().children[0].handlers.click();
  assert.equal(card().children[0].attributes['aria-expanded'], 'true');
  assert.equal(choices()[0].textContent, '8 в черновик');
  assert.equal(choices()[1].textContent, '9 в черновик');
  choices()[0].handlers.click();
  choices()[1].handlers.click();
  assert.equal(state.rows.length, 1);
  assert.equal(state.rows[0].point, null);
  assert.equal(state.rows[0].score, 9);
  assert.equal(state.rows[0].verified, false);
  $('path').value = 'synthetic.png'; $('series').value = 'unit-control';
  $('permission').value = 'Synthetic'; $('actual').value = '5'; $('truth-source').value = 'Independent control';
  assert.equal(manifest().samples[0].verified_scores, null);
  $('export-bundle').handlers.click();
  const bundle = JSON.parse(await downloads[0].text());
  assert.equal(bundle.annotations[0].original_px, null);
  assert.equal(bundle.annotations[0].normalized, null);
  assert.equal(bundle.annotations[0].manual_score, 9);
  assert.equal(bundle.annotations[0].manually_verified, false);
  assert.equal(bundle.result.candidates[4].entry, null);
  await showResult(bundle.result, false, bundle.annotations);
  card().children[0].handlers.click();
  choices()[0].handlers.click();
  assert.equal(state.rows.length, 1);
  assert.equal(state.rows[0].point, null);
  assert.equal(state.rows[0].score, 8);
  const checkbox = $('annotations').children[0].children.find((node) => node.textContent === 'Сверено').children[0];
  checkbox.checked = true; checkbox.handlers.change();
  assert.match(card().children[0].children[1].textContent, /Проверено/);
  assert.equal($('series-prediction').textContent, 'Оценка суммы · 47');
  const truth = manifest().samples[0];
  assert.equal(truth.verified_scores[0], 8);
  assert.equal(truth.verified_coordinates[0], null);
  assert.equal(state.result.predicted_series_score_range.max, 48);
  $('export-bundle').handlers.click();
  const verified = JSON.parse(await downloads[1].text());
  assert.equal(verified.annotations[0].manually_verified, true);
  assert.equal(verified.annotations[0].normalized, null);
  await showResult(verified.result, false, verified.annotations);
  assert.equal(state.rows[0].verified, true);
  assert.equal(state.rows[0].point, null);
`));

test("unknown overlap offers no score choice and withholds the sum", () => run(`
  const hidden = sample.candidates[4];
  hidden.shaft_diagnostics.entry_state = 'unresolved';
  hidden.contact_interval = {status: 'unknown', reason: 'no_clear_exit_from_overlap'};
  hidden.predicted_score_range = {status: 'unknown', reason: 'no_clear_exit_from_overlap'};
  sample.predicted_series_score_range = {status: 'unknown', bounded_tracks: 4, unknown_tracks: 1, min: null, max: null};
  sample.counts.occluded_contact_intervals = 0;
  await showResult(sample);
  assert.match($('series-prediction').textContent, /Сумма неизвестна/);
  assert.equal($('unknown').textContent, '1');
  assert.equal($('subtotal').textContent, '≈ 39');
  $('predictions').children.at(-1).children[0].handlers.click();
  const choices = $('predictions').children.at(-1).children[1].children.at(-1).children;
  assert.equal(choices.length, 1);
  choices[0].handlers.click();
  assert.equal(state.rows[0].point, null);
  assert.equal(state.rows[0].score, null);
`));

test("schema version 1 packages from all earlier algorithms still load", () => run(`
  for (const algorithm of [undefined, 'cam02', 'cam03']) {
    const legacy = {...sample, algorithm};
    delete legacy.predicted_series_score_range;
    const candidate = {...sample.candidates[0]};
    delete candidate.predicted_score_range;
    if (algorithm !== 'cam03') candidate.shaft_ends = candidate.shaft_ends.map(({original_px}) => ({original_px, normalized:[0,0]}));
    legacy.candidates = [candidate];
    const annotations = [{original_px:null, normalized:null, manual_score:7, manually_verified:true}];
    await showResult(legacy, false, annotations);
    assert.equal($('algorithm').value, algorithm || 'cam01');
    assert.equal($('series-prediction').textContent, 'Сумма неизвестна');
    assert.equal(state.rows[0].point, null);
    assert.equal(state.rows[0].score, 7);
    assert.equal(state.rows[0].verified, true);
  }
`));

test("CAM-04 photo selection highlights one arrow and gates technical layers", () => run(`
  sample.algorithm = 'cam04';
  sample.candidates[1].anchor_original_px = [42, 82];
  sample.shaft_diagnostics.rejected_axes = [{reason:'unanchored_strip', ends_original_px:[[30,20],[90,30]]}];
  await showResult(sample);
  assert.equal($('algorithm').value, 'cam04');
  const photo = $('original');
  assert.equal(photo.drawing.some(([method, label]) => method === 'fillText' && label === 'Хвост'), false);
  photo.handlers.pointerdown({button:0, clientX:91, clientY:82.5});
  assert.equal(state.selected, 1);
  assert.equal($('predictions').children[1].children[0].attributes['aria-expanded'], 'true');
  assert.ok(photo.drawing.some(([method, label]) => method === 'fillText' && label === 'Хвост'));
  photo.drawing.length = 0;
  $('rejected').checked = true; $('rejected').handlers.change();
  assert.ok(photo.drawing.some(([method, x, y]) => method === 'moveTo' && x === 30 && y === 20));
  photo.drawing.length = 0;
  $('overlay').checked = false; $('overlay').handlers.change();
  assert.equal(photo.drawing.some(([method]) => method === 'stroke'), false);
  const selected = $('predictions').children[1].children[1].children.at(-1).children;
  selected[0].handlers.click();
  assert.equal(state.rows[0].verified, false);
  assert.equal(state.rows[0].score, null);
  assert.equal(state.rows[0].point[0], 143);
  $('expected').value = '6'; $('expected').handlers.input();
  assert.equal($('series-prediction').textContent, 'Сумма неизвестна');
  assert.equal($('unknown').textContent, '1');
`));

test("CAM-05 retains native source for reanalysis and requires manual confirmation", () => run(`
  await showResult(sample);
  const originalFile = {name: "source.jpg"};
  state.source = {file: originalFile, suffix: ".jpg", timestamp: 0};
  $('algorithm').value = 'cam05';
  const native = structuredClone(sample);
  native.algorithm = 'cam05';
  native.shaft_diagnostics.contact_pixel_source = 'original';
  for (const [i, candidate] of native.candidates.entries()) {
    candidate.shaft_diagnostics.contact_review = [];
    candidate.contact_localization = candidate.entry ? {
      bounds_original_px: [[141, 68+i*12], [145, 68+i*12], [145, 72+i*12], [141, 72+i*12]],
      bounds_normalized: [[.06,.04], [.08,.04], [.08,.06], [.06,.06]],
    } : null;
  }
  const hidden = native.candidates[4];
  hidden.contact_interval = {status:"unknown", reason:"native_junction"};
  hidden.shaft_diagnostics.entry_state = "unresolved";
  hidden.predicted_score_range = {status:"unknown", reason:"native_junction"};
  Object.assign(native.predicted_series_score_range, {status:"unknown", bounded_tracks:4, unknown_tracks:1, min:null, max:null});
  request = async (media, options, viaWorkingPng) => {
    assert.equal(media, originalFile);
    assert.equal(options.algorithm, "cam05");
    assert.equal(viaWorkingPng, false);
    return native;
  };
  await recalibrate(null);
  assert.equal($('algorithm').value, 'cam05');
  assert.match($('series-prediction').textContent, /Сумма неизвестна/);
  $('predictions').children[0].children[0].handlers.click();
  $('predictions').children[0].children[1].children.at(-1).children[0].handlers.click();
  assert.equal(state.rows[0].verified, false);
  assert.equal(state.rows[0].point[0], 143);
  const broken = structuredClone(native);
  broken.candidates[0].contact_localization.bounds_original_px = [[141, 68]];
  await assert.rejects(() => showResult(broken), /проверка исходных пикселей CAM-05/);
`));

test("independent preview, pointer gestures and score-only annotation survive export and import", () => run(`
  const frame = { ...sample.frame, media_sha256: "c".repeat(64) };
  const preview = { schema_version: 1, frame, preview_png: sample.assets.frame_png };
  const media = { file: { name: "synthetic-crossing.png" }, timestamp: 0 };
  await openTruthFrame(preview, media);
  assert.equal(state.result, null);
  assert.equal($("original").hidden, false);
  assert.equal(state.view, "truth");
  assert.equal(truthDraft().doc.arrows.length, 0);
  $("truth-add").handlers.click();
  const id = selectedTruthArrow().id;
  assert.match(id, /^a-/);
  const event = (x, y, pointerType = "touch") => ({
    pointerId: 7, button: 0, isPrimary: true, clientX: x, clientY: y, pointerType,
  });
  const click = (x, y) => {
    original.handlers.pointerdown(event(x, y));
    original.handlers.pointerup(event(x, y));
  };
  original.handlers.pointerdown(event(15, 20));
  original.handlers.pointermove(event(30, 30));
  original.handlers.pointerup(event(30, 30));
  assert.equal(selectedTruthArrow().nock, null);
  click(15.5, 20.5);
  assert.equal(JSON.stringify(selectedTruthArrow().nock), "[15,20]");
  assert.equal(truthDraft().tool, "shaft");
  click(25.5, 28.5);
  click(35.5, 32.5);
  $("truth-break").handlers.click();
  click(110.5, 68.5);
  click(130.5, 75.5);
  $("truth-undo").handlers.click();
  click(135.5, 75.5);
  assert.equal(selectedTruthArrow().spans.length, 2);
  assert.equal(selectedTruthArrow().spans[1].gap_before, "occluded");
  assert.equal(selectedTruthArrow().spans[1].points.length, 2);
  $("truth-edit").handlers.click();
  original.handlers.pointerdown(event(15.5, 20.5, "mouse"));
  original.handlers.pointermove(event(21.5, 26.5, "mouse"));
  original.handlers.pointerup(event(21.5, 26.5, "mouse"));
  assert.equal(JSON.stringify(selectedTruthArrow().nock), "[21,26]");
  $("truth-undo").handlers.click();
  assert.equal(JSON.stringify(selectedTruthArrow().nock), "[15,20]");
  $("truth-add").handlers.click();
  const secondId = selectedTruthArrow().id;
  $("truth-earlier").handlers.click();
  assert.equal(truthDraft().doc.arrows[0].id, secondId);
  assert.equal(truthDraft().doc.arrows[1].id, id);
  $("truth-contact-state").value = "hidden";
  $("truth-contact-state").handlers.change();
  $("truth-score-state").value = "exact";
  $("truth-score-state").handlers.change();
  $("truth-score-value").value = "0";
  $("truth-score-value").handlers.input();
  $("truth-score-reason").value = "Условный протокол";
  $("truth-score-reason").handlers.input();
  $("truth-save-score").handlers.click();
  $("truth-export").handlers.click();
  const exportedText = await downloads.at(-1).text();
  assert.ok(!exportedText.includes("data:image/"));
  const exported = JSON.parse(exportedText);
  assert.equal(exported.arrows[0].score.value, 0);
  assert.equal(exported.arrows[0].contact.point, null);
  assert.equal(exported.arrows[0].nock, null);
  assert.equal(exported.frame.media_sha256, frame.media_sha256);
  $("truth-clear").handlers.click();
  assert.equal(selectedTruthArrow().score.state, "unknown");
  $("truth-undo").handlers.click();
  assert.equal(selectedTruthArrow().score.value, 0);
  const revision = structuredClone(exported);
  revision.metadata.notes = "Импорт";
  $("truth-import").files = [{ size: 1024, text: async () => JSON.stringify(revision) }];
  await $("truth-import").handlers.change();
  assert.equal(truthDraft().doc.metadata.notes, "Импорт");
  assert.equal(truthDraft().doc.arrows[1].id, id);
  for (const [field, value] of [["media_sha256", undefined], ["media_sha256", "d".repeat(64)], ["original_size", [640, 480]]]) {
    const bad = structuredClone(revision);
    bad.frame[field] = value;
    $("truth-import").files = [{ size: 1024, text: async () => JSON.stringify(bad) }];
    await $("truth-import").handlers.change();
    assert.match($("truth-status").textContent, /SHA-256|версии 1/);
    assert.equal(truthDraft().doc.metadata.notes, "Импорт");
  }
`));

test("original-pixel centers are stable under fit, scroll zoom and letterboxing", () => run(`
  const size = [960, 1280];
  const p = [219.32, 513.56];
  const rects = [
    {left: 91, top: 14, width: 270, height: 360},
    {left: -435, top: -177, width: 1800, height: 2400},
    {left: 35, top: 80, width: 480, height: 640},
  ];
  for (const rect of rects) {
    const event = {clientX: rect.left + (p[0] + .5) * rect.width / size[0],
      clientY: rect.top + (p[1] + .5) * rect.height / size[1]};
    assert.equal(JSON.stringify(truthImagePoint(event, rect, size)), JSON.stringify(p));
  }
  assert.equal(truthImagePoint({clientX:10, clientY:100}, rects[0], size), null);
  assert.equal(JSON.stringify(truthImagePoint({clientX:10, clientY:999}, rects[0], size, true)), "[0,1279]");
`));

test("reanalysis and switching frames leave private drafts intact and do not reveal predictions", () => run(`
  sample.frame.media_sha256 = "c".repeat(64);
  const media = { file: {name: "first.png"}, timestamp: 0 };
  const preview = { schema_version: 1, frame: sample.frame, preview_png: sample.assets.frame_png };
  await openTruthFrame(preview, media);
  $("truth-add").handlers.click();
  placeTruthPoint([30, 40]);
  const before = JSON.stringify(truthDraft().doc);
  await showResult(sample, true);
  assert.equal(JSON.stringify(truthDraft().doc), before);
  assert.equal($("review-layers").hidden, true);
  assert.equal($("prediction-legend").hidden, true);
  assert.ok(original.drawing.every(([method, label]) => method !== "strokeText" || !/^T[0-9]/.test(label)));
  const another = structuredClone(preview);
  another.frame.media_sha256 = "d".repeat(64);
  await openTruthFrame(another, { file: {name: "second.png"}, timestamp: 0 });
  assert.equal(truthDraft().doc.arrows.length, 0);
  assert.match($("truth-counts").textContent, /Других черновиков в этой вкладке 1/);
  await openTruthFrame(preview, media);
  assert.equal(JSON.stringify(truthDraft().doc), before);
  selectLabView("review");
  assert.equal($("review-layers").hidden, false);
  selectLabView("truth");
  assert.equal(JSON.stringify(truthDraft().doc), before);
  selectLabView("compare");
  // This fresh, unmatched frame has no eligible comparison result.
  await openTruthFrame(another, { file: {name: "second.png"}, timestamp: 0 });
  assert.match($("compare-status").textContent, /пока нет результата/);
  assert.equal($("compare-export").disabled, true);
`));
