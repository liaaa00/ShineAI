'use strict';

const path = require('node:path');

function normalizeSkillCommand(command) {
  return String(command || '').trim().replace(/^\/+/, '').toLowerCase();
}

function skillIdStem(id) {
  return String(id || '').trim().replace(/^(?:dir:|builtin-|shineai-)/i, '').toLowerCase();
}

function isBuiltinSkill(skill) {
  return Boolean(skill && (skill.source === 'builtin' || skill.origin === 'builtin'));
}

function findMatchingInstalledSkill(allSkills, candidate) {
  const list = Array.isArray(allSkills) ? allSkills.filter(Boolean) : [];
  if (!list.length || !candidate) return null;

  const candId = String(candidate.id || '').trim();
  const candCmd = normalizeSkillCommand(candidate.slashCommand || candidate.skillId || '');
  const candSkillId = normalizeSkillCommand(candidate.skillId || '');
  const candMarkers = (Array.isArray(candidate.tags) ? candidate.tags : [])
    .filter((tag) => typeof tag === 'string' && tag.startsWith('mk:'));

  // Always prioritize matching built-in skills first so duplicates never hide built-ins.
  const ordered = [
    ...list.filter(isBuiltinSkill),
    ...list.filter((skill) => !isBuiltinSkill(skill)),
  ];

  for (const skill of ordered) {
    if (candId && skill.id === candId) return skill;

    if (candMarkers.length > 0 && Array.isArray(skill.tags)) {
      if (candMarkers.some((marker) => skill.tags.includes(marker))) return skill;
    }

    const rowCmd = normalizeSkillCommand(skill.slashCommand);
    const rowStem = skillIdStem(skill.id);
    if (candCmd && (candCmd === rowCmd || candCmd === rowStem)) {
      return skill;
    }

    if (candSkillId) {
      const dirBase = skill.dirPath ? path.basename(String(skill.dirPath)).toLowerCase() : '';
      if (candSkillId === rowCmd || (dirBase && candSkillId === dirBase)) {
        return skill;
      }
    }
  }

  return null;
}

function findDuplicateUserSkills(allSkills) {
  const list = Array.isArray(allSkills) ? allSkills.filter(Boolean) : [];
  const builtins = list.filter(isBuiltinSkill);
  const builtinCmds = new Set(builtins.map((s) => normalizeSkillCommand(s.slashCommand)).filter(Boolean));
  const builtinStems = new Set(builtins.map((s) => skillIdStem(s.id)).filter(Boolean));

  const seenUserCmds = new Set();
  const duplicates = [];

  for (const skill of list) {
    if (isBuiltinSkill(skill)) continue;
    const cmd = normalizeSkillCommand(skill.slashCommand);
    const stem = skillIdStem(skill.id);

    if ((cmd && builtinCmds.has(cmd)) || (stem && builtinStems.has(stem))) {
      duplicates.push(skill);
      continue;
    }

    if (cmd) {
      if (seenUserCmds.has(cmd)) {
        duplicates.push(skill);
        continue;
      }
      seenUserCmds.add(cmd);
    }
  }

  return duplicates;
}

function cleanupDuplicateSkills(database) {
  const allSkills = database?.getAllSkills?.() || [];
  const duplicates = findDuplicateUserSkills(allSkills);
  const removedIds = [];
  const removedNames = [];

  for (const skill of duplicates) {
    if (isBuiltinSkill(skill)) continue;
    if (database?.deleteSkill?.(skill.id)) {
      removedIds.push(skill.id);
      removedNames.push(skill.name || skill.id);
    }
  }

  return {
    removed: removedIds.length,
    removedIds,
    removedNames,
  };
}

module.exports = {
  normalizeSkillCommand,
  isBuiltinSkill,
  findMatchingInstalledSkill,
  findDuplicateUserSkills,
  cleanupDuplicateSkills,
};
