// 侧栏：结构与样式来自 dsh
//   packages/client/ui-sidebar/src/client/SidebarRoot.module.css（骨架：品牌行/新会话/面板入口/底部）
//   packages/client/ui-workspace/src/client/rows/Rows.module.css（会话行/工作区行）
// 组件本身重写：dsh 的 SidebarRoot 绑着它的 slots/stores/拖拽树，这里按同样的 class 组合重建，
// 数据用 props 传入。
import clsx from 'clsx';
import {
  IconNewChatOutlineRegular,
  IconSearchOutlineRegular,
  IconFlatListOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconCodeOutlineRegular,
  IconLayersOutlineRegular,
  IconSettingsOutlineRegular,
  IconEllipsisOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconPlusOutlineRegular,
} from '../vendor/dsh/primitives/icons/index.tsx';
import css from '../vendor/dsh/sidebar/SidebarRoot.module.css';
import rowsCss from '../vendor/dsh/sidebar/Rows.module.css';
import extraCss from './sidebarExtra.module.css';

export interface SidebarSession {
  readonly id: string;
  readonly title: string;
  readonly time?: string;
  readonly selected?: boolean;
}

export interface SidebarProps {
  readonly groups: ReadonlyArray<{ label: string; sessions: ReadonlyArray<SidebarSession> }>;
  readonly panels?: ReadonlyArray<{ id: string; label: string; active?: boolean }>;
  readonly workspaceName?: string;
  readonly brandName?: string;
  readonly onSelect?: (id: string) => void;
}

// 面板入口的图标映射：与 dsh 的 PanelIcon 同一套语义（会话/搜索/文件/终端/分层）。
const PANEL_ICON = {
  sessions: IconFlatListOutlineRegular,
  search: IconSearchOutlineRegular,
  files: IconFolderOpenOutlineRegular,
  terminal: IconCodeOutlineRegular,
  layers: IconLayersOutlineRegular,
};

const DEFAULT_PANELS = [
  { id: 'sessions', label: '会话', active: true },
  { id: 'search', label: '搜索' },
  { id: 'files', label: '文件' },
  { id: 'terminal', label: '终端' },
];

export function Sidebar({ groups, panels = DEFAULT_PANELS, workspaceName, brandName = 'ShineAI', onSelect }: SidebarProps) {
  return (
    <aside className={css.root} data-dsh-sidebar="">
      <div className={css.logoRow}>
        <span className={css.brand}>
          <span className={css.brandMark} aria-hidden>
            <IconLayersOutlineRegular size={18} />
          </span>
          <span className={css.brandName}>{brandName}</span>
        </span>
        <button type="button" className={css.iconButton} aria-label="收起侧栏">
          <IconPanelLeftOutlineRegular size={16} />
        </button>
      </div>

      <div className={css.newSessionRow}>
        <button type="button" className={css.newSession}>
          <span className={css.newSessionContent}>
            <IconNewChatOutlineRegular size={16} />
            <span className={css.newSessionLabel}>新建会话</span>
          </span>
        </button>
      </div>

      <div className={css.panelList}>
        {panels.map((panel) => {
          const Icon = PANEL_ICON[panel.id] ?? IconFlatListOutlineRegular;
          return (
            <button
              key={panel.id}
              type="button"
              className={css.panelRow}
              aria-current={panel.active ? 'page' : undefined}
            >
              <span className={css.panelGlyph} aria-hidden><Icon size={16} /></span>
              <span className={css.panelTitle}>{panel.label}</span>
            </button>
          );
        })}
      </div>

      {workspaceName !== undefined ? (
        <div className={rowsCss.projectRow} role="button" tabIndex={0}>
          <span className={rowsCss.dot} aria-hidden />
          <span className={rowsCss.projectText}>{workspaceName}</span>
        </div>
      ) : null}

      {groups.map((group) => (
        <section key={group.label}>
          <div className={extraCss.groupTitle}>{group.label}</div>
          {group.sessions.map((session) => (
            <div
              key={session.id}
              className={clsx(rowsCss.sessionRow, session.selected && rowsCss.selected)}
              role="button"
              tabIndex={0}
              onClick={() => onSelect?.(session.id)}
            >
              <span className={rowsCss.title}>{session.title}</span>
              {session.time !== undefined ? <span className={rowsCss.time}>{session.time}</span> : null}
            </div>
          ))}
        </section>
      ))}

      <div className={css.footArea}>
        <button type="button" className={css.panelRow}>
          <span className={css.panelGlyph} aria-hidden><IconPlusOutlineRegular size={16} /></span>
          <span className={css.panelTitle}>添加工作区</span>
        </button>
        <div className={css.footerActions}>
          <button type="button" className={css.iconButton} aria-label="设置"><IconSettingsOutlineRegular size={16} /></button>
          <button type="button" className={css.iconButton} aria-label="更多"><IconEllipsisOutlineRegular size={16} /></button>
        </div>
      </div>
    </aside>
  );
}
