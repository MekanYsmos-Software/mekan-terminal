import { ipcMain, dialog, BrowserWindow } from 'electron';
import crypto from 'crypto';
import path from 'path';
import * as configStore from '../config-store';
import type { Project, ProjectGroup, ProjectLayout, ProjectTask } from '@shared/types';
import { DEFAULT_GROUP_ID } from '@shared/types';

function ensureDefaultGroup(): ProjectGroup[] {
  let groups = configStore.readGroups() as ProjectGroup[];
  if (!groups.find((g) => g.id === DEFAULT_GROUP_ID)) {
    const defaultGroup: ProjectGroup = { id: DEFAULT_GROUP_ID, name: 'General', collapsed: false, order: 0 };
    groups.unshift(defaultGroup);
    groups.forEach((g, i) => (g.order = i));
    configStore.writeGroups(groups);
  }
  return groups;
}

function migrateProjectsToGroups() {
  ensureDefaultGroup();
  const projects = configStore.readProjects() as Project[];
  let changed = false;
  for (const p of projects) {
    if (!p.groupId) {
      p.groupId = DEFAULT_GROUP_ID;
      changed = true;
    }
  }
  if (changed) configStore.writeProjects(projects);
}

export function register() {
  migrateProjectsToGroups();

  ipcMain.handle('project:list', (): Project[] => {
    return configStore.readProjects() as Project[];
  });

  ipcMain.handle('project:add', (_event, folderPath: string, name: string): Project => {
    const projects = configStore.readProjects() as Project[];
    const groups = ensureDefaultGroup();
    const firstGroup = groups.sort((a, b) => a.order - b.order)[0];
    const project: Project = {
      id: crypto.randomUUID(),
      name: name || path.basename(folderPath),
      path: folderPath,
      order: projects.filter((p) => p.groupId === firstGroup.id).length,
      groupId: firstGroup.id,
    };
    projects.push(project);
    configStore.writeProjects(projects);
    return project;
  });

  ipcMain.handle('project:remove', (_event, id: string) => {
    let projects = configStore.readProjects() as Project[];
    projects = projects.filter((p) => p.id !== id);
    projects.forEach((p, i) => (p.order = i));
    configStore.writeProjects(projects);
  });

  ipcMain.handle('project:rename', (_event, id: string, name: string) => {
    const projects = configStore.readProjects() as Project[];
    const project = projects.find((p) => p.id === id);
    if (project) {
      project.name = name;
      configStore.writeProjects(projects);
    }
  });

  ipcMain.handle('project:reorder', (_event, ids: string[]) => {
    const projects = configStore.readProjects() as Project[];
    for (const p of projects) {
      const idx = ids.indexOf(p.id);
      if (idx >= 0) p.order = idx;
    }
    configStore.writeProjects(projects);
  });

  ipcMain.handle('project:set-server-command', (_event, id: string, command: string) => {
    const projects = configStore.readProjects() as Project[];
    const project = projects.find((p) => p.id === id);
    if (project) {
      project.serverCommand = command;
      configStore.writeProjects(projects);
    }
  });

  ipcMain.handle('project:set-worktree-base', (_event, id: string, basePath: string) => {
    const projects = configStore.readProjects() as Project[];
    const project = projects.find((p) => p.id === id);
    if (project) {
      project.worktreeBasePath = basePath || undefined;
      configStore.writeProjects(projects);
    }
  });

  ipcMain.handle('project:select-folder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      title: 'Select Project Folder',
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('layout:load', (_event, projectId: string): ProjectLayout | null => {
    return configStore.readLayout(projectId) as ProjectLayout | null;
  });

  ipcMain.handle('layout:save', (_event, layout: ProjectLayout) => {
    configStore.writeLayout(layout.projectId, layout);
  });

  ipcMain.handle('project:set-logo', async (event, id: string): Promise<string | null> => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      title: 'Select Project Logo',
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'svg', 'ico', 'webp'] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0];
    const projects = configStore.readProjects() as Project[];
    const project = projects.find((p) => p.id === id);
    if (project) {
      project.logo = filePath;
      configStore.writeProjects(projects);
    }
    return filePath;
  });

  ipcMain.handle('project:clear-logo', (_event, id: string) => {
    const projects = configStore.readProjects() as Project[];
    const project = projects.find((p) => p.id === id);
    if (project) {
      delete project.logo;
      configStore.writeProjects(projects);
    }
  });

  ipcMain.handle('project:move-to-group', (_event, id: string, groupId: string) => {
    const projects = configStore.readProjects() as Project[];
    const project = projects.find((p) => p.id === id);
    if (project) {
      project.groupId = groupId;
      project.order = projects.filter((p) => p.groupId === groupId && p.id !== id).length;
      configStore.writeProjects(projects);
    }
  });

  ipcMain.handle('group:list', (): ProjectGroup[] => {
    return ensureDefaultGroup();
  });

  ipcMain.handle('group:create', (_event, name: string): ProjectGroup => {
    const groups = ensureDefaultGroup();
    const group: ProjectGroup = {
      id: crypto.randomUUID(),
      name,
      collapsed: false,
      order: groups.length,
    };
    groups.push(group);
    configStore.writeGroups(groups);
    return group;
  });

  ipcMain.handle('group:remove', (_event, id: string) => {
    if (id === DEFAULT_GROUP_ID) return;
    let groups = configStore.readGroups() as ProjectGroup[];
    groups = groups.filter((g) => g.id !== id);
    groups.forEach((g, i) => (g.order = i));
    configStore.writeGroups(groups);
    const projects = configStore.readProjects() as Project[];
    for (const p of projects) {
      if (p.groupId === id) p.groupId = DEFAULT_GROUP_ID;
    }
    configStore.writeProjects(projects);
  });

  ipcMain.handle('group:rename', (_event, id: string, name: string) => {
    if (id === DEFAULT_GROUP_ID) return;
    const groups = configStore.readGroups() as ProjectGroup[];
    const group = groups.find((g) => g.id === id);
    if (group) {
      group.name = name;
      configStore.writeGroups(groups);
    }
  });

  ipcMain.handle('group:reorder', (_event, ids: string[]) => {
    const groups = configStore.readGroups() as ProjectGroup[];
    const ordered = ids
      .map((id, index) => {
        const g = groups.find((gr) => gr.id === id);
        if (g) g.order = index;
        return g;
      })
      .filter(Boolean) as ProjectGroup[];
    configStore.writeGroups(ordered);
  });

  ipcMain.handle('group:toggle-collapse', (_event, id: string) => {
    const groups = configStore.readGroups() as ProjectGroup[];
    const group = groups.find((g) => g.id === id);
    if (group) {
      group.collapsed = !group.collapsed;
      configStore.writeGroups(groups);
    }
  });

  ipcMain.handle('tasks:list', (_event, projectId: string): ProjectTask[] => {
    return configStore.readTasks(projectId) as ProjectTask[];
  });

  ipcMain.handle('tasks:save', (_event, projectId: string, tasks: ProjectTask[]) => {
    configStore.writeTasks(projectId, tasks);
  });
}
