import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Modal, Slider } from '@renderer/ui'
import { useTranslation } from '@renderer/i18n'

interface ImageCropDialogProps {
  open: boolean
  src: string | null
  /** Width / height ratio of the crop frame (same as the cover placeholder). */
  aspect?: number
  onCancel: () => void
  onConfirm: (croppedDataUrl: string) => void
}

interface NaturalSize {
  width: number
  height: number
}

interface FrameSize {
  width: number
  height: number
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

const MIN_ZOOM = 1
const MAX_ZOOM = 3
const OUTPUT_WIDTH = 1200

/**
 * Lightweight cover cropper: drag to reposition and zoom the chosen image inside a fixed-aspect
 * frame; confirming exports the visible frame as a bounded JPEG data URL. No external crop
 * dependency is needed because the cover frame itself is the crop selection.
 */
const ImageCropDialog: React.FC<ImageCropDialogProps> = ({
  open,
  src,
  aspect = 2.4,
  onCancel,
  onConfirm
}) => {
  const { t } = useTranslation()
  const frameRef = useRef<HTMLDivElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    baseX: number
    baseY: number
  } | null>(null)

  const [natural, setNatural] = useState<NaturalSize | null>(null)
  const [frame, setFrame] = useState<FrameSize>({ width: 0, height: 0 })
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!open) return
    setZoom(1)
    setOffset({ x: 0, y: 0 })
    setNatural(null)
    setFailed(false)
    dragRef.current = null
  }, [open, src])

  useEffect(() => {
    if (!open) return
    let raf = 0
    const measure = (): void => {
      const el = frameRef.current
      if (!el) {
        raf = requestAnimationFrame(measure)
        return
      }
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setFrame((prev) =>
          Math.abs(prev.width - rect.width) < 0.5 && Math.abs(prev.height - rect.height) < 0.5
            ? prev
            : { width: rect.width, height: rect.height }
        )
      }
    }
    raf = requestAnimationFrame(measure)
    const observer = new ResizeObserver(measure)
    const timer = window.setTimeout(() => {
      if (frameRef.current) observer.observe(frameRef.current)
    }, 0)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      observer.disconnect()
    }
  }, [open])

  const baseScale =
    natural && frame.width > 0 && frame.height > 0
      ? Math.max(frame.width / natural.width, frame.height / natural.height)
      : 0

  const clampOffset = useCallback(
    (nextZoom: number, x: number, y: number): { x: number; y: number } => {
      if (!natural || frame.width <= 0 || frame.height <= 0) return { x, y }
      const base = Math.max(frame.width / natural.width, frame.height / natural.height)
      const scale = base * nextZoom
      const maxX = Math.max(0, (natural.width * scale - frame.width) / 2)
      const maxY = Math.max(0, (natural.height * scale - frame.height) / 2)
      return { x: clamp(x, -maxX, maxX), y: clamp(y, -maxY, maxY) }
    },
    [natural, frame]
  )

  const updateZoom = useCallback(
    (nextZoom: number): void => {
      const value = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM)
      setZoom(value)
      setOffset((prev) => clampOffset(value, prev.x, prev.y))
    },
    [clampOffset]
  )

  const handleReset = useCallback((): void => {
    setZoom(1)
    setOffset({ x: 0, y: 0 })
  }, [])

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      if (!natural) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        baseX: offset.x,
        baseY: offset.y
      }
    },
    [natural, offset]
  )

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>): void => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const dx = event.clientX - drag.startX
      const dy = event.clientY - drag.startY
      setOffset(clampOffset(zoom, drag.baseX + dx, drag.baseY + dy))
    },
    [clampOffset, zoom]
  )

  const handlePointerEnd = useCallback((event: React.PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  const handleConfirm = useCallback((): void => {
    const img = imageRef.current
    if (!img || !natural || frame.width <= 0 || frame.height <= 0 || baseScale <= 0) return
    const scale = baseScale * zoom
    const imageLeft = (frame.width - natural.width * scale) / 2 + offset.x
    const imageTop = (frame.height - natural.height * scale) / 2 + offset.y
    const cropWidth = Math.min(natural.width, frame.width / scale)
    const cropHeight = Math.min(natural.height, frame.height / scale)
    const sx = clamp(-imageLeft / scale, 0, Math.max(0, natural.width - cropWidth))
    const sy = clamp(-imageTop / scale, 0, Math.max(0, natural.height - cropHeight))
    const outWidth = OUTPUT_WIDTH
    const outHeight = Math.max(1, Math.round(outWidth / aspect))
    const canvas = document.createElement('canvas')
    canvas.width = outWidth
    canvas.height = outHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, sx, sy, cropWidth, cropHeight, 0, 0, outWidth, outHeight)
    onConfirm(canvas.toDataURL('image/jpeg', 0.9))
  }, [aspect, baseScale, frame, natural, offset, onConfirm, zoom])

  const imageStyle: React.CSSProperties | undefined = natural
    ? {
        position: 'absolute',
        width: natural.width * baseScale * zoom,
        height: natural.height * baseScale * zoom,
        maxWidth: 'none',
        left: (frame.width - natural.width * baseScale * zoom) / 2 + offset.x,
        top: (frame.height - natural.height * baseScale * zoom) / 2 + offset.y,
        opacity: 1
      }
    : { opacity: 0, position: 'absolute' }

  return (
    <Modal
      open={open}
      title={t('notes.crop.title')}
      onCancel={onCancel}
      width={620}
      centered
      zIndex={1200}
      destroyOnHidden
      maskClosable={false}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          {t('common.action.cancel')}
        </Button>,
        <Button key="apply" type="primary" disabled={!natural} onClick={handleConfirm}>
          {t('notes.crop.apply')}
        </Button>
      ]}
    >
      <div className="notes-crop">
        <div
          ref={frameRef}
          className="notes-crop__frame"
          style={{ aspectRatio: String(aspect) }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
        >
          {src && (
            <img
              ref={imageRef}
              src={src}
              alt=""
              draggable={false}
              style={imageStyle}
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget
                if (naturalWidth > 0 && naturalHeight > 0) {
                  setNatural({ width: naturalWidth, height: naturalHeight })
                  setZoom(1)
                  setOffset({ x: 0, y: 0 })
                } else {
                  setFailed(true)
                }
              }}
              onError={() => setFailed(true)}
            />
          )}
          {!natural && !failed && <div className="notes-crop__status">{t('notes.crop.loading')}</div>}
          {failed && <div className="notes-crop__status">{t('notes.crop.loadFailed')}</div>}
          <div className="notes-crop__grid" aria-hidden />
        </div>
        <div className="notes-crop__hint">{t('notes.crop.hint')}</div>
        <div className="notes-crop__controls">
          <span className="notes-crop__zoom-label">{t('notes.crop.zoom')}</span>
          <Button
            size="small"
            className="notes-crop__step"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => updateZoom(zoom - 0.1)}
            aria-label={t('notes.crop.zoomOut')}
          >
            −
          </Button>
          <Slider
            style={{ flex: 1, minWidth: 120 }}
            min={MIN_ZOOM * 100}
            max={MAX_ZOOM * 100}
            value={Math.round(zoom * 100)}
            tooltip={{ formatter: (value) => `${value}%` }}
            onChange={(value) => updateZoom(Number(value) / 100)}
          />
          <Button
            size="small"
            className="notes-crop__step"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => updateZoom(zoom + 0.1)}
            aria-label={t('notes.crop.zoomIn')}
          >
            +
          </Button>
          <Button size="small" type="text" onClick={handleReset}>
            {t('notes.crop.reset')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export default ImageCropDialog
