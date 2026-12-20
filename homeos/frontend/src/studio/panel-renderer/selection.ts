import type { PanelRenderer } from './renderer-types'
import {
  airflowCanvasOffsetBounds,
  airflowLayerGeometry,
  groupedComponentLocalDelta,
  rotateMultiSelectionTransforms,
} from './geometry/transform-geometry'
import {
  doorWindowPerspectiveCorners,
  doorWindowPerspectiveMatrix,
} from '@/studio/panel-renderer/controls/door-window-runtime'
import { syncInteraction3dUiScale } from '../bridge/bridge'
import { domElement } from '@/studio/shared/util/dom'
import { createPointerFrameController } from '@/studio/shared/util/pointer-frame'
import { DraggedComponentEntry } from './renderer-types'
import { assignComponentIdentifiers, isPrimaryModifierPressed } from './renderer-primitives'

export function updateAirConditionerButtonSelectionBounds(
  self: PanelRenderer,
  acBoundsHostElement: any,
  acBoundsComponent: any,
  acBoundsElement: any,
) {
  if (!acBoundsHostElement || acBoundsComponent?.type !== 'air-conditioner' || !acBoundsElement) return
  const acProperties = acBoundsComponent.properties || {},
    acWidth = Math.max(1, Number(acBoundsComponent.position?.width || 100)),
    acHeight = Math.max(1, Number(acBoundsComponent.position?.height || 100)),
    acComponentScale = Math.max(0.01, Number(self.document?.canvas?.componentScale || 1)),
    acBoundsEntries: any = [],
    clampOptionValue = (optionRawValue: any, optionMinValue: any, optionMaxValue: any, optionFallbackValue: any) => {
      const optionNumericValue = Number(optionRawValue)
      return Math.max(
        optionMinValue,
        Math.min(optionMaxValue, Number.isFinite(optionNumericValue) ? optionNumericValue : optionFallbackValue),
      )
    },
    pushBoundsRect = (rectCenterX: any, rectCenterY: any, rectWidth: any, rectHeight: any) => {
      acBoundsEntries.push({
        left: rectCenterX - rectWidth / 2,
        top: rectCenterY - rectHeight / 2,
        right: rectCenterX + rectWidth / 2,
        bottom: rectCenterY + rectHeight / 2,
      })
    },
    measureIconBounds = (iconElement: any, iconLeftOption: any, iconTopOption: any, iconMinSize: any) => {
      const iconWidth = Math.max(iconMinSize, Number(iconElement?.offsetWidth || 0) * acComponentScale),
        iconHeight = Math.max(iconMinSize, Number(iconElement?.offsetHeight || 0) * acComponentScale),
        iconLeft = (acWidth * clampOptionValue(iconLeftOption, -100, 200, 0)) / 100,
        iconTop = (acHeight * clampOptionValue(iconTopOption, -100, 200, 50)) / 100
      acBoundsEntries.push({
        left: iconLeft,
        top: iconTop - iconHeight / 2,
        right: iconLeft + iconWidth,
        bottom: iconTop + iconHeight / 2,
      })
    },
    badgeSize = (acHeight * clampOptionValue(acProperties.badgeSize, 1, 100, 28)) / 100
  if (
    (acProperties.iconVisible !== false &&
      pushBoundsRect(
        (acWidth * clampOptionValue(acProperties.iconLeft, -100, 200, 20)) / 100,
        (acHeight * clampOptionValue(acProperties.iconTop, -100, 200, 50)) / 100,
        badgeSize,
        badgeSize,
      ),
    acProperties.mainTextVisible !== false &&
      measureIconBounds(
        acBoundsHostElement.querySelector(':scope > .hb-air-conditioner .hb-air-conditioner-text strong'),
        acProperties.mainTextLeft,
        acProperties.mainTextTop,
        (acHeight * clampOptionValue(acProperties.mainSize, 6, 120, 21)) / 100,
      ),
    acProperties.secondaryTextVisible !== false &&
      measureIconBounds(
        acBoundsHostElement.querySelector(':scope > .hb-air-conditioner .hb-air-conditioner-text small'),
        acProperties.secondaryTextLeft,
        acProperties.secondaryTextTop,
        (acHeight * clampOptionValue(acProperties.secondarySize, 5, 80, 12)) / 100,
      ),
    !acBoundsEntries.length)
  ) {
    Object.assign(acBoundsElement.style, {
      left: '0px',
      top: '0px',
      width: acWidth + 'px',
      height: acHeight + 'px',
    })
    return
  }
  const acBoundsPadding = 4,
    acBoundsLeft = Math.min(...acBoundsEntries.map((acEntry: any) => acEntry.left)) - acBoundsPadding,
    acBoundsTop = Math.min(...acBoundsEntries.map((acEntryTop: any) => acEntryTop.top)) - acBoundsPadding,
    acBoundsRight =
      Math.max(...acBoundsEntries.map((acBoundsEntryRight: any) => acBoundsEntryRight.right)) + acBoundsPadding,
    acBoundsBottom =
      Math.max(...acBoundsEntries.map((acBoundsEntryBottom: any) => acBoundsEntryBottom.bottom)) + acBoundsPadding
  Object.assign(acBoundsElement.style, {
    left: acBoundsLeft + 'px',
    top: acBoundsTop + 'px',
    width: Math.max(1, acBoundsRight - acBoundsLeft) + 'px',
    height: Math.max(1, acBoundsBottom - acBoundsTop) + 'px',
  })
}
export function updateDeviceButtonSelectionBounds(
  self: PanelRenderer,
  deviceBoundsHostElement: any,
  deviceBoundsComponent: any,
  deviceBoundsElement: any,
) {
  if (!deviceBoundsHostElement || deviceBoundsComponent?.type !== 'device-button' || !deviceBoundsElement) return false
  const deviceProperties = deviceBoundsComponent.properties || {},
    isHiddenContentClickable = deviceProperties.hiddenContentClickable === true,
    deviceWidth = Math.max(1, Number(deviceBoundsComponent.position?.width || 100)),
    deviceHeight = Math.max(1, Number(deviceBoundsComponent.position?.height || 100)),
    deviceComponentScale = Math.max(0.01, Number(self.document?.canvas?.componentScale || 1)),
    deviceBoundsEntries: any = [],
    clampDeviceValue = (
      deviceOptionRaw: any,
      deviceOptionMin: any,
      deviceOptionMax: any,
      deviceOptionFallback: any,
    ) => {
      const deviceOptionNumber = Number(deviceOptionRaw)
      return Math.max(
        deviceOptionMin,
        Math.min(deviceOptionMax, Number.isFinite(deviceOptionNumber) ? deviceOptionNumber : deviceOptionFallback),
      )
    },
    pushDeviceBoundsRect = (
      deviceRectCenterX: any,
      deviceRectCenterY: any,
      deviceRectWidth: any,
      deviceRectHeight: any,
    ) => {
      ![deviceRectCenterX, deviceRectCenterY, deviceRectWidth, deviceRectHeight].every(Number.isFinite) ||
        deviceRectWidth <= 0 ||
        deviceRectHeight <= 0 ||
        deviceBoundsEntries.push({
          left: deviceRectCenterX - deviceRectWidth / 2,
          top: deviceRectCenterY - deviceRectHeight / 2,
          right: deviceRectCenterX + deviceRectWidth / 2,
          bottom: deviceRectCenterY + deviceRectHeight / 2,
        })
    },
    measureDeviceIconBounds = (
      deviceIconElement: any,
      deviceIconLeftOption: any,
      deviceIconTopOption: any,
      deviceIconMinSize: any,
    ) => {
      const deviceIconWidth = Math.max(
          deviceIconMinSize,
          Number(deviceIconElement?.offsetWidth || 0) * deviceComponentScale,
        ),
        deviceIconHeight = Math.max(
          deviceIconMinSize,
          Number(deviceIconElement?.offsetHeight || 0) * deviceComponentScale,
        ),
        deviceIconLeft = (deviceWidth * clampDeviceValue(deviceIconLeftOption, -100, 200, 0)) / 100,
        deviceIconTop = (deviceHeight * clampDeviceValue(deviceIconTopOption, -100, 200, 50)) / 100
      deviceBoundsEntries.push({
        left: deviceIconLeft,
        top: deviceIconTop - deviceIconHeight / 2,
        right: deviceIconLeft + deviceIconWidth,
        bottom: deviceIconTop + deviceIconHeight / 2,
      })
    },
    deviceBadgeSize =
      (deviceHeight * clampDeviceValue(deviceProperties.badgeSize ?? deviceProperties.iconSize, 1, 100, 28)) / 100
  if (
    ((deviceProperties.iconVisible !== false || isHiddenContentClickable) &&
      pushDeviceBoundsRect(
        (deviceWidth * clampDeviceValue(deviceProperties.iconLeft, -100, 200, 20)) / 100,
        (deviceHeight * clampDeviceValue(deviceProperties.iconTop, -100, 200, 50)) / 100,
        deviceBadgeSize,
        deviceBadgeSize,
      ),
    (deviceProperties.mainTextVisible !== false || isHiddenContentClickable) &&
      measureDeviceIconBounds(
        deviceBoundsHostElement.querySelector(':scope > .hb-icon-button .hb-icon-button-text strong'),
        deviceProperties.mainTextLeft,
        deviceProperties.mainTextTop,
        (deviceHeight * clampDeviceValue(deviceProperties.mainSize, 6, 120, 21)) / 100,
      ),
    (deviceProperties.secondaryTextVisible !== false || isHiddenContentClickable) &&
      measureDeviceIconBounds(
        deviceBoundsHostElement.querySelector(':scope > .hb-icon-button .hb-icon-button-text small'),
        deviceProperties.secondaryTextLeft,
        deviceProperties.secondaryTextTop,
        (deviceHeight * clampDeviceValue(deviceProperties.secondarySize, 5, 80, 12)) / 100,
      ),
    !deviceBoundsEntries.length)
  )
    return false
  const deviceBoundsPadding = 4,
    deviceBoundsLeft =
      Math.min(...deviceBoundsEntries.map((deviceEntry: any) => deviceEntry.left)) - deviceBoundsPadding,
    deviceBoundsTop =
      Math.min(...deviceBoundsEntries.map((deviceEntryTop: any) => deviceEntryTop.top)) - deviceBoundsPadding,
    deviceBoundsRight =
      Math.max(...deviceBoundsEntries.map((deviceBoundsEntryRight: any) => deviceBoundsEntryRight.right)) +
      deviceBoundsPadding,
    deviceBoundsBottom =
      Math.max(...deviceBoundsEntries.map((deviceBoundsEntryBottom: any) => deviceBoundsEntryBottom.bottom)) +
      deviceBoundsPadding
  return (
    Object.assign(deviceBoundsElement.style, {
      left: deviceBoundsLeft + 'px',
      top: deviceBoundsTop + 'px',
      width: Math.max(1, deviceBoundsRight - deviceBoundsLeft) + 'px',
      height: Math.max(1, deviceBoundsBottom - deviceBoundsTop) + 'px',
    }),
    true
  )
}
export function updateTitleButtonSelectionBounds(
  self: PanelRenderer,
  titleBoundsHostElement: any,
  titleBoundsComponent: any,
  titleBoundsElement: any,
) {
  if (!titleBoundsHostElement || titleBoundsComponent?.type !== 'title-button' || !titleBoundsElement) return false
  const titleProperties = titleBoundsComponent.properties || {},
    isTitleHiddenContentClickable = titleProperties.hiddenContentClickable === true,
    titleWidth = Math.max(1, Number(titleBoundsComponent.position?.width || 100)),
    titleHeight = Math.max(1, Number(titleBoundsComponent.position?.height || 100)),
    titleComponentScale = Math.max(0.01, Number(self.document?.canvas?.componentScale || 1)),
    titleBoundsEntries: any = [],
    pushTitleBoundsRect = (titleRectCenterX: any, titleRectCenterY: any, titleRectWidth: any, titleRectHeight: any) => {
      ![titleRectCenterX, titleRectCenterY, titleRectWidth, titleRectHeight].every(Number.isFinite) ||
        titleRectWidth <= 0 ||
        titleRectHeight <= 0 ||
        titleBoundsEntries.push({
          left: titleRectCenterX,
          top: titleRectCenterY,
          right: titleRectCenterX + titleRectWidth,
          bottom: titleRectCenterY + titleRectHeight,
        })
    },
    clampTitleValue = (titleOptionRaw: any, titleOptionMin: any, titleOptionMax: any, titleOptionFallback: any) => {
      const titleOptionNumber = Number(titleOptionRaw)
      return Math.max(
        titleOptionMin,
        Math.min(titleOptionMax, Number.isFinite(titleOptionNumber) ? titleOptionNumber : titleOptionFallback),
      )
    }
  if (titleProperties.frameVisible !== false || isTitleHiddenContentClickable) {
    const frameSizeRatio = clampTitleValue(titleProperties.frameSize, 10, 300, 100) / 100,
      frameHeight = titleHeight * 0.45 * frameSizeRatio,
      frameCenterX = titleWidth / 2 + (titleWidth * clampTitleValue(titleProperties.frameOffsetX, -100, 100, 0)) / 100,
      frameCenterY =
        titleHeight / 2 + (titleHeight * clampTitleValue(titleProperties.frameOffsetY, -100, 100, 0)) / 100,
      frameHalfSpacing = (titleWidth * clampTitleValue(titleProperties.frameSpacing, 0, 300, 100)) / 200,
      frameBarWidth = titleHeight * 0.12,
      frameStrokeWidth = clampTitleValue(titleProperties.frameWidth, 0, 12, 1.5)
    pushTitleBoundsRect(
      frameCenterX - frameHalfSpacing - frameStrokeWidth / 2,
      frameCenterY - frameHeight / 2 - frameStrokeWidth / 2,
      frameBarWidth + frameStrokeWidth,
      frameHeight + frameStrokeWidth,
    )
    pushTitleBoundsRect(
      frameCenterX + frameHalfSpacing - frameBarWidth - frameStrokeWidth / 2,
      frameCenterY - frameHeight / 2 - frameStrokeWidth / 2,
      frameBarWidth + frameStrokeWidth,
      frameHeight + frameStrokeWidth,
    )
  }
  if (titleProperties.mainTextVisible !== false || isTitleHiddenContentClickable) {
    const titleMainElement = titleBoundsHostElement.querySelector(':scope > .hb-title-button .hb-title-button-main'),
      mainTextSize = (titleHeight * clampTitleValue(titleProperties.mainSize, 8, 200, 34)) / 100
    pushTitleBoundsRect(
      (titleWidth * clampTitleValue(titleProperties.mainTextLeft, -100, 200, 5.5)) / 100,
      (titleHeight * clampTitleValue(titleProperties.mainTextTop, -100, 200, 45)) / 100 - mainTextSize / 2,
      Math.max(mainTextSize, Number(titleMainElement?.offsetWidth || 0) * titleComponentScale),
      Math.max(mainTextSize, Number(titleMainElement?.offsetHeight || 0) * titleComponentScale),
    )
  }
  if (titleProperties.secondaryTextVisible !== false || isTitleHiddenContentClickable) {
    const titleSecondaryElement = titleBoundsHostElement.querySelector(
        ':scope > .hb-title-button .hb-title-button-secondary',
      ),
      secondaryTextSize = (titleHeight * clampTitleValue(titleProperties.secondarySize, 6, 100, 12)) / 100,
      secondaryTextHeight = Math.max(
        secondaryTextSize,
        Number(titleSecondaryElement?.offsetHeight || 0) * titleComponentScale,
      )
    pushTitleBoundsRect(
      (titleWidth * clampTitleValue(titleProperties.secondaryTextLeft, -100, 200, 54)) / 100,
      (titleHeight * clampTitleValue(titleProperties.secondaryTextTop, -100, 200, 43)) / 100 - secondaryTextHeight / 2,
      Math.max(secondaryTextSize, Number(titleSecondaryElement?.offsetWidth || 0) * titleComponentScale),
      secondaryTextHeight,
    )
  }
  if ((titleProperties.iconVisible !== false || isTitleHiddenContentClickable) && titleProperties.icon) {
    const titleIconSize = (titleHeight * clampTitleValue(titleProperties.iconSize, 1, 100, 30)) / 100
    pushTitleBoundsRect(
      (titleWidth * clampTitleValue(titleProperties.iconLeft, -100, 200, 50)) / 100 - titleIconSize / 2,
      (titleHeight * clampTitleValue(titleProperties.iconTop, -100, 200, 45)) / 100 - titleIconSize / 2,
      titleIconSize,
      titleIconSize,
    )
  }
  if (titleProperties.markerVisible !== false || isTitleHiddenContentClickable) {
    const titleMarkerSize = (titleHeight * clampTitleValue(titleProperties.markerSize, 2, 60, 10)) / 100,
      titleMarkerLeft = (titleWidth * clampTitleValue(titleProperties.markerLeft, -100, 200, 1.8)) / 100,
      titleMarkerTop = (titleHeight * clampTitleValue(titleProperties.markerTop, -100, 200, 84)) / 100
    pushTitleBoundsRect(
      titleMarkerLeft - titleMarkerSize * 0.58,
      titleMarkerTop,
      titleMarkerSize * 1.16,
      titleMarkerSize,
    )
  }
  if (!titleBoundsEntries.length) return false
  const titleBoundsPadding = 4,
    titleBoundsLeft = Math.min(...titleBoundsEntries.map((titleEntry: any) => titleEntry.left)) - titleBoundsPadding,
    titleBoundsTop =
      Math.min(...titleBoundsEntries.map((titleEntryTop: any) => titleEntryTop.top)) - titleBoundsPadding,
    titleBoundsRight =
      Math.max(...titleBoundsEntries.map((titleBoundsEntryRight: any) => titleBoundsEntryRight.right)) +
      titleBoundsPadding,
    titleBoundsBottom =
      Math.max(...titleBoundsEntries.map((titleBoundsEntryBottom: any) => titleBoundsEntryBottom.bottom)) +
      titleBoundsPadding
  return (
    Object.assign(titleBoundsElement.style, {
      left: titleBoundsLeft + 'px',
      top: titleBoundsTop + 'px',
      width: Math.max(1, titleBoundsRight - titleBoundsLeft) + 'px',
      height: Math.max(1, titleBoundsBottom - titleBoundsTop) + 'px',
    }),
    true
  )
}
export function updateLightStatisticsSelectionBounds(
  self: PanelRenderer,
  statsBoundsHostElement: any,
  statsBoundsComponent: any,
  statsBoundsElement: any,
) {
  if (
    !statsBoundsHostElement ||
    statsBoundsComponent?.type !== 'light-statistics' ||
    !statsBoundsElement ||
    statsBoundsHostElement.hidden
  )
    return false
  const statsRootElement = statsBoundsHostElement.querySelector(':scope > .hb-light-statistics')
  if (!statsRootElement) return false
  const visibleStatsRows = [...statsRootElement.children].filter((statsRowElement) =>
    statsRowElement.hidden ||
    Number(statsRowElement.offsetWidth || 0) <= 0 ||
    Number(statsRowElement.offsetHeight || 0) <= 0
      ? false
      : window.getComputedStyle?.(statsRowElement).display !== 'none',
  )
  if (!visibleStatsRows.length) return false
  const statsComponentScale = Math.max(0.01, Number(self.document?.canvas?.componentScale || 1)),
    statsBoundsPadding = 4,
    statsBoundsLeft =
      (Math.min(...visibleStatsRows.map((statsRowLeftElement) => statsRowLeftElement.offsetLeft)) -
        statsBoundsPadding) *
      statsComponentScale,
    statsBoundsTop =
      (Math.min(...visibleStatsRows.map((statsRowTopElement) => statsRowTopElement.offsetTop)) - statsBoundsPadding) *
      statsComponentScale,
    statsBoundsRight =
      (Math.max(
        ...visibleStatsRows.map(
          (statsRowRightElement) => statsRowRightElement.offsetLeft + statsRowRightElement.offsetWidth,
        ),
      ) +
        statsBoundsPadding) *
      statsComponentScale,
    statsBoundsBottom =
      (Math.max(
        ...visibleStatsRows.map(
          (statsRowBottomElement) => statsRowBottomElement.offsetTop + statsRowBottomElement.offsetHeight,
        ),
      ) +
        statsBoundsPadding) *
      statsComponentScale
  return (
    Object.assign(statsBoundsElement.style, {
      left: statsBoundsLeft + 'px',
      top: statsBoundsTop + 'px',
      width: Math.max(1, statsBoundsRight - statsBoundsLeft) + 'px',
      height: Math.max(1, statsBoundsBottom - statsBoundsTop) + 'px',
    }),
    true
  )
}
export function updateTextSelectionBounds(
  self: PanelRenderer,
  textBoundsHostElement: any,
  textBoundsComponent: any,
  textBoundsElement: any,
) {
  return !textBoundsHostElement ||
    !['time', 'date', 'weather'].includes(textBoundsComponent?.type) ||
    !textBoundsElement
    ? false
    : self.withSelectionMeasurementHost(textBoundsHostElement, () => {
        const textRootElement = textBoundsHostElement.querySelector(
          ':scope > .hb-time-component, :scope > .hb-date-component, :scope > .hb-weather-component',
        )
        if (!textRootElement) return false
        const visibleTextLines = (
            textBoundsComponent.type === 'time'
              ? [...textRootElement.querySelectorAll(':scope > .hb-time-value, :scope > .hb-time-period')]
              : textBoundsComponent.type === 'date'
                ? [...textRootElement.querySelectorAll(':scope > .hb-date-primary, :scope > .hb-date-lunar')]
                : [
                    ...textRootElement.querySelectorAll(
                      ':scope > .hb-weather-icon, :scope > .hb-weather-content > strong, :scope > .hb-weather-content > small',
                    ),
                  ]
          ).filter((textLineElement) => self.selectionElementIsVisible(textLineElement)),
          textComponentScale = Math.max(0.01, Number(self.document?.canvas?.componentScale || 1)),
          textWidth = Math.max(1, Number(textBoundsComponent.position?.width || 100)),
          textHeight = Math.max(1, Number(textBoundsComponent.position?.height || 100))
        if (!visibleTextLines.length) {
          const textMarkerSize = Math.min(32, Math.max(20, Math.min(textWidth, textHeight) * 0.2))
          return (
            Object.assign(textBoundsElement.style, {
              left: (textWidth - textMarkerSize) / 2 + 'px',
              top: (textHeight - textMarkerSize) / 2 + 'px',
              width: textMarkerSize + 'px',
              height: textMarkerSize + 'px',
            }),
            false
          )
        }
        const textLineBoxes = visibleTextLines.map((textLine) =>
            self.selectionElementBox(textLine, textBoundsHostElement),
          ),
          textBoundsPadding = 3,
          textBoundsLeft =
            (Math.min(...textLineBoxes.map((textBoxEntry) => textBoxEntry.left)) - textBoundsPadding) *
            textComponentScale,
          textBoundsTop =
            (Math.min(...textLineBoxes.map((textBoxTop) => textBoxTop.top)) - textBoundsPadding) * textComponentScale,
          textBoundsRight =
            (Math.max(...textLineBoxes.map((textBoxRight) => textBoxRight.left + textBoxRight.width)) +
              textBoundsPadding) *
            textComponentScale,
          textBoundsBottom =
            (Math.max(...textLineBoxes.map((textBoxBottom) => textBoxBottom.top + textBoxBottom.height)) +
              textBoundsPadding) *
            textComponentScale
        return (
          Object.assign(textBoundsElement.style, {
            left: textBoundsLeft + 'px',
            top: textBoundsTop + 'px',
            width: Math.max(1, textBoundsRight - textBoundsLeft) + 'px',
            height: Math.max(1, textBoundsBottom - textBoundsTop) + 'px',
          }),
          true
        )
      })
}
export async function updateImageSelectionBounds(
  _self: PanelRenderer,
  imageBoundsHostElement: any,
  imageBoundsComponent: any,
  imageBoundsElement: any,
) {
  const imageDisplayElement = imageBoundsHostElement.querySelector(':scope > .hb-image-component')
  if (
    !imageDisplayElement ||
    ((!imageDisplayElement.complete || !imageDisplayElement.naturalWidth) &&
      (await new Promise((imageLoadHandler) => {
        imageDisplayElement.addEventListener('load', imageLoadHandler, {
          once: true,
        })
        imageDisplayElement.addEventListener('error', imageLoadHandler, {
          once: true,
        })
      })),
    !imageBoundsHostElement.isConnected ||
      !imageBoundsElement.isConnected ||
      !imageDisplayElement.naturalWidth ||
      !imageDisplayElement.naturalHeight)
  )
    return
  const imageWidth = Number(imageBoundsComponent.position?.width || 100),
    imageHeight = Number(imageBoundsComponent.position?.height || 100),
    imageNaturalRatio = imageDisplayElement.naturalWidth / imageDisplayElement.naturalHeight,
    imageBoxRatio = imageWidth / imageHeight,
    fittedWidth = imageNaturalRatio >= imageBoxRatio ? imageWidth : imageHeight * imageNaturalRatio,
    fittedHeight = imageNaturalRatio >= imageBoxRatio ? imageWidth / imageNaturalRatio : imageHeight,
    fittedLeft = (imageWidth - fittedWidth) / 2,
    fittedTop = (imageHeight - fittedHeight) / 2
  Object.assign(imageBoundsElement.style, {
    left: (fittedLeft / imageWidth) * 100 + '%',
    top: (fittedTop / imageHeight) * 100 + '%',
    width: (fittedWidth / imageWidth) * 100 + '%',
    height: (fittedHeight / imageHeight) * 100 + '%',
  })
}

