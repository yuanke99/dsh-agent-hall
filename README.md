# 通用交流大厅（@local/agent-hall）

面向多代理团队的**按需开启**协作大厅：**单一归属真相、四种权限模板、持久队列可靠投递**。

## 一、按需开启（未开启零打扰）

- 默认不为任何对话创建或开启大厅：不建目录、不写默认 `settings.json`、不注入大厅系统提示、不施加守卫。
- **开启入口（仅显式开启）**：leader 用 `hall_assign`（分配席位会自动开启）或 `hall_config({ enabled: true })`；boss 在面板点「开启本对话的交流大厅」（`/api/agent-hall/toggle`）；或 `ctx.agentHall.enableHall(rootId)`。
- **关闭**：leader 用 `hall_config({ enabled: false })` 或面板点「关闭本厅」；关闭后不再注入系统提示、不再触发守卫。旧版遗留的无 `enabled` 字段的 `settings.json` 加载时视为 `enabled: false`（默认关闭）。

## 二、四种权限模板与归属边界

| 模板 | 标识 | 谁能担任 | 权限与硬边界 |
|---|---|---|---|
| **boss** | `fromRole: 'user'` | 仅人类老板在面板发言 | 优先级 0（最高）；可在面板开启/关闭自己归属的大厅。工具和外部插件不能伪造。 |
| **leader** | `fromRole: 'lead'` | 大厅归属根会话（`room.rootId`） | 优先级 1；开启本厅、`hall_assign` 分席位、`hall_config` 配置、收成员回执。 |
| **管理员** | 席位 `role: 'admin'`，发言 `fromRole: 'admin'` | leader 在 `hall_assign` 指定 | **只负责协调、通知、催办、巡检异常**（`hall_inspect`）。身份 = 席位 `role='admin'` + 属于本厅 `rootId` 会话树，**与当前绑定到哪个厅无关**（换厅洗不掉）；守卫拦截其**一切非只读工具**（`HALL_ADMIN_NO_WORK`），只允许明确只读的 `read` 工具；不能发 `verdict`；发言为优先级 2。 |
| **普通成员** | 席位 `role: 'owner'`（或 `'reviewer'`），发言 `fromRole: 'owner'` / `'reviewer'` | 本厅 `rootId` 会话树内成员 | 执行与回执，受 `files` 写域、落码闸、优先级锁、终端规则约束。`reviewer` 为唯一审查席位（由 leader 指定），可签发/作废通行证，**换厅后审查权立即失效**。 |

### 单一归属与席位数据源

