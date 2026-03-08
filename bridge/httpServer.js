const http = require('http')

function startOneBotHttpServer(port, onOneBotEvent) {
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/onebot/event') {
      let rawBody = ''
      //   const expectedSignature = 'demo-signature'
      //   const signature = req.headers['x-signature']

      //   if (signature !== expectedSignature) {
      //     res.statusCode = 401
      //     res.setHeader('Content-Type', 'application/json')
      //     return res.end(
      //       JSON.stringify({ ok: false, error: 'invalid signature' })
      //     )
      //   }

      req.on('data', (chunk) => {
        rawBody += chunk
      })

      req.on('end', () => {
        try {
          const oneBotEvent = JSON.parse(rawBody || '{}')
          onOneBotEvent(oneBotEvent)

          res.statusCode = 200
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: true }))
        } catch (error) {
          res.statusCode = 400
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ ok: false, error: 'invalid json' }))
        }
      })
    } else {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify({ ok: false, error: 'not found' }))
    }
  })

  server.listen(port, () => {
    console.log(`server is running on http://localhost:${port}`)
  })

  return server
}

module.exports = { startOneBotHttpServer }
