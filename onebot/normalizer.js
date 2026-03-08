function createOneBotEvent(rawMessage, botConfig) {
  return {
    time: Math.floor(Date.now() / 1000),
    self_id: botConfig.botUin,
    post_type: 'message',
    message_type: 'private',
    user_id: rawMessage.userId,
    message: rawMessage.text,
    raw_message: rawMessage.text
  }
}

module.exports = { createOneBotEvent }
