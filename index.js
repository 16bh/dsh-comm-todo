/**
 * dsh-comm-todo — Host half.
 *
 * Reads a folder synced between machines (default: ~/Comm) and exposes it to the
 * web client over a loopback-only HTTP route.
 *
 * On-disk protocol (owned by the user, never rewritten by this plugin):
 *   <root>/todo/<YYYYMMDD>-<from>-to-<to>-<topic>.md   open items
 *   <root>/todo/done/<same name>                       archived items
 * Everything this plugin remembers lives outside the synced folder, in
 * ~/.dsh/comm-todo/, so the synced tree stays append-only.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'

export const name = 'dsh-comm-todo'
export const inject = ['webServer', 'connection']

const ROUTE = '/comm-todo/api'
const STATE_DIR = join(homedir(), '.dsh', 'comm-todo')
const CONFIG_FILE = join(STATE_DIR, 'config.json')
const READ_FILE = join(STATE_DIR, 'read.json')
const DISPATCH_FILE = join(STATE_DIR, 'dispatched.json')
const DEFAULT_ROOT = join(homedir(), 'Comm')
const DONE_LIMIT = 30
const BODY_LIMIT = 20000

const DEVICE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/

function expandHome(input) {
  if (typeof input !== 'string' || input === '') return ''
  if (input === '~') return homedir()
  if (input.startsWith('~/')) return join(homedir(), input.slice(2))
  return input
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJson(file, value) {
  mkdirSync(STATE_DIR, { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

function readConfig() {
  const raw = readJson(CONFIG_FILE, null)
  const config = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    device: typeof config.device === 'string' ? config.device : '',
    root: typeof config.root === 'string' ? config.root : '',
    showDone: config.showDone === true,
  }
}

function readMarks() {
  const raw = readJson(READ_FILE, null)
  const read = raw !== null && typeof raw === 'object' && typeof raw.read === 'object' && raw.read !== null ? raw.read : {}
  return { read }
}

/** 投递记录：id -> { sessionId, at }。用来保证同一条待办不会重复建会话。 */
function readDispatched() {
  const raw = readJson(DISPATCH_FILE, null)
  const dispatched = raw !== null && typeof raw === 'object' && typeof raw.dispatched === 'object' && raw.dispatched !== null
    ? raw.dispatched
    : {}
  return { dispatched }
}

/** 用主机名的第一段作为默认别名，过滤成合法字符；拿不到就留空让用户自己填。 */
function defaultDevice() {
  const first = String(hostname() || '').toLowerCase().split('.')[0]
  const alias = first.replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 32)
  return DEVICE_RE.test(alias) ? alias : ''
}

function resolveRoot(config) {
  const configured = expandHome(config.root)
  return configured === '' ? DEFAULT_ROOT : configured
}

function stripQuotes(value) {
  const text = String(value).trim()
  if (text.length >= 2 && ((text[0] === '"' && text.endsWith('"')) || (text[0] === "'" && text.endsWith("'")))) {
    return text.slice(1, -1)
  }
  return text
}

function parseFrontmatter(text) {
  if (!text.startsWith('---')) return null
  const end = text.indexOf('\n---', 3)
  if (end === -1) return null
  const head = text.slice(3, end)
  let body = text.slice(end + 4)
  if (body.startsWith('\n')) body = body.slice(1)
  const data = {}
  for (const line of head.split('\n')) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim())
    if (match !== null) data[match[1]] = stripQuotes(match[2])
  }
  return { data, body }
}

function firstHeading(body) {
  const match = /^#\s+(.+)$/m.exec(body)
  return match === null ? '' : match[1].trim()
}

function titleFromName(fileName) {
  let stem = fileName.endsWith('.md') ? fileName.slice(0, -3) : fileName
  stem = stem.replace(/^\d{8}-/, '')
  stem = stem.replace(/^[A-Za-z0-9_-]+-to-[A-Za-z0-9_-]+-/, '')
  return stem === '' ? fileName : stem
}

function isoOrNull(value) {
  if (typeof value !== 'string' || value === '') return null
  const stamp = Date.parse(value)
  return Number.isNaN(stamp) ? null : new Date(stamp).toISOString()
}

function readRecord(root, absPath, relPath) {
  let text
  let stat
  try {
    text = readFileSync(absPath, 'utf8')
    stat = statSync(absPath)
  } catch {
    return null
  }
  const fm = parseFrontmatter(text)
  const data = fm === null ? {} : fm.data
  let body = fm === null ? text : fm.body
  if (body.length > BODY_LIMIT) body = body.slice(0, BODY_LIMIT)
  const created = isoOrNull(data.created) ?? new Date(stat.mtimeMs).toISOString()
  const heading = firstHeading(body)
  return {
    id: relPath,
    path: join(root, 'todo', relPath),
    name: relPath,
    title: heading === '' ? titleFromName(relPath) : heading,
    type: typeof data.type === 'string' ? data.type : 'todo',
    from: typeof data.from === 'string' ? data.from : '',
    to: typeof data.to === 'string' ? data.to : '',
    created,
    mtime: new Date(stat.mtimeMs).toISOString(),
    body,
  }
}

