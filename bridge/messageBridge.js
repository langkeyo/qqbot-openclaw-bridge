const { createOneBotEvent } = require('../onebot/normalizer.js')

function createMessageBridge(adapter, botConfig, handleOneBotEvent) {
  adapter.onMessage((rawMessage) => {
    const oneBotEvent = createOneBotEvent(rawMessage, botConfig)
    handleOneBotEvent(oneBotEvent)
  })
}

module.exports = { createMessageBridge }
