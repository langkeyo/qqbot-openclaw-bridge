const listeners = []

function createMockAdapter() {
  const onMessage = (listener) => {
    listeners.push(listener)
  }
  const emitMockMessage = (rawMessage) => {
    listeners.forEach((cb) => cb(rawMessage))
  }
  return { onMessage, emitMockMessage }
}

module.exports = {
  createMockAdapter
}
