// 跨平台 CLI 路径解析与安全子进程执行（供 discovery 与 quota 共用）。
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'
import { getUserHome } from './config.ts'

const execFileAsync = promisify(execFile)

export type ResolveBinOptions = {
  platform?: string
  env?: Record<string, string | undefined>
  execPath?: string
  home?: string
  exists?: (path: string) => boolean
}

export type ExecCliOptions = {
  timeout?: number
  maxBuffer?: number
  signal?: AbortSignal
}

/**
 * 优先定位随 Orca 宿主打包的原生 CLI，避免 Windows 插件 Worker 的 cwd 落在应用安装目录
 * （含桌面主程序 `Orca.exe`）时，裸调用 `orca` 被 Windows 大小写不敏感地优先匹配到
 * `.\Orca.exe`，并在 `ELECTRON_RUN_AS_NODE=1` 下把子命令当 JS 脚本执行而报错。
 */
export function resolveOrcaBin(opts: ResolveBinOptions = {}): string {
  const env = opts.env ?? process.env
  const fromEnv = env.ORCA_CLI_COMMAND?.trim()
  if (fromEnv) return fromEnv

  const platform = opts.platform ?? process.platform
  const execPath = opts.execPath ?? process.execPath
  const exists = opts.exists ?? existsSync
  const pathApi = platform === 'win32' ? win32 : posix

  if (execPath) {
    const execDir = pathApi.dirname(execPath)
    const bundled =
      platform === 'win32'
        ? pathApi.join(execDir, 'resources', 'bin', 'orca.exe')
        : platform === 'darwin'
          ? pathApi.join(execDir, '..', 'Resources', 'bin', 'orca')
          : pathApi.join(execDir, 'resources', 'bin', 'orca')
    if (exists(bundled)) return bundled
  }

  if (platform === 'win32') {
    const pathValue = env.PATH || env.Path || ''
    const dirs = pathValue
      .split(';')
      .map((entry: string) => entry.trim().replace(/^"|"$/g, ''))
      .filter(Boolean)

    // 优先原生 orca.exe，避免 .cmd 经 cmd.exe 转发；同时跳过桌面主程序目录
    for (const dir of dirs) {
      const candidate = pathApi.join(dir, 'orca.exe')
      if (exists(candidate) && !exists(pathApi.join(dir, 'resources', 'bin', 'orca.exe'))) {
        return candidate
      }
    }
    for (const dir of dirs) {
      const candidate = pathApi.join(dir, 'orca.cmd')
      if (exists(candidate)) return candidate
    }
    return 'orca.exe'
  }

  return 'orca'
}

export function resolveAgyBin(opts: ResolveBinOptions = {}): string {
  const env = opts.env ?? process.env
  const fromEnv = env.AGY_COMMAND?.trim()
  if (fromEnv) return fromEnv

  const platform = opts.platform ?? process.platform
  const home = opts.home ?? getUserHome()
  const exists = opts.exists ?? existsSync
  const pathApi = platform === 'win32' ? win32 : posix

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || pathApi.join(home, 'AppData', 'Local')
    const installed = pathApi.join(localAppData, 'agy', 'bin', 'agy.exe')
    return exists(installed) ? installed : 'agy'
  }

  const installed = pathApi.join(home, '.local', 'bin', 'agy')
  return exists(installed) ? installed : 'agy'
}

/**
 * 统一执行外部 CLI：在 Windows 下固定隐藏控制台窗口，将 cwd 切离宿主安装目录以防命中
 * 同目录同名可执行文件，并在调用 `.cmd` / `.bat` 包装脚本时显式启用 shell。
 */
export async function execCliFile(
  bin: string,
  args: string[],
  opts: ExecCliOptions = {}
): Promise<{ stdout: string; stderr: string }> {
  const home = getUserHome()
  const cwd = existsSync(home) ? home : undefined
  const needsWinShell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(bin)
  const { stdout, stderr } = await execFileAsync(bin, args, {
    timeout: opts.timeout,
    maxBuffer: opts.maxBuffer,
    signal: opts.signal,
    cwd,
    windowsHide: true,
    ...(needsWinShell ? { shell: true } : {})
  })
  return {
    stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
    stderr: typeof stderr === 'string' ? stderr : String(stderr ?? '')
  }
}

const ERROR_HEADLINE_RE = /^(?:[A-Za-z_$][\w$]*Error|Error|Fatal|Exception|panic)(?:\s*\[[^\]]+\])?:\s*\S/i
const STDERR_NOISE_RE =
  /^(?:Node\.js v\d|at\s+|[\^~{}[\],;]+$|(?:code|errno|syscall|path|requireStack):|node:internal\/|throw err;?$)/i

/** 从多行 stderr（含 Node.js 堆栈与版本尾行）提取最有诊断价值的一行错误摘要。 */
export function extractStderrSummary(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length === 0) return ''

  const headline = lines.find((line) => ERROR_HEADLINE_RE.test(line))
  if (headline) return headline

  const meaningful = lines.filter((line) => !STDERR_NOISE_RE.test(line))
  if (meaningful.length > 0) return meaningful[meaningful.length - 1]

  return lines[0]
}
