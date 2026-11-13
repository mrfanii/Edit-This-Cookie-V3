import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../js/user_preferences.js', import.meta.url), 'utf8').replace(/^import .*;\r?$/gm, '');

function createPreferencesPage(savedPreferences = {}) {
  const dataLoad = Promise.withResolvers();
  const localeLoad = Promise.withResolvers();
  const localeStarted = Promise.withResolvers();
  const preferences = {
    theme: 'system',
    useCustomLocale: true,
    customLocale: 'en',
    useMaxCookieAge: false,
    maxCookieAge: 1,
    maxCookieAgeType: 2592000,
    ...savedPreferences,
  };
  let cookieReads = 0;
  const fields = new Map();
  const appliedThemes = [];
  const document = { activeElement: null };
  let onLoad;
  let onDataChanged;

  function createField() {
    const field = {
      properties: {},
      options: [],
      handlers: new Map(),
      visible: true,
      prop(name, value) {
        if (arguments.length === 1) return this.properties[name];
        this.properties[name] = value;
        if (name === 'checked' && value && this.radioValue !== undefined) {
          $("input:radio[name='radioMaxDate']:checked").val(this.radioValue);
        }
        return this;
      },
      on(events, callback) {
        for (const event of events.split(' ')) this.handlers.set(event, callback);
        return this;
      },
      trigger(event) {
        this.handlers.get(event)?.call(this, { type: event });
        return this;
      },
      hide() {
        this.visible = false;
        return this;
      },
      toggle(visible) {
        this.visible = visible;
        return this;
      },
      fadeIn(callback) {
        this.visible = true;
        callback?.();
        return this;
      },
      fadeOut(callback) {
        this.visible = false;
        callback?.();
        return this;
      },
      attr(name, value) {
        return this.prop(name, value);
      },
      val(value) {
        if (arguments.length === 0) return this.value;
        this.value = value;
        this.valueWrites = (this.valueWrites ?? 0) + 1;
        for (const option of this.options) option.properties.selected = option.properties.value === value;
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
    for (const method of ['button', 'controlgroup', 'removeAttr', 'closest', 'addClass', 'removeClass', 'uniform', 'each', 'off', 'text']) {
      field[method] = () => field;
    }
    for (const event of ['click', 'change', 'keydown']) {
      field[event] = (callback) => field.on(event, callback);
    }
    field.bind = field.on;
    return field;
  }

  function $(selector) {
    if (typeof selector === 'string' && selector.startsWith('<')) return createField();
    if (typeof selector === 'string') selector = selector.replace(/:(hidden|visible)$/, '');
    if (!fields.has(selector)) fields.set(selector, createField());
    const radioValue = typeof selector === 'string' && selector.match(/^input:radio\[value='([^']+)'\]$/);
    if (radioValue) fields.get(selector).radioValue = radioValue[1];
    return fields.get(selector);
  }
  $.uniform = { update() {} };

  runInNewContext(script, {
    $,
    chrome: { i18n: { getMessage() {} } },
    document,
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
    getAllCookies(details, callback) {
      cookieReads++;
      callback([]);
    },
  });

  return {
    dataLoad,
    localeLoad,
    localeStarted,
    preferences,
    fields,
    appliedThemes,
    document,
    start: () => onLoad(),
    notify: (changedPreferences = Object.keys(preferences), changedData = []) => onDataChanged({ data: {}, preferences, changedPreferences, changedData }),
    get cookieReads() {
      return cookieReads;
    },
  };
}

async function loadPreferencesPage(savedPreferences) {
  const page = createPreferencesPage(savedPreferences);
  const startup = page.start();
  page.dataLoad.resolve({ data: { nCookiesShortened: 0 }, preferences: page.preferences });
  page.localeLoad.resolve({ existingLocales: [] });
  await startup;
  return page;
}

test('background statistics and unrelated preference changes preserve an unfinished maximum age edit', async () => {
  const page = await loadPreferencesPage({ useMaxCookieAge: true });
  const amount = page.fields.get('#maxDate');
  const unit = page.fields.get("input:radio[name='radioMaxDate']:checked");
  amount.val('25').trigger('input');
  unit.val('3600');
  page.fields.get('#maxDateType').trigger('change');
  const writes = amount.valueWrites;

  page.notify([], ['nCookiesChanged']);
  page.preferences.theme = 'dark';
  page.notify(['theme']);
  assert.equal(amount.value, '25');
  assert.equal(amount.valueWrites, writes);
  assert.equal(unit.value, '3600');
  assert.equal(page.fields.get('#saveMaxDateButton').visible, true);
  assert.equal(page.fields.get('#theme').value, 'dark');
});

test('background updates do not undo enabling maximum age before Save', async () => {
  const page = await loadPreferencesPage();
  const enabled = page.fields.get('#useMaxDate');
  enabled.prop('checked', true).trigger('click');
  page.notify([], ['nPopupClicked']);
  page.preferences.showAlerts = true;
  page.notify(['showAlerts']);
  assert.equal(enabled.prop('checked'), true);
  assert.equal(page.fields.get('#maxDate').prop('disabled'), false);
  assert.equal(page.fields.get('#saveMaxDateButton').visible, true);
  assert.equal(page.fields.get('#showAlerts').prop('checked'), true);
});

test('external maximum age changes update an idle form but preserve a focused input and local drafts', async () => {
  const page = await loadPreferencesPage({ useMaxCookieAge: true });
  const amount = page.fields.get('#maxDate');
  page.preferences.maxCookieAge = 3;
  page.notify(['maxCookieAge']);
  assert.equal(amount.value, 3);
  assert.equal(page.fields.get('#saveMaxDateButton').visible, false);

  page.document.activeElement = { id: 'maxDate' };
  const writes = amount.valueWrites;
  page.preferences.maxCookieAge = 4;
  page.notify(['maxCookieAge']);
  assert.equal(amount.value, 3);
  assert.equal(amount.valueWrites, writes);

  amount.val('7').trigger('input');
  page.document.activeElement = null;
  page.preferences.maxCookieAge = 5;
  page.notify(['maxCookieAge']);
  assert.equal(amount.value, '7');
  assert.equal(page.fields.get('#saveMaxDateButton').visible, true);
});

test('unrelated preference changes do not rebuild the language select', async () => {
  const page = await loadPreferencesPage();
  const options = page.fields.get('#customLocale').options;
  page.preferences.showAlerts = true;
  page.notify(['showAlerts']);
  assert.equal(page.fields.get('#customLocale').options, options);
});

test('maximum age Save stays hidden while disabled, including container clicks and field events', async () => {
  const page = await loadPreferencesPage();
  const save = page.fields.get('#saveMaxDateButton');
  page.fields.get('#maxDateType').trigger('click').trigger('change');
  page.fields.get('#maxDate').val('2').trigger('input').trigger('change').trigger('blur').trigger('keyup');
  assert.equal(save.visible, false);
  save.trigger('click');
  assert.equal(page.cookieReads, 0);
});

test('maximum age Save requires an actual change and hides when the saved value is restored', async () => {
  const page = await loadPreferencesPage({ useMaxCookieAge: true });
  const save = page.fields.get('#saveMaxDateButton');
  const amount = page.fields.get('#maxDate');
  const units = page.fields.get('#maxDateType');
  const selectedUnit = page.fields.get("input:radio[name='radioMaxDate']:checked");
  units.trigger('click').trigger('change');
  amount.trigger('keyup').trigger('blur').trigger('input');
  assert.equal(save.visible, false);

  amount.val('2').trigger('input');
  assert.equal(save.visible, true);
  amount.val('1').trigger('input');
  assert.equal(save.visible, false);

  selectedUnit.val('3600');
  units.trigger('change');
  assert.equal(save.visible, true);
  selectedUnit.val(String(page.preferences.maxCookieAgeType));
  units.trigger('change');
  assert.equal(save.visible, false);
});

test('disabling maximum age hides Save and enabling it still allows activation to be saved', async () => {
  const page = await loadPreferencesPage({ useMaxCookieAge: true });
  const save = page.fields.get('#saveMaxDateButton');
  const enabled = page.fields.get('#useMaxDate');
  page.fields.get('#maxDate').val('2').trigger('input');
  assert.equal(save.visible, true);

  enabled.prop('checked', false).trigger('click');
  assert.equal(save.visible, false);
  assert.equal(page.preferences.useMaxCookieAge, false);
  page.fields.get('#maxDateType').trigger('click');
  assert.equal(save.visible, false);

  enabled.prop('checked', true).trigger('click');
  assert.equal(save.visible, true);
  save.trigger('click');
  assert.equal(page.preferences.useMaxCookieAge, true);
  assert.equal(page.preferences.maxCookieAge, 2);
  assert.equal(page.cookieReads, 1);
  assert.equal(save.visible, false);
});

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
