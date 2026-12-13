import type { Project } from '../../shared/types';
import { renderUiIcon } from './uiIcons';

export function sortedProjects(projects: readonly Project[]): Project[] {
  return [...projects].sort((a, b) =>
    Number(b.isPinned === true) - Number(a.isPinned === true) || a.sortIndex - b.sortIndex
  );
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
