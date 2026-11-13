import { storage } from './common-utils.js';

if (!Object.prototype.watch) {
  Object.defineProperty(Object.prototype, 'watch', {
    enumerable: false,
    configurable: true,
    writable: false,
    value: function (prop, writeHandler, readHandler) {
      let oldVal = this[prop];
      let newVal = oldVal;
      const getter = function () {
        if (readHandler) readHandler.call(this, prop);
        return newVal;
      };
      const setter = function (val) {
        oldVal = newVal;
        return (newVal = writeHandler.call(this, prop, oldVal, val));
      };
      if (delete this[prop]) {
        Object.defineProperty(this, prop, {
          get: getter,
          set: setter,
          enumerable: true,
          configurable: true,
        });
      }
    },
  });
}

if (!Object.prototype.unwatch) {
  Object.defineProperty(Object.prototype, 'unwatch', {
    enumerable: false,
    configurable: true,
    writable: false,
    value: function (prop) {
      const val = this[prop];
      delete this[prop];
      this[prop] = val;
    },
  });
}
export async function startData(updateCallback) {
  const preferences_template = {
    showAlerts: {
      default_value: false,
    },
    showCommandsLabels: {
      default_value: false,
    },
    showDomain: {
      default_value: true,
    },
    showDomainBeforeName: {
      default_value: true,
    },
    showFlagAndDeleteAll: {
      default_value: false,
    },
    showContextMenu: {
      default_value: true,
    },
    refreshAfterSubmit: {
      default_value: false,
    },
    skipCacheRefresh: {
      default_value: true,
    },
    useMaxCookieAge: {
      default_value: false,
    },
    maxCookieAgeType: {
      default_value: -1,
    },
    maxCookieAge: {
      default_value: 1,
    },
    useCustomLocale: {
      default_value: false,
    },
    customLocale: {
      default_value: 'en',
    },
    theme: {
      default_value: 'system',
    },
    copyCookiesType: {
      default_value: 'json',
    },
    exportCookiesAction: {
      default_value: 'download',
    },
    showChristmasIcon: {
      default_value: true,
    },
    sortCookiesType: {
      default_value: 'domain_alpha',
    },
    showDevToolsPanel: {
      default_value: true,
    },
  };

  const data_template = {
    filters: {
      default_value: [],
    },
    readOnly: {
      default_value: [],
    },
    nCookiesCreated: {
      default_value: 0,
    },
    nCookiesChanged: {
      default_value: 0,
    },
    nCookiesDeleted: {
      default_value: 0,
    },
    nCookiesProtected: {
      default_value: 0,
    },
    nCookiesFlagged: {
      default_value: 0,
    },
    nCookiesShortened: {
      default_value: 0,
    },
    nPopupClicked: {
      default_value: 0,
    },
    nPanelClicked: {
      default_value: 0,
    },
    nCookiesImported: {
      default_value: 0,
    },
    nCookiesExported: {
      default_value: 0,
    },
    lastVersionRun: {
      default_value: undefined,
    },
  };

  const preferences_prefix = 'options_';
  const data_prefix = 'data_';
  const dataToSync = {};
  let isSyncDataToStorageLook = false;
  let applyingStorageChange = false;
  let dataReady = false;
  const localChanges = {};
  const storageReads = {};
  const preferences = {};
  const data = {};

  async function syncDataToStorage() {
    if (isSyncDataToStorageLook) return;
    isSyncDataToStorageLook = true;
    try {
      while (Object.keys(dataToSync).length > 0) {
        const key = Object.keys(dataToSync)[0];
        const change = dataToSync[key];
        await storage.set(key, change.value);
        // A newer edit may have arrived while this write was in flight.
        if (dataToSync[key] === change) {
          delete dataToSync[key];
          // Reconcile any external update whose notification arrived during this write.
          await refreshFromStorage([key]);
        }
      }
    } finally {
      isSyncDataToStorageLook = false;
    }
  }

  function queueChange(key, oldValue, newValue) {
    if (applyingStorageChange) return newValue;
    // Arrays can be mutated in place and reassigned to persist a rule change.
    if ((newValue === null || typeof newValue !== 'object') && Object.is(oldValue, newValue)) return newValue;
    const change = { value: newValue };
    dataToSync[key] = change;
    localChanges[key] = change;
    syncDataToStorage().catch((error) => console.warn('Could not save extension settings.', error));
    return newValue;
  }

  async function fetchData() {
    for (const key in preferences_template) {
      const default_value = preferences_template[key].default_value;
      preferences[key] = await storage.get(preferences_prefix + key, default_value);
      const onPreferenceChange = function (id, oldval, newval) {
        return queueChange(preferences_prefix + id, oldval, newval);
      };
      const onPreferenceRead = function (id) {
        preferences_template[id].used = true;
      };
      preferences.watch(key, onPreferenceChange, onPreferenceRead);
    }

    for (const key in data_template) {
      const default_value = data_template[key].default_value;
      data[key] = await storage.get(data_prefix + key, default_value);
      const onDataChange = function (id, oldval, newval) {
        return queueChange(data_prefix + id, oldval, newval);
      };
      const onDataRead = function (id) {
        data_template[id].used = true;
      };
      data.watch(key, onDataChange, onDataRead);
    }
  }

  async function refreshFromStorage(keys) {
    const fields = [];
    for (const key of keys) {
      const isPreference = key.startsWith(preferences_prefix);
      if (!isPreference && !key.startsWith(data_prefix)) continue;
      const name = key.substring(isPreference ? preferences_prefix.length : data_prefix.length);
      const template = isPreference ? preferences_template : data_template;
      if (!Object.hasOwn(template, name) || Object.hasOwn(dataToSync, key)) continue;
      const read = {};
      storageReads[key] = read;
      fields.push({ key, name, isPreference, template, read, localChange: localChanges[key] });
    }
    if (fields.length === 0) return;

    try {
      // Notifications can arrive late: read the current stored values instead of replaying old ones.
      const values = await chrome.storage.local.get(fields.map(({ key }) => key));
      const changedPreferences = [];
      const changedData = [];
      applyingStorageChange = true;
      try {
        for (const { key, name, isPreference, template, read, localChange } of fields) {
          if (storageReads[key] !== read || localChanges[key] !== localChange || Object.hasOwn(dataToSync, key)) continue;
          const target = isPreference ? preferences : data;
          const value = values[key] !== undefined ? values[key] : template[name].default_value;
          if (JSON.stringify(target[name]) === JSON.stringify(value)) continue;
          target[name] = value;
          (isPreference ? changedPreferences : changedData).push(name);
        }
      } finally {
        applyingStorageChange = false;
      }
      if (dataReady && (changedPreferences.length || changedData.length) && updateCallback) {
        updateCallback({ data, preferences, changedPreferences, changedData });
      }
    } catch (error) {
      console.warn('Could not refresh extension settings.', error);
    }
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local') return refreshFromStorage(Object.keys(changes));
  });

  await fetchData();
  await syncDataToStorage();
  dataReady = true;

  return { data, preferences };
}
