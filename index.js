require('dotenv').config()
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

const knownUsers = new Set()
const recentEventMap = new Map()
const pendingPlaceholderMap = new Map()

async function handleOneBotEvent(oneBotEvent) {
  console.log('[OneBot Event]', oneBotEvent)

  if (
    oneBotEvent.post_type !== 'message' ||
    oneBotEvent.message_type !== 'private'
  ) {
    return
  }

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

  const plainText = parseRawMessageToText(
    oneBotEvent.raw_message ?? oneBotEvent.message
  )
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

  // 延迟占位：如果回复很快就不发，避免刷屏
  const placeholderTimer = setTimeout(() => {
    sendOneBotReply(oneBotEvent.user_id, '收到，思考中 ⏳')
      .then(() => {
        pendingPlaceholderMap.set(oneBotEvent.user_id, { sent: true })
        console.log('[qq->qq] placeholder sent')
      })
      .catch((err) => {
        console.log('[qq->qq] placeholder failed:', err.message)
      })
  }, 600)

  pendingPlaceholderMap.set(oneBotEvent.user_id, {
    timer: placeholderTimer,
    sent: false
  })

  askGateway(outgoingText, { userId: oneBotEvent.user_id, isFirstSeen })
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

function main() {
  console.log('[Bot] starting mock runtime...')
  startOneBotHttpServer(5701, handleOneBotEvent)
  const adapter = createMockAdapter()
  createMessageBridge(adapter, botConfig, handleOneBotEvent)
  createGatewayClient({
    onReply: async ({ userId, replyText }) => {
      console.log(`[gateway->qq] userId=${userId} replyText=${replyText}`)
      const pending = pendingPlaceholderMap.get(userId)
      if (pending?.timer) {
        clearTimeout(pending.timer)
      }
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
