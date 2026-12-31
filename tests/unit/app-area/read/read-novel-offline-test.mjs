import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import * as cheerio from 'cheerio'

const require = createRequire(import.meta.url)
const readControllerUtility = require('../../../../src/app-area/read/read-controller-utility')
const readNovelService = require('../../../../src/app-area/read/read-novel/service/read-novel-service')
const readNovelRouter = require('../../../../src/app-area/read/read-novel/read-novel-controller')
const offlineStore = require('../../../../src/app-area/read/read-novel/js/offline-store')
const pure = offlineStore._pure
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

function readRepoFile(relativePath) {
    return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')
}

function findRouteHandler(router, routePath, method) {
    const layer = router.stack.find(layer =>
        layer.route && layer.route.path === routePath && layer.route.methods[method])
    return layer && layer.route.stack[0].handle
}

const SOURCE_URL = 'https://example.com/novel/chapter-10'

function chapter(url, overrides = {}) {
    return {
        url,
        title: `Title for ${url}`,
        alternativeTitles: '',
        paragraphs: ['Para 1', 'Para 2'],
        nextPageLink: '',
        prevPageLink: '',
        seriesKey: 'bookmark:1',
        source: 'auto',
        ...overrides
    }
}

describe('findPrevPageLink', () => {
    it('finds a Previous Chapter link from unfluff links', () => {
        const links = [
            { text: 'Previous Chapter', href: 'https://example.com/novel/chapter-9' },
            { text: 'Next Chapter', href: 'https://example.com/novel/chapter-11' }
        ]
        const $ = cheerio.load('<html><body></body></html>')
        expect(readControllerUtility.findPrevPageLink(links, $, SOURCE_URL))
            .toBe('https://example.com/novel/chapter-9')
    })

    it('finds a short Prev link and makes relative links absolute', () => {
        const links = [{ text: '« Prev', href: '/novel/chapter-9' }]
        const $ = cheerio.load('<html><body></body></html>')
        expect(readControllerUtility.findPrevPageLink(links, $, SOURCE_URL))
            .toBe('https://example.com/novel/chapter-9')
    })

    it('does not match unrelated text containing "prev" like Preview', () => {
        const links = [
            { text: 'Preview', href: 'https://example.com/preview' },
            { text: 'Next Chapter', href: 'https://example.com/novel/chapter-11' }
        ]
        const $ = cheerio.load('<html><body><a href="/preview">Preview</a></body></html>')
        expect(readControllerUtility.findPrevPageLink(links, $, SOURCE_URL)).toBe('')
    })

    it('falls back to cheerio link text when unfluff has no prev link', () => {
        const $ = cheerio.load(
            '<html><body>' +
            '<a href="/novel/chapter-9">Previous</a>' +
            '<a href="/novel/chapter-11">Next</a>' +
            '</body></html>'
        )
        expect(readControllerUtility.findPrevPageLink([], $, SOURCE_URL))
            .toBe('https://example.com/novel/chapter-9')
    })

    it('falls back to rel="prev" when link text does not say prev', () => {
        const $ = cheerio.load(
            '<html><body><a rel="prev" href="/novel/chapter-9">Chapter 9</a></body></html>'
        )
        expect(readControllerUtility.findPrevPageLink([], $, SOURCE_URL))
            .toBe('https://example.com/novel/chapter-9')
    })

    it('returns empty string when there is no previous link', () => {
        const links = [{ text: 'Next Chapter', href: 'https://example.com/novel/chapter-11' }]
        const $ = cheerio.load('<html><body><a href="/novel/chapter-11">Next</a></body></html>')
        expect(readControllerUtility.findPrevPageLink(links, $, SOURCE_URL)).toBe('')
    })

    it('leaves next-link detection unchanged when both links exist', () => {
        const links = [
            { text: 'Previous Chapter', href: 'https://example.com/novel/chapter-9' },
            { text: 'Next Chapter', href: 'https://example.com/novel/chapter-11' }
        ]
        const $ = cheerio.load(
            '<html><body>' +
            '<a href="/novel/chapter-9">Previous Chapter</a>' +
            '<a href="/novel/chapter-11">Next Chapter</a>' +
            '</body></html>'
        )
        expect(readControllerUtility.findNextPageLink(links, $, SOURCE_URL))
            .toBe('https://example.com/novel/chapter-11')
        expect(readControllerUtility.findPrevPageLink(links, $, SOURCE_URL))
            .toBe('https://example.com/novel/chapter-9')
    })
})

