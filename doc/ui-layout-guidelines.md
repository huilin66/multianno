# Module Window Layout & Status Guidelines

本规范适用于菜单栏打开的模块窗口（View Setting、Import Data、Export Data、Annotation Manager、Scene Group Manager、Other Annotation、Annotation Comparison 等）。目标是让左栏、提示和状态色在所有窗口中保持一致。

## 1. 统一结构

```text
┌──────────────────────────────────────────┐
│ Header（窗口标题，整条）                    │
├───────────────┬──────────────────────────┤
│ SideNav       │ Content（独立滚动）         │
│ 固定宽，占满高  │                          │
│               │                          │
│（可选）导航页脚  │                          │
├───────────────┴──────────────────────────┤
│ Footer（可选，整条）：状态/进度 | 主操作按钮   │
└──────────────────────────────────────────┘
```

规则：

1. 左侧导航必须占满 Header 与 Footer 之间的全部高度，内容区自己滚动。
2. 有全局操作或全局进度的窗口，使用整条 Footer；没有就不显示。
3. 导航页脚只放当前上下文的摘要（计数、图例），不放大段说明。

## 2. 左栏变体

| 变体 | 宽度 | 内容 | 适用 |
|---|---|---|---|
| `steps` | `200px` | 序号 + 名称 + 状态条 | Create Project / View Setting、Import Data、Export Data、Annotation Comparison（setup） |
| `tree` | `256px`（`w-64`） | 图标 + 名称（树/页签） | Annotation Manager、Scene Group Manager、Other Annotation |

- 步骤导航不可收起；分组导航允许收起。
- 条目统一使用 `SideNavItem`（[SideNav.tsx](../../frontend/src/components/layout/SideNav.tsx)）：
  当前项 `bg-primary/5`、主色文字、右侧箭头；悬停 `bg-muted`；圆角 8px。
- 状态条颜色见第 4 节。

## 3. 提示信息层位

| 层位 | 内容 | 位置 | 表现 |
|---|---|---|---|
| 导航状态 | 步骤/分组状态 | 左栏条目左侧竖条 | 只表达状态，不加文字 |
| 导航图例 | 状态色含义 | 左栏页脚最上方 | `SideNavLegend`，顺序固定：Required / Configured / Current / Pending |
| 导航页脚摘要 | 上下文计数 | 左栏页脚 | `标签: 值`，10–11px，值用 mono |
| 内容区横幅 | 警告 / 错误 / 信息 | 内容标题下方、表单上方 | 每个窗口最多一条，不重复 |
| 字段/卡片提示 | 字段说明、扫描结果 | 控件下方或卡片第 2 行 | 10px muted，`属性名: 属性值` |
| 窗口页脚 | 进度/全局状态 + 主操作 | 整条底部 | 左侧状态，右侧按钮 |
| 统一弹窗 | 阻塞性确认/结果/错误 | `showDialog` | 不使用内联提示代替 |

硬规则：

- 同一状态只出现一次；左栏回答“走到哪一步”，页脚回答“进度和操作”，内容区回答“哪里有问题”。
- 提示文字不使用 emoji 或装饰性图标；图标只保留在导航项、工具栏、按钮中。
- 空状态放在内容区居中，最多一个操作按钮。

## 4. 状态色 token

实现见 [statusStyles.ts](../../frontend/src/components/layout/statusStyles.ts)。

| Token | 颜色 | 含义 |
|---|---|---|
| `current` | `primary` | 当前 / 激活 |
| `done` | `emerald-400` | 已完成 / 已配置 / 已加载 |
| `pending` | `muted-foreground/25` | 未开始 / 默认 |
| `required` | `red-400` | 必填未完成 |
| `error` | `red-500` | 错误 / 冲突 / 读取失败 |
| `statusText.success` | `emerald-600` | 成功类数字（Matched、Loaded） |
| `statusText.warning` | `amber-600` | 警告 / 需确认 |
| `statusText.error` | `destructive` | 失败类数字（Skipped、Unreadable） |
| `statusText.muted` | `muted-foreground` | 普通统计 / 元信息 |

约束：

1. 不单独用颜色表达状态，必须同时有文字。
2. 统计数字默认中性色，只有成功/失败语义才上色。
3. 新增颜色先加 token，不在窗口里直接写 `text-red-500` 之类的裸类名。

## 5. 当前采用情况

| 窗口 | 左栏 | 状态 |
|---|---|---|
| Create Project / View Setting | `SideNav steps` | 已迁移 |
| Import Data | `SideNav steps` | 已迁移 |
| Export Data | `SideNav steps` | 已迁移 |
| Annotation Comparison（setup） | `SideNav steps` | 已迁移 |
| Scene Group Manager | `SideNav tree` | 已迁移 |
| Project Meta | `SideNav steps`（无图标页签） | 已迁移 |
| Other Annotation | `SideNav tree` | 已迁移 |
| Annotation Manager | 自定义拖拽树（未迁移到 `SideNav`） | 保留专用交互；宽度 `w-64` 与统一值一致，状态色尚未迁移到 token |
| Load Project / View Align / Track ID / Local Visualization | 无左栏列表 | 不适用 |