1. **席位定义表**：`room.assignments`（持久化在各厅 `settings.json` 的 `assignments` 数组），只存 `{ name, role: 'owner'|'reviewer'|'admin', duty, files }` 四个纯净字段（不存派生的 `template`）。审查席位不另存 `reviewerName` 影子字段——当前审查由纯函数 `reviewerNameOf(assignments)` 从 `role === 'reviewer'` 的席位实时派生（旧版 `settings.json` 里的 `reviewerName` 字段只在 `loadFromDisk` 首次读取时一次性迁移进席位 `role`）。
2. **会话绑定表**：`bindings`（`agentId -> { roomId, seatName, rootId }`，唯一持久化到 `agent-hall/bindings.json` 的 `byAgent`）。成员列表（`rosterOf`）、席位持有者、成员所属厅（`roomOf`）、桶键（`bucketKeyForAgent`）全部从 `bindings` + `assignments` 实时派生，不维护按厅或按席位名重复的成员表。
3. **读取路径纯函数化**：`roomOf` / `roleInRoom` / `belongsToRoomTree` / `currentBoundHallId` 全部是**零副作用纯查询**，不在读取时偷偷 `set` 任何 Map。
4. **归属防越权**：所有 `hall_*` 访问与投递通过 `belongsToRoomTree(room, agent)`（`rootOf(agent).id === room.rootId`）检查；`/api/agent-hall/toggle` 与 `/post`（boss 发言）都要求 `session` 精确等于归属根会话 `room.rootId`（且若该根会话在线则必须 `isLeader(live)`），因此子代理老实传自己的 session id 会被直接拒绝（403）；当根会话离线时 `/post` 仍允许——因为 boss 从面板发言本就是要给成员派活、唤醒离线的根会话树（已有正式测试覆盖离线唤醒）。如实说明边界：HTTP body/query 里的 `session` 是客户端传入参数，宿主未把请求 session 身份注入 `req`，因此一个已持有合法同源 cookie 且能执行代码的人手填一个 `room.rootId` 字符串在协议层无法区分——这是宿主同源会话认证的边界，不是插件侧多写几行 `if` 能解决的；`/stream` 与 `/history` 校验 `session` 属于本厅 `rootId` 根会话树（允许树内成员读取）；`hall_assign` / `hall_config` 严格要求 `isLeaderOf`。`settings.json` 健康但无 `rootId` 时仅 standalone 厅视为刻意无主厅（不用旧 `identity.json` 复活归属；`identity.json` 只在 `settings.json` 缺失或损坏被隔离时兜底 `rootId`），非 standalone 对话厅用 `room.id` 兜底归属（旧版漏写 `rootId` 的对话厅不会变无主）；`settings.json` 被删除时内存 `enabled` 强制置 `false`。无主厅一律拒绝被任何工具认领抢占。
5. **落码通行证可见性与写路径唯一**：
   - 签发 `pass` 时工具返回文本与大厅 `sysNotice` 均显式回显 `使用范围=...；授权目录=...`（`owners` 为空表示全厅所有成员通用，`scope_files` 含 `'.'` 表示放行整个大厅目录树），供全员与审计可见。采用**单证有效策略**：每次签发新 `pass` 证会自动作废本厅其它尚未撤销的旧证（`revokedReason: '新证签发'`），避免多证混用与权限边界不清；作废全部证用 `hall_permit_revoke`。
   - **草稿先行、单事务落盘（`commitSettings`）**：`settings.json` 是每厅**唯一权威状态文件**（内含 `assignments`、`permits` 数组、`permitCounter`、`enabled`、`dir`、`gateEnabled` 等全部配置与通行证；`reviewerName` 不落盘，纯由 `reviewerNameOf(assignments)` 派生；旧 `permits.json` 仅在无内嵌 `permits` 数组时做一次性兼容读取，不再写入）。唯一写入口是 `commitSettings(room, mutate, { mutateBindings, quiet })`：① 深拷贝出隔离草稿 `draft`（含 `draftBindings`）并在草稿上统一执行 `enforceRoomInvariants`（无目录强制 `enabled=false`、`dir` 变更即吊销所有未撤销通行证、唯一 reviewer 角色归一化）；② 在**不改动内存**的前提下先写变更过的 `bindings.json`、**最后单次原子写 `settings.json`**（单次 `rename`，无重试循环、无计时器）；③ 落盘全部成功后才 `applyRoomDraft` 换内存并统一广播 `roster`/`meta`/`permits` 事件；若中途写盘抛错只把旧 `bindings.json` 文本原样写回（内存从未动过）；④ 最后对 standalone 厅尽力写非权威备份 `identity.json`（仅供灾难恢复 `rootId`，写失败只记 warn 不影响事务）。**通行证 WAL 顺序（零回滚代码、零对账扫描）**：`settings.json` 是通行证唯一权威源，`messages.jsonl` 是审计日志。`verdict: pass` 先 `addMessage` 把带预分配 `permitId` 的 verdict 消息 fsync 追加到日志（若日志写失败直接抛错，通行证从未产生，内存与磁盘零变化）；日志成功后再 `commitSettings` 把通行证原子写入 `settings.json`（若此步极端失败，`settings.json` 中无此证，守卫只查 `room.permits` 因此该 `permitId` 在日志里也不具备任何效力）。
   - **新建厅原子注册（`persistNewStandaloneRoom`）**：新建独立厅先以 `enabled:false` 准备目录与草稿，`commitSettings` 成功后才 `rooms.set` 加入内存表；提交失败立即清理新建目录，杜绝内存里存在未落盘的「幻影厅」。开厅入口统一为 `openRoom`。
   - **受信宿主服务契约（`ctx.agentHall`）**：提供给同宿主其它受信插件调用的服务接口，**完整方法清单见第五节**（`enableHall` / `disableHall` / `templates` / `createHall` / `listHalls` / `getHall` / `setSeats` / `setRules` / `say`，无 `openHall`/`inbox`/`roster` 方法，查询 `roster`/`permits` 走 `getHall(ref)` 返回值），不做模型工具层的会话身份推断；`setSeats`/`setRules` 的 `rootId` 参数可选，但若传入会严格校验必须等于目标大厅 `rootId`，否则抛越权错误。
   - **守卫纯函数规则表（`GUARD_RULES`）**：`ruleSelfAndAdmin` → `ruleTerminalBan` → `rulePriorityLock` → `ruleMsgBeforeCode` → `ruleWriteScopeAndGate` 固定顺序求值，全部纯函数返回 `{ denial: { reason, info } }`，**零 IO 副作用、绝不向聊天日志写 `sysNotice` 灌水**（优先级锁/先回消息属正常流程拦截，写入聊天会刷屏并挤占 `LOG_KEEP`）。守卫在出口仅按大厅累加内存拦截次数计数器供 `hall_inspect` 的 `anomalies` 报告真实拦截次数（不污染消息流）。`hall_assign` 的 `enabled` 为标准布尔开关：`true` 开启、`false` 关闭，不传默认开启目标大厅（保持「开启本团队大厅」既有契约）。
   - **开厅入口唯一（`openRoom`）**：开厅统一走 `openRoom(target, { dir, title })`，集中处理目录变更、作废旧通行证与开启逻辑，保证各调用入口行为一致。