describe('read-novel service client shaping', () => {
    it('clamps chapter counts to 1-5', () => {
        expect(readNovelService.clampChapterCount(undefined)).toBe(1)
        expect(readNovelService.clampChapterCount('invalid')).toBe(1)
        expect(readNovelService.clampChapterCount(0)).toBe(1)
        expect(readNovelService.clampChapterCount(-3)).toBe(1)
        expect(readNovelService.clampChapterCount('3')).toBe(3)
        expect(readNovelService.clampChapterCount(5)).toBe(5)
        expect(readNovelService.clampChapterCount(100)).toBe(5)
    })

    it('strips raw html and includes url/prevPageLink for the client', () => {
        const clientChapter = readNovelService.toClientChapter({
            url: SOURCE_URL,
            title: 'Chapter 10',
            alternativeTitles: 'Alt',
            paragraphs: ['Para 1'],
            nextPageLink: 'https://example.com/novel/chapter-11',
            prevPageLink: 'https://example.com/novel/chapter-9',
            html: '<html>raw source page</html>'
        })
        expect(clientChapter).toEqual({
            url: SOURCE_URL,
            title: 'Chapter 10',
            alternativeTitles: 'Alt',
            paragraphs: ['Para 1'],
            nextPageLink: 'https://example.com/novel/chapter-11',
            prevPageLink: 'https://example.com/novel/chapter-9'
        })
        expect(clientChapter.html).toBeUndefined()
    })

    it('defaults missing client chapter fields to empty values', () => {
        expect(readNovelService.toClientChapter({})).toEqual({
            url: '',
            title: '',
            alternativeTitles: '',
            paragraphs: [],
            nextPageLink: '',
            prevPageLink: ''
        })
        expect(readNovelService.toClientChapters(null)).toEqual([])
    })

    it('scopes the auto-save window by bookmark, else by origin', () => {
        expect(readNovelService.getSeriesKey('abc123', SOURCE_URL)).toBe('bookmark:abc123')
        expect(readNovelService.getSeriesKey('', SOURCE_URL)).toBe('https://example.com')
        expect(readNovelService.getSeriesKey(null, 'not a url')).toBe('unknown')
    })
})

