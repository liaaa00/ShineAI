// 侧栏：按「项目 → 会话」两层组织。
// 结构与样式来自 dsh：
//   packages/client/ui-sidebar/src/client/SidebarRoot.module.css（骨架：品牌行/新会话/面板入口/底部）
//   packages/client/ui-workspace/src/client/rows/Rows.module.css（projectRow / sessionRow / 缩进）
// Rows.module.css 的会话行用 --dsh-workspace-indent 做缩进（它自己的 padding-inline-start 里算进去），
// 项目行默认显示文件夹、hover 显示折叠箭头，都是那份 CSS 的原样行为。
// 组件本身重写：dsh 的 SidebarRoot 绑着 slots/stores/拖拽树，这里按同样的 class 组合重建。
import { useState, type CSSProperties } from 'react';
import clsx from 'clsx';
import {
  IconNewChatOutlineRegular,
  IconSearchOutlineRegular,
  IconFlatListOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconFolderOpenRegular,
  IconFolderCloseRegular,
  IconCodeOutlineRegular,
  IconLayersOutlineRegular,
  IconSettingsOutlineRegular,
  IconPanelLeftOutlineRegular,
  IconPlusOutlineRegular,
  IconTriangleRightFillRegular,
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

export interface SidebarProject {
  readonly id: string;
  readonly name: string;
  readonly sessions: ReadonlyArray<SidebarSession>;
  /** 初始折叠状态；之后由点击控制。 */
  readonly collapsed?: boolean;
  /** 当前正在进行的项目，文件夹图标高亮。 */
  readonly active?: boolean;
}

export interface SidebarProps {
  readonly projects: ReadonlyArray<SidebarProject>;
  readonly panels?: ReadonlyArray<{ id: string; label: string; active?: boolean }>;
  readonly brandName?: string;
  readonly onSelect?: (sessionId: string) => void;
}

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

/** 会话行相对项目行的缩进（dsh 的 --dsh-workspace-indent）。 */
const INDENT: CSSProperties = { ['--dsh-workspace-indent' as string]: '20px' };

export function Sidebar({ projects, panels = DEFAULT_PANELS, brandName = 'ShineAI', onSelect }: SidebarProps) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(
    () => Object.fromEntries(projects.map((project) => [project.id, project.collapsed === true])),
  );
  const toggle = (id: string) => setCollapsed((current) => ({ ...current, [id]: !current[id] }));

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

      {/* dsh 的滚动结构：scrollRegion 定高，里面是 scrollArea 两列网格
          （row2 = 面板入口，row4 = 工作区树），面板与项目行各就各位才能正确滚动。 */}
      <div className={css.scrollRegion}>
        <div className={css.scrollArea}>
          <div className={css.panelList}>
            {panels.map((panel) => {
              const Icon = PANEL_ICON[panel.id] ?? IconFlatListOutlineRegular;
              return (
                <button key={panel.id} type="button" className={css.panelRow} aria-current={panel.active ? 'page' : undefined}>
                  <span className={css.panelGlyph} aria-hidden><Icon size={16} /></span>
                  <span className={css.panelTitle}>{panel.label}</span>
                </button>
              );
            })}
          </div>

          <div className={css.regionArea}>
          <div className={extraCss.groupTitle}>项目</div>

          {projects.map((project) => {
        const open = collapsed[project.id] !== true;
        const FolderIcon = open ? IconFolderOpenRegular : IconFolderCloseRegular;
        return (
          <section key={project.id}>
            <div
              className={rowsCss.projectRow}
              role="button"
              tabIndex={0}
              aria-expanded={open}
              onClick={() => toggle(project.id)}
              onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(project.id); } }}
            >
              <span className={extraCss.folder} aria-hidden>
                <FolderIcon size={16} className={project.active ? rowsCss.folderActive : undefined} />
              </span>
              <span className={rowsCss.chevron} aria-hidden>
                <IconTriangleRightFillRegular size={8} className={clsx(rowsCss.arrow, open && rowsCss.arrowOpen)} />
              </span>
              <span className={rowsCss.projectText}>
                <span className={rowsCss.title}>{project.name}</span>
              </span>
            </div>

            {open
              ? project.sessions.map((session) => (
                  <div
                    key={session.id}
                    className={clsx(rowsCss.sessionRow, session.selected && rowsCss.selected)}
                    style={INDENT}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelect?.(session.id)}
                    onKeyDown={(event) => { if (event.key === 'Enter') onSelect?.(session.id); }}
                  >
                    <span className={rowsCss.slot} aria-hidden />
                    <span className={rowsCss.title}>{session.title}</span>
                    {session.time !== undefined ? <span className={rowsCss.time}>{session.time}</span> : null}
                  </div>
                ))
              : null}
          </section>
        );
      })}
          </div>
        </div>
      </div>

      {/* 底部：dsh 是「additive actions 在 Settings 之上」两段，都是整行入口不是裸图标。 */}
      <div className={css.footArea}>
        <div className={css.footerActions}>
          <button type="button" className={css.panelRow}>
            <span className={css.panelGlyph} aria-hidden><IconPlusOutlineRegular size={16} /></span>
            <span className={css.panelTitle}>添加项目</span>
          </button>
        </div>
        <div className={css.settingsArea}>
          <button type="button" className={css.panelRow}>
            <span className={css.panelGlyph} aria-hidden><IconSettingsOutlineRegular size={16} /></span>
            <span className={css.panelTitle}>设置</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
