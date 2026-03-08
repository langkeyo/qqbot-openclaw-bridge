require('dotenv').config()
const http = require('http')
const https = require('https')
const { createMockAdapter } = require('./adapter/mockAdapter')
const { createMessageBridge } = require('./bridge/messageBridge.js')
const { startOneBotHttpServer } = require('./bridge/httpServer.js')
const { sendOneBotReply } = require('./bridge/sendOneBotReply.js')
const {
  createGatewayClient,
  askGateway
} = require('./bridge/openclawGateway.js')
const { botConfig } = require('./config/botConfig.js')
const { REPLY_MAP } = require('./config/replyMap.js')
const { UN_SUPPORT_MSG, FIRST_SEEN_MSG } = require('./config/replies.js')

const fs = require('fs')
const path = require('path')

const knownUsers = new Set()
const recentEventMap = new Map()
const pendingPlaceholderMap = new Map()
let lastActiveUserId = null

const MAX_IMAGE_BYTES = 5 * 1024 * 1024

function fetchBuffer(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http
    const req = lib.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(fetchBuffer(res.headers.location))
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`http ${res.statusCode}`))
      }
      const len = Number(res.headers['content-length'] || 0)
      if (len && len > MAX_IMAGE_BYTES) {
        res.resume()
        return reject(new Error('image too large'))
      }
      const chunks = []
      let total = 0
      res.on('data', (chunk) => {
        total += chunk.length
        if (total > MAX_IMAGE_BYTES) {
          res.destroy()
          return reject(new Error('image too large'))
        }
        chunks.push(chunk)
      })
      res.on('end', () => resolve({
        buffer: Buffer.concat(chunks),
        contentType: res.headers['content-type'] || 'image/jpeg'
      }))
    })
    req.on('error', reject)
    req.setTimeout(10000, () => {
      req.destroy(new Error('timeout'))
    })
  })
}

function parseCqCodeToSegments(message) {
  const segments = []
  message.replace(/\[CQ:([^,\]]+)([^\]]*)\]/g, (_, type, rest) => {
    const data = Object.fromEntries(
      String(rest)
        .split(',')
        .filter(Boolean)
        .map((pair) => {
          const [k, v] = pair.split('=')
          return [k, v]
        })
    )
    segments.push({ type, data })
    return ''
  })
  return segments
}

function extractAttachments(rawMessage) {
  const list = []
  if (rawMessage == null) return list
  const decodeHtml = (val) =>
    typeof val === 'string' ? val.replace(/&amp;/g, '&') : val
  const pushImage = (data = {}) => {
    const url = decodeHtml(data.url)
    const file = decodeHtml(data.file)
    if (typeof url === 'string' || typeof file === 'string') {
      const fileId = typeof file === 'string'
        ? new URL(file, 'http://x.local').searchParams.get('fileid')
        : null
      list.push({ url, file, fileId })
    }
  }
  if (Array.isArray(rawMessage)) {
    for (const seg of rawMessage) {
      const type = seg?.type || seg?.kind
      if (type === 'image') {
        pushImage(seg?.data)
      }
    }
  } else if (typeof rawMessage === 'string' && rawMessage.includes('[CQ:')) {
    const segments = parseCqCodeToSegments(rawMessage)
    for (const seg of segments) {
      if (seg.type === 'image') {
        pushImage(seg?.data)
      }
    }
  }
  return list
}

function onebotGetImage(file) {
  const payload = JSON.stringify({ file })
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 5700,
        path: '/get_image',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload)
        }
      },
      (res) => {
        let body = ''
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () => {
          if (!res.statusCode.toString().startsWith('2')) {
            return reject(new Error(`get_image http ${res.statusCode}`))
          }
          try {
            const data = JSON.parse(body)
            const info = data?.data || {}
            if (info.url || info.file || info.path || info.base64) {
              return resolve(info)
            }
            console.log('[image] get_image raw:', body)
            return reject(new Error('get_image missing url'))
          } catch (err) {
            console.log('[image] get_image parse failed:', body)
            reject(err)
          }
        })
      }
    )
    req.on('error', reject)
    req.write(payload)
    req.end()
  })
}