describe('offline-store pure logic', () => {
    const ch9 = chapter('https://example.com/ch9', { nextPageLink: 'https://example.com/ch10' })
    const ch10 = chapter('https://example.com/ch10', {
        nextPageLink: 'https://example.com/ch11',
        prevPageLink: 'https://example.com/ch9'
    })
    const ch11 = chapter('https://example.com/ch11', { nextPageLink: 'https://example.com/ch12' })
    const ch12 = chapter('https://example.com/ch12')

    it('walks the nextPageLink chain up to count', () => {
        const map = new Map([ch9, ch10, ch11, ch12].map(c => [c.url, c]))
        expect(pure.walkChain(map, ch10.url, 2).map(c => c.url)).toEqual([ch10.url, ch11.url])
        expect(pure.walkChain(map, ch10.url, 5).map(c => c.url))
            .toEqual([ch10.url, ch11.url, ch12.url])
    })

    it('stops the chain at a missing chapter', () => {
        const map = new Map([[ch10.url, ch10]])
        expect(pure.walkChain(map, ch10.url, 5).map(c => c.url)).toEqual([ch10.url])
        expect(pure.walkChain(map, 'https://example.com/missing', 5)).toEqual([])
    })

    it('stops the chain on a nextPageLink loop', () => {
        const loopA = chapter('https://example.com/a', { nextPageLink: 'https://example.com/b' })
        const loopB = chapter('https://example.com/b', { nextPageLink: 'https://example.com/a' })
        const map = new Map([[loopA.url, loopA], [loopB.url, loopB]])
        expect(pure.walkChain(map, loopA.url, 10).map(c => c.url)).toEqual([loopA.url, loopB.url])
    })

    it('builds the -1/current/+2 keep-set without duplicates or blanks', () => {
        expect(pure.computeWindowKeepUrls(ch9.url, [ch10.url], [ch11.url, ch12.url]))
            .toEqual([ch9.url, ch10.url, ch11.url, ch12.url])
        expect(pure.computeWindowKeepUrls(null, [ch10.url, ch10.url], ['', null]))
            .toEqual([ch10.url])
    })

    it('prunes only auto chapters of this series outside the window', () => {
        const records = [
            ch9, // prev, kept
            ch10, // current, kept
            ch11, // +1, kept
            ch12, // +2, kept
            chapter('https://example.com/ch8'), // auto, outside window -> pruned
            chapter('https://example.com/ch20', { source: 'downloaded' }), // downloaded -> kept
            chapter('https://other.example.com/ch1', { seriesKey: 'bookmark:2' }), // other series -> kept
            chapter('https://other.example.com/ch2', { seriesKey: 'https://other.example.com' }) // other series -> kept
        ]
        const keepUrls = pure.computeWindowKeepUrls(ch9.url, [ch10.url], [ch11.url, ch12.url])
        expect(pure.selectPruneUrls(records, 'bookmark:1', keepUrls))
            .toEqual(['https://example.com/ch8'])
    })

    it('never downgrades a downloaded chapter back to auto', () => {
        const existing = chapter(ch10.url, { source: 'downloaded' })
        const merged = pure.mergeRecord(existing, chapter(ch10.url, { source: 'auto' }))
        expect(merged.source).toBe('downloaded')
    })

    it('upgrades an auto chapter when explicitly downloaded', () => {
        const existing = chapter(ch10.url, { source: 'auto' })
        const merged = pure.mergeRecord(existing, chapter(ch10.url, { source: 'downloaded' }))
        expect(merged.source).toBe('downloaded')
    })

    it('finds the previous chapter from stored nextPageLink history', () => {
        const records = [ch9, ch11]
        expect(pure.findPrevInRecords(records, ch10.url, 'bookmark:1').url).toBe(ch9.url)
        expect(pure.findPrevInRecords(records, 'https://example.com/ch99', 'bookmark:1')).toBeNull()
    })

    it('prefers a same-series previous chapter when several point forward', () => {
        const otherSeriesPrev = chapter('https://example.com/other9', {
            nextPageLink: ch10.url,
            seriesKey: 'bookmark:2'
        })
        expect(pure.findPrevInRecords([otherSeriesPrev, ch9], ch10.url, 'bookmark:1').url)
            .toBe(ch9.url)
    })

    it('summarizes downloaded vs auto counts and sizes', () => {
        const records = [
            chapter('https://example.com/a', { source: 'downloaded', approxBytes: 1000 }),
            chapter('https://example.com/b', { source: 'downloaded', approxBytes: 2000 }),
            chapter('https://example.com/c', { source: 'auto', approxBytes: 500 })
        ]
        expect(pure.summarize(records)).toEqual({
            downloadedCount: 2,
            downloadedBytes: 3000,
            autoCount: 1,
            autoBytes: 500,
            totalCount: 3,
            totalBytes: 3500
        })
        expect(pure.summarize([]).totalCount).toBe(0)
    })
})

