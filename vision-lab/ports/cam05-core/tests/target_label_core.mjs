// Node 26, no filesystem fixtures, no third-party packages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TARGET_PROFILES, spotOffsets } from '../../../../web/src/target.ts';
import '../tools/target_label_core.mjs';
const a = globalThis.TargetLabel;

const spec = {profileId:'wa-indoor-outer-v1',diameterMm:400,shaftDiameterMm:6};
const image = {width:700,height:900,orientation:90,crop:{x:40,y:20,width:800,height:640}};
const meta = {caseId:'c',sessionId:'s',frameId:'f',spec,image,format:'png',bytes:65,sha256:'c'.repeat(64)};
const camera = [125,9,405,-7,128,321,.025,-.04,1];
const refs = (spec,ring) => a.landmarks(spec,ring).map(p => a.project(camera,p));
const draft = () => ({...a.empty(spec),source:'paper',target:'p01',session:'s01',split:'test',
  verified:true, refs:refs(spec,1), labels:[
    {state:'visible',xy:[105.3,210]},
    {state:'uncertain',xy:[150,92],radiusPx:20},
    {state:'hidden',xy:[140,302],radiusPx:10},
  ]});
function near(actual, expected) {
  assert.ok(actual.every((n,i) => Math.abs(n-expected[i]) < 1e-8), actual+' vs '+expected);
}

test('original raster edges ↔ upright crop, offsets and four rotations', () => {
  const cases = [[0,[10,20]],[90,[360,10]],[180,[470,360]],[270,[20,470]]];
  for (const [orientation,p] of cases) {
    const img = {width:512,height:430,orientation,crop:{x:7,y:8,width:397,height:400}};
    const original = [21,33];
    const expected = [[14,25],[390,13],[484,389],[26,483]][orientation/90];
    near(a.toCrop(img,original),expected);
    for (const q of [p,[0,0],[397,400],[238.5,91.25]]) near(a.toCrop(img,a.toOriginal(img,q)),q);
  }
});

test('profile mirror, archives, perspective round trip and triple in global coordinates', () => {
  assert.deepEqual([...a.profiles.keys()],TARGET_PROFILES.map(p => p.id));
  for (const profile of TARGET_PROFILES) {
    const diameters = [...profile.diameters,...profile.archiveDiameters ?? []];
    assert.deepEqual(a.profiles.get(profile.id)[0],diameters);
    for (const diameterMm of diameters.length ? diameters : [333,987]) {
      const t = {...spec,profileId:profile.id,diameterMm};
      const model = a.layout(t);
      assert.deepEqual(model.offsets,spotOffsets(profile));
      assert.equal(model.rings.at(-1),profile.zones.at(-1).outerRadius);
      for (const r of model.rings) {
        const points = refs(t,r);
        const H = a.fit({...meta,spec:t},r,points);
        near(H,camera);
        for (const y of model.offsets) {
          const p = [.12,y-.04];
          near(a.project(a.inverse(H),a.project(camera,p)),p);
        }
        if (profile.vertical) {
          assert.deepEqual(a.landmarks(t,r).slice(4),[[0,0],[0,-1.2],[0,1.2]]);
          points[5] = points[6];
          assert.equal(a.fit({...meta,spec:t},r,points),null);
        }
      }
    }
  }
});

test('reject degenerate, mirrored, partial or inconsistent reference axes and unknown layouts', () => {
  const [t,r,b,l,c] = refs(spec,1);
  for (const points of [[t,r,b,l],[t,l,b,r,c],[t,r,t,r,c],[t,r,b,l,[200,200]],[t,r,b,l,[NaN,0]]]) {
    assert.equal(a.fit(meta,1,points),null);
  }
  for (const bad of [{...spec,diameterMm:777},{...spec,profileId:'unknown'}]) {
    const pixelOnly = {...a.empty(bad),blank:true,source:'paper',target:'t',session:'s'};
    const g = a.record({...meta,spec:bad},pixelOnly).geometry;
    assert.equal(g.paperToPixel,null);
    assert.equal(g.status,'incompatible');
    assert.throws(() => a.record({...meta,spec:bad},draft()));
  }
  assert.equal(a.record(meta,{...draft(),verified:false}).geometry.paperToPixel,null);
});

