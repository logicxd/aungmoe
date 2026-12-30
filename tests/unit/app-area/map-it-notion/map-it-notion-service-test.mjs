import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const service = require('../../../../src/app-area/map-it-notion/map-it-notion-service.js')

function notionPage(overrides = {}) {
    return {
        id: 'page-1',
        url: 'https://notion.so/page-1',
        last_edited_time: '2026-12-29T12:00:00.000Z',
        icon: { type: 'emoji', emoji: '🥢' },
        properties: {
            Name: { title: [{ plain_text: 'Qing Hua ' }, { plain_text: 'Dumpling' }] },
            Latitude: { number: 45.5 },
            Longitude: { number: -73.56 },
            'Overall Rating': { number: 6.5 },
            Notes: { multi_select: [{ name: 'Good Value' }, { name: 'Would Come Again' }] },
            Tags: { multi_select: [{ name: 'Dumplings' }, { name: 'Chinese' }] },
            City: { select: { name: 'Montreal' } },
            Price: { select: { name: '$' } },
            Type: { select: { name: 'Entrée' } },
            'Want to try': { checkbox: true },
            Yelp: { url: 'https://www.yelp.ca/biz/qing-hua-dumpling-montreal' },
            'Google Maps': { url: null },
            Synced: { checkbox: false }
        },
        ...overrides
    }
}

describe('extractLocation', () => {
    it('extracts all display fields from a full Notion page', () => {
        const location = service.extractLocation(notionPage())
        expect(location.title).toBe('Qing Hua Dumpling')
        expect(location.icon).toEqual({ type: 'emoji', emoji: '🥢' })
        expect(location.latitude).toBe(45.5)
        expect(location.longitude).toBe(-73.56)
        expect(location.overallRating).toBe(6.5)
        expect(location.notes).toEqual(['Good Value', 'Would Come Again'])
        expect(location.tags).toEqual(['Dumplings', 'Chinese'])
        expect(location.city).toBe('Montreal')
        expect(location.price).toBe('$')
        expect(location.type).toBe('Entrée')
        expect(location.wantToTry).toBe(true)
        expect(location.yelpId).toBe('qing-hua-dumpling-montreal')
        expect(location.notionUrl).toBe('https://notion.so/page-1')
        expect(location.synced).toBe(false)
    })

    it('tolerates missing properties and missing icon', () => {
        const location = service.extractLocation({ id: 'x', properties: {} })
        expect(location.title).toBe('')
        expect(location.icon).toBeNull()
        expect(location.latitude).toBeNull()
        expect(location.overallRating).toBeNull()
        expect(location.notes).toEqual([])
        expect(location.tags).toEqual([])
        expect(location.wantToTry).toBe(false)
        expect(location.synced).toBe(false)
    })

    it('extracts external and file icons', () => {
        expect(service.extractLocation(notionPage({
            icon: { type: 'external', external: { url: 'https://example.com/i.png' } }
        })).icon).toEqual({ type: 'external', url: 'https://example.com/i.png' })
        expect(service.extractLocation(notionPage({
            icon: { type: 'file', file: { url: 'https://example.com/f.png' } }
        })).icon).toEqual({ type: 'file', url: 'https://example.com/f.png' })
    })

    it('extracts all pages from a query result (past 100)', () => {
        const results = Array.from({ length: 250 }, (_, i) => notionPage({ id: `page-${i}` }))
        const locations = service.extractLocations({ results })
        expect(Object.keys(locations)).toHaveLength(250)
    })
})