describe('reader authentication', () => {
    function mockResponse() {
        return {
            statusCode: null,
            body: null,
            redirectUrl: null,
            status(code) {
                this.statusCode = code
                return this
            },
            json(body) {
                this.body = body
                return this
            },
            redirect(url) {
                this.redirectUrl = url
                return this
            }
        }
    }

    it('lets authenticated reader requests through', () => {
        const middleware = readControllerUtility.requireAuthenticatedReader('read-novel')
        let nextCalled = false
        middleware(
            { isAuthenticated: () => true, path: '/', originalUrl: '/read-novel' },
            mockResponse(),
            () => { nextCalled = true }
        )
        expect(nextCalled).toBe(true)
    })

    it('redirects logged-out page requests to login and preserves the reader URL', () => {
        const middleware = readControllerUtility.requireAuthenticatedReader('read-webtoon')
        const res = mockResponse()
        const originalUrl = '/read-webtoon?url=https%3A%2F%2Fexample.com%2Fchapter-1&bookmark=abc'
        middleware(
            { isAuthenticated: () => false, path: '/', originalUrl },
            res,
            () => { throw new Error('next should not be called') }
        )
        expect(res.redirectUrl).toBe(`/login?redirectUrl=${encodeURIComponent(originalUrl)}`)
    })

    it('returns 401 JSON for logged-out API requests instead of redirecting', () => {
        const middleware = readControllerUtility.requireAuthenticatedReader('read-novel')
        const res = mockResponse()
        middleware(
            {
                isAuthenticated: () => false,
                path: '/api/chapters',
                originalUrl: '/read-novel/api/chapters?url=https%3A%2F%2Fexample.com%2Fchapter-1'
            },
            res,
            () => { throw new Error('next should not be called') }
        )
        expect(res.statusCode).toBe(401)
        expect(res.body).toEqual({ error: 'Login required' })
        expect(res.redirectUrl).toBeNull()
    })

    it('treats a missing Passport auth check as logged out', () => {
        const middleware = readControllerUtility.requireAuthenticatedReader('read-novel')
        const res = mockResponse()
        middleware(
            { path: '/js/read.js', originalUrl: '/read-novel/js/read.js' },
            res,
            () => { throw new Error('next should not be called') }
        )
        expect(res.redirectUrl)
            .toBe(`/login?redirectUrl=${encodeURIComponent('/read-novel/js/read.js')}`)
    })
})

describe('use cached chapters setting', () => {
    function mockApiResponse() {
        return {
            statusCode: null,
            body: null,
            headers: null,
            ended: false,
            status(code) {
                this.statusCode = code
                return this
            },
            json(body) {
                this.body = body
                return this
            },
            set(name, value) {
                this.headers = { [name]: value }
                return this
            },
            end() {
                this.ended = true
                return this
            }
        }
    }

    it('exposes a lightweight auth-check endpoint for the service worker', () => {
        const handler = findRouteHandler(readNovelRouter, '/api/auth-check', 'get')
        const res = mockApiResponse()
        handler({}, res)
        expect(res.statusCode).toBe(204)
        expect(res.headers).toEqual({ 'Cache-Control': 'no-store' })
        expect(res.ended).toBe(true)
    })

    it('rejects invalid bookmark-progress payloads', async () => {
        const handler = findRouteHandler(readNovelRouter, '/api/bookmark-progress', 'post')
        const res = mockApiResponse()
        await handler({ body: { bookmark: '', url: 'not-a-url' } }, res)
        expect(res.statusCode).toBe(400)
        expect(res.body.error).toContain('bookmark id')
    })

    it('defaults use-cache on and mirrors it for the service worker', () => {
        const readView = readRepoFile('src/app-area/read/read-novel/view/read.handlebars')
        const readJs = readRepoFile('src/app-area/read/read-novel/js/read.js')
        expect(readView).toContain('id="offline-use-cache" type="checkbox" checked')
        expect(readView).toContain('Use cached chapters when available')
        expect(readJs).toContain("localStorage.getItem('offlineUseCache') !== 'false'")
        expect(readJs).toContain("caches.open('read-novel-settings-v1')")
        expect(readJs).toContain("'/read-novel/use-cache-setting'")
        expect(readJs).toContain("fetch('/read-novel/api/bookmark-progress'")
    })

    it('service worker serves cached chains only after auth and setting checks', () => {
        const sw = readRepoFile('src/app-area/read/read-novel/js/sw.js')
        expect(sw).toContain("var CACHE_NAME = 'read-novel-offline-v4'")
        expect(sw).toContain("var AUTH_CHECK_URL = '/read-novel/api/auth-check'")
        expect(sw).toContain('function isUseCacheEnabled()')
        expect(sw).toContain('function hasCachedChapterChain(startUrl, count)')
        expect(sw).toContain("authState === 'unauthorized'")
        expect(sw).toContain('return networkFirstNavigation(request, url)')
    })
})