## 三、消息零吞噬、零遗漏、零丢失

1. **落盘优先（fsync）**：`appendDurableLineSync`（`open('a')` + `writeSync` + `fsyncSync`）先于任何内存修改执行；写盘失败不增 `nextSeq`、不产生内存幻影消息。
2. **唯一规范化消息模型**：所有进入 `room.messages` 的消息都通过 `canonicalMessage` 产出标准结构（`fromRole` 恒在 `user/lead/admin/reviewer/owner/system` 枚举内、`kind` 无遗留 `lead-order`、`toNames` 恒为数组）。
   - **旧日志一次性迁移后运行期不再走兼容分支**：`loadFromDisk` 的幂等迁移块处理旧形态字段（`leader`/`lead(成员)`/`lead-order`/缺 `fromRole`/缺 `toNames`），仅当读到的行带旧形态标记 `legacyDirty` 且 `settings` 健康时回写规范化日志，回写后再加载不再命中迁移分支；运行期只使用规范化消息结构，`computeOutstanding`、`priorityOf`、`isMemberSpeaker` **没有任何 `undefined` 回退分支、没有无 `toNames` 回退分支**（`toNames` 即使是空数组 `[]` 也权威生效，绝不回退去解析 `m.to` 造成假死桶）。
3. **待回队列唯一纯函数**：`room.outstanding` **永远只由 `computeOutstanding(room)` 纯函数推导**——每条消息 `addMessage` 后统一调用 `rebuildOutstanding`，绝不在代码里手工 `bucket.delete`/`bucket.set` 维护双轨增量状态。因此实时与重启数学上必然一致。
4. **投递只有一条持久队列通道**：
   - 子代理一律走 `ctx.subagents.prompt({ childSessionId, delivery: 'queue', content })`（持久下一轮 inbox FIFO，不打断当前步骤；冷子代理在其在线树 root 下恢复；投递前先 `ensureTreeRootLive` 用 `sessionController.resolveAgent` 恢复离线根会话在线）。
   - 根会话 leader 走 `sessionController.prompt({ mode: 'queue' })` + `resumeQueue`。
   - **投递失败如实报告**：不使用 steer 插队打断成员当前步骤；若宿主缺少 `subagents.prompt`，直接报错并在 `failed` 中如实报告（消息已持久保存在大厅日志与待回队列中，绝不假报成功）。
