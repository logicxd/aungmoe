/* Service worker for read-novel offline reading.
 *
 * Served from /read-novel/sw.js and registered with scope '/read-novel'.
 * It only caches the app shell and static assets; chapter content lives in
 * IndexedDB (see offline-store.js) and /read-novel/api/ responses are never
 * cached. Bump CACHE_NAME when the shell/assets change in a deploy.
 */
'use strict';

var CACHE_NAME = 'read-novel-offline-v3';
var CACHE_PREFIX = 'read-novel-offline-';
var OFFLINE_SHELL_URL = '/read-novel/offline-shell';
var SETUP_URL = '/read-novel';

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

    // Page navigations: network-first, offline reader shell as fallback.
    // The client reads ?url= from the address bar and renders the chapter
    // from IndexedDB.
    if (request.mode === 'navigate') {
        event.respondWith(
            fetch(request).catch(function () {
                return caches.match(OFFLINE_SHELL_URL, { ignoreSearch: true })
                    .then(function (shell) {
                        return shell || caches.match(SETUP_URL, { ignoreSearch: true });
                    });
            })
        );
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
