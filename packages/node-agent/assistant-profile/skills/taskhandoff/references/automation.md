# 自动化与触发器

TaskHandoff 有两种调度机制，先判断属于哪一种，不要为同一任务同时配置两套。

| 机制 | 中心 | 适合 |
| --- | --- | --- |
| Story 自动化（`story automation ...`） | 预设动作 + 计划 | 固定业务流程、按时间执行的定期任务 |
| 触发器（`trigger ...`） | 事件源 + 现有会话 | 文件变化或 AI 会话状态驱动的响应式任务 |

## Story 自动化

按时间创建并运行新的 AI 会话。支持固定间隔（分钟/小时/天/周）、每天指定时间、每周指定星期、每月指定日期（含倒数日期和月末）。

- 入口：`story automation list|show|create|update|remove|enable|disable|run|runs`，创建和更新用 `--config <file>` 传 JSON。
- 所有墙上时间计划都要选择明确时区，不要依赖服务器系统时区。
- 运行策略：冷却时间抑制短时间重复；繁忙时“跳过”只保留最新结果，“排队”保证每次都执行；最大并发初始建议 `1`，避免多个 Agent 同时修改同一工作区。
- 推荐顺序：先保存为停用状态 → `automation run` 试运行一次 → 检查产物、权限和工作目录 → 再 `automation enable`。
- `automation runs` 显示排队、派发、运行、完成、失败或跳过；定期检查失败与长时间运行任务。
- 停用不删除动作和历史；删除 Story 中的预设动作前确认没有其他流程引用。

## 触发器

触发器模板定义“什么事件发生时，把什么提示词发送到哪个 AI 会话”。**模板创建后必须部署到会话才会执行。**

- 来源类型：计划、文件变更（根目录、glob、忽略规则、防抖）、AI 会话（按 Agent、会话状态或执行阶段）。
- 入口：`trigger list|show|create|update|remove|run|bind|unbind|apply`。模板用 `configHash` 标识；`apply` 可把模板部署到一个或多个实例的目标会话，`bind`/`unbind` 管理单个部署。
- 同一模板可以有多个部署，每个部署在目标会话所属实例中运行。
- `unbind` 只停止该位置继续触发，不删除模板；`remove` 会同时删除 Control Plane 管理的全部部署且不可撤销。
- 先用 `trigger run` 手动验证提示词、权限和工作目录，再启用。

## 会话触发器

Agent 在会话内跟踪另一个 AI 会话时，使用会话触发器工具，而不是轮询或流式等待：

- `list_session_triggers` 查看当前会话的活跃规则；`set_session_trigger` 为当前会话创建、应用模板或修改规则；`remove_session_trigger` 清理临时规则。
- 用 `source: { type: "ai-session" }` 和 `sourceRef` 指向来源会话；监听 `waiting`、`idle`、`failed` 等有意义的生命周期变化。
- `policy.whenBusy` 针对目标 AI 会话是否繁忙（`running` 或 `waiting`）。provider 真正支持 steer 时可设为 `"steer"` 插入当前回合；否则用 `"queue"` 在触发器侧合并为一个待执行事件，等目标会话和用户队列空闲后启动新回合，不写入 AI 会话队列。`"skip"` 记录繁忙跳过且不消耗 `maxRuns`；不要用轮询或流式等待替代。
- 当前来源授权要求接收会话与来源会话属于同一个 Story；跨 Story 来源会被拒绝。
- 临时规则保持幂等，并用 `maxRuns` 或 `expiresAt` 收口，处理完成后移除。

## 共同约束

自动化提示词必须能安全处理重复运行（幂等），因为冷却和排队都不能替代任务自身的幂等设计。文件监视范围要尽量小，排除构建产物、依赖目录和高频日志。运行历史区分手动、计划、文件变更和 AI 会话事件，排障时先看最近一次失败的实际输出。
