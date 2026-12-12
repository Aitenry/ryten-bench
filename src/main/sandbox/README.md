# Sandbox service (in-house, cross-platform)

> Goal: a real sandbox that **works right after install** - no administrator rights, no new system
> account, no extra bubblewrap / Docker / anything for the user to install. The write boundary is
> enforced by the **operating system**, not by regex-guessing the command.

## Layers

| Layer                     | Location                                                      | Responsibility                                                                                                                    |
| ------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Policy / approval         | `src/main/runtime/harness/permission*.ts`                     | Mode (read-only / workspace-write / full access), ask before dangerous commands, approval dialog, retry with elevated permissions |
| **Execution (this doc)**  | `src/main/sandbox/**`                                         | Translate the mode into each platform's OS isolation primitives and wrap the command to execute                                   |
| Platform backends         | Same as above + `resources/sandbox/**` + `native/landlock-launcher/**` | Windows restricted-token runner, Linux Landlock launcher / bubblewrap, macOS sandbox-exec                                  |

Key principle: **if kernel-level isolation is unavailable, refuse to execute (fail closed)** - never
fall back to "run unrestricted". The `SANDBOX_UNAVAILABLE` text is returned verbatim to the model,
and the UI reports the real backend status under "Settings → Agent → Sandbox".

## Per-platform mechanisms (all in-house, no third-party sandbox dependency)

### Windows: restricted token + capability SID + DACL

`resources/sandbox/win32-sandbox-runner.cjs` (pure JS + koffi calling Win32 APIs):

1. Open the current process token → obtain the logon SID (`S-1-5-5-x-y`, required for process
   initialization);
2. **Deterministically derive** a capability SID from the workspace path (`S-1-4-a-b`, SHA-256 →
   two sub-authorities), and derive a second one for the private temp directory (random directory →
   random SID);
3. Merge a write ACE for that SID into the DACL of the workspace / temp directory (write + delete +
   delete-child, **excluding** `WRITE_DAC` / `WRITE_OWNER` - a sandboxed process must not be able to
   change the DACL to rescue itself); the whole read-modify-write holds a per-path `LockFileEx`
   exclusive lock so concurrent sandboxes cannot overwrite each other's ACEs;
4. `CreateRestrictedToken(WRITE_RESTRICTED)`: the restricting list = [logon SID, Everyone]
   (for workspace-write, plus the two capability SIDs). Windows performs **two passes** of checks
   on write-class access; a SID absent from the restricting list gets no write access at all ⇒ it can
   only write to the workspace;
5. Merge ACEs into the token's **default DACL** as well: for workspace-write merge "workspace
   capability SID **+ Everyone**", for read-only merge Everyone. The restricted token only inherits
   the user's default DACL verbatim, and that DACL **contains no restricting SID**; when the sandboxed
   process creates objects during startup (console, sections, events, pipes, temp files), the second
   pass of write-class access checks can only rely on a restricting SID in the object's own DACL.
   Measured (a one-off diagnostic switch turning off workspace-write's variables one at a time,
   bisect-style): merging none → console child processes die in DLL initialization with `0xC0000142`;
   merging **only the random capability SID** passes locally but fails on CI (windows-latest)
   (workspace-write fails completely, read-only is fine) - those startup objects are also accessed by
   **other components** (console host etc.), and only we carry the random capability SID, whereas
   Everyone is the universal one;
6. `CreateProcessAsUserW` spawns with the restricted token, and the **runner itself creates anonymous
   pipes with `CreatePipe`** for stdio (Node's pipes are overlapped, so a restricted child writing
   synchronously gets `ERROR_INVALID_PARAMETER`); `PeekNamedPipe` + `ReadFile` pump the output back
   to the runner's stdout; the child is placed in a kill-on-close Job Object (runner killed → the
   whole process tree is cleaned up). The child **shares the host console**, and its window is hidden
   with `STARTF_USESHOWWINDOW + SW_HIDE` - **deliberately no `CREATE_NO_WINDOW` /
   `CREATE_NEW_CONSOLE`** (see the boundary below);
7. `TMP` / `TEMP` point at the authorized private temp directory; after exit the temporary ACEs are
   revoked, the temp directory is deleted, and the exit code is mirrored.

Command: `mode=cleanup` revokes the persistent ACE on the workspace (workspace ACEs are persistent by
default for reuse: from the second run on, an exact ACE match skips re-propagating the whole tree).

