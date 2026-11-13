import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { startData } from '../js/data.js';

const flush = () => new Promise(setImmediate);

function createStorage(initial = {}) {
  const values = structuredClone(initial);
  const listeners = [];
  const writes = [];
  const emit = async (changes, area = 'local') => {
    await Promise.all(listeners.map((listener) => listener(changes, area)));
  };
  const local = {
    async get(keys) {
      const result = {};
      for (const key of typeof keys === 'string' ? [keys] : keys) {
        if (Object.hasOwn(values, key)) result[key] = structuredClone(values[key]);
      }
      return result;
    },
    set(update) {
      const completion = Promise.withResolvers();
      writes.push({ update: structuredClone(update), completion });
      return completion.promise;
    },
  };
  globalThis.chrome = { storage: { local, onChanged: { addListener: (listener) => listeners.push(listener) } } };
  return {
    values,
    writes,
    emit,
    local,
    async commit(index, notify = true) {
      const { update, completion } = writes[index];
      const changes = {};
      for (const [key, value] of Object.entries(update)) {
        changes[key] = { oldValue: values[key], newValue: value };
        values[key] = structuredClone(value);
      }
      if (notify) await emit(changes);
      completion.resolve();
      await flush();
      return changes;
    },
    async external(update) {
      const changes = {};
      for (const [key, value] of Object.entries(update)) {
        changes[key] = { oldValue: values[key], newValue: value };
        if (value === undefined) delete values[key];
        else values[key] = structuredClone(value);
      }
      await emit(changes);
    },
  };
}

afterEach(() => {
  delete globalThis.chrome;
});

test('rapid changes to the same preference persist the latest value without rolling back the UI', async () => {
  const storage = createStorage();
  const updates = [];
  const { preferences } = await startData((update) => updates.push(update));
  preferences.theme = 'dark';
  preferences.theme = 'light';
  await storage.commit(0);
  assert.equal(preferences.theme, 'light');
  assert.equal(storage.writes.length, 2);
  assert.deepEqual(storage.writes[1].update, { options_theme: 'light' });
  await storage.commit(1);
  assert.equal(storage.values.options_theme, 'light');
  assert.equal(updates.length, 0);
});

test('late notifications from earlier writes cannot restore an outdated preference', async () => {
  const storage = createStorage();
  const { preferences } = await startData();
  preferences.theme = 'dark';
  const oldChange = await storage.commit(0, false);
  preferences.theme = 'light';
  await storage.commit(1, false);
  await storage.emit(oldChange);
  assert.equal(preferences.theme, 'light');
  assert.equal(storage.writes.length, 2);
});

test('external changes update known fields once without writing them back to storage', async () => {
  const storage = createStorage();
  const updates = [];
  const { preferences, data } = await startData((update) => updates.push(update));
  await storage.external({ options_theme: 'dark', data_nCookiesChanged: 3 });
  assert.equal(preferences.theme, 'dark');
  assert.equal(data.nCookiesChanged, 3);
  assert.equal(storage.writes.length, 0);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].changedPreferences, ['theme']);
  assert.deepEqual(updates[0].changedData, ['nCookiesChanged']);
  await storage.external({ options_theme: 'dark', data_nCookiesChanged: 3, unrelated: true });
  assert.equal(updates.length, 1);
  await storage.external({ options_theme: undefined, options_removedSetting: undefined });
  assert.equal(preferences.theme, 'system');
  assert.equal(storage.writes.length, 0);
});

test('reassigning a mutated rules array still persists it', async () => {
  const storage = createStorage();
  const { data } = await startData();
  data.filters.push({ domain: 'example.com' });
  data.filters = data.filters;
  await storage.commit(0);
  assert.deepEqual(storage.values.data_filters, [{ domain: 'example.com' }]);
  assert.equal(storage.writes.length, 1);
});

test('an external storage read cannot overwrite a local edit made while the read was pending', async () => {
  const storage = createStorage();
  const { preferences } = await startData();
  const read = Promise.withResolvers();
  const originalGet = storage.local.get;
  storage.local.get = () => read.promise;
  const notification = storage.external({ options_theme: 'dark' });
  preferences.theme = 'light';
  read.resolve({ options_theme: 'dark' });
  await notification;
  assert.equal(preferences.theme, 'light');
  storage.local.get = originalGet;
  await storage.commit(0, false);
  assert.equal(storage.values.options_theme, 'light');
});

test('another page receives local edits without creating an echo write', async () => {
  const storage = createStorage();
  const first = await startData();
  const updates = [];
  const second = await startData((update) => updates.push(update));
  first.preferences.showAlerts = true;
  await storage.commit(0);
  assert.equal(second.preferences.showAlerts, true);
  assert.equal(storage.writes.length, 1);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].changedPreferences, ['showAlerts']);
});

test('an external update arriving during the final local write is reconciled after it finishes', async () => {
  const storage = createStorage();
  const { preferences } = await startData();
  preferences.theme = 'dark';
  // The local write has committed, but its completion callback has not run yet.
  storage.values.options_theme = 'dark';
  await storage.external({ options_theme: 'light' });
  storage.writes[0].completion.resolve();
  await flush();
  assert.equal(preferences.theme, 'light');
  assert.equal(storage.writes.length, 1);
});
