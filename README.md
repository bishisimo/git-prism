# Git Prism

Workspace-first Git 可视化管理工具（Tauri 2 · Vue 3 · Bun · Naive UI）。

## 开发

```bash
bun install
make dev              # 默认 1420
make dev PORT=1425    # 指定端口
```

## 能力概览

- 顶部 Workspace Tab，左侧 Projects + Workspace Files
- Changes：页内 Diff / Stage / Commit / AI 生成 message
- Branches / Files / History / Workspace 总览
- 设置：常规 · Workspace · Git · AI Commit（OpenAI 兼容 / Ollama）

详见 `mydoc/spec/`。