> **Hard rule: `koffi.view` is forbidden in the runner.** In Electron (measured on 44.1.1 / Node
> 24.19, i.e. the real runtime after packaging), koffi 3.3.1's `view()` hits
> `FATAL ERROR: Error::New napi_get_last_error_info` and **crashes the entire process** - a native
> abort that `try/catch` cannot catch; while `decode` / `address` / `encode` and all Win32 calls work
> fine in that runtime. Reading native memory always goes through "byte-by-byte `koffi.decode`"
> (`readBytes`), and ACL traversal uses `GetAclInformation` + `GetAce`. There are two regression
> defenses: the static assertion in `tests/manual/verify-sandbox-service.mjs` (the source must not
> contain `koffi.view(`), and `node native/build-sandbox.mjs --selfcheck` (actually runs it with the
> packaged Electron).

### Linux: Landlock (in-house launcher) / bubblewrap

- Prefer `bwrap` (if installed on the system): `--ro-bind / /` plus `--bind <workspace>` for
  workspace-write, `--tmpfs /tmp`, `--unshare-pid`, `--die-with-parent`;
- Otherwise use the **in-house launcher** `native/landlock-launcher/ryten-landlock-launcher.c`
  (compiled on Linux by `native/build-sandbox.mjs`, output under `resources/sandbox/linux-<arch>/`):
  first assemble the handled mask according to the kernel ABI, add `PATH_BENEATH` rules for the
  `--ro` / `--rw` paths, self-restrict with `PR_SET_NO_NEW_PRIVS` + `landlock_restrict_self`, then
  `execvp` the target command - the restriction is inherited across `execve` into the whole process
  tree. **No root, no packages to install**, only kernel ≥ 5.13 (Landlock) required.

### macOS: sandbox-exec (built into the system)

Generate the SBPL profile at runtime: `(allow default)(deny file-write*)` plus open sinks such as
`/dev/null`, and for workspace-write additionally `(allow file-write* (subpath <workspace>))`; the
command runs via `sandbox-exec -p <profile> -- argv`.

## Failure semantics (pinned item by item by the harness)

| Situation                                                                                                                                          | Behavior                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Backend available                                                                                                                                  | Wrap and execute according to the mode; out-of-bounds writes under `workspace-write` are rejected by the OS                   |
| Write denied                                                                                                                                       | Append `[sandbox: file access denied under <mode> mode]` + an elevation hint to the end of the command output (the model may request a one-off manual elevation) |
| Backend itself fails (signatures `ryten-sandbox-run:` / exit code 127, `ryten-landlock-launcher:` / 125, `bwrap: `, `sandbox-exec: `)              | Judged as **the sandbox being broken** rather than a command failure; the tool returns "command not executed"                 |
| No usable backend                                                                                                                                  | `[sandbox: unavailable — the command was not run]`; the command **is not executed**                                           |

The two layers stack rather than being alternatives: **approval ≠ sandbox clearance**. After the user
approves a dangerous command in the dialog, it still has to run inside the filesystem boundary -
out-of-bounds writes are still rejected by the operating system (the model receives a rejection
marker and may request another one-off elevation to "full access", which opens another dialog).

## Known boundaries (stated honestly, not pretended to be absolute)

- **Windows enforces partially**: the restricted token must keep `Everyone` (otherwise early DLL
  initialization and CNG crash), so objects whose DACL explicitly grants Everyone write access remain
  writable; NTFS hard links can alias an authorized file outside the workspace;
- **Everyone is merged into the default DACL** ⇒ objects **newly created** by the child process
  (files in the workspace, files in the private temp directory, anonymous pipes…) have Everyone full
  access in their own DACL. This is the price paid for "startup objects must be accessible to the
  console host and other components" (see Windows mechanism item 5); whether something can be created
  is still gated by the **parent directory DACL**, and out-of-bounds creation is still rejected by the
  kernel (the harness asserts item by item: writing `C:\Windows`, writing the user directory, and
  even the workspace under read-only are all still rejected);
- **Windows does not isolate the console**: under the restricted token, child processes started with
  `CREATE_NO_WINDOW` / `CREATE_NEW_CONSOLE` die during DLL initialization with
  `STATUS_DLL_INIT_FAILED` (`0xC0000142`, stderr completely empty), so the child **shares the console**
  with the runner and the window is only hidden with `STARTF_USESHOWWINDOW + SW_HIDE`; stdio goes
  through pipes created by the runner itself and is unaffected (measured on GitHub Actions
  2026-09-27: in the packaged-artifact self-check both "write inside the workspace" cases ended with
  exit=0xC0000142, while cleanup (which spawns no child) was fine; the same record also appears in the
  known boundaries of similar implementations);
