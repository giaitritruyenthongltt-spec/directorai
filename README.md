# DirectorAI

> **AI Editing Copilot for Adobe Premiere Pro** — UXP plugin + MCP server + Python context engine, orchestrated by Claude.

## What is it?

DirectorAI connects Claude to Adobe Premiere Pro and gives it three superpowers:

1. **Control** — drive timeline edits, effects, color, audio, export via natural language.
2. **Understand** — analyze footage (transcribe, vision, scene, beat) to know what's in your clips.
3. **Style** — learn your editing style from past projects and apply it to new footage.

## Status

**V38 (v38-cattrack-lock)**. Source snapshot from commit `492257e` with the build stamp from the V38 distribution.

## Quick start (developers)

```bash
pnpm install
pnpm test
pnpm lint
pnpm typecheck
pnpm build
```

## Architecture

See [system architecture](./VAN_HANH/00_KIEN_TRUC_VA_HIEN_TRANG.md) and [R&D roadmap](./VAN_HANH/HE_THONG_RND/README.md).

## Windows operations

- [Installation and startup](./README-DEPLOY.md)
- [Operations handbook](./VAN_HANH/00_SO_TAY_TONG_HOP_HE_THONG.md)
- [Editing pipeline SOP](./VAN_HANH/01_SOP_PIPELINE_BIEN_TAP.md)
- [Development, audit and release process](./VAN_HANH/06_QUY_TRINH_DEV_AUDIT_RELEASE_DIRECTORAI.md)

## License

UNLICENSED — proprietary. Not open source.
