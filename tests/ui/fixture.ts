import type { Page } from '@playwright/test';
/** Inject IPC fixtures into the real app. No production mock API or disk mutations. */
export async function mockDesktop(page: Page) {
  await page.addInitScript(() => {
    const files = [
      { path: 'src/components/WorkspaceTabBar.vue', status: 'M', staged: false },
      { path: 'src/components/ProjectSidebar.vue', status: 'M', staged: false },
      { path: 'src/styles/tokens.css', status: 'M', staged: true },
      { path: 'README.md', status: 'M', staged: false },
    ];
    const summary = () => ({ dirty: files.length > 0, stagedCount: files.filter(f => f.staged).length, unstagedCount: files.filter(f => !f.staged).length, conflicted: false, ahead: 1, behind: 0, upstream: 'origin/main', remoteShort: 'origin', op: 'none' });
    const projects = ['git-prism', 'api-service'].map(name => ({ id: name, name, path: '/work/dev/'+name, repoKey: name, branch: 'main', isWorktree: false, summary: summary() }));
    const settings = { restoreSession: true, openWorkspaces: ['/work/dev'], recentWorkspaces: ['/work/dev'], scanDepth: 1, diffMode: 'unified', appearance: { theme: 'dark', colorScheme: 'sky', uiFont: 'system', fontSize: 13 }, git: {}, ai: {}, favoriteBranches: {}, compareBranches: {}, watchedBaselines: [] };
    const calls: { cmd: string; args: any }[] = [];
    Object.assign(window, { __calls: calls, __settings: settings, __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1, unregisterCallback: () => {},
      invoke: async (cmd: string, args: any = {}) => {
        calls.push({ cmd, args });
        if (cmd.startsWith('plugin:')) return cmd.endsWith('listen') ? 1 : null;
        switch(cmd) {
          case 'watch_projects': return;
          case 'get_settings': return settings;
          case 'save_settings': Object.assign(settings, args.settings); return settings;
          case 'set_open_workspaces': settings.openWorkspaces = args.paths; return settings;
          case 'pin_workspace': {
            const pinned = ((settings as any).pinnedWorkspaces ?? []).filter((p: string) => p !== args.path);
            if (args.pinned) pinned.push(args.path);
            (settings as any).pinnedWorkspaces = pinned;
            return settings;
          }
          case 'forget_recent_workspace':
            settings.recentWorkspaces = settings.recentWorkspaces.filter((p: string) => p !== args.path);
            (settings as any).pinnedWorkspaces = ((settings as any).pinnedWorkspaces ?? []).filter((p: string) => p !== args.path);
            return settings;
          case 'check_paths_exist': return args.paths.map((p: string) => !((window as any).__missingPaths ?? []).includes(p));
          case 'record_workspace_used': return settings;
          case 'backfill_workspace_meta': {
            const meta = ((settings as any).workspaceMeta ??= {});
            const failed: string[] = [];
            for (const path of args.paths) {
              if (((window as any).__failPaths ?? []).includes(path)) { failed.push(path); continue; }
              const names = ((window as any).__scanProjects ?? {})[path] ?? [];
              meta[path] = { name: path.split('/').pop(), lastOpenedAt: 0, projectCount: names.length, projectNames: names };
            }
            return { settings, failed };
          }
          case 'scan_workspace':
            if (args.rootPath !== '/work/dev') return { id: args.rootPath, name: args.rootPath.split('/').pop(), rootPath: args.rootPath, kind: 'workspace', isGitRoot: false, projects: (((window as any).__scanProjects ?? {})[args.rootPath] ?? []).map((name: string) => ({ id: args.rootPath+'/'+name, name, path: args.rootPath+'/'+name, repoKey: name, branch: 'main', isWorktree: false, summary: summary() })), workspaceFiles: [] };
            return { id: 'dev', name: '开发工作区', rootPath: '/work/dev', kind: 'workspace', isGitRoot: false, projects, workspaceFiles: [] };
          case 'refresh_project': return { ...projects.find(p => p.path === args.path), summary: summary() };
          case 'project_summary': return summary();
          case 'repo_op_state': return { op: 'none', conflictedFiles: [] };
          case 'get_changes': return { files: args.path.endsWith('api-service') ? [] : files, ignored: [], branch: 'main' };
          case 'get_diff': return 'diff --git a/'+args.file+' b/'+args.file+'\n--- a/'+args.file+'\n+++ b/'+args.file+'\n@@ -1,2 +1,3 @@\n export const theme = {\n-  accent: "green"\n+  accent: "blue",\n+  surface: "black"\n';
          case 'stage_files': files.forEach(f => { if(args.files.includes(f.path)) f.staged = true; }); return;
          case 'unstage_files': files.forEach(f => { if(args.files.includes(f.path)) f.staged = false; }); return;
          case 'head_commit_message': return '优化工作区导航\n\n保留完整的提交正文\n第二行正文\n';
          case 'reword_head_commit':
            if ((window as any).__rewordError) throw new Error('当前分支或最新提交已变化，请刷新后重新打开编辑');
            return '说明已更新';
          case 'recent_commit_messages': return ['统一工作区选中状态', '修复目录导航'];
          case 'commit': for(let i=files.length-1;i>=0;i--) if(files[i].staged)files.splice(i,1); return 'abc123';
          case 'list_branches': return ['main','feat/tree/compact','feat/tree/keyboard','fix/navigation','origin/main','origin/release','origin/release/1.1'].map(name => ({ name, isCurrent: name==='main', isRemote:name.startsWith('origin/'), upstream:'origin/main',ahead:0,behind:0 }));
          case 'list_commits': return ['优化工作区导航','统一黑色主题','完善文件浏览'].map((subject,i) => ({hash: String(i+1).repeat(40),shortHash:String(i+1).repeat(7),subject,author:'Aiden',relativeTime:'2 小时前',parents:i<2?[String(i+2).repeat(40)]:[]}));
          case 'compare_refs': return {headTip:'1'.repeat(40),refs:[]};
          case 'list_tree': return !args.rel ? [{name:'src',path:'src',isDir:true},{name:'README.md',path:'README.md',isDir:false}] : [{name:'app.ts',path:'src/app.ts',isDir:false}];
          case 'list_project_files': return ['src/app.ts','README.md'];
          case 'read_file': return {content:'export const theme = "obsidian";\n',truncated:false,size:32,mtimeMs:1};
          case 'git_fetch':
            if ((window as any).__holdFetch) {
              await new Promise((resolve) => {
                const waiters = ((window as any).__fetchWaiters ??= []);
                waiters.push(resolve);
              });
            }
            return 'ok';
          case 'list_remotes': return [{name:'origin',fetchUrl:'https://example.test/repo.git',pushUrl:null}];
          case 'list_worktrees': return [];
          case 'list_file_history': return [];
          case 'list_tasks': return [];
          case 'list_project_commands': return ((window as any).__projectCommands ??= {})[args.repoKey] ?? [];
          case 'save_project_commands': {
            const saved = args.commands.map((c: any, i: number) => ({ ...c, id: c.id || 'cmd-'+(i+1) }));
            ((window as any).__projectCommands ??= {})[args.repoKey] = saved;
            return saved;
          }
          case 'run_project_command': {
            const cmd = (window as any).__projectCommands[args.repoKey].find((c: any) => c.id === args.commandId);
            const run = { runId: 'run-'+args.commandId, projectPath: args.projectPath, commandId: cmd.id, commandName: cmd.name, command: cmd.command, cwd: args.projectPath, status: 'success', exitCode: 0, startedAt: 1000, finishedAt: 3500 };
            (window as any).__taskRuns = { ...(window as any).__taskRuns, [run.runId]: run };
            return run;
          }
          case 'get_task_log': {
            const run = (window as any).__taskRuns[args.runId];
            return { run, firstSeq: 1, lines: [
              { seq: 1, stream: 'sys', text: '$ '+run.command },
              { seq: 2, stream: 'out', text: '\u001b[1;32m✔\u001b[0m deploying… \u001b[38;5;214mstep 2/3\u001b[0m' },
              { seq: 3, stream: 'err', text: 'warning: cache miss' },
              { seq: 4, stream: 'sys', text: '完成：退出码 0，耗时 2.5s' },
            ].filter(l => l.seq > (args.sinceSeq ?? 0)) };
          }
          default: throw new Error('Missing IPC fixture: '+cmd);
        }
      },
    }});
  });
}
