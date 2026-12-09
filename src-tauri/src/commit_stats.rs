//! 提交贡献统计：聚合出按天 / 按贡献者 / 按提交三个维度。
//!
//! 性能：逐提交的 numstat 结果按 hash 缓存（提交不可变），切换分支只需计算新分支独有的提交；
//! 同一项目的新请求会杀掉旧请求仍在运行的 git 进程。
//!
//! 口径：
//! - 排除 merge commit，避免同一份改动在合并时被重复计数。
//! - 二进制文件的 numstat 为 `-`，不计入行数。
//! - 日期取作者日期（`%ad --date=short`，使用作者时区）。
//! - 身份取 `%aN/%aE`，会应用仓库的 `.mailmap`；贡献者按邮箱（不区分大小写）归并。
//! - 可选排除锁文件、压缩产物等生成文件，避免依赖更新把行数撑爆。

use crate::error::{AppError, AppResult};
use crate::git_cli::{run_git, run_git_cancellable, Cancellable};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

/// 单次统计最多处理的提交数，防止超大仓库长时间阻塞。
pub const MAX_COMMITS: usize = 20_000;
/// 「按提交」维度只返回最近这么多条，避免大仓库把上万行明细传给前端。
pub const RECENT_COMMITS: usize = 200;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DailyStat {
    /// `YYYY-MM-DD`（作者时区）
    pub date: String,
    pub commits: u64,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContributorStat {
    pub name: String,
    pub email: String,
    pub commits: u64,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitStat {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub date: String,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommitStatsPayload {
    pub total_commits: u64,
    pub additions: u64,
    pub deletions: u64,
    /// 仅包含有提交的日期，升序；补零由前端按所选范围处理。
    pub daily: Vec<DailyStat>,
    /// 按改动行数（增 + 删）降序。
    pub contributors: Vec<ContributorStat>,
    /// 逐提交明细，从新到旧，最多 [`RECENT_COMMITS`] 条；汇总数据仍覆盖全部提交。
    pub recent_commits: Vec<CommitStat>,
    /// 提交数达到 [`MAX_COMMITS`] 上限，结果只覆盖最近的一部分。
    pub truncated: bool,
}

/// 锁文件、压缩产物、sourcemap 等生成文件。`path` 取自 numstat，可能是重命名写法。
fn is_generated_path(path: &str) -> bool {
    // `old => new` 或 `dir/{a => b}/file`：取最后一个落点再取文件名。
    let target = path.rsplit(" => ").next().unwrap_or(path);
    let name = target.rsplit('/').next().unwrap_or(target);
    const LOCK_NAMES: &[&str] = &[
        "package-lock.json",
        "npm-shrinkwrap.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "bun.lock",
        "bun.lockb",
        "Cargo.lock",
        "Gemfile.lock",
        "Podfile.lock",
        "composer.lock",
        "poetry.lock",
        "Pipfile.lock",
        "go.sum",
    ];
    LOCK_NAMES.contains(&name)
        || name.ends_with(".lock")
        || name.ends_with(".min.js")
        || name.ends_with(".min.css")
        || name.ends_with(".map")
}


/// 单个提交的统计，提交内容不可变，按 hash 缓存后可在分支间复用。
/// 同时保存「全部文件」与「排除生成文件」两套行数，切换开关也不必重算。
#[derive(Debug, Clone, PartialEq, Eq)]
struct CommitEntry {
    hash: String,
    short_hash: String,
    name: String,
    email: String,
    date: String,
    subject: String,
    add_all: u64,
    del_all: u64,
    add_src: u64,
    del_src: u64,
}

impl CommitEntry {
    fn lines(&self, exclude_generated: bool) -> (u64, u64) {
        if exclude_generated {
            (self.add_src, self.del_src)
        } else {
            (self.add_all, self.del_all)
        }
    }
}

/// 格式与解析约定：记录以 `\x1e` 开头，头部字段以 `\x1f` 分隔，其后为 numstat 行。
const STATS_FORMAT: &str = "--format=%x1e%H%x1f%h%x1f%aN%x1f%aE%x1f%ad%x1f%s";

/// 解析 `git log --numstat` 输出为逐提交条目，保持输出顺序。
/// `complete_only` 为 true 时丢弃最后一条记录（进程中途被杀，最后一条可能不完整）。
fn parse_entries(output: &str, complete_only: bool) -> Vec<CommitEntry> {
    let mut records: Vec<&str> = output.split('\u{1e}').skip(1).collect();
    if complete_only {
        records.pop();
    }
    let mut entries = Vec::with_capacity(records.len());
    for record in records {
        let mut lines = record.lines();
        let Some(header) = lines.next() else { continue };
        let fields: Vec<&str> = header.splitn(6, '\u{1f}').collect();
        if fields.len() < 6 {
            continue;
        }
        let mut e = CommitEntry {
            hash: fields[0].to_string(),
            short_hash: fields[1].to_string(),
            name: fields[2].to_string(),
            email: fields[3].to_string(),
            date: fields[4].to_string(),
            subject: fields[5].to_string(),
            add_all: 0,
            del_all: 0,
            add_src: 0,
            del_src: 0,
        };
        for line in lines {
            let mut it = line.splitn(3, '\t');
            let (Some(a), Some(d), Some(p)) = (it.next(), it.next(), it.next()) else {
                continue;
            };
            // 二进制文件为 `-`，解析失败即跳过。
            let (Ok(a), Ok(d)) = (a.parse::<u64>(), d.parse::<u64>()) else {
                continue;
            };
            e.add_all += a;
            e.del_all += d;
            if !is_generated_path(p) {
                e.add_src += a;
                e.del_src += d;
            }
        }
        entries.push(e);
    }
    entries
}

/// 按天 / 贡献者 / 提交聚合。`entries` 须为从新到旧的顺序。
fn aggregate<'a>(
    entries: impl IntoIterator<Item = &'a CommitEntry>,
    exclude_generated: bool,
) -> CommitStatsPayload {
    let mut daily: BTreeMap<String, DailyStat> = BTreeMap::new();
    let mut contributors: HashMap<String, ContributorStat> = HashMap::new();
    let mut recent: Vec<CommitStat> = Vec::new();
    let mut total = CommitStatsPayload::default();

    for e in entries {
        let (add, del) = e.lines(exclude_generated);
        total.total_commits += 1;
        total.additions += add;
        total.deletions += del;

        let day = daily.entry(e.date.clone()).or_insert_with(|| DailyStat {
            date: e.date.clone(),
            commits: 0,
            additions: 0,
            deletions: 0,
        });
        day.commits += 1;
        day.additions += add;
        day.deletions += del;

        // 从新到旧遍历，首次出现的名字即该邮箱最近使用的名字。
        let who = contributors
            .entry(e.email.to_lowercase())
            .or_insert_with(|| ContributorStat {
                name: e.name.clone(),
                email: e.email.clone(),
                commits: 0,
                additions: 0,
                deletions: 0,
            });
        who.commits += 1;
        who.additions += add;
        who.deletions += del;

        if recent.len() < RECENT_COMMITS {
            recent.push(CommitStat {
                hash: e.hash.clone(),
                short_hash: e.short_hash.clone(),
                subject: e.subject.clone(),
                author: e.name.clone(),
                date: e.date.clone(),
                additions: add,
                deletions: del,
            });
        }
    }

    total.daily = daily.into_values().collect();
    let mut people: Vec<ContributorStat> = contributors.into_values().collect();
    people.sort_by(|a, b| {
        (b.additions + b.deletions)
            .cmp(&(a.additions + a.deletions))
            .then(b.commits.cmp(&a.commits))
            .then(a.email.cmp(&b.email))
    });
    total.contributors = people;
    total.recent_commits = recent;
    total
}

/// 解析一段 `git log --numstat` 输出并直接聚合（无缓存，供测试与小输入使用）。
#[cfg(test)]
fn parse_stats_log(output: &str, exclude_generated: bool) -> CommitStatsPayload {
    aggregate(&parse_entries(output, false), exclude_generated)
}

// ---------------------------------------------------------------------------
// 缓存与取消
// ---------------------------------------------------------------------------

/// 单个仓库最多缓存的提交数；超过后整体清空，避免长期运行时内存无限增长。
const MAX_CACHED_PER_REPO: usize = 200_000;

/// 按仓库（git common dir，worktree 之间共享）缓存逐提交统计。
fn cache() -> &'static Mutex<HashMap<String, HashMap<String, Arc<CommitEntry>>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, HashMap<String, Arc<CommitEntry>>>>> =
        OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// 每个项目路径的请求代号。新请求递增代号，旧请求据此中止自己的 git 进程。
fn generations() -> &'static Mutex<HashMap<String, Arc<AtomicU64>>> {
    static GEN: OnceLock<Mutex<HashMap<String, Arc<AtomicU64>>>> = OnceLock::new();
    GEN.get_or_init(Default::default)
}

/// 被同一项目的新请求取代时返回的错误；前端会忽略过期请求的结果。
pub const CANCELLED_MSG: &str = "统计已被新的请求取代";

fn repo_key(path: &Path) -> String {
    crate::git_cli::git_common_dir(path)
        .map(|d| {
            let p = Path::new(d.trim());
            let abs = if p.is_absolute() { p.to_path_buf() } else { path.join(p) };
            abs.canonicalize().unwrap_or(abs).to_string_lossy().into_owned()
        })
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// 把一批条目写入缓存。
fn store_entries(key: &str, entries: Vec<CommitEntry>) {
    if entries.is_empty() {
        return;
    }
    let mut all = lock(cache());
    let repo = all.entry(key.to_string()).or_default();
    if repo.len() + entries.len() > MAX_CACHED_PER_REPO {
        repo.clear();
    }
    for e in entries {
        repo.insert(e.hash.clone(), Arc::new(e));
    }
}

fn run_or_cancel(
    path: &Path,
    args: &[&str],
    stdin: Option<String>,
    cancelled: &dyn Fn() -> bool,
) -> Result<String, Option<String>> {
    match run_git_cancellable(path, args, stdin, cancelled) {
        Cancellable::Done(Ok(out)) => Ok(out),
        Cancellable::Done(Err(e)) => Err(Some(e.to_string())),
        // rev-list 的部分输出没有价值，直接视为已取消。
        Cancellable::Cancelled(_) => Err(None),
    }
}

/// 统计提交贡献。`days` 为空表示全部历史；`git_ref` 为空表示 `HEAD`。
///
/// 1. `git rev-list` 列出范围内的提交（不做 diff，开销小）；
/// 2. 只对缓存中没有的提交执行 `git log --no-walk --stdin --numstat`；
/// 3. 按 rev-list 顺序聚合。
///
/// 同一项目路径上的新请求会中止旧请求的 git 进程；被中止前已完整读出的提交仍会写入缓存。
pub fn commit_stats(
    path: &Path,
    days: Option<u32>,
    git_ref: Option<&str>,
    exclude_generated: bool,
) -> AppResult<CommitStatsPayload> {
    let git_ref = git_ref.map(str::trim).filter(|s| !s.is_empty());

    // 无任何提交的新仓库：rev-list 会报错，这里直接返回空统计。
    if git_ref.is_none() && run_git(path, &["rev-parse", "--verify", "-q", "HEAD"]).is_err() {
        return Ok(CommitStatsPayload::default());
    }

    let gen = {
        let mut all = lock(generations());
        all.entry(path.to_string_lossy().into_owned())
            .or_insert_with(|| Arc::new(AtomicU64::new(0)))
            .clone()
    };
    let my_gen = gen.fetch_add(1, Ordering::SeqCst) + 1;
    let cancelled = move || gen.load(Ordering::SeqCst) != my_gen;
    let key = repo_key(path);

    // 1. 列出范围内的提交（从新到旧）。
    let mut rev_args: Vec<String> = vec![
        "rev-list".into(),
        "--no-merges".into(),
        format!("--max-count={MAX_COMMITS}"),
    ];
    if let Some(d) = days.filter(|d| *d > 0) {
        rev_args.push(format!("--since={d} days ago"));
    }
    rev_args.push(git_ref.unwrap_or("HEAD").to_string());
    rev_args.push("--".into());
    let rev_args: Vec<&str> = rev_args.iter().map(String::as_str).collect();
    let hashes: Vec<String> = match run_or_cancel(path, &rev_args, None, &cancelled) {
        Ok(out) => out.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect(),
        Err(Some(e)) => return Err(AppError::msg(e)),
        Err(None) => return Err(AppError::msg(CANCELLED_MSG)),
    };

    // 2. 只计算缓存未命中的提交。
    let missing: Vec<&String> = {
        let all = lock(cache());
        let repo = all.get(&key);
        hashes
            .iter()
            .filter(|h| repo.map_or(true, |r| !r.contains_key(h.as_str())))
            .collect()
    };
    if !missing.is_empty() {
        let stdin: String = missing.iter().map(|h| format!("{h}\n")).collect();
        let args = [
            "log",
            "--no-walk=unsorted",
            "--stdin",
            "--numstat",
            "--date=short",
            STATS_FORMAT,
        ];
        match run_git_cancellable(path, &args, Some(stdin), &cancelled) {
            Cancellable::Done(Ok(out)) => store_entries(&key, parse_entries(&out, false)),
            Cancellable::Done(Err(e)) => return Err(e),
            Cancellable::Cancelled(partial) => {
                // 保留中止前已完整输出的提交，下次请求不必重算。
                store_entries(&key, parse_entries(&partial, true));
                return Err(AppError::msg(CANCELLED_MSG));
            }
        }
    }
    if cancelled() {
        return Err(AppError::msg(CANCELLED_MSG));
    }

    // 3. 按 rev-list 顺序聚合；先取出 Arc 再释放锁，聚合期间不阻塞其他请求。
    let ordered: Vec<Arc<CommitEntry>> = {
        let all = lock(cache());
        let Some(repo) = all.get(&key) else {
            return Ok(CommitStatsPayload::default());
        };
        hashes.iter().filter_map(|h| repo.get(h).cloned()).collect()
    };
    let mut payload = aggregate(ordered.iter().map(Arc::as_ref), exclude_generated);
    payload.truncated = hashes.len() >= MAX_COMMITS;
    Ok(payload)
}

#[cfg(test)]
fn cached_count(path: &Path) -> usize {
    lock(cache()).get(&repo_key(path)).map_or(0, HashMap::len)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn rec(hash: &str, name: &str, email: &str, date: &str, subject: &str, files: &[&str]) -> String {
        let mut s = format!("\u{1e}{hash}\u{1f}{}\u{1f}{name}\u{1f}{email}\u{1f}{date}\u{1f}{subject}\n", &hash[..2]);
        if !files.is_empty() {
            s.push('\n');
            for f in files {
                s.push_str(f);
                s.push('\n');
            }
        }
        s
    }

    #[test]
    fn aggregates_by_day_contributor_and_commit() {
        let log = [
            rec("aa11", "Alice", "a@x.io", "2026-01-02", "feat: a", &["10\t2\tsrc/a.rs", "3\t0\tsrc/b.rs"]),
            rec("bb22", "Bob", "b@x.io", "2026-01-02", "fix: b", &["1\t1\tsrc/c.rs"]),
            rec("cc33", "alice", "A@X.IO", "2026-01-01", "docs: c", &["-\t-\timg.png", "4\t0\tREADME.md"]),
            rec("dd44", "Bob", "b@x.io", "2026-01-01", "empty", &[]),
        ]
        .concat();
        let s = parse_stats_log(&log, false);

        assert_eq!((s.total_commits, s.additions, s.deletions), (4, 18, 3));
        assert_eq!(s.daily.len(), 2);
        assert_eq!(s.daily[0].date, "2026-01-01");
        assert_eq!((s.daily[0].commits, s.daily[0].additions), (2, 4));
        assert_eq!((s.daily[1].commits, s.daily[1].additions, s.daily[1].deletions), (2, 14, 3));

        // 邮箱大小写不敏感地归并，名字取最近一次（日志中最先出现）。
        assert_eq!(s.contributors.len(), 2);
        assert_eq!(s.contributors[0].name, "Alice");
        assert_eq!((s.contributors[0].commits, s.contributors[0].additions, s.contributors[0].deletions), (2, 17, 2));
        assert_eq!(s.contributors[1].name, "Bob");

        // 逐提交明细保持日志顺序（从新到旧）。
        let hashes: Vec<&str> = s.recent_commits.iter().map(|c| c.hash.as_str()).collect();
        assert_eq!(hashes, ["aa11", "bb22", "cc33", "dd44"]);
        assert_eq!(s.recent_commits[0].subject, "feat: a");
        assert_eq!((s.recent_commits[2].additions, s.recent_commits[2].deletions), (4, 0));
    }

    #[test]
    fn recent_commits_are_capped_but_totals_cover_everything() {
        let n = RECENT_COMMITS + 5;
        let log: String = (0..n)
            .map(|i| rec(&format!("h{i:04}"), "A", "a@x.io", "2026-01-01", "c", &["1\t0\tf.rs"]))
            .collect();
        let s = parse_stats_log(&log, false);
        assert_eq!(s.recent_commits.len(), RECENT_COMMITS);
        assert_eq!(s.recent_commits[0].hash, "h0000");
        assert_eq!(s.total_commits, n as u64);
        assert_eq!(s.additions, n as u64);
    }

    #[test]
    fn excludes_generated_files_only_when_requested() {
        let log = rec(
            "aa11",
            "Alice",
            "a@x.io",
            "2026-01-02",
            "chore: deps",
            &["900\t800\tbun.lock", "5\t1\tweb/{old => new}/app.min.js", "7\t3\tsrc/lib.rs"],
        );
        let all = parse_stats_log(&log, false);
        assert_eq!((all.additions, all.deletions), (912, 804));
        let filtered = parse_stats_log(&log, true);
        assert_eq!((filtered.additions, filtered.deletions), (7, 3));
        assert_eq!(filtered.total_commits, 1);
    }

    #[test]
    fn subject_may_contain_tabs() {
        let log = rec("aa11", "A", "a@x.io", "2026-01-02", "a\tb\tc", &["1\t2\tf.rs"]);
        let s = parse_stats_log(&log, false);
        assert_eq!(s.recent_commits[0].subject, "a\tb\tc");
        assert_eq!((s.additions, s.deletions), (1, 2));
    }

    struct TestRepo(std::path::PathBuf);
    impl Drop for TestRepo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn git(path: &Path, args: &[&str]) {
        let ok = Command::new("git").current_dir(path).args(args).status().unwrap().success();
        assert!(ok, "git {args:?} failed");
    }

    fn new_repo() -> TestRepo {
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let path = std::env::temp_dir().join(format!("git-prism-stats-{}-{nonce}", std::process::id()));
        std::fs::create_dir_all(&path).unwrap();
        git(&path, &["init", "-q"]);
        git(&path, &["config", "user.name", "Tester"]);
        git(&path, &["config", "user.email", "t@example.invalid"]);
        TestRepo(path)
    }

    #[test]
    fn empty_repository_returns_empty_stats() {
        let repo = new_repo();
        let s = commit_stats(&repo.0, Some(30), None, true).unwrap();
        assert_eq!(s, CommitStatsPayload::default());
    }

    #[test]
    fn real_repository_counts_lines_and_skips_merges() {
        let repo = new_repo();
        let p = &repo.0;
        std::fs::write(p.join("a.txt"), "1\n2\n3\n").unwrap();
        std::fs::write(p.join("bun.lock"), "x\n".repeat(50)).unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-q", "-m", "first"]);
        git(p, &["checkout", "-q", "-b", "side"]);
        std::fs::write(p.join("b.txt"), "x\n").unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-q", "-m", "side"]);
        git(p, &["checkout", "-q", "-"]);
        std::fs::write(p.join("a.txt"), "1\n2\n").unwrap();
        git(p, &["commit", "-q", "-am", "trim"]);
        git(p, &["merge", "-q", "--no-ff", "-m", "merge", "side"]);

        let all = commit_stats(p, None, None, false).unwrap();
        assert_eq!(all.total_commits, 3, "merge commit must be excluded");
        assert_eq!((all.additions, all.deletions), (3 + 50 + 1, 1));

        let filtered = commit_stats(p, Some(30), None, true).unwrap();
        assert_eq!((filtered.additions, filtered.deletions), (3 + 1, 1));
        assert_eq!(filtered.contributors.len(), 1);
        assert_eq!(filtered.contributors[0].commits, 3);
        assert!(!filtered.truncated);

        // 指定 ref 时只统计该 ref 可达的提交。
        let none = commit_stats(p, None, Some("side~1"), false).unwrap();
        assert_eq!(none.total_commits, 1);
    }

    #[test]
    fn partial_output_drops_the_possibly_truncated_last_record() {
        let log = [
            rec("aa11", "A", "a@x.io", "2026-01-02", "one", &["1\t0\tf.rs"]),
            rec("bb22", "A", "a@x.io", "2026-01-01", "two", &["5\t0\tg.rs"]),
        ]
        .concat();
        let cut = &log[..log.len() - 3];
        let partial = parse_entries(cut, true);
        assert_eq!(partial.len(), 1);
        assert_eq!(partial[0].hash, "aa11");
        assert_eq!(parse_entries(&log, false).len(), 2);
    }

    #[test]
    fn switching_branches_only_computes_new_commits() {
        let repo = new_repo();
        let p = &repo.0;
        for i in 0..3 {
            std::fs::write(p.join("a.txt"), "x\n".repeat(i + 1)).unwrap();
            git(p, &["add", "."]);
            git(p, &["commit", "-q", "-m", &format!("main {i}")]);
        }
        let main = commit_stats(p, None, None, false).unwrap();
        assert_eq!(main.total_commits, 3);
        assert_eq!(cached_count(p), 3);

        git(p, &["checkout", "-q", "-b", "feature"]);
        std::fs::write(p.join("b.txt"), "1\n2\n").unwrap();
        git(p, &["add", "."]);
        git(p, &["commit", "-q", "-m", "feature"]);
        let feature = commit_stats(p, None, None, false).unwrap();
        assert_eq!(feature.total_commits, 4);
        assert_eq!(feature.recent_commits[0].subject, "feature");
        // 共享的 3 个提交命中缓存，只新增了 feature 独有的 1 个。
        assert_eq!(cached_count(p), 4);

        // 切回 main：结果与首次一致，不新增缓存。
        git(p, &["checkout", "-q", "-"]);
        assert_eq!(commit_stats(p, None, None, false).unwrap(), main);
        assert_eq!(cached_count(p), 4);

        // 切换「排除生成文件」也直接用缓存里的第二套行数。
        let filtered = commit_stats(p, None, None, true).unwrap();
        assert_eq!(filtered.total_commits, 3);
        assert_eq!(cached_count(p), 4);
    }

    #[test]
    fn cancellable_runner_kills_on_request() {
        let repo = new_repo();
        let started = std::time::Instant::now();
        // 大量输入让进程持续运行，取消回调始终返回 true，进程应被尽快杀掉。
        let input = "HEAD\n".repeat(200_000);
        let calls = std::cell::Cell::new(0);
        let outcome = crate::git_cli::run_git_cancellable(
            &repo.0,
            &["cat-file", "--batch-check"],
            Some(input),
            &|| {
                calls.set(calls.get() + 1);
                true
            },
        );
        match outcome {
            crate::git_cli::Cancellable::Cancelled(_) => {
                assert!(calls.get() >= 1);
            }
            // 机器很快时进程可能在首次轮询前就已结束，这同样是合法结果。
            crate::git_cli::Cancellable::Done(_) => {}
        }
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
    }
}
