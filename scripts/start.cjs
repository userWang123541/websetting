/**
 * 启动生产构建。
 * 某些宿主环境（例如从 Electron 应用内打开的终端）会注入 ELECTRON_RUN_AS_NODE=1，
 * 这会让 electron.exe 以纯 Node 模式执行 main 文件而不创建窗口。这里显式清理它。
 */
const { spawn } = require('node:child_process')
const path = require('node:path')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const electron = require('electron')
const appPath = path.join(__dirname, '..')
const args = process.argv.slice(2)

const child = spawn(electron, [appPath, ...args], { stdio: 'inherit', env })
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
child.on('error', (error) => {
  console.error('无法启动 Electron：', error)
  process.exit(1)
})