5. **日志压缩保回执闭包**：超过 `LOG_KEEP`（5000）时保留最新 5000 条 + 全部未回消息 + 指向被保留消息的全部成员回复链，重启后已回执项绝不假复活。`seatClearedBefore` 水位线持久化 `remove_names` 的清债状态，水位线之后新消息正常提醒；执行 `remove_names` 时会在大厅写一条 `sysNotice` 明确列出被移除席位各自清除了多少条历史待回（同名席位日后重新加入不再追溯这些旧账，但记录可见可查）。
6. **SSE 推送 + 单一补洞通道（无定时轮询）**：
   - 大厅列表开关变化由根级 SSE `/api/agent-hall/events?session=` 主动推送 `rooms` 事件给面板（**按 `session` 解析的 `rootId` 过滤**，只向该根会话团队推送变化信号；前端**没有 `setInterval` 轮询**）。
   - 单厅消息流 `/api/agent-hall/stream` 使用标准 SSE `id: <seq>` + `Last-Event-ID` 在重连时回放全部缺失消息。**SSE 服务端没有任何 `setTimeout`/`setInterval` 应用层心跳定时器**——改用操作系统内核级 **TCP keepalive**（`res.socket.setKeepAlive(true, 15000)`，由 OS 网络栈在空闲连接上发探针并在死连接上触发原生 `close` 事件），配合写入回调错误、`res.destroyed`/`writableEnded` 与 `close`/`aborted` 事件自动摘除死订阅者。若中间反向代理（如默认 60s 空闲超时的 Nginx）主动断开空闲 SSE，浏览器 `EventSource` 会自动重连并通过 `Last-Event-ID` 回放补齐全部缺失消息（消息不丢）；若遇到不触发 TCP RST 的极端静默丢包，重连/聚焦/收到下一帧时也会立即补齐。
   - 前端收到 `message` 帧检测到 `seq` 跳号（`m.seq > curMax + 1`）或内部空洞（在有界保留窗口 `<= LOG_KEEP=5000` 内做无状态扫描，不维护易漂移的可变游标）时触发**单飞（single-flight）补洞入口** `requestGapFill`。若补洞拉取失败，`catch` 分支**清空 `pendingFrom`、置 `gapFailed = true`、绝不重新武装或递归调用自身**（不存在失败自旋请求风暴）；只有真实外部事件（SSE `onopen` 重连成功、收到含更新 `seq` 的新 `message` 帧或新 `history` 帧、浏览器 `online`、窗口 `focus`）才解除失败锁存并重试一次。单厅 SSE `onerror` 用单飞 `probeInFlight` 探测 `/history`（不叠加并发探测），若返回 403/404 则 `es.close()` 停止重连。面板搜索同样无 `setTimeout` 防抖，每次关键词变化通过 `AbortController` **取消上一次在途的分页请求**且合并前检查 `signal.aborted`（过期搜索绝不合并旧批次、不干扰新请求的 `loadingOlder` 状态）。
   - 归属保护：`/api/agent-hall/post`（`session` 在 body）、`/stream` 与 `/history`（`session` 在 query）均强制校验 `room.rootId` 属于当前 `session` 的根会话树，跨团队归属返回 403；已关闭（`enabled: false`）大厅的 `/history` 与 `/stream` 一律拒绝访问。
   - 写保护 `rejectForeignWrite`：非 `application/json` 返回 400；缺失 `Host` 头返回 400；`Origin: null`（不透明来源）、`Origin` 与 `Host` 不一致、或 `Sec-Fetch-Site` 为跨站值（非 `same-origin`/`none`）一律返回 403。
7. **插件内生的瞬态故障恢复（零宿主机配置依赖）**：
   - 内置 `llm-retry` 在 `normal` 模式下，若上游返回的 `Retry-After` 超过其 `maxDelayMs`（例如 WorkBuddy 上游 `11134` 要求 `retry_after: 20s`、默认 `maxDelayMs` 为 `10s`），会直接放弃重试导致整轮失败。
   - 本插件通过官方 `agent/request-finish` waterfall 钩子提供兜底：**先调用 `next()` 让内置重试和其它恢复插件优先处理，只有它们都放弃时**才接管当前步骤原地重发。
   - 严格限定作用范围：只对当前已开启大厅的归属 leader 和已绑定成员（`isHallProtectedAgent`）生效，不影响任何未开启大厅的普通对话或外部子会话。
   - 只重试瞬态错误码（`SERVER`、`RATE_LIMIT`、`TIMEOUT`、`TRANSPORT`、`PI_AI_ERROR`、`EMPTY_RESPONSE`），并额外拦截 `401/403` 与积分耗尽文案；真欠费 `QUOTA`、鉴权错误、参数错误、用户手动取消（`signal.aborted`）一律不重试。
   - 每次重试等待时长取上游 `providerRetryAfterMs`（加 0–5% 随机抖动避免早于上游冷却点重发，再严格封顶 120s）或本地指数退避（1s/2s/4s…封顶 15s），同一 `(session, turn, step)` 最多兜底 8 次，`step/end`/`turn/end` 自动清理计数；写标准 `llm/retry`/`llm/retry-started` 事件供 UI 展示进度，支持 `AbortSignal` 即时取消与插件卸载清理。换任何机器开箱即用，不需要修改 `cordis.patch.yml`。
   - 注：该兜底在模型请求失败收尾（`agent/request-finish`）且内置重试放弃后触发；未开启大厅的普通对话不属大厅保护范围，其重试策略由宿主自身配置决定。

