import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../js/user_preferences.js', import.meta.url), 'utf8').replace(/^import .*;\r?$/gm, '');

function createPreferencesPage() {
  const dataLoad = Promise.withResolvers();
  const localeLoad = Promise.withResolvers();
  const localeStarted = Promise.withResolvers();
  const preferences = { theme: 'system', useCustomLocale: true, customLocale: 'en' };
  const fields = new Map();
  const appliedThemes = [];
  let onLoad;
  let onDataChanged;

  function createField() {
    const field = {
      properties: {},
      options: [],
      prop(name, value) {
        if (arguments.length === 1) return this.properties[name];
        this.properties[name] = value;
        return this;
      },
      attr(name, value) {
        return this.prop(name, value);
      },
      val(value) {
        if (arguments.length === 0) return this.value;
        this.value = value;
        return this;
      },
      empty() {
        this.options = [];
        return this;
      },
      append(option) {
        this.options.push(option);
        return this;
      },
    };
    for (const method of [
      'button',
      'hide',
      'controlgroup',
      'removeAttr',
      'closest',
      'addClass',
      'removeClass',
      'uniform',
      'each',
      'off',
      'on',
      'click',
      'change',
      'keydown',
      'bind',
      'text',
    ]) {
      field[method] = () => field;
    }
    return field;
  }

  function $(selector) {
    if (typeof selector === 'string' && selector.startsWith('<')) return createField();
    if (!fields.has(selector)) fields.set(selector, createField());
    return fields.get(selector);
  }
  $.uniform = { update() {} };

  runInNewContext(script, {
    $,
    chrome: { i18n: { getMessage() {} } },
    document: {},
    window: {
      addEventListener(event, callback) {
        assert.equal(event, 'load');
        onLoad = callback;
      },
    },
    startData(callback) {
      onDataChanged = callback;
      return dataLoad.promise;
    },
    customI18n() {
      localeStarted.resolve();
      return localeLoad.promise;
    },
    applyTheme: (theme) => appliedThemes.push(theme),
    isChristmasPeriod: () => false,
    localizePage() {},
    setPageCooserEvents() {},
  });

  return {
    dataLoad,
    localeLoad,
    localeStarted,
    preferences,
    fields,
    appliedThemes,
    start: () => onLoad(),
    notify: () => onDataChanged({ data: {}, preferences }),
  };
}

for (const phase of ['data', 'locales']) {
  test(`storage changes while ${phase} load wait for the preferences page to be ready`, async () => {
    const page = createPreferencesPage();
    const startup = page.start();
    if (phase === 'locales') {
      page.dataLoad.resolve({ data: {}, preferences: page.preferences });
      await page.localeStarted.promise;
    }

    page.preferences.theme = 'dark';
    page.preferences.customLocale = 'de';
    assert.doesNotThrow(page.notify);
    assert.equal(page.fields.has('#customLocale'), false);

    page.dataLoad.resolve({ data: {}, preferences: page.preferences });
    page.localeLoad.resolve({
      existingLocales: [
        { code: 'en', name: 'English' },
        { code: 'de', name: 'German' },
      ],
    });
    await startup;

    const locale = page.fields.get('#customLocale');
    assert.equal(locale.options.length, 2);
    assert.equal(locale.options.find((option) => option.properties.selected).properties.value, 'de');
    assert.equal(page.fields.get('#theme').value, 'dark');
    assert.equal(page.appliedThemes.at(-1), 'dark');

    page.preferences.theme = 'light';
    page.preferences.customLocale = 'en';
    assert.doesNotThrow(page.notify);
    assert.equal(locale.options.length, 2);
    assert.equal(locale.options.find((option) => option.properties.selected).properties.value, 'en');
    assert.equal(page.fields.get('#theme').value, 'light');
    assert.equal(page.appliedThemes.at(-1), 'light');
  });
}
