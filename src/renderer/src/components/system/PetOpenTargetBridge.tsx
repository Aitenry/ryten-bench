import React, { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import type { PetOpenTarget } from '@shared/pet-interactions'

/**
 * Renderer side of a pet-intent "open" action.
 *
 * Harness sessions and plugin routes reuse the notification opener in the main process; this
 * bridge only handles the pet-specific destinations that have no notification equivalent.
 */
export const PetOpenTargetBridge: React.FC = () => {
  const navigate = useNavigate()

  useEffect(() => {
    return window.api.pet.onOpenTarget((target: PetOpenTarget) => {
      if (target.kind === 'schedule') {
        navigate('/schedules')
        return
      }
      if (target.kind === 'settings-pet') {
        window.dispatchEvent(
          new CustomEvent('open-system-settings', { detail: { tab: 'general' } })
        )
        return
      }
      if (target.kind === 'activity') navigate('/harness')
    })
  }, [navigate])

  return null
}
