import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import * as cheerio from 'cheerio'

const require = createRequire(import.meta.url)
const readControllerUtility = require('../../../../src/app-area/read/read-controller-utility')
const readNovelService = require('../../../../src/app-area/read/read-novel/service/read-novel-service')

const SOURCE_URL = 'https://example.com/novel/chapter-10'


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

