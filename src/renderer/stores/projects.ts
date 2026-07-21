import { create } from 'zustand';
import type { Project, ProjectGroup } from '@shared/types';
import { DEFAULT_GROUP_ID } from '@shared/types';

interface ProjectsState {
  projects: Project[];
  groups: ProjectGroup[];
  activeProjectId: string | null;
  loading: boolean;

  load(): Promise<void>;
  addProject(): Promise<void>;
  removeProject(id: string): Promise<void>;
  renameProject(id: string, name: string): Promise<void>;
  reorderProjects(ids: string[]): Promise<void>;
  setServerCommand(id: string, command: string): Promise<void>;
  setWorktreeBase(id: string, basePath: string): Promise<void>;
  setLogo(id: string): Promise<void>;
  clearLogo(id: string): Promise<void>;
  setActiveProject(id: string): void;
  moveProjectToGroup(projectId: string, groupId: string): Promise<void>;

  createGroup(name: string): Promise<void>;
  removeGroup(id: string): Promise<void>;
  renameGroup(id: string, name: string): Promise<void>;
  reorderGroups(ids: string[]): Promise<void>;
  toggleGroupCollapse(id: string): Promise<void>;
}

export const useProjectsStore = create<ProjectsState>((set, get) => ({
  projects: [],
  groups: [],
  activeProjectId: null,
  loading: false,

  async load() {
    set({ loading: true });
    const [projects, groups] = await Promise.all([
      window.mekan.project.list(),
      window.mekan.group.list(),
    ]);
    const sortedProjects = projects.sort((a, b) => a.order - b.order);
    const sortedGroups = groups.sort((a, b) => a.order - b.order);
    set({
      projects: sortedProjects,
      groups: sortedGroups,
      loading: false,
      activeProjectId: get().activeProjectId ?? sortedProjects[0]?.id ?? null,
    });
  },

  async addProject() {
    const folderPath = await window.mekan.project.selectFolder();
    if (!folderPath) return;
    const project = await window.mekan.project.add(folderPath, '');
    set((s) => ({
      projects: [...s.projects, project],
      activeProjectId: project.id,
    }));
  },

  async removeProject(id) {
    await window.mekan.project.remove(id);
    set((s) => {
      const projects = s.projects.filter((p) => p.id !== id);
      return {
        projects,
        activeProjectId: s.activeProjectId === id ? (projects[0]?.id ?? null) : s.activeProjectId,
      };
    });
  },

  async renameProject(id, name) {
    await window.mekan.project.rename(id, name);
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? { ...p, name } : p)),
    }));
  },

  async reorderProjects(ids) {
    await window.mekan.project.reorder(ids);
    const idSet = new Set(ids);
    set((s) => ({
      projects: s.projects.map((p) => {
        const idx = ids.indexOf(p.id);
        return idx >= 0 ? { ...p, order: idx } : p;
      }),
    }));
  },

  async setServerCommand(id, command) {
    await window.mekan.project.setServerCommand(id, command);
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? { ...p, serverCommand: command } : p)),
    }));
  },

  async setWorktreeBase(id, basePath) {
    await window.mekan.project.setWorktreeBase(id, basePath);
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? { ...p, worktreeBasePath: basePath || undefined } : p)),
    }));
  },

  async setLogo(id) {
    const filePath = await window.mekan.project.setLogo(id);
    if (filePath) {
      set((s) => ({
        projects: s.projects.map((p) => (p.id === id ? { ...p, logo: filePath } : p)),
      }));
    }
  },

  async clearLogo(id) {
    await window.mekan.project.clearLogo(id);
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? { ...p, logo: undefined } : p)),
    }));
  },

  setActiveProject(id) {
    set({ activeProjectId: id });
  },

  async moveProjectToGroup(projectId, groupId) {
    await window.mekan.project.moveToGroup(projectId, groupId);
    set((s) => ({
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, groupId } : p)),
    }));
  },

  async createGroup(name) {
    const group = await window.mekan.group.create(name);
    set((s) => ({ groups: [...s.groups, group] }));
  },

  async removeGroup(id) {
    if (id === DEFAULT_GROUP_ID) return;
    await window.mekan.group.remove(id);
    set((s) => ({
      groups: s.groups.filter((g) => g.id !== id),
      projects: s.projects.map((p) => (p.groupId === id ? { ...p, groupId: DEFAULT_GROUP_ID } : p)),
    }));
  },

  async renameGroup(id, name) {
    if (id === DEFAULT_GROUP_ID) return;
    await window.mekan.group.rename(id, name);
    set((s) => ({
      groups: s.groups.map((g) => (g.id === id ? { ...g, name } : g)),
    }));
  },

  async reorderGroups(ids) {
    await window.mekan.group.reorder(ids);
    set((s) => ({
      groups: ids
        .map((id, i) => {
          const g = s.groups.find((gr) => gr.id === id);
          return g ? { ...g, order: i } : null;
        })
        .filter(Boolean) as ProjectGroup[],
    }));
  },

  async toggleGroupCollapse(id) {
    await window.mekan.group.toggleCollapse(id);
    set((s) => ({
      groups: s.groups.map((g) => (g.id === id ? { ...g, collapsed: !g.collapsed } : g)),
    }));
  },
}));
