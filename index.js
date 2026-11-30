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
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { basename, join } from 'node:path'

export const name = 'dsh-comm-todo'
export const inject = ['webServer', 'connection', 'commands']

const ROUTE = '/comm-todo/api'
const STATE_DIR = join(homedir(), '.dsh', 'comm-todo')
const CONFIG_FILE = join(STATE_DIR, 'config.json')
const READ_FILE = join(STATE_DIR, 'read.json')
const DISPATCH_FILE = join(STATE_DIR, 'dispatched.json')
const DEFAULT_ROOT = join(homedir(), 'Comm')
const DONE_LIMIT = 30
const BODY_LIMIT = 20000
const TITLE_LIMIT = 80
/** 抢占记录的有效期：客户端建会话期间别的窗口不该重复建，超时后允许重来。 */
const CLAIM_TTL_MS = 10 * 60 * 1000

const DEVICE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
/** frontmatter 里每个设备一行的键名：session-<设备别名>。 */
const SESSION_KEY_RE = /^session-([A-Za-z0-9][A-Za-z0-9_-]{0,31})$/
const THREAD_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{5,127}$/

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

/** 从 frontmatter 收出「设备 → 会话 id」映射；键名统一是 session-<别名>。 */
function sessionsFrom(data) {
  const sessions = {}
  for (const key of Object.keys(data)) {
    const match = SESSION_KEY_RE.exec(key)
    if (match === null) continue
    const value = data[key]
    if (typeof value !== 'string' || value === '') continue
    if (!SESSION_ID_RE.test(value)) continue
    sessions[match[1]] = value
  }
  return sessions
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
    thread: typeof data.thread === 'string' && THREAD_RE.test(data.thread) ? data.thread : '',
    sessions: sessionsFrom(data),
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
  const entries = []
  for (const relPath of listMarkdown(todoDir, '')) {
    entries.push({ relPath, abs: join(todoDir, relPath), where: 'todo' })
  }
  for (const relPath of listMarkdown(doneDir, 'done')) {
    entries.push({ relPath, abs: join(doneDir, relPath.slice('done/'.length)), where: 'done' })
  }

  const records = []
  for (const entry of entries) {
    const record = readRecord(root, entry.abs, entry.relPath)
    if (record === null) continue
    record.read = typeof marks.read[entry.relPath] === 'string'
    const sent = dispatchStateOf(dispatchedMarks[entry.relPath])
    record.dispatched = sent !== null && sent.status === 'done'
      ? { sessionId: sent.sessionId, at: sent.at === '' ? null : sent.at }
      : null
    // 别的窗口正在建会话时这条算「处理中」，按钮不该再让人点一次。
    record.pendingDispatch = entry.where === 'todo' && sent !== null && sent.status === 'pending' && claimFresh(sent)
    record.boundSession = device !== '' && typeof record.sessions[device] === 'string' ? record.sessions[device] : null
    records.push({ record, where: entry.where })
  }

  // 文件里的 session-<本机> 行只有「回复」和 /todo 才会写；对端若是直接写文件的
  // agent，就永远不会有这一行。所以再按 thread 兜一层：本机在这个线程里处理过
  // 的任何一条，其会话都可以拿来续，同一件事在本机只用一个会话。
  // 同一个线程可能在本机留下多个会话（旧的那个被归档了就会重开一个），所以这里保留
  // 全部候选并按时间倒序排；客户端从新到旧挑第一个还能用的，而不是只看最新那个。
  const threadHistory = new Map()
  for (const item of records) {
    const record = item.record
    if (record.thread === '') continue
    const candidates = []
    // 来源一：本机曾经处理过这个线程里的某条待办。
    if (record.dispatched !== null) {
      candidates.push({ sessionId: record.dispatched.sessionId, at: record.dispatched.at === null ? '' : record.dispatched.at })
    }
    // 来源二：本机发出的待办里自己那行 session-<本机>。面板跟 /todo 写文件都会带上它，
    // 少了这一路，「本机只发过、没处理过」的线程就汇总不出任何会话，收到对端回复时只能重开。
    if (typeof record.sessions[device] === 'string') {
      candidates.push({ sessionId: record.sessions[device], at: record.created })
    }
    const list = threadHistory.get(record.thread) === undefined ? [] : threadHistory.get(record.thread)
    for (const candidate of candidates) {
      if (!list.some((entry) => entry.sessionId === candidate.sessionId)) list.push(candidate)
    }
    threadHistory.set(record.thread, list)
  }
  for (const list of threadHistory.values()) {
    list.sort((left, right) => (String(left.at) < String(right.at) ? 1 : (String(left.at) > String(right.at) ? -1 : 0)))
  }
  for (const item of records) {
    const record = item.record
    const history = record.thread !== '' && threadHistory.has(record.thread) ? threadHistory.get(record.thread) : []
    record.threadSessionList = record.boundSession === null ? history : []
    record.threadSession = record.threadSessionList.length > 0 ? record.threadSessionList[0].sessionId : null
  }

  const incoming = []
  const outgoing = []
  const done = []
  const peers = new Set()
  let unread = 0
  for (const item of records) {
    const record = item.record
    if (record.from !== '' && record.from !== device) peers.add(record.from)
    if (record.to !== '' && record.to !== device) peers.add(record.to)
    if (item.where === 'done') {
      done.push(record)
    } else if (device !== '' && record.to === device) {
      if (!record.read) unread += 1
      incoming.push(record)
    } else if (device !== '' && record.from === device) {
      outgoing.push(record)
    }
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
  return { path: target, key: 'done/' + basename(target) }
}

/** 投递记录会随已完成的待办一起过期，写入时顺手清掉已经不在 todo/ 里的条目。 */
function pruneDispatched(root, dispatched) {
  const alive = new Set(listMarkdown(join(root, 'todo'), ''))
  // 完成后的记录改成 done/<name> 键继续保留，否则这条线索就再也接不上原来的会话。
  for (const name of listMarkdown(join(root, 'todo', 'done'), 'done')) alive.add(name)
  for (const key of Object.keys(dispatched)) {
    if (!alive.has(key)) delete dispatched[key]
  }
  return dispatched
}

/** 投递记录的两种形态：pending（已抢占，会话还没建出来）与 done（会话 id 已落盘）。 */
function dispatchStateOf(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const at = typeof raw.at === 'string' ? raw.at : ''
  if (typeof raw.sessionId === 'string' && raw.sessionId !== '') {
    return { status: 'done', sessionId: raw.sessionId, claimId: typeof raw.claimId === 'string' ? raw.claimId : '', at }
  }
  if (typeof raw.claimId === 'string' && raw.claimId !== '') {
    return { status: 'pending', sessionId: '', claimId: raw.claimId, at }
  }
  return null
}

function claimFresh(state) {
  const stamp = Date.parse(state.at)
  if (Number.isNaN(stamp)) return false
  const age = Date.now() - stamp
  return age >= 0 && age < CLAIM_TTL_MS
}

/** 文件名前缀用的本地日期：20261130。 */
function stamp(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return String(date.getFullYear()) + month + day
}

/** created 写成带时区偏移的本地时间，另一台机器一眼看得出谁先谁后。 */
function isoLocal(date) {
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  const pad = (value) => String(Math.floor(value)).padStart(2, '0')
  return String(date.getFullYear()) + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
    + sign + pad(abs / 60) + ':' + pad(abs % 60)
}

/** 文件名里的主题段只取 ASCII，中文标题退化成 todo，标题本身仍留在正文里。 */
function slugify(text) {
  const ascii = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (ascii === '') return 'todo'
  return ascii.slice(0, 40).replace(/-+$/, '')
}

function titleOf(body) {
  const lines = String(body).split('\n')
  for (const line of lines) {
    const clean = line.replace(/^#+\s*/, '').trim()
    if (clean !== '') return clean.slice(0, TITLE_LIMIT)
  }
  return 'todo'
}

/** 写一条新待办。文件名撞车时加序号，绝不覆盖已有文件。 */
function writeTodoFile(root, options) {
  const todoDir = join(root, 'todo')
  mkdirSync(todoDir, { recursive: true })
  const now = new Date()
  const base = stamp(now) + '-' + options.from + '-to-' + options.to + '-' + slugify(options.title)
  let name = base + '.md'
  let counter = 2
  while (existsSync(join(todoDir, name))) {
    name = base + '-' + String(counter) + '.md'
    counter += 1
    if (counter > 50) throw new Error('too many todos share this name today: ' + base)
  }
  const lines = [
    '---',
    'type: todo',
    'thread: ' + options.thread,
    'from: ' + options.from,
    'to: ' + options.to,
    'created: ' + isoLocal(now),
  ]
  const sessions = options.sessions !== null && typeof options.sessions === 'object' ? options.sessions : {}
  for (const device of Object.keys(sessions).sort()) {
    const id = sessions[device]
    if (!DEVICE_RE.test(device)) continue
    if (typeof id !== 'string' || !SESSION_ID_RE.test(id)) continue
    lines.push('session-' + device + ': ' + id)
  }
  lines.push('---', '', '# ' + options.title, '')
  if (typeof options.body === 'string' && options.body.trim() !== '') lines.push(options.body.trim(), '')
  writeFileSync(join(todoDir, name), lines.join('\n'), 'utf8')
  return name
}

/** 按 thread 把散在 todo/ 与 done/ 里的会话映射合并起来，后写的文件覆盖先写的。 */
function collectThreadSessions(root, thread) {
  if (thread === '') return {}
  const found = []
  for (const relPath of listMarkdown(join(root, 'todo'), '')) {
    found.push({ abs: join(root, 'todo', relPath), relPath })
  }
  for (const relPath of listMarkdown(join(root, 'todo', 'done'), 'done')) {
    found.push({ abs: join(root, 'todo', relPath), relPath })
  }
  const records = []
  for (const entry of found) {
    const record = readRecord(root, entry.abs, entry.relPath)
    if (record === null) continue
    if (record.thread !== thread) continue
    records.push(record)
  }
  records.sort((left, right) => (Date.parse(left.created) || 0) - (Date.parse(right.created) || 0))
  const sessions = {}
  for (const record of records) {
    for (const device of Object.keys(record.sessions)) sessions[device] = record.sessions[device]
  }
  return sessions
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

      // 抢占：客户端先在这里占住一条待办，再去建会话，最后用 /dispatch 回填。
      // 两步分开是为了避免两个窗口都建出会话、其中一个变成没人引用的孤儿。
      if (method === 'POST' && sub === '/claim') {
        const body = await readBody(req)
        if (!isValidId(body.id)) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid id: ' + String(body.id) } })
          return
        }
        const config = readConfig()
        const marks = readDispatched()
        const existing = dispatchStateOf(marks.dispatched[body.id])
        if (existing !== null && existing.status === 'done') {
          sendJson(res, 200, { ok: true, duplicate: 'done', sessionId: existing.sessionId })
          return
        }
        if (existing !== null && existing.status === 'pending' && claimFresh(existing)) {
          sendJson(res, 200, { ok: true, duplicate: 'pending', claimId: existing.claimId })
          return
        }
        const claimId = randomUUID()
        marks.dispatched[body.id] = { claimId, at: new Date().toISOString() }
        writeJson(DISPATCH_FILE, { dispatched: pruneDispatched(resolveRoot(config), marks.dispatched) })
        sendJson(res, 200, { ok: true, claimId })
        return
      }

      // 放弃抢占：建会话失败时把位置还回去，别人还能接着点。
      if (method === 'POST' && sub === '/release') {
        const body = await readBody(req)
        if (!isValidId(body.id)) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid id: ' + String(body.id) } })
          return
        }
        const config = readConfig()
        const marks = readDispatched()
        const existing = dispatchStateOf(marks.dispatched[body.id])
        if (existing !== null && existing.status === 'pending'
          && typeof body.claimId === 'string' && body.claimId !== '' && existing.claimId === body.claimId) {
          delete marks.dispatched[body.id]
          writeJson(DISPATCH_FILE, { dispatched: pruneDispatched(resolveRoot(config), marks.dispatched) })
        }
        sendJson(res, 200, { ok: true, state: scan(config) })
        return
      }

      if (method === 'POST' && sub === '/dispatch') {
        const body = await readBody(req)
        if (!isValidId(body.id)) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid id: ' + String(body.id) } })
          return
        }
        if (typeof body.sessionId !== 'string' || !SESSION_ID_RE.test(body.sessionId)) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid sessionId' } })
          return
        }
        const config = readConfig()
        const root = resolveRoot(config)
        // 先把投递记录落盘：客户端重试或重复点击时靠它判断「已经投过」。
        const marks = readDispatched()
        const existing = dispatchStateOf(marks.dispatched[body.id])
        if (existing !== null && existing.status === 'done') {
          // 先到先得：两个窗口同时点同一条时只保留第一次的记录，后来的拿回同一个 sessionId。
          sendJson(res, 200, { ok: true, duplicate: true, sessionId: existing.sessionId, state: scan(config) })
          return
        }
        if (existing !== null && existing.status === 'pending'
          && typeof body.claimId === 'string' && body.claimId !== '' && existing.claimId !== body.claimId) {
          sendJson(res, 409, { ok: false, error: { code: 'conflict', message: 'another window claimed this todo' } })
          return
        }
        marks.dispatched[body.id] = {
          sessionId: body.sessionId,
          claimId: typeof body.claimId === 'string' ? body.claimId : '',
          at: new Date().toISOString(),
        }
        writeJson(DISPATCH_FILE, { dispatched: pruneDispatched(root, marks.dispatched) })
        // 已投递即视为已读，避免红点一直挂着。
        const read = readMarks()
        read.read[body.id] = new Date().toISOString()
        writeJson(READ_FILE, read)
        sendJson(res, 200, { ok: true, state: scan(config) })
        return
      }

      // 回复：新写一条文件，继承这条链的 thread 与全部已知会话映射，只覆盖本机那一行。
      if (method === 'POST' && sub === '/reply') {
        const body = await readBody(req)
        const config = readConfig()
        const device = config.device === '' ? defaultDevice() : config.device
        if (device === '') {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'set a device alias first' } })
          return
        }
        const root = resolveRoot(config)
        if (!existsSync(join(root, 'todo'))) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'no todo folder under: ' + join(root, 'todo') } })
          return
        }
        const to = typeof body.to === 'string' ? body.to.trim() : ''
        if (!DEVICE_RE.test(to)) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid peer alias: ' + to } })
          return
        }
        if (to === device) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'peer cannot be this device' } })
          return
        }
        const text = typeof body.body === 'string' ? body.body.trim() : ''
        if (text === '') {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'reply body is empty' } })
          return
        }
        const requested = typeof body.thread === 'string' ? body.thread.trim() : ''
        if (requested !== '' && !THREAD_RE.test(requested)) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid thread: ' + requested } })
          return
        }
        const thread = requested === '' ? randomUUID() : requested
        const sessions = requested === '' ? {} : collectThreadSessions(root, requested)
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
        if (SESSION_ID_RE.test(sessionId)) sessions[device] = sessionId
        const name = writeTodoFile(root, { from: device, to, title: titleOf(text), body: text, thread, sessions })
        sendJson(res, 200, { ok: true, id: name, state: scan(readConfig()) })
        return
      }

      if (method === 'POST' && sub === '/complete') {
        const body = await readBody(req)
        if (!isValidId(body.id)) {
          sendJson(res, 400, { ok: false, error: { code: 'bad-request', message: 'invalid id: ' + String(body.id) } })
          return
        }
        const moved = completeItem(readConfig(), body.id)
        // 已读与投递记录跟着文件改名成 done/<name>，而不是删掉：已完成条目仍要显示
        // 「已投递」，回复时也要能带上本机原来的会话 id。
        const marks = readMarks()
        if (typeof marks.read[body.id] === 'string') {
          marks.read[moved.key] = marks.read[body.id]
          delete marks.read[body.id]
        }
        writeJson(READ_FILE, marks)
        const dispatched = readDispatched()
        if (dispatched.dispatched[body.id] !== undefined) {
          dispatched.dispatched[moved.key] = dispatched.dispatched[body.id]
          delete dispatched.dispatched[body.id]
        }
        writeJson(DISPATCH_FILE, { dispatched: pruneDispatched(resolveRoot(readConfig()), dispatched.dispatched) })
        sendJson(res, 200, { ok: true, moved: moved.path, state: scan(readConfig()) })
        return
      }

      sendJson(res, 404, { ok: false, error: { code: 'not-found', message: 'unknown endpoint: ' + url.pathname } })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      sendJson(res, 500, { ok: false, error: { code: 'internal', message } })
    }
  }

  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: ROUTE, handler }), 'comm-todo: http route')

  // /todo <对端> <正文>：建待办的同时把当前会话登记成 session-<本机>，
  // 对端处理时直接回到这个会话，同一件事不用反复开新会话。
  ctx.effect(() => ctx.commands.register({
    name: 'todo',
    description: '给另一台设备建一条待办，并绑定当前会话',
    input: { hint: '<对端别名> <正文>' },
    recordInput: false,
    handler: ({ agent, rawInput }) => {
      const config = readConfig()
      const device = config.device === '' ? defaultDevice() : config.device
      if (device === '') return { kind: 'error', text: '先设置本机别名（待办面板 → 设置）' }
      const root = resolveRoot(config)
      if (!existsSync(join(root, 'todo'))) {
        return { kind: 'error', text: '找不到 todo 目录：' + join(root, 'todo') }
      }
      const text = String(rawInput ?? '').trim()
      const match = /^(\S+)\s+([\s\S]+)$/.exec(text)
      if (match === null) return { kind: 'error', text: '用法：/todo <对端别名> <正文>' }
      const peer = match[1].replace(/^to:/, '')
      if (!DEVICE_RE.test(peer)) return { kind: 'error', text: '对端别名只能是字母、数字、- 和 _' }
      if (peer === device) return { kind: 'error', text: '对端不能是本机（' + device + '）' }
      const body = match[2].trim()
      const sessions = {}
      const sessionId = typeof agent === 'object' && agent !== null && typeof agent.id === 'string' ? agent.id : ''
      if (SESSION_ID_RE.test(sessionId)) sessions[device] = sessionId
      const name = writeTodoFile(root, {
        from: device,
        to: peer,
        title: titleOf(body),
        body,
        thread: randomUUID(),
        sessions,
      })
      return { kind: 'success', text: '已创建 todo/' + name }
    },
  }), 'comm-todo: /todo command')
}
