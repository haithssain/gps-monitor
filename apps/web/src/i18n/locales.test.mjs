import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const localeMap = JSON.parse(await readFile(new URL('./locales.json', import.meta.url), 'utf8'));

test('all supported locales provide the same dashboard messages', async () => {
  assert.deepEqual(Object.keys(localeMap).sort(), ['ar', 'de', 'en', 'fr', 'zh']);

  const dictionaries = await Promise.all(
    Object.values(localeMap).map(async (locale) =>
      JSON.parse(await readFile(new URL(locale.messages, import.meta.url), 'utf8')),
    ),
  );
  const expectedKeys = Object.keys(dictionaries[0]).sort();

  for (const dictionary of dictionaries) {
    assert.deepEqual(Object.keys(dictionary).sort(), expectedKeys);
    assert.ok(Object.values(dictionary).every((message) => typeof message === 'string' && message.length > 0));
  }
});

test('Arabic locale is configured right-to-left', () => {
  assert.equal(localeMap.ar.direction, 'rtl');
});
