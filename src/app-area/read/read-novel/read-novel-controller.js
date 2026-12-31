"use strict";

/* #region  Imports */
var express = require('express');
var router = express.Router();
var rp = require('request-promise');
var unfluff = require('unfluff');
var cheerio = require('cheerio');
var controllerUtility = require('../../utility')
var readControllerUtility = require('../read-controller-utility')
var readNovelService = require('./service/read-novel-service')
var path = require('path');
/* #endregion */

var route = 'read-novel'
var loadedCheerio = null;
// Auth first so the pages, API, service worker, offline shell, and static
// assets are all unavailable while logged out.
router.use(readControllerUtility.requireAuthenticatedReader(route))
controllerUtility.setupRouterPaths(router, __dirname)

router.get('/', async function (req, res) {
    if (req.query.url) {
        await loadReadPage(req, res);
    } else {
        loadSetupPage(req, res);
    }
});

/* #region  Offline Support */
// The service worker must be served from /read-novel/sw.js (not js/) so its
// scope can cover /read-novel. The Service-Worker-Allowed header lets the
// client register scope '/read-novel', which also covers the bare
// /read-novel page URL (the default scope '/read-novel/' would not).
router.get('/sw.js', function (req, res) {
    res.set({
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Service-Worker-Allowed': `/${route}`
    });
    res.sendFile(path.join(__dirname, 'js/sw.js'));
});

// Empty reader shell precached by the service worker and served for offline
// navigations; the client then renders chapters from IndexedDB.
router.get('/offline-shell', function (req, res) {
    renderReadPage(req, res, {
        title: 'Read Novel - Aung Moe',
        chapters: [],
        currentPageLink: '',
        nextPageLink: '',
        bookmark: '',
        fetchFailed: false
    });
});

/**
 * Lightweight login check for the service worker. Before serving a cached
 * chapter while online, the worker checks this so an expired session still
 * goes through the normal login redirect instead of bypassing auth.
 * The router auth middleware returns 401 JSON for this API path when logged out.
 */
router.get('/api/auth-check', function (req, res) {
    res.set('Cache-Control', 'no-store');
    res.status(204).end();
});

/**
 * Bookmark progress sync for cache-rendered chapters. Serving from cache
 * bypasses the server-rendered page that normally updates the bookmark, so
 * the client posts the cached chapter's title/next link here while online.
 * Ownership is checked in updateBookmarkIfNeeded.
 */
router.post('/api/bookmark-progress', async function (req, res) {
    const body = req.body || {};
    const bookmarkId = typeof body.bookmark === 'string' ? body.bookmark : '';
    const url = typeof body.url === 'string' ? body.url : '';
    const title = typeof body.title === 'string' && body.title ? body.title : 'Next Chapter';
    const nextPageLink = typeof body.nextPageLink === 'string' ? body.nextPageLink : '';

    if (!bookmarkId || !isHttpUrl(url) || (nextPageLink && !isHttpUrl(nextPageLink))) {
        res.status(400).json({ error: 'A bookmark id and valid http(s) chapter url are required' });
        return;
    }

    const updated = await readControllerUtility.updateBookmarkIfNeeded(
        req,
        bookmarkId,
        title,
        url,
        nextPageLink
    );
    res.status(updated ? 204 : 404).end();
});

/**
 * JSON chapter batches for the browser's offline download-ahead and
 * rolling-window top-up. Login required, like the rest of the reader.
 * GET /read-novel/api/chapters?url=<chapterUrl>&count=<1-5>
 */
router.get('/api/chapters', async function (req, res) {
    const url = req.query.url;
    if (!url || typeof url !== 'string' || !isHttpUrl(url)) {
        res.status(400).json({ error: 'A valid http(s) chapter url is required' });
        return;
    }

    const count = readNovelService.clampChapterCount(req.query.count);
    try {
        const chapters = await readNovelService.fetchMultipleChapters(url, count);
        if (chapters.length === 0) {
            throw new Error('No chapters could be fetched');
        }
        const clientChapters = readNovelService.toClientChapters(chapters);
        res.json({
            chapters: clientChapters,
            nextPageLink: clientChapters[clientChapters.length - 1].nextPageLink
        });
    } catch (error) {
        console.error(error);
        res.status(502).json({ error: 'Failed to fetch chapters' });
    }
});