// Header-only stubs exercise byte checks with an injected decoder. Browser
// smoke checks use actual canvas PNG/JPEG encodings, never private images.
const png = new Uint8Array(65);
png.set([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,3,32,0,0,2,128]);
png.set([0,0,0,0,73,69,78,68,174,66,96,130],53);
const jpg = new Uint8Array([255,216,255,1,255,217]);
const decode = async () => ({width:800,height:640,close(){}});
function fixture() {
  const common = {schemaVersion:1,sessionId:'s',image:{...structuredClone(image),
    originalToPaper:[1,0,0,0,1,0,0,0,1]}, candidates:[{point:'PRIVATE'}]};
  return {id:'c.1',target:{...spec,secret:'PRIVATE'},date:'PRIVATE',review:[{point:'PRIVATE'}],
    discardedAttempts:2,attempts:[{sessionId:'s',missingFrames:1,tracks:['PRIVATE'],
      observations:[{...common,frameId:'capture-1',cam05:{pngBytes:65,test:false,bgrSha256:'0'.repeat(64)}},
        {...common,frameId:'old.2'}],
      frames:[{frameId:'capture-1',pngBytes:65},{frameId:'old.2',jpegBytes:6}]}]};
}
function file(name,data,folder='') {
  const f = new File([data],name);
  Object.defineProperty(f,'webkitRelativePath',{value:folder ? folder+'/'+name : ''});
  return f;
}
const json = (obj,folder) => file('case.json',JSON.stringify(obj),folder);
const manifest = (cases=['c.1']) => file('manifest.json',JSON.stringify({
  schemaVersion:1,product:'FableShot Vision',part:1,parts:1,cases}));
const folder = 'PRIVATE/cases/c%2E1';
const shot = file('capture-1.png',png,folder+'/s');
const legacy = file('old%2E2.jpg',jpg,folder+'/s');

test('manifest + case ↔ PNG/JPG, exact SHA, metadata allowlist, no reads of unrelated files',async () => {
  const unrelated = {name:'other.json',text(){assert.fail()},arrayBuffer(){assert.fail()}};
  const idx = await a.indexFiles([manifest(),json(fixture(),folder),shot,legacy,unrelated]);
  assert.equal(idx.missing,1);
  assert.equal(idx.discarded,2);
  assert.equal(idx.notSelected,0);
  const frames = await a.loadFrames(idx,decode);
  for (const [bytes,format] of [[png,'png'],[jpg,'jpg']]) {
    const hash = createHash('sha256').update(bytes).digest('hex');
    const f = frames.get(hash);
    assert.equal(f.meta.format,format);
    assert.deepEqual(f.meta.image,image);
    f.draft = draft();
    f.confirmed = true;
  }
  const output = a.serialize(frames,true);
  assert.doesNotMatch(output,/PRIVATE|bgrSha256|review|tracks|candidates|originalToPaper|blob:|file:|data:image/);
  assert.equal(output,a.serialize(new Map([...frames].reverse()),true));
  const idx2 = await a.indexFiles([json(fixture()),file('old%2E2.jpg',jpg)]);
  assert.equal(idx2.notSelected,1);
});

test('invalid metadata, ambiguous flat selection, duplicates, bad signature and raster mismatch',async () => {
  for (const corrupt of [
    c=>c.target.shaftDiameterMm=21, c=>c.target.diameterMm=0, c=>c.id='../case',
    (_,o)=>o.image.orientation=45, (_,o)=>o.image.crop.x=101, (_,o)=>o.image.crop.y=-1,
    (_,o)=>o.cam05.test=true, (_,o)=>o.cam05.pngBytes=33, (_,o)=>o.schemaVersion=2,
    (_,o)=>o.sessionId='other', (_,o)=>o.frameId='orphan',
    c=>c.attempts[0].frames[0].jpegBytes=65,
  ]) {
    const c = fixture();
    corrupt(c,c.attempts[0].observations[0]);
    assert.throws(()=>a.describeCase(c));
  }
  const c = fixture(), other = {...c,id:'c2'};
  for (const files of [[manifest(['other']),json(c),shot],[manifest(),shot],[json(c),shot,shot],
    [json(c),json(c),shot],[json(c),file('capture-1.png',jpg)],
    [json(c),json(other),file('capture-1.png',png)],[json(c),file('capture-1.png',png,folder+'/q')]]) {
    await assert.rejects(a.indexFiles(files));
  }
  const i = await a.indexFiles([json(c),json(other),shot,file('capture-1.png',png,'cases/c2/s')]);
  await assert.rejects(a.loadFrames(i,decode),/SHA-256/);
  const flat = await a.indexFiles([json(c),file('capture-1.png',new Uint8Array(65))]);
  await assert.rejects(a.loadFrames(flat,decode),/сигнатура/);
  await assert.rejects(a.loadFrames(await a.indexFiles([json(c),legacy]),async()=>({close(){}})),/crop/);
});

