export const DEFAULT_VISIBLE_SUBAGENTS = 6;

const AGENT_PREFIX_RE = /^Agent\s*[:：]\s*/i;

const STATUS_PRIORITY = {
  running: 0,
  pending: 1,
  waiting: 2,
  failed: 3,
  completed: 4,
  cancelled: 5,
};

export function stripAgentPrefix(name) {
  const raw = typeof name === 'string' ? name.trim() : '';
  if (!raw) return '';
  const stripped = raw.replace(AGENT_PREFIX_RE, '').trim();
  return stripped || raw;
}

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function getAgentTimestamp(agent, childSession) {
  return (
    parseTimestamp(agent?.updatedAt) ||
    parseTimestamp(agent?.completedAt) ||
    parseTimestamp(agent?.startedAt) ||
    parseTimestamp(agent?.createdAt) ||
    parseTimestamp(childSession?.updatedAt) ||
    parseTimestamp(childSession?.startedAt) ||
    parseTimestamp(childSession?.createdAt) ||
    0
  );
}

export function sortSidebarAgents(agents, sessionsById = null) {
  if (!Array.isArray(agents) || agents.length <= 1) return Array.isArray(agents) ? agents : [];
  return agents
    .map((agent, index) => {
      const childSession =
        sessionsById && typeof sessionsById.get === 'function'
          ? sessionsById.get(agent?.childSessionId)
          : null;
      return {
        agent,
        index,
        priority: STATUS_PRIORITY[agent?.status] ?? 9,
        ts: getAgentTimestamp(agent, childSession),
      };
    })
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.ts !== b.ts) return b.ts - a.ts;
      return b.index - a.index;
    })
    .map((entry) => entry.agent);
}

export function sliceVisibleSidebarAgents(sortedAgents, showAll = false, defaultLimit = DEFAULT_VISIBLE_SUBAGENTS) {
  if (!Array.isArray(sortedAgents) || sortedAgents.length === 0) {
    return { visible: [], hiddenCount: 0, activeCount: 0, limit: defaultLimit };
  }
  const activeCount = sortedAgents.filter(
    (agent) => agent?.status === 'running' || agent?.status === 'pending' || agent?.status === 'waiting',
  ).length;
  if (showAll) {
    return {
      visible: sortedAgents,
      hiddenCount: 0,
      activeCount,
      limit: sortedAgents.length,
    };
  }
  const limit = Math.max(defaultLimit, activeCount);
  const visible = sortedAgents.slice(0, limit);
  return {
    visible,
    hiddenCount: Math.max(0, sortedAgents.length - visible.length),
    activeCount,
    limit,
  };
}

export function getSidebarAgentVisual(status) {
  switch (status) {
    case 'running':
      return { dotColor: '#3FB950', pulse: true, showLabel: true, labelColor: '#3FB950' };
    case 'pending':
    case 'waiting':
      return { dotColor: '#D29922', pulse: true, showLabel: true, labelColor: '#D29922' };
    case 'failed':
      return { dotColor: '#F85149', pulse: false, showLabel: true, labelColor: '#F85149' };
    case 'cancelled':
      return { dotColor: 'var(--color-text-disabled, #6E7681)', pulse: false, showLabel: false, labelColor: '' };
    case 'completed':
    default:
      return { dotColor: 'var(--color-text-muted, #8B949E)', pulse: false, showLabel: false, labelColor: '' };
  }
}

export function buildSidebarAgentTooltip(agent, statusLabel, childSession = null) {
  const title = stripAgentPrefix(agent?.name) || String(agent?.name || agent?.agentId || '');
  const parts = [title];
  if (statusLabel) parts.push(String(statusLabel));
  const model = childSession?.config?.model;
  const provider = childSession?.config?.providerId;
  if (model && provider) parts.push(`${provider} · ${model}`);
  else if (model) parts.push(String(model));
  else if (provider) parts.push(String(provider));
  return parts.join('\n');
}