export function createComponentSelectionOverlay(
  self: PanelRenderer,
  overlayHostElement: any,
  overlayComponentRecord: any,
) {
  if (
    !overlayHostElement ||
    !overlayComponentRecord ||
    !overlayHostElement.parentElement ||
    (overlayHostElement.parentElement !== self.canvas && !overlayHostElement.hidden)
  )
    return null
  const overlayParentElement = overlayHostElement.parentElement,
    componentOverlayElement = document.createElement('div')
  return (
    (componentOverlayElement.className = 'hb-component-selection-overlay'),
    overlayComponentRecord.type === 'light-statistics' &&
      componentOverlayElement.classList.add('hb-light-statistics-selection-overlay'),
    overlayComponentRecord.type === 'floorplan-auto-diagram' &&
      overlayComponentRecord.properties?.interactionMode === 'view' &&
      componentOverlayElement.classList.add('hb-floorplan-auto-diagram-view-overlay'),
    (componentOverlayElement.dataset.selectionFor = overlayComponentRecord.id),
    Object.assign(componentOverlayElement.style, {
      left: overlayHostElement.style.left,
      top: overlayHostElement.style.top,
      width: overlayHostElement.style.width,
      height: overlayHostElement.style.height,
      transform: overlayHostElement.style.transform,
    }),
    overlayComponentRecord.type !== 'light-statistics' &&
      componentOverlayElement.addEventListener('pointerdown', (overlayPointerEvent) =>
        self.startComponentMove(
          overlayPointerEvent,
          overlayComponentRecord,
          overlayHostElement,
          componentOverlayElement,
        ),
      ),
    overlayParentElement.append(componentOverlayElement),
    self.componentSelectionOverlays.set(overlayComponentRecord.id, componentOverlayElement),
    componentOverlayElement
  )
}
export function createAirflowSelectionOverlay(
  self: PanelRenderer,
  airflowLayerHostElement: any,
  airflowComponentRecord: any,
) {
  if (!airflowLayerHostElement || !airflowComponentRecord || !airflowLayerHostElement.parentElement) return null
  const airflowSelectionOverlayElement = document.createElement('div')
  return (
    (airflowSelectionOverlayElement.className = 'hb-component-selection-overlay hb-airflow-selection-overlay'),
    (airflowSelectionOverlayElement.dataset.selectionFor = airflowComponentRecord.id),
    Object.assign(airflowSelectionOverlayElement.style, {
      left: airflowLayerHostElement.style.left,
      top: airflowLayerHostElement.style.top,
      width: airflowLayerHostElement.style.width,
      height: airflowLayerHostElement.style.height,
      transform: airflowLayerHostElement.style.transform,
    }),
    airflowLayerHostElement.parentElement.append(airflowSelectionOverlayElement),
    self.componentSelectionOverlays.set(airflowComponentRecord.id, airflowSelectionOverlayElement),
    airflowSelectionOverlayElement
  )
}
export function syncAirflowLayerGeometry(
  self: PanelRenderer,
  airflowLayerTargetElement: any,
  geometryComponentRecord: any,
  geometryOverlayElement: any = null,
) {
  if (!airflowLayerTargetElement || !geometryComponentRecord) return
  const airflowGroupRect = airflowLayerGeometry(geometryComponentRecord, {
      grouped: airflowLayerTargetElement.parentElement !== self.canvas,
    }),
    airflowStyleRecord = {
      left: airflowGroupRect.left + 'px',
      top: airflowGroupRect.top + 'px',
      width: airflowGroupRect.width + 'px',
      height: airflowGroupRect.height + 'px',
      transform: 'rotate(' + airflowGroupRect.rotation + 'deg) scale(' + airflowGroupRect.scale + ')',
    }
  Object.assign(airflowLayerTargetElement.style, airflowStyleRecord)
  geometryOverlayElement && Object.assign(geometryOverlayElement.style, airflowStyleRecord)
}
export function appendEffectSelectionBounds(
  self: PanelRenderer,
  effectBoundsHostElement: any,
  effectBoundsComponent: any,
) {
  if (!effectBoundsHostElement || !effectBoundsComponent || !effectBoundsHostElement.parentElement) return
  const effectSelectionOverlayElement = document.createElement('div')
  effectSelectionOverlayElement.className = 'hb-component-selection-overlay hb-effect-selection-overlay'
  effectSelectionOverlayElement.dataset.selectionFor = effectBoundsComponent.id
  Object.assign(effectSelectionOverlayElement.style, {
    left: effectBoundsHostElement.style.left,
    top: effectBoundsHostElement.style.top,
    width: effectBoundsHostElement.style.width,
    height: effectBoundsHostElement.style.height,
    transform: effectBoundsHostElement.style.transform,
    pointerEvents: 'none',
  })
  const effectBoundsElement = domElement(document, 'div', 'hb-selection-bounds hb-effect-selection-bounds')
  for (const cornerPositionName of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
    const effectCornerMarkerElement = document.createElement('i')
    effectCornerMarkerElement.className = 'hb-corner-marker hb-corner-' + cornerPositionName
    effectCornerMarkerElement.setAttribute('aria-hidden', 'true')
    effectBoundsElement.append(effectCornerMarkerElement)
  }
  effectSelectionOverlayElement.append(effectBoundsElement)
  effectBoundsHostElement.parentElement.append(effectSelectionOverlayElement)
  self.componentSelectionOverlays.set(effectBoundsComponent.id, effectSelectionOverlayElement)
  self.updateTransformHandleScale(effectBoundsHostElement, effectBoundsComponent, effectBoundsElement)
}
export function syncComponentSelectionOverlay(self: PanelRenderer, overlayComponentId: any) {
  const syncedOverlayElement = self.componentSelectionOverlays.get(overlayComponentId),
    syncedHostElement = self.componentHosts.get(overlayComponentId)
  !syncedOverlayElement ||
    !syncedHostElement ||
    syncedOverlayElement.classList.contains('hb-airflow-selection-overlay') ||
    syncedOverlayElement.classList.contains('hb-effect-selection-overlay') ||
    Object.assign(syncedOverlayElement.style, {
      left: syncedHostElement.style.left,
      top: syncedHostElement.style.top,
      width: syncedHostElement.style.width,
      height: syncedHostElement.style.height,
      transform: syncedHostElement.style.transform,
    })
}
export function appendTransformHandles(
  self: PanelRenderer,
  handleHostElement: any,
  handleComponentRecord: any,
  shouldAddResizeHandle = true,
  handleTargetElement = handleHostElement,
) {
  if (!handleHostElement || !handleComponentRecord) return
  const transformSelectionBoundsElement = domElement(document, 'div', 'hb-selection-bounds')
  for (const boundsCornerName of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
    const boundsCornerMarkerElement = document.createElement('i')
    boundsCornerMarkerElement.className = 'hb-corner-marker hb-corner-' + boundsCornerName
    boundsCornerMarkerElement.setAttribute('aria-hidden', 'true')
    transformSelectionBoundsElement.append(boundsCornerMarkerElement)
  }
  if (shouldAddResizeHandle && handleComponentRecord.properties?.layoutMode !== 'fill') {
    const resizeHandleElement = document.createElement('button')
    resizeHandleElement.type = 'button'
    resizeHandleElement.className = 'hb-transform-handle hb-resize-handle'
    resizeHandleElement.title = '拖动缩放'
    resizeHandleElement.addEventListener('pointerdown', (resizeHandleEvent) =>
      self.startComponentScale(
        resizeHandleEvent,
        handleComponentRecord,
        handleHostElement,
        transformSelectionBoundsElement,
      ),
    )
    const rotateHandleElement = document.createElement('button')
    rotateHandleElement.type = 'button'
    rotateHandleElement.className = 'hb-transform-handle hb-rotate-handle'
    rotateHandleElement.title = '拖动旋转'
    rotateHandleElement.addEventListener('pointerdown', (rotateHandleEvent) =>
      self.startComponentRotate(
        rotateHandleEvent,
        handleComponentRecord,
        handleHostElement,
        transformSelectionBoundsElement,
      ),
    )
    transformSelectionBoundsElement.append(resizeHandleElement, rotateHandleElement)
  }
  handleTargetElement.append(transformSelectionBoundsElement)
  handleComponentRecord.type === 'light-statistics' &&
    handleTargetElement.classList?.contains('hb-light-statistics-selection-overlay') &&
    transformSelectionBoundsElement.addEventListener('pointerdown', (boundsPointerEvent) =>
      self.startComponentMove(
        boundsPointerEvent,
        handleComponentRecord,
        handleHostElement,
        transformSelectionBoundsElement,
      ),
    )
  updateSelectionBoundsGeometry(self, handleHostElement, handleComponentRecord, transformSelectionBoundsElement)
}

