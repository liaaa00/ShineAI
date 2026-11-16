// 团队任务板夹具：字段形状照 `team:list-instances` / `team:get-tasks` / `team:get-idle-states`
// 的真实返回（字段名来自 main bundle 的 team 映射代码与 team_* 表结构），内容是示意文本。

export const TEAM_INSTANCES = [
  {
    id: 'team-instance-demo-1',
    teamId: 'team-demo-1',
    name: '桌面对话重构',
    status: 'running',
    workingDirectory: 'd:/AI/demo-project',
    task: '把会话页拆成可并行的四个子任务',
    startedAt: '2026-11-16T02:10:00.000Z',
  },
];

export const TEAM_TASKS = [
  {
    id: 'task-demo-1', instanceId: 'team-instance-demo-1', title: '梳理现有会话页的组件边界',
    description: '列出依赖、产出边界清单', status: 'done', assignedTo: 'architect', priority: 'high',
    createdAt: '2026-11-16T02:11:00.000Z', completedAt: '2026-11-16T02:24:00.000Z',
    summary: '会话页拆成 4 个组件，2 个可直接复用',
  },
  {
    id: 'task-demo-2', instanceId: 'team-instance-demo-1', title: '实现团队任务板只读视图',
    description: '五列看板：待办 / 进行中 / 等待 / 待评审 / 已完成', status: 'in_progress',
    assignedTo: 'frontend', priority: 'high', createdAt: '2026-11-16T02:25:00.000Z',
  },
  {
    id: 'task-demo-3', instanceId: 'team-instance-demo-1', title: '补齐任务卡的审批状态徽标',
    status: 'waiting', assignedTo: 'frontend', priority: 'normal',
    createdAt: '2026-11-16T02:26:00.000Z', dependencies: ['task-demo-2'],
  },
  {
    id: 'task-demo-4', instanceId: 'team-instance-demo-1', title: '评审任务板与真实数据的字段对齐',
    status: 'review', assignedTo: 'reviewer', priority: 'normal', createdAt: '2026-11-16T02:30:00.000Z',
  },
];

export const TEAM_IDLE_STATES = [
  { roleName: 'architect', displayName: '架构', status: 'idle' },
  { roleName: 'frontend', displayName: '前端', status: 'busy' },
  { roleName: 'reviewer', displayName: '评审', status: 'idle' },
];