## 四、8 个工具（声明与执行同一套 schema）

所有工具参数 schema 只使用宿主支持的 JSON Schema 关键字（`type` / `properties` / `required` / `additionalProperties` / `items` / `enum`）。数值范围（如 `permit_minutes` 1–720、`limit` 1–100、`since_seq >= 0`）**写在模型的 `description` 里**，由对应工具 `execute` 里的显式整数范围检查执行——**绝不在 schema 里藏 `minimum/maximum` 再静默剥离**，也不做「声明一套、执行另一套」。

| 工具 | 说明 | 关键参数 |
|---|---|---|
| `hall_say` | 发言并投递；回执消债；审查签发通行证（新证签发作废旧证） | `to`、`kind`（`chat/question/proposal/verdict/report`）、`message`、`reply_to`、`hall`、`decision`、`scope_files`、`owners`、`permit_minutes` |
| `hall_inbox` | 读聊天记录 | `hall`、`limit`、`since_seq` |
| `hall_roster` | 名单、角色、在线状态、待回数 | `hall` |
| `hall_inspect` | 巡检异常（欠紧急指令、离线积压、本次运行守卫拦截计数） | `hall` |
| `hall_assign` | leader 专属：开厅（默认开启，可传 `enabled: false` 保持关闭）+ 按模板分配/移除席位 | `hall`、`new_hall`、`dir`、`enabled`、`seats`（`name`/`role`/`template`/`duty`/`files`）、`remove_names` |
| `hall_config` | leader 专属：开关与配置 | `enabled`、`hall`、`dir`、`reviewer_name`、`rule_file`、`gate_enabled`、`gated_prefixes`、`enforce_scopes`、`msg_before_code`、`deny_terminal`、`rules_text`、`reset` |
| `hall_join` | 成员报到（不自我提权，写唯一 `bindings` 表） | `hall`、`duty` |
| `hall_permit_revoke` | leader 或当前本厅审查作废通行证 | `reason`、`hall` |

## 五、HTTP 与 `ctx.agentHall`

- `GET /api/agent-hall/rooms?session=`（只返回该 session 所属根会话树 `rootId` 拥有的已开启大厅与当前所在厅，不跨团队暴露其它 rootId 大厅标题；无 `session` 参数时返回 `rooms: []`）、`GET /api/agent-hall/events?session=`（按该 `session` 的 `rootId` 过滤的 SSE，只推「列表已变化」信号，前端重新拉取 `/rooms`）、`GET /api/agent-hall/stream?room=&session=`（单厅 SSE，校验归属）、`GET /api/agent-hall/history?room=&session=&before=`（或 `after=`，校验归属）、`POST /api/agent-hall/toggle`、`POST /api/agent-hall/post`。
- 面板 UI 文案字典维护在 `client.js` 内联的 `zh`/`en` 中（经 `ctx.locale.register` 注册）；`locale/zh.json`、`locale/en.json` 仅含宿主插件市场展示用的 `meta`（title/description），两者职责分开。
- `ctx.agentHall`：`enableHall(rootId)`、`disableHall(ref)`、`templates()`（返回四模板说明及 `fromRole -> 模板名` 的 `roleMap`）、`createHall(opts)`、`listHalls()`、`getHall(ref)`、`setSeats(ref, seats, { rootId, enable })`、`setRules(ref, opts, { rootId })`、`say(ref, opts)`。

## 六、图标与面板底座

与 Wiki、Memory 统一：侧栏图标 `24×24` viewBox、`x/y ∈ [3,21]`、`strokeWidth=1.8`、无 transform；`icon.svg` 为 `36×36` 底卡内嵌 `24×24` 图标；面板底座 `20px 24px 14px` 头部、`22px` 标题、`13px` 副标题、左右 `24px` 边距。面板所有文案均走 `zh`/`en` 字典 `t()`，不混写硬编码中文。
