const http = require('http')

function sendOneBotReply(userId, replyMessage) {
  const safeMessage = formatForQQ(replyMessage)
  const payload = JSON.stringify({ user_id: userId, message: safeMessage })

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 5700,
        path: '/send_private_msg',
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
          console.log('status:', res.statusCode)
          console.log('body:', body)
          if (res.statusCode.toString().startsWith('2'))
            resolve({ statusCode: res.statusCode, body })
          else
            reject(
              new Error(`send_private_msg failed: ${res.statusCode} ${body}`)
            )
        })
      }
    )

    req.on('error', (err) => {
      reject(err)
    })

    req.write(payload)
    req.end()
  })
}

function formatForQQ(message) {
  let text = String(message ?? '')

  // 处理代码块/行内代码
  text = text.replace(/```[\s\S]*?```/g, (m) => {
    const inner = m.replace(/```/g, '')
    return inner.trim()
  })
  text = text.replace(/`([^`]+)`/g, '$1')

  // 处理标题/强调/列表
  text = text.replace(/^#{1,6}\s+/gm, '')
  text = text.replace(/\*\*(.*?)\*\*/g, '$1')
  text = text.replace(/\*(.*?)\*/g, '$1')
  text = text.replace(/__([^_]+)__/g, '$1')
  text = text.replace(/_([^_]+)_/g, '$1')
  text = text.replace(/^\s*[-*+]\s+/gm, '• ')
  text = text.replace(/^\s*\d+\.\s+/gm, (m) => m.trim() + ' ')

  // 处理链接
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')

  // 收敛空行
  text = text.replace(/\n{3,}/g, '\n\n')
  return text.trim()
}

module.exports = { sendOneBotReply }
