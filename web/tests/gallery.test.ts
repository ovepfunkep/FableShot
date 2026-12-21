import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { advanceSeries, appendShot, completePractice, emptyPractice } from '../src/practice.ts';
import { DEFAULT_PREFERENCES } from '../src/preferences.ts';
import { isDiary } from '../src/persistence.ts';
import type { Diary, DiaryEntry } from '../src/persistence.ts';
import { bestSeries, cleanGallery, finalizeGallery, galleryItems, galleryStorage, PHOTO_TTL_MS, seriesStanding, seriesItems, setPhoto, togglePhotoLike, validSeriesPhotos } from '../src/gallery.ts';
import type { SeriesPhoto } from '../src/gallery.ts';
import { DATA_KEYS } from '../src/app-storage.ts';
import { createWebArchive, inspectWebArchive } from '../src/web-archive.ts';

const now = Date.parse('2026-12-17T10:00:00Z');
const jpeg = 'data:image/jpeg;base64,/9j/2Q==';
function training(id: string, values = [8, 9], completed = false): DiaryEntry {
  let practice = emptyPractice();
  for (const [i,value] of values.entries()) {
    if (i) practice = advanceSeries(practice);
    for(let n=0;n<3;n++) practice = appendShot(practice,{code:String(value),points:value,point:{x:0,y:0}});
  }
  if(completed) practice=completePractice(practice,new Date(now).toISOString());
  const entry: DiaryEntry = {id,startedAt:new Date(now-3600000).toISOString(),practice};
  return seriesItems(entry).reduce((entry,item)=>setPhoto(entry,{seriesId:item.series.id,capturedAt:now-60000,jpeg,liked:false}),entry);
}
const diary = (entries: DiaryEntry[]): Diary => ({version:1,entries});

