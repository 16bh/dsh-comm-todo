/**
 * dsh-comm-todo — client half.
 *
 * Two entry points sharing one data source:
 *   - a "待办" chip in the session header that opens the docked right sidebar
 *   - a chip in the session header carrying the unread badge (header.utilities),
 *     which opens the same panel as a popover so the red dot is reachable
 *     without leaving the conversation.
 *
 * Data comes from the Host half over a loopback-only HTTP route.
 */
window.__ModuleLoader__.load({
  id: 'dsh-comm-todo',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect

    /** 齿轮图标：内联 SVG，描边用 currentColor，跟随宿主主题色。 */
    function GearIcon() {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 12, cy: 12, r: 3 }),
        h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1.08-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1.08 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' }))
    }

    const NS = 'comm-todo'
    const API = '/comm-todo/api'
    const POLL_MS = 5000

    const zh = {
      'view.label': '待办',
      'chip.label': '待办',
      'chip.title': '跨机待办',
      'panel.title': '跨机待办',
      'panel.device': '本机',
      'panel.peer': '对端',
      'panel.refresh': '刷新',
      'panel.settings': '设置',
      'panel.hideSettings': '收起设置',
      'panel.close': '关闭',
      'guide.description': '接收与发出跨机待办',
      'section.incoming': '收到的待办',
      'section.outgoing': '我发出的待办',
      'section.done': '已完成',
      'section.doneTotal': '共 {n} 条（默认不展示）',
      'empty.incoming': '没有收到的待办',
      'empty.outgoing': '没有发出的待办',
      'empty.done': '还没有已完成的待办',
      'action.dispatch': '处理',
      'action.dispatchAll': '一键处理未读',
      'action.complete': '完成',
      'action.readAll': '全部已读',
      'action.openSession': '打开会话',
      'action.save': '保存',
      'field.device': '设备别名',
      'field.deviceHint': '例如 laptop / desktop，两台机器不能用同一个名字',
      'field.root': '同步目录',
      'field.rootHint': '包含 todo/ 的目录，推荐用 Obsidian vault 里的一个目录（坚果云等同步）',
      'field.showDone': '展示已完成待办',
      'field.showDoneHint': '打开后读取 todo/done/ 下最近 30 条',
      'state.unread': '未读',
      'state.dispatched': '已投递',
      'state.loading': '读取中…',
      'notice.dispatched': '已在新会话中开始处理 {n} 条',
      'notice.partial': '已处理 {ok} 条，{fail} 条失败',
      'notice.alreadyDispatched': '这条已经投递过，没有重复建会话',
      'notice.completed': '已移到 done/',
      'notice.read': '已标记为已读',
      'notice.saved': '设置已保存',
      'error.noFolder': '没有找到 todo 目录，请在设置里指定同步目录',
      'error.noDevice': '还没设置本机别名，请在设置里填写（如 laptop）',
      'error.partial': '{n} 条没能处理：{names}（{reason}）',
  'error.partialStarted': '其中 {n} 条其实已在新会话里开始处理，只是投递记录没写成功，直接重试会再开一个会话。',
      'prompt.header': '收到一条来自 {from} 的跨机待办',
      'prompt.file': '文件',
      'prompt.thread': '这是线程 {thread} 的一条后续，请接着这条线索处理，不要另起一条待办。',
      'prompt.tail': '上面是待办正文，文件里可能有更完整的验收标准，请先读文件再动手。处理完成后把该文件移动到 todo/done/。需要回复对端时用面板的「回复」，或者新文件的 frontmatter 里把整条线程的 session-* 行一并写上，否则对端接不回原来的会话。',
      'action.reply': '回复',
      'state.pending': '处理中',
      'tag.thread': '线程',
      'tag.continues': '续本线程会话',
      'tag.archived': '线程会话已归档',
      'reply.to': '回复给',
      'reply.placeholder': '写清楚要对方做什么，这条会作为新待办发出去',
      'reply.send': '发送',
      'reply.cancel': '取消',
      'notice.continued': '在原会话里继续处理 {n} 条',
      'notice.reopened': '{n} 条的原会话已不在，已新开会话',
      'notice.replied': '回复已发出',
      'error.replyTarget': '没有可用的对端别名，先在设置里填好本机别名并收到或发出过至少一条待办',
      'action.new': '新建待办',
      'new.to': '发给',
      'new.toPlaceholder': '对端别名',
      'new.placeholder': '写清楚要对方做什么。发出时会把当前会话登记成 session-<你>，对端处理时能直接回到这段对话。',
      'new.send': '发出',
      'new.cancel': '取消',
      'new.noSession': '当前不在对话里，这条待办不会绑定会话',
      'new.badPeer': '对端别名只能是字母、数字、- 和 _',
      'notice.created': '待办已发出',
    }

    const en = {
      'view.label': 'Todos',
      'chip.label': 'Todos',
      'chip.title': 'Cross-device todos',
      'panel.title': 'Cross-device todos',
      'panel.device': 'This device',
      'panel.peer': 'Peer',
      'panel.refresh': 'Refresh',
      'panel.settings': 'Settings',
      'panel.hideSettings': 'Hide settings',
      'panel.close': 'Close',
      'guide.description': 'Received and sent cross-device todos',
      'section.incoming': 'Received',
      'section.outgoing': 'Sent by me',
      'section.done': 'Completed',
      'section.doneTotal': '{n} in total (hidden by default)',
      'empty.incoming': 'Nothing received',
      'empty.outgoing': 'Nothing sent',
      'empty.done': 'Nothing completed yet',
      'action.dispatch': 'Handle',
      'action.dispatchAll': 'Handle all unread',
      'action.complete': 'Complete',
      'action.readAll': 'Mark all read',
      'action.openSession': 'Open session',
      'action.save': 'Save',
      'field.device': 'Device alias',
      'field.deviceHint': 'e.g. laptop / desktop, must differ per machine',
      'field.root': 'Synced folder',
      'field.rootHint': 'The folder that holds todo/ — a directory inside an Obsidian vault synced by Nutstore works well',
      'field.showDone': 'Show completed todos',
      'field.showDoneHint': 'Reads the latest 30 files under todo/done/',
      'state.unread': 'unread',
      'state.dispatched': 'sent',
      'state.loading': 'Loading…',
      'notice.dispatched': 'Started {n} in a new session',
      'notice.partial': 'Handled {ok}, {fail} failed',
      'notice.alreadyDispatched': 'Already sent, no duplicate session created',
      'notice.completed': 'Moved to done/',
      'notice.read': 'Marked as read',
      'notice.saved': 'Settings saved',
      'error.noFolder': 'No todo folder found. Set the synced folder in settings.',
      'error.noDevice': 'No device alias yet. Set it in settings (e.g. laptop).',
      'error.partial': '{n} not handled: {names} ({reason})',
  'error.partialStarted': '{n} of them already started in a new session; only the dispatch record failed to save, so retrying would open another session.',
      'prompt.header': 'Cross-device todo from {from}',
      'prompt.file': 'File',
      'prompt.thread': 'This continues thread {thread}. Keep working the same thread instead of filing a new todo.',
      'prompt.tail': 'The body above may be less complete than the file. Read the file first, then work on it. When done, move the file to todo/done/. To reply to the other side, use 回复 in the panel, or carry every session-* line of the thread into the new file; otherwise the other side cannot rejoin its session.',
      'action.reply': 'Reply',
      'state.pending': 'in progress',
      'tag.thread': 'thread',
      'tag.continues': 'continues thread',
      'tag.archived': 'thread session archived',
      'reply.to': 'Reply to',
      'reply.placeholder': 'Say what you need from the other side; this goes out as a new todo',
      'reply.send': 'Send',
      'reply.cancel': 'Cancel',
      'notice.continued': 'Continued {n} in the bound session',
      'notice.reopened': '{n} bound session(s) were gone, opened new ones',
      'notice.replied': 'Reply sent',
      'error.replyTarget': 'No peer to reply to yet. Set this device alias and have at least one todo in flight.',
      'action.new': 'New todo',
      'new.to': 'To',
      'new.toPlaceholder': 'peer alias',
      'new.placeholder': 'Say exactly what the other side should do. Sending records this session as session-<you>, so the peer lands back in this conversation.',
      'new.send': 'Send',
      'new.cancel': 'Cancel',
      'new.noSession': 'Not inside a conversation, so this todo will not bind a session',
      'new.badPeer': 'A peer alias may only use letters, digits, - and _',
      'notice.created': 'Todo sent',
    }

    const CSS = [
      '.ct-chip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1;cursor:pointer;}',
      '.ct-chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      '.ct-chip-open{background:var(--dsw-alias-interactive-bg-accent);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l3);}',
      '.ct-badge{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:var(--dsw-alias-state-error-primary);color:#fff;font-size:11px;font-weight:600;line-height:1;}',

      '.ct-page{display:flex;flex-direction:column;height:100%;min-height:0;padding:16px 20px;overflow:hidden;}',

      '.ct-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:10px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
      '.ct-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.ct-device{font-size:11px;color:var(--dsw-alias-label-tertiary);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:1px 8px;}',
      '.ct-spacer{flex:1 1 auto;}',
      '.ct-actions{display:flex;gap:8px;padding-top:10px;}',
      '.ct-btn{height:26px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer;}',
      '.ct-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      '.ct-btn:disabled{opacity:.45;cursor:default;}',
      '.ct-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;padding:0;}',
      '.ct-icon-btn svg{display:block;}',
      '.ct-icon-btn[aria-pressed="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      '.ct-btn-primary{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:#fff;}',
      '.ct-btn-primary:hover{background:var(--dsw-alias-button-primary-hover);color:#fff;}',
      '.ct-body{flex:1 1 auto;min-height:0;overflow:auto;padding-top:10px;}',
      '.ct-section{margin-bottom:16px;}',
      '.ct-section-title{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-tertiary);margin-bottom:6px;}',
      '.ct-count{font-weight:400;}',
      '.ct-row{display:flex;flex-direction:column;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;margin-bottom:6px;}',
      '.ct-row-line{display:flex;align-items:flex-start;gap:8px;}',
      '.ct-row:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover);}',
      '.ct-row-unread{border-color:var(--dsw-alias-border-l3);}',
      '.ct-row-main{flex:1 1 auto;min-width:0;cursor:pointer;display:block;width:100%;padding:0;border:0;background:transparent;font:inherit;text-align:left;color:inherit;}',
      '.ct-row-title{display:flex;align-items:center;gap:6px;font-size:13px;color:var(--dsw-alias-label-primary);word-break:break-word;}',
      '.ct-row-unread .ct-row-title{font-weight:600;}',
      '.ct-dot{width:6px;height:6px;border-radius:3px;background:var(--dsw-alias-state-error-primary);flex:0 0 auto;}',
      '.ct-tag{flex:0 0 auto;font-size:10px;line-height:1;padding:2px 6px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);}',
      '.ct-row-meta{margin-top:3px;font-size:11px;color:var(--dsw-alias-label-tertiary);word-break:break-all;}',
      '.ct-row-actions{display:flex;gap:6px;flex:0 0 auto;}',
      '.ct-preview{margin:8px 0 0;padding:8px 10px;border-radius:6px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;max-height:220px;overflow:auto;}',
      '.ct-empty{font-size:12px;color:var(--dsw-alias-label-tertiary);padding:2px 0 4px;}',
      '.ct-note{margin-top:8px;padding:6px 10px;border-radius:6px;font-size:12px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);}',
      '.ct-note-error{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);}',
      '.ct-note-ok{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary);}',
      '.ct-form{display:flex;flex-direction:column;gap:8px;margin-top:10px;padding:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;}',
      '.ct-field{display:flex;flex-direction:column;gap:4px;}',
      '.ct-label{font-size:12px;color:var(--dsw-alias-label-secondary);}',
      '.ct-input{height:28px;padding:0 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;outline:none;}',
      '.ct-input:focus{border-color:var(--dsw-alias-border-l3);}',
      '.ct-toggle{display:inline-flex;align-items:center;gap:6px;cursor:pointer;}',
      '.ct-toggle input{width:14px;height:14px;accent-color:var(--dsw-alias-button-primary-fill);cursor:pointer;}',
      '.ct-hint{font-size:11px;color:var(--dsw-alias-label-tertiary);}',
      '.ct-foot{display:flex;justify-content:flex-end;gap:8px;padding-top:10px;border-top:1px solid var(--dsw-alias-border-l1);}',
      '.ct-reply{margin-top:8px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;display:flex;flex-direction:column;gap:6px;background:var(--dsw-alias-bg-layer-1);}',
      '.ct-reply-head{display:flex;align-items:center;gap:6px;}',
      '.ct-textarea{height:auto;min-height:64px;padding:6px 8px;line-height:1.5;resize:vertical;font:inherit;}',
      '.ct-select{height:26px;padding:0 6px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;}',
    ].join('\n')

    let appCtx = null
    let t = (key) => key

    function apiUrl(path) {
      const base = new URL(document.baseURI)
      return new URL(API + path, base.origin).href
    }

    function messageOf(error) {
      if (error === null || error === undefined) return 'unknown error'
      if (typeof error === 'string') return error
      if (typeof error.message === 'string' && error.message !== '') return error.message
      return String(error)
    }

    async function request(path, body) {
      const init = body === undefined
        ? { method: 'GET', credentials: 'same-origin', headers: { accept: 'application/json' } }
        : {
            method: 'POST',
            credentials: 'same-origin',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
      const response = await fetch(apiUrl(path), init)
      const text = await response.text()
      let payload = null
      if (text !== '') {
        try {
          payload = JSON.parse(text)
        } catch (error) {
          payload = null
        }
      }
      if (!response.ok || payload === null || payload.ok !== true) {
        const detail = payload !== null && payload.error !== undefined && typeof payload.error.message === 'string'
          ? payload.error.message
          : 'HTTP ' + String(response.status)
        throw new Error(detail)
      }
      return payload
    }

    function createStore() {
      let snapshot = { phase: 'idle', data: null, error: '', errorKind: '', notice: null, busy: '' }
      const listeners = new Set()
      let timer = null

      function emit(patch) {
        snapshot = Object.assign({}, snapshot, patch)
        for (const listener of Array.from(listeners)) listener(snapshot)
      }

      let noticeTimer = null

      /** 成功提示只保留几秒，避免一直占着面板顶部。 */
      function announce(notice) {
        if (noticeTimer !== null) {
          clearTimeout(noticeTimer)
          noticeTimer = null
        }
        emit({ notice })
        if (notice !== null) {
          noticeTimer = setTimeout(() => {
            noticeTimer = null
            emit({ notice: null })
          }, 4000)
        }
      }

      async function refresh() {
        try {
          const payload = await request('/state')
          // 轮询只清掉读取本身造成的错误，不要把「处理失败」这类操作提示顺手冲掉。
          const patch = { phase: 'ready', data: payload.state }
          if (snapshot.errorKind === 'fetch') {
            patch.error = ''
            patch.errorKind = ''
          }
          emit(patch)
        } catch (error) {
          emit({ phase: snapshot.data === null ? 'error' : 'ready', error: messageOf(error), errorKind: 'fetch' })
        }
      }

      function start() {
        if (timer !== null) return
        void refresh()
        timer = setInterval(() => { void refresh() }, POLL_MS)
      }

      function stop() {
        if (timer === null) return
        clearInterval(timer)
        timer = null
      }

      function subscribe(listener) {
        listeners.add(listener)
        if (listeners.size === 1) start()
        listener(snapshot)
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0) stop()
        }
      }

      /** 客户端拿到的会话清单快照；不可用时返回 null，交给 retain 兜底。 */
      function promptErrorText(result) {
        const error = result !== null && typeof result === 'object' ? result.error : undefined
        if (error !== null && typeof error === 'object') {
          if (typeof error.message === 'string' && error.message !== '') return error.message
          if (typeof error.code === 'string' && error.code !== '') return error.code
        }
        return 'prompt rejected by host'
      }

      function isMissingSession(result) {
        const error = result !== null && typeof result === 'object' ? result.error : undefined
        if (error === null || typeof error !== 'object' || typeof error.code !== 'string') return false
        return error.code === 'session/not-found' || error.code === 'session/archived'
      }

      async function promptIn(ctx, sessionId, item) {
        return await ctx.sessions.using(sessionId, { source: 'commTodo' }, async (reference) => {
          const binding = await reference.ready
          return await binding.session.prompt([{ type: 'text', text: buildPrompt(item) }], 'queue')
        })
      }

      async function dispatch(items) {
        if (snapshot.busy !== '' || items.length === 0) return
        const ctx = appCtx
        if (ctx === null) return
        // 幂等闸门：已投递过的、或别的窗口正在建的，都直接跳过。
        const queue = items.filter((item) => isDispatched(item) === false && item.pendingDispatch !== true)
        if (queue.length === 0) {
          announce({ kind: 'alreadyDispatched' })
          return
        }
        emit({ busy: 'dispatch', error: '', errorKind: '', notice: null })

        let workspaceId
        try {
          const workspaces = ctx.get('workspaces')
          if (workspaces !== undefined && workspaces !== null && typeof workspaces.initializeDefault === 'function') {
            const workspace = await workspaces.initializeDefault()
            if (workspace !== undefined && workspace !== null && typeof workspace.workspaceId === 'string') {
              workspaceId = workspace.workspaceId
            }
          }
        } catch (error) {
          emit({ busy: '', error: messageOf(error), errorKind: 'action' })
          void refresh()
          return
        }

        const created = []
        const failed = []
        let newCount = 0
        let reuseCount = 0
        let reopenedCount = 0
        let skippedCount = 0
        // 逐条独立成败：中途失败不再整批退出，已完成的那几条照样保留投递记录。
        for (const item of queue) {
          let claimId = ''
          let started = false
          try {
            // 先抢位置再建会话：抢到 pending 说明另一个窗口正在建，这里不该再造一个孤儿会话。
            const claim = await request('/claim', { id: item.id })
            if (claim.duplicate === 'done' || claim.duplicate === 'pending') {
              skippedCount += 1
              continue
            }
            claimId = typeof claim.claimId === 'string' ? claim.claimId : ''
            if (claimId === '') throw new Error('claim returned no claimId')

            // 文件里的 session-<本机> 优先；对端若是直接写文件的 agent 就不会有这一行，
            // 这时用本机在这个线程里处理过的会话续上，而不是另起一个。
            const bound = typeof item.boundSession === 'string' && item.boundSession !== ''
              ? item.boundSession
              : usableThreadSession(item)
            let sessionId = ''
            let reopenReason = ''
            if (bound !== '') {
              if (reuseBlocked(ctx, bound)) {
                reopenReason = archivedSessionIds(ctx).includes(bound) ? 'archived' : 'missing'
              } else {
                try {
                  const result = await promptIn(ctx, bound, item)
                  if (isMissingSession(result)) {
                    reopenReason = 'missing'
                  } else if (result !== null && typeof result === 'object' && result.ok === false) {
                    throw new Error(promptErrorText(result))
                  } else {
                    sessionId = bound
                  }
                } catch (error) {
                  // retain 会同步抛 unknown session，和 prompt 的 not-found 是同一件事：会话没了。
                  if (!/unknown session|not found|not-found|released/i.test(messageOf(error))) throw error
                  reopenReason = 'missing'
                }
              }
            }

            if (sessionId === '') {
              const options = workspaceId === undefined ? {} : { workspaceId }
              const fresh = await ctx.sessions.create(options)
              started = true
              const result = await promptIn(ctx, fresh, item)
              if (result !== null && typeof result === 'object' && result.ok === false) {
                throw new Error(promptErrorText(result))
              }
              sessionId = fresh
              newCount += 1
              if (reopenReason !== '') reopenedCount += 1
            } else {
              reuseCount += 1
            }

            // 先落盘投递记录再处理下一条：后面失败后重试时，前面这些不会被重复投递。
            await request('/dispatch', { id: item.id, sessionId, claimId })
            created.push(sessionId)
          } catch (error) {
            failed.push({ id: item.id, title: item.title, message: messageOf(error), started })
            if (claimId !== '') {
              try {
                await request('/release', { id: item.id, claimId })
              } catch (releaseError) {
                console.warn('[comm-todo] 释放抢占失败：', messageOf(releaseError))
              }
            }
          }
        }

        if (created.length > 0) {
          const ui = ctx.get('uiWorkspace')
          if (ui !== undefined && ui !== null && typeof ui.openSession === 'function') {
            try {
              ui.openSession(created[created.length - 1])
            } catch (error) {
              console.warn('[comm-todo] 打开会话失败：', messageOf(error))
            }
          }
        }

        if (failed.length === 0) {
          emit({ busy: '' })
          if (created.length === 0) {
            announce({ kind: 'alreadyDispatched' })
          } else {
            announce({ kind: 'sent', created: newCount, reused: reuseCount, reopened: reopenedCount })
          }
        } else {
          emit({ busy: '', error: failureText(failed), errorKind: 'action' })
          if (created.length > 0) {
            announce({ kind: 'partial', ok: created.length, fail: failed.length })
          }
        }
        void refresh()
      }

      function openSession(sessionId) {
        const ctx = appCtx
        if (ctx === null || typeof sessionId !== 'string' || sessionId === '') return
        const ui = ctx.get('uiWorkspace')
        if (ui === undefined || ui === null || typeof ui.openSession !== 'function') return
        try {
          ui.openSession(sessionId)
        } catch (error) {
          console.warn('[comm-todo] 打开会话失败：', messageOf(error))
        }
      }

      async function complete(id) {
        if (snapshot.busy !== '') return
        emit({ busy: 'complete:' + id, error: '', notice: null })
        try {
          const payload = await request('/complete', { id })
          emit({ busy: '', data: payload.state })
          announce({ kind: 'completed' })
        } catch (error) {
          emit({ busy: '', error: messageOf(error), errorKind: 'action' })
        }
      }

      async function readAll() {
        if (snapshot.busy !== '') return
        emit({ busy: 'read', error: '', notice: null })
        try {
          const payload = await request('/read', { all: true })
          emit({ busy: '', data: payload.state })
          announce({ kind: 'read' })
        } catch (error) {
          emit({ busy: '', error: messageOf(error), errorKind: 'action' })
        }
      }

      async function saveConfig(next) {
        if (snapshot.busy !== '') return
        emit({ busy: 'config', error: '', notice: null })
        try {
          const payload = await request('/config', next)
          emit({ busy: '', data: payload.state })
          announce({ kind: 'saved' })
        } catch (error) {
          emit({ busy: '', error: messageOf(error), errorKind: 'action' })
        }
      }

      /**
       * 写一条新待办。thread 为空＝这条线索的第一条（新建），有 thread＝下一轮（回复）；
       * 两种情况都走 /reply：把本机会话写进 session-<自己>，并继承线程里已有的对端会话。
       */
      async function reply(payload, noticeKind) {
        if (snapshot.busy !== '') return false
        emit({ busy: 'reply', error: '', notice: null })
        try {
          const result = await request('/reply', payload)
          emit({ busy: '', data: result.state })
          announce({ kind: typeof noticeKind === 'string' && noticeKind !== '' ? noticeKind : 'replied' })
          return true
        } catch (error) {
          emit({ busy: '', error: messageOf(error), errorKind: 'action' })
          return false
        }
      }

      return {
        subscribe,
        snapshot: () => snapshot,
        refresh,
        dispatch,
        complete,
        readAll,
        saveConfig,
        reply,
        openSession,
      }
    }

    const store = createStore()

    function useStore() {
      const [snapshot, setSnapshot] = useState(store.snapshot())
      useEffect(() => store.subscribe(setSnapshot), [])
      return snapshot
    }

    function buildPrompt(item) {
      const lines = [
        t('prompt.header').replace('{from}', item.from === '' ? '?' : item.from),
        t('prompt.file') + ': ' + item.path,
      ]
      if (typeof item.thread === 'string' && item.thread !== '') {
        lines.push(t('prompt.thread').replace('{thread}', item.thread))
      }
      lines.push('', item.body, '', t('prompt.tail'))
      return lines.join('\n')
    }

    function isDispatched(item) {
      return item !== null && item !== undefined && item.dispatched !== null && item.dispatched !== undefined
    }

    /** 批量处理里部分失败的摘要：条数 + 前几条标题 + 第一条的真实错误。 */
    function failureText(failed) {
      const names = failed
        .slice(0, 3)
        .map((entry) => (entry.title === '' ? entry.id : entry.title))
        .join('、')
      const more = failed.length > 3 ? ' 等' : ''
      const base = t('error.partial')
        .replace('{n}', String(failed.length))
        .replace('{names}', names + more)
        .replace('{reason}', failed[0].message)
      // 会话已经建好、prompt 已经发出去，只有投递记录没写成功：必须说清楚，
      // 否则用户看到「没能处理」会直接重试，白白多开一个会话。
      const started = failed.filter((entry) => entry.started === true).length
      if (started === 0) return base
      return base + ' ' + t('error.partialStarted').replace('{n}', String(started))
    }

    function noticeText(notice) {
      if (notice.kind === 'sent') {
        const parts = []
        if (notice.created > 0) parts.push(t('notice.dispatched').replace('{n}', String(notice.created)))
        if (notice.reused > 0) parts.push(t('notice.continued').replace('{n}', String(notice.reused)))
        if (notice.reopened > 0) parts.push(t('notice.reopened').replace('{n}', String(notice.reopened)))
        return parts.join(' · ')
      }
      if (notice.kind === 'partial') {
        return t('notice.partial').replace('{ok}', String(notice.ok)).replace('{fail}', String(notice.fail))
      }
      return t('notice.' + notice.kind)
    }

    function dayOf(iso) {
      if (typeof iso !== 'string' || iso === '') return ''
      const stamp = Date.parse(iso)
      if (Number.isNaN(stamp)) return ''
      const date = new Date(stamp)
      const month = String(date.getMonth() + 1).padStart(2, '0')
      const day = String(date.getDate()).padStart(2, '0')
      return month + '-' + day
    }

    /** 默认回复给「对面那一方」：收到的给 from，发出的给 to。 */
    /**
     * 回复的对象：一般是 `to`；但收到的待办里 `to` 是本机自己，
     * 这时该回给 `from`（对端列表为空时尤其要靠这个兜底）。
     */
    function peerOf(item, device) {
      const from = typeof item.from === 'string' ? item.from : ''
      const to = typeof item.to === 'string' ? item.to : ''
      if (device !== undefined && device !== '' && to === device) return from
      if (to !== '') return to
      return from
    }

    function sessionListSnapshot(ctx) {
      const sessions = ctx.get('sessions')
      if (sessions === undefined || sessions === null) return null
      const list = sessions.list
      if (list === undefined || list === null || typeof list.getSnapshot !== 'function') return null
      try {
        return list.getSnapshot()
      } catch (error) {
        return null
      }
    }

    function archivedSessionIds(ctx) {
      const workspaces = ctx.get('workspaces')
      if (workspaces === undefined || workspaces === null) return []
      const list = workspaces.list
      if (list === undefined || list === null || typeof list.getSnapshot !== 'function') return []
      try {
        const snapshot = list.getSnapshot()
        return snapshot !== null && typeof snapshot === 'object' && Array.isArray(snapshot.archivedSessionIds)
          ? snapshot.archivedSessionIds
          : []
      } catch (error) {
        return []
      }
    }

    /**
     * 绑定的会话还能不能接着用：归档的必须换新；清单已就绪而里面没有这个 id 的也换新；
     * 清单还没就绪就放行，让 retain 自己抛错兜底——别因为列表刷新慢就白开一个会话。
     */
    function reuseBlocked(ctx, sessionId) {
      if (sessionId === '') return false
      if (archivedSessionIds(ctx).includes(sessionId)) return true
      const list = sessionListSnapshot(ctx)
      if (list === null || list.phase !== 'ready') return false
      return !Array.isArray(list.ids) || !list.ids.includes(sessionId)
    }

    /**
     * 线程里第一个还能用的会话：最新的那个可能已经被归档，归档了就往旧的回溯。
     * 全部不可用才返回空串，交给上层重开一个新会话。
     */
    function usableThreadSession(item) {
      const list = Array.isArray(item.threadSessionList) ? item.threadSessionList : []
      for (const entry of list) {
        const id = entry !== null && typeof entry === 'object' && typeof entry.sessionId === 'string' ? entry.sessionId : ''
        if (id !== '' && !reuseBlocked(appCtx, id)) return id
      }
      if (list.length > 0) return ''
      const single = typeof item.threadSession === 'string' ? item.threadSession : ''
      return single !== '' && !reuseBlocked(appCtx, single) ? single : ''
    }

    function Row(props) {
      const item = props.item
      const [open, setOpen] = useState(false)
      const [replying, setReplying] = useState(false)
      const [replyText, setReplyText] = useState('')
      const [replyTo, setReplyTo] = useState(peerOf(item, props.device))
      const busy = props.busy
      const dispatched = isDispatched(item)
      const pending = item.pendingDispatch === true
      const actions = []
      // 已经投递过的条目不再给「处理」按钮，改成一个能回到那个会话的入口；
      // 已完成的条目也走这条路，否则历史线索只剩「回复」没有一个回原会话的入口。
      if (dispatched && typeof props.onOpenSession === 'function') {
        actions.push(h('button', {
          key: 'open',
          type: 'button',
          className: 'ct-btn',
          onClick: () => { props.onOpenSession(item.dispatched.sessionId) },
        }, t('action.openSession')))
      } else if (props.canDispatch === true) {
        if (pending) {
          actions.push(h('button', {
            key: 'pending',
            type: 'button',
            className: 'ct-btn',
            disabled: true,
          }, t('state.pending')))
        } else {
          actions.push(h('button', {
            key: 'dispatch',
            type: 'button',
            className: 'ct-btn',
            disabled: busy !== '',
            onClick: () => { props.onDispatch(item) },
          }, t('action.dispatch')))
        }
      }
      if (props.canReply === true) {
        actions.push(h('button', {
          key: 'reply',
          type: 'button',
          className: 'ct-btn',
          disabled: busy !== '',
          onClick: () => setReplying(!replying),
        }, t('action.reply')))
      }
      if (props.canComplete !== false) {
        actions.push(h('button', {
          key: 'complete',
          type: 'button',
          className: 'ct-btn',
          disabled: busy !== '',
          onClick: () => { props.onComplete(item) },
        }, t('action.complete')))
      }

      const peers = Array.isArray(props.peers)
        ? props.peers.filter((peer) => typeof peer === 'string' && peer !== '' && peer !== props.device)
        : []
      const fallbackPeer = peerOf(item, props.device)
      const targets = peers.length > 0 ? peers : (fallbackPeer === '' ? [] : [fallbackPeer])
      const target = targets.includes(replyTo) ? replyTo : (targets.length > 0 ? targets[0] : '')
      const threadTarget = usableThreadSession(item)
      const sessionForReply = dispatched
        ? item.dispatched.sessionId
        : (typeof item.boundSession === 'string' && item.boundSession !== ''
            ? item.boundSession
            : threadTarget)
      // 还没处理过、但本机在这个线程里还有能用的会话：处理时会回到那个会话。
      const continuesThread = !dispatched && threadTarget !== ''
      // 线程里有过会话但全被归档了：告诉人这次会重开，别让人以为还在续。
      const threadArchived = !dispatched && !continuesThread
        && Array.isArray(item.threadSessionList) && item.threadSessionList.length > 0

      // 未读只属于「收到的待办」；发出的待办不该带红点，也不该显示未读。
      const unread = props.trackUnread === true && item.read === false
      return h('div', { className: 'ct-row' + (unread ? ' ct-row-unread' : '') },
        h('div', { className: 'ct-row-line' },
          // 不能是 <button>：「处理」「完成」按钮就在这一行里，button 套 button 是非法结构，
          // 点内层会连带触发外层的展开/收起。用 div + role 保留键盘可达性。
          h('div', {
            className: 'ct-row-main',
            role: 'button',
            tabIndex: 0,
            'aria-expanded': open ? 'true' : 'false',
            onClick: () => setOpen(!open),
            onKeyDown: (event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              setOpen(!open)
            },
          },
            h('div', { className: 'ct-row-title' },
              unread ? h('span', { className: 'ct-dot' }) : null,
              h('span', null, item.title),
              item.thread !== '' && item.thread !== undefined
                ? h('span', { className: 'ct-tag' }, t('tag.thread'))
                : null,
              dispatched ? h('span', { className: 'ct-tag' }, t('state.dispatched')) : null,
              continuesThread ? h('span', { className: 'ct-tag' }, t('tag.continues')) : null,
              threadArchived ? h('span', { className: 'ct-tag' }, t('tag.archived')) : null,
              pending ? h('span', { className: 'ct-tag' }, t('state.pending')) : null),
            h('div', { className: 'ct-row-meta' },
              (item.from === '' ? '?' : item.from) + ' \u2192 ' + (item.to === '' ? '?' : item.to)
                + ' \u00b7 ' + dayOf(item.created)
                + (unread ? ' \u00b7 ' + t('state.unread') : ''))),
          h('div', { className: 'ct-row-actions' }, actions)),
        // 预览放在按钮外：可以选中复制，也能占满整行宽度。
        open ? h('div', { className: 'ct-preview' }, item.body) : null,
        replying ? h('div', { className: 'ct-reply' },
          targets.length === 0
            ? h('div', { className: 'ct-hint' }, t('error.replyTarget'))
            : h('div', { className: 'ct-reply-head' },
                h('span', { className: 'ct-label' }, t('reply.to')),
                h('select', {
                  className: 'ct-select',
                  value: target,
                  onChange: (event) => setReplyTo(event.target.value),
                }, targets.map((peer) => h('option', { key: peer, value: peer }, peer)))),
          h('textarea', {
            className: 'ct-input ct-textarea',
            rows: 3,
            value: replyText,
            placeholder: t('reply.placeholder'),
            onChange: (event) => setReplyText(event.target.value),
          }),
          h('div', { className: 'ct-foot' },
            h('button', {
              type: 'button',
              className: 'ct-btn',
              onClick: () => { setReplying(false); setReplyText('') },
            }, t('reply.cancel')),
            h('button', {
              type: 'button',
              className: 'ct-btn ct-btn-primary',
              disabled: busy !== '' || target === '' || replyText.trim() === '',
              onClick: () => {
                void props.onReply({
                  thread: item.thread === undefined ? '' : item.thread,
                  to: target,
                  body: replyText.trim(),
                  sessionId: sessionForReply,
                })
                setReplyText('')
                setReplying(false)
              },
            }, t('reply.send'))))
        : null)
    }

    function Section(props) {
      const items = props.items
      return h('div', { className: 'ct-section' },
        h('div', { className: 'ct-section-title' },
          h('span', null, props.title),
          h('span', { className: 'ct-count' }, '(' + String(items.length) + ')')),
        items.length === 0
          ? h('div', { className: 'ct-empty' }, props.empty)
          : items.map((item) => h(Row, {
              key: item.id,
              item,
              busy: props.busy,
              canDispatch: props.canDispatch === true,
              canReply: props.canReply === true,
              canComplete: props.canComplete !== false,
              trackUnread: props.trackUnread === true,
              device: props.device,
              peers: props.peers,
              onDispatch: props.onDispatch,
              onComplete: props.onComplete,
              onReply: props.onReply,
              onOpenSession: props.onOpenSession,
            })))
    }

    function Settings(props) {
      const data = props.data
      const [device, setDevice] = useState(data !== null ? data.device : '')
      const [root, setRoot] = useState(data !== null ? data.root : '')
      const [showDone, setShowDone] = useState(data !== null && data.showDone === true)
      return h('div', { className: 'ct-form' },
        h('label', { className: 'ct-field' },
          h('span', { className: 'ct-label' }, t('field.device')),
          h('input', {
            className: 'ct-input',
            value: device,
            placeholder: 'laptop / desktop',
            onChange: (event) => setDevice(event.target.value),
          }),
          h('span', { className: 'ct-hint' }, t('field.deviceHint'))),
        h('label', { className: 'ct-field' },
          h('span', { className: 'ct-label' }, t('field.root')),
          h('input', {
            className: 'ct-input',
            value: root,
            placeholder: '~/Obsidian/Comm',
            onChange: (event) => setRoot(event.target.value),
          }),
          h('span', { className: 'ct-hint' }, t('field.rootHint'))),
        h('div', { className: 'ct-field' },
          h('label', { className: 'ct-toggle' },
            h('input', {
              type: 'checkbox',
              checked: showDone,
              onChange: (event) => setShowDone(event.target.checked),
            }),
            h('span', { className: 'ct-label' }, t('field.showDone'))),
          h('span', { className: 'ct-hint' }, t('field.showDoneHint'))),
        h('div', { className: 'ct-foot' },
          h('button', {
            type: 'button',
            className: 'ct-btn ct-btn-primary',
            disabled: props.busy !== '',
            onClick: () => { props.onSave({ device: device.trim(), root: root.trim(), showDone: showDone }) },
          }, t('action.save'))))
    }

    const PEER_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/

    /**
     * 新建一条待办。发出时把当前会话登记成 session-<本机>，对端处理时会直接回到这段对话；
     * 手写文件做不到这件事——写文件的进程不知道自己在哪个会话里。
     */
    function Compose(props) {
      const peers = Array.isArray(props.peers) ? props.peers : []
      const [to, setTo] = useState(peers.length > 0 ? peers[0] : '')
      const [body, setBody] = useState('')
      const peer = to.trim()
      const badPeer = peer !== '' && PEER_RE.test(peer) === false
      const canSend = props.busy === '' && PEER_RE.test(peer) && body.trim() !== ''
      return h('div', { className: 'ct-reply' },
        h('div', { className: 'ct-reply-head' },
          h('span', { className: 'ct-label' }, t('new.to')),
          h('input', {
            className: 'ct-input',
            value: to,
            list: peers.length > 0 ? 'ct-peer-options' : undefined,
            placeholder: t('new.toPlaceholder'),
            onChange: (event) => setTo(event.target.value),
          })),
        peers.length > 0
          ? h('datalist', { id: 'ct-peer-options' },
              peers.map((value) => h('option', { key: value, value: value })))
          : null,
        h('textarea', {
          className: 'ct-input ct-textarea',
          rows: 4,
          value: body,
          placeholder: t('new.placeholder'),
          onChange: (event) => setBody(event.target.value),
        }),
        badPeer ? h('div', { className: 'ct-hint' }, t('new.badPeer')) : null,
        props.sessionId === '' ? h('div', { className: 'ct-hint' }, t('new.noSession')) : null,
        h('div', { className: 'ct-foot' },
          h('button', {
            type: 'button',
            className: 'ct-btn',
            onClick: () => { props.onCancel() },
          }, t('new.cancel')),
          h('button', {
            type: 'button',
            className: 'ct-btn ct-btn-primary',
            disabled: canSend === false,
            onClick: () => {
              if (canSend === false) return
              void props.onCreate({ to: peer, body: body.trim(), sessionId: props.sessionId })
            },
          }, t('new.send'))))
    }

    function Panel(props) {
      const snapshot = useStore()
      const [showSettings, setShowSettings] = useState(false)
      const [showNew, setShowNew] = useState(false)
      const data = snapshot.data
      const unread = data === null ? 0 : data.unread
      const incoming = data === null ? [] : data.incoming
      // 已投递的条目虽然也标了已读，但已经不是「待处理」，不该混进一键处理的计数里。
      const unreadItems = incoming.filter((item) => item.read === false && isDispatched(item) === false)

      const notices = []
      if (snapshot.error !== '') {
        notices.push(h('div', { key: 'err', className: 'ct-note ct-note-error', role: 'alert' }, snapshot.error))
      }
      if (snapshot.notice !== null) {
        notices.push(h('div', { key: 'ok', className: 'ct-note ct-note-ok', role: 'status' }, noticeText(snapshot.notice)))
      }
      if (snapshot.busy === 'dispatch') {
        notices.push(h('div', { key: 'busy', className: 'ct-note' }, t('state.loading')))
      }
      if (data !== null && data.available === false) {
        notices.push(h('div', { key: 'folder', className: 'ct-note ct-note-error' }, t('error.noFolder')))
      }
      if (data !== null && data.device === '') {
        notices.push(h('div', { key: 'device', className: 'ct-note ct-note-error' }, t('error.noDevice')))
      }

      return h('div', { className: 'ct-page' },
        h('div', { className: 'ct-head' },
          h('span', { className: 'ct-title' }, t('panel.title')),
          data !== null && data.device !== '' ? h('span', { className: 'ct-device' }, data.device) : null,
          h('span', { className: 'ct-spacer' }),
          h('button', {
            type: 'button',
            className: 'ct-btn',
            disabled: snapshot.busy !== '' || data === null,
            onClick: () => setShowNew(!showNew),
          }, showNew ? t('new.cancel') : t('action.new')),
          h('button', {
            type: 'button',
            className: 'ct-btn',
            disabled: snapshot.busy !== '',
            onClick: () => { void store.refresh() },
          }, t('panel.refresh')),
          h('button', {
            type: 'button',
            className: 'ct-btn ct-icon-btn',
            title: showSettings ? t('panel.hideSettings') : t('panel.settings'),
            'aria-label': showSettings ? t('panel.hideSettings') : t('panel.settings'),
            'aria-pressed': showSettings ? 'true' : 'false',
            onClick: () => setShowSettings(!showSettings),
          }, h(GearIcon))),
        showNew
          ? h(Compose, {
              peers: data === null ? [] : data.peers,
              sessionId: typeof props.sessionId === 'string' ? props.sessionId : '',
              busy: snapshot.busy,
              onCancel: () => setShowNew(false),
              onCreate: (payload) => {
                void store.reply(payload, 'created').then((ok) => {
                  if (ok) setShowNew(false)
                })
              },
            })
          : null,
        unread > 0
          ? h('div', { className: 'ct-actions' },
              h('button', {
                type: 'button',
                className: 'ct-btn ct-btn-primary',
                disabled: snapshot.busy !== '',
                onClick: () => { void store.dispatch(unreadItems) },
              }, t('action.dispatchAll') + ' (' + String(unread) + ')'),
              h('button', {
                type: 'button',
                className: 'ct-btn',
                disabled: snapshot.busy !== '',
                onClick: () => { void store.readAll() },
              }, t('action.readAll')))
          : null,
        notices,
        showSettings ? h(Settings, {
          data,
          busy: snapshot.busy,
          onSave: (next) => { void store.saveConfig(next) },
        }) : null,
        data === null
          ? h('div', { className: 'ct-empty' }, t('state.loading'))
          : h('div', { className: 'ct-body' },
              h(Section, {
                title: t('section.incoming'),
                empty: t('empty.incoming'),
                items: incoming,
                busy: snapshot.busy,
                canDispatch: true,
                canReply: true,
                trackUnread: true,
                device: data.device,
                peers: data.peers,
                onDispatch: (item) => { void store.dispatch([item]) },
                onComplete: (item) => { void store.complete(item.id) },
                onReply: (payload) => { void store.reply(payload) },
                onOpenSession: (sessionId) => { store.openSession(sessionId) },
              }),
              h(Section, {
                title: t('section.outgoing'),
                empty: t('empty.outgoing'),
                items: data.outgoing,
                busy: snapshot.busy,
                canDispatch: false,
                canReply: true,
                device: data.device,
                peers: data.peers,
                onReply: (payload) => { void store.reply(payload) },
                onComplete: (item) => { void store.complete(item.id) },
              }),
              data.showDone === true
                ? h(Section, {
                    title: t('section.done'),
                    empty: t('empty.done'),
                    items: data.done,
                    busy: snapshot.busy,
                    canDispatch: false,
                    canReply: true,
                    canComplete: false,
                    device: data.device,
                    peers: data.peers,
                    onReply: (payload) => { void store.reply(payload) },
                    onOpenSession: (sessionId) => { store.openSession(sessionId) },
                    onComplete: () => {},
                  })
                : h('div', { className: 'ct-section' },
                    h('div', { className: 'ct-section-title' },
                      h('span', null, t('section.done')),
                      h('span', { className: 'ct-count' },
                        t('section.doneTotal').replace('{n}', String(data.doneTotal === undefined ? 0 : data.doneTotal)))))))
    }

    /* 真正的右侧 Sidebar：注册成 tab 类型后由宿主自己画停靠面、标签条、折叠与分屏。 */
    const TAB_ID = 'dsh-comm-todo/todos'
    const TAB_KIND = 'comm-todo'

    function openSidebar() {
      const ctx = appCtx
      if (ctx === null) return
      const sidebar = ctx.get('sidebarRight')
      if (sidebar === undefined || sidebar === null) return
      try {
        // openTab 自己会展开右栏并揭示已开的那一个 tab，这里不要再 toggleExpanded，否则会折叠回去。
        sidebar.openTab(TAB_KIND)
      } catch (error) {
        console.warn('[comm-todo] 打开右侧栏失败：', messageOf(error))
      }
    }

    function Chip() {
      const snapshot = useStore()
      const unread = snapshot.data === null ? 0 : snapshot.data.unread
      return h('button', {
        type: 'button',
        className: 'ct-chip',
        title: t('chip.title'),
        onClick: openSidebar,
      },
        h('span', null, t('chip.label')),
        unread > 0 ? h('span', { className: 'ct-badge' }, unread > 99 ? '99+' : String(unread)) : null)
    }

    /** 右侧栏正文：宿主把 useTabInfo / sessionId 等标准 props 一起传进来，这里只画列表。 */
    function TodoSidebarBody(props) {
      // 「新建待办」要用它把这条线索绑到当前对话上；拿不到就退化成不带会话行的待办。
      const sessionId = props !== null && typeof props === 'object' && typeof props.sessionId === 'string'
        ? props.sessionId
        : ''
      return h(Panel, { sessionId: sessionId })
    }

    return {
      inject: ['slots', 'sessions', 'locale', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        appCtx = ctx
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-dsh-comm-todo', '')
          style.textContent = CSS
          document.head.appendChild(style)
          return () => {
            if (style.parentNode !== null) style.parentNode.removeChild(style)
          }
        }, 'comm-todo: styles')
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'comm-todo: dictionaries')
        t = ctx.locale.bind(NS)

        // 第一阶段：向右栏注册 tab 类型（静态声明，无运行时钩子）。
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          priority: 'extension',
          keepMounted: true,
          title: () => t('view.label'),
          guide: [{
            id: 'todo',
            order: 20,
            title: () => t('view.label'),
            description: () => t('guide.description'),
          }],
        }), 'comm-todo: sidebar tab type')

        // 第二阶段：key 必须等于上面的 id，宿主据此把正文分发给该类型的所有 tab。
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          locale: NS,
        }, TodoSidebarBody)), 'comm-todo: sidebar tab body')

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'comm-todo-chip',
          order: 10,
        }, Chip))
      },
    }
  },
})