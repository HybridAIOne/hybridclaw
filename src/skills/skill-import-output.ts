/**
 * CLI and gateway import receipts report the scanner decision and the catalog
 * entry selected for the installed path. Reading an install result requires
 * skill discovery only and never initializes the agent runtime.
 */
import { loadSkillCatalog } from './skills.js';
import type { SkillImportResult } from './skills-import.js';

export function buildGuardWarningLines(result: SkillImportResult): string[] {
  if (result.guardSkipped) {
    return [
      `Security scanner skipped for ${result.skillName} because --skip-skill-scan was set.`,
    ];
  }

  if (result.guardOverrideApplied) {
    const findingCount = result.guardFindingsCount ?? 0;
    return [
      `Security scanner reported caution findings for ${result.skillName} (${findingCount} finding${findingCount === 1 ? '' : 's'}); proceeding because --force was set.`,
    ];
  }

  return [];
}

/** Verify the installed copy is the entry selected by this runtime's catalog. */
export function importedSkillCatalogLine(result: {
  skillName: string;
  skillDir: string;
}): string {
  const skill = loadSkillCatalog({ logBlockedSkills: false }).find(
    (entry) =>
      entry.name === result.skillName && entry.baseDir === result.skillDir,
  );
  const state = !skill
    ? 'not selected'
    : !skill.available
      ? 'unavailable'
      : skill.enabled
        ? 'enabled'
        : 'disabled';
  return `Catalog: ${result.skillName} [${state}]`;
}
