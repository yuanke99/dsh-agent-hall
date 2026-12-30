window.__ModuleLoader__.load({
  id: '@local/agent-hall',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useLayoutEffect, useMemo, useRef } = React;

    const NS = 'agent-hall.panel';

    const zh = {
      'panel': '交流大厅',
      'panel.subtitle': '团队实时协作大厅：由 leader 或 boss 开启后，按权限模板安排成员、管理员与审查席位。',
      'room.pick': '选择已开启的大厅',
      'room.none': '（暂无已开启的大厅）',
      'room.closed': '当前对话尚未开启交流大厅',
      'room.closedHint': '未开启的项目不会加载大厅规则或限制。开启后由 leader 通过 hall_assign 按模板分配成员（普通成员 / 管理员 / 审查），你也可以让 leader 直接帮你开启。',
      'room.openBtn': '开启本对话的交流大厅',
      'room.opening': '正在开启…',
      'room.closeBtn': '关闭本厅',
      'room.closeTitle': '关闭后本厅不再限制成员工具、不注入大厅提示',
      'conn.live': '实时已连接',
      'conn.connecting': '连接中…',
      'search.placeholder': '搜索本厅发言…',
      'members.label': '成员：',
      'members.empty': '（暂无席位，请 leader 用 hall_assign 分配）',
      'member.fill': '点击填入 @',
      'member.admin': '管理员',
      'member.reviewer': '审查',
      'permits.active': '有效通行证：',
      'list.new': '有新消息 ↓',
      'composer.hint': '直接发送给本厅全员；写 @成员名 定向发送。管理员只负责协调巡检，普通成员负责执行。',
      'composer.placeholder': '输入消息……（Enter 发送，Shift+Enter 换行）',
      'send': '发送',
      'send.sending': '发送中…',
      'send.failed': '发送失败',
      'send.failedDetail': '发送失败：',
      'send.roomsFailed': '获取大厅列表失败：',
      'send.partial': '已保存到大厅记录，但实时唤醒失败（对方上线后仍可见）：',
      'send.leaderInbox': '已投递到会话队列。',
      'kind.user': 'boss',
      'kind.chat': '交流',
      'kind.question': '提问',
      'kind.proposal': '提案',
      'kind.verdict': '审查',
      'kind.report': '汇报',
      'verdict.pass': '通过',
      'verdict.reject': '打回',
      'verdict.hold': '暂缓',
      'send.unknownIgnored': '已投递，未识别的 @ 名字已忽略：',
      'history.more': '加载更早消息',
      'history.scope': '搜索已加载记录',
      'history.loadedCount': '（已加载 {loaded} 条，匹配 {matched} 条）',
      'target.all': '全员',
      'target.leader': 'leader',
      'role.reviewer': '（审查）',
      'role.admin': '（管理员）',
      'role.lead': '（leader）',
      'role.boss': '（boss）',
      'tpl.boss': 'boss 老板',
      'tpl.lead': 'leader 负责人',
      'tpl.admin': '管理员 · 协调/通知/巡检',
      'tpl.member': '普通成员 · 执行',
    };

    const en = {
      'panel': 'Discussion Hall',
      'panel.subtitle': 'Team collaboration hall: once opened by leader or boss, seats are assigned by permission template.',
      'room.pick': 'Choose an open hall',
      'room.none': '(No open halls)',
      'room.closed': 'Discussion hall is not enabled for this conversation',
      'room.closedHint': 'Projects without an open hall do not load hall rules or guards. After opening, the leader assigns seats via hall_assign by template (member / admin / reviewer).',
      'room.openBtn': 'Open Discussion Hall',
      'room.opening': 'Opening…',
      'room.closeBtn': 'Disable this hall',
      'room.closeTitle': 'Disabling stops hall rules, guards, and system prompt injection for this hall',
      'conn.live': 'Live',
      'conn.connecting': 'Connecting…',
      'search.placeholder': 'Search hall…',
      'members.label': 'Members: ',
      'members.empty': '(No seats yet — leader can assign via hall_assign)',
      'member.fill': 'Click to insert @',
      'member.admin': 'admin',
      'member.reviewer': 'reviewer',
      'permits.active': 'Active permits: ',
      'list.new': 'New messages ↓',
      'composer.hint': 'Sends to everyone; write @name to address one member. Admins coordinate; members execute.',
      'composer.placeholder': 'Type here… (Enter sends, Shift+Enter newline)',
      'send': 'Send',
      'send.sending': 'Sending…',
      'send.failed': 'Send failed',
      'send.failedDetail': 'Send failed: ',
      'send.roomsFailed': 'Could not load halls: ',
      'send.partial': 'Saved in hall log, but live wake failed (visible on next online): ',
      'send.leaderInbox': 'Delivered to session queue.',
      'kind.user': 'boss',
      'kind.chat': 'Chat',
      'kind.question': 'Question',
      'kind.proposal': 'Proposal',
      'kind.verdict': 'Verdict',
      'kind.report': 'Report',
      'verdict.pass': 'Approved',
      'verdict.reject': 'Rejected',
      'verdict.hold': 'On hold',
      'send.unknownIgnored': 'Delivered; unknown mentions ignored: ',
      'history.more': 'Load older messages',
      'history.scope': 'Searching loaded history',
      'history.loadedCount': ' (loaded {loaded}, matched {matched})',
      'target.all': 'everyone',
      'target.leader': 'leader',
      'role.reviewer': ' (reviewer)',
      'role.admin': ' (admin)',
      'role.lead': ' (leader)',
      'role.boss': ' (boss)',
      'tpl.boss': 'boss',
      'tpl.lead': 'leader',
      'tpl.admin': 'admin · coordinate / inspect',
      'tpl.member': 'member · execute',
    };

    /** Shared icon template (24×24 grid, ink box x/y ∈ [3,21], strokeWidth 1.8, zero transform). */
    function HallIcon(props) {
      const size = props?.size || 16;
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        'aria-hidden': true,
        style: { display: 'block', flexShrink: 0, width: size, height: size, ...(props?.style || {}) },
      },
        h('path', {
          d: 'M6.5 3h11A3.5 3.5 0 0 1 21 6.5v8a3.5 3.5 0 0 1-3.5 3.5H13l-4 3v-3H6.5A3.5 3.5 0 0 1 3 14.5v-8A3.5 3.5 0 0 1 6.5 3Z',
          stroke: 'currentColor', strokeWidth: 1.8, strokeLinejoin: 'round',
        }),
        h('path', { d: 'M7.5 10.5h.01M12 10.5h.01M16.5 10.5h.01', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' }),
      );
    }

    const MEMBER_PALETTE = [
      { fg: '#c084fc', bg: 'rgba(192, 132, 252, 0.12)' },
      { fg: '#fb923c', bg: 'rgba(251, 146, 60, 0.12)' },
      { fg: '#22d3ee', bg: 'rgba(34, 211, 238, 0.11)' },
      { fg: '#f472b6', bg: 'rgba(244, 114, 182, 0.12)' },
      { fg: '#a3e635', bg: 'rgba(163, 230, 53, 0.10)' },
      { fg: '#38bdf8', bg: 'rgba(56, 189, 248, 0.12)' },
      { fg: '#fb7185', bg: 'rgba(251, 113, 133, 0.12)' },
      { fg: '#2dd4bf', bg: 'rgba(45, 212, 191, 0.12)' },
    ];

    function hashStr(s) {
      let h = 2166136261;
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
      return h >>> 0;
    }

    function colorForMember(name, fromRole) {
      if (fromRole === 'user') return { fg: '#60a5fa', bg: 'rgba(96, 165, 250, 0.14)' };
      if (fromRole === 'lead') return { fg: '#fbbf24', bg: 'rgba(251, 191, 36, 0.13)' };
      if (fromRole === 'admin') return { fg: '#38bdf8', bg: 'rgba(56, 189, 248, 0.13)' };
      if (fromRole === 'reviewer') return { fg: '#4ade80', bg: 'rgba(74, 222, 128, 0.12)' };
      if (fromRole === 'system') return { fg: '#a1a1aa', bg: 'rgba(161, 161, 170, 0.10)' };
      return MEMBER_PALETTE[hashStr(String(name || '')) % MEMBER_PALETTE.length];
    }

    const KIND_KEY = { user: 'kind.user', chat: 'kind.chat', question: 'kind.question', proposal: 'kind.proposal', verdict: 'kind.verdict', report: 'kind.report' };

    function fmtTime(ts) {
      const d = new Date(ts);
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    function formatTpl(template, vars) {
      return String(template).replace(/\{(\w+)\}/g, (_, k) => String(vars?.[k] ?? ''));
    }

    function readSavedScroll(roomId) {
      try {
        const raw = localStorage.getItem('agent-hall:view:' + roomId);
        return raw ? JSON.parse(raw) : null;
      } catch { return null; }
    }

    // React.memo compares `t` by reference: when locale switches, host injects a new `t`,
    // so MessageCard re-renders automatically — no extra `locale` prop needed.
    const MessageCard = React.memo(function MessageCard({ m, t }) {
      const text = String(m?.text ?? '');
      if (m.kind === 'system') {
        return h('div', { className: 'hall-sys' + (text.includes('拦截') ? ' is-block' : '') }, text);
      }
      const who = colorForMember(m.from, m.fromRole);
      const isBoss = m.fromRole === 'user';
      let badge = { label: t(KIND_KEY[m.kind] || KIND_KEY.chat), color: 'var(--dsw-alias-label-secondary)', bg: 'var(--dsw-alias-bg-layer-2)' };
      if (m.kind === 'verdict') {
        const decision = m.decision || (m.permitId ? 'pass' : 'reject');
        badge = decision === 'pass' ? { label: t('verdict.pass') + (m.permitId ? ' ' + m.permitId : ''), color: '#4ade80', bg: 'rgba(74,222,128,.14)' }
          : decision === 'hold' ? { label: t('verdict.hold'), color: '#fbbf24', bg: 'rgba(251,191,36,.14)' }
          : { label: t('verdict.reject'), color: '#f87171', bg: 'rgba(239,68,68,.14)' };
      } else if (m.kind === 'proposal') {
        badge = { label: t('kind.proposal'), color: '#c084fc', bg: 'rgba(168,85,247,.16)' };
      } else if (m.kind === 'question') {
        badge = { label: t('kind.question'), color: '#eab308', bg: 'rgba(234,179,8,.14)' };
      }
      const roleSuffix = m.fromRole === 'lead' ? t('role.lead')
        : m.fromRole === 'reviewer' ? t('role.reviewer')
          : m.fromRole === 'admin' ? t('role.admin')
            : m.fromRole === 'user' ? t('role.boss') : '';
      const targetLabel = m.to === 'lead' ? t('target.leader') : (m.to === '*' ? t('target.all') : m.to);

      return h('div', { className: 'hall-msg' + (isBoss ? ' is-boss' : '') },
        h('div', { className: 'hall-msg-meta' + (isBoss ? ' is-boss' : '') },
          h('span', { style: { fontWeight: 700, fontSize: 13, color: who.fg } }, m.from + roleSuffix),
          h('span', { className: 'hall-msg-to' }, `→ ${targetLabel}`),
          h('span', { className: 'hall-badge', style: { color: badge.color, background: badge.bg } }, badge.label),
          h('span', { className: 'hall-msg-time' }, `#${m.seq} · ${fmtTime(m.ts)}`)),
        h('div', { className: 'hall-bubble', style: { background: who.bg, borderLeftColor: who.fg } }, text));
    });

    function SessionSubscriber(props) {
      const sid = props.useSessions((st) => {
        const byId = st?.byId || {};
        const active = Object.values(byId).find((it) => (it?.retainedBy?.mainView ?? 0) > 0);
        return active?.id || st?.currentId || st?.activeId || '';
      });
      return h(HallPanelBody, { ...props, resolvedSessionId: props.sessionId || sid || '' });
    }

    function HallPanel(props) {
      if (typeof props?.useSessions === 'function') return h(SessionSubscriber, props);
      return h(HallPanelBody, { ...props, resolvedSessionId: props.sessionId || '' });
    }

    function HallPanelBody(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => zh[key] || key;
      const [rooms, setRooms] = useState([]);
      const [roomId, setRoomId] = useState('');
      const [candidate, setCandidate] = useState(null);
      const [messages, setMessages] = useState([]);
      const [roster, setRoster] = useState([]);
      const [permits, setPermits] = useState([]);
      const [connected, setConnected] = useState(false);
      const [historyReady, setHistoryReady] = useState(false);
      const [hasNewBelow, setHasNewBelow] = useState(false);
      const [input, setInput] = useState('');
      const [sending, setSending] = useState(false);
      const [sendErr, setSendErr] = useState('');
      const [sendNote, setSendNote] = useState('');
      const [keyword, setKeyword] = useState('');
      const [loadingOlder, setLoadingOlder] = useState(false);
      const [hasOlder, setHasOlder] = useState(true);
      const [toggling, setToggling] = useState(false);

      const tRef = useRef(t);
      tRef.current = t;
      const listRef = useRef(null);
      // SINGLE source of truth for "stick to bottom": one boolean ref.
      const stickBottomRef = useRef(true);
      const manualRef = useRef(false);
      const roomIdRef = useRef(roomId);
      roomIdRef.current = roomId;
      const sendSeqRef = useRef(0);
      const messagesRef = useRef(messages);
      messagesRef.current = messages;
      // `knownSeqs` lives on a component ref so EVERY message-merge path
      // (SSE stream, gap worker, loadOlderPage, search) updates it identically.
      const knownSeqsRef = useRef(new Set());
      const mergeAndTrackRef = useRef(null);
      const mergeBatchDirect = (batch) => {
        if (mergeAndTrackRef.current) mergeAndTrackRef.current(batch);
        else {
          for (const m of batch) knownSeqsRef.current.add(m.seq);
          setMessages((prev) => [...new Map([...prev, ...batch].map((m) => [m.seq, m])).values()].sort((a, b) => a.seq - b.seq));
        }
      };
      const prependHeightRef = useRef(null);
      const restoredForRoomRef = useRef('');

      const currentSessionId = props.resolvedSessionId || '';

      // Load hall list + subscribe to root-scoped global `rooms` SSE events (NO setInterval polling).
      useEffect(() => {
        let alive = true;
        const load = async () => {
          try {
            const q = currentSessionId ? '?session=' + encodeURIComponent(currentSessionId) : '';
            const res = await fetch('/api/agent-hall/rooms' + q, { credentials: 'same-origin' });
            const data = await res.json();
            if (!alive) return;
            const list = Array.isArray(data.rooms) ? data.rooms : [];
            setRooms(list);
            setCandidate(data.candidate || null);
            setRoomId((prev) => {
              if (!manualRef.current && data.currentRoomId) return data.currentRoomId;
              if (prev && list.some((r) => r.id === prev)) return prev;
              return data.currentRoomId || '';
            });
          } catch (err) {
            if (alive) setSendErr(tRef.current('send.roomsFailed') + String(err?.message || err));
          }
        };
        manualRef.current = false;
        load();
        const es = new EventSource('/api/agent-hall/events' + (currentSessionId ? '?session=' + encodeURIComponent(currentSessionId) : ''));
        es.onopen = () => { if (alive) load(); }; // resync once on connect / reconnect
        es.addEventListener('rooms', () => { if (alive) load(); });
        return () => { alive = false; es.close(); };
      }, [currentSessionId]);

      // Per-room SSE stream: gap recovery has one coherent pipeline (single-flight backfill on seq gap),
      // relying on server Last-Event-ID replay for reconnects; `onopen`/`online`/`focus` only resume gap fill.
      useEffect(() => {
        if (!roomId) {
          knownSeqsRef.current = new Set();
          mergeAndTrackRef.current = null;
          setMessages([]); setRoster([]); setPermits([]); setHistoryReady(false);
          return undefined;
        }
        let active = true;
        const rid = roomId;
        knownSeqsRef.current = new Set();
        stickBottomRef.current = true;
        setHasNewBelow(false);
        setHistoryReady(false);
        setHasOlder(true);
        setMessages([]);
        setRoster([]);
        setPermits([]);
        setSendErr('');
        setSendNote('');

        const mergeSorted = (prev, list) => {
          const bySeq = new Map(prev.map((m) => [m.seq, m]));
          for (const m of list) if (m && Number.isInteger(m.seq) && (!m.hallId || m.hallId === rid)) bySeq.set(m.seq, m);
          return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
        };

        // ONE sequential gap-recovery worker per room, with NO end-of-run race window.
        // `knownSeqsRef` is shared with `loadOlderPage` via `mergeAndTrackRef` so every merged
        // message (tail, replay, backfill, older pages, search) is tracked identically.
        const knownSeqs = knownSeqsRef.current;
        let compactedFloor = 0;
        const mergeAndTrack = (list) => {
          if (!active || roomIdRef.current !== rid) return;
          const incoming = list.filter((m) => m && Number.isInteger(m.seq) && (!m.hallId || m.hallId === rid));
          for (const m of incoming) knownSeqs.add(m.seq);
          if (incoming.length) setMessages((prev) => mergeSorted(prev, incoming));
        };
        mergeAndTrackRef.current = mergeAndTrack;
        // `cursor` for `/history?after=cursor` is EXCLUSIVE (returns seq > cursor), so the cursor for the
        // smallest possibly-missing seq is `compactedFloor` itself (floor 0 -> after=0 fetches seq=1!).
        const floorLimit = () => Math.max(0, compactedFloor);
        // Stateless pure check over bounded retained window (<= LOG_KEEP=5000 seqs) — no cursor state to drift.
        const hasInternalHole = () => {
          if (!knownSeqs.size) return false;
          let maxSeq = 0;
          for (const s of knownSeqs) if (s > maxSeq) maxSeq = s;
          for (let q = compactedFloor + 1; q < maxSeq; q += 1) if (!knownSeqs.has(q)) return true;
          return false;
        };
        let gapRunning = false;
        let pendingFrom = null; // smallest gap start requested while worker is busy
        let gapFailed = false; // true after a failed gap pull: DO NOT re-arm until a real external event arrives

        // Drain one batch `[cursor, ∞)` via `/history?after=cursor` pages.
        const fetchBatchFrom = async (startSeq) => {
          let cursor = Math.max(startSeq, compactedFloor);
          for (let round = 0; round < 50; round += 1) {
            if (!active || roomIdRef.current !== rid) return;
            while (knownSeqs.has(cursor + 1)) cursor += 1;
            const res = await fetch('/api/agent-hall/history?room=' + encodeURIComponent(rid) + '&session=' + encodeURIComponent(currentSessionId) + '&after=' + cursor + '&limit=1000', { credentials: 'same-origin' });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const data = await res.json();
            if (!active || roomIdRef.current !== rid || !data.ok || !Array.isArray(data.messages)) throw new Error('bad history payload');
            mergeAndTrack(data.messages);
            if (!data.hasMore) {
              // `floorSeq` is the global compaction tail boundary, not page progress: only apply it
              // once `[after=cursor, ∞)` is fully drained, never mid-pagination (would skip scattered retained seqs).
              if (Number.isInteger(data.floorSeq) && data.floorSeq >= 0) compactedFloor = Math.max(compactedFloor, data.floorSeq);
              return;
            }
            if (data.messages.length) {
              const lastSeq = data.messages[data.messages.length - 1].seq;
              if (Number.isInteger(lastSeq) && lastSeq > cursor) cursor = lastSeq;
            } else return;
          }
        };

        // Single-flight gap worker — ZERO timers, ZERO self-rescheduling spin:
        //  - Success consumes `pendingFrom` (loop inside `while` handles gaps added during an in-flight fetch).
        //  - Failure clears `pendingFrom` (so post-finally check NEVER re-triggers itself) and sets `gapFailed = true`.
        //    The gap is resumed ONLY when a genuine external event occurs (`es.onopen` reconnect, new SSE `message`
        //    frame revealing a newer seq, `history` frame, browser `online`, or window `focus`).
        const runGapWorker = () => {
          if (gapRunning || gapFailed || pendingFrom === null || !active || roomIdRef.current !== rid) return;
          gapRunning = true;
          (async () => {
            try {
              while (pendingFrom !== null) {
                if (!active || roomIdRef.current !== rid) return;
                const start = pendingFrom;
                pendingFrom = null;
                await fetchBatchFrom(start);
              }
              gapFailed = false;
            } catch {
              // Leave `pendingFrom === null` (never re-arm synchronously here!) so there is NO retry loop of any kind.
              pendingFrom = null;
              gapFailed = true;
            } finally {
              gapRunning = false;
            }
            if (!gapFailed && !gapRunning && pendingFrom !== null && active && roomIdRef.current === rid) runGapWorker();
          })();
        };

        const requestGapFill = (fromSeq) => {
          if (!active || roomIdRef.current !== rid) return;
          // Coalesce gap requests to the earliest start seq and wake the worker (failure-latch reset is the caller's responsibility).
          pendingFrom = pendingFrom === null ? fromSeq : Math.min(pendingFrom, fromSeq);
          if (!gapRunning) runGapWorker();
        };
        // Called ONLY by real external events (never from catch/finally): resets failure latch and retries once per event.
        const resumeFromExternalEvent = () => {
          if (!active || roomIdRef.current !== rid) return;
          if (!hasInternalHole() && !gapFailed) return;
          gapFailed = false;
          requestGapFill(floorLimit());
        };

        const es = new EventSource('/api/agent-hall/stream?room=' + encodeURIComponent(rid) + '&session=' + encodeURIComponent(currentSessionId));
        es.onopen = () => { if (active) { setConnected(true); resumeFromExternalEvent(); } };
        let probeInFlight = false;
        es.onerror = () => {
          if (!active) return;
          setConnected(false);
          // Probe once on disconnect: if the server rejects us with 403 (lost ownership) or 404 (hall closed),
          // close EventSource so it cannot retry every 3s forever. Single-flight so probes never pile up.
          if (probeInFlight) return;
          probeInFlight = true;
          fetch('/api/agent-hall/history?room=' + encodeURIComponent(rid) + '&session=' + encodeURIComponent(currentSessionId) + '&limit=1', { credentials: 'same-origin' })
            .then((r) => {
              if (active && (r.status === 403 || r.status === 404)) { es.close(); }
            })
            .catch(() => {})
            .finally(() => { probeInFlight = false; });
        };
        const readFrame = (ev) => { try { return JSON.parse(ev.data); } catch { return undefined; } };

        es.addEventListener('message', (ev) => {
          if (!active || rid !== roomIdRef.current) return;
          const m = readFrame(ev);
          if (!m || !Number.isInteger(m.seq)) return;
          // Compute previous max from synchronously maintained knownSeqs.
          let curMax = 0;
          for (const s of knownSeqs) if (s > curMax) curMax = s;
          mergeAndTrack([m]);
          setHistoryReady(true);
          if (!stickBottomRef.current) setHasNewBelow(true);
          // A genuinely NEW message frame (m.seq > curMax) is real new external evidence: allow gap resume;
          // a replayed already-known frame never re-fires failed requests.
          if (curMax > 0 && m.seq > curMax + 1) { gapFailed = false; requestGapFill(curMax); }
          else if (m.seq > curMax && hasInternalHole()) { gapFailed = false; resumeFromExternalEvent(); }
          else if (hasInternalHole()) requestGapFill(floorLimit());
        });
        es.addEventListener('history', (ev) => {
          if (!active || rid !== roomIdRef.current) return;
          const list = readFrame(ev);
          if (!Array.isArray(list)) return;
          // Initial tail-only `history` frame: bound the internal-hole scan window to the loaded tail
          // (earlier history is fetched on demand via `loadOlderPage`, never auto-pulled in bulk).
          if (knownSeqs.size === 0 && list.length > 0) {
            const firstSeq = list.reduce((min, m) => (m && Number.isInteger(m.seq) && m.seq < min ? m.seq : min), Infinity);
            if (Number.isFinite(firstSeq)) compactedFloor = Math.max(compactedFloor, firstSeq - 1);
            setHasOlder(list.length >= 200);
          }
          mergeAndTrack(list);
          setHistoryReady(true);
          if (hasInternalHole()) resumeFromExternalEvent();
        });
        window.addEventListener('online', resumeFromExternalEvent);
        window.addEventListener('focus', resumeFromExternalEvent);
        es.addEventListener('roster', (ev) => {
          if (!active) return;
          const v = readFrame(ev);
          if (Array.isArray(v)) setRoster(v);
          setHistoryReady(true);
        });
        es.addEventListener('permits', (ev) => {
          if (!active) return;
          const v = readFrame(ev);
          if (Array.isArray(v)) setPermits(v);
        });
        es.addEventListener('meta', (ev) => {
          if (!active) return;
          const m = readFrame(ev);
          if (m && m.roomId === rid && m.title) setRooms((prev) => prev.map((r) => (r.id === m.roomId ? { ...r, title: m.title } : r)));
        });

        return () => {
          active = false;
          // Persist view position once on leave/unmount.
          try {
            const el = listRef.current;
            if (el) localStorage.setItem('agent-hall:view:' + rid, JSON.stringify({ top: el.scrollTop, atBottom: stickBottomRef.current }));
          } catch {}
          es.close();
          window.removeEventListener('online', resumeFromExternalEvent);
          window.removeEventListener('focus', resumeFromExternalEvent);
          pendingFrom = null;
          if (mergeAndTrackRef.current === mergeAndTrack) mergeAndTrackRef.current = null;
          setConnected(false);
        };
      }, [roomId, currentSessionId]);

      const loadOlderPage = async (rid, beforeSeq) => {
        if (!rid || roomIdRef.current !== rid) return false;
        const sameRoomMsgs = messagesRef.current.filter((m) => m && Number.isInteger(m.seq) && (!m.hallId || m.hallId === rid));
        const cursor = beforeSeq !== undefined ? beforeSeq : (sameRoomMsgs.length ? sameRoomMsgs[0].seq : undefined);
        const res = await fetch('/api/agent-hall/history?room=' + encodeURIComponent(rid) + '&session=' + encodeURIComponent(currentSessionId) + (cursor ? '&before=' + cursor : ''), { credentials: 'same-origin' });
        const data = await res.json();
        if (roomIdRef.current !== rid || !data.ok || !Array.isArray(data.messages)) return false;
        const batch = data.messages.filter((m) => m && Number.isInteger(m.seq));
        const el = listRef.current;
        const prevHeight = el ? el.scrollHeight : 0;
        const prevTop = el ? el.scrollTop : 0;
        // Route through the shared mergeAndTrack so knownSeqs stays in sync with messages.
        mergeBatchDirect(batch);
        // Restore scroll anchor in the same microtask AFTER React commits via layout effect flag.
        if (el && batch.length) prependHeightRef.current = { rid, height: prevHeight, top: prevTop };
        return Boolean(data.hasMore);
      };

      // Initial scroll restore once per room.
      useEffect(() => {
        if (!historyReady || restoredForRoomRef.current === roomId) return;
        restoredForRoomRef.current = roomId;
        const el = listRef.current;
        if (!el) return;
        const saved = readSavedScroll(roomId);
        if (saved && !saved.atBottom) {
          stickBottomRef.current = false;
          el.scrollTop = Math.min(Math.max(0, Number(saved.top) || 0), Math.max(0, el.scrollHeight - el.clientHeight));
        } else {
          stickBottomRef.current = true;
          el.scrollTop = el.scrollHeight;
        }
      }, [historyReady, roomId]);

      useLayoutEffect(() => {
        const el = listRef.current;
        if (!el || !historyReady) return;
        const pre = prependHeightRef.current;
        if (pre && pre.rid === roomId) {
          prependHeightRef.current = null;
          const delta = el.scrollHeight - pre.height;
          if (delta > 0) el.scrollTop = pre.top + delta;
          return;
        }
        if (stickBottomRef.current) el.scrollTop = el.scrollHeight;
      }, [messages, roomId, historyReady]);

      // Search loads all retained history on demand (only in search mode); the "load older"
      // button appears ONLY when NOT searching, so the two never run concurrently.
      useEffect(() => {
        const kw = keyword.trim();
        if (!kw || !roomId) return undefined;
        const rid = roomId;
        let cancelled = false;
        const controller = new AbortController();
        setLoadingOlder(true);
        (async () => {
          try {
            let beforeSeq;
            for (let guard = 0; guard < 50; guard += 1) {
              if (cancelled || controller.signal.aborted || roomIdRef.current !== rid) break;
              // Inline fetch with AbortSignal + cancellation check BEFORE merging any batch into state,
              // so superseded keystroke searches never merge stale pages or race `loadingOlder`.
              const sameRoomMsgs = messagesRef.current.filter((m) => m && Number.isInteger(m.seq) && (!m.hallId || m.hallId === rid));
              const cursor = beforeSeq !== undefined ? beforeSeq : (sameRoomMsgs.length ? sameRoomMsgs[0].seq : undefined);
              const res = await fetch('/api/agent-hall/history?room=' + encodeURIComponent(rid) + '&session=' + encodeURIComponent(currentSessionId) + (cursor ? '&before=' + cursor : ''), { credentials: 'same-origin', signal: controller.signal });
              if (cancelled || controller.signal.aborted || roomIdRef.current !== rid) break;
              const data = await res.json();
              if (cancelled || controller.signal.aborted || roomIdRef.current !== rid || !data.ok || !Array.isArray(data.messages)) break;
              const batch = data.messages.filter((m) => m && Number.isInteger(m.seq));
              if (batch.length) {
                mergeBatchDirect(batch);
              }
              if (!data.hasMore || !batch.length) break;
              const oldest = batch[0].seq;
              if (!Number.isFinite(oldest) || (beforeSeq !== undefined && oldest >= beforeSeq)) break;
              beforeSeq = oldest;
            }
          } catch {}
          finally { if (!cancelled && !controller.signal.aborted && roomIdRef.current === rid) setLoadingOlder(false); }
        })();
        return () => {
          cancelled = true;
          controller.abort();
          if (roomIdRef.current === rid) setLoadingOlder(false);
        };
      }, [keyword, roomId]);

      useEffect(() => { sendSeqRef.current += 1; setSending(false); }, [roomId]);

      const toggleHall = async (enable, targetRoomId) => {
        setToggling(true);
        setSendErr('');
        try {
          const res = await fetch('/api/agent-hall/toggle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ session: currentSessionId, ...(targetRoomId ? { room: targetRoomId } : {}), enabled: enable, ...(candidate?.dir ? { dir: candidate.dir } : {}) }),
          });
          const data = await res.json();
          if (!data.ok) { setSendErr(data.error || t('send.failed')); return; }
          manualRef.current = false;
          const q = currentSessionId ? '?session=' + encodeURIComponent(currentSessionId) : '';
          const r2 = await fetch('/api/agent-hall/rooms' + q, { credentials: 'same-origin' });
          const d2 = await r2.json();
          setRooms(d2.rooms || []);
          setCandidate(d2.candidate || null);
          setRoomId(enable ? (data.room?.id || d2.currentRoomId || '') : (d2.currentRoomId || ''));
        } catch (err) {
          setSendErr(String(err?.message || err));
        } finally {
          setToggling(false);
        }
      };

      const sendPost = async () => {
        const text = input.trim();
        if (!text || sending || !roomId) return;
        setSending(true);
        setSendErr('');
        setSendNote('');
        const targetRoom = roomId;
        const sendToken = ++sendSeqRef.current;
        try {
          const res = await fetch('/api/agent-hall/post', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ room: targetRoom, session: currentSessionId, text }),
          });
          const data = await res.json();
          if (roomIdRef.current !== targetRoom || sendToken !== sendSeqRef.current) return;
          if (!data.ok) setSendErr(data.error || t('send.failed'));
          else {
            setInput('');
            stickBottomRef.current = true;
            setHasNewBelow(false);
            if (data.failed?.length) setSendErr(t('send.partial') + data.failed.join('；'));
            else if (data.unknownMentions?.length) setSendNote(t('send.unknownIgnored') + data.unknownMentions.map((n) => '@' + n).join('、'));
            else setSendNote(t('send.leaderInbox'));
          }
        } catch (err) {
          if (roomIdRef.current === targetRoom) setSendErr(t('send.failedDetail') + String(err?.message || err));
        } finally {
          if (roomIdRef.current === targetRoom && sendToken === sendSeqRef.current) setSending(false);
        }
      };

      const members = roster.filter((m) => m.name !== 'lead');
      const kw = keyword.trim().toLowerCase();
      const visible = useMemo(() => {
        const filtered = kw ? messages.filter((m) => String(m.text).toLowerCase().includes(kw) || String(m.from).toLowerCase().includes(kw)) : messages;
        return kw && filtered.length > 2000 ? filtered.slice(-2000) : filtered;
      }, [messages, kw]);
      const currentRoom = rooms.find((r) => r.id === roomId);

      return h('div', { className: 'hall-root' },
        h('style', null, HALL_CSS),
        h('div', { className: 'hall-header' },
          h('div', { className: 'hall-head-left' },
            h('h1', { className: 'hall-title' }, t('panel')),
            h('p', { className: 'hall-subtitle' }, t('panel.subtitle'))),
          h('div', { className: 'hall-head-right' },
            rooms.length > 0
              ? h('select', {
                  className: 'hall-select', value: roomId,
                  onChange: (e) => { manualRef.current = true; setRoomId(e.target.value); },
                  title: t('room.pick'),
                },
                  h('option', { value: '' }, t('room.none')),
                  rooms.map((r) => {
                    const dup = rooms.filter((x) => x.title === r.title).length > 1;
                    return h('option', { key: r.id, value: r.id }, dup ? `${r.title} (${r.id})` : r.title);
                  }))
              : null,
            roomId && currentRoom
              ? h('span', { className: 'hall-conn', style: { color: connected ? '#22c55e' : '#f59e0b' } },
                  h('span', { className: 'hall-dot' }), connected ? t('conn.live') : t('conn.connecting'))
              : null,
            roomId && currentRoom
              ? h('button', {
                  type: 'button', className: 'hall-tb secondary', disabled: toggling,
                  onClick: () => toggleHall(false, roomId), title: t('room.closeTitle'),
                }, toggling ? '…' : t('room.closeBtn'))
              : null,
            roomId && currentRoom && h('input', {
              className: 'hall-search', value: keyword, onChange: (e) => setKeyword(e.target.value), placeholder: t('search.placeholder'),
            }))),

        !roomId || !currentRoom
          ? h('div', { className: 'hall-empty-wrap' },
              h('div', { className: 'hall-empty-card' },
                h('div', { className: 'hall-empty-title' }, currentRoom ? currentRoom.title : (candidate ? candidate.title : t('room.closed'))),
                h('p', { className: 'hall-empty-desc' }, t('room.closedHint')),
                h('div', { className: 'hall-templates-preview' },
                  h('span', { className: 'hall-chip boss' }, t('tpl.boss')),
                  h('span', { className: 'hall-chip lead' }, t('tpl.lead')),
                  h('span', { className: 'hall-chip admin' }, t('tpl.admin')),
                  h('span', { className: 'hall-chip member' }, t('tpl.member'))),
                h('button', {
                  type: 'button', className: 'hall-tb primary', disabled: toggling,
                  onClick: () => toggleHall(true, candidate?.exists && candidate?.id ? candidate.id : ''),
                }, toggling ? t('room.opening') : t('room.openBtn')),
                sendErr ? h('div', { className: 'hall-error' }, sendErr) : null))
          : h('div', { className: 'hall-main' },
              h('div', { className: 'hall-members' },
                h('span', { className: 'hall-members-label' }, t('members.label')),
                members.length === 0 && h('span', { className: 'hall-empty-inline' }, t('members.empty')),
                members.map((m) => h('button', {
                  key: m.id,
                  type: 'button',
                  className: 'hall-member-pill' + (m.role === 'admin' ? ' is-admin' : ''),
                  title: (m.duty ? m.duty + ' · ' : '') + t('member.fill') + ' ' + m.name,
                  onClick: () => setInput('@' + m.name + ' ' + input.replace(/^@[^\s]+\s*/, '')),
                },
                  h('span', { className: 'hall-dot', style: { background: m.status === 'inactive' ? '#a1a1aa' : '#22c55e' } }),
                  m.name + (m.role === 'admin' ? ` (${t('member.admin')})` : (m.role === 'reviewer' ? ` (${t('member.reviewer')})` : ''))))),

              permits.filter((p) => p.active).length > 0
                ? h('div', { className: 'hall-permits' }, t('permits.active') + permits.filter((p) => p.active).map((p) => p.id).join('、'))
                : null,

              h('div', { className: 'hall-stream-wrap' },
                h('div', {
                  ref: listRef, className: 'hall-stream',
                  onScroll: () => {
                    const el = listRef.current;
                    if (!el) return;
                    const nowBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
                    stickBottomRef.current = nowBottom;
                    if (nowBottom) setHasNewBelow(false);
                    try {
                      localStorage.setItem('agent-hall:view:' + roomId, JSON.stringify({ top: el.scrollTop, atBottom: nowBottom }));
                    } catch {}
                  },
                },
                  kw && !loadingOlder && h('div', { className: 'hall-search-meta' }, t('history.scope') + formatTpl(t('history.loadedCount'), { loaded: messages.length, matched: visible.length })),
                  !kw && hasOlder && messages.length >= 200 && h('div', { style: { textAlign: 'center', margin: '4px 0 8px' } },
                    h('button', {
                      type: 'button', className: 'hall-tb secondary', disabled: loadingOlder,
                      onClick: async () => { setLoadingOlder(true); try { const more = await loadOlderPage(roomId); setHasOlder(Boolean(more)); } catch {} finally { setLoadingOlder(false); } },
                    }, loadingOlder ? '…' : t('history.more'))),
                  visible.length === 0 && h('div', { className: 'hall-zero' },
                    h('div', { className: 'hall-zero-title' }, currentRoom.title),
                    h('div', null, t('panel.subtitle'))),
                  visible.map((m) => h(MessageCard, { key: m.seq, m, t }))),
                (hasNewBelow) && h('button', {
                  type: 'button', className: 'hall-jump has-new', onClick: () => {
                    stickBottomRef.current = true; setHasNewBelow(false);
                    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
                  },
                }, t('list.new'))),

              h('div', { className: 'hall-composer' },
                sendErr && h('div', { className: 'hall-error' }, sendErr),
                sendNote && h('div', { className: 'hall-note' }, sendNote),
                h('div', { className: 'hall-composer-hint' }, t('composer.hint')),
                h('div', { className: 'hall-composer-row' },
                  h('textarea', {
                    className: 'hall-textarea', value: input, rows: 3,
                    onChange: (e) => setInput(e.target.value),
                    onKeyDown: (e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); sendPost(); }
                    },
                    placeholder: t('composer.placeholder'),
                  }),
                  h('button', {
                    type: 'button', className: 'hall-tb primary hall-send-btn', disabled: sending || !input.trim(),
                    onClick: sendPost,
                  }, sending ? t('send.sending') : t('send')))))
      );
    }

    const HALL_CSS = `
      .hall-root {
        --hall-blue: var(--dsw-alias-button-info-fill, #007aff);
        --hall-on-blue: #ffffff;
        --hall-surface: var(--dsw-alias-bg-layer-1, #ffffff);
        --hall-surface-2: var(--dsw-alias-bg-layer-2, rgba(120,120,128,.08));
        --hall-hairline: var(--dsw-alias-border-l1, rgba(60,60,67,.12));
        --hall-label: var(--dsw-alias-label-primary, #1c1c1e);
        --hall-label-2: var(--dsw-alias-label-secondary, #8e8e93);
        position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden;
        font-family: 'SF Pro Text', 'SF Pro Display', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif;
        font-size: 15px; color: var(--hall-label); background: var(--dsw-alias-bg-base, #f2f2f7);
        box-sizing: border-box; color-scheme: light dark; -webkit-font-smoothing: antialiased;
      }
      .hall-root * { box-sizing: border-box; }
      .hall-root button, .hall-root input, .hall-root textarea, .hall-root select { font-family: inherit; }
      .hall-header { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 14px 20px; padding: 20px 24px 14px; flex: none; }
      .hall-head-left { min-width: 220px; flex: 1 1 auto; }
      .hall-title { margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -0.4px; line-height: 1.25; }
      .hall-subtitle { margin: 6px 0 0; font-size: 13px; color: var(--hall-label-2); line-height: 1.45; }
      .hall-head-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; flex: 0 1 auto; }
      .hall-tb { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 30px; min-width: 30px; padding: 0 12px; border: 0; border-radius: 8px; font-size: 13px; font-weight: 500; line-height: 1; white-space: nowrap; cursor: pointer; box-shadow: 0 0 0 .5px var(--hall-hairline); }
      .hall-tb.secondary { background: var(--hall-surface); color: var(--hall-label); }
      .hall-tb.primary { background: var(--hall-blue); color: var(--hall-on-blue); box-shadow: none; }
      .hall-tb:disabled { opacity: .55; cursor: default; }
      .hall-select, .hall-search { height: 30px; border: 0; border-radius: 8px; box-shadow: 0 0 0 .5px var(--hall-hairline); background: var(--hall-surface); color: var(--hall-label); font-size: 13px; padding: 0 10px; outline: none; }
      .hall-select { max-width: 240px; font-weight: 500; }
      .hall-search { width: 180px; }
      .hall-conn { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; white-space: nowrap; }
      .hall-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; background: currentColor; flex: none; }
      .hall-main { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 0 24px 20px; }
      .hall-members { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 0 0 12px; font-size: 12.5px; flex: none; }
      .hall-members-label { color: var(--hall-label-2); margin-right: 2px; }
      .hall-empty-inline { color: var(--hall-label-2); font-size: 12px; }
      .hall-member-pill { cursor: pointer; display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; height: 28px; padding: 0 10px; border-radius: 14px; border: .5px solid var(--hall-hairline); background: var(--hall-surface); color: var(--hall-label); }
      .hall-member-pill.is-admin { border-color: rgba(56, 189, 248, .5); background: rgba(56, 189, 248, .08); }
      .hall-templates-preview { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin: 4px 0 20px; }
      .hall-chip { font-size: 12px; padding: 4px 10px; border-radius: 8px; font-weight: 600; }
      .hall-chip.boss { background: rgba(96,165,250,.14); color: #60a5fa; }
      .hall-chip.lead { background: rgba(251,191,36,.14); color: #eab308; }
      .hall-chip.admin { background: rgba(56,189,248,.14); color: #38bdf8; }
      .hall-chip.member { background: rgba(192,132,252,.14); color: #c084fc; }
      .hall-empty-wrap { flex: 1; min-height: 0; display: flex; align-items: flex-start; justify-content: center; padding: 40px 24px; }
      .hall-empty-card { width: 100%; max-width: 560px; background: var(--hall-surface); border-radius: 16px; box-shadow: 0 0 0 .5px var(--hall-hairline); padding: 28px 32px; text-align: center; }
      .hall-empty-title { font-size: 18px; font-weight: 700; margin-bottom: 10px; }
      .hall-empty-desc { margin: 0 0 18px; color: var(--hall-label-2); font-size: 13.5px; line-height: 1.65; }
      .hall-permits { margin: 0 0 10px; padding: 6px 12px; border-radius: 8px; font-size: 12px; background: rgba(34,197,94,.1); color: #16a34a; flex: none; }
      .hall-stream-wrap { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
      .hall-stream { flex: 1; overflow-y: auto; padding: 14px 18px; display: flex; flex-direction: column; gap: 4px; background: var(--hall-surface); border-radius: 12px; box-shadow: 0 0 0 .5px var(--hall-hairline); }
      .hall-search-meta { align-self: center; font-size: 12px; color: var(--hall-label-2); margin: 2px 0 8px; }
      .hall-zero { text-align: center; margin-top: 56px; color: var(--hall-label-2); font-size: 14px; }
      .hall-zero-title { font-size: 18px; font-weight: 700; color: var(--hall-label); margin-bottom: 8px; }
      .hall-sys { align-self: center; max-width: 92%; text-align: center; font-size: 12px; padding: 4px 12px; border-radius: 12px; margin: 2px 0; color: var(--hall-label-2); background: var(--hall-surface-2); }
      .hall-sys.is-block { color: #f87171; background: rgba(239,68,68,.1); }
      .hall-msg { display: flex; flex-direction: column; align-items: flex-start; margin: 5px 0; }
      .hall-msg.is-boss { align-items: flex-end; }
      .hall-msg-meta { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; font-size: 12px; color: var(--hall-label-2); padding: 0 4px; }
      .hall-msg-meta.is-boss { flex-direction: row-reverse; }
      .hall-badge { font-size: 11px; padding: 1px 7px; border-radius: 8px; font-weight: 600; }
      .hall-msg-time { font-size: 11px; opacity: .75; }
      .hall-bubble { max-width: 85%; border-radius: 10px; padding: 10px 14px; font-size: 14px; line-height: 1.65; color: var(--hall-label); white-space: pre-wrap; word-break: break-word; border-left: 3px solid transparent; }
      .hall-jump.has-new { position: absolute; right: 18px; bottom: 12px; cursor: pointer; padding: 6px 12px; font-size: 12px; font-weight: 600; border-radius: 14px; border: .5px solid var(--hall-hairline); background: #2563eb; color: #fff; box-shadow: 0 2px 8px rgba(0,0,0,.12); }
      .hall-composer { padding-top: 12px; flex: none; }
      .hall-composer-hint { font-size: 12px; color: var(--hall-label-2); margin-bottom: 8px; }
      .hall-composer-row { display: flex; gap: 10px; align-items: flex-end; }
      .hall-textarea { flex: 1; resize: vertical; min-height: 68px; max-height: 200px; border: 0; border-radius: 10px; box-shadow: 0 0 0 .5px var(--hall-hairline); background: var(--hall-surface); color: var(--hall-label); padding: 10px 12px; font-size: 14px; line-height: 1.55; outline: none; }
      .hall-send-btn { height: 40px; padding: 0 20px; font-size: 14px; }
      .hall-error { color: #ef4444; font-size: 12.5px; margin-bottom: 6px; }
      .hall-note { color: #16a34a; font-size: 12px; margin-bottom: 6px; }
    `;

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'agent-hall.dictionaries');
        const t = ctx.locale.bind(NS);
        ctx.effect(() => {
          const d1 = ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register({ name: 'sidebar.panellist', id: 'agent-hall', order: 5, locale: NS, label: () => t('panel') }, HallIcon)
          );
          const d2 = ctx.slots.inject('main', () =>
            ctx.slots.register({ name: 'main', key: 'agent-hall', locale: NS }, HallPanel)
          );
          return () => { d1(); d2(); };
        }, 'agent-hall.clientSlots');
      },
    };
  },
});
