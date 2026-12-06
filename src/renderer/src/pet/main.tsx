import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import PetApp from './PetApp'

/** Report uncaught pet errors to the main-process log (the window itself has no other surface). */
window.addEventListener('error', (event) => {
  console.error('[Pet] Uncaught error:', event.error ?? event.message)
})
window.addEventListener('unhandledrejection', (event) => {
  console.error('[Pet] Unhandled rejection:', event.reason)
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PetApp />
  </StrictMode>
)