describe('ratingBucket', () => {
    it('truncates fractional ratings before bucketing', () => {
        expect(service.ratingBucket(6.5).key).toBe('5-6')
        expect(service.ratingBucket(4.5).key).toBe('4')
        expect(service.ratingBucket(3.9).key).toBe('2-3')
        expect(service.ratingBucket(2.5).key).toBe('2-3')
    })

    it('buckets the approved colors', () => {
        expect(service.ratingBucket(1).color).toBe('#111827')
        expect(service.ratingBucket(3).color).toBe('#EA580C')
        expect(service.ratingBucket(4).color).toBe('#65A30D')
        expect(service.ratingBucket(6).color).toBe('#9333EA')
        expect(service.ratingBucket(7).color).toBe('#D97706')
        expect(service.ratingBucket(null).color).toBe('#9CA3AF')
        expect(service.ratingBucket(undefined).key).toBe('unrated')
    })
})

describe('truncateLabel', () => {
    it('keeps the first 12 characters', () => {
        expect(service.truncateLabel('Qing Hua Dumpling')).toBe('Qing Hua Dum')
        expect(service.truncateLabel('Short')).toBe('Short')
        expect(service.truncateLabel('')).toBe('')
        expect(service.truncateLabel(null)).toBe('')
    })

    it('counts unicode code points, not UTF-16 units', () => {
        expect(service.truncateLabel('🍜🍜🍜🍜🍜🍜🍜🍜🍜🍜🍜🍜🍜')).toBe('🍜'.repeat(12))
    })
})

describe('selectLocationsSinceLastSynced', () => {
    const locations = {
        recent: { id: 'recent', lastEdited: '2026-12-29T12:00:00.000Z', synced: false },
        old: { id: 'old', lastEdited: '2026-12-01T12:00:00.000Z', synced: false },
        alreadySynced: { id: 'alreadySynced', lastEdited: '2026-12-29T13:00:00.000Z', synced: true }
    }

    it('selects recent rows regardless of Synced (regression: checked rows edited later were missed)', () => {
        const selected = service.selectLocationsSinceLastSynced(locations, '2026-12-20T00:00:00.000Z')
        expect(Object.keys(selected).sort()).toEqual(['alreadySynced', 'recent'])
    })

    it('selects everything when lastSyncedDate is invalid', () => {
        expect(service.selectLocationsSinceLastSynced(locations, null)).toBe(locations)
    })
})

describe('mergeLocations', () => {
    it('backfills missing entries and updates existing ones', () => {
        const buildings = { a: { id: 'a', title: 'Old', overallRating: 4 } }
        const incoming = {
            a: { id: 'a', title: 'New', overallRating: 6 },
            b: { id: 'b', title: 'Added', overallRating: 7 }
        }
        const { buildings: merged, added, updated } = service.mergeLocations(buildings, incoming)
        expect(added).toBe(1)
        expect(updated).toBe(1)
        expect(merged.a.overallRating).toBe(6)
        expect(merged.b.title).toBe('Added')
    })

    it('never overwrites MongoDB coordinates with blank Notion values', () => {
        const buildings = { a: { id: 'a', title: 'Place', latitude: 1, longitude: 2, city: 'SF', price: '$$' } }
        const incoming = { a: { id: 'a', title: 'Place', latitude: null, longitude: null, city: null, price: null, overallRating: 5 } }
        const { buildings: merged } = service.mergeLocations(buildings, incoming)
        expect(merged.a.latitude).toBe(1)
        expect(merged.a.longitude).toBe(2)
        expect(merged.a.city).toBe('SF')
        expect(merged.a.price).toBe('$$')
        expect(merged.a.overallRating).toBe(5)
    })

    it('lets Notion clear rating/notes/tags', () => {
        const buildings = { a: { id: 'a', overallRating: 6, notes: ['Good'], tags: ['Ramen'] } }
        const incoming = { a: { id: 'a', overallRating: null, notes: [], tags: [] } }
        const { buildings: merged } = service.mergeLocations(buildings, incoming)
        expect(merged.a.overallRating).toBeNull()
        expect(merged.a.notes).toEqual([])
        expect(merged.a.tags).toEqual([])
    })
})

