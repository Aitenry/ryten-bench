import type { JobOutputView, JobSnapshot } from '../../../shared/harness/types'

/**
 * Dev-only fixtures for the background-jobs tray.
 *
 * Why: job state lives only in the main process and dies with the app, so after every restart the
 * tray is empty until the agent starts a long-running command. That makes the tray (five states,
 * long output, scroll/follow, stop button) painful to review locally.
 *
 * Enable: `VITE_DEV_BACKGROUND_JOBS=1` in `.env.development.local` (loaded by `pnpm dev`), or set
 * `localStorage['ryten.dev.backgroundJobs'] = '1'` and reload. `localStorage = '0'` forces the
 * fixtures off even when the env flag is on. They are never active in a production build
 * (`import.meta.env.DEV` guard).
 *
 * The fixtures are renderer-only: no IPC, no fake processes, no writes to the real job registry.
 */
const FIXTURE_OVERRIDE_KEY = 'ryten.dev.backgroundJobs'

/** Stable anchor so durations keep ticking instead of restarting on every render */
const T0 = Date.now()

interface FixtureJob extends JobSnapshot {
  /** Full output shown in the expanded row */
  output: string
  /** Whether the peek result reports that only the tail is kept */
  truncated?: boolean
}

const VITE_LOG = `09:46:33 [vite] (client) hmr update /src/index.css
09:46:40 [vite] (client) hmr update /src/index.css, /src/components/Navigation.tsx, /src/components/DiarySection.tsx, /src/components/HomeSection.tsx
09:48:24 [vite] (client) hmr update /src/index.css, /src/components/Navigation.tsx, /src/components/DiarySection.tsx, /src/components/HomeSection.tsx, /src/pages/DiaryPage.tsx
09:48:25 [vite] (client) hmr update /src/index.css, /src/components/Navigation.tsx, /src/components/DiarySection.tsx, /src/components/HomeSection.tsx, /src/pages/DiaryPage.tsx
09:48:39 [vite] (client) hmr update /src/index.css, /src/components/Navigation.tsx, /src/components/DiarySection.tsx, /src/components/HomeSection.tsx, /src/pages/DiaryPage.tsx
09:48:43 [vite] (client) page reload src/data/diaries/diary-rytenbench.rendered.html
09:48:43 [vite] (client) page reload src/data/diaries/diary-lattice.rendered.html
09:48:55 [vite] (client) page reload src/data/diaries/diary-lattice.rendered.html
09:49:12 [vite] (client) hmr update /src/pages/DiaryPage.tsx, /src/components/DiarySection.tsx
09:49:30 [vite] (client) hmr update /src/components/Navigation.tsx
09:50:02 [vite] (client) hmr update /src/index.css
09:50:41 [vite] (client) page reload src/data/diaries/diary-rytenbench.rendered.html
09:51:03 [vite] (client) hmr update /src/pages/HomePage.tsx
09:51:03 [vite] (client) hmr update /src/components/HomeSection.tsx, /src/components/Navigation.tsx
09:52:17 [vite] (client) hmr update /src/components/DiarySection.tsx
09:53:44 [vite] (client) hmr update /src/pages/DiaryPage.tsx`

const LONG_LINE_FIXTURE = `09:54:10 [vite] (client) hmr update /src/index.css, /src/components/Navigation.tsx, /src/components/DiarySection.tsx, /src/components/HomeSection.tsx, /src/pages/DiaryPage.tsx, /src/pages/HomePage.tsx, /src/components/Footer.tsx, /src/components/BackToTop.tsx, /src/styles/tokens.css`

const BUILD_OK_LOG = `> ryten-bench@0.2.6 build:content
> node scripts/build-content.mjs

✓ scanned 128 markdown files
✓ rendered 42 diary pages -> src/data/diaries/*.rendered.html
✓ copied 17 images -> public/media
✓ generated search index (38 KB)
done in 1.42s`

const BUILD_FAIL_LOG = `> ryten-bench@0.2.6 build
> node native/build-sandbox.mjs && electron-vite build

$ node native/build-sandbox.mjs
✗ sandbox build failed: cl.exe exited with code 1
  src/native/sandbox/win/restricted_token.cc(214): error C2065: 'TokenIntegrityLevel': undeclared identifier

 ELIFECYCLE  Command failed with exit code 1.`

const SERVER_LOG = `> node tmp\\serve-dist.mjs
static server listening on http://127.0.0.1:4173
GET / 200 3ms
GET /assets/index-Dl3fa9Q.js 200 11ms
GET /assets/index-B8md1Kx.css 200 4ms
GET /favicon.ico 404 1ms
GET /diary/rytenbench 200 6ms
GET /assets/cover-2x.webp 200 8ms
server stopped`

/** Five jobs so every status/row state can be reviewed in one screenshot */
const JOBS: FixtureJob[] = [
  {
    id: 'exec-5',
    kind: 'exec',
    label: 'pnpm dev --host 127.0.0.1 --port 5173',
    status: 'running',
    startedAt: T0 - 6 * 60_000 - 46_000,
    output: `${VITE_LOG}\n${LONG_LINE_FIXTURE}`
  },
  {
    id: 'exec-4',
    kind: 'exec',
    label: 'node scripts/build-content.mjs',
    status: 'completed',
    startedAt: T0 - 2 * 60_000 - 40_000,
    finishedAt: T0 - 1 * 60_000 - 40_000,
    output: BUILD_OK_LOG,
    /* Exercises the "output too long" footer */
    truncated: true
  },
  {
    id: 'exec-3',
    kind: 'exec',
    label: 'pnpm build',
    status: 'failed',
    startedAt: T0 - 4 * 60_000,
    finishedAt: T0 - 3 * 60_000 - 18_000,
    detail: 'exit 1',
    output: BUILD_FAIL_LOG
  },
  {
    id: 'exec-2',
    kind: 'exec',
    label: 'node tmp\\serve-dist.mjs',
    status: 'killed',
    startedAt: T0 - 7 * 60_000,
    finishedAt: T0 - 6 * 60_000 - 39_000,
    output: SERVER_LOG
  },
  {
    id: 'exec-1',
    kind: 'exec',
    label: 'node tmp\\serve-dist.mjs',
    status: 'completed',
    startedAt: T0 - 9 * 60_000,
    finishedAt: T0 - 8 * 60_000,
    output: SERVER_LOG
  }
]

/** Whether the tray should render fixtures instead of asking the main process */
export function isBackgroundJobsFixtureEnabled(): boolean {
  if (!import.meta.env.DEV) return false
  try {
    const override = window.localStorage.getItem(FIXTURE_OVERRIDE_KEY)
    if (override === '0') return false
    if (override === '1') return true
  } catch {
    /* Private mode / storage disabled: fall through to the env flag */
  }
  return import.meta.env.VITE_DEV_BACKGROUND_JOBS === '1'
}

/** Fresh snapshots (the tray may stop a fixture locally) */
export function backgroundJobsFixtureJobs(): JobSnapshot[] {
  return JOBS.map((job) => ({
    id: job.id,
    kind: job.kind,
    label: job.label,
    status: job.status,
    detail: job.detail,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt
  }))
}

/** Peek result for an expanded fixture row */
export function backgroundJobsFixtureOutput(jobId: string): JobOutputView {
  const job = JOBS.find((candidate) => candidate.id === jobId)
  if (!job) return { text: '', truncated: false }
  return { text: job.output, truncated: job.truncated ?? false }
}