test('explicit consent and confirmation, deterministic restore bound to file and geometry', () => {
  const f = {meta,draft:draft()};
  const frames = new Map([[meta.sha256,f]]);
  assert.throws(()=>a.serialize(frames,true));
  f.confirmed = true;
  assert.throws(()=>a.serialize(frames,false));
  const output = a.serialize(frames,true);
  const data = JSON.parse(output);
  const drafts = a.restore(data,frames);
  assert.deepEqual(drafts.get(meta.sha256),draft());
  f.draft = drafts.get(meta.sha256);
  assert.equal(output,a.serialize(frames,true));
  for (const modify of [
    d=>d.consent=false, d=>d.coordinates.pixel='sensor', (_,r)=>r.sessionId='other',
    (_,r)=>r.labelOrigin='accepted-prediction', (_,r)=>r.geometry.paperToPixel[0]++,
    (_,r)=>r.sha256='x', (_,r)=>r.labels[0].xy[1]=-1, (_,r)=>r.labels[1].radiusPx=0,
    (_,r)=>r.verifiedBlank=true, (_,r)=>r.path='PRIVATE', d=>d.frames.push(d.frames[0]),
  ]) {
    const bad = JSON.parse(output);
    modify(bad,bad.frames[0]);
    assert.throws(()=>a.restore(bad,frames));
  }
});

test('verified blank, groups, source isolation, no overlapping split or duplicate labels', () => {
  const d = draft();
  for (const patch of [{labels:[]},{blank:true},{labels:[d.labels[0],d.labels[0]]},
    {target:'user@example.com'},{source:'unknown'},{session:''}]) {
    assert.throws(()=>a.record(meta,{...d,...patch}));
  }
  const r = a.record(meta,{...d,blank:true,labels:[]});
  assert.equal(r.verifiedBlank,true);
  const another = {...r,sha256:'a'.repeat(64),sessionId:'other'};
  for (const patch of [{split:'train',session:'s2'},{target:'p02',split:'val'},
    {source:'screen'},{sessionId:'s',session:'s2'}]) {
    assert.throws(()=>a.validateGroups([r,{...another,...patch}]));
  }
  a.validateGroups([r,{...another,session:'s2'}]);
  a.validateGroups([r,{...another,source:'screen',target:'p02',session:'s2',split:'train'}]);
});

test('no remote assets, network calls, storage or markup injection', () => {
  for (const name of ['local.html','local.css','core.mjs','ui.mjs']) {
    const src = readFileSync(new URL('../tools/target_label_'+name,import.meta.url),'utf8')
      .replace('xmlns="http://www.w3.org/2000/svg"',''); // namespace identifier, never fetched
    assert.doesNotMatch(src,/\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|localStorage|indexedDB|sessionStorage|innerHTML|eval)\b|https?:\/\/|@import/);
    if (name==='local.html') assert.match(src,/connect-src 'none'/);
  }
});

test('HIT-01 projection separates sources, omits unverified and unassigned, preserves negative and ambiguous states', () => {
  const frames = new Map();
  function add(id,patch) {
    const sha256 = id.repeat(64);
    frames.set(sha256,{meta:{...meta,sha256,sessionId:id},confirmed:true,
      draft:{...draft(),target:'t'+id,session:'s'+id,...patch}});
  }
  add('a',{});
  add('b',{verified:false});
  add('c',{split:'unassigned'});
  add('d',{source:'screen',blank:true,labels:[]});
  assert.throws(()=>a.normalized(frames,false,'paper'));
  const paper = a.normalized(frames,true,'paper');
  assert.equal(paper.skipped,2);
  assert.equal(paper.count,1);
  const row = JSON.parse(paper.text);
  assert.deepEqual(Object.keys(row),['id','split','session','target','source','rights','labelOrigin',
    'sha256','diameterMm','labels','paperToPixel']);
  assert.equal(row.source,'paper');
  assert.equal(row.id,'a'.repeat(64));
  for (const [i,label] of row.labels.entries()) {
    assert.equal(label.state,draft().labels[i].state);
    near(a.project(camera,label.xy),draft().labels[i].xy);
  }
  const screen = JSON.parse(a.normalized(frames,true,'screen').text);
  assert.equal(screen.source,'screen');
  assert.deepEqual(screen.labels,[]);
});
