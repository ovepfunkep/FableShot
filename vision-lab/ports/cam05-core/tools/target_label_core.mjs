// Classic script so file:// works without module CORS exceptions. No application imports.
globalThis.TargetLabel = (() => {
  'use strict';
  function check(ok, message) {
    if (!ok) throw new Error(message);
  }
  const whole = n => Number.isSafeInteger(n) && n >= 0;
  const positive = n => whole(n) && n > 0;
  const unique = values => new Set(values).size === values.length;
  const encoded = s => encodeURIComponent(s).replaceAll('.', '%2E');
  function id(value) {
    check(typeof value === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_:+.%-]{0,159}$/.test(value),
      'Некорректный идентификатор в диагностике.');
    return value;
  }

  // Approved diameters including archives, outer printed radius, vertical layout.
  const profiles = new Map([
    ['practice-full-10-v1', [[], 1]],
    ['wa-outdoor-full-v1', [[800, 1220], 1]],
    ['wa-indoor-outer-v1', [[400, 600], 1]],
    ['wa-indoor-full-x-v1', [[400], 1]],
    ['wa-indoor-inner-v1', [[400, 600], 1]],
    ['wa-outdoor-six-v1', [[800, 400], .6]],
    ['wa-indoor-five-outer-v1', [[400, 600, 1220], .5]],
    ['wa-indoor-five-inner-v1', [[400, 600], .5]],
    ['wa-indoor-triple-outer-v1', [[400, 600], .5, true]],
    ['wa-indoor-triple-x-v1', [[400], .5, true]],
    ['wa-indoor-triple-inner-v1', [[400, 600], .5, true]],
  ]);
  function layout({profileId, diameterMm}) {
    const p = profiles.get(profileId);
    if (!p || (p[0].length && !p[0].includes(diameterMm))) return null;
    const rings = [.2, .4, .5, .6, .8, 1].filter(r => r <= p[1]);
    return {rings, offsets: p[2] ? [-1.2, 0, 1.2] : [0]};
  }

  function raster({width, height, orientation, crop}) {
    const {x, y, width: w, height: h} = crop;
    const sideways = orientation === 90 || orientation === 270;
    check([0, 90, 180, 270].includes(orientation) && [width, height, w, h].every(positive) &&
      whole(x) && whole(y) && x + w <= (sideways ? height : width) &&
      y + h <= (sideways ? width : height), 'Некорректный поворот или обрезка.');
    return {width, height, orientation, crop: {x, y, width: w, height: h}};
  }
  function toCrop({width, height, orientation, crop}, [x, y]) {
    const [u, v] = [[x,y], [height-y,x], [width-x,height-y], [y,width-x]][orientation / 90];
    return [u-crop.x, v-crop.y];
  }
  function toOriginal({width, height, orientation, crop}, [u, v]) {
    const x = u+crop.x, y = v+crop.y;
    return [[x,y], [y,height-x], [width-x,height-y], [width-y,x]][orientation / 90];
  }

  function describeCase(data) {
    const caseId = id(data.id);
    const {profileId, diameterMm, shaftDiameterMm} = data.target;
    check(positive(diameterMm) && Number.isFinite(shaftDiameterMm) && shaftDiameterMm >= 1 &&
      shaftDiameterMm <= 20, 'Проверьте размеры в target.');
    const spec = {profileId: id(profileId), diameterMm, shaftDiameterMm};
    check(Array.isArray(data.attempts) && unique(data.attempts.map(a => a.sessionId)),
      'Некорректная серия или повтор сеанса.');
    const frames = [];
    let missing = 0;
    for (const a of data.attempts) {
      const sessionId = id(a.sessionId);
      check(Array.isArray(a.frames) && unique(a.frames.map(f => f.frameId)) &&
        Array.isArray(a.observations) && unique(a.observations.map(o => o.frameId)) &&
        a.observations.every(o => o.schemaVersion === 1 && o.sessionId === sessionId &&
          o.cam05?.test !== true && o.engineVersion !== 'cam05-test-only/1.0.0') &&
        whole(a.missingFrames ?? 0), 'Неверные наблюдения, тестовый кадр или повтор кадра.');
      missing += a.missingFrames ?? 0;
      for (const f of a.frames) {
        const frameId = id(f.frameId);
        const o = a.observations.find(obs => obs.frameId === frameId);
        const png = 'pngBytes' in f;
        const bytes = png ? f.pngBytes : f.jpegBytes;
        check(o && png !== ('jpegBytes' in f) && positive(bytes) &&
          bytes <= (png ? 5 * 1024 : 1400) * 1024 &&
          (o.cam05 == null || (png && (o.cam05.pngBytes === undefined || o.cam05.pngBytes === bytes) &&
            (o.cam05.requestId === undefined || frameId === 'capture-' + o.cam05.requestId))),
          'Не совпадают кадр, формат или число байтов.');
        const format = png ? 'png' : 'jpg';
        const name = encoded(frameId) + '.' + format;
        const path = [encoded(caseId), encoded(sessionId), name].join('/');
        const meta = {caseId, sessionId, frameId, spec, image: raster(o.image), format, bytes};
        frames.push({name, path, meta});
      }
    }
    check(whole(data.discardedAttempts ?? 0), 'Неверное число отброшенных попыток.');
    return {caseId, frames, missing, discarded: data.discardedAttempts ?? 0};
  }

  async function readJSON(file) {
    check(file.size <= 16 * 1024 * 1024, 'Слишком большой JSON.');
    try { return JSON.parse(await file.text()); }
    catch { throw new Error('Не удалось прочитать JSON. Проверьте распаковку.'); }
  }

  async function indexFiles(files) {
    const cases = new Map(), listed = new Set(), pictures = [];
    let manifests = 0, missing = 0, discarded = 0;
    for (const file of files) {
      const path = file.webkitRelativePath;
      if (file.name === 'manifest.json') {
        const m = await readJSON(file);
        check(m.schemaVersion === 1 && m.product === 'FableShot Vision' && Array.isArray(m.cases) &&
          whole(m.part) && positive(m.parts) && m.part <= m.parts, 'Неверный manifest.json.');
        manifests++;
        for (const item of m.cases) {
          check(!listed.has(id(item)), 'Повтор серии в манифестах.');
          listed.add(item);
        }
      } else if (file.name === 'case.json') {
        const c = describeCase(await readJSON(file));
        check(!cases.has(c.caseId) && (!path || path.endsWith('/' + encoded(c.caseId) + '/case.json') ||
          path === encoded(c.caseId) + '/case.json'), 'Повтор серии или неверная папка case.json.');
        cases.set(c.caseId, c);
        missing += c.missing;
        discarded += c.discarded;
      } else if (/\.(png|jpg)$/i.test(file.name)) pictures.push(file);
      else if (!path && /\.zip$/i.test(file.name)) throw new Error('Сначала распакуйте ZIP локально.');
    }
    check(cases.size, 'Добавьте case.json. Манифест не содержит метаданных кадров.');
    check(!manifests || [...cases.keys()].every(k => listed.has(k)), 'Серия отсутствует в манифесте.');
    const frames = [...cases.values()].flatMap(c => c.frames);
    const selected = new Map();
    for (const file of pictures) {
      const path = file.webkitRelativePath;
      const matches = frames.filter(f => path ? ('/' + path).endsWith('/' + f.path) : file.name === f.name);
      check(matches.length === 1, 'Кадр отсутствует в JSON или имя неоднозначно. Выберите папку с исходной структурой.');
      const {meta} = matches[0];
      check(!selected.has(meta) && file.size === meta.bytes, 'Повтор файла или неверная длина.');
      selected.set(meta, file);
    }
    check(selected.size, 'Добавьте PNG или JPG из распакованной серии.');
    return {selected, missing, discarded, notSelected: frames.length - selected.size,
      notLoaded: manifests ? listed.size - cases.size : 0};
  }

  async function loadFrames(index, decode = createImageBitmap) {
    const result = new Map();
    for (const [meta, file] of index.selected) {
      const data = await file.arrayBuffer();
      const png = meta.format === 'png';
      const signature = png ? [137,80,78,71,13,10,26,10] : [255,216,255];
      const bytes = new Uint8Array(data);
      check(bytes.length === meta.bytes && signature.every((v,i) => bytes[i] === v),
        'Неверная сигнатура или длина файла.');
      const {width, height} = meta.image.crop;
      if (png) {
        const view = new DataView(data);
        check(bytes.length >= 57 && view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452 &&
          view.getUint32(16) === width && view.getUint32(20) === height &&
          [0,0,0,0,73,69,78,68,174,66,96,130].every((v,i) => bytes.at(i-12) === v),
          'Неверный размер или структура PNG.');
      }
      const blob = new Blob([data], {type: png ? 'image/png' : 'image/jpeg'});
      const bitmap = await decode(blob);
      try {
        check(width === bitmap.width && height === bitmap.height, 'Изображение не совпадает с crop.');
      } finally { bitmap.close(); }
      const digest = await crypto.subtle.digest('SHA-256', data);
      const sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
      check(!result.has(sha256), 'Повтор изображения по SHA-256. Выберите только один экземпляр.');
      result.set(sha256, {meta: {...meta, sha256}, blob});
    }
    return result;
  }

  const distance = (a,b) => Math.hypot(a[0]-b[0], a[1]-b[1]);
  const sub = (a,b) => [a[0]-b[0], a[1]-b[1]];
  const cross = (a,b) => a[0]*b[1] - a[1]*b[0];
  const denom = (m,[x,y]) => m[6]*x + m[7]*y + m[8];
  function project(m, p) {
    const [x,y] = p, z = denom(m,p);
    check(Number.isFinite(z) && Math.abs(z) > 1e-10, 'Проекция вне плоскости.');
    return [(m[0]*x + m[1]*y + m[2])/z, (m[3]*x + m[4]*y + m[5])/z];
  }
  function inverse([a,b,c,d,e,f,g,h,i]) {
    const adj = [e*i-f*h,c*h-b*i,b*f-c*e,f*g-d*i,a*i-c*g,c*d-a*f,d*h-e*g,b*g-a*h,a*e-b*d];
    const det = a*adj[0]+b*adj[3]+c*adj[6];
    check(Number.isFinite(det) && Math.abs(det) > 1e-9, 'Вырожденная матрица.');
    return adj.map(v => v/det);
  }
  function landmarks(spec, ring) {
    const model = layout(spec);
    if (!model || !model.rings.includes(ring)) return [];
    const y = model.offsets.at(-1);
    return [[0,-y-ring], [ring,0], [0,y+ring], [-ring,0], [0,0],
      ...(y ? [[0,-y], [0,y]] : [])];
  }
  function inside(p, {width, height}) {
    return Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) &&
      p[0] >= 0 && p[0] <= width && p[1] >= 0 && p[1] <= height;
  }

  // Four known axis intersections determine H. With H33=1, the intersection
  // of the two diagonals gives its translation. Opposite arm ratios give H31,H32.
  // Never fit to the extra centre clicks: keep them for an independent check.
  function fit(meta, ring, refs) {
    const expected = landmarks(meta.spec, ring);
    const {width:w, height:h} = meta.image.crop;
    if (!expected.length || refs.length !== expected.length ||
        !refs.every(p => inside(p, meta.image.crop))) return null;
    const [top, right, bottom, left] = refs;
    const u = sub(right,left), v = sub(bottom,top);
    const area = cross(u,v);
    if (area < .15 * distance(left,right) * distance(top,bottom) || area < 64) return null;
    const delta = sub(top,left);
    const t = cross(delta,v)/area, s = cross(delta,u)/area;
    if (Math.min(t,1-t,s,1-s) < .1) return null;
    const center = left.map((n,i) => n+t*u[i]);
    const g = 2*t-1, k = 2*s-1, ry = expected[2][1];
    const m = [];
    for (let i=0; i<2; ++i) {
      m.push((right[i]*(1+g)-center[i])/ring, (bottom[i]*(1+k)-center[i])/ry, center[i]);
    }
    m.push(g/ring, k/ry, 1);
    const model = layout(meta.spec);
    const extent = model.rings.at(-1);
    if (Math.abs(m[6])*extent + Math.abs(m[7])*(extent+model.offsets.at(-1)) >= .98) return null;
    const back = inverse(m);
    if ([[0,0],[0,h],[w,0],[w,h]].some(p => denom(back,p) < .01)) return null;
    const error = Math.max(...refs.slice(4).map((p,i) => distance(project(back,p), expected[i+4])));
    return error <= .03 ? m : null;
  }

  function empty(spec) {
    return {source:'', target:'', session:'', split:'unassigned', blank:false,
      labels:[], ring:layout(spec)?.rings.at(-1) ?? null, refs:[], verified:false};
  }
  const format = 'fableshot-target-label/1';
  const coordinates = {pixel:'upright-crop-edges', origin:'top-left', axes:'right-down',
    original:'original-raster-edges-before-clockwise-rotation-and-crop',
    paper:'global-center-nominal-radius-1-right-down', matrix:'row-major-paper-to-pixel'};
  function record(meta, draft) {
    const {source,target,session,split,blank,ring,refs,verified} = draft;
    const group = s => typeof s === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(s);
    check(['paper','screen'].includes(source) && group(target) && group(session) &&
      ['unassigned','train','val','test'].includes(split), 'Укажите тип снимка и коды групп (a–z, 0–9, _, -).');
    const crop = meta.image.crop;
    check(typeof blank === 'boolean' && Array.isArray(draft.labels) &&
      blank === (draft.labels.length === 0), 'Нужны отметки либо явная проверка пустого кадра.');
    const labels = draft.labels.map(({state,xy,radiusPx}) => {
      check(inside(xy,crop) && ['visible','hidden','uncertain'].includes(state), 'Некорректная отметка.');
      if (state === 'visible') return {state, xy};
      check(Number.isFinite(radiusPx) && radiusPx > 0 && radiusPx <= Math.hypot(crop.width,crop.height),
        'Проверьте радиус области.');
      return {state, xy, radiusPx};
    });
    check(unique(labels.map(l => JSON.stringify(l.xy))), 'Две отметки в одной точке.');
    const model = layout(meta.spec);
    const expected = landmarks(meta.spec,ring);
    check((model ? expected.length : ring === null) && Array.isArray(refs) &&
      refs.length <= expected.length && refs.every(p => inside(p,crop)) && typeof verified === 'boolean',
      'Проверьте опорные точки.');
    const paperToPixel = verified ? fit(meta,ring,refs) : null;
    check(!verified || paperToPixel, 'Геометрия не прошла проверку. Снимите подтверждение.');
    const geometry = {method:'manual-ring-axes-v1', ring, refs, verified, paperToPixel,
      status:verified ? 'independent' : model ? 'unscored' : 'incompatible'};
    return {...meta, source, target, session, split, labelOrigin:'human-confirmed',
      provenance:'local-fableshot-vision-extract', rights:'consented-local-only',
      verifiedBlank:blank, labels, geometry};
  }
  function validateGroups(rows) {
    const targets = new Map(), sessions = new Map(), attempts = new Map(), hashes = new Set();
    function bind(map,key,value) {
      check(!map.has(key) || map.get(key) === value,
        'Конфликт групп. Лист и сеанс должны оставаться в одном наборе и одном типе съёмки.');
      map.set(key,value);
    }
    for (const r of rows) {
      check(!hashes.has(r.sha256), 'Повтор кадра.');
      hashes.add(r.sha256);
      bind(targets,r.target,r.source+'/'+r.split);
      bind(sessions,r.session,r.source+'/'+r.split);
      bind(attempts,r.sessionId,r.target+'/'+r.session);
    }
  }

  function confirmedRows(frames, consent) {
    check(consent === true, 'Требуется согласие на локальную обработку.');
    const rows = [];
    for (const frame of frames.values()) {
      if (frame.confirmed === true) rows.push(record(frame.meta,frame.draft));
    }
    check(rows.length, 'Нет подтверждённых кадров.');
    validateGroups(rows);
    return rows.sort((a,b) => a.sha256 < b.sha256 ? -1 : 1);
  }
  function serialize(frames, consent) {
    const rows = confirmedRows(frames, consent);
    return JSON.stringify({format, coordinates, consent:true, frames:rows}, null, 2) + '\n';
  }

  // Projection of the reported HIT-01 fields only. Keep the full JSON for
  // audit, pixel regions, group validation and restoring the editor.
  function normalized(frames, consent, source) {
    check(['paper','screen'].includes(source), 'Выберите один тип съёмки.');
    const rows = confirmedRows(frames, consent).filter(r => r.source === source);
    const lines = [];
    for (const r of rows) {
      const {split, session, target, rights, labelOrigin, sha256} = r;
      const {paperToPixel} = r.geometry;
      if (!paperToPixel || split === 'unassigned') continue;
      const toPaper = inverse(paperToPixel);
      const labels = r.labels.map(({state,xy}) => ({state,xy:project(toPaper,xy)}));
      lines.push(JSON.stringify({id:sha256, split, session, target, source, rights, labelOrigin,
        sha256, diameterMm:r.spec.diameterMm, labels, paperToPixel}));
    }
    return {text:lines.length ? lines.join('\n')+'\n' : '', count:lines.length, skipped:rows.length-lines.length};
  }

  // Only restore against freshly hashed images. Reconstruct the allowlisted
  // representation, including H, before applying anything to the editor.
  function restore(data, frames) {
    check(Array.isArray(data?.frames) && data.frames.length > 0, 'Нет разметки.');
    const drafts = new Map();
    const rows = data.frames.map(r => {
      const match = frames.get(r.sha256);
      check(match, 'Выберите все исходные изображения для этой разметки.');
      const {source,target,session,split,labels,verifiedBlank:blank} = r;
      const {ring,refs,verified} = r.geometry;
      const draft = {source,target,session,split,labels,blank,ring,refs,verified};
      drafts.set(r.sha256,draft);
      return record(match.meta,draft);
    });
    validateGroups(rows);
    check(JSON.stringify(data) === JSON.stringify({format,coordinates,consent:true,frames:rows}),
      'Формат изменён, повреждена разметка или не совпадают метаданные.');
    return drafts;
  }
  return {profiles,layout,toOriginal,toCrop,readJSON,describeCase,indexFiles,loadFrames,fit,
    landmarks,project,inverse,empty,record,serialize,normalized,restore,validateGroups};
})();
