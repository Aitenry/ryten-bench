# Desktop pet

The desktop pet is a frameless, transparent, always-on-top window created shortly after the main
window on launch. The app ships with **no model package**: the window stays empty until the user
imports a Three.js model package in settings. The app only hosts the window and drives the imported
model through the `PetModelAdapter` contract.

## Controls

| Input              | Behaviour                                                         |
| ------------------ | ----------------------------------------------------------------- |
| Click the pet      | Heart reaction: `love` face with the floating-heart `hug` action  |
| Drag               | Move the pet; the position is persisted                           |
| Double-click       | Open the main RytenBench window                                   |
| Right-click        | Native menu: expressions, actions, showcase, always-on-top, hide  |
| Tray → Desktop pet | Show/hide the pet                                                 |
| Settings → General | Enable, size, model import, host-interaction sources, quiet hours |

After about five minutes without user interaction or host activity the robot moves to the bottom-right
corner and falls asleep (`Zzz`). It stays asleep until the user interacts, or until a host alert is
explicitly allowed to wake it in settings. A running assistant turn keeps it awake through the
activity keep-alive. These behaviours only apply once a model is imported.

## Quitting

When the app quits, the pet's last rendered frame is sampled into additive light particles: they
shatter outward for a moment, then spiral into the centre and end on a small point of light. The
lifecycle starts the effect at the beginning of the quit and waits only for its remaining budget
after the bounded teardown, never for the renderer itself. The wait is hard-capped, so a crashed or
unresponsive pet cannot delay the exit; OS shutdown/logoff skips the effect entirely.

## Host interactions

`PetInteractionHub` (`interaction-hub.ts`) is the single adapter between host events and the pet:

- assistant activity (`ActivityCenter`): running state keeps the pet awake; failures raise an alert;
- notification requests: permissions/questions/plan reviews, turn completion, schedules, plugins;
  a completed turn or schedule plays the `sparkle` face (no action: model actions carry their own
  expression beats and would hide the requested face);
- power resume/suspend events.

Signals are normalised and filtered by the pure `PetInteractionPolicy` (priority, foreground
suppression, dedupe, cooldowns, bubble rate limit, quiet hours, sleep/wake policy). The renderer
only animates them. Bubbles use a separate transparent window (`pet-bubble.html`) so the pet window
stays tight; bubble buttons send allow-listed `PetIntent`s back to the main process, which validates
targets and opens the session, scheduled-task page or plugin route.

Preferences are stored in `settings.json` under the `pet` key (`visible`, `alwaysOnTop`, `x`, `y`,
`size`, `scale`, `interactions`, `modelId`).

## Model packages

There is no built-in or default model, and the app does not scan a repository folder for one. Every
model is imported by the user:

1. **Settings → General → Model package → Import model package**;
2. choose a `.zip` built to the package format (see [docs/pet-models.md](../../../docs/pet-models.md));
3. the app warns that a model package executes Three.js code, installs it under
   `<userData>/pet-models/<id>/` (`manifest.json`, `model.js`, `meta.json`) and reloads the pet.

Imported packages appear in the model selector; deleting the active package removes its user-data
folder and leaves the pet with no model. With no package loaded, the settings row reads "Model
package" and the pet window simply has nothing to render — no error or missing-package placeholder is
shown.

Model packages contain executable JavaScript and run inside the pet renderer. Only import packages
from trusted sources.

## Files

| Path                                    | Responsibility                                              |
| --------------------------------------- | ----------------------------------------------------------- |
| `src/shared/pet.ts`                     | Window scale, IPC channels, expression/action ids, settings |
| `src/shared/pet-interactions.ts`        | Signal/intent protocol, preference validation, sanitizers   |
| `src/main/pet/index.ts`                 | Window lifecycle, drag, click-through, menu, scale/settings |
| `src/main/pet/models.ts`                | ZIP model package validation, install, select and delete    |
| `src/main/pet/interaction-hub.ts`       | Host-event adapters, delivery, bubble and intent execution  |
| `src/main/pet/policy.ts`                | Pure delivery policy, covered by unit tests                 |
| `src/main/pet/bubble-window.ts`         | Reusable anchored interaction bubble window                 |
| `src/renderer/resource/pet.html`        | Transparent pet window entry                                |
| `src/renderer/resource/pet-bubble.html` | Transparent bubble entry                                    |
| `src/renderer/src/pet/PetApp.tsx`       | Interaction, hit-testing, drag, native-menu commands        |
| `src/renderer/src/pet/Pet3D.tsx`        | React host for the imported model package scene             |
| `src/renderer/src/pet/PetExitBurst.tsx` | Quit dissolve: frame sampling, light particles, vortex      |
| `src/renderer/src/pet/models/`          | Package loader (blob module) and `PetModelAdapter` contract |
| `src/renderer/src/pet/usePetMood.ts`    | Idle loop, sleep, blink, showcase and action state machine  |
| `src/renderer/src/pet/usePetSignals.ts` | Host-signal reaction queue and sleep-state reporting        |
| `src/renderer/src/pet-bubble/`          | Bubble renderer                                             |
