# 交流大厅（@local/agent-hall）

按需开启的多代理团队聊天室。三种角色：`boss`（人类面板发言）、`leader`（归属根会话 `room.rootId`）、普通成员 `owner`（席位角色固定 `owner`）。

## 硬规则
- **未开启零打扰**：不建目录、不注入提示、不触发守卫。leader 调 `hall_assign` 或 `hall_config` 显式开启。
- **严格派席**：leader 先用 `hall_assign` 分配同名席位，成员才能 `hall_join` 报到；未派席调用直接报错。报到不改 `files`/`role`。
- **成员禁全员**：普通成员 `hall_say` 必须指定 `to`（成员名）；省略 `to` 或含 `*` 报错。只有 leader 和 boss 能发全员。
- **无回执锁**：不强制回话。`reply_to` 仅作消息引用编号（只要求本厅存在该 `seq`），回谁就把 `to` 填谁。
- **团队隔离只管 AI**：子代理只能访问本 `rootId` 团队的大厅。**boss 本人在面板跨团队全通**（任何对话都能看到并进入所有已开启大厅）。

## 成员归属（`isMemberOfHall`）
成员属于本厅的条件：`bindings` 绑定到本厅且席位还在，或未绑定但名字在本厅席位表里且同 root 树。绑定到 A 厅的人不会被 B 厅同名席位拉走。
省略 `hall` 参数时：优先绑定厅（绑定厅关闭则报未开启，不串默认厅）→ 唯一持席开启厅（leader 无默认厅时若仅拥有一个开启厅也取该厅）→ leader 的默认厅。多独立厅并存时请显式传 `hall`。

## 守卫（仅 3 条安全边界）
1. `hall_*` 工具自身放行。
2. **禁终端**：归属成员在开启 `deny_terminal` 或 `enforce_scopes` 的厅里禁用终端/代码执行工具（`pwsh`/`python`/`node` 等）。
3. **职责写域 `enforce_scopes`**：开启厅的目录内文件只有本厅席位且匹配 `files` 才能改（所有人适用）；本厅归属成员也不能写厅目录外的路径。无席位临时子代理不被禁终端，但也不准写受保护厅目录。

## 报警机器人（纯代码，零 LLM，无定时器）
只对本厅成员监听 `subagent/end`：仅 `error` 或 `max-tokens` 时写一条 `大厅机器人` 系统日志并唤醒 leader；`completed`/`aborted`/`refusal` 静默。本厅成员的原生英文结算通知会被拦截去重；**非本厅成员（外部审查员等）不报警、原生通知原样放行**。

## 7 个工具
| 工具 | 用途 | 权限 |
|---|---|---|
| `hall_say` | 发言并投递（`to`、`kind`、`message`、`reply_to`、`hall`） | 本厅归属成员 |
| `hall_inbox` | 读记录（`limit`、`since_seq`；读后撤未消费通知） | 本厅归属成员 |
| `hall_roster` | 成员名单与在线状态 | 本厅归属成员 |
| `hall_inspect` | 查看消息统计与守卫拦截计数 | 本厅归属成员 |
| `hall_assign` | 开厅、分配/移除席位（`seats`、`remove_names`；`new_hall:true` 重名报错） | 仅归属 leader |
| `hall_config` | 开关与配置（`enabled`、`dir`、`enforce_scopes`、`deny_terminal` 等） | 仅归属 leader |
| `hall_join` | 报到加入已分席位的厅 | 本团队已持席成员 |

## 容错与存储
- 消息先 fsync 写入 `D:\ai\.dsh\agent-hall\...\messages.jsonl` 再投递；投递失败保留在记录里，离线已绑定成员会尝试唤醒，纯空席位在返回值 `offlineSeats` 中列出。
- 瞬态错误（`SERVER`/`RATE_LIMIT`/`TIMEOUT`/`TRANSPORT`/`PI_AI_ERROR`/`EMPTY_RESPONSE`/`INVALID_TOOL_ARGUMENTS`）由插件固定 **5 秒**原地重试（最多 8 次，仅 leader 与本厅成员）。
- 参数键名混入 DSML 标签残渣时由 `sanitizeHallToolArgs` 自动清洗后再走 schema 校验。
- 加载时自动清理旧 `admin`/`reviewer` 席位及 `permits`/`verdict` 等废弃数据。

## 接口
- HTTP：`/api/agent-hall/rooms`、`/events`、`/stream`、`/history`、`/toggle`、`/post`（SSE 无定时心跳，用 TCP keepalive）。
- 服务：`ctx.agentHall`（`enableHall`/`disableHall`/`createHall`/`listHalls`/`getHall`/`setSeats`/`setRules`/`say`）。