function listMarkdown(dir, prefix) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const files = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!entry.name.endsWith('.md')) continue
    files.push(prefix === '' ? entry.name : prefix + '/' + entry.name)
  }
  return files
}

function compareNewestFirst(left, right) {
  const a = Date.parse(left.created) || 0
  const b = Date.parse(right.created) || 0
  if (a !== b) return b - a
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
}

function scan(config) {
  const root = resolveRoot(config)
  const device = config.device === '' ? defaultDevice() : config.device
  const todoDir = join(root, 'todo')
  const doneDir = join(todoDir, 'done')

  if (!existsSync(todoDir)) {
    return {
      ok: true,
      device,
      deviceSource: config.device === '' ? 'hostname' : 'config',
      root,
      showDone: config.showDone,
      available: false,
      error: 'todo folder not found: ' + todoDir,
      incoming: [],
      outgoing: [],
      done: [],
      doneTotal: 0,
      peers: [],
      unread: 0,
    }
  }

  const marks = readMarks()
  const dispatchedMarks = readDispatched().dispatched
  const incoming = []
  const outgoing = []
  const peers = new Set()
  let unread = 0

  for (const relPath of listMarkdown(todoDir, '')) {
    const record = readRecord(root, join(todoDir, relPath), relPath)
    if (record === null) continue
    if (record.from !== '' && record.from !== device) peers.add(record.from)
    if (record.to !== '' && record.to !== device) peers.add(record.to)
    const seen = typeof marks.read[relPath] === 'string'
    record.read = seen
    const sent = dispatchedMarks[relPath]
    record.dispatched = sent !== null && typeof sent === 'object' && typeof sent.sessionId === 'string'
      ? { sessionId: sent.sessionId, at: typeof sent.at === 'string' ? sent.at : null }
      : null
    if (device !== '' && record.to === device) {
      if (!seen) unread += 1
      incoming.push(record)
    } else if (device !== '' && record.from === device) {
      outgoing.push(record)
    }
  }

  const done = []
  for (const relPath of listMarkdown(doneDir, 'done')) {
    const record = readRecord(root, join(doneDir, relPath.slice('done/'.length)), relPath)
    if (record === null) continue
    done.push(record)
  }

  incoming.sort(compareNewestFirst)
  outgoing.sort(compareNewestFirst)
  done.sort(compareNewestFirst)

  peers.delete(device)

  return {
    ok: true,
    device,
    deviceSource: config.device === '' ? 'hostname' : 'config',
    root,
    showDone: config.showDone,
    available: true,
    error: '',
    incoming,
    outgoing,
    done: config.showDone ? done.slice(0, DONE_LIMIT) : [],
    doneTotal: done.length,
    peers: Array.from(peers).sort(),
    unread,
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 1024 * 1024) {
        rejectPromise(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim() === '') {
        resolvePromise({})
        return
      }
      try {
        const value = JSON.parse(text)
        resolvePromise(value !== null && typeof value === 'object' ? value : {})
      } catch {
        rejectPromise(new Error('request body is not valid JSON'))
      }
    })
    req.on('error', rejectPromise)
  })
}

function isValidId(id) {
  return typeof id === 'string' && id !== '' && !id.includes('/') && !id.includes('\\') && !id.includes('..')
}

function completeItem(config, id) {
  if (!isValidId(id)) throw new Error('invalid id')
  const root = resolveRoot(config)
  const source = join(root, 'todo', id)
  const targetDir = join(root, 'todo', 'done')
  if (!existsSync(source)) throw new Error('todo not found: ' + id)
  mkdirSync(targetDir, { recursive: true })
  let target = join(targetDir, id)
  if (existsSync(target)) {
    const stem = id.endsWith('.md') ? id.slice(0, -3) : id
    const suffix = id.endsWith('.md') ? '.md' : ''
    target = join(targetDir, stem + '-' + Date.now() + suffix)
  }
  renameSync(source, target)
  return target
}

/** 投递记录会随已完成的待办一起过期，写入时顺手清掉已经不在 todo/ 里的条目。 */
function pruneDispatched(root, dispatched) {
  const alive = new Set(listMarkdown(join(root, 'todo'), ''))
  for (const key of Object.keys(dispatched)) {
    if (!alive.has(key)) delete dispatched[key]
  }
  return dispatched
}

