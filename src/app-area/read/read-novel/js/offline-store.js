/* Offline chapter storage for the read-novel tool.
 *
 * Chapters are stored in the browser's IndexedDB, keyed by chapter URL.
 * Each record is tagged source: 'auto' (rolling-window auto-save, pruned
 * aggressively) or 'downloaded' (explicit download-ahead, only removed by
 * Clear downloads). Nothing is stored on the server.
 *
 * The pure helpers (walkChain, selectPruneUrls, mergeRecord, summarize,
 * findPrevInRecords) take plain data so they can be unit-tested in Node;
 * the IndexedDB glue below them is intentionally thin.
 */
(function (global) {
    'use strict';

    var DB_NAME = 'read-novel-offline';
    // Version 2 so a database accidentally created empty by a service-worker
    // cache check still gets its object store created on upgrade.
    var DB_VERSION = 2;
    var STORE_NAME = 'chapters';

    /* #region  Pure logic (unit-testable, no IndexedDB) */

    /**
     * Follows nextPageLink from startUrl through a Map of url -> record.
     * Stops at count, a missing chapter, or a loop.
     */
    function walkChain(chapterMap, startUrl, count) {
        var chapters = [];
        var seen = {};
        var currentUrl = startUrl;
        while (currentUrl && chapters.length < count && !seen[currentUrl]) {
            var chapter = chapterMap.get(currentUrl);
            if (!chapter) {
                break;
            }
            seen[currentUrl] = true;
            chapters.push(chapter);
            currentUrl = chapter.nextPageLink;
        }
        return chapters;
    }

    /** Unique, non-empty URL list for the rolling window keep-set. */
    function computeWindowKeepUrls(prevUrl, currentUrls, nextUrls) {
        var keep = [];
        var seen = {};
        [prevUrl].concat(currentUrls || [], nextUrls || []).forEach(function (url) {
            if (url && !seen[url]) {
                seen[url] = true;
                keep.push(url);
            }
        });
        return keep;
    }

    /**
     * URLs to delete when pruning the auto-save rolling window: only 'auto'
     * records of this series that fall outside the keep-set. 'downloaded'
     * records and other series are never pruned here.
     */
    function selectPruneUrls(records, seriesKey, keepUrls) {
        var keep = {};
        (keepUrls || []).forEach(function (url) { keep[url] = true; });
        return (records || [])
            .filter(function (record) {
                return record.source === 'auto'
                    && record.seriesKey === seriesKey
                    && !keep[record.url];
            })
            .map(function (record) { return record.url; });
    }

    /**
     * Merges an incoming chapter into an existing record. An explicit
     * download is never downgraded back to 'auto' by the rolling window;
     * saving an auto chapter as 'downloaded' upgrades it.
     */
    function mergeRecord(existing, incoming) {
        var merged = Object.assign({}, existing || {}, incoming);
        if (existing && existing.source === 'downloaded' && incoming.source === 'auto') {
            merged.source = 'downloaded';
        }
        if (existing && existing.seriesKey && !incoming.seriesKey) {
            merged.seriesKey = existing.seriesKey;
        }
        return merged;
    }

    /** Finds the stored chapter whose nextPageLink points at firstUrl. */
    function findPrevInRecords(records, firstUrl, seriesKey) {
        var matches = (records || []).filter(function (record) {
            return record.nextPageLink === firstUrl && record.url !== firstUrl;
        });
        if (seriesKey) {
            var sameSeries = matches.filter(function (record) {
                return record.seriesKey === seriesKey;
            });
            if (sameSeries.length > 0) {
                return sameSeries[0];
            }
        }
        return matches.length > 0 ? matches[0] : null;
    }

    function estimateBytes(chapter) {
        try {
            return JSON.stringify(chapter).length;
        } catch (error) {
            return 0;
        }
    }

    function summarize(records) {
        var summary = {
            downloadedCount: 0,
            downloadedBytes: 0,
            autoCount: 0,
            autoBytes: 0,
            totalCount: 0,
            totalBytes: 0
        };
        (records || []).forEach(function (record) {
            var bytes = record.approxBytes || estimateBytes(record);
            summary.totalCount += 1;
            summary.totalBytes += bytes;
            if (record.source === 'downloaded') {
                summary.downloadedCount += 1;
                summary.downloadedBytes += bytes;
            } else {
                summary.autoCount += 1;
                summary.autoBytes += bytes;
            }
        });
        return summary;
    }
    /* #endregion */

    /* #region  IndexedDB glue */
    var dbPromise = null;

    function isSupported() {
        return typeof indexedDB !== 'undefined';
    }

    function openDb() {
        if (!isSupported()) {
            return Promise.reject(new Error('IndexedDB is not supported in this browser'));
        }
        if (!dbPromise) {
            dbPromise = new Promise(function (resolve, reject) {
                var request = indexedDB.open(DB_NAME, DB_VERSION);
                request.onupgradeneeded = function () {
                    var db = request.result;
                    if (!db.objectStoreNames.contains(STORE_NAME)) {
                        db.createObjectStore(STORE_NAME, { keyPath: 'url' });
                    }
                };
                request.onsuccess = function () { resolve(request.result); };
                request.onerror = function () { reject(request.error); };
            });
        }
        return dbPromise;
    }

    function runTransaction(mode, work) {
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var transaction = db.transaction(STORE_NAME, mode);
                var store = transaction.objectStore(STORE_NAME);
                var result;
                transaction.oncomplete = function () { resolve(result); };
                transaction.onerror = function () { reject(transaction.error); };
                transaction.onabort = function () { reject(transaction.error); };
                work(store, function (value) { result = value; });
            });
        });
    }

    function requestToPromise(request, done) {
        request.onsuccess = function () { done(request.result); };
        request.onerror = function () { done(undefined); };
    }

    function getAllChapters() {
        return runTransaction('readonly', function (store, done) {
            requestToPromise(store.getAll(), function (records) {
                done(records || []);
            });
        });
    }

    function getChapter(url) {
        if (!url) {
            return Promise.resolve(null);
        }
        return runTransaction('readonly', function (store, done) {
            requestToPromise(store.get(url), function (record) {
                done(record || null);
            });
        });
    }

    function saveChapters(chapters, source, seriesKey) {
        var validChapters = (chapters || []).filter(function (chapter) {
            return chapter && chapter.url;
        });
        if (validChapters.length === 0) {
            return Promise.resolve([]);
        }
        return getAllChapters().then(function (records) {
            var existingByUrl = {};
            records.forEach(function (record) { existingByUrl[record.url] = record; });

            var saved = validChapters.map(function (chapter) {
                var incoming = {
                    url: chapter.url,
                    title: chapter.title || '',
                    alternativeTitles: chapter.alternativeTitles || '',
                    paragraphs: chapter.paragraphs || [],
                    nextPageLink: chapter.nextPageLink || '',
                    prevPageLink: chapter.prevPageLink || '',
                    seriesKey: seriesKey || (existingByUrl[chapter.url] || {}).seriesKey || '',
                    source: source,
                    savedAt: Date.now()
                };
                var merged = mergeRecord(existingByUrl[chapter.url], incoming);
                merged.approxBytes = estimateBytes(merged);
                return merged;
            });

            return runTransaction('readwrite', function (store, done) {
                saved.forEach(function (record) { store.put(record); });
                done(saved);
            });
        });
    }

    function getChain(startUrl, count) {
        return getAllChapters().then(function (records) {
            var chapterMap = new Map();
            records.forEach(function (record) { chapterMap.set(record.url, record); });
            return walkChain(chapterMap, startUrl, count);
        });
    }

    function findPrevChapter(firstUrl, seriesKey) {
        return getAllChapters().then(function (records) {
            return findPrevInRecords(records, firstUrl, seriesKey);
        });
    }

    function pruneAutoWindow(seriesKey, keepUrls) {
        return getAllChapters().then(function (records) {
            var pruneUrls = selectPruneUrls(records, seriesKey, keepUrls);
            if (pruneUrls.length === 0) {
                return pruneUrls;
            }
            return runTransaction('readwrite', function (store, done) {
                pruneUrls.forEach(function (url) { store.delete(url); });
                done(pruneUrls);
            });
        });
    }

    function deleteBySource(source) {
        return getAllChapters().then(function (records) {
            var urls = records
                .filter(function (record) { return record.source === source; })
                .map(function (record) { return record.url; });
            if (urls.length === 0) {
                return urls;
            }
            return runTransaction('readwrite', function (store, done) {
                urls.forEach(function (url) { store.delete(url); });
                done(urls);
            });
        });
    }

    function clearDownloads() {
        return deleteBySource('downloaded');
    }

    function clearAll() {
        return runTransaction('readwrite', function (store, done) {
            store.clear();
            done([]);
        });
    }

    function countAndSize() {
        return getAllChapters().then(summarize);
    }
    /* #endregion */

    var api = {
        isSupported: isSupported,
        saveChapters: saveChapters,
        getChapter: getChapter,
        getAllChapters: getAllChapters,
        getChain: getChain,
        findPrevChapter: findPrevChapter,
        pruneAutoWindow: pruneAutoWindow,
        clearDownloads: clearDownloads,
        clearAll: clearAll,
        countAndSize: countAndSize,
        // Pure helpers, exposed for unit tests.
        _pure: {
            walkChain: walkChain,
            computeWindowKeepUrls: computeWindowKeepUrls,
            selectPruneUrls: selectPruneUrls,
            mergeRecord: mergeRecord,
            findPrevInRecords: findPrevInRecords,
            estimateBytes: estimateBytes,
            summarize: summarize
        }
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    global.ReadNovelOffline = api;
})(typeof window !== 'undefined' ? window : globalThis);
