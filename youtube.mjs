export class YouTubeApiError extends Error {
  constructor(message, status, reason) {
    super(message)
    this.status = status
    this.reason = reason
  }
}

export function createYouTubeClient(networkFetch = (...args) => fetch(...args)) {
  async function request(token, endpoint, params = {}, options = {}) {
    const url = new URL(`https://www.googleapis.com/${endpoint}`)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    const headers = { authorization: `Bearer ${token}` }
    let body = options.body
    if (options.json) { headers['content-type'] = 'application/json'; body = JSON.stringify(options.json) }
    if (options.contentType) headers['content-type'] = options.contentType
    const method = options.method ?? 'GET'
    let response
    for (let attempt = 0; ; attempt++) {
      try {
        response = await networkFetch(url, { method, headers, body })
      } catch (error) {
        const code = error.cause?.code
        const detail = typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : ''
        throw new Error(`YouTube ${method} ${endpoint}: ${error.message}${detail}`, { cause: error })
      }
      if (method !== 'GET' || ![500, 502, 503, 504].includes(response.status) || attempt >= 2) break
      console.error(`YouTube ${method} ${endpoint} returned HTTP ${response.status}; retrying.`)
      await new Promise(resolve => setTimeout(resolve, 1000 * (2 ** attempt)))
    }
    const text = await response.text()
    let data
    try { data = text ? JSON.parse(text) : {} } catch { throw new Error(`YouTube ${method} ${endpoint} returned non-JSON (HTTP ${response.status}).`) }
    if (!response.ok) {
      const reason = data.error?.errors?.[0]?.reason
      const detail = reason ? ` (${reason})` : ''
      const retryHint = response.status === 429 && endpoint === 'upload/youtube/v3/thumbnails/set'
        ? ' Thumbnail uploads are rate-limited; wait before rerunning. Saved progress will be retained.'
        : ''
      throw new YouTubeApiError(`YouTube ${method} ${endpoint} HTTP ${response.status}${detail}: ${data.error?.message ?? 'Request failed'}${retryHint}`, response.status, reason)
    }
    return data
  }

  async function listAll(token, endpoint, params) {
    const items = []
    let pageToken
    do {
      const page = await request(token, endpoint, { ...params, maxResults: '50', ...(pageToken ? { pageToken } : {}) })
      items.push(...(page.items ?? []))
      pageToken = page.nextPageToken
    } while (pageToken)
    return items
  }
  return { request, listAll }
}

export const { request, listAll } = createYouTubeClient()
