import { describe, it, expect } from 'vitest'
import { toUserFriendlyError } from '../../src/pipeline.js'
import { AiServiceError, assertRecipeFound, noRecipeError } from '../../src/import-errors.js'

// Regression: import failures surfaced "[object Object]" in the UI because
// toUserFriendlyError did String(error) on a non-Error thrown value (e.g. a
// Groq/OpenAI SDK error object or a rejected plain object), which stringifies
// to "[object Object]". See pipeline.ts toUserFriendlyError.
describe('toUserFriendlyError', () => {
  it('never surfaces "[object Object]" for a non-Error object', () => {
    const result = toUserFriendlyError({ some: 'object' })
    expect(result.message).not.toContain('[object Object]')
  })

  it('uses a string .message on an error-like object and classifies it', () => {
    const result = toUserFriendlyError({ message: 'Request failed with status 429 rate limit' })
    expect(result.message).not.toContain('[object Object]')
    expect(result.message).toMatch(/API-Limit|Limit/i)
  })

  it('extracts a nested SDK-style error message (error.message)', () => {
    const result = toUserFriendlyError({ error: { message: 'invalid api key provided' } })
    expect(result.message).not.toContain('[object Object]')
    expect(result.message).toMatch(/API-Key/i)
  })

  it('extracts a deeply nested response.data.error.message', () => {
    const result = toUserFriendlyError({ response: { data: { error: { message: 'HTTP 404 not found' } } } })
    expect(result.message).not.toContain('[object Object]')
    expect(result.message).toMatch(/nicht gefunden|404/i)
  })

  it('preserves Error.message classification', () => {
    const result = toUserFriendlyError(new Error('fetch failed: ECONNREFUSED'))
    expect(result.message).toMatch(/Verbindungsfehler/i)
  })

  it('falls back to a clean German message for an opaque object', () => {
    const result = toUserFriendlyError({ a: 1, b: 2, c: 3 })
    expect(result.message).not.toContain('[object Object]')
    expect(result.message.length).toBeGreaterThan(10)
  })

  it('handles null and undefined without crashing or "[object Object]"', () => {
    expect(toUserFriendlyError(null).message).not.toContain('[object Object]')
    expect(toUserFriendlyError(undefined).message).not.toContain('[object Object]')
  })
})

function ytDlpError(stderr: string, url = 'https://www.tiktok.com/@a/video/7000000000000000001') {
  const cmd = `yt-dlp --write-info-json -o /tmp/rezepti/job-1/x -- ${url}`
  return Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), { cmd, stderr, code: 1 })
}

describe('yt-dlp errors', () => {
  it.each([
    ['ERROR: [TikTok] 1: Unexpected response from webpage request', /TikTok blockiert/],
    ['ERROR: [TikTok] 1: Your IP address is blocked from accessing this post', /TikTok blockiert/],
    ['ERROR: [youtube] a: Sign in to confirm you’re not a bot', /YouTube blockiert/],
    ['ERROR: [Instagram] a: Instagram sent an empty media response. Then use --cookies', /Instagram zeigt .* nur nach Anmeldung/],
    ['ERROR: Unsupported URL: https://www.facebook.com/login.php?next=x', /nur nach Anmeldung/],
    ['ERROR: [youtube] a: Sign in to confirm your age. This video may be inappropriate', /nur nach Anmeldung/],
    ['ERROR: [youtube] a: Private video. Sign in if you have been granted access', /ist privat/],
    ['ERROR: [youtube] a: Video unavailable. This video has been removed', /gelöscht/],
    ['ERROR: [Instagram] a: No video formats found!; please report this issue', /nur mit Bildern/],
    ['yt-dlp: error: no such option: --comments-limit', /gerade nicht abgerufen/],
    ['ERROR: [facebook] 1: Something entirely new', /Facebook konnte gerade nicht/],
  ])('%s', (stderr, expected) => {
    expect(toUserFriendlyError(ytDlpError(stderr)).message).toMatch(expected)
  })

  it('is not misled by numbers in the URL', () => {
    const url = 'https://www.tiktok.com/@private/video/401'
    const { message, hint } = toUserFriendlyError(ytDlpError(`ERROR: [TikTok] 429: Something new ${url}`, url))
    expect(message).toMatch(/TikTok konnte gerade nicht/)
    expect(hint).not.toBe('byok')
  })

  it('reports a timeout and a missing yt-dlp', () => {
    expect(toUserFriendlyError(Object.assign(ytDlpError(''), { killed: true })).message).toMatch(/zu lange/)
    const missing = Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT', path: 'yt-dlp' })
    expect(toUserFriendlyError(missing).message).toMatch(/gerade nicht abgerufen/)
  })
})

describe('AI service errors', () => {
  const describeStatus = (status: number | undefined, ownKey = false, code?: string) =>
    toUserFriendlyError(new AiServiceError({ status, code, message: 'internal english text' }, ownKey))

  it('does not blame the user for a retired model or a broken server key', () => {
    for (const result of [describeStatus(404, false, 'model_not_found'), describeStatus(401)]) {
      expect(result.message).toMatch(/gerade nicht verfügbar/)
      expect(result.hint).toMatch(/Problem melden/)
    }
  })
  it('points to the settings when the own key is rejected', () => {
    expect(describeStatus(401, true)).toMatchObject({ hint: 'byok', message: expect.stringMatching(/Dein Groq API-Key/) })
  })
  it('explains limits and outages', () => {
    expect(describeStatus(429)).toMatchObject({ hint: 'byok', message: expect.stringMatching(/Limit/) })
    expect(describeStatus(503).message).toMatch(/antwortet gerade nicht/)
    expect(describeStatus(undefined).message).toMatch(/antwortet gerade nicht/)
  })
})

describe('other errors', () => {
  it.each([
    ['HTTP 401 beim Abrufen von https://example.com', /erlaubt kein automatisches/],
    ['HTTP 429 beim Abrufen von https://example.com', /Website begrenzt/],
    ['HTTP 503 beim Abrufen von https://example.com', /Störung/],
    ['Cookidoo login: requestId nicht gefunden', /Anmeldung bei Cookidoo/],
  ])('%s', (raw, expected) => {
    expect(toUserFriendlyError(new Error(raw)).message).toMatch(expected)
  })
  it('never shows technical text', () => {
    const { message } = toUserFriendlyError(new Error("ENOENT: no such file, open '/tmp/rezepti/job-1/x'"))
    expect(message).toMatch(/unerwarteter Fehler/)
    expect(message).not.toMatch(/tmp|ENOENT/)
  })
  it('rejects an empty recipe but keeps a partial one', () => {
    expect(() => assertRecipeFound({ ingredients: [], steps: [] })).toThrow(/Kein Rezept/)
    expect(() => assertRecipeFound({ ingredients: ['1 Ei'], steps: [] })).not.toThrow()
  })
  it('mentions the comments only when the recipe is said to be there', () => {
    expect(noRecipeError('Das Rezept findet ihr in den Kommentaren').message).toMatch(/Kommentaren/)
    expect(noRecipeError('Tolles Rezept! Schreibt es in die Kommentare').message).toMatch(/Kein Rezept/)
  })
})