function isHttpUrl(value) {
    try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (error) {
        return false;
    }
}

/**
 * JSON embedded in the read page so the browser can auto-save the current
 * chapters into IndexedDB without an extra fetch. Escaped so chapter text
 * can never break out of the <script type="application/json"> block.
 */
function buildEmbeddedChaptersJson(req, chapters, fetchFailed) {
    const firstChapterUrl = chapters.length > 0 ? chapters[0].url : req.query.url;
    const payload = {
        seriesKey: readNovelService.getSeriesKey(req.query.bookmark, firstChapterUrl),
        bookmark: req.query.bookmark || '',
        fetchFailed: !!fetchFailed,
        chapters: readNovelService.toClientChapters(chapters)
    };
    return JSON.stringify(payload)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}
/* #endregion */

/* #region  Setup Page */
function loadSetupPage(req, res) {
    res.render(path.join(__dirname, 'view/read-setup'), {
        title: 'Read Novel - Aung Moe',
        description: 'Novel Reading Tool',
        css: [`${route}/css/read.css`],
        js: [`${route}/js/offline-store.js`, `${route}/js/read.js`]
    });
}
/* #endregion */

/* #region  Novel Read Page */
async function loadReadPage(req, res) {
    const validatedChaptersToLoad = readNovelService.clampChapterCount(req.query.chaptersPerPage);

    let chapters = [];
    try {
        chapters = await readNovelService.fetchMultipleChapters(req.query.url, validatedChaptersToLoad);
        if (chapters.length === 0) {
            throw new Error('No chapters could be fetched');
        }
    } catch (error) {
        console.log(error);
        // Render the reader shell so the client can fall back to a
        // downloaded/auto-saved copy from IndexedDB if one exists.
        renderReadPage(req, res, {
            title: '400 - Aung Moe',
            chapters: [],
            currentPageLink: req.query.url,
            nextPageLink: '',
            bookmark: req.query.bookmark,
            fetchFailed: true
        });
        return;
    }

    const firstChapter = chapters[0];
    const lastChapter = chapters[chapters.length - 1];
    const skipAheadUrl = lastChapter.nextPageLink;

    await readControllerUtility.updateBookmarkIfNeeded(
        req,
        req.query.bookmark,
        firstChapter.title,
        req.query.url,
        skipAheadUrl
    );

    renderReadPage(req, res, {
        title: `${firstChapter.title || 'Unknown'} - Aung Moe`,
        description: `${firstChapter.title}`,
        chapters: chapters,
        currentPageLink: req.query.url,
        nextPageLink: skipAheadUrl,
        bookmark: req.query.bookmark,
        fetchFailed: false
    });
}

function renderReadPage(req, res, options) {
    res.render(path.join(__dirname, 'view/read'), {
        title: options.title,
        description: options.description || options.title,
        css: [`${route}/css/read.css`, global.css.animate_css],
        js: [`${route}/js/offline-store.js`, `${route}/js/read.js`, global.js.noSleep],
        chapters: preprocessChaptersWithGlobalIds(options.chapters),
        didError: false,
        currentPageLink: options.currentPageLink,
        nextPageLink: options.nextPageLink,
        bookmark: options.bookmark,
        chaptersJson: buildEmbeddedChaptersJson(req, options.chapters, options.fetchFailed)
    });
}

/**
 * Pre-processes chapters to add global paragraph IDs
 * @param {Array} chapters - Array of chapter objects
 * @returns {Array} - Processed chapters with paragraphs containing global IDs
 */
function preprocessChaptersWithGlobalIds(chapters) {
    let globalParagraphIndex = 0;

    return chapters.map(chapter => {
        const paragraphsWithIds = chapter.paragraphs.map(text => {
            return {
                text: text,
                globalId: globalParagraphIndex++
            };
        });

        return {
            title: chapter.title,
            alternativeTitles: chapter.alternativeTitles,
            paragraphs: paragraphsWithIds,
            nextPageLink: chapter.nextPageLink
        };
    });
}
/* #endregion */

module.exports = router;