async function buildImageAttachments(list) {
  const results = []
  for (const item of list) {
    const urlCandidate = item?.url && String(item.url).startsWith('http') ? item.url : null
    let info = null

    const fileId = item?.fileId
    if (fileId) {
      try {
        info = await onebotGetImage(fileId)
      } catch (err) {
        console.log('[image] get_image(fileId) failed:', err.message)
      }
    }

    if (!info && !urlCandidate && item?.file) {
      try {
        info = await onebotGetImage(item.file)
      } catch (err) {
        console.log('[image] get_image failed:', err.message)
      }
    }

    const url = urlCandidate || info?.url
    const filePath = info?.file || info?.path
    if (info?.base64) {
      results.push({ mimeType: info.mimeType || 'image/jpeg', content: info.base64 })
      continue
    }

    if (filePath && fs.existsSync(filePath)) {
      try {
        const buffer = fs.readFileSync(filePath)
        results.push({ mimeType: 'image/jpeg', content: buffer.toString('base64') })
        continue
      } catch (err) {
        console.log('[image] read file failed:', err.message)
      }
    }

    if (!url) continue
    try {
      const { buffer, contentType } = await fetchBuffer(url)
      results.push({ mimeType: contentType, content: buffer.toString('base64') })
    } catch (err) {
      console.log('[image] download failed:', url, err.message)
    }
  }
  return results
}

async function handleOneBotEvent(oneBotEvent) {
  console.log('[OneBot Event]', oneBotEvent)

  if (
    oneBotEvent.post_type !== 'message' ||
    oneBotEvent.message_type !== 'private'
  ) {
    return
  }

  lastActiveUserId = oneBotEvent.user_id

  if (oneBotEvent.message_id) {
    const dedupeKey = `mid:${oneBotEvent.message_id}`
    const now = Date.now()
    const lastAt = recentEventMap.get(dedupeKey) || 0
    if (now - lastAt < 3000) {
      console.log(`[dedupe] skip duplicated event key=${dedupeKey}`)
      return
    }
    recentEventMap.set(dedupeKey, now)
    for (const [key, ts] of recentEventMap.entries()) {
      if (now - ts > 15000) recentEventMap.delete(key)
    }
  }

  const rawMessage = oneBotEvent.raw_message ?? oneBotEvent.message
  const plainText = parseRawMessageToText(rawMessage)
  const imageUrls = extractAttachments(rawMessage)
  const isMessageValid = checkMessageValid(plainText)

  if (!isMessageValid) {
    console.log(
      `[qq->gateway] userId=${oneBotEvent.user_id} text=<invalid>, fallback=${UN_SUPPORT_MSG}`
    )
    return askGateway(UN_SUPPORT_MSG, { userId: oneBotEvent.user_id })
  }

  const isFirstSeen = isFirstSeenUser(oneBotEvent.user_id)
  const outgoingText = plainText

  console.log(
    `[qq->gateway] userId=${oneBotEvent.user_id} text=${outgoingText}`
  )

  let attachments = []
  if (imageUrls.length) {
    attachments = await buildImageAttachments(imageUrls)
  }

  const pureImageText = outgoingText.replace(/\[图片[^\]]*\]/g, '').trim()
  if (imageUrls.length > 0 && attachments.length === 0 && !pureImageText) {
    console.log('[qq->gateway] image only but no attachments, skip reply')
    return
  }

  const isLongText = outgoingText.length >= 120
  const shouldPlaceholder = imageUrls.length > 0 || isLongText

  if (shouldPlaceholder) {
    sendOneBotReply(oneBotEvent.user_id, '收到，思考中 ⏳')
      .then(() => {
        pendingPlaceholderMap.set(oneBotEvent.user_id, { sent: true })
        console.log('[qq->qq] placeholder sent')
      })
      .catch((err) => {
        console.log('[qq->qq] placeholder failed:', err.message)
      })
  } else {
    pendingPlaceholderMap.set(oneBotEvent.user_id, { sent: false })
  }

  askGateway(outgoingText, { userId: oneBotEvent.user_id, isFirstSeen }, attachments)
}

function checkMessageValid(message) {
  if (typeof message !== 'string' || message.trim() === '') {
    return false
  }

  return true
}

function isFirstSeenUser(userId) {
  if (!knownUsers.has(userId)) {
    knownUsers.add(userId)
    return true
  }

  return false
}

function buildReplyText(message) {
  return REPLY_MAP[message] || UN_SUPPORT_MSG
}

function parseRawMessageToText(rawMessage) {
  if (rawMessage == null) return ''

  if (typeof rawMessage === 'string') {
    const trimmed = rawMessage.trim()
    // 兼容 CQ 码格式（如 [CQ:image,...]）
    if (trimmed.includes('[CQ:')) return parseCqCodeToText(trimmed)
    return trimmed
  }

  // OneBot 消息段数组格式
  if (Array.isArray(rawMessage)) {
    const parts = rawMessage.map((seg) => segmentToText(seg))
    return parts.join('').trim()
  }

  // 兼容对象消息
  if (typeof rawMessage === 'object') {
    if (rawMessage.text) return String(rawMessage.text).trim()
    if (rawMessage.message) return parseRawMessageToText(rawMessage.message)
  }

  return String(rawMessage).trim()
}

