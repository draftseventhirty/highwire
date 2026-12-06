# highwire

a minimal internet radio player for the desktop. it renders a native GPUI window with Svelte through [**gpuix-svelte**](https://www.npmjs.com/package/gpuix-svelte) and plays audio with **mpv** over JSON IPC. uses ~325MB of RAM while streaming.

![No Electron](https://img.shields.io/badge/no-electron-red?style=flat&logo=electron&logoColor=%23FFFFFF)

download for [windows](https://nightly.link/draftseventhirty/highwire/workflows/build/main/highwire-windows-latest.zip) | [linux](https://nightly.link/draftseventhirty/highwire/workflows/build/main/highwire-ubuntu-latest.zip) | [macOS](https://nightly.link/draftseventhirty/highwire/workflows/build/main/highwire-macos-latest.zip) (apple silicon)*

## requirements

- [bun](https://bun.sh) (canary is used in CI for the experimental `--trim`/`--aot` compile options)
- [`mpv`](https://mpv.io/) on `PATH`

## getting started

```sh
bun install
bun run start           # run the app with hot reload
```

## building

```sh
bun run build           # regular build
bun run build --aot     # build with ahead-of-time compilation
bun run build --trim    # build with trimmed binary
```

## AI disclaimer

**highwire** was not vibe-coded by any means; however, some segments of its code were written by LLMs such as Gemini 4 Hydrogen.

> named after **Song of the Highwire Shrimper** by Tim Hecker.

\* gpuix-svelte does not support intel macs out of the box, a workaround will eventually be implemented