function admissionFor(ctx) {
  const refused = (verdict) => verdict !== null && typeof verdict === 'object' && 'rejection' in verdict
  return (req) => {
    let connection
    try {
      connection = ctx.connection ?? ctx.get?.('connection')
    } catch {
      connection = undefined
    }
    if (connection === undefined || connection === null) return false
    let authentication
    try {
      authentication = ctx.get?.('connection.authentication')
    } catch {
      authentication = undefined
    }
    if (typeof connection.requestRejection === 'function') {
      return connection.requestRejection(req) === undefined
    }
    if (typeof connection.admit === 'function') {
      return !refused(connection.admit(req, authentication))
    }
    return false
  }
}

export function apply(ctx) {
  mkdirSync(STATE_DIR, { recursive: true })
  const isAdmitted = admissionFor(ctx)

  const handler = async (req, res) => {
    if (!isAdmitted(req)) {
      sendJson(res, 403, { ok: false, error: { code: 'forbidden', message: '这个接口仅对本机 DSH 界面开放' } })
      return
    }
    const url = new URL(req.url, 'http://dsh.local')
    const sub = url.pathname.slice(ROUTE.length)
    const method = req.method === undefined ? 'GET' : req.method.toUpperCase()

    try {
      if (method === 'GET' && sub === '/state') {
        sendJson(res, 200, { ok: true, state: scan(readConfig()) })
        return
      }

      if (method === 'POST' && sub === '/config') {
        const body = await readBody(req)
        const next = readConfig()
        if (typeof body.device === 'string') {
          const device = body.device.trim()
          if (device !== '' && !DEVICE_RE.test(device)) {
            sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'device alias allows letters, digits, - and _ only' } })
            return
          }
          next.device = device
        }
        if (typeof body.showDone === 'boolean') next.showDone = body.showDone
        if (typeof body.root === 'string') {
          const root = expandHome(body.root.trim())
          if (root !== '' && !existsSync(join(root, 'todo'))) {
            sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'no todo folder under: ' + join(root, 'todo') } })
            return
          }
          next.root = root
        }
        writeJson(CONFIG_FILE, next)
        sendJson(res, 200, { ok: true, state: scan(readConfig()) })
        return
      }

      if (method === 'POST' && sub === '/read') {
        const body = await readBody(req)
        const marks = readMarks()
        const stamp = new Date().toISOString()
        if (body.all === true) {
          const root = resolveRoot(readConfig())
          for (const relPath of listMarkdown(join(root, 'todo'), '')) marks.read[relPath] = stamp
        } else {
          const ids = Array.isArray(body.ids) ? body.ids : []
          for (const id of ids) {
            if (typeof id === 'string' && id !== '') marks.read[id] = stamp
          }
        }
        writeJson(READ_FILE, marks)
        sendJson(res, 200, { ok: true, state: scan(readConfig()) })
        return
      }

      if (method === 'POST' && sub === '/dispatch') {
        const body = await readBody(req)
        if (!isValidId(body.id)) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid id: ' + String(body.id) } })
          return
        }
        if (typeof body.sessionId !== 'string' || body.sessionId === '') {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid sessionId' } })
          return
        }
        const config = readConfig()
        const root = resolveRoot(config)
        // 先把投递记录落盘：客户端重试或重复点击时靠它判断「已经投过」。
        const marks = readDispatched()
        const existing = marks.dispatched[body.id]
        if (existing !== null && typeof existing === 'object' && typeof existing.sessionId === 'string') {
          // 先到先得：两个窗口同时点同一条时只保留第一次的记录，后来的拿回同一个 sessionId。
          sendJson(res, 200, { ok: true, duplicate: true, sessionId: existing.sessionId, state: scan(config) })
          return
        }
        marks.dispatched[body.id] = { sessionId: body.sessionId, at: new Date().toISOString() }
        writeJson(DISPATCH_FILE, { dispatched: pruneDispatched(root, marks.dispatched) })
        // 已投递即视为已读，避免红点一直挂着。
        const read = readMarks()
        read.read[body.id] = new Date().toISOString()
        writeJson(READ_FILE, read)
        sendJson(res, 200, { ok: true, state: scan(config) })
        return
      }

      if (method === 'POST' && sub === '/complete') {
        const body = await readBody(req)
        if (!isValidId(body.id)) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid id: ' + String(body.id) } })
          return
        }
        const moved = completeItem(readConfig(), body.id)
        const marks = readMarks()
        if (typeof body.id === 'string') delete marks.read[body.id]
        writeJson(READ_FILE, marks)
        const dispatched = readDispatched()
        if (typeof body.id === 'string') delete dispatched.dispatched[body.id]
        writeJson(DISPATCH_FILE, { dispatched: pruneDispatched(resolveRoot(readConfig()), dispatched.dispatched) })
        sendJson(res, 200, { ok: true, moved, state: scan(readConfig()) })
        return
      }

      sendJson(res, 404, { ok: false, error: { code: 'not-found', message: 'unknown endpoint: ' + url.pathname } })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      sendJson(res, 500, { ok: false, error: { code: 'internal', message } })
    }
  }

  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: ROUTE, handler }), 'comm-todo: http route')
}
