import type { Project, ProjectReorderIntent } from './types';

export const PROJECT_SORT_STEP = 1024;

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function getProjectGroupSortKey(project: Project): number {
  return project.isPinned === true
    ? (project.pinnedSortIndex ?? project.sortIndex)
    : project.sortIndex;
}

export function sortProjectsForDisplay(projects: readonly Project[]): Project[] {
  return [...projects].sort((a, b) =>
    Number(b.isPinned === true) - Number(a.isPinned === true) ||
    getProjectGroupSortKey(a) - getProjectGroupSortKey(b) ||
    a.createdAt - b.createdAt ||
    compareAscii(a.id, b.id)
  );
}

function sortProjectsByBaseOrder(projects: readonly Project[]): Project[] {
  return [...projects].sort((a, b) =>
    a.sortIndex - b.sortIndex ||
    a.createdAt - b.createdAt ||
    compareAscii(a.id, b.id)
  );
}

function computeCandidateSortKey(leftKey: number | null, rightKey: number | null): number | null {
  if (leftKey === null && rightKey === null) return null;
  let candidate: number;
  if (leftKey === null) {
    candidate = rightKey! - PROJECT_SORT_STEP;
  } else if (rightKey === null) {
    candidate = leftKey + PROJECT_SORT_STEP;
  } else {
    const diff = rightKey - leftKey;
    if (diff <= 0) return null;
    candidate = diff >= 2 ? Math.trunc(leftKey + diff / 2) : leftKey + diff / 2;
  }
  if (!Number.isFinite(candidate)) return null;
  if (leftKey !== null && !(candidate > leftKey)) return null;
  if (rightKey !== null && !(candidate < rightKey)) return null;
  return candidate;
}

function withGroupSortKey(
  project: Project,
  isPinnedGroup: boolean,
  nextKey: number,
  now?: number
): Project {
  if (isPinnedGroup) {
    const nextStamp = now !== undefined ? Math.max(now, (project.pinnedSortUpdatedAt ?? 0) + 1) : project.pinnedSortUpdatedAt;
    if (project.pinnedSortIndex === nextKey && (now === undefined || project.pinnedSortUpdatedAt === nextStamp)) {
      return project;
    }
    return {
      ...project,
      pinnedSortIndex: nextKey,
      ...(nextStamp !== undefined ? { pinnedSortUpdatedAt: nextStamp } : {})
    };
  }
  const nextStamp = now !== undefined ? Math.max(now, (project.sortUpdatedAt ?? 0) + 1) : project.sortUpdatedAt;
  if (project.sortIndex === nextKey && (now === undefined || project.sortUpdatedAt === nextStamp)) {
    return project;
  }
  return {
    ...project,
    sortIndex: nextKey,
    ...(nextStamp !== undefined ? { sortUpdatedAt: nextStamp } : {})
  };
}

export function canApplyProjectReorder(
  projects: readonly Project[],
  intent: ProjectReorderIntent
): boolean {
  if (intent.projectId === intent.targetProjectId) return false;
  if (intent.position !== 'before' && intent.position !== 'after') return false;
  if (typeof intent.pinnedGroup !== 'boolean') return false;
  const dragged = projects.find((project) => project.id === intent.projectId);
  const target = projects.find((project) => project.id === intent.targetProjectId);
  if (!dragged || !target) return false;
  const isPinnedGroup = intent.pinnedGroup;
  if ((dragged.isPinned === true) !== isPinnedGroup || (target.isPinned === true) !== isPinnedGroup) {
    return false;
  }

  const group = sortProjectsForDisplay(
    projects.filter((project) => (project.isPinned === true) === isPinnedGroup)
  );
  const fromIndex = group.findIndex((project) => project.id === intent.projectId);
  const withoutDragged = group.filter((project) => project.id !== intent.projectId);
  const targetIndex = withoutDragged.findIndex((project) => project.id === intent.targetProjectId);
  if (fromIndex === -1 || targetIndex === -1) return false;
  const insertIndex = intent.position === 'before' ? targetIndex : targetIndex + 1;
  return insertIndex !== fromIndex;
}

