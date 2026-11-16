/** 开发模式启动，同样清理宿主注入的 ELECTRON_RUN_AS_NODE。 */
const { spawn } = require('node:child_process')
const path = require('node:path')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const bin = path.join(__dirname, '..', 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
const child = spawn(process.execPath, [bin, 'dev', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env
})
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
child.on('error', (error) => {
  console.error('无法启动开发服务器：', error)
  process.exit(1)
})
