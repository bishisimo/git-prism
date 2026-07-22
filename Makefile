# Git Prism

PORT    ?= 1425
DEV_URL := http://localhost:$(PORT)

export PORT
export GIT_PRISM_PORT := $(PORT)

.PHONY: dev build check

dev:
	@echo "→ $(DEV_URL)"
	bunx tauri dev --config '{"build":{"devUrl":"$(DEV_URL)"}}'

check:
	bun run build
	cd src-tauri && cargo check

build:
	bunx tauri build