test('finishing protects only the best series and never restores a removed like on reopening', () => {
  const entry=training('a'), before=diary([entry]);
  const after=diary([{...entry,practice:completePractice(entry.practice,new Date(now).toISOString())}]);
  const saved=finalizeGallery(before,after,DEFAULT_PREFERENCES);
  const items=seriesItems(saved.entries[0]);
  assert.equal(isDiary(saved),true);
  assert.deepEqual(items.map(item=>item.photo?.liked),[false,true]);
  assert.equal(bestSeries(saved.entries[0])?.series.id,items[1].series.id);
  const unliked=togglePhotoLike(saved,'a',items[1].series.id);
  assert.equal(finalizeGallery(unliked,unliked,DEFAULT_PREFERENCES),unliked);
  assert.equal(galleryItems(unliked.entries,'liked').length,0);
  assert.equal(galleryItems(unliked.entries,'all').length,2);
  assert.equal(galleryItems(unliked.entries,'best').length,1);
});
test('independent gallery and best-photo controls preserve manual choices', () => {
  const entry=training('a'), before=diary([entry]);
  const manual=togglePhotoLike(before,'a',entry.galleryPhotos![0].seriesId);
  const after=diary([{...manual.entries[0],practice:completePractice(entry.practice,new Date(now).toISOString())}]);
  for(const p of [{...DEFAULT_PREFERENCES,galleryAutoLike:false},{...DEFAULT_PREFERENCES,galleryEnabled:false}]) {
    const saved=finalizeGallery(manual,after,p);
    assert.deepEqual(saved.entries[0].galleryPhotos?.map(photo=>photo.liked),[true,false]);
  }
});
test('seven-day expiry and manual cleanup preserve shots, protected photos and active sessions', () => {
  const entry=training('a',[8,9],true);
  const protectedDiary=togglePhotoLike(diary([entry]),'a',entry.galleryPhotos![1].seriesId);
  const old=protectedDiary.entries[0];
  const practice=old.practice;
  assert.equal(cleanGallery(protectedDiary,now+PHOTO_TTL_MS-1),protectedDiary);
  const cleaned=cleanGallery(protectedDiary,now+PHOTO_TTL_MS);
  assert.equal(cleaned.entries[0].practice,practice);
  assert.deepEqual(cleaned.entries[0].galleryPhotos, [old.galleryPhotos![1]]);
  const active=training('active',[7]);
  const mixed=diary([old,active]);
  assert.equal(cleanGallery(mixed,now+PHOTO_TTL_MS*2).entries[1],active);
  const manual=cleanGallery(mixed,now,true);
  assert.equal(manual.entries[1].galleryPhotos?.length,0);
  assert.equal(manual.entries[1].practice,active.practice);
  assert.equal(galleryStorage(manual.entries).liked,1);
});
test('series standing compares ordinary and X targets but not small tens, distances or arrow counts', () => {
  const a=training('a',[9],true), b=training('b',[10],true), c=training('c',[10],true), d=training('d',[9],true);
  b.practice.rounds[0].series[0].conditions={...b.practice.rounds[0].series[0].conditions,targetProfileId:'wa-indoor-full-x-v1'};
  c.practice.rounds[0].series[0].conditions={...c.practice.rounds[0].series[0].conditions,targetProfileId:'wa-indoor-inner-v1'};
  assert.deepEqual(seriesStanding(seriesItems(a)[0],[a,b,c,d]),{rank:2,total:3,gap:3});
});
test('photos are validated against existing series and orphaned photos are removed after series deletion', () => {
  const entry=training('a');
  const first=entry.galleryPhotos![0];
  assert.equal(validSeriesPhotos([first],new Set([first.seriesId])),true);
  assert.equal(validSeriesPhotos([first,first],new Set([first.seriesId])),false);
  assert.equal(validSeriesPhotos([{...first,jpeg:'data:image/svg+xml,<svg/>'}],new Set([first.seriesId])),false);
  assert.equal(isDiary(diary([{...entry,galleryPhotos:[{...first,seriesId:999}]}])),false);
  const next=diary([{...entry,practice:{...entry.practice,rounds:entry.practice.rounds.map(round=>({...round,series:round.series.filter(series=>series.id!==first.seriesId)}))}}]);
  const saved=finalizeGallery(diary([entry]),next,DEFAULT_PREFERENCES);
  assert.equal(saved.entries[0].galleryPhotos?.length,1);
});
test('backup round trip preserves gallery photos, likes and all three settings beyond 12 MB', async () => {
  const entries=Array.from({length:24},(_,i)=>{
    const entry=training('archive-'+i,[8],true);
    // Synthetic JPEG container bytes for the archive envelope, not a detector input.
    const binary=Buffer.concat([Buffer.from([255,216,255]),randomBytes(580000),Buffer.from([255,217])]);
    return {...entry,galleryBestEvaluated:true as const,galleryPhotos:[{...entry.galleryPhotos![0],liked:i===0,jpeg:'data:image/jpeg;base64,'+binary.toString('base64')}]};
  });
  const records=Object.fromEntries(DATA_KEYS.map(key=>[key,null])) as Record<string,string|null>;
  records[DATA_KEYS[0]]=JSON.stringify(diary(entries));
  records['app.fableshot.training-preferences.v1']=JSON.stringify({version:1,preferences:{...DEFAULT_PREFERENCES,galleryEnabled:false,galleryAutoLike:false,galleryAutoDelete:false}});
  const bytes=await createWebArchive(records,'gallery-test');
  assert.ok(bytes.length>12*1024*1024);
  const restored=await inspectWebArchive(bytes);
  assert.deepEqual(restored.records,records);
});

test('saved photo geometry accepts legacy and calibrated rasters but rejects a crop outside the rotated raster', () => {
  const shotPhoto = training('projection').galleryPhotos![0];
  const seriesIds = new Set([shotPhoto.seriesId]);
  const geometry = { width: 40, height: 30, orientation: 90 as const, crop: { x: 2, y: 1, width: 28, height: 39 },
    originalToPaper: [1,0,0,0,1,0,0,0,1] as const };
  assert.equal(validSeriesPhotos([shotPhoto], seriesIds), true);
  assert.equal(validSeriesPhotos([{...shotPhoto, geometry}], seriesIds), true);
  assert.equal(validSeriesPhotos([{...shotPhoto, geometry:{...geometry,crop:{...geometry.crop,width:29}}}], seriesIds), false);
});
