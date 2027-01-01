const broadcasts = []

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input)
  let value
  if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') {
    value = { access_token: 'test-token', expires_in: 3600, refresh_token: 'test-refresh-token' }
  } else if (url.hostname === 'www.googleapis.com') {
    const endpoint = url.pathname
    const method = options.method ?? 'GET'
    if (endpoint.endsWith('/channels')) value = { items: [{ id: 'channel', snippet: { title: 'Test channel' } }] }
    else if (endpoint.endsWith('/liveStreams')) value = { items: [{ id: 'stream', snippet: { title: 'Test stream' }, contentDetails: { isReusable: true }, status: { streamStatus: 'inactive' } }] }
    else if (endpoint.endsWith('/liveBroadcasts') && method === 'GET') {
      const id = url.searchParams.get('id')
      value = { items: id ? broadcasts.filter(item => item.id === id) : broadcasts }
    }
    else if (endpoint.endsWith('/liveBroadcasts') && method === 'POST') {
      const body = JSON.parse(options.body)
      const id = `video${broadcasts.length + 1}`
      broadcasts.push({ id, snippet: { ...body.snippet, channelId: 'channel' }, status: { ...body.status, lifeCycleStatus: 'ready' }, contentDetails: {} })
      value = { id }
    } else if (endpoint.endsWith('/liveBroadcasts') && method === 'PUT') {
      const body = JSON.parse(options.body)
      const broadcast = broadcasts.find(item => item.id === body.id)
      Object.assign(broadcast.snippet, body.snippet)
      if (body.status) Object.assign(broadcast.status, body.status)
      value = broadcast
    } else if (endpoint.endsWith('/liveBroadcasts') && method === 'DELETE') {
      const index = broadcasts.findIndex(item => item.id === url.searchParams.get('id'))
      if (index < 0) throw new Error('Broadcast not found')
      broadcasts.splice(index, 1)
      return new Response(null, { status: 204 })
    } else if (endpoint.endsWith('/liveBroadcasts/bind')) {
      broadcasts.find(item => item.id === url.searchParams.get('id')).contentDetails.boundStreamId = url.searchParams.get('streamId')
      value = {}
    } else if (endpoint.endsWith('/videos') && method === 'GET') {
      value = { items: [{ id: url.searchParams.get('id'), status: {
        privacyStatus: 'unlisted', embeddable: true, publicStatsViewable: true, license: 'youtube'
      } }] }
    } else if (endpoint.endsWith('/thumbnails/set') && method === 'POST') value = {}
    else if (method === 'PUT') value = {}
    else throw new Error(`Unexpected mocked endpoint: ${endpoint} ${method}`)
  } else throw new Error(`Unexpected mocked network host: ${url.hostname}`)
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
}
