mod ai;
mod blueprints;
mod commands;
mod commit_stats;
mod error;
mod git_cli;
mod git_config;
mod git_ops;
mod models;
mod settings;
mod workspace;
mod project_watch;
mod project_commands;
mod task_runner;

use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{Emitter, Manager};

/// macOS 上 ⌘C/⌘V/⌘X/⌘A 由 Edit 菜单接收。
/// Copy 交给前端，把输入框或页面上的当前选区写入剪贴板。
/// Select All 只全选当前文本框。
fn install_app_menu(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let copy = MenuItemBuilder::with_id("edit_copy", "Copy")
        .accelerator("CmdOrCtrl+C")
        .build(app)?;
    let select_all = MenuItemBuilder::with_id("edit_select_all", "Select All")
        .accelerator("CmdOrCtrl+A")
        .build(app)?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .item(&copy)
        .paste()
        .item(&select_all)
        .build()?;

    #[cfg(target_os = "macos")]
    {
        let app_menu = SubmenuBuilder::new(app, "Git Prism")
            .about(None)
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?;
        let window = SubmenuBuilder::new(app, "Window")
            .minimize()
            .maximize()
            .separator()
            .close_window()
            .build()?;
        let menu = MenuBuilder::new(app)
            .item(&app_menu)
            .item(&edit)
            .item(&window)
            .build()?;
        app.set_menu(menu)?;
    }

    #[cfg(not(target_os = "macos"))]
    {
        let menu = MenuBuilder::new(app).item(&edit).build()?;
        app.set_menu(menu)?;
    }

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(project_watch::ProjectWatch::default())
        .manage(task_runner::TaskRunner::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .on_menu_event(|app, event| {
            let id = event.id();
            if id == "edit_copy" {
                let _ = app.emit("menu-edit-copy", ());
            } else if id == "edit_select_all" {
                let _ = app.emit("menu-edit-select-all", ());
            }
        })
        .setup(|app| {
            install_app_menu(app)?;
            // 主窗口初始隐藏，由前端首帧绘制后调用 show()，避免白屏闪烁。
            // 兜底：前端异常未能显示时，超时后强制显示窗口。
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(3));
                if let Some(window) = handle.get_webview_window("main") {
                    if !window.is_visible().unwrap_or(true) {
                        let _ = window.show();
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            project_watch::watch_projects,
            commands::scan_workspace,
            commands::create_workspace,
            commands::refresh_project,
            commands::list_workspace_entries,
            commands::inspect_repo,
            commands::add_worktree_project,
            commands::link_project,
            commands::list_worktrees,
            commands::remove_worktree,
            commands::prune_worktrees,
            commands::project_summary,
            commands::get_changes,
            commands::add_to_gitignore,
            commands::get_diff,
            commands::stage_files,
            commands::unstage_files,
            commands::discard_files,
            commands::delete_paths,
            commands::commit,
            commands::head_commit_message,
            commands::reword_head_commit,
            commands::recent_commit_messages,
            commands::list_branches,
            commands::checkout_branch,
            commands::checkout_risk,
            commands::create_branch,
            commands::rename_branch,
            commands::delete_branch,
            commands::delete_remote_branch,
            commands::git_fetch,
            commands::git_pull,
            commands::git_push,
            commands::list_remotes,
            commands::resolve_remote_identity,
            commands::probe_branch_tips,
            commands::summarize_watch_update,
            commands::normalize_remote_key,
            commands::remote_add,
            commands::remote_set_url,
            commands::remote_remove,
            commands::set_upstream,
            commands::set_branch_remote,
            commands::update_branch,
            commands::cherry_pick,
            commands::start_rebase,
            commands::cherry_pick_abort,
            commands::reset_to,
            commands::list_reflog,
            commands::commit_stats,
            commands::list_commits,
            commands::compare_refs,
            commands::show_commit,
            commands::list_commit_files,
            commands::get_commit_file_diff,
            commands::list_range_files,
            commands::list_range_commits,
            commands::get_range_file_diff,
            commands::repo_op_state,
            commands::scan_op_conflicts,
            commands::read_conflict_stages,
            commands::mark_resolved,
            commands::continue_op,
            commands::abort_op,
            commands::skip_rebase,
            commands::checkout_conflict_side,
            commands::stage_hunk,
            commands::unstage_hunk,
            commands::list_tree,
            commands::read_file,
            commands::stat_worktree_file,
            commands::write_worktree_file,
            commands::list_project_files,
            commands::grep_content,
            commands::blame_file,
            commands::list_file_history,
            commands::get_settings,
            commands::save_settings,
            commands::set_open_workspaces,
            commands::pin_workspace,
            commands::forget_recent_workspace,
            commands::check_paths_exist,
            commands::record_workspace_used,
            commands::backfill_workspace_meta,
            commands::git_config_snapshot,
            commands::git_config_set_entry,
            commands::git_config_upsert_include,
            commands::git_config_remove_include,
            commands::git_config_set_key,
            commands::git_config_unset_key,
            commands::list_blueprints,
            commands::get_blueprint,
            commands::upsert_blueprint,
            commands::delete_blueprint,
            commands::save_workspace_blueprint,
            commands::preview_blueprint_instantiate,
            commands::instantiate_blueprint,
            commands::generate_commit_message,
            commands::test_ai_connection,
            commands::explain_conflict,
            commands::suggest_conflict_hunk,
            commands::draft_conflict_hunk,
            project_commands::list_project_commands,
            project_commands::save_project_commands,
            task_runner::run_project_command,
            task_runner::stop_task,
            task_runner::get_task_log,
            task_runner::list_tasks,
        ])
        .build(tauri::generate_context!())
        .expect("error while building git-prism")
        .run(|app, event| {
            // 退出时终止仍在运行的项目命令，避免留下孤儿进程。
            if let tauri::RunEvent::Exit = event {
                app.state::<task_runner::TaskRunner>().kill_all();
            }
        });
}