- Windows requires **NTFS** (exFAT / network drives have no ACLs): the probe fails in such a
  workspace → judged unavailable;
- The sandbox adds one ACE to the workspace directory (invisible, reusable, revocable with `cleanup`);
- macOS's `sandbox-exec` is marked deprecated by Apple (but still ships with every macOS);
- **Linux Landlock leg: only directory-level write rules are accepted** (`landlock_add_rule` called
  on a regular file / character device returns `EINVAL`, measured on ABI 1 on 2026-09-27), while
  `> /dev/null` is basic command-line behavior, so this leg opens write access to the `/dev`
  **directory** - the cost is that write access to the device nodes under /dev is opened as well
  (regular users have no DAC permission on those nodes anyway), so this leg self-rates **partial**;
  the bubblewrap leg does not have this problem (`--dev /dev` replaces the whole /dev, keeping only
  null/zero/full/random/urandom/tty) and self-rates **full**;
- Linux requires kernel ≥ 5.13; with ABI < 3 the launcher prints
  `[ryten-sandbox] partial enforcement (Landlock ABI N < 3)` to stderr (**an informational hint, not
  a fatal signature**: a fatal failure is `ryten-landlock-launcher: ...` + exit code 125);
- This sandbox constrains **filesystem writes** only, not network, processes or credentials.

## Packaging

- `electron-builder.yml`: `extraResources: resources/sandbox → sandbox` (the scripts must be
  spawnable as standalone processes; the Linux launcher must also keep its executable bit), and
  `asarUnpack` includes `**/koffi/**` (a native `.node` cannot be loaded from asar);
- Runtime path resolution lives in `resolveSandboxAsset` in `src/main/sandbox/service.ts`: dev mode
  `<repo>/resources/sandbox/...`, packaged mode `<resourcesPath>/sandbox/...`;
- The Windows runner is launched with `process.execPath` + `ELECTRON_RUN_AS_NODE=1` and finds koffi
  through `RYTEN_APP_ROOT`;
- **The whole `resources/sandbox/` directory is a build artifact** (already ignored by `.gitignore`):
  it is produced by `native/build-sandbox.mjs` (`pnpm build:sandbox`) - copying
  `native/win32-sandbox-runner/win32-sandbox-runner.cjs` to `<out>/win32-sandbox-runner.cjs`, and on
  Linux compiling `native/landlock-launcher/ryten-landlock-launcher.c` to
  `<out>/linux-<arch>/ryten-landlock-launcher`. `dev` and `build:win/mac/linux/unpack` all run it
  first, so a fresh clone has no missing resources; all sources live under the tracked `native/`, so
  deleting the artifact directory loses nothing.
- The packaged app keeps only **one** sandbox asset: `files` excludes `resources/sandbox/**`, and
  only `extraResources` copies it to `<resourcesPath>/sandbox` (otherwise there would be a second copy
  inside asar, and `resolveSandboxAsset` would hit the asar copy first in packaged mode, making the
  path indeterminate).

### Packaged-artifact self-check (same command for CI and local)

```bash
node native/build-sandbox.mjs --selfcheck            # auto-detect dist/*-unpacked (including macOS .app)
node native/build-sandbox.mjs --selfcheck dist/win-unpacked
```

It actually runs **the sandbox from the packaged artifact** on the real machine. Two hard rules:

1. **"Denied" must carry runtime evidence**: every rejection assertion requires the child process to
   first print a runtime probe (`echo ran-…`) or the probe script to print `probe:<label>:start` -
   judging only "non-zero exit + file does not exist" would count "the process never started" as
   "denied" (on 2026-09-27 this false green masked the real Linux-leg failure);
2. **The control group must first prove the environment itself works**: a target outside the artifact
   is writable, the same shell command runs outside the sandbox, and the relative path used for the
   out-of-bounds write is writable outside the sandbox - otherwise the assertions below are merely
   testing "this machine cannot run cmd.exe".

Failure diagnostics always include the hex exit code and the tail of the child output
(`exit=0xc0000142 (STATUS_DLL_INIT_FAILED…) out="…"`).

