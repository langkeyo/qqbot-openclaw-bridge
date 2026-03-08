const WebSocket = require('ws')
const crypto = require('crypto')
const fs = require('fs')

let ws
let agentSeq = 1
const pendingMap = new Map()
let wsReady = false
let reconnectTimer = null
let reconnectDelay = 1000
const maxReconnectDelay = 15000
const sendQueue = []
const maxQueueSize = 100

function createGatewayClient({ onReply }) {
  function connect() {
    ws = new WebSocket('ws://127.0.0.1:18789')

    ws.on('open', () => {
      wsReady = true
      reconnectDelay = 1000
      console.log('[gateway] ws open')
      flushQueue()
    })

    ws.on('message', (data) => {
      console.log('server reply:', data.toString())
      handleGatewayMessage(data, onReply)
    })

    ws.on('error', (error) => {
      console.log('error: ', error)
    })

    ws.on('close', () => {
      wsReady = false
      console.log('connection is closed')
      scheduleReconnect(connect)
    })
  }

  connect()
  return ws
}

function requireEnv(name) {
  const value = process.env[name]
  if (!value) throw new Error(`[gateway] missing env ${name}`)
  return value
}

function buildConnectParams(nonce) {
  const params = {
    minProtocol: 3,
    maxProtocol: 3,
    client: {
      id: 'gateway-client',
      version: '0.0.1',
      platform: 'win',
      mode: 'backend'
    },
    role: 'operator',
    scopes: ['operator.admin', 'operator.approvals', 'operator.pairing'],
    caps: [],
    commands: [],
    permissions: {},
    auth: {
      token: requireEnv('OPENCLAW_GATEWAY_TOKEN')
    },
    locale: 'zh-CN',
    userAgent: 'qqbot-bridge/0.1',
    device: {
      id: requireEnv('OPENCLAW_DEVICE_ID'),
      publicKey: requireEnv('OPENCLAW_DEVICE_PUBLIC_KEY'),
      signature: '',
      signedAt: Date.now(),
      nonce
    }
  }
  const payload = signV2Payload(params)
  return payload
}

function base64url(buf) {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

function signV2Payload(params) {
  const privateKeyPem = JSON.parse(
    fs.readFileSync('C:/Users/Lenovo/.openclaw/identity/device.json', 'utf8')
  ).privateKeyPem

  const payload = [
    'v2',
    params.device.id,
    params.client.id,
    params.client.mode,
    params.role,
    params.scopes.join(','),
    String(params.device.signedAt),
    params.auth.token || '',
    params.device.nonce
  ].join('|')

  const key = crypto.createPrivateKey(privateKeyPem)
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), key)
  params.device.signature = base64url(sig)
  return params
}

function sendConnect(ws, params) {
  console.log('[gateway] connect sent')

  // 带参数请求
  safeSend(
    JSON.stringify({
      type: 'req',
      id: '1',
      method: 'connect',
      params
    })
  )
}

function handleGatewayMessage(raw, onReply) {
  const frame = JSON.parse(raw.toString())

  if (frame.type === 'event' && frame.event === 'connect.challenge') {
    console.log('[gateway] challenge received')

    const nonce = frame.payload.nonce
    const connectParams = buildConnectParams(nonce)

    sendConnect(ws, connectParams)
  }

  if (frame.type === 'res' && frame.id === '1') {
    if (frame.ok) {
      console.log('[gateway] connect ok=true')
      //   sendAgent(ws, 'ping: OpenClaw WS probe')
    } else {
      console.log(
        `[gateway] connect failed: ${frame.error?.code} ${frame.error?.message}`
      )
    }
  }
  //   else if (frame.type === 'res' && frame.id === 'agent-1') {
  //     const replyText = frame.payload?.result?.payloads?.[0]?.text || ''
  //     onReply(replyText)
  //     console.log(`[gateway] replyText=${replyText}`)
  //     console.log(`agent runId=${frame.payload?.runId}`)
  //     sendAgentWait(ws, frame.payload?.runId)
  //   }
  else if (frame.type === 'res' && frame.id === 'req-002') {
    console.log(frame.payload)
  } else if (frame.type === 'res' && frame.id.startsWith('agent-')) {
    const context = pendingMap.get(frame.id)
    const replyText = frame.payload?.result?.payloads?.[0]?.text || ''
    if (!replyText) {
      return
    }
    if (context && onReply) onReply({ ...context, replyText })
    pendingMap.delete(frame.id)
  }
}

function sendAgent(ws, messageText) {
  console.log('[gateway] agent sent')
  safeSend(
    JSON.stringify({
      type: 'req',
      id: 'agent-1',
      method: 'agent',
      params: {
        message: messageText || 'ping: OpenClaw WS probe',
        sessionKey: 'agent:main:main',
        idempotencyKey: 'req-001'
      }
    })
  )
}

/**
 *
 * @param {WebSocket} ws
 * @param {*} runId
 */
function sendAgentWait(ws, runId) {
  console.log('[gateway] agent.wait sent')
  safeSend(
    JSON.stringify({
      type: 'req',
      id: 'req-002',
      method: 'agent.wait',
      params: { runId, timeoutMs: 10000 }
    })
  )
}

function askGateway(messageText, context, attachments) {
  const requestId = 'agent-' + agentSeq++
  pendingMap.set(requestId, {
    ...context,
    userId: context.userId ?? `tmpId${agentSeq}`
  })
  const params = {
    message: messageText,
    sessionKey: 'agent:main:main',
    idempotencyKey: requestId
  }
  if (attachments && attachments.length) {
    params.attachments = attachments
  }
  safeSend(
    JSON.stringify({
      type: 'req',
      id: requestId,
      method: 'agent',
      params
    })
  )
}

function safeSend(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !wsReady) {
    if (sendQueue.length >= maxQueueSize) sendQueue.shift()
    sendQueue.push(payload)
    return
  }
  ws.send(payload)
}

function flushQueue() {
  if (!ws || ws.readyState !== WebSocket.OPEN || !wsReady) return
  while (sendQueue.length) {
    ws.send(sendQueue.shift())
  }
}

function scheduleReconnect(connectFn) {
  if (reconnectTimer) return
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    reconnectDelay = Math.min(maxReconnectDelay, reconnectDelay * 1.5)
    connectFn()
  }, reconnectDelay)
}

module.exports = {
  createGatewayClient,
  askGateway
}
