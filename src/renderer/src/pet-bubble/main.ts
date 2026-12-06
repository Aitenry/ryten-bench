/**
 * Pet interaction bubble.
 *
 * A tiny transparent window anchored above the pet. It only renders the plain text and the
 * allow-listed action buttons sent by the main-process hub; every click goes back as a PetIntent.
 */
import './pet-bubble.css'
import type { PetBubblePayload } from '@shared/pet-interactions'

const root = document.getElementById('root')
if (!root) throw new Error('pet-bubble root missing')

const card = document.createElement('div')
card.className = 'pet-bubble-card'
const title = document.createElement('div')
title.className = 'pet-bubble-title'
const text = document.createElement('div')
text.className = 'pet-bubble-text'
const actions = document.createElement('div')
actions.className = 'pet-bubble-actions'
card.append(title, text, actions)
root.append(card)

function render(payload: PetBubblePayload): void {
  title.textContent = payload.title ?? ''
  title.hidden = !payload.title
  text.textContent = payload.text
  actions.replaceChildren()
  for (const action of payload.actions) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'pet-bubble-action'
    button.textContent = action.label
    button.addEventListener('click', () => {
      window.api.pet.sendIntent(action.intent)
    })
    actions.append(button)
  }
}

window.api.pet.onBubble(render)
