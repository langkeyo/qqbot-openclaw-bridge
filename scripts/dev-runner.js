const { spawn } = require('child_process')
const chokidar = require('chokidar')

let child = null
let restarting = false
let crashTimes = []

function startChild() {
  child = spawn('node', ['index.js'], {
    stdio: 'inherit',
    env: process.env,
  })

  child.on('exit', (code, signal) => {
    if (restarting) return
    const now = Date.now()
    crashTimes = crashTimes.filter((t) => now - t < 60_000)
    if (code !== 0) crashTimes.push(now)

    const tooMany = crashTimes.length >= 5
    const delay = tooMany ? 10_000 : 2_000
    console.log(
      `[dev-runner] child exited (code=${code}, signal=${signal}), restart in ${
        delay / 1000
      }s`
    )
    setTimeout(startChild, delay)
  })
}

function restartChild(reason) {
  if (restarting) return
  restarting = true
  console.log(`[dev-runner] restart: ${reason}`)

  if (child) {
    child.once('exit', () => {
      restarting = false
      startChild()
    })
    child.kill('SIGTERM')
    setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {}
    }, 3000)
  } else {
    restarting = false
    startChild()
  }
}

startChild()

const watcher = chokidar.watch(['**/*.js'], {
  ignored: [
    '**/node_modules/**',
    '**/.git/**',
    '**/LagrangeOneBot/**',
    '**/.tmp/**'
  ],
  ignoreInitial: true,
})

const debounce = (() => {
  let timer = null
  return (fn, ms) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(fn, ms)
  }
})()

watcher.on('all', (event, path) => {
  debounce(() => restartChild(`${event}: ${path}`), 300)
})