// 仅在目标项目所属分组内应用相对移动意图，绝不修改项目内容 updatedAt 或跨组篡改置顶顺序。
export function applyRelativeProjectReorder(
  projects: readonly Project[],
  intent: ProjectReorderIntent,
  now?: number
): { projects: Project[]; changed: boolean } {
  if (intent.projectId === intent.targetProjectId) {
    return { projects: [...projects], changed: false };
  }
  if (intent.position !== 'before' && intent.position !== 'after') {
    return { projects: [...projects], changed: false };
  }
  if (typeof intent.pinnedGroup !== 'boolean') {
    return { projects: [...projects], changed: false };
  }
  const dragged = projects.find((project) => project.id === intent.projectId);
  const target = projects.find((project) => project.id === intent.targetProjectId);
  if (!dragged || !target) {
    return { projects: [...projects], changed: false };
  }
  const isPinnedGroup = intent.pinnedGroup;
  if ((dragged.isPinned === true) !== isPinnedGroup || (target.isPinned === true) !== isPinnedGroup) {
    return { projects: [...projects], changed: false };
  }

  const group = sortProjectsForDisplay(
    projects.filter((project) => (project.isPinned === true) === isPinnedGroup)
  );
  const fromIndex = group.findIndex((project) => project.id === intent.projectId);
  const withoutDragged = group.filter((project) => project.id !== intent.projectId);
  const targetIndex = withoutDragged.findIndex((project) => project.id === intent.targetProjectId);
  if (fromIndex === -1 || targetIndex === -1) {
    return { projects: [...projects], changed: false };
  }
  const insertIndex = intent.position === 'before' ? targetIndex : targetIndex + 1;
  if (insertIndex === fromIndex) {
    return { projects: [...projects], changed: false };
  }

  const nextGroup = [...withoutDragged];
  nextGroup.splice(insertIndex, 0, dragged);

  const left = insertIndex > 0 ? nextGroup[insertIndex - 1] : null;
  const right = insertIndex + 1 < nextGroup.length ? nextGroup[insertIndex + 1] : null;
  const candidateKey = computeCandidateSortKey(
    left ? getProjectGroupSortKey(left) : null,
    right ? getProjectGroupSortKey(right) : null
  );

  const updates = new Map<string, Project>();
  if (candidateKey !== null) {
    updates.set(dragged.id, withGroupSortKey(dragged, isPinnedGroup, candidateKey, now));
  } else if (isPinnedGroup) {
    // 置顶组键冲突或精度耗尽时，仅重整置顶组的 pinnedSortIndex，保留基础 sortIndex 与内容 updatedAt。
    nextGroup.forEach((project, index) => {
      const targetKey = index * PROJECT_SORT_STEP;
      if (project.pinnedSortIndex !== targetKey) {
        updates.set(project.id, withGroupSortKey(project, true, targetKey, now));
      }
    });
  } else {
    // 普通组基础 sortIndex 重整时按全局基础序列（含置顶项目原位）统一重编号，保证取消置顶后仍回到原位。
    const baseWithoutDragged = sortProjectsByBaseOrder(projects).filter(
      (project) => project.id !== dragged.id
    );
    const baseTargetIndex = baseWithoutDragged.findIndex((project) => project.id === target.id);
    const nextBaseOrder = [...baseWithoutDragged];
    nextBaseOrder.splice(
      intent.position === 'before' ? baseTargetIndex : baseTargetIndex + 1,
      0,
      dragged
    );
    nextBaseOrder.forEach((project, index) => {
      const targetKey = index * PROJECT_SORT_STEP;
      if (project.sortIndex !== targetKey) {
        let updated = withGroupSortKey(project, false, targetKey, now);
        // 置顶项目尚无显式 pinnedSortIndex 时，先固化原回退 sortIndex，防止重整基础索引翻转置顶展示顺序。
        if (project.isPinned === true && project.pinnedSortIndex === undefined) {
          updated = {
            ...updated,
            pinnedSortIndex: project.sortIndex
          };
        }
        updates.set(project.id, updated);
      }
    });
  }

  if (updates.size === 0) {
    return { projects: [...projects], changed: false };
  }

  return {
    projects: projects.map((project) => updates.get(project.id) ?? project),
    changed: true
  };
}
