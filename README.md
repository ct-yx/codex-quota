# codex-quota

独立的 Codex 额度监控 CLI，使用 Node.js 原生模块。前台运行时提供实时终端仪表盘，监测 5 小时窗口、周窗口和重置卡；5 小时额度刷新后，按会话最后状态安全续跑。

## 安装

要求 Node.js 18 或更高版本：

    cd codex-quota
    npm link

也可以直接运行：

    node bin/codex-quota.mjs status

## 使用

    codex-quota start
    codex-quota start --until "2027-01-03 23:00"
    codex-quota start --for 6h
    codex-quota status
    codex-quota stop
    codex-quota resume
    codex-quota config --interval 60 --since 24h

截止时间按 America/Los_Angeles 解释。不带 --until 或 --for 时持续监控，直到周额度刷新、周额度用完、额度状态不可判定或手动停止。监控运行中按 `A` 可直接在仪表盘底部添加线程链接，按 `D` 输入编号或线程链接移除会话，按回车提交，按 `Esc` 取消。

## 手动登记 Codex 会话

工具只增加一个输入：Codex 线程链接。消息内容仍然来自 Codex 桌面端自己的输入框。

    codex-quota add codex://threads/<UUID>
    codex-quota list
    codex-quota remove codex://threads/<UUID>

也可以直接运行 `codex-quota add`，然后交互式粘贴链接。

处理规则：

- 历史对话最后是 `task_complete` / `completed`，且当前 Codex 输入框有未发送内容：发送这个草稿。
- 历史对话明确是 `usageLimitExceeded` / `usageLimited`：发送默认的 5 小时额度提示。
- 普通失败、取消、中止或没有草稿：不发送。
- 检测到附件时不会把显示名称当成正文；只有图片路径能唯一解析时才自动恢复，其他附件会保留草稿并显示未自动发送。
- 为防止串会话，只有当前 Codex 窗口打开的会话标题与登记线程标题一致时，才读取草稿并发送。
- 工具只读取输入框，不修改输入框、不点击发送。纯文本仍通过官方 `codex queue`；图片附件在能解析到当前 `codex-clipboard-*` 临时文件时，通过官方 `codex exec resume --image` 恢复。
- 无障碍树里的 `image.png` 只是展示名称，不会被当作消息正文。

## macOS 输入框权限

读取 Codex 桌面端输入框需要 macOS 的桌面控制权限。macOS 27.3 起，这类权限由“系统与 App 保护覆盖”管理，“无障碍”页只显示屏幕朗读、语音控制等系统辅助技术，第三方程序不会出现在那里。程序不能替你授予这个权限。

首次设置：

    codex-quota doctor --request-access

然后在系统设置中允许辅助程序：

1. 打开“系统设置 → 系统与 App 保护覆盖”。
2. 点 `+`，添加 `~/.codex-quota/Read Codex Draft.app`。
3. 在加号菜单里选“选取App…”，添加 `Read Codex Draft.app` 后再勾选 ChatGPT（Codex 桌面端）；需要更宽权限时可选“覆盖系统保护”。
4. 回到终端执行 `codex-quota doctor`，确认读取能力可用。

普通监控不会自动弹出权限窗口；没有权限时只会跳过草稿续跑并在状态中显示原因。Windows 版本后续使用对应的 UI Automation 适配器，Node 监控核心保持不变。

## 数据和安全边界

- 优先启动独立 codex app-server --listen stdio://，请求只读 account/rateLimits/read。
- app-server 不可用时，只读取最近三天、最多 80 个 rollout 文件的末尾 64 KiB，寻找最新 rate_limits 快照。
- 会话扫描优先使用 session_index.jsonl 和最近 rollout 文件，单文件只读固定大小，不做无限递归遍历。
- 不调用 account/rateLimitResetCredit/consume。
- 缺少可信额度证据时不自动续跑。
- 状态保存在 ~/.codex-quota/state.json。
