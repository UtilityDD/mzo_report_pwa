/**
 * MZO upload handoff: pass a file from the Upload Center (upload.html) to an existing
 * uploader page (NSC, Stock, Defective Meter) without re-picking it.
 *
 * The Upload Center stores the File in IndexedDB and opens the uploader with ?handoff=1.
 * The uploader calls MzoUploadHandoff.take(sourceKey), fills its own file input, and the
 * user taps that page's own Upload button. Publishing code is unchanged.
 *
 * Also keeps the connected-folder handle for folder mode.
 */
(function (root) {
  'use strict';

  const DB_NAME = 'mzo_upload';
  const DB_VERSION = 1;
  const STORE_HANDOFF = 'handoff';
  const STORE_FOLDER = 'folder';
  const MAX_AGE_MS = 30 * 60 * 1000;

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!root.indexedDB) return reject(new Error('This browser cannot store files for upload.'));
      const req = root.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_HANDOFF)) db.createObjectStore(STORE_HANDOFF);
        if (!db.objectStoreNames.contains(STORE_FOLDER)) db.createObjectStore(STORE_FOLDER);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function run(storeName, mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let result;
        const req = fn(store);
        if (req) req.onsuccess = function () { result = req.result; };
        tx.oncomplete = function () { db.close(); resolve(result); };
        tx.onerror = function () { db.close(); reject(tx.error); };
        tx.onabort = function () { db.close(); reject(tx.error); };
      });
    });
  }

  /** Store a file for one uploader. Replaces any earlier handoff for the same report. */
  function put(sourceKey, file, extra) {
    const record = Object.assign({}, extra || {}, {
      sourceKey: sourceKey,
      file: file,
      name: file.name,
      at: Date.now()
    });
    return run(STORE_HANDOFF, 'readwrite', function (s) { return s.put(record, sourceKey); });
  }

  /** Read and remove the handoff for one uploader. Null if none or older than 30 minutes. */
  function take(sourceKey) {
    return run(STORE_HANDOFF, 'readwrite', function (s) { return s.get(sourceKey); })
      .then(function (record) {
        return run(STORE_HANDOFF, 'readwrite', function (s) { return s.delete(sourceKey); })
          .then(function () {
            if (!record || !record.file) return null;
            if (Date.now() - (record.at || 0) > MAX_AGE_MS) return null;
            return record;
          });
      })
      .catch(function () { return null; });
  }

  /** True when this page was opened from the Upload Center. */
  function requested() {
    try { return new URLSearchParams(root.location.search).get('handoff') === '1'; }
    catch (e) { return false; }
  }

  /** Put a File into an <input type="file"> and fire its change event. */
  function fillInput(input, file) {
    if (!input || !file || typeof root.DataTransfer !== 'function') return false;
    try {
      const dt = new root.DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return input.files && input.files.length === 1;
    } catch (e) {
      return false;
    }
  }

  function saveFolder(handle) {
    return run(STORE_FOLDER, 'readwrite', function (s) { return s.put(handle, 'dir'); });
  }

  function loadFolder() {
    return run(STORE_FOLDER, 'readonly', function (s) { return s.get('dir'); }).catch(function () { return null; });
  }

  function forgetFolder() {
    return run(STORE_FOLDER, 'readwrite', function (s) { return s.delete('dir'); });
  }

  root.MzoUploadHandoff = {
    put: put,
    take: take,
    requested: requested,
    fillInput: fillInput,
    saveFolder: saveFolder,
    loadFolder: loadFolder,
    forgetFolder: forgetFolder
  };
})(typeof window !== 'undefined' ? window : this);
