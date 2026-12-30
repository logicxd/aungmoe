/* Service worker for the bookmark page.
 *
 * Served from /bookmark/sw.js and registered with scope '/bookmark'.
 * It caches the last authenticated bookmark page and its static assets so
 * the bookmark list can still be opened offline and used as the entry point
 * into downloaded novel chapters. The novel reader has its own service
 * worker and IndexedDB chapter store; this worker only handles /bookmark.
 * Bump CACHE_NAME when the cached page/assets change in a deploy.
 */
'use strict';

var CACHE_NAME = 'bookmark-offline-v1';
var CACHE_PREFIX = 'bookmark-offline-';
var BOOKMARK_URL = '/bookmark';

var PRECACHE_URLS = [
    BOOKMARK_URL,
    '/bookmark/css/bookmark.css',
    '/bookmark/js/bookmark.js',
    '/js/materialize.min.js',
    '/js/_header.js',
    '/js/_footer.js',
    'https://code.jquery.com/jquery-3.6.0.min.js',
    'https://fonts.googleapis.com/icon?family=Material+Icons'
];

function isLoginRedirect(url, response) {
    return !!(response && response.redirected
        && url.origin === self.location.origin
        && url.pathname.indexOf('/bookmark') === 0);
}

function isCacheableResponse(url, response) {
    if (!response) {
        return false;
    }
    if (response.type === 'opaque') {
        return true;
    }
    // /bookmark redirects to /login when logged out; never store that HTML
    // as the offline bookmark page or as a static asset.
    return response.ok && !isLoginRedirect(url, response);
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
                    // Only clean up this worker's caches. The novel reader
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

function isStaticAsset(url) {
    if (url.origin !== self.location.origin) {
        return /\.(js|css|woff2?|ttf)$/.test(url.pathname)
            || url.hostname === 'fonts.googleapis.com'
            || url.hostname === 'fonts.gstatic.com';
    }
    return url.pathname.indexOf('/bookmark/css/') === 0
        || url.pathname.indexOf('/bookmark/js/') === 0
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

    // Bookmark page navigations: network-first so the list stays current
    // online, with the last authenticated copy as the offline fallback.
    if (request.mode === 'navigate' && url.pathname === BOOKMARK_URL) {
        event.respondWith(
            caches.open(CACHE_NAME).then(function (cache) {
                return fetch(request)
                    .then(function (response) {
                        if (isCacheableResponse(url, response)) {
                            cache.put(BOOKMARK_URL, response.clone());
                        }
                        return response;
                    })
                    .catch(function () {
                        return cache.match(BOOKMARK_URL, { ignoreSearch: true });
                    });
            })
        );
        return;
    }

    // Static assets: stale-while-revalidate so the cached bookmark page
    // renders offline but deploys still refresh assets in the background.
    if (isStaticAsset(url)) {
        event.respondWith(
            caches.open(CACHE_NAME).then(function (cache) {
                return cache.match(request).then(function (cached) {
                    var networkFetch = fetch(request)
                        .then(function (response) {
                            if (isCacheableResponse(url, response)) {
                                cache.put(request, response.clone());
                            }
                            if (isLoginRedirect(url, response)) {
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
