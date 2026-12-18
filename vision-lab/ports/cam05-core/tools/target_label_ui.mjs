(() => {
  'use strict';
  const api = globalThis.TargetLabel;
  const $ = id => document.getElementById(id);
  const fields = ['source','target','session','split'];
  const names = {visible:'Вход',hidden:'Скрыт',uncertain:'Не уверен'};
  const colors = {visible:'#53ffac',hidden:'#ff9feb',uncertain:'#ffb834'};
  const chosen = [];
  let frames, list, current, edit, scale, changed = false;
  function status(msg, error = false) {
    $('status').textContent = msg;
    $('status').classList.toggle('error',error);
  }
  function report(e) {
    status(e.constructor === Error ? e.message : 'Ошибка чтения. Проверьте структуру JSON и изображение.',true);
  }
  function refreshConsent() {
    $('inputs').disabled = !$('consent').checked;
  }
  $('consent').checked = false;
  $('consent').onchange = refreshConsent;
  refreshConsent();
  for (const id of ['folder','files']) {
    $(id).onchange = () => {
      chosen.push(...$(id).files);
      $(id).value = '';
      $('count').textContent = chosen.length;
    };
  }
  $('clear').onclick = () => {
    chosen.length = 0;
    $('count').textContent = '0';
    status('Выбор очищен');
  };
  $('load').onclick = async () => {
    if (!$('consent').checked) return;
    $('inputs').disabled = $('consent').disabled = true;
    try {
      status('Проверяю метаданные, размеры и SHA-256…');
      const index = await api.indexFiles(chosen);
      frames = await api.loadFrames(index);
      list = Array.from(frames.values());
      for (const f of list) {
        f.draft = api.empty(f.meta.spec);
        f.history = [];
      }
      $('frames').replaceChildren(...list.map((_,i) => new Option('',i)));
      $('summary').textContent = 'Загружено кадров ' + list.length + ' · не выбрано ' + index.notSelected +
        ' · отсутствует в экспорте ' + index.missing + ' · отброшено попыток ' + index.discarded +
        ' · не загружено серий из манифеста ' + index.notLoaded;
      $('start').hidden = true;
      $('work').hidden = false;
      await openFrame(0);
      chosen.length = 0;
    } catch (e) {
      $('start').hidden = false;
      $('work').hidden = true;
      $('consent').disabled = false;
      refreshConsent();
      report(e);
    }
  };

  function updateList() {
    const n = list.filter(f => f.confirmed).length;
    $('save').disabled = !n;
    $('save').textContent = 'Скачать JSON · ' + n;
    list.forEach((f,i) => {
      $('frames').options[i].textContent = (f.confirmed ? '✓ ' : '') +
        (i+1) + ' / ' + list.length + ' · ' + f.meta.frameId;
    });
  }
  async function openFrame(i) {
    $('work').inert = true;
    try {
      const f = list[i];
      const bitmap = await createImageBitmap(f.blob);
      const canvas = $('raster');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap,0,0);
      bitmap.close();
      current = f;
      edit = null;
      $('prev').disabled = $('copy').disabled = !i;
      $('next').disabled = i === list.length-1;
      $('hide').checked = false;
      $('mode').value = 'visible';
      const {caseId,sessionId,frameId,spec,image,format} = f.meta;
      $('info').textContent = [caseId,sessionId,frameId].join(' / ') + ' · ' + format.toUpperCase() +
        ' ' + image.crop.width + '×' + image.crop.height + ' · ' + spec.profileId +
        ' · ' + spec.diameterMm + ' / ' + spec.shaftDiameterMm + ' мм';
      const rings = api.layout(spec)?.rings ?? [];
      $('ring').replaceChildren(...rings.map(r => new Option(String(r),r)));
      $('ring').disabled = !rings.length;
      $('mode').querySelector('[value=ref]').disabled = !rings.length;
      fitView();
      render();
    } finally {
      $('work').inert = false;
      $('frames').selectedIndex = list.indexOf(current);
    }
  }
  $('frames').onchange = () => openFrame($('frames').selectedIndex).catch(report);
  $('prev').onclick = () => openFrame(list.indexOf(current)-1).catch(report);
  $('next').onclick = () => openFrame(list.indexOf(current)+1).catch(report);

  const view = $('view'), photo = $('photo'), overlay = $('overlay');
  function resize(value, x = view.clientWidth/2, y = view.clientHeight/2) {
    const before = photo.getBoundingClientRect();
    const area = view.getBoundingClientRect();
    const u = (area.left+x-before.left)/before.width;
    const v = (area.top+y-before.top)/before.height;
    const {width,height} = current.meta.image.crop;
    scale = value;
    photo.style.width = width*scale + 'px';
    photo.style.height = height*scale + 'px';
    $('zoom').textContent = Math.round(scale*100) + '%';
    view.scrollLeft = u*width*scale - x;
    view.scrollTop = v*height*scale - y;
    draw();
  }
  function fitView() {
    const {width,height} = current.meta.image.crop;
    resize(Math.min((view.clientWidth-2)/width,(view.clientHeight-2)/height));
    view.scrollTo(0,0);
  }
  $('fit').onclick = fitView;
  $('plus').onclick = () => resize(Math.min(32, scale*1.5));
  $('minus').onclick = () => resize(Math.max(.02, scale/1.5));
  view.addEventListener('wheel', e => {
    if (!e.altKey) return;
    e.preventDefault();
    const box = view.getBoundingClientRect();
    resize(Math.min(32,Math.max(.02,scale*(e.deltaY < 0 ? 1.25 : .8))),e.clientX-box.left,e.clientY-box.top);
  }, {passive:false});

  function shape(tag, attrs) {
    const el = document.createElementNS(overlay.namespaceURI,tag);
    for (const [k,v] of Object.entries(attrs)) el.setAttribute(k,v);
    overlay.append(el);
    return el;
  }
  function draw() {
    overlay.replaceChildren();
    if ($('hide').checked) return;
    const d = current.draft;
    const m = api.fit(current.meta,d.ring,d.refs);
    if (m) {
      const {rings,offsets} = api.layout(current.meta.spec);
      for (const offset of offsets) for (const r of rings) {
        const points = Array.from({length:128}, (_,i) => {
          const a = i*Math.PI/64;
          return api.project(m,[r*Math.cos(a),offset+r*Math.sin(a)]).map(n => n*scale).join(',');
        });
        shape('polygon',{points:points.join(' '),fill:'none',stroke:'#00ffff','stroke-dasharray':'5 3'});
      }
    }
    function marker([u,v], stroke, text, radius) {
      const x = u*scale, y = v*scale;
      for (const width of [4,2]) {
        const color = width === 4 ? '#15252a' : stroke;
        shape('circle',{cx:x,cy:y,r:radius ? radius*scale : 7,fill:'none',stroke:color,'stroke-width':width});
        shape('path',{d:'M'+(x-5)+' '+y+'h10 M'+x+' '+(y-5)+'v10',stroke:color,'stroke-width':width});
      }
      shape('text',{x:x+9,y:y-8,fill:stroke,stroke:'#15252a','stroke-width':3,
        'paint-order':'stroke','font-size':15}).textContent = text;
    }
    d.labels.forEach((l,i) => marker(l.xy,colors[l.state],i+1,l.radiusPx));
    d.refs.forEach((p,i) => marker(p,'#66edff','О'+(i+1)));
  }

  function refNames() {
    return api.layout(current.meta.spec)?.offsets.length === 3 ?
      ['Верх верхнего','Право среднего','Низ нижнего','Лево среднего','Центр среднего','Центр верхнего','Центр нижнего'] :
      ['Верх','Право','Низ','Лево','Центр'];
  }
  function hint() {
    const mode = $('mode').value;
    $('radius').disabled = mode === 'ref' || mode === 'visible';
    const next = refNames()[current.draft.refs.length];
    $('hint').textContent = $('hide').checked ? 'Показать метки для редактирования.' :
      edit ? 'Щёлкните новое положение или смените режим для отмены переноса.' :
      mode === 'ref' ? (next ? 'Опора · ' + next + '. Отметьте пересечение с осью бумаги или указанный центр.' :
        'Все опоры отмечены. Проверьте кольца и ориентацию.') :
      (mode === 'visible' ? 'Щёлкните центр входа древка в плоскость мишени.' :
        'Укажите радиус и щёлкните центр области. Это не точное положение входа.') +
      ' Alt + колесо меняет масштаб. Для переноса выберите отметку в списке.';
  }
  $('mode').onchange = () => { edit = null; hint(); };
  $('hide').onchange = () => { draw(); hint(); };

  function change(fn) {
    current.history.push(structuredClone(current.draft));
    if (current.history.length > 100) current.history.shift();
    fn(current.draft);
    current.confirmed = false;
    changed = true;
    edit = null;
    render();
  }
  $('undo').onclick = () => {
    current.draft = current.history.pop();
    current.confirmed = false;
    changed = true;
    edit = null;
    render();
  };
  for (const key of fields) {
    $(key).oninput = () => change(d => { d[key] = $(key).value; });
  }
  $('copy').onclick = () => change(d => {
    const prev = list[list.indexOf(current)-1].draft;
    for (const key of fields) d[key] = prev[key];
  });
  $('blank').onchange = () => change(d => { d.blank = $('blank').checked; });
  $('verified').onchange = () => change(d => { d.verified = $('verified').checked; });
  $('ring').onchange = () => change(d => {
    d.ring = Number($('ring').value);
    d.refs = [];
    d.verified = false;
    $('mode').value = 'ref';
  });

  photo.onclick = e => {
    if ($('hide').checked) return;
    const box = photo.getBoundingClientRect();
    const {width,height} = current.meta.image.crop;
    const p = [(e.clientX-box.left)*width/box.width,(e.clientY-box.top)*height/box.height];
    if (p[0]<0 || p[1]<0 || p[0]>width || p[1]>height) return;
    const state = $('mode').value;
    const d = current.draft;
    if (state === 'ref') {
      const i = edit?.index ?? d.refs.length;
      if (i >= refNames().length) return;
      return change(draft => { draft.refs[i] = p; draft.verified = false; });
    }
    if (d.blank) return status('Снимите отметку пустого кадра.',true);
    const label = {state,xy:p};
    if (state !== 'visible') {
      const r = $('radius').valueAsNumber;
      if (!(r > 0 && r <= Math.hypot(width,height))) return status('Проверьте радиус области.',true);
      label.radiusPx = r;
    }
    if (d.labels.some((l,i) => edit?.index !== i && l.xy.every((n,j) => n === p[j]))) {
      return status('В этой точке уже есть отметка.',true);
    }
    change(draft => { draft.labels[edit?.index ?? draft.labels.length] = label; });
  };

  function row(container, i, title, mode, radius) {
    const item = document.createElement('div');
    item.className = 'item';
    const move = document.createElement('button');
    move.textContent = (i+1) + ' · ' + title + ' ↗';
    move.title = 'Перенести щелчком по изображению';
    move.onclick = () => {
      edit = {index:i};
      $('mode').value = mode;
      if (radius) $('radius').value = radius;
      $('hide').checked = false;
      draw();
      hint();
    };
    item.append(move);
    if (mode !== 'ref' || i === current.draft.refs.length-1) {
      const del = document.createElement('button');
      del.textContent = 'Удалить';
      del.onclick = () => change(d => {
        if (mode === 'ref') { d.refs.pop(); d.verified = false; }
        else d.labels.splice(i,1);
      });
      item.append(del);
    }
    container.append(item);
  }
  function render() {
    const d = current.draft;
    for (const key of fields) if ($(key).value !== d[key]) $(key).value = d[key];
    $('ring').value = String(d.ring);
    $('blank').checked = d.blank;
    $('blank').disabled = !!d.labels.length;
    $('undo').disabled = !current.history.length;
    $('confirm').disabled = current.confirmed;
    const valid = api.fit(current.meta,d.ring,d.refs);
    $('verified').checked = d.verified;
    $('verified').disabled = !valid;
    $('quality').textContent = d.ring === null ? 'Профиль или диаметр неизвестен. Только пиксели.' :
      valid ? 'Проверьте голубые линии на всех видимых кольцах.' :
      d.refs.length < refNames().length ? 'Режим «Опоры кольца» для независимой привязки. Без неё сохраняются пиксели.' :
      'Опоры не согласуются. Проверьте порядок и центры. Сохранение возможно только в пикселях.';
    $('marks').replaceChildren();
    d.labels.forEach((l,i) => row($('marks'),i,names[l.state]+' · '+l.xy.map(Math.round).join(', ')+
      (l.radiusPx ? ' ±'+l.radiusPx : ''),l.state,l.radiusPx));
    $('refs').replaceChildren();
    d.refs.forEach((p,i) => row($('refs'),i,refNames()[i]+' · '+p.map(Math.round).join(', '),'ref'));
    draw();
    hint();
    updateList();
    status(current.confirmed ? 'Кадр подтверждён' : 'Черновик · требуется ручное подтверждение');
  }

  $('confirm').onclick = () => {
    try {
      const rows = list.filter(f => f === current || f.confirmed).map(f => api.record(f.meta,f.draft));
      api.validateGroups(rows);
      current.confirmed = true;
      changed = true;
      render();
    } catch (e) { report(e); }
  };
  function download(text, suffix) {
    const link = document.createElement('a');
    const type = suffix.endsWith('.json') ? 'application/json' : 'application/x-ndjson';
    link.href = URL.createObjectURL(new Blob([text],{type}));
    link.download = 'target_label_' + suffix;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href),30000);
  }
  for (const source of ['paper','screen']) {
    $(source).onclick = () => {
      try {
        const out = api.normalized(frames,$('consent').checked,source);
        if (out.count) download(out.text,source+'.jsonl');
        status('JSONL · ' + source + ' · строк ' + out.count + ' · пропущено подтверждённых без привязки или набора ' + out.skipped,
          !out.count);
      } catch (e) { report(e); }
    };
  }
  $('save').onclick = () => {
    try {
      const json = api.serialize(frames,$('consent').checked);
      download(json,'annotations.json');
      status('Проверьте загрузку JSON. Неподтверждённые кадры пропущены · ' + list.filter(f => !f.confirmed).length);
    } catch (e) { report(e); }
  };
  $('restore').onchange = async () => {
    const file = $('restore').files[0];
    $('restore').value = '';
    if (!file) return;
    $('work').inert = true;
    try {
      const drafts = api.restore(await api.readJSON(file),frames);
      if (changed && !confirm('Заменить разметку совпавших кадров черновиками из JSON?')) return;
      for (const [hash,draft] of drafts) {
        const f = frames.get(hash);
        f.draft = draft;
        f.history = [];
        f.confirmed = false;
      }
      changed = true;
      edit = null;
      render();
      status('Восстановлено черновиков · ' + drafts.size + '. Проверьте и подтвердите каждый заново.');
    } catch (e) { report(e); }
    finally { $('work').inert = false; }
  };
  window.addEventListener('beforeunload',event => {
    if (changed) { event.preventDefault(); event.returnValue = true; }
  });
})();