/** 拖拽/旋转/缩放预览期间只刷新既有选中边框的几何，不重建 DOM 与鼠标监听。 */
export function updateSelectionBoundsGeometry(
  self: PanelRenderer,
  handleHostElement: any,
  handleComponentRecord: any,
  transformSelectionBoundsElement: any,
) {
  if (!handleHostElement || !handleComponentRecord || !transformSelectionBoundsElement) return
  self.updateImageSelectionBounds(handleHostElement, handleComponentRecord, transformSelectionBoundsElement)
  self.updateTextSelectionBounds(handleHostElement, handleComponentRecord, transformSelectionBoundsElement)
  self.updateTitleButtonSelectionBounds(handleHostElement, handleComponentRecord, transformSelectionBoundsElement)
  self.updateDeviceButtonSelectionBounds(handleHostElement, handleComponentRecord, transformSelectionBoundsElement)
  const lightStatisticsSelectionBounds2 = self.updateLightStatisticsSelectionBounds(
    handleHostElement,
    handleComponentRecord,
    transformSelectionBoundsElement,
  )
  handleComponentRecord.type === 'light-statistics' &&
    !lightStatisticsSelectionBounds2 &&
    Object.assign(transformSelectionBoundsElement.style, {
      left: '0',
      top: '0',
      width: '100%',
      height: '100%',
    })
  self.updateAirConditionerButtonSelectionBounds(
    handleHostElement,
    handleComponentRecord,
    transformSelectionBoundsElement,
  )
  self.updateTransformHandleScale(handleHostElement, handleComponentRecord, transformSelectionBoundsElement)
}
export function withSelectionMeasurementHost(self: PanelRenderer, measurementRootElement: any, measurementTask: any) {
  const hiddenElements: any[] = []
  let walkedElement = measurementRootElement
  for (; walkedElement && walkedElement !== self.canvas; ) {
    walkedElement.hidden && (hiddenElements.push(walkedElement), (walkedElement.hidden = false))
    walkedElement = walkedElement.parentElement
  }
  try {
    return measurementTask()
  } finally {
    for (const hiddenElement of hiddenElements) hiddenElement.hidden = true
  }
}
export function selectionElementIsVisible(_self: PanelRenderer, measuredElement: any) {
  if (!measuredElement || measuredElement.hidden) return false
  const computedStyle = window.getComputedStyle?.(measuredElement)
  return computedStyle?.display === 'none' || computedStyle?.visibility === 'hidden'
    ? false
    : Number(measuredElement.offsetWidth || measuredElement.getBoundingClientRect?.().width || 0) > 0 &&
        Number(measuredElement.offsetHeight || measuredElement.getBoundingClientRect?.().height || 0) > 0
}
export function selectionElementBox(_self: PanelRenderer, boxElement: any, boxStopElement: any) {
  let boxOffsetX = 0,
    boxOffsetY = 0,
    walkedBoxElement = boxElement
  const visitedElementSet = new Set()
  for (; walkedBoxElement && walkedBoxElement !== boxStopElement && !visitedElementSet.has(walkedBoxElement); ) {
    visitedElementSet.add(walkedBoxElement)
    boxOffsetX += Number(walkedBoxElement.offsetLeft || 0)
    boxOffsetY += Number(walkedBoxElement.offsetTop || 0)
    walkedBoxElement = walkedBoxElement.offsetParent || walkedBoxElement.parentElement
  }
  const elementRect = boxElement.getBoundingClientRect?.(),
    elementWidth = Number(boxElement.offsetWidth || elementRect?.width || 0),
    elementHeight = Number(boxElement.offsetHeight || elementRect?.height || 0)
  return {
    left: boxOffsetX,
    top: boxOffsetY,
    width: elementWidth,
    height: elementHeight,
  }
}
export function applyDoorWindowPerspective(
  self: PanelRenderer,
  doorWindowHostElement: any,
  doorWindowComponentRecord: any,
  perspectiveCornersArray: any,
) {
  const doorWindowVisualElement = doorWindowHostElement?.querySelector('.hb-door-window-visual')
  if (!doorWindowVisualElement || !doorWindowComponentRecord) return
  const doorWindowComponentScale = Math.max(0.01, Number(self.document?.canvas?.componentScale || 1)),
    doorWindowWidthScale = Math.max(
      1,
      Number(doorWindowComponentRecord.position?.width || 100) / doorWindowComponentScale,
    ),
    doorWindowHeightScale = Math.max(
      1,
      Number(doorWindowComponentRecord.position?.height || 100) / doorWindowComponentScale,
    )
  doorWindowVisualElement.style.transform = doorWindowPerspectiveMatrix(
    doorWindowWidthScale,
    doorWindowHeightScale,
    perspectiveCornersArray,
  )
}
export function updateDoorWindowPerspectiveHandles(
  _self: PanelRenderer,
  perspectiveBoundsElement: any,
  perspectiveCornerValues: any,
) {
  if (!perspectiveBoundsElement) return
  const cornerCoordinates = doorWindowPerspectiveCorners(perspectiveCornerValues)
  perspectiveBoundsElement
    .querySelector('.hb-door-window-perspective-guide polygon')
    ?.setAttribute(
      'points',
      [0, 1, 2, 3]
        .map((cornerIndex) => cornerCoordinates[cornerIndex * 2] + ',' + cornerCoordinates[cornerIndex * 2 + 1])
        .join(' '),
    )
  perspectiveBoundsElement
    .querySelectorAll('.hb-door-window-perspective-handle')
    .forEach((perspectiveHandleElement: any) => {
      const handleCornerIndex = Number(perspectiveHandleElement.dataset.perspectiveCornerIndex || 0)
      ;(perspectiveHandleElement.style.left = cornerCoordinates[handleCornerIndex * 2] * 100 + '%'),
        (perspectiveHandleElement.style.top = cornerCoordinates[handleCornerIndex * 2 + 1] * 100 + '%')
    })
}
export function appendDoorWindowPerspectiveHandles(
  self: PanelRenderer,
  doorWindowHandleHost: any,
  doorWindowHandleComponent: any,
  doorWindowHandleTargetElement = doorWindowHandleHost,
) {
  if (
    !doorWindowHandleHost ||
    !doorWindowHandleComponent ||
    doorWindowHandleComponent.properties?.sensorKind !== 'door-window'
  )
    return
  const doorWindowCorners = doorWindowPerspectiveCorners(doorWindowHandleComponent.properties?.perspectiveCorners),
    doorWindowPerspectiveBoundsElement = document.createElement('div')
  doorWindowPerspectiveBoundsElement.className = 'hb-selection-bounds hb-door-window-perspective-bounds'
  const elementNS = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  elementNS.classList.add('hb-door-window-perspective-guide')
  elementNS.setAttribute('viewBox', '0 0 1 1')
  elementNS.setAttribute('preserveAspectRatio', 'none')
  elementNS.append(document.createElementNS('http://www.w3.org/2000/svg', 'polygon'))
  doorWindowPerspectiveBoundsElement.append(elementNS)
  const cornerLabels = ['左上角', '右上角', '右下角', '左下角']
  for (let cornerOffsetIndex = 0; cornerOffsetIndex < 4; cornerOffsetIndex += 1) {
    const perspectiveCornerHandleElement = document.createElement('button')
    perspectiveCornerHandleElement.type = 'button'
    perspectiveCornerHandleElement.className = 'hb-door-window-perspective-handle'
    perspectiveCornerHandleElement.dataset.perspectiveCornerIndex = String(cornerOffsetIndex)
    perspectiveCornerHandleElement.title = '拖动' + cornerLabels[cornerOffsetIndex] + '调整透视'
    perspectiveCornerHandleElement.setAttribute('aria-label', perspectiveCornerHandleElement.title)
    perspectiveCornerHandleElement.addEventListener('pointerdown', (cornerHandleEvent) =>
      self.startDoorWindowPerspective(
        cornerHandleEvent,
        doorWindowHandleComponent,
        doorWindowHandleHost,
        doorWindowPerspectiveBoundsElement,
        cornerOffsetIndex,
      ),
    )
    doorWindowPerspectiveBoundsElement.append(perspectiveCornerHandleElement)
  }
  doorWindowHandleTargetElement.append(doorWindowPerspectiveBoundsElement)
  self.updateDoorWindowPerspectiveHandles(doorWindowPerspectiveBoundsElement, doorWindowCorners)
  self.updateTransformHandleScale(doorWindowHandleHost, doorWindowHandleComponent, doorWindowPerspectiveBoundsElement)
}
export function updateAirflowHandleScale(
  self: PanelRenderer,
  airflowScaleComponent: any,
  airflowScaleLayerElement: any,
) {
  if (!airflowScaleComponent || !airflowScaleLayerElement) return
  const airflowAppliedMinScale = Math.min(self.appliedScaleX || 1, self.appliedScaleY || 1),
    airflowScaleValue = Math.max(0.01, Math.min(5, Number(airflowScaleComponent.properties?.airflowScale || 1))),
    airflowParentScale = self.componentParentTransform(airflowScaleComponent.id).scale,
    airflowUiScale = 1 / Math.max(0.001, airflowAppliedMinScale * airflowScaleValue * airflowParentScale)
  airflowScaleLayerElement.style.setProperty('--hb-ui-scale', String(airflowUiScale))
  airflowScaleLayerElement.style.setProperty('--hb-handle-outset', 30 * airflowUiScale + 'px')
  const airflowHandleRect = airflowScaleLayerElement.getBoundingClientRect()
  airflowScaleLayerElement.classList.toggle(
    'handles-outside',
    airflowHandleRect.width < 132 || airflowHandleRect.height < 112,
  )
}
export function updateTransformHandleScale(
  self: PanelRenderer,
  transformHandleHostElement: any,
  transformHandleComponent: any,
  transformHandleBoundsElement: any = null,
) {
  if (!transformHandleHostElement || !transformHandleComponent) return
  const handleAppliedMinScale = Math.min(self.appliedScaleX || 1, self.appliedScaleY || 1),
    handleComponentScale = Math.max(0.01, Math.min(5, Number(transformHandleComponent.style?.scale || 1))),
    handleParentScale = self.componentParentTransform(transformHandleComponent.id).scale,
    handleUiScale = 1 / Math.max(0.001, handleAppliedMinScale * handleComponentScale * handleParentScale),
    transformBoundsElement =
      transformHandleBoundsElement ||
      self.componentSelectionOverlays
        .get(transformHandleComponent.id)
        ?.querySelector(':scope > .hb-selection-bounds') ||
      transformHandleHostElement.querySelector(':scope > .hb-selection-bounds')

  syncInteraction3dUiScale(transformHandleHostElement)
  if (!transformBoundsElement) return
  transformBoundsElement.style.setProperty('--hb-ui-scale', String(handleUiScale))
  transformBoundsElement.style.setProperty('--hb-handle-outset', 30 * handleUiScale + 'px')
  // 拖动/旋转时只改 left/top/rotation，边界尺寸不变；用几何签名命中缓存，避免每次 pointermove 触发同步布局。
  const boundsScaleKey = [
    handleUiScale,
    self.appliedScaleX || 1,
    self.appliedScaleY || 1,
    transformBoundsElement.style.left,
    transformBoundsElement.style.top,
    transformBoundsElement.style.width,
    transformBoundsElement.style.height,
    transformBoundsElement.style.transform,
    transformHandleHostElement.style.width,
    transformHandleHostElement.style.height,
    transformHandleHostElement.style.transform,
  ].join('|')
  const cachedScaleKey = (transformBoundsElement as any).__hbBoundsScaleKey
  if (cachedScaleKey === boundsScaleKey) return
  ;(transformBoundsElement as any).__hbBoundsScaleKey = boundsScaleKey
  const transformBoundsRect = transformBoundsElement.getBoundingClientRect()
  transformBoundsElement.classList.toggle(
    'handles-outside',
    transformBoundsRect.width < 132 || transformBoundsRect.height < 112,
  )
}