Windows assertions (12): the artifact contains `win32-sandbox-runner.cjs`; there is no second copy in
asar; three routine control groups; a `workspace-write` write inside the workspace succeeds; the same
workspace authorized again (idempotent ACE path) works; a write outside the workspace is denied and
the file does not exist; `read-only` cannot write even inside the workspace; a **non-console child
process** (the packaged Electron in node mode) succeeds writing inside the workspace and is denied
writing out of bounds (separating "only console children fail to start" from "the whole restricted
token does not work"); `cleanup` revokes the ACE successfully.

Linux assertions (7): the artifact contains `win32-sandbox-runner.cjs`; there is no second copy in
asar; the artifact contains the Linux launcher; the launcher `exec`s successfully after
self-restriction; `workspace-write` writes inside the workspace succeed and writes outside are denied;
`read-only` cannot write even inside the workspace. **The child cwd must be the workspace** (matching
the product's `spawn(cwd=workspaceRoot)`): the early self-check passed no cwd, so
`echo x > inside.txt` landed in the repository root and was correctly denied by `--ro /`, which made
"write inside the workspace succeeds" fail falsely the whole time.

On Windows it runs the runner with **the packaged Electron binary** (`ELECTRON_RUN_AS_NODE=1` +
`RYTEN_APP_ROOT` pointing at the artifact's `app.asar`) - this is exactly the app's call path, so it
catches problems that only surface after packaging (such as the `koffi.view` crash above).

CI (`.github/workflows/release.yml`) has three gates: type check, whether the assets produced by
`build:sandbox` are in place (on Linux it also actually runs the launcher once), and the `--selfcheck`
above; if any gate fails, nothing is released.

## Harness

### Local (Windows) real-machine + three-platform argv contract

```bash
node tests/manual/verify-sandbox-service.mjs
```

- ① argv contract of each backend (offline, runs on all three platforms);
- ② service chain: probe cache, platform-chain fallback, fail-closed;
- ③ output classification: denial vs backend failure (including "informational hints must not be
  treated as failures");
- ④ **real machine**: Windows section (an out-of-bounds write really is denied, a write inside the
  workspace succeeds, read-only cannot write even the workspace, reads outside the workspace still
  work, TMP redirection, grandchild processes can start, output passthrough, the ACLs really contain
  `S-1-4-*`, `cleanup` revokes the ACE, the tool layer classifies out-of-bounds writes as `denied`);
  Linux section (in-house launcher / bwrap, likewise asserted item by item on the real machine);
  macOS section (Seatbelt, runs when a Mac is available).

### Docker: cross-platform build + in-container real-machine verification

```bash
node docker/verify-sandbox.mjs --arch all   # runs both linux/amd64 and linux/arm64
node docker/verify-sandbox.mjs --arch amd64
```

> Per the repository `.gitignore` convention, `docker/` and `tests/` are both **local, untracked
> tooling**. That is, a fresh clone does not have these two directories; to reproduce cross-platform
> verification, build them yourself as described in this section - the scripts themselves are short
> (~200-line driver + ~200-line in-container verifier + one Dockerfile), and the logic is fully
> explained in this section.

Flow and conclusions (measured 2026-09-27: Docker 29 + WSL2 kernel 5.15):

| Platform    | Backend                            | Conclusion                                                                                                                                                                                                                          |
| ----------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| linux/amd64 | `linux-landlock` (in-house static launcher) | **OK** (all 8 real-machine assertions pass, partial)                                                                                                                                                                        |
| linux/amd64 | `linux-bwrap` (`--privileged`)     | **OK** (8 items, full)                                                                                                                                                                                                              |
| linux/arm64 | both legs                          | **DEGRADED**: QEMU user-mode emulation does not implement the Landlock syscalls (`ENOSYS`) and cannot create namespaces, so only "artifact usable + fail-closed" can be verified; **the enforcement capability needs re-verification on real hardware / native arm64 CI** |

The in-container `docker/verify-linux.mjs` is the self-contained verifier that belongs in version
control (`tests/` is ignored, so it cannot depend on it); it first probes whether both legs really
work, and when they are unavailable it enters **degraded mode** and prints the reason honestly instead
of pretending to pass. `--security-opt seccomp=unconfined` is required: the default seccomp allowlist
of some Docker versions does not include the three `landlock_*` syscalls.
