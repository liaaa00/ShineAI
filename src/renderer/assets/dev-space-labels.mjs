// Count path suffixes once per grouping change, outside the sidebar row render.
export function labelDirectoryGroups(groups) {
  const counts = new Map();
  const candidates = new Map();
  for (const group of groups) {
    if (group.type !== 'directory') continue;
    const parts = String(group.subtitle || group.key).split(/[\\/]/).filter(Boolean);
    const suffixes = parts.map((_, index) => parts.slice(-index - 1).join(' / '));
    candidates.set(group, suffixes);
    for (const suffix of suffixes) {
      const key = suffix.toLowerCase();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return groups.map(group => {
    const suffixes = candidates.get(group);
    if (!suffixes?.length) return group;
    const displayTitle = suffixes.find(suffix => counts.get(suffix.toLowerCase()) === 1) || suffixes.at(-1);
    return { ...group, displayTitle };
  });
}