describe('cleanupBuildings', () => {
    it('removes entries deleted in Notion', () => {
        const buildings = { a: {}, b: {}, c: {} }
        const locations = { a: {}, b: {} }
        const { buildings: kept, removed, aborted } = service.cleanupBuildings(buildings, locations)
        expect(aborted).toBe(false)
        expect(removed).toBe(1)
        expect(Object.keys(kept)).toEqual(['a', 'b'])
    })

    it('aborts when Notion returns nothing or less than half', () => {
        const buildings = { a: {}, b: {}, c: {}, d: {} }
        expect(service.cleanupBuildings(buildings, {}).aborted).toBe(true)
        expect(service.cleanupBuildings(buildings, { a: {} }).aborted).toBe(true)
        expect(service.cleanupBuildings(buildings, {}).buildings).toBe(buildings)
    })
})

describe('syncReport', () => {
    it('counts total, pins, and skipped', () => {
        const buildings = {
            a: { latitude: 1, longitude: 2 },
            b: { latitude: null, longitude: null },
            c: { latitude: 3, longitude: 4 }
        }
        const report = service.syncReport(buildings, { added: 2, updated: 1, enriched: 1 })
        expect(report).toEqual({
            total: 3,
            withCoordinates: 2,
            skippedNoCoordinates: 1,
            added: 2,
            updated: 1,
            removed: 0,
            enriched: 1,
            aborted: false
        })
    })
})

// Regression tests for the enrichment write-back workflow (2026-12-30):
// a new page with a rough title + Yelp/Google URL and Synced unchecked
// must be overwritten with the official data and marked Synced; a
// checked row must never be renamed/re-tagged. This behaviour was
// accidentally removed once in the clustered-pins rewrite.
describe('enrichment write-back (regression)', () => {
    const rough = {
        id: 'new', title: 'bagel place', city: null, price: null,
        tags: [], categories: [], latitude: null, longitude: null,
        synced: false, yelpId: 'fairmount-bagel-montreal'
    }
    const enriched = {
        ...rough, title: 'Fairmount Bagel', name: 'Fairmount Bagel',
        city: 'Montreal', price: '$', tags: ['Bagels'], categories: ['Bagels'],
        latitude: 45.5229, longitude: -73.5953
    }

    it('unchecked row with a source URL needs enrichment', () => {
        expect(service.needsEnrichment(rough)).toBe(true)
        expect(service.needsEnrichment({ ...rough, yelpId: null })).toBe(false)
    })

    it('checked row with coordinates does not need enrichment', () => {
        expect(service.needsEnrichment({ ...enriched, synced: true })).toBe(false)
    })

    it('checked row missing coordinates still needs enrichment', () => {
        expect(service.needsEnrichment({ ...rough, synced: true })).toBe(true)
    })

    it('unchecked row: write-back overwrites everything and marks Synced', () => {
        const properties = service.notionWriteBackProperties(rough, enriched)
        expect(properties).toEqual({
            Name: { title: [{ type: 'text', text: { content: 'Fairmount Bagel' } }] },
            City: { select: { name: 'Montreal' } },
            Price: { select: { name: '$' } },
            Tags: { multi_select: [{ name: 'Bagels' }] },
            Latitude: { number: 45.5229 },
            Longitude: { number: -73.5953 },
            Synced: { checkbox: true }
        })
    })

    it('checked row: write-back never touches Name/City/Price/Tags, only gained coordinates', () => {
        const before = { ...enriched, title: 'My Favourite Bagels', latitude: null, longitude: null, synced: true }
        const properties = service.notionWriteBackProperties(before, enriched)
        expect(properties).toEqual({
            Latitude: { number: 45.5229 },
            Longitude: { number: -73.5953 },
            Synced: { checkbox: true }
        })
    })

    it('checked row with nothing gained: no write-back', () => {
        const before = { ...enriched, synced: true }
        expect(service.notionWriteBackProperties(before, enriched)).toBeNull()
    })
})
