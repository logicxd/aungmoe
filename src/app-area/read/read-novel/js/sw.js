/* Service worker for read-novel offline reading.
 *
 * Served from /read-novel/sw.js and registered with scope '/read-novel'.
 * It only caches the app shell and static assets; chapter content lives in
 * IndexedDB (see offline-store.js) and /read-novel/api/ responses are never
 * cached. Bump CACHE_NAME when the shell/assets change in a deploy.
 */
'use strict';

var CACHE_NAME = 'read-novel-offline-v4';
var CACHE_PREFIX = 'read-novel-offline-';
var SETTINGS_CACHE_NAME = 'read-novel-settings-v1';
var USE_CACHE_SETTING_URL = '/read-novel/use-cache-setting';
var OFFLINE_SHELL_URL = '/read-novel/offline-shell';
var SETUP_URL = '/read-novel';
var AUTH_CHECK_URL = '/read-novel/api/auth-check';
var CHAPTER_DB_NAME = 'read-novel-offline';
var CHAPTER_STORE_NAME = 'chapters';

var PRECACHE_URLS = [
    SETUP_URL,
    OFFLINE_SHELL_URL,
    '/read-novel/css/read.css',
    '/css/highlight/atom-one-dark.css',
    '/read-novel/js/offline-store.js',
    '/read-novel/js/read.js',
    '/js/materialize.min.js',
    '/js/_header.js',
    '/js/_footer.js',
    '/js/NoSleep.min.js',
    'https://code.jquery.com/jquery-3.6.0.min.js',
    'https://fonts.googleapis.com/icon?family=Material+Icons',
    'https://cdnjs.cloudflare.com/ajax/libs/animate.css/3.5.2/animate.min.css'
];

function isReaderLoginRedirect(url, response) {
    return !!(response && response.redirected
        && url.origin === self.location.origin
        && url.pathname.indexOf('/read-novel') === 0);
}

function isCacheableResponse(url, response) {
    if (!response) {
        return false;
    }
    if (response.type === 'opaque') {
        return true;
    }
    // The reader is login-gated. If the session expires, reader URLs
    // redirect to /login; never store that HTML as the shell or an asset.
    return response.ok && !isReaderLoginRedirect(url, response);
}

self.addEventListener('install', function (event) {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(function (cache) {
                // Cache individually so one failed CDN asset cannot
                // block the whole install.
                return Promise.all(PRECACHE_URLS.map(function (url) {
                    var requestUrl = new URL(url, self.location.origin);
                    return fetch(url, { credentials: 'same-origin' })
                        .then(function (response) {
                            if (isCacheableResponse(requestUrl, response)) {
                                return cache.put(url, response);
                            }
                        })
                        .catch(function () { /* best-effort */ });
                }));
            })
            .then(function () { return self.skipWaiting(); })
    );
});

self.addEventListener('activate', function (event) {
    event.waitUntil(
        caches.keys()
            .then(function (cacheNames) {
                return Promise.all(cacheNames
                    // Only clean up this worker's caches. The bookmark page
                    // has a separate cache that must survive activation.
                    .filter(function (cacheName) {
                        return cacheName.indexOf(CACHE_PREFIX) === 0
                            && cacheName !== CACHE_NAME;
                    })
                    .map(function (cacheName) { return caches.delete(cacheName); }));
            })
            .then(function () { return self.clients.claim(); })
    );
});

function isApiOrBookmarkRequest(url) {
    return url.pathname.indexOf('/read-novel/api/') === 0
        || url.pathname.indexOf('/bookmark') === 0;
}

function isStaticAsset(url) {
    if (url.origin !== self.location.origin) {
        // CDN scripts/styles/fonts used by the layout.
        return /\.(js|css|woff2?|ttf)$/.test(url.pathname)
            || url.hostname === 'fonts.googleapis.com'
            || url.hostname === 'fonts.gstatic.com';
    }
    return url.pathname.indexOf('/read-novel/css/') === 0
        || url.pathname.indexOf('/read-novel/js/') === 0
        || url.pathname.indexOf('/js/') === 0
        || url.pathname.indexOf('/css/') === 0
        || url.pathname.indexOf('/media/') === 0;
}

function clampChapterCount(value) {
    var count = parseInt(value, 10);
    if (!count || count < 1) {
        return 1;
    }
    return Math.min(count, 5);
}

function isUseCacheEnabled() {
    // The reader settings toggle is mirrored into Cache Storage by read.js
    // because service workers cannot read localStorage. Default on.
    return caches.open(SETTINGS_CACHE_NAME)
        .then(function (cache) { return cache.match(USE_CACHE_SETTING_URL); })
        .then(function (response) {
            if (!response) {
                return true;
            }
            return response.text().then(function (text) {
                return text !== 'false';
            });
        })
        .catch(function () { return true; });
}

function checkAuth() {
    return fetch(AUTH_CHECK_URL, { credentials: 'same-origin', cache: 'no-store' })
        .then(function (response) {
            if (response.status === 401) {
                return 'unauthorized';
            }
            return response.ok ? 'ok' : 'unknown';
        })
        .catch(function () { return 'offline'; });
}

