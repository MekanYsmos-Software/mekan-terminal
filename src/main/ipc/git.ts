import { ipcMain } from 'electron';
import { execFile } from 'child_process';
import { promisify } from 'util';
import simpleGit from 'simple-git';

const execFileAsync = promisify(execFile);
import type { GitBranch, GitWorktree, GitCommit, GitPullRequest } from '@shared/types';

export function register() {
  ipcMain.handle('git:branches', async (_event, projectPath: string): Promise<GitBranch[]> => {
    const git = simpleGit(projectPath);

    try {
      await git.revparse(['--git-dir']);
    } catch {
      return [];
    }

    const summary = await git.branchLocal();
    const branches: GitBranch[] = [];

    let aheadBehind: { ahead: number; behind: number } | null = null;
    try {
      const status = await git.status(['-b', '--porcelain=v2']);
      aheadBehind = { ahead: status.ahead, behind: status.behind };
    } catch {
      aheadBehind = null;
    }

    for (const [name, info] of Object.entries(summary.branches)) {
      branches.push({
        name,
        current: info.current,
        lastCommitMessage: info.label,
        aheadBehind: name === summary.current ? aheadBehind : null,
        worktreePath: null,
      });
    }

    try {
      const worktrees = await parseWorktrees(git);
      for (const wt of worktrees) {
        const branch = branches.find((b) => b.name === wt.branch);
        if (branch) branch.worktreePath = wt.path;
      }
    } catch {
      // not all repos support worktrees
    }

    return branches;
  });

  ipcMain.handle('git:worktrees', async (_event, projectPath: string): Promise<GitWorktree[]> => {
    const git = simpleGit(projectPath);
    try {
      return await parseWorktrees(git);
    } catch {
      return [];
    }
  });

  ipcMain.handle('git:commits', async (_event, projectPath: string, count: number): Promise<GitCommit[]> => {
    const git = simpleGit(projectPath);
    try {
      const log = await git.log({ maxCount: count, format: { hash: '%h', message: '%s', author: '%an', relativeDate: '%cr' } });
      return log.all.map((entry) => ({
        hash: entry.hash,
        message: entry.message,
        author: (entry as unknown as Record<string, string>).author ?? '',
        relativeDate: (entry as unknown as Record<string, string>).relativeDate ?? '',
      }));
    } catch {
      return [];
    }
  });

  ipcMain.handle('git:is-dirty', async (_event, projectPath: string): Promise<boolean> => {
    const git = simpleGit(projectPath);
    try {
      const status = await git.status();
      return !status.isClean();
    } catch {
      return false;
    }
  });

  ipcMain.handle('git:pull-requests', async (_event, projectPath: string): Promise<GitPullRequest[]> => {
    try {
      const { stdout } = await execFileAsync(
        'gh',
        ['pr', 'list', '--json', 'number,title,author,url,state,isDraft', '--limit', '20'],
        { cwd: projectPath, encoding: 'utf-8', timeout: 15000 }
      );
      const prs = JSON.parse(stdout);
      return prs.map((pr: any) => ({
        number: pr.number,
        title: pr.title,
        author: pr.author?.login ?? '',
        url: pr.url,
        state: pr.state,
        draft: pr.isDraft ?? false,
      }));
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    'git:worktree-add',
    async (_event, projectPath: string, wtPath: string, branch: string, createBranch: boolean) => {
      const git = simpleGit(projectPath);
      if (createBranch) {
        await git.raw(['worktree', 'add', '-b', branch, wtPath]);
      } else {
        await git.raw(['worktree', 'add', wtPath, branch]);
      }
    }
  );

  ipcMain.handle('git:worktree-remove', async (_event, projectPath: string, wtPath: string, deleteLocal?: string, deleteRemote?: string) => {
    const git = simpleGit(projectPath);
    await git.raw(['worktree', 'remove', '--force', wtPath]);
    if (deleteLocal) {
      await git.raw(['branch', '-D', deleteLocal]);
    }
    if (deleteRemote) {
      await git.raw(['push', 'origin', '--delete', deleteRemote]);
    }
  });

  ipcMain.handle('git:get-user', async (_event, projectPath: string): Promise<{ name: string; email: string }> => {
    const git = simpleGit(projectPath);
    try {
      const name = (await git.raw(['config', '--local', 'user.name'])).trim();
      const email = (await git.raw(['config', '--local', 'user.email'])).trim();
      return { name, email };
    } catch {
      return { name: '', email: '' };
    }
  });

  ipcMain.handle('git:set-user', async (_event, projectPath: string, name: string, email: string) => {
    const git = simpleGit(projectPath);
    if (name) {
      await git.raw(['config', '--local', 'user.name', name]);
    } else {
      try { await git.raw(['config', '--local', '--unset', 'user.name']); } catch {}
    }
    if (email) {
      await git.raw(['config', '--local', 'user.email', email]);
    } else {
      try { await git.raw(['config', '--local', '--unset', 'user.email']); } catch {}
    }
  });
}

async function parseWorktrees(git: ReturnType<typeof simpleGit>): Promise<GitWorktree[]> {
  const raw = await git.raw(['worktree', 'list', '--porcelain']);
  const worktrees: GitWorktree[] = [];
  let current: Partial<GitWorktree> = {};
  let isFirst = true;

  for (const line of raw.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (current.path) {
        worktrees.push(current as GitWorktree);
      }
      current = { path: line.slice(9), isMain: isFirst };
      isFirst = false;
    } else if (line.startsWith('HEAD ')) {
      current.head = line.slice(5);
    } else if (line.startsWith('branch ')) {
      current.branch = line.slice(7).replace('refs/heads/', '');
    } else if (line === '') {
      if (current.path) {
        worktrees.push(current as GitWorktree);
        current = {};
      }
    }
  }

  if (current.path) {
    worktrees.push(current as GitWorktree);
  }

  return worktrees;
}
