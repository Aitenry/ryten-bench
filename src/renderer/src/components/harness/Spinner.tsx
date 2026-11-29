import React from 'react'
import { RiLoader4Line } from '@remixicon/react'
import SpinningIcon from '../SpinningIcon'

interface SpinnerProps {
  size?: number
  /** Spinner colour; defaults to the current text colour */
  color?: string
}

/**
 * Loader icon that spins in place. The rotation lives on a fixed-size HTML wrapper (see
 * SpinningIcon) instead of the inline SVG, which would drift around the SVG origin.
 */
const Spinner: React.FC<SpinnerProps> = ({ size = 15, color }) => (
  <SpinningIcon size={size} style={color ? { color } : undefined}>
    <RiLoader4Line size={size} />
  </SpinningIcon>
)

export default Spinner
