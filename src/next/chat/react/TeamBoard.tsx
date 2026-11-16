// 团队任务板（只读）：一个实例一张五列看板。
//
// 数据面与读法：
//   instances ← team:list-instances（无参）
//   tasks     ← team:get-tasks(instanceId)
//   members   ← team:get-idle-states(instanceId)
// 本组件只读，不提供 claim/complete 等写操作 —— 写操作要走审批，不在这一版里偷偷接。
import clsx from 'clsx';
import css from './teamBoard.module.css';

export interface TeamInstance {
  readonly id: string;
  readonly name?: string;
  readonly status?: string;
  readonly task?: string;
  readonly workingDirectory?: string;
  readonly startedAt?: string;
}

export interface TeamTask {
  readonly id: string;
  readonly title?: string;
  readonly description?: string;
  readonly status?: string;
  readonly assignedTo?: string;
  readonly priority?: string;
  readonly summary?: string;
  readonly completedAt?: string;
  readonly createdAt?: string;
  readonly dependencies?: ReadonlyArray<string>;
}

export interface TeamMember {
  readonly roleName?: string;
  readonly displayName?: string;
  readonly status?: string;
}

export interface TeamBoardProps {
  readonly instances: ReadonlyArray<TeamInstance>;
  readonly selectedId?: string;
  readonly tasks: ReadonlyArray<TeamTask>;
  readonly members: ReadonlyArray<TeamMember>;
  readonly source: 'live' | 'fixture';
  readonly note?: string | null;
  readonly onSelect?: (instanceId: string) => void;
}

/** 团队任务状态落在哪一列。未知状态进"待办"而不是丢掉。 */
const COLUMNS = [
  { key: 'todo', label: '待办' },
  { key: 'in_progress', label: '进行中' },
  { key: 'waiting', label: '等待' },
  { key: 'review', label: '待评审' },
  { key: 'done', label: '已完成' },
] as const;

type ColumnKey = (typeof COLUMNS)[number]['key'];

export function columnOf(status: unknown): ColumnKey {
  switch (String(status ?? '').toLowerCase()) {
    case 'in_progress':
    case 'running':
    case 'active':
    case 'claimed':
      return 'in_progress';
    case 'waiting':
    case 'blocked':
    case 'error':
    case 'failed':
    case 'cancelled':
    case 'paused':
      return 'waiting';
    case 'review':
    case 'pending_review':
    case 'submitted':
      return 'review';
    case 'done':
    case 'completed':
    case 'approved':
      return 'done';
    default:
      return 'todo';
  }
}

const PRIORITY_LABEL: Record<string, string> = { high: '高', critical: '紧急', normal: '普通', low: '低' };

function TaskCard({ task }: { task: TeamTask }) {
  return (
    <article className={css.card} data-task-id={task.id}>
      <p className={css.title}>{task.title || '（无标题任务）'}</p>
      {task.description ? <p className={css.desc}>{task.description}</p> : null}
      <div className={css.meta}>
        {task.assignedTo ? <span className={css.owner}>{task.assignedTo}</span> : <span className={css.unassigned}>未指派</span>}
        {task.priority ? <span className={css.priority} data-priority={task.priority}>{PRIORITY_LABEL[task.priority] ?? task.priority}</span> : null}
        {task.dependencies?.length ? <span className={css.dep}>依赖 {task.dependencies.length}</span> : null}
      </div>
      {task.summary ? <p className={css.summary} title={task.summary}>{task.summary}</p> : null}
    </article>
  );
}

export function TeamBoard({ instances, selectedId, tasks, members, source, note, onSelect }: TeamBoardProps) {
  const current = instances.find((instance) => instance.id === selectedId) ?? instances[0];
  const buckets = new Map<ColumnKey, TeamTask[]>(COLUMNS.map((column) => [column.key, []]));
  for (const task of tasks) buckets.get(columnOf(task.status))!.push(task);

  return (
    <div className={css.board}>
      <header className={css.bar}>
        <b>团队任务板</b>
        {instances.length ? (
          <select
            className={css.picker}
            value={current?.id ?? ''}
            onChange={(event) => onSelect?.(event.target.value)}
            aria-label="选择团队实例"
          >
            {instances.map((instance) => (
              <option key={instance.id} value={instance.id}>
                {(instance.name || instance.id) + (instance.status ? `（${instance.status}）` : '')}
              </option>
            ))}
          </select>
        ) : (
          <span className={css.empty}>没有团队实例</span>
        )}
        {members.length ? (
          <span className={css.members}>
            {members.map((member) => (
              <span key={member.roleName ?? member.displayName} className={css.member} data-state={member.status ?? 'unknown'}>
                {member.displayName || member.roleName}
              </span>
            ))}
          </span>
        ) : null}
        <span className={css.source} title={note ?? ''}>{source === 'live' ? '实机数据' : '离线夹具'}</span>
      </header>

      {current?.task ? <p className={css.goal}>任务目标：{current.task}</p> : null}

      <div className={css.columns}>
        {COLUMNS.map((column) => {
          const items = buckets.get(column.key) ?? [];
          return (
            <section key={column.key} className={css.column} data-column={column.key}>
              <h3 className={css.columnHead}>
                {column.label}
                <span className={css.count}>{items.length}</span>
              </h3>
              <div className={clsx(css.cards, !items.length && css.cardsEmpty)}>
                {items.length ? items.map((task) => <TaskCard key={task.id} task={task} />) : <p className={css.empty}>—</p>}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
