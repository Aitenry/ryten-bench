# Nono desktop-pet model package

`nono.zip` (v2) is the importable Three.js model package for the RytenBench desktop pet. The
unpacked source lives in `nono/` (`manifest.json`, built `model.js`, `source/`).

## Changes in v2 (2026-12-12)

The v1 render loop drew once per display refresh and never stopped while the window was hidden. On
a 240 Hz display the 164 px pet measured **~2.06 cores** for the GPU + renderer processes, and
hiding the window did not reduce it: the host used to run the pet window with
`backgroundThrottling: false`, which also keeps `document.visibilityState === 'visible'`.

- 30 fps frame budget in the render loop; 10 fps while sleeping;
- the loop stops on `document.hidden` and restarts on `visibilitychange`; the first hidden paint
  still runs so the host's `ready-to-show` handshake works;
- removed two per-frame `THREE.Vector3` allocations from the idle/thruster path;
- manifest version bumped to 2.

The host change (`src/main/pet/index.ts` no longer disables Chromium background throttling) is
required for the hidden pause: with throttling off, Electron never reports the hidden state.

## Build

The package bundles Three.js 0.170.0 into `model.js`:

```powershell
node_modules\.bin\esbuild.cmd source\entry.js --bundle --format=esm --minify --legal-comments=none `
  --alias:three=node_modules\.pnpm\three@0.170.0\node_modules\three --outfile=model.js
```

## Verification

`tests/manual/pet-model-loop` loads the bundle in a 164×164 transparent Electron window and counts
real `gl.clear` frames plus per-process CPU (20 logical CPUs):

| Bundle | Host throttling | Visible FPS | Hidden FPS | Resumed FPS | Visible CPU |
| --- | --- | --- | --- | --- | --- |
| old v1 | off (old host) | 226.3 | 240.3 | 237.3 | GPU 6.1% + Tab 4.2% ≈ 2.06 cores |
| v2 | on (fixed host) | 30.0 | 0 | 30.0 | GPU 0.7% + Tab 0.9% ≈ 0.32 cores |

A hidden-start run rendered 3 frames before `show()` and then 30.3 FPS, so the `ready-to-show`
startup path remains intact.
