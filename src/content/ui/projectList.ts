import type { Project } from '../../shared/types';
import { renderUiIcon } from './uiIcons';

export function sortedProjects(projects: readonly Project[]): Project[] {
  return [...projects].sort((a, b) =>
    Number(b.isPinned === true) - Number(a.isPinned === true) || a.sortIndex - b.sortIndex
  );
}

export function computeReorderedProjectIds(
  projects: readonly Project[],
  draggedId: string,
  targetId: string,
  placement: 'before' | 'after'
): string[] | null {
  if (draggedId === targetId) return null;
  const sorted = sortedProjects(projects);
  const dragged = sorted.find((project) => project.id === draggedId);
  const target = sorted.find((project) => project.id === targetId);
  if (!dragged || !target) return null;
  if ((dragged.isPinned === true) !== (target.isPinned === true)) return null;

  const currentIds = sorted.map((project) => project.id);
  const reordered = currentIds.filter((id) => id !== draggedId);
  const targetIndex = reordered.indexOf(targetId);
  if (targetIndex === -1) return null;
  reordered.splice(placement === 'before' ? targetIndex : targetIndex + 1, 0, draggedId);

  return reordered.some((id, index) => id !== currentIds[index]) ? reordered : null;
}

export function renderProjectPin(project: Project): string {
  if (!project.isPinned) return '';
  return `<span class="gp-project-pin" role="img" aria-label="Pinned project" title="Pinned project">${renderUiIcon('pin', 14)}</span>`;
}

export const MOVE_PIN_CSS = `
  .gp-move-item .gp-project-pin, .gp-submenu .gp-menu-item .gp-project-pin {
    display: flex;
    flex: 0 0 14px;
    color: var(--gp-muted);
  }
  .gp-move-item .gp-project-pin svg, .gp-submenu .gp-menu-item .gp-project-pin svg {
    width: 14px;
    height: 14px;
    flex: 0 0 14px;
  }
`;