function openChapterDbIfExists() {
    if (!self.indexedDB) {
        return Promise.resolve(null);
    }
    var open = function () {
        return new Promise(function (resolve) {
            var request;
            try {
                // No version: open the existing database as-is. The client
                // store uses version 2, so an empty database created here
                // still gets its object store on the client's upgrade.
                request = self.indexedDB.open(CHAPTER_DB_NAME);
            } catch (error) {
                resolve(null);
                return;
            }
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { resolve(null); };
            request.onblocked = function () { resolve(null); };
        });
    };

    if (typeof self.indexedDB.databases === 'function') {
        return self.indexedDB.databases()
            .then(function (databases) {
                var exists = (databases || []).some(function (database) {
                    return database.name === CHAPTER_DB_NAME;
                });
                return exists ? open() : null;
            })
            .catch(function () { return open(); });
    }
    return open();
}

function hasCachedChapterChain(startUrl, count) {
    return openChapterDbIfExists().then(function (db) {
        if (!db) {
            return false;
        }
        if (!db.objectStoreNames.contains(CHAPTER_STORE_NAME)) {
            db.close();
            return false;
        }
        return new Promise(function (resolve) {
            var transaction;
            try {
                transaction = db.transaction(CHAPTER_STORE_NAME, 'readonly');
            } catch (error) {
                db.close();
                resolve(false);
                return;
            }
            var request = transaction.objectStore(CHAPTER_STORE_NAME).getAll();
            request.onsuccess = function () {
                var byUrl = {};
                (request.result || []).forEach(function (record) {
                    byUrl[record.url] = record;
                });
                var seen = {};
                var cursor = startUrl;
                var found = 0;
                while (cursor && found < count && !seen[cursor]) {
                    var chapter = byUrl[cursor];
                    if (!chapter) {
                        break;
                    }
                    seen[cursor] = true;
                    found += 1;
                    cursor = chapter.nextPageLink;
                }
                db.close();
                // Complete when we have the requested count, or reached the
                // latest chapter (no next link) before that.
                resolve(found > 0 && (found >= count || !cursor));
            };
            request.onerror = function () {
                db.close();
                resolve(false);
            };
        });
    }).catch(function () { return false; });
}

function cachedShellResponse() {
    return caches.match(OFFLINE_SHELL_URL, { ignoreSearch: true })
        .then(function (shell) {
            return shell || caches.match(SETUP_URL, { ignoreSearch: true });
        });
}

function networkFirstNavigation(request, url) {
    return fetch(request).catch(function () {
        if (url.pathname === SETUP_URL && !url.searchParams.get('url')) {
            return caches.match(SETUP_URL, { ignoreSearch: true })
                .then(function (setup) { return setup || cachedShellResponse(); });
        }
        return cachedShellResponse();
    });
}

function handleNavigation(request, url) {
    var chapterUrl = url.pathname === SETUP_URL ? url.searchParams.get('url') : null;
    if (!chapterUrl) {
        return networkFirstNavigation(request, url);
    }

    return checkAuth().then(function (authState) {
        if (authState === 'unauthorized') {
            // Expired/logged-out session: normal login redirect flow.
            return fetch(request);
        }
        if (authState === 'offline') {
            return cachedShellResponse();
        }
        if (authState !== 'ok') {
            return networkFirstNavigation(request, url);
        }
        return isUseCacheEnabled().then(function (useCache) {
            if (!useCache) {
                return networkFirstNavigation(request, url);
            }
            var count = clampChapterCount(url.searchParams.get('chaptersPerPage'));
            return hasCachedChapterChain(chapterUrl, count).then(function (hasCached) {
                return hasCached
                    ? cachedShellResponse()
                    : networkFirstNavigation(request, url);
            });
        });
    });
}

self.addEventListener('fetch', function (event) {
    var request = event.request;
    if (request.method !== 'GET') {
        return;
    }

    var url = new URL(request.url);

    // Chapter API and bookmark traffic always go to the network.
    if (isApiOrBookmarkRequest(url)) {
        return;
    }

    // Page navigations: if the requested chapter chain is already cached
    // and the use-cache setting is on, serve the reader shell immediately
    // and let the client render from IndexedDB. Otherwise network-first,
    // with the offline shell/setup page as fallback.
    if (request.mode === 'navigate') {
        event.respondWith(handleNavigation(request, url));
        return;
    }

    // Static assets: stale-while-revalidate so reading works offline but
    // deploys still refresh assets in the background.
    if (isStaticAsset(url)) {
        event.respondWith(
            caches.open(CACHE_NAME).then(function (cache) {
                return cache.match(request).then(function (cached) {
                    var networkFetch = fetch(request)
                        .then(function (response) {
                            if (isCacheableResponse(url, response)) {
                                cache.put(request, response.clone());
                            }
                            if (isReaderLoginRedirect(url, response)) {
                                return cached || new Response('', { status: 401 });
                            }
                            return response;
                        })
                        .catch(function () { return cached; });
                    return cached || networkFetch;
                });
            })
        );
    }
});
