import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releasePushMessage, sendReleasePush } from '../scripts/send-release-push.mjs';

const expected = { tag: 'v0.30.30', code: '74', commit: 'a'.repeat(40), releaseId: '77' };
const published = { id: 77, tag_name: expected.tag, target_commitish: expected.commit, draft: false, prerelease: false,
  assets: [{ name: 'FableShot-android-74.apk', state: 'uploaded', size: 100,
    browser_download_url: 'https://github.com/ovepfunkep/FableShot/releases/download/v0.30.30/FableShot-android-74.apk' }],
};
const env = { FCM_PROJECT_ID: 'fableshot-test', FCM_ACCESS_TOKEN: 'fixture-access', GH_TOKEN: 'fixture-github',
  RELEASE_ID: expected.releaseId, RELEASE_TAG: expected.tag, RELEASE_CODE: expected.code, GITHUB_SHA: expected.commit };

test('only the matching stable release can produce an Android update notification', () => {
  const { message } = releasePushMessage(published, expected);
  assert.equal(message.topic, 'fableshot_stable_updates');
  assert.deepEqual(message.data, { type: 'release', version: '0.30.30', versionCode: '74', title: 'В этот раз без креатива', body: 'Доступно обновление!' });
  for (const change of [{ draft: true }, { prerelease: true }, { id: 78 }, { tag_name: 'v0.30.31' }, { assets: [] },
    { target_commitish: 'b'.repeat(40) }, { assets: [{ ...published.assets[0], browser_download_url: 'https://example.com/app.apk' }] }]) {
    assert.throws(() => releasePushMessage({ ...published, ...change }, expected), /does not match/);
  }
});

test('the release selects its fixed title and only the first supports background display on the previous app', () => {
  for (const [code, title] of [
    ['76', 'Не GTA 6, но тоже неплохо'], ['77', 'Не GTA 6, но тоже неплохо'],
    ['78', 'Не GTA 6, но тоже неплохо'], ['79', 'Как летающая тесла, только круче'],
    ['80', 'Папа, я в шторке!'], ['81', 'В этот раз без креатива'],
    ['82', 'Кодекс, скажи им, что всё работает'],
    ['83', 'Золотая лихорадка приди'], ['84', 'Тестировщикам +10 к точности'],
    ['85', 'ВОЛЬНЫЕ ВПЕРЕД!!!'],
  ]) {
    const tag = `v0.30.${Number(code) - 44}`;
    const name = `FableShot-android-${code}.apk`;
    const release = { ...published, tag_name: tag, assets: [{ ...published.assets[0], name,
      browser_download_url: `https://github.com/ovepfunkep/FableShot/releases/download/${tag}/${name}` }] };
    const { message } = releasePushMessage(release, { ...expected, code, tag });
    assert.equal(message.data.title, title);
    assert.equal(message.data.body, 'Доступно обновление!');
    assert.deepEqual(message.notification, code === '76' ? { title, body: message.data.body } : undefined);
  }
});

test('releases 0.30.46 through 0.31.0 use the chosen notifications and later codes retain the default', () => {
  for (const [code, tag, title, body] of [
    ['90', 'v0.30.46', 'Мы научились видеть дырки', 'Родители гордятся. Vision обновлён.'],
    ['91', 'v0.30.47', 'Стрела сейчас с нами в одной комнате?', 'Обнови FableShot. Нам нужно убедиться.'],
    ['92', 'v0.30.48', 'отвернись я обновляюсь', 'Всё. Можно смотреть.'],
    ['93', 'v0.30.49', '01001000 01101001', 'Для расшифровки обновите приложение.'],
    ['94', 'v0.30.50', 'Последний перед СФО', 'Главное букву не перепутать. FableShot обновлён'],
    ['95', 'v0.30.51', 'Вот теперь точно последний', 'Лимиты на гпт закончились 😭. FableShot обновлён.'],
    ['96', 'v0.30.52', 'Выиграть Бадрянова.. Выиграть Бадрянова', 'Ой, простите. FableShot обновлён.'],
    ['97', 'v0.30.53', 'А я хотел сегодня на корпоратив 😡', 'Ладно. Тогда тестируем турниры. FableShot обновлён.'],
    ['98', 'v0.30.54', 'С Новым 2027 годом!!!', 'FableShot продолжает развиваться для вас ❤️'],
    ['99', 'v0.30.55', 'Доступно обновление!', 'Простите, что так часто 😅'],
    ['100', 'v0.31.0', 'Заходит как-то Русский, Немец и Американец в бар..', 'Это чтобы вы не выключали уведомления. FableShot обновлён'],
    ['101', 'v0.31.1', 'В этот раз без креатива', 'Доступно обновление!'],
  ]) {
    const name = `FableShot-android-${code}.apk`;
    const release = { ...published, tag_name: tag, assets: [{ ...published.assets[0], name,
      browser_download_url: `https://github.com/ovepfunkep/FableShot/releases/download/${tag}/${name}` }] };
    const { message } = releasePushMessage(release, { ...expected, code, tag });
    assert.deepEqual(message.data, { type: 'release', version: tag.slice(1), versionCode: code, title, body });
    assert.equal(message.notification, undefined);
  }
});

test('release notification sends exactly once after verification and reports refusals', async () => {
  const calls: string[] = [];
  const request = async (url: string, options: RequestInit) => {
    calls.push(url);
    if (calls.length === 1) return Response.json(published);
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(String(options.body)), releasePushMessage(published, expected));
    return Response.json({ name: 'projects/fableshot-test/messages/1' });
  };
  assert.equal(await sendReleasePush(env, request), expected.tag);
  assert.equal(calls.length, 2);
  assert.equal(calls.at(-1), 'https://fcm.googleapis.com/v1/projects/fableshot-test/messages:send');
  await assert.rejects(sendReleasePush(env, async url => url.includes('api.github.com')
    ? Response.json(published) : new Response(null, { status: 403 })), /HTTP 403/);
  await assert.rejects(sendReleasePush(env, async url => {
    assert.ok(url.includes('api.github.com'));
    return Response.json({ ...published, draft: true });
  }), /does not match/);
});
