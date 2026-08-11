import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useProjectsStore } from '../../stores/projects';
import { useTerminalsStore } from '../../stores/terminals';
import { DEFAULT_GROUP_ID } from '@shared/types';
import ProjectItem from './ProjectItem';

interface Props {
  onToggleServer(): void;
  serverPopupOpen: boolean;
  onCollapse(): void;
}

export default function Sidebar({ onToggleServer, serverPopupOpen, onCollapse }: Props) {
  const {
    projects, groups, activeProjectId, loading, load,
    addProject, removeProject, renameProject, reorderProjects, setActiveProject,
    createGroup, removeGroup, renameGroup, reorderGroups, toggleGroupCollapse, moveProjectToGroup,
  } = useProjectsStore();

  const loadSavedCounts = useTerminalsStore((s) => s.loadSavedCounts);
  const notifiedProjectIds = useTerminalsStore((s) => s.notifiedProjectIds);
  const clearNotification = useTerminalsStore((s) => s.clearNotification);
  const allTerminals = useTerminalsStore((s) => s.terminals);
  const savedCounts = useTerminalsStore((s) => s.savedCounts);

  const [showActiveOnly, setShowActiveOnly] = useState(false);

  // Mirror ProjectItem's count logic: live terminals when the project is
  // open, otherwise the persisted count, excluding server terminals.
  function projectTerminalCount(projectId: string) {
    if (projectId in allTerminals) {
      return allTerminals[projectId].filter((t) => !t.isServer).length;
    }
    return savedCounts[projectId] || 0;
  }

  const [dragType, setDragType] = useState<'project' | 'group' | null>(null);
  const [dragProjectId, setDragProjectId] = useState<string | null>(null);
  const [dragGroupId, setDragGroupId] = useState<string | null>(null);
  const [overGroupId, setOverGroupId] = useState<string | null>(null);
  const [overProjectId, setOverProjectId] = useState<string | null>(null);
  const dragProjectRef = useRef<string | null>(null);
  const dragGroupRef = useRef<string | null>(null);

  const [groupMenu, setGroupMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editGroupName, setEditGroupName] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const groupMenuRef = useRef<HTMLDivElement>(null);
  const editGroupRef = useRef<HTMLInputElement>(null);
  const newGroupRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    load().then(() => {
      const ids = useProjectsStore.getState().projects.map((p) => p.id);
      loadSavedCounts(ids);
    });
  }, [load, loadSavedCounts]);

  useEffect(() => {
    if (editingGroupId && editGroupRef.current) editGroupRef.current.focus();
  }, [editingGroupId]);

  useEffect(() => {
    if (creatingGroup && newGroupRef.current) newGroupRef.current.focus();
  }, [creatingGroup]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (groupMenuRef.current && !groupMenuRef.current.contains(e.target as Node)) {
        setGroupMenu(null);
      }
    }
    if (groupMenu) document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [groupMenu]);

  function isInternalProjectDrag(e: React.DragEvent) {
    return e.dataTransfer.types.includes('application/mekan-project');
  }
  function isInternalGroupDrag(e: React.DragEvent) {
    return e.dataTransfer.types.includes('application/mekan-group');
  }

  // Project drag handlers
  function handleProjectDragStart(e: React.DragEvent, projectId: string) {
    e.dataTransfer.setData('application/mekan-project', projectId);
    e.stopPropagation();
    setDragType('project');
    setDragProjectId(projectId);
    dragProjectRef.current = projectId;
  }

  function handleProjectDragOver(e: React.DragEvent, projectId: string, groupId: string) {
    if (!isInternalProjectDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setOverProjectId(projectId);
    setOverGroupId(groupId);
  }

  function handleProjectDrop(e: React.DragEvent, targetProjectId: string, groupId: string) {
    if (!isInternalProjectDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const fromId = dragProjectRef.current;
    if (!fromId || fromId === targetProjectId) { clearDrag(); return; }

    const fromProject = projects.find((p) => p.id === fromId);
    if (!fromProject) { clearDrag(); return; }

    if (fromProject.groupId !== groupId) {
      moveProjectToGroup(fromId, groupId);
    }

    const groupProjects = projects
      .filter((p) => p.groupId === groupId && p.id !== fromId)
      .sort((a, b) => a.order - b.order);
    const targetIdx = groupProjects.findIndex((p) => p.id === targetProjectId);
    groupProjects.splice(targetIdx, 0, { ...fromProject, groupId });
    reorderProjects(groupProjects.map((p) => p.id));
    clearDrag();
  }

  // Group header drag handlers (for dropping projects onto collapsed groups)
  function handleGroupHeaderDragOver(e: React.DragEvent, groupId: string) {
    if (isInternalProjectDrag(e) || isInternalGroupDrag(e)) {
      e.preventDefault();
      e.stopPropagation();
      setOverGroupId(groupId);
      setOverProjectId(null);
    }
  }

  function handleGroupHeaderDrop(e: React.DragEvent, groupId: string) {
    e.preventDefault();
    e.stopPropagation();

    if (isInternalProjectDrag(e)) {
      const fromId = dragProjectRef.current;
      if (!fromId) { clearDrag(); return; }
      const fromProject = projects.find((p) => p.id === fromId);
      if (!fromProject || fromProject.groupId === groupId) { clearDrag(); return; }
      moveProjectToGroup(fromId, groupId);
      clearDrag();
      return;
    }

    if (isInternalGroupDrag(e)) {
      const fromId = dragGroupRef.current;
      if (!fromId || fromId === groupId) { clearDrag(); return; }
      const sorted = [...groups].sort((a, b) => a.order - b.order);
      const fromIdx = sorted.findIndex((g) => g.id === fromId);
      const toIdx = sorted.findIndex((g) => g.id === groupId);
      const [moved] = sorted.splice(fromIdx, 1);
      sorted.splice(toIdx, 0, moved);
      reorderGroups(sorted.map((g) => g.id));
      clearDrag();
    }
  }

  // Group drag (reorder groups)
  function handleGroupDragStart(e: React.DragEvent, groupId: string) {
    e.dataTransfer.setData('application/mekan-group', groupId);
    setDragType('group');
    setDragGroupId(groupId);
    dragGroupRef.current = groupId;
  }

  function clearDrag() {
    setDragType(null);
    setDragProjectId(null);
    setDragGroupId(null);
    setOverGroupId(null);
    setOverProjectId(null);
    dragProjectRef.current = null;
    dragGroupRef.current = null;
  }

  function handleGroupContextMenu(e: React.MouseEvent, groupId: string) {
    e.preventDefault();
    e.stopPropagation();
    setGroupMenu({ id: groupId, x: e.clientX, y: e.clientY });
  }

  function startRenameGroup(groupId: string) {
    const group = groups.find((g) => g.id === groupId);
    if (!group) return;
    setEditGroupName(group.name);
    setEditingGroupId(groupId);
    setGroupMenu(null);
  }

  function commitRenameGroup() {
    if (editingGroupId && editGroupName.trim()) {
      renameGroup(editingGroupId, editGroupName.trim());
    }
    setEditingGroupId(null);
  }

  function handleCreateGroup() {
    setCreatingGroup(true);
    setNewGroupName('');
  }

  function commitCreateGroup() {
    const name = newGroupName.trim();
    if (name) createGroup(name);
    setCreatingGroup(false);
    setNewGroupName('');
  }

  const sortedGroups = [...groups].sort((a, b) => a.order - b.order);

  return (
    <div className="flex flex-col h-full border-r border-border">
      <div className="px-4 py-3 flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-2">
          <button
            onClick={onCollapse}
            className="w-5 h-5 flex items-center justify-center rounded text-zinc-600 hover:text-accent hover:bg-surface-3 transition-all"
            title="Collapse sidebar"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
              <path d="M10 3L5 8L10 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
          <span className="text-xs font-semibold text-zinc-500 tracking-wider uppercase">Projects</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={handleCreateGroup}
            className="w-6 h-6 flex items-center justify-center rounded-md bg-surface-3 text-zinc-500 hover:text-white hover:bg-accent/20 hover:shadow-glow-sm transition-all duration-200"
            title="New group"
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
              <path d="M2 4h5l2-2h5v10H2V4z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" fill="none"/>
              <path d="M8 6v4M6 8h4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
            </svg>
          </button>
          <button
            onClick={addProject}
            className="w-6 h-6 flex items-center justify-center rounded-md bg-surface-3 text-zinc-500 hover:text-white hover:bg-accent hover:shadow-glow-sm transition-all duration-200 text-sm leading-none"
          >
            +
          </button>
        </div>
      </div>
      <div className="px-4 pb-2 flex-shrink-0">
        <button
          onClick={() => setShowActiveOnly((v) => !v)}
          className={`w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-all duration-200 ${
            showActiveOnly
              ? 'bg-accent/20 text-accent shadow-glow-sm'
              : 'bg-surface-3 text-zinc-500 hover:text-white hover:bg-surface-2'
          }`}
          title={showActiveOnly ? 'Show all projects' : 'Show only projects with terminals'}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <path d="M2 4h12M4 8h8M6 12h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
          </svg>
          {showActiveOnly ? 'Active only' : 'Filter active'}
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
        {loading && (
          <div className="text-xs text-zinc-600 px-2 py-6 text-center animate-pulse-subtle">Loading...</div>
        )}
        {!loading && projects.length === 0 && (
          <div className="text-xs text-zinc-600 px-3 py-8 text-center leading-relaxed">
            No projects yet.<br />
            <span className="text-zinc-500">Click + to add one.</span>
          </div>
        )}

        {creatingGroup && (
          <div className="px-2 py-1">
            <input
              ref={newGroupRef}
              className="w-full bg-surface-3 text-white text-xs px-2 py-1 rounded-md outline-none border border-accent/50 focus:border-accent transition-all"
              placeholder="Group name..."
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              onBlur={commitCreateGroup}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitCreateGroup();
                if (e.key === 'Escape') { setCreatingGroup(false); setNewGroupName(''); }
              }}
            />
          </div>
        )}

        {!loading && sortedGroups.map((group) => {
          const groupProjects = projects
            .filter((p) => p.groupId === group.id)
            .filter((p) => !showActiveOnly || projectTerminalCount(p.id) > 0)
            .sort((a, b) => a.order - b.order);
          if (showActiveOnly && groupProjects.length === 0) return null;
          const isOver = overGroupId === group.id && dragType === 'group' && dragGroupId !== group.id;
          const isProjectDropTarget = overGroupId === group.id && dragType === 'project' && !overProjectId;

          return (
            <div key={group.id} className="mb-1">
              {/* Group header */}
              <div
                draggable
                onDragStart={(e) => handleGroupDragStart(e, group.id)}
                onDragOver={(e) => handleGroupHeaderDragOver(e, group.id)}
                onDrop={(e) => handleGroupHeaderDrop(e, group.id)}
                onDragEnd={clearDrag}
                onContextMenu={(e) => handleGroupContextMenu(e, group.id)}
                className={`flex items-center gap-1.5 px-2 py-1.5 rounded-md cursor-pointer select-none transition-all duration-150 group/header
                  ${isOver ? 'border border-accent/50 bg-accent/5' : 'border border-transparent'}
                  ${isProjectDropTarget ? 'bg-accent/10 ring-1 ring-accent/30' : ''}
                  ${dragGroupId === group.id ? 'opacity-30 scale-95' : ''}
                  hover:bg-surface-2/50`}
                onClick={() => toggleGroupCollapse(group.id)}
              >
                <svg
                  width="10" height="10" viewBox="0 0 10 10" fill="none"
                  className={`text-zinc-600 transition-transform duration-200 flex-shrink-0 ${group.collapsed ? '' : 'rotate-90'}`}
                >
                  <path d="M3 1L7 5L3 9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
                {editingGroupId === group.id ? (
                  <input
                    ref={editGroupRef}
                    className="flex-1 bg-surface-3 text-white text-xs px-1.5 py-0.5 rounded-md outline-none border border-accent/50 focus:border-accent min-w-0 transition-all"
                    value={editGroupName}
                    onChange={(e) => setEditGroupName(e.target.value)}
                    onBlur={commitRenameGroup}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRenameGroup();
                      if (e.key === 'Escape') setEditingGroupId(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="text-xs font-semibold text-zinc-500 tracking-wide uppercase truncate flex-1">
                    {group.name}
                  </span>
                )}
                <span className="text-xxs text-zinc-600 font-mono flex-shrink-0">{groupProjects.length}</span>
              </div>

              {/* Projects in group */}
              {!group.collapsed && (
                <div className="mt-0.5 space-y-0.5">
                  {groupProjects.map((project) => (
                    <div
                      key={project.id}
                      draggable
                      onDragStart={(e) => handleProjectDragStart(e, project.id)}
                      onDragOver={(e) => handleProjectDragOver(e, project.id, group.id)}
                      onDrop={(e) => handleProjectDrop(e, project.id, group.id)}
                      onDragEnd={clearDrag}
                      className={`transition-all duration-150 ${
                        overProjectId === project.id && dragProjectId !== project.id
                          ? 'border-t-2 border-accent'
                          : 'border-t-2 border-transparent'
                      } ${dragProjectId === project.id ? 'opacity-30 scale-95' : ''}`}
                    >
                      <ProjectItem
                        project={project}
                        active={project.id === activeProjectId}
                        notified={!!notifiedProjectIds[project.id]}
                        groups={groups}
                        onClick={() => {
                          setActiveProject(project.id);
                          clearNotification(project.id);
                        }}
                        onRename={(name) => renameProject(project.id, name)}
                        onRemove={() => removeProject(project.id)}
                        onToggleServer={onToggleServer}
                        serverPopupOpen={serverPopupOpen}
                        onMoveToGroup={(groupId) => moveProjectToGroup(project.id, groupId)}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Group context menu */}
      {groupMenu && createPortal(
        <div
          ref={groupMenuRef}
          className="fixed z-[9999] bg-surface-2 border border-border-hover rounded-lg shadow-panel py-1.5 animate-fade-in"
          style={{ left: groupMenu.x, top: groupMenu.y, width: 'max-content' }}
        >
          {groupMenu.id !== DEFAULT_GROUP_ID && (
            <>
              <button
                className="block w-full text-left px-3 py-1.5 text-xs text-zinc-300 hover:bg-surface-3 hover:text-white transition-colors whitespace-nowrap"
                onClick={() => startRenameGroup(groupMenu.id)}
              >
                Rename Group
              </button>
              <div className="border-t border-border my-1.5 mx-2" />
              <button
                className="block w-full text-left px-3 py-1.5 text-xs text-red-400/80 hover:bg-red-500/10 hover:text-red-400 transition-colors whitespace-nowrap"
                onClick={() => {
                  removeGroup(groupMenu.id);
                  setGroupMenu(null);
                }}
              >
                Delete Group
              </button>
            </>
          )}
          {groupMenu.id === DEFAULT_GROUP_ID && (
            <div className="px-3 py-1.5 text-xs text-zinc-600">Default group</div>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}