export function startComponentsScale(
  self: PanelRenderer,
  scalePointerEvent: any,
  scaleEntries: any,
  selectionBounds: any,
  measurementHostElement: any,
) {
  scalePointerEvent.preventDefault()
  scalePointerEvent.stopPropagation()
  const hostBoundingRect = measurementHostElement.getBoundingClientRect(),
    hostCenterX = hostBoundingRect.left + hostBoundingRect.width / 2,
    hostCenterY = hostBoundingRect.top + hostBoundingRect.height / 2,
    initialPointerDistance = Math.max(
      1,
      Math.hypot(scalePointerEvent.clientX - hostCenterX, scalePointerEvent.clientY - hostCenterY),
    ),
    groupCenterX = (selectionBounds.left + selectionBounds.right) / 2,
    groupCenterY = (selectionBounds.top + selectionBounds.bottom) / 2,
    scaledEntries = scaleEntries.map((entryRecord: any) => {
      const scaledEntryPosition = entryRecord.component.position || {},
        scaledEntryWidth = Number(scaledEntryPosition.width || 100),
        scaledEntryHeight = Number(scaledEntryPosition.height || 100)
      return {
        ...entryRecord,
        width: scaledEntryWidth,
        height: scaledEntryHeight,
        centerX: Number(scaledEntryPosition.x || 0) + scaledEntryWidth / 2,
        centerY: Number(scaledEntryPosition.y || 0) + scaledEntryHeight / 2,
        scale: Math.max(0.01, Math.min(5, Number(entryRecord.component.style?.scale || 1))),
      }
    }),
    minScaleFactor = Math.max(...scaledEntries.map((scaleEntry: any) => 0.01 / scaleEntry.scale)),
    maxScaleFactor = Math.min(...scaledEntries.map((scaleEntryLimit: any) => 5 / scaleEntryLimit.scale))
  let appliedScaleFactor = 1,
    transformPreviewEntries: any = [],
    hasStartedScaling = false
  const pointerId = scalePointerEvent.pointerId
  scalePointerEvent.currentTarget.setPointerCapture(pointerId)
  const scaleFrame = createPointerFrameController<any>((scaleMoveEvent) => {
      const hypot = Math.hypot(scaleMoveEvent.clientX - hostCenterX, scaleMoveEvent.clientY - hostCenterY)
      appliedScaleFactor = Math.max(minScaleFactor, Math.min(maxScaleFactor, hypot / initialPointerDistance))
      transformPreviewEntries = scaledEntries.map((scaledEntry: any) => {
        const previewCenterX = groupCenterX + (scaledEntry.centerX - groupCenterX) * appliedScaleFactor,
          previewCenterY = groupCenterY + (scaledEntry.centerY - groupCenterY) * appliedScaleFactor,
          previewScale = scaledEntry.scale * appliedScaleFactor,
          previewX = previewCenterX - scaledEntry.width / 2,
          previewY = previewCenterY - scaledEntry.height / 2
        return (
          (scaledEntry.component.position = {
            ...(scaledEntry.component.position || {}),
            x: previewX,
            y: previewY,
          }),
          (scaledEntry.component.style = {
            ...(scaledEntry.component.style || {}),
            scale: previewScale,
          }),
          (scaledEntry.host.style.translate = ''),
          (scaledEntry.host.style.left = previewX + 'px'),
          (scaledEntry.host.style.top = previewY + 'px'),
          (scaledEntry.host.style.transform =
            'rotate(' + Number(scaledEntry.component.position?.rotation || 0) + 'deg) scale(' + previewScale + ')'),
          {
            componentId: scaledEntry.component.id,
            x: previewX,
            y: previewY,
            scale: previewScale,
          }
        )
      })
      Object.assign(measurementHostElement.style, {
        left: groupCenterX + (selectionBounds.left - groupCenterX) * appliedScaleFactor + 'px',
        top: groupCenterY + (selectionBounds.top - groupCenterY) * appliedScaleFactor + 'px',
        width: Math.max(1, (selectionBounds.right - selectionBounds.left) * appliedScaleFactor) + 'px',
        height: Math.max(1, (selectionBounds.bottom - selectionBounds.top) * appliedScaleFactor) + 'px',
      })
      self.updateMultiSelectionHandleScale(measurementHostElement)
      self.options.onComponentsTransformPreview?.(transformPreviewEntries, self.selectedComponentId)
    }),
    scaleMoveHandler = (scaleMoveEvent: any) => {
      if (scaleMoveEvent.pointerId !== pointerId) return
      scaleFrame.schedule(scaleMoveEvent)
    },
    scaleEndHandler = (scaleEndEvent: any = null) => {
      if (hasStartedScaling || (scaleEndEvent?.pointerId != null && scaleEndEvent.pointerId !== pointerId)) return
      scaleFrame.flush()
      hasStartedScaling = true
      window.removeEventListener('pointermove', scaleMoveHandler, true)
      window.removeEventListener('pointerup', scaleEndHandler, true)
      window.removeEventListener('pointercancel', scaleEndHandler, true)
      window.removeEventListener('blur', scaleEndHandler)
      if (appliedScaleFactor !== 1 && transformPreviewEntries.length)
        self.options.onComponentsTransform?.(transformPreviewEntries, self.selectedComponentId)
    }
  window.addEventListener('pointermove', scaleMoveHandler, true)
  window.addEventListener('pointerup', scaleEndHandler, true)
  window.addEventListener('pointercancel', scaleEndHandler, true)
  window.addEventListener('blur', scaleEndHandler)
}
export function startComponentsRotate(
  self: PanelRenderer,
  airflowComponentRotateEvent: any,
  rotateEntries: any,
  rotationBounds: any,
  rotationHostElement: any,
) {
  airflowComponentRotateEvent.preventDefault()
  airflowComponentRotateEvent.stopPropagation()
  const rotationHostRect = rotationHostElement.getBoundingClientRect(),
    rotationCenterX = rotationHostRect.left + rotationHostRect.width / 2,
    rotationCenterY = rotationHostRect.top + rotationHostRect.height / 2,
    rotationBoundsCenterX = (rotationBounds.left + rotationBounds.right) / 2,
    rotationBoundsCenterY = (rotationBounds.top + rotationBounds.bottom) / 2,
    rotatableEntries = rotateEntries.map((rotatableEntry: any) => {
      const rotatableEntryPosition = rotatableEntry.component.position || {},
        rotatableEntryWidth = Number(rotatableEntryPosition.width || 100),
        rotatableEntryHeight = Number(rotatableEntryPosition.height || 100)
      return {
        ...rotatableEntry,
        componentId: rotatableEntry.component.id,
        width: rotatableEntryWidth,
        height: rotatableEntryHeight,
        centerX: Number(rotatableEntryPosition.x || 0) + rotatableEntryWidth / 2,
        centerY: Number(rotatableEntryPosition.y || 0) + rotatableEntryHeight / 2,
        rotation: Number(rotatableEntryPosition.rotation || 0),
      }
    })
  let startAngle = Math.atan2(
      airflowComponentRotateEvent.clientY - rotationCenterY,
      airflowComponentRotateEvent.clientX - rotationCenterX,
    ),
    totalRotationDeg = 0,
    rotatedPreviewEntries: any = [],
    hasRotated = false
  const rotatePointerId = airflowComponentRotateEvent.pointerId
  airflowComponentRotateEvent.currentTarget.setPointerCapture(rotatePointerId)
  const rotateFrame = createPointerFrameController<any>((rotateMoveEvent) => {
      const currentAngle = Math.atan2(
        rotateMoveEvent.clientY - rotationCenterY,
        rotateMoveEvent.clientX - rotationCenterX,
      )
      let angleDelta = currentAngle - startAngle
      angleDelta > Math.PI ? (angleDelta -= Math.PI * 2) : angleDelta < -Math.PI && (angleDelta += Math.PI * 2)
      totalRotationDeg += (angleDelta * 180) / Math.PI
      startAngle = currentAngle
      rotatedPreviewEntries = rotateMultiSelectionTransforms(
        rotatableEntries,
        rotationBoundsCenterX,
        rotationBoundsCenterY,
        totalRotationDeg,
      )
      for (const rotatedPreviewEntry of rotatedPreviewEntries) {
        const rotatedComponentRecord = rotatableEntries.find(
          (rotationMatchEntry: any) => rotationMatchEntry.componentId === rotatedPreviewEntry.componentId,
        )
        rotatedComponentRecord &&
          ((rotatedComponentRecord.component.position = {
            ...(rotatedComponentRecord.component.position || {}),
            x: rotatedPreviewEntry.x,
            y: rotatedPreviewEntry.y,
            rotation: rotatedPreviewEntry.rotation,
          }),
          (rotatedComponentRecord.host.style.left = rotatedPreviewEntry.x + 'px'),
          (rotatedComponentRecord.host.style.top = rotatedPreviewEntry.y + 'px'),
          (rotatedComponentRecord.host.style.transform =
            'rotate(' +
            rotatedPreviewEntry.rotation +
            'deg) scale(' +
            Number(rotatedComponentRecord.component.style?.scale || 1) +
            ')'))
      }
      rotationHostElement.style.transform = 'rotate(' + totalRotationDeg + 'deg)'
      rotationHostElement.style.transformOrigin = 'center center'
      self.options.onComponentsTransformPreview?.(rotatedPreviewEntries, self.selectedComponentId)
    }),
    rotateMoveHandler = (rotateMoveEvent: any) => {
      if (rotateMoveEvent.pointerId !== rotatePointerId) return
      rotateFrame.schedule(rotateMoveEvent)
    },
    rotateEndHandler = (rotateEndEvent: any = null) => {
      if (hasRotated || (rotateEndEvent?.pointerId != null && rotateEndEvent.pointerId !== rotatePointerId)) return
      rotateFrame.flush()
      hasRotated = true
      window.removeEventListener('pointermove', rotateMoveHandler, true)
      window.removeEventListener('pointerup', rotateEndHandler, true)
      window.removeEventListener('pointercancel', rotateEndHandler, true)
      window.removeEventListener('blur', rotateEndHandler)
      if (totalRotationDeg !== 0 && rotatedPreviewEntries.length)
        self.options.onComponentsTransform?.(rotatedPreviewEntries, self.selectedComponentId)
    }
  window.addEventListener('pointermove', rotateMoveHandler, true)
  window.addEventListener('pointerup', rotateEndHandler, true)
  window.addEventListener('pointercancel', rotateEndHandler, true)
  window.addEventListener('blur', rotateEndHandler)
}
export function startComponentMove(
  self: PanelRenderer,
  movePointerEvent: any,
  moveComponentRecord: any,
  moveHostElement: any,
  pointerTargetElement = moveHostElement,
) {
  if (
    !self.options.editable ||
    moveComponentRecord.properties?.layoutMode === 'fill' ||
    movePointerEvent.button !== 0 ||
    movePointerEvent.target.closest('.hb-transform-handle')
  )
    return
  // 画布点击：未选中则先选中（⌘/Ctrl 切换多选），再进入拖拽
  if (!self.selectedComponentIds.has(moveComponentRecord.id)) {
    const toggle = isPrimaryModifierPressed(movePointerEvent)
    if (toggle) {
      self.selectedComponentIds.add(moveComponentRecord.id)
      self.selectedComponentId = moveComponentRecord.id
    } else {
      self.selectedComponentIds = new Set([moveComponentRecord.id])
      self.selectedComponentId = moveComponentRecord.id
    }
    self.options.onSelectionChange?.([...self.selectedComponentIds], self.selectedComponentId)
    self.setSelectedComponents([...self.selectedComponentIds], self.selectedComponentId)
  }
  movePointerEvent.preventDefault()
  movePointerEvent.stopPropagation()
  const clientX = movePointerEvent.clientX,
    clientY = movePointerEvent.clientY,
    draggableEntries = [...self.selectedComponentIds]
      .map((draggableComponentId) => ({
        component: self.componentRecords.get(draggableComponentId),
        host: self.componentHosts.get(draggableComponentId),
      }))
      .filter((draggableEntry) => draggableEntry.component && draggableEntry.host)
      .map((draggableEntryRecord) => ({
        ...draggableEntryRecord,
        initialX: Number(draggableEntryRecord.component.position?.x || 0),
        initialY: Number(draggableEntryRecord.component.position?.y || 0),
        width: Number(draggableEntryRecord.component.position?.width || 100),
        height: Number(draggableEntryRecord.component.position?.height || 100),
        parentId: self.componentParentIds.get(draggableEntryRecord.component.id) || null,
        parentTransform: self.componentParentTransform(draggableEntryRecord.component.id),
        worldCenter: self.componentLocalPointToWorld(
          draggableEntryRecord.component.id,
          Number(draggableEntryRecord.component.position?.width || 100) / 2,
          Number(draggableEntryRecord.component.position?.height || 100) / 2,
        ),
      }))
  if (
    !draggableEntries.some((draggableEntryItem) => draggableEntryItem.component.id === moveComponentRecord.id) ||
    draggableEntries.some((fillLayoutEntry) => fillLayoutEntry.component.properties?.layoutMode === 'fill')
  )
    return
  let hasGestureStarted = isPrimaryModifierPressed(movePointerEvent),
    isOptimisticToggled =
      !hasGestureStarted &&
      draggableEntries.length === 1 &&
      moveComponentRecord.type === 'air-conditioner' &&
      self.componentSelectionLayers.get(moveComponentRecord.id) !== 'airflow'
  const airflowOffsetX = Number(moveComponentRecord.properties?.airflowOffsetX ?? -75),
    airflowOffsetY = Number(moveComponentRecord.properties?.airflowOffsetY ?? 34)
  let nextAirflowOffsetX = airflowOffsetX,
    nextAirflowOffsetY = airflowOffsetY
  const moveCanvasWidth = Number(self.document?.canvas?.width || 2778),
    moveCanvasHeight = Number(self.document?.canvas?.height || 1940),
    reduce = draggableEntries.reduce(
      (dragBounds, dragEntryRecord) => ({
        minX: Math.max(dragBounds.minX, Math.min(0, -dragEntryRecord.worldCenter.x)),
        maxX: Math.min(dragBounds.maxX, Math.max(0, moveCanvasWidth - dragEntryRecord.worldCenter.x)),
        minY: Math.max(dragBounds.minY, Math.min(0, -dragEntryRecord.worldCenter.y)),
        maxY: Math.min(dragBounds.maxY, Math.max(0, moveCanvasHeight - dragEntryRecord.worldCenter.y)),
      }),
      {
        minX: -Infinity,
        maxX: Infinity,
        minY: -Infinity,
        maxY: Infinity,
      },
    ),
    initialPositionX = Number(moveComponentRecord.position?.x || 0),
    initialPositionY = Number(moveComponentRecord.position?.y || 0)
  let nextPositionX = initialPositionX,
    nextPositionY = initialPositionY,
    draggedEntries: DraggedComponentEntry[] = draggableEntries,
    duplicatedEntries: any = [],
    dragTransforms = draggableEntries.map((dragEntrySource) => ({
      componentId: dragEntrySource.component.id,
      x: dragEntrySource.initialX,
      y: dragEntrySource.initialY,
    })),
    primaryDraggedComponentId = moveComponentRecord.id,
    hasDuplicatedComponents = false,
    dragDirection = '',
    hasDragCommitted = false
  const dragPointerId = movePointerEvent.pointerId
  pointerTargetElement.setPointerCapture(dragPointerId)
  draggableEntries.forEach((movingHostEntry) => {
    movingHostEntry.host.classList.add('moving')
    movingHostEntry.host.style.willChange = 'transform'
  })
  const dragFrame = createPointerFrameController<any>((dragMoveEvent) => {
      !hasGestureStarted &&
        isPrimaryModifierPressed(dragMoveEvent) &&
        ((hasGestureStarted = true), (isOptimisticToggled = false))
      let dragDeltaX = dragMoveEvent.clientX - clientX,
        dragDeltaY = dragMoveEvent.clientY - clientY
      if (hasGestureStarted && !hasDuplicatedComponents) {
        if (Math.hypot(dragDeltaX, dragDeltaY) < 3) return
        duplicatedEntries = draggableEntries.map((duplicateSourceEntry) => {
          const copiedComponent = assignComponentIdentifiers(structuredClone(duplicateSourceEntry.component))
          return (
            (copiedComponent.position = {
              ...(copiedComponent.position || {}),
              zIndex: Number(copiedComponent.position?.zIndex || 1) + 1,
            }),
            self.renderComponent(copiedComponent, duplicateSourceEntry.host.parentElement),
            {
              sourceComponentId: duplicateSourceEntry.component.id,
              copiedComponent: copiedComponent,
            }
          )
        })
        draggedEntries = duplicatedEntries.map((duplicatedEntry: any, duplicatedIndex: any) => ({
          component: duplicatedEntry.copiedComponent,
          host: self.componentHosts.get(duplicatedEntry.copiedComponent.id),
          initialX: draggableEntries[duplicatedIndex].initialX,
          initialY: draggableEntries[duplicatedIndex].initialY,
          width: draggableEntries[duplicatedIndex].width,
          height: draggableEntries[duplicatedIndex].height,
          parentId: draggableEntries[duplicatedIndex].parentId,
          parentTransform: draggableEntries[duplicatedIndex].parentTransform,
        }))
        primaryDraggedComponentId =
          duplicatedEntries.find(
            (duplicateMatchEntry: any) => duplicateMatchEntry.sourceComponentId === moveComponentRecord.id,
          )?.copiedComponent.id || duplicatedEntries[0]?.copiedComponent.id
        hasDuplicatedComponents = true
        draggableEntries.forEach((draggedSourceEntry) => draggedSourceEntry.host.classList.remove('moving'))
        draggedEntries.forEach((duplicatedEntryItem) => duplicatedEntryItem.host?.classList.add('moving'))
        self.selectedComponentId = primaryDraggedComponentId
        self.selectedComponentIds = new Set(draggedEntries.map((selectedEntry) => selectedEntry.component.id))
      }
      dragMoveEvent.shiftKey
        ? (!dragDirection &&
            Math.hypot(dragDeltaX, dragDeltaY) >= 1 &&
            (dragDirection = Math.abs(dragDeltaX) >= Math.abs(dragDeltaY) ? 'horizontal' : 'vertical'),
          dragDirection === 'horizontal' && (dragDeltaY = 0),
          dragDirection === 'vertical' && (dragDeltaX = 0))
        : (dragDirection = '')
      const dragLocalDeltaX = Math.max(reduce.minX, Math.min(reduce.maxX, dragDeltaX / (self.appliedScaleX || 1))),
        dragLocalDeltaY = Math.max(reduce.minY, Math.min(reduce.maxY, dragDeltaY / (self.appliedScaleY || 1))),
        primaryDragEntry =
          draggableEntries.find(
            (primaryCandidateEntry) => primaryCandidateEntry.component.id === moveComponentRecord.id,
          ) || draggableEntries[0],
        localDelta = groupedComponentLocalDelta(dragLocalDeltaX, dragLocalDeltaY, primaryDragEntry.parentTransform)
      nextPositionX = initialPositionX + localDelta.x
      nextPositionY = initialPositionY + localDelta.y
      isOptimisticToggled &&
        ((nextAirflowOffsetX =
          airflowOffsetX - (localDelta.x / Math.max(1, Number(moveComponentRecord.position?.width || 100))) * 100),
        (nextAirflowOffsetY =
          airflowOffsetY - (localDelta.y / Math.max(1, Number(moveComponentRecord.position?.height || 100))) * 100),
        (moveComponentRecord.properties = {
          ...(moveComponentRecord.properties || {}),
          airflowOffsetX: nextAirflowOffsetX,
          airflowOffsetY: nextAirflowOffsetY,
        }),
        self.options.onComponentPropertiesPreview?.(moveComponentRecord.id, {
          airflowOffsetX: nextAirflowOffsetX,
          airflowOffsetY: nextAirflowOffsetY,
        }))
      const dragResultEntries = draggedEntries.map((dragResultEntry) => {
        const entryLocalDelta = groupedComponentLocalDelta(
          dragLocalDeltaX,
          dragLocalDeltaY,
          dragResultEntry.parentTransform,
        )
        return {
          componentId: dragResultEntry.component.id,
          x: dragResultEntry.initialX + entryLocalDelta.x,
          y: dragResultEntry.initialY + entryLocalDelta.y,
        }
      })
      dragTransforms = dragResultEntries
      // 预览阶段只写 transform 预览（translate 独立属性，不破坏既有 rotate/scale），
      // 避免每帧改写 left/top 触发整页布局。
      for (const transformEntry of dragResultEntries) {
        const dragEntrySource = draggedEntries.find(
          (entrySource) => entrySource.component.id === transformEntry.componentId,
        )
        const previewDeltaX = transformEntry.x - (dragEntrySource?.initialX ?? transformEntry.x)
        const previewDeltaY = transformEntry.y - (dragEntrySource?.initialY ?? transformEntry.y)
        const previewTranslate =
          previewDeltaX === 0 && previewDeltaY === 0 ? '' : `${previewDeltaX}px ${previewDeltaY}px`
        const transformPreviewHostElement = self.componentHosts.get(transformEntry.componentId)
        if (transformPreviewHostElement) transformPreviewHostElement.style.translate = previewTranslate
        const transformOverlayElement = self.componentSelectionOverlays.get(transformEntry.componentId)
        if (transformOverlayElement) transformOverlayElement.style.translate = previewTranslate
      }
      hasDuplicatedComponents ||
        (dragResultEntries.length > 1
          ? self.options.onComponentsTransformPreview?.(dragResultEntries, moveComponentRecord.id)
          : self.options.onComponentTransformPreview?.(moveComponentRecord.id, {
              x: nextPositionX,
              y: nextPositionY,
            }))
    }),
    dragMoveHandler = (dragMoveEvent: any) => {
      if (dragMoveEvent.pointerId !== dragPointerId) return
      if (!pointerTargetElement.hasPointerCapture?.(dragPointerId) && pointerTargetElement.isConnected)
        try {
          pointerTargetElement.setPointerCapture(dragPointerId)
        } catch {
          /* 指针捕获：指针已失效（pointercancel / 元素已卸载）时规范要求抛错，忽略即可 */
        }
      dragFrame.schedule(dragMoveEvent)
    },
    dragEndHandler = (dragEndEvent: any = null) => {
      if (
        !hasDragCommitted &&
        !(dragEndEvent?.pointerId != null && dragEndEvent.pointerId !== dragPointerId) &&
        (dragFrame.flush(),
        (hasDragCommitted = true),
        draggedEntries.forEach((duplicatedCleanupEntry) => {
          duplicatedCleanupEntry.host?.classList.remove('moving')
          if (duplicatedCleanupEntry.host) {
            duplicatedCleanupEntry.host.style.translate = ''
            duplicatedCleanupEntry.host.style.willChange = ''
          }
        }),
        draggableEntries.forEach((draggedCleanupEntry) => {
          draggedCleanupEntry.host.classList.remove('moving')
          draggedCleanupEntry.host.style.translate = ''
          draggedCleanupEntry.host.style.willChange = ''
        }),
        // 落盘时把最终位置写回 left/top（清掉预览 translate），保持与提交后几何一致
        (() => {
          for (const finalEntry of draggedEntries) {
            const finalTransform = dragTransforms.find(
              (transformRecord) => transformRecord.componentId === finalEntry.component.id,
            )
            if (!finalTransform) continue
            const finalHost = finalEntry.host || self.componentHosts.get(finalEntry.component.id)
            if (finalHost) {
              finalHost.style.left = finalTransform.x + 'px'
              finalHost.style.top = finalTransform.y + 'px'
            }
            const finalOverlay = self.componentSelectionOverlays.get(finalEntry.component.id)
            if (finalOverlay) {
              finalOverlay.style.left = finalTransform.x + 'px'
              finalOverlay.style.top = finalTransform.y + 'px'
            }
          }
        })(),
        window.removeEventListener('pointermove', dragMoveHandler, true),
        window.removeEventListener('pointerup', dragEndHandler, true),
        window.removeEventListener('pointercancel', dragEndHandler, true),
        window.removeEventListener('blur', dragEndHandler),
        nextPositionX !== initialPositionX || nextPositionY !== initialPositionY)
      ) {
        if (hasDuplicatedComponents) {
          draggedEntries.forEach((committedEntry) => {
            const committedTransformRecord = dragTransforms.find(
              (committedMatchEntry) => committedMatchEntry.componentId === committedEntry.component.id,
            )
            committedEntry.component.position = {
              ...(committedEntry.component.position || {}),
              x: committedTransformRecord?.x ?? committedEntry.initialX,
              y: committedTransformRecord?.y ?? committedEntry.initialY,
            }
          })
          self.options.onComponentsDuplicate?.(duplicatedEntries, moveComponentRecord.id, primaryDraggedComponentId)
        } else {
          if (draggableEntries.length > 1) {
            const finalTransforms = dragTransforms.map((finalTransformRecord) => {
              const finalDragEntry = draggableEntries.find(
                (finalMatchEntry) => finalMatchEntry.component.id === finalTransformRecord.componentId,
              )
              return (
                finalDragEntry &&
                  (finalDragEntry.component.position = {
                    ...(finalDragEntry.component.position || {}),
                    x: finalTransformRecord.x,
                    y: finalTransformRecord.y,
                  }),
                finalTransformRecord
              )
            })
            self.options.onComponentsTransform?.(finalTransforms, moveComponentRecord.id)
          } else {
            moveComponentRecord.position = {
              ...(moveComponentRecord.position || {}),
              x: nextPositionX,
              y: nextPositionY,
            }
            self.options.onComponentTransform?.(moveComponentRecord.id, {
              x: nextPositionX,
              y: nextPositionY,
              ...(isOptimisticToggled
                ? {
                    airflowOffsetX: nextAirflowOffsetX,
                    airflowOffsetY: nextAirflowOffsetY,
                  }
                : {}),
            })
          }
        }
      }
    }
  window.addEventListener('pointermove', dragMoveHandler, true)
  window.addEventListener('pointerup', dragEndHandler, true)
  window.addEventListener('pointercancel', dragEndHandler, true)
  window.addEventListener('blur', dragEndHandler)
}
export function startDoorWindowPerspective(
  self: PanelRenderer,
  perspectivePointerEvent: any,
  perspectiveComponentRecord: any,
  perspectiveLayerElement: any,
  perspectiveHandleBoundsElement: any,
  perspectiveCornerIndex: any,
) {
  if (perspectivePointerEvent.button !== 0) return
  perspectivePointerEvent.preventDefault()
  perspectivePointerEvent.stopPropagation()
  const perspectiveDragPointerId = perspectivePointerEvent.pointerId,
    dragStartClientX = perspectivePointerEvent.clientX,
    dragStartClientY = perspectivePointerEvent.clientY,
    initialCorners = doorWindowPerspectiveCorners(perspectiveComponentRecord.properties?.perspectiveCorners),
    cornerX = initialCorners[perspectiveCornerIndex * 2],
    cornerY = initialCorners[perspectiveCornerIndex * 2 + 1],
    doorWindowWidth = Math.max(1, Number(perspectiveComponentRecord.position?.width || 100)),
    doorWindowHeight = Math.max(1, Number(perspectiveComponentRecord.position?.height || 100)),
    handleWorldTransform = self.componentWorldTransform(perspectiveComponentRecord.id),
    parentScale = handleWorldTransform.scale,
    rotationRad = (handleWorldTransform.rotation * Math.PI) / 180,
    cosine = Math.cos(rotationRad),
    sine = Math.sin(rotationRad)
  let nextCorners = initialCorners,
    hasPerspectiveChanged = false
  const perspectiveFrame = createPointerFrameController<any>((perspectiveMoveEvent) => {
      const moveDeltaX = (perspectiveMoveEvent.clientX - dragStartClientX) / Math.max(0.001, self.appliedScaleX || 1),
        moveDeltaY = (perspectiveMoveEvent.clientY - dragStartClientY) / Math.max(0.001, self.appliedScaleY || 1),
        localDeltaX = (cosine * moveDeltaX + sine * moveDeltaY) / parentScale,
        localDeltaY = (-sine * moveDeltaX + cosine * moveDeltaY) / parentScale,
        slice = initialCorners.slice()
      slice[perspectiveCornerIndex * 2] = cornerX + localDeltaX / doorWindowWidth
      slice[perspectiveCornerIndex * 2 + 1] = cornerY + localDeltaY / doorWindowHeight
      nextCorners = doorWindowPerspectiveCorners(slice)
      perspectiveComponentRecord.properties = {
        ...(perspectiveComponentRecord.properties || {}),
        perspectiveCorners: nextCorners,
      }
      self.applyDoorWindowPerspective(perspectiveLayerElement, perspectiveComponentRecord, nextCorners)
      self.updateDoorWindowPerspectiveHandles(perspectiveHandleBoundsElement, nextCorners)
      self.options.onComponentPropertiesPreview?.(perspectiveComponentRecord.id, {
        perspectiveCorners: nextCorners,
      })
    }),
    perspectiveMoveHandler = (perspectiveMoveEvent: any) => {
      if (perspectiveMoveEvent.pointerId !== perspectiveDragPointerId) return
      perspectiveFrame.schedule(perspectiveMoveEvent)
    },
    perspectiveEndHandler = (perspectiveEndEvent: any = null) => {
      if (
        hasPerspectiveChanged ||
        (perspectiveEndEvent?.pointerId != null && perspectiveEndEvent.pointerId !== perspectiveDragPointerId)
      )
        return
      perspectiveFrame.flush()
      hasPerspectiveChanged = true
      window.removeEventListener('pointermove', perspectiveMoveHandler, true)
      window.removeEventListener('pointerup', perspectiveEndHandler, true)
      window.removeEventListener('pointercancel', perspectiveEndHandler, true)
      window.removeEventListener('blur', perspectiveEndHandler)
      if (
        nextCorners.some(
          (cornerValue: number, cornerIndex: number) => Math.abs(cornerValue - initialCorners[cornerIndex]) > 1e-9,
        )
      )
        self.options.onComponentProperties?.(perspectiveComponentRecord.id, {
          perspectiveCorners: nextCorners,
        })
    }
  window.addEventListener('pointermove', perspectiveMoveHandler, true)
  window.addEventListener('pointerup', perspectiveEndHandler, true)
  window.addEventListener('pointercancel', perspectiveEndHandler, true)
  window.addEventListener('blur', perspectiveEndHandler)
}
export function startAirflowMove(
  self: PanelRenderer,
  airflowMovePointerEvent: any,
  airflowMoveComponent: any,
  airflowMoveLayerElement: any,
  airflowMoveCaptureElement: any,
  airflowMoveOverlayElement: any,
) {
  if (airflowMovePointerEvent.button !== 0 || airflowMovePointerEvent.target.closest('.hb-transform-handle')) return
  airflowMovePointerEvent.preventDefault()
  airflowMovePointerEvent.stopPropagation()
  const airflowPanStartClientX = airflowMovePointerEvent.clientX,
    airflowPanStartClientY = airflowMovePointerEvent.clientY,
    airflowLayerWidth = Math.max(1, Number(airflowMoveComponent.position?.width || 100)),
    airflowLayerHeight = Math.max(1, Number(airflowMoveComponent.position?.height || 100)),
    airflowStartOffsetX = Number(airflowMoveComponent.properties?.airflowOffsetX ?? -75),
    airflowStartOffsetY = Number(airflowMoveComponent.properties?.airflowOffsetY ?? 34),
    airflowOffsetBounds = airflowCanvasOffsetBounds(airflowMoveComponent, self.document?.canvas)
  let airflowNextOffsetX = airflowStartOffsetX,
    airflowNextOffsetY = airflowStartOffsetY,
    airflowMoveDirection = '',
    hasAirflowMoved = false
  const airflowPanPointerId = airflowMovePointerEvent.pointerId
  airflowMoveCaptureElement.setPointerCapture(airflowPanPointerId)
  const airflowMoveFrame = createPointerFrameController<any>((airflowMovePointer) => {
      let airflowDeltaX = airflowMovePointer.clientX - airflowPanStartClientX,
        airflowDeltaY = airflowMovePointer.clientY - airflowPanStartClientY
      airflowMovePointer.shiftKey
        ? (!airflowMoveDirection &&
            Math.hypot(airflowDeltaX, airflowDeltaY) >= 1 &&
            (airflowMoveDirection = Math.abs(airflowDeltaX) >= Math.abs(airflowDeltaY) ? 'horizontal' : 'vertical'),
          airflowMoveDirection === 'horizontal' && (airflowDeltaY = 0),
          airflowMoveDirection === 'vertical' && (airflowDeltaX = 0))
        : (airflowMoveDirection = '')
      const airflowLocalDeltaX = airflowDeltaX / Math.max(0.001, self.appliedScaleX || 1),
        airflowLocalDeltaY = airflowDeltaY / Math.max(0.001, self.appliedScaleY || 1),
        airflowLocalDelta = groupedComponentLocalDelta(
          airflowLocalDeltaX,
          airflowLocalDeltaY,
          self.componentParentTransform(airflowMoveComponent.id),
        )
      airflowNextOffsetX = Math.max(
        airflowOffsetBounds.minX,
        Math.min(airflowOffsetBounds.maxX, airflowStartOffsetX + (airflowLocalDelta.x / airflowLayerWidth) * 100),
      )
      airflowNextOffsetY = Math.max(
        airflowOffsetBounds.minY,
        Math.min(airflowOffsetBounds.maxY, airflowStartOffsetY + (airflowLocalDelta.y / airflowLayerHeight) * 100),
      )
      airflowMoveComponent.properties = {
        ...(airflowMoveComponent.properties || {}),
        airflowOffsetX: airflowNextOffsetX,
        airflowOffsetY: airflowNextOffsetY,
      }
      self.syncAirflowLayerGeometry(airflowMoveLayerElement, airflowMoveComponent, airflowMoveOverlayElement)
      self.options.onComponentPropertiesPreview?.(airflowMoveComponent.id, {
        airflowOffsetX: airflowNextOffsetX,
        airflowOffsetY: airflowNextOffsetY,
      })
    }),
    airflowMoveHandler = (airflowMovePointer: any) => {
      if (airflowMovePointer.pointerId !== airflowPanPointerId) return
      if (!airflowMoveCaptureElement.hasPointerCapture?.(airflowPanPointerId) && airflowMoveCaptureElement.isConnected)
        try {
          airflowMoveCaptureElement.setPointerCapture(airflowPanPointerId)
        } catch {
          /* 指针捕获：指针已失效（pointercancel / 元素已卸载）时规范要求抛错，忽略即可 */
        }
      airflowMoveFrame.schedule(airflowMovePointer)
    },
    airflowEndHandler = (airflowEndEvent: any = null) => {
      if (hasAirflowMoved || (airflowEndEvent?.pointerId != null && airflowEndEvent.pointerId !== airflowPanPointerId))
        return
      airflowMoveFrame.flush()
      hasAirflowMoved = true
      window.removeEventListener('pointermove', airflowMoveHandler, true)
      window.removeEventListener('pointerup', airflowEndHandler, true)
      window.removeEventListener('pointercancel', airflowEndHandler, true)
      window.removeEventListener('blur', airflowEndHandler)
      if (airflowNextOffsetX !== airflowStartOffsetX || airflowNextOffsetY !== airflowStartOffsetY)
        self.options.onComponentProperties?.(airflowMoveComponent.id, {
          airflowOffsetX: airflowNextOffsetX,
          airflowOffsetY: airflowNextOffsetY,
        })
    }
  window.addEventListener('pointermove', airflowMoveHandler, true)
  window.addEventListener('pointerup', airflowEndHandler, true)
  window.addEventListener('pointercancel', airflowEndHandler, true)
  window.addEventListener('blur', airflowEndHandler)
}
export function startAirflowScale(
  self: PanelRenderer,
  airflowScalePointerEvent: any,
  airflowScaleComponentRecord: any,
  airflowScaleLayerTarget: any,
  airflowScaleHandleElement: any,
  airflowScaleOverlayElement: any,
) {
  airflowScalePointerEvent.preventDefault()
  airflowScalePointerEvent.stopPropagation()
  const airflowHandleBounds = airflowScaleHandleElement.getBoundingClientRect(),
    airflowCenterX = airflowHandleBounds.left + airflowHandleBounds.width / 2,
    airflowCenterY = airflowHandleBounds.top + airflowHandleBounds.height / 2,
    airflowInitialDistance = Math.max(
      1,
      Math.hypot(airflowScalePointerEvent.clientX - airflowCenterX, airflowScalePointerEvent.clientY - airflowCenterY),
    ),
    airflowStartScale = Math.max(0.01, Math.min(5, Number(airflowScaleComponentRecord.properties?.airflowScale || 1)))
  let airflowNextScale = airflowStartScale,
    hasAirflowScaled = false
  const currentTarget = airflowScalePointerEvent.currentTarget
  currentTarget.setPointerCapture(airflowScalePointerEvent.pointerId)
  const airflowScaleCommit = () => {
      self.syncAirflowLayerGeometry(airflowScaleLayerTarget, airflowScaleComponentRecord, airflowScaleOverlayElement)
      self.updateAirflowHandleScale(airflowScaleComponentRecord, airflowScaleHandleElement)
    },
    airflowScaleFrame = createPointerFrameController<any>((airflowScaleMoveEvent) => {
      const airflowPointerDistance = Math.hypot(
        airflowScaleMoveEvent.clientX - airflowCenterX,
        airflowScaleMoveEvent.clientY - airflowCenterY,
      )
      airflowNextScale = Math.max(
        0.01,
        Math.min(5, (airflowStartScale * airflowPointerDistance) / airflowInitialDistance),
      )
      airflowScaleComponentRecord.properties = {
        ...(airflowScaleComponentRecord.properties || {}),
        airflowScale: airflowNextScale,
      }
      airflowScaleCommit()
      self.options.onComponentPropertiesPreview?.(airflowScaleComponentRecord.id, {
        airflowScale: airflowNextScale,
      })
    }),
    airflowScaleMoveHandler = (airflowScaleMoveEvent: any) => {
      airflowScaleFrame.schedule(airflowScaleMoveEvent)
    },
    airflowScaleEndHandler = () => {
      if (hasAirflowScaled) return
      airflowScaleFrame.flush()
      hasAirflowScaled = true
      currentTarget.removeEventListener('pointermove', airflowScaleMoveHandler)
      currentTarget.removeEventListener('pointerup', airflowScaleEndHandler)
      currentTarget.removeEventListener('pointercancel', airflowScaleEndHandler)
      currentTarget.removeEventListener('lostpointercapture', airflowScaleEndHandler)
      if (airflowNextScale !== airflowStartScale)
        self.options.onComponentProperties?.(airflowScaleComponentRecord.id, {
          airflowScale: airflowNextScale,
        })
    }
  currentTarget.addEventListener('pointermove', airflowScaleMoveHandler)
  currentTarget.addEventListener('pointerup', airflowScaleEndHandler)
  currentTarget.addEventListener('pointercancel', airflowScaleEndHandler)
  currentTarget.addEventListener('lostpointercapture', airflowScaleEndHandler)
}
export function startAirflowRotate(
  self: PanelRenderer,
  airflowRotatePointerEvent: any,
  airflowRotateComponent: any,
  airflowRotateLayerElement: any,
  airflowRotateTargetElement: any,
  airflowRotateOverlayElement: any,
) {
  airflowRotatePointerEvent.preventDefault()
  airflowRotatePointerEvent.stopPropagation()
  const airflowRotateRect = airflowRotateTargetElement.getBoundingClientRect(),
    airflowRotateCenterX = airflowRotateRect.left + airflowRotateRect.width / 2,
    airflowRotateCenterY = airflowRotateRect.top + airflowRotateRect.height / 2,
    startRotateAngle = Math.atan2(
      airflowRotatePointerEvent.clientY - airflowRotateCenterY,
      airflowRotatePointerEvent.clientX - airflowRotateCenterX,
    ),
    airflowStartRotation = Number(airflowRotateComponent.properties?.airflowRotation || 0)
  let airflowNextRotation = airflowStartRotation,
    hasAirflowRotated = false
  const rotateCaptureElement = airflowRotatePointerEvent.currentTarget
  rotateCaptureElement.setPointerCapture(airflowRotatePointerEvent.pointerId)
  const airflowRotateFrame = createPointerFrameController<any>((airflowRotateMoveEvent) => {
      const currentRotateAngle = Math.atan2(
        airflowRotateMoveEvent.clientY - airflowRotateCenterY,
        airflowRotateMoveEvent.clientX - airflowRotateCenterX,
      )
      airflowNextRotation = airflowStartRotation + ((currentRotateAngle - startRotateAngle) * 180) / Math.PI
      airflowRotateComponent.properties = {
        ...(airflowRotateComponent.properties || {}),
        airflowRotation: airflowNextRotation,
      }
      self.syncAirflowLayerGeometry(airflowRotateLayerElement, airflowRotateComponent, airflowRotateOverlayElement)
      self.options.onComponentPropertiesPreview?.(airflowRotateComponent.id, {
        airflowRotation: airflowNextRotation,
      })
    }),
    airflowRotateMoveHandler = (airflowRotateMoveEvent: any) => {
      airflowRotateFrame.schedule(airflowRotateMoveEvent)
    },
    airflowRotateEndHandler = () => {
      if (hasAirflowRotated) return
      airflowRotateFrame.flush()
      hasAirflowRotated = true
      rotateCaptureElement.removeEventListener('pointermove', airflowRotateMoveHandler)
      rotateCaptureElement.removeEventListener('pointerup', airflowRotateEndHandler)
      rotateCaptureElement.removeEventListener('pointercancel', airflowRotateEndHandler)
      rotateCaptureElement.removeEventListener('lostpointercapture', airflowRotateEndHandler)
      if (airflowNextRotation !== airflowStartRotation)
        self.options.onComponentProperties?.(airflowRotateComponent.id, {
          airflowRotation: airflowNextRotation,
        })
    }
  rotateCaptureElement.addEventListener('pointermove', airflowRotateMoveHandler)
  rotateCaptureElement.addEventListener('pointerup', airflowRotateEndHandler)
  rotateCaptureElement.addEventListener('pointercancel', airflowRotateEndHandler)
  rotateCaptureElement.addEventListener('lostpointercapture', airflowRotateEndHandler)
}
export function startComponentScale(
  self: PanelRenderer,
  scaleComponentPointerEvent: any,
  scalingComponentRecord: any,
  scalingHostElement: any,
  scalingBoundsElement: any,
) {
  scaleComponentPointerEvent.preventDefault()
  scaleComponentPointerEvent.stopPropagation()
  const scalingBoundsRect = scalingBoundsElement?.getBoundingClientRect() || scalingHostElement.getBoundingClientRect(),
    scalingCenterX = scalingBoundsRect.left + scalingBoundsRect.width / 2,
    scalingCenterY = scalingBoundsRect.top + scalingBoundsRect.height / 2,
    scaleInitialDistance = Math.max(
      1,
      Math.hypot(
        scaleComponentPointerEvent.clientX - scalingCenterX,
        scaleComponentPointerEvent.clientY - scalingCenterY,
      ),
    ),
    scaleStartValue = Math.max(0.01, Math.min(5, Number(scalingComponentRecord.style?.scale || 1)))
  let scaleNextValue = scaleStartValue,
    hasScaled = false
  const scaleGesturePointerId = scaleComponentPointerEvent.pointerId
  scaleComponentPointerEvent.currentTarget.setPointerCapture(scaleGesturePointerId)
  const componentScaleFrame = createPointerFrameController<any>((componentScaleMoveEvent) => {
      const scalePointerDistance = Math.hypot(
        componentScaleMoveEvent.clientX - scalingCenterX,
        componentScaleMoveEvent.clientY - scalingCenterY,
      )
      scaleNextValue = Math.max(0.01, Math.min(5, (scaleStartValue * scalePointerDistance) / scaleInitialDistance))
      scalingComponentRecord.style = {
        ...(scalingComponentRecord.style || {}),
        scale: scaleNextValue,
      }
      scalingHostElement.style.transform =
        'rotate(' + Number(scalingComponentRecord.position?.rotation || 0) + 'deg) scale(' + scaleNextValue + ')'
      const scaleOverlayElement = self.componentSelectionOverlays.get(scalingComponentRecord.id)
      scaleOverlayElement && (scaleOverlayElement.style.transform = scalingHostElement.style.transform)
      self.updateTransformHandleScale(scalingHostElement, scalingComponentRecord, scalingBoundsElement)
      self.options.onComponentTransformPreview?.(scalingComponentRecord.id, {
        scale: scaleNextValue,
      })
    }),
    componentScaleMoveHandler = (componentScaleMoveEvent: any) => {
      if (componentScaleMoveEvent.pointerId !== scaleGesturePointerId) return
      componentScaleFrame.schedule(componentScaleMoveEvent)
    },
    componentScaleEndHandler = (componentScaleEndEvent: any = null) => {
      if (
        hasScaled ||
        (componentScaleEndEvent?.pointerId != null && componentScaleEndEvent.pointerId !== scaleGesturePointerId)
      )
        return
      componentScaleFrame.flush()
      hasScaled = true
      window.removeEventListener('pointermove', componentScaleMoveHandler, true)
      window.removeEventListener('pointerup', componentScaleEndHandler, true)
      window.removeEventListener('pointercancel', componentScaleEndHandler, true)
      window.removeEventListener('blur', componentScaleEndHandler)
      scalingComponentRecord.style = {
        ...(scalingComponentRecord.style || {}),
        scale: scaleNextValue,
      }
      if (scaleNextValue !== scaleStartValue)
        self.options.onComponentTransform?.(scalingComponentRecord.id, {
          scale: scaleNextValue,
        })
    }
  window.addEventListener('pointermove', componentScaleMoveHandler, true)
  window.addEventListener('pointerup', componentScaleEndHandler, true)
  window.addEventListener('pointercancel', componentScaleEndHandler, true)
  window.addEventListener('blur', componentScaleEndHandler)
}
export function startComponentRotate(
  self: PanelRenderer,
  rotateComponentPointerEvent: any,
  rotatingComponentRecord: any,
  rotatingHostElement: any,
  rotatingBoundsElement: any,
) {
  rotateComponentPointerEvent.preventDefault()
  rotateComponentPointerEvent.stopPropagation()
  const rotatingBoundsRect =
      rotatingBoundsElement?.getBoundingClientRect() || rotatingHostElement.getBoundingClientRect(),
    rotatingCenterX = rotatingBoundsRect.left + rotatingBoundsRect.width / 2,
    rotatingCenterY = rotatingBoundsRect.top + rotatingBoundsRect.height / 2,
    startComponentAngle = Math.atan2(
      rotateComponentPointerEvent.clientY - rotatingCenterY,
      rotateComponentPointerEvent.clientX - rotatingCenterX,
    ),
    componentStartRotation = Number(rotatingComponentRecord.position?.rotation || 0)
  let componentNextRotation = componentStartRotation,
    hasRotatedComponent = false
  const rotateGesturePointerId = rotateComponentPointerEvent.pointerId
  rotateComponentPointerEvent.currentTarget.setPointerCapture(rotateGesturePointerId)
  const componentRotateFrame = createPointerFrameController<any>((componentRotateMoveEvent) => {
      const currentComponentAngle = Math.atan2(
        componentRotateMoveEvent.clientY - rotatingCenterY,
        componentRotateMoveEvent.clientX - rotatingCenterX,
      )
      componentNextRotation = componentStartRotation + ((currentComponentAngle - startComponentAngle) * 180) / Math.PI
      rotatingHostElement.style.transform =
        'rotate(' + componentNextRotation + 'deg) scale(' + Number(rotatingComponentRecord.style?.scale || 1) + ')'
      const rotateOverlayElement = self.componentSelectionOverlays.get(rotatingComponentRecord.id)
      rotateOverlayElement && (rotateOverlayElement.style.transform = rotatingHostElement.style.transform)
      self.options.onComponentTransformPreview?.(rotatingComponentRecord.id, {
        rotation: componentNextRotation,
      })
    }),
    componentRotateMoveHandler = (componentRotateMoveEvent: any) => {
      if (componentRotateMoveEvent.pointerId !== rotateGesturePointerId) return
      componentRotateFrame.schedule(componentRotateMoveEvent)
    },
    componentRotateEndHandler = (componentRotateEndEvent: any = null) => {
      if (
        hasRotatedComponent ||
        (componentRotateEndEvent?.pointerId != null && componentRotateEndEvent.pointerId !== rotateGesturePointerId)
      )
        return
      componentRotateFrame.flush()
      hasRotatedComponent = true
      window.removeEventListener('pointermove', componentRotateMoveHandler, true)
      window.removeEventListener('pointerup', componentRotateEndHandler, true)
      window.removeEventListener('pointercancel', componentRotateEndHandler, true)
      window.removeEventListener('blur', componentRotateEndHandler)
      rotatingComponentRecord.position = {
        ...(rotatingComponentRecord.position || {}),
        rotation: componentNextRotation,
      }
      if (componentNextRotation !== componentStartRotation)
        self.options.onComponentTransform?.(rotatingComponentRecord.id, {
          rotation: componentNextRotation,
        })
    }
  window.addEventListener('pointermove', componentRotateMoveHandler, true)
  window.addEventListener('pointerup', componentRotateEndHandler, true)
  window.addEventListener('pointercancel', componentRotateEndHandler, true)
  window.addEventListener('blur', componentRotateEndHandler)
}
