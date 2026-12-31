import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const require = createRequire(import.meta.url)
const bookmarkRouter = require('../../../../src/app-area/bookmark/bookmark-controller')
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')

function readRepoFile(relativePath) {
    return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')
}

function findRouteHandler(router, routePath, method) {
    const layer = router.stack.find(layer =>
        layer.route && layer.route.path === routePath && layer.route.methods[method])
    return layer && layer.route.stack[0].handle
}

function mockResponse() {
    return {
        statusCode: null,
        body: null,
        headers: null,
        sentFile: null,
        status(code) {
            this.statusCode = code
            return this
        },
        send(body) {
            this.body = body
            return this
        },
        set(headers) {
            this.headers = headers
            return this
        },
        sendFile(filePath) {
            this.sentFile = filePath
            return this
        }
    }
}

describe('bookmark offline entry point', () => {
    it('requires login for the bookmark service worker script', () => {
        const handler = findRouteHandler(bookmarkRouter, '/sw.js', 'get')
        const res = mockResponse()
        handler({ isAuthenticated: () => false }, res)
        expect(res.statusCode).toBe(401)
        expect(res.body).toBe('Login required')
        expect(res.sentFile).toBeNull()
    })

    it('serves the bookmark service worker with bookmark scope when logged in', () => {
        const handler = findRouteHandler(bookmarkRouter, '/sw.js', 'get')
        const res = mockResponse()
        handler({ isAuthenticated: () => true }, res)
        expect(res.headers).toEqual({
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-cache',
            'Service-Worker-Allowed': '/bookmark'
        })
        expect(res.sentFile.endsWith(path.join('bookmark', 'js', 'sw.js'))).toBe(true)
    })

    it('registers both bookmark and novel service workers from the bookmark page', () => {
        const bookmarkJs = readRepoFile('src/app-area/bookmark/js/bookmark.js')
        expect(bookmarkJs).toContain("register('/bookmark/sw.js', { scope: '/bookmark' })")
        expect(bookmarkJs).toContain("register('/read-novel/sw.js', { scope: '/read-novel' })")
    })

    it('precaches the bookmark page and only cleans up its own caches', () => {
        const bookmarkSw = readRepoFile('src/app-area/bookmark/js/sw.js')
        expect(bookmarkSw).toContain("var BOOKMARK_URL = '/bookmark'")
        expect(bookmarkSw).toContain("var CACHE_PREFIX = 'bookmark-offline-'")
        expect(bookmarkSw).toContain('cacheName.indexOf(CACHE_PREFIX) === 0')
    })

    it('novel service worker only cleans up its own caches', () => {
        const novelSw = readRepoFile('src/app-area/read/read-novel/js/sw.js')
        expect(novelSw).toContain("var CACHE_PREFIX = 'read-novel-offline-'")
        expect(novelSw).toContain('cacheName.indexOf(CACHE_PREFIX) === 0')
    })

    it('has no Continue offline button on bookmark or novel setup pages', () => {
        const bookmarkView = readRepoFile('src/app-area/bookmark/view/bookmark.handlebars')
        const setupView = readRepoFile('src/app-area/read/read-novel/view/read-setup.handlebars')
        const readJs = readRepoFile('src/app-area/read/read-novel/js/read.js')
        expect(bookmarkView).not.toContain('Continue offline')
        expect(setupView).not.toContain('Continue offline')
        expect(readJs).not.toContain('offline-continue')
    })
})