function parseCqCodeToText(message) {
  return message.replace(/\[CQ:([^,\]]+)([^\]]*)\]/g, (_, type, rest) => {
    const data = Object.fromEntries(
      String(rest)
        .split(',')
        .filter(Boolean)
        .map((pair) => {
          const [k, v] = pair.split('=')
          return [k, v]
        })
    )
    return segmentToText({ type, data })
  })
}

function segmentToText(seg) {
  if (!seg || typeof seg !== 'object') return ''
  const type = seg.type || seg.kind || 'unknown'
  const data = seg.data || {}

  if (type === 'text') return String(data.text || '')
  if (type === 'image') {
    const ref = data.url || data.file || data.id || ''
    return ref ? `[图片:${ref}]` : '[图片]'
  }
  if (type === 'file') {
    const name = data.name || data.file || ''
    return name ? `[文件:${name}]` : '[文件]'
  }
  if (type === 'voice' || type === 'record') {
    const ref = data.url || data.file || data.id || ''
    return ref ? `[语音:${ref}]` : '[语音]'
  }
  if (type === 'video') {
    const ref = data.url || data.file || data.id || ''
    return ref ? `[视频:${ref}]` : '[视频]'
  }
  if (type === 'at') {
    const qq = data.qq || data.user_id || ''
    return qq ? `@${qq}` : '@'
  }
  if (type === 'reply') {
    const id = data.id || data.message_id || ''
    return id ? `[回复:${id}]` : '[回复]'
  }
  if (type === 'face' || type === 'emoji') {
    const id = data.id || data.name || ''
    return id ? `[表情:${id}]` : '[表情]'
  }
  if (type === 'share') {
    const title = data.title || data.content || '分享'
    const url = data.url || ''
    return url ? `[分享:${title}] ${url}` : `[分享:${title}]`
  }
  if (type === 'contact') {
    const kind = data.type || 'contact'
    const id = data.id || data.qq || ''
    return `[名片:${kind}${id ? ':' + id : ''}]`
  }
  if (type === 'location') {
    const title = data.title || data.name || '位置'
    const addr = data.address || ''
    return addr ? `[位置:${title}] ${addr}` : `[位置:${title}]`
  }
  if (type === 'forward') return '[转发]'
  if (type === 'music') {
    const title = data.title || data.name || '音乐'
    const url = data.url || ''
    return url ? `[音乐:${title}] ${url}` : `[音乐:${title}]`
  }
  if (type === 'json' || type === 'xml') return `[${type}]`
  if (type === 'poke') return '[戳一戳]'
  if (type === 'dice') return '[骰子]'
  if (type === 'rps') return '[猜拳]'
  return `[${type}]`
}

function setupHeartbeatInbox() {
  const inboxDir = path.join(__dirname, '.inbox')
  const inboxFile = path.join(inboxDir, 'heartbeat.txt')
  if (!fs.existsSync(inboxDir)) fs.mkdirSync(inboxDir, { recursive: true })
  if (!fs.existsSync(inboxFile)) fs.writeFileSync(inboxFile, '')

  let lastSize = fs.statSync(inboxFile).size
  fs.watchFile(inboxFile, { interval: 1000 }, () => {
    try {
      const stat = fs.statSync(inboxFile)
      if (stat.size <= lastSize) return
      const stream = fs.createReadStream(inboxFile, {
        start: lastSize,
        end: stat.size
      })
      let data = ''
      stream.on('data', (chunk) => (data += chunk.toString()))
      stream.on('end', async () => {
        lastSize = stat.size
        const lines = data.split(/\r?\n/).filter(Boolean)
        for (const line of lines) {
          if (!lastActiveUserId) {
            console.log('[heartbeat] no lastActiveUserId, skip')
            continue
          }
          try {
            await sendOneBotReply(lastActiveUserId, line)
            console.log('[heartbeat->qq] sent:', line)
          } catch (err) {
            console.log('[heartbeat->qq] failed:', err.message)
          }
        }
      })
    } catch (err) {
      console.log('[heartbeat] inbox watch error:', err.message)
    }
  })
}

function main() {
  console.log('[Bot] starting mock runtime...')
  setupHeartbeatInbox()
  startOneBotHttpServer(5701, handleOneBotEvent)
  const adapter = createMockAdapter()
  createMessageBridge(adapter, botConfig, handleOneBotEvent)
  createGatewayClient({
    onReply: async ({ userId, replyText }) => {
      console.log(`[gateway->qq] userId=${userId} replyText=${replyText}`)
      pendingPlaceholderMap.delete(userId)
      try {
        await sendOneBotReply(userId, replyText || UN_SUPPORT_MSG)
      } catch (error) {
        console.error('[sendOneBotReply] failed:', error)
      }
    }
  })
  // adapter.emitMockMessage({ userId: 1, text: 'hi' })
  // adapter.emitMockMessage({ userId: 1, text: 'hello' })
  // adapter.emitMockMessage({ userId: 2, text: '' })
}

main()
