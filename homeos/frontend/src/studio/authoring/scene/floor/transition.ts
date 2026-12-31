/** 楼层切换动画的外部依赖。 */
type FloorTransitionOptions = {
  THREE: any
  /** 承载所有楼层节点的根对象。 */
  getRoot: () => any
  /** 记录彻底离场时回收它的节点； */
  dispose: (node: any) => void
  /** 返回 true 表示调用方自己接管离场节点，本模块不再 dispose。 */
  release?: (record: any) => boolean
  /** 过渡期间暂停 / 恢复地面反射。 */
  suspendReflections?: (shouldSuspend: boolean) => void
  /** 请求重绘； */
  invalidate?: (isImmediate: boolean) => void
}

export function createFloorTransition({
  THREE: three,
  getRoot: getRootObject,
  dispose: onDispose,
  release: onRelease = () => false,
  suspendReflections: onSuspendReflections = () => {},
  invalidate: onInvalidate = () => {},
}: FloorTransitionOptions) {
  let activeRecords: any = [],
    isTransitionActive = false,
    slideState: any = null,
    exitState: any = null,
    assemblyState: any = null
  const decomposeMatrix = (matrix: any) => {
      const positionVector = new three.Vector3(),
        quaternionValue = new three.Quaternion(),
        scaleVector = new three.Vector3()
      return (
        matrix.decompose(positionVector, quaternionValue, scaleVector),
        {
          position: positionVector,
          quaternion: quaternionValue,
          scale: scaleVector,
        }
      )
    },
    resolveBoundingBox = (sourceMesh: any) => {
      const boundsSource = sourceMesh.isInstancedMesh ? sourceMesh : sourceMesh.geometry
      return (boundsSource.boundingBox || boundsSource.computeBoundingBox(), boundsSource.boundingBox)
    }
  function captureFloors(captureFloorIds: any, getBaseFrame: any, groupByFloorId: any) {
    const rootObject = getRootObject()
    return (
      rootObject.updateMatrixWorld(true),
      captureFloorIds.map((floorId: any) => {
        const floorGroup = new three.Group()
        floorGroup.name = 'floor-transition-' + floorId
        floorGroup.userData.floorId = floorGroup.userData.regionFloorId = floorId
        const sourceChildren = groupByFloorId
          ? rootObject.children.filter((matchedChild: any) => matchedChild.userData.floorId === floorId)
          : [...rootObject.children]
        // 先入根再刷新一次世界矩阵，随后用 add（保持局部变换）而不是 attach，让过渡组的初始帧与阴影/灯光快照落在同一个世界位置上。
        rootObject.add(floorGroup)
        floorGroup.updateWorldMatrix(true, false)
        for (const childObject of sourceChildren) floorGroup.add(childObject)
        const record = {
          id: floorId,
          node: floorGroup,
          baseFrame: getBaseFrame(floorId),
          ground: [] as any[],
          groundAlpha: 1,
        }
        return (
          floorGroup.traverse((sceneNode: any) => {
            if (
              !sceneNode.material ||
              !['background', 'grid', 'contact-shadow'].includes(sceneNode.userData?.exportRole)
            )
              return
            const originalMaterial = sceneNode.material,
              // 背景板与网格都属于「地面层」：它们必须在透射内容之前画，否则楼层滑动时会被玻璃/水面盖住半帧（一起处理这两类）。
              isBackground = ['background', 'grid'].includes(sceneNode.userData?.exportRole),
              cloneGroundMaterial = (material: any) => {
                const clonedMaterial = material.clone()
                return (
                  (clonedMaterial.onBeforeCompile = material.onBeforeCompile),
                  (clonedMaterial.customProgramCacheKey = material.customProgramCacheKey.bind(material)),
                  (clonedMaterial.transparent = !isBackground),
                  (clonedMaterial.depthWrite = false),
                  !isBackground &&
                    ((clonedMaterial.blending = three.CustomBlending),
                    (clonedMaterial.blendSrc = three.SrcAlphaFactor),
                    (clonedMaterial.blendDst = three.OneMinusSrcAlphaFactor),
                    (clonedMaterial.blendEquation = three.AddEquation)),
                  // 背景若带 transmission，透明队列会跳过它，先记下原值再关掉过渡。
                  isBackground && (clonedMaterial.transmission = 0),
                  clonedMaterial
                )
              },
              originalMaterials = Array.isArray(originalMaterial) ? originalMaterial : [originalMaterial],
              originalRenderOrder = sceneNode.renderOrder
            // 地面层整体压到渲染队列最前：`-1e8` 是「比任何常规 renderOrder 都靠前」的哨兵值，退出时必须写回原值，否则下一次过渡会在早已压低的序上继续叠加。
            isBackground && (sceneNode.renderOrder = -100000000 + originalRenderOrder)
            sceneNode.material = Array.isArray(originalMaterial)
              ? originalMaterial.map(cloneGroundMaterial)
              : cloneGroundMaterial(originalMaterial)
            record.ground.push({
              node: sceneNode,
              followsFloor: sceneNode.userData.exportRole === 'contact-shadow',
              original: originalMaterial,
              renderOrder: originalRenderOrder,
              // 过渡期把 background/grid 的 transmission 关掉，退出时按原值恢复：不记这一组，墙面玻璃会在楼层切完以后一直是「不透射」的。
              backgroundBeforeTransmission: isBackground
                ? originalMaterials.map((sourceMaterial) => sourceMaterial.transmission)
                : undefined,
              materials: Array.isArray(sceneNode.material) ? sceneNode.material : [sceneNode.material],
              opacity: originalMaterials.map((sourceMaterial) => sourceMaterial.opacity),
            })
          }),
          record
        )
      })
    )
  }
  function computeRecordFrame(capturedRecord: any) {
    return (capturedRecord.node.updateMatrix(), capturedRecord.node.matrix.clone().multiply(capturedRecord.baseFrame))
  }
  function restoreGroundMaterials(floorRecord: any) {
    for (const groundEntry of floorRecord.ground) {
      groundEntry.node.material = groundEntry.original
      groundEntry.node.renderOrder = groundEntry.renderOrder
      const restoredMaterials = Array.isArray(groundEntry.original) ? groundEntry.original : [groundEntry.original]
      groundEntry.backgroundBeforeTransmission?.forEach((transmission: unknown, materialIndex: number) => {
        typeof transmission === 'number' && (restoredMaterials[materialIndex].transmission = transmission)
      })
      for (const disposableMaterial of groundEntry.materials) disposableMaterial.dispose()
    }
    floorRecord.ground = []
  }
  function detachRecord(leavingRecord: any, shouldDispose = true) {
    restoreGroundMaterials(leavingRecord)
    leavingRecord.node.removeFromParent()
    !leavingRecord.transferred && !(shouldDispose && onRelease(leavingRecord)) && onDispose(leavingRecord.node)
  }
  function reuseRecord(cachedRecord: any, targetFrame: any) {
    restoreGroundMaterials(cachedRecord)
    const cachedChildren = [...cachedRecord.node.children]
    let reusedNode
    if (cachedChildren.length === 1 && cachedChildren[0].userData.floorId === cachedRecord.id) {
      reusedNode = cachedChildren[0]
      cachedRecord.node.remove(reusedNode)
    } else {
      reusedNode = new three.Group()
      reusedNode.name = 'floor-' + cachedRecord.id
      reusedNode.userData.floorId = reusedNode.userData.regionFloorId = cachedRecord.id
      for (const cachedChild of cachedChildren) {
        cachedRecord.node.remove(cachedChild)
        reusedNode.add(cachedChild)
      }
    }
    return (
      reusedNode.applyMatrix4(targetFrame.clone().multiply(cachedRecord.baseFrame.clone().invert())),
      getRootObject().add(reusedNode),
      reusedNode.updateMatrixWorld(true),
      (cachedRecord.transferred = true),
      reusedNode
    )
  }
  function takeRecords(takeFloorIds: any, resolveBaseFrame: any, takeGroupByFloorId: any) {
    onSuspendReflections(true)
    const takenRecords = isTransitionActive
      ? activeRecords
      : captureFloors(takeFloorIds, resolveBaseFrame, takeGroupByFloorId)
    for (const takenRecord of takenRecords) {
      takenRecord.frame = computeRecordFrame(takenRecord)
      takenRecord.node.removeFromParent()
    }
    return (
      (activeRecords = []),
      (isTransitionActive = false),
      (slideState = null),
      (exitState = null),
      (assemblyState = null),
      takenRecords
    )
  }
  function beginTransition(
    previousRecords: any,
    nextRecords: any,
    floorOrder: any,
    floorSpread: any,
    isScrollTransition = false,
    scrollAxis: any = null,
    targetFloorId: any = null,
  ) {
    const sceneRoot = getRootObject(),
      previousById = new Map<string, any>(
        previousRecords.map((previousEntry: any) => [previousEntry.id, previousEntry]),
      ),
      nextById = new Map<string, any>(nextRecords.map((nextEntry: any) => [nextEntry.id, nextEntry])),
      focusRecord =
        nextRecords.find((targetCandidate: any) => targetCandidate.id === targetFloorId) ||
        nextRecords.find((keptCandidate: any) => previousById.get(keptCandidate.id)?.keep) ||
        nextRecords.find((sharedCandidate: any) => previousById.has(sharedCandidate.id)) ||
        nextRecords[0],
      anchorRecord = previousById.get(focusRecord.id) || previousRecords[0],
      handoffMatrix =
        !isScrollTransition && nextRecords.length > 1
          ? anchorRecord.frame.clone().multiply(focusRecord.baseFrame.clone().invert())
          : null
    assemblyState = handoffMatrix ? decomposeMatrix(handoffMatrix) : null
    assemblyState && (assemblyState.anchorId = focusRecord.id)
    const keptPreviousRecord = previousRecords.find((keptEntry: any) => keptEntry.keep) || previousRecords[0],
      orderIndexOf = (orderFloorId: any) => floorOrder.indexOf(orderFloorId),
      scrollAnchorRecord = previousRecords.find((scrollingEntry: any) =>
        Number.isFinite(scrollingEntry.scrollPosition),
      ),
      offsetFrameBySteps = (frameMatrix: any, stepDelta: any) => {
        const offsetFrame = frameMatrix.clone(),
          offsetMeters = stepDelta * floorSpread,
          axisVector = isScrollTransition && scrollAxis ? scrollAxis : new three.Vector3(0, 1, 0)
        return (
          (offsetFrame.elements[12] += axisVector.x * offsetMeters),
          (offsetFrame.elements[13] += axisVector.y * offsetMeters),
          (offsetFrame.elements[14] += axisVector.z * offsetMeters),
          offsetFrame
        )
      }
    activeRecords = []
    for (const nextRecord of nextRecords) {
      const previousRecord = previousById.get(nextRecord.id),
        recordFrame =
          previousRecord?.frame ||
          offsetFrameBySteps(anchorRecord.frame, orderIndexOf(nextRecord.id) - orderIndexOf(anchorRecord.id))
      nextRecord.assemblyOffset =
        !previousRecord && handoffMatrix
          ? (orderIndexOf(nextRecord.id) - orderIndexOf(focusRecord.id)) * floorSpread
          : null
      const assemblyFrame =
        nextRecord.assemblyOffset !== null
          ? handoffMatrix.clone().multiply(new three.Matrix4().makeTranslation(0, nextRecord.assemblyOffset, 0))
          : recordFrame.clone().multiply(nextRecord.baseFrame.clone().invert())
      nextRecord.assemblyRelative = handoffMatrix
        ? decomposeMatrix(handoffMatrix.clone().invert().multiply(assemblyFrame))
        : null
      assemblyFrame.decompose(nextRecord.node.position, nextRecord.node.quaternion, nextRecord.node.scale)
      nextRecord.scrollOffset = previousRecord?.scrollOffset
      nextRecord.wasVisible = !!previousRecord
      nextRecord.from = decomposeMatrix(assemblyFrame)
      nextRecord.to = decomposeMatrix(new three.Matrix4())
      nextRecord.keep = !isScrollTransition || nextRecord.id === focusRecord.id
      nextRecord.node.userData.floorTransitionLeaving = !nextRecord.keep
      nextRecord.groundFrom = previousRecord?.groundAlpha ?? 0
      nextRecord.groundTo = nextRecord.keep ? 1 : 0
      activeRecords.push(nextRecord)
      previousRecord && detachRecord(previousRecord, false)
    }
    for (const restoredRecord of previousRecords) {
      if (nextById.has(restoredRecord.id)) continue
      sceneRoot.add(restoredRecord.node)
      const restoredFrame = offsetFrameBySteps(
        focusRecord.baseFrame,
        orderIndexOf(restoredRecord.id) - orderIndexOf(focusRecord.id),
      )
      restoredRecord.from = decomposeMatrix(restoredRecord.node.matrix)
      restoredRecord.to = decomposeMatrix(restoredFrame.multiply(restoredRecord.baseFrame.clone().invert()))
      restoredRecord.keep = false
      restoredRecord.node.userData.floorTransitionLeaving = true
      restoredRecord.wasVisible = true
      restoredRecord.groundFrom = restoredRecord.groundAlpha
      restoredRecord.groundTo = 0
      activeRecords.push(restoredRecord)
    }
    if (
      ((slideState = isScrollTransition
        ? {
            spread: scrollAnchorRecord?.scrollSpacing || floorSpread,
            order: [...floorOrder],
            screenSpacing: scrollAnchorRecord?.scrollScreenSpacing,
            scrollFrom: scrollAnchorRecord?.scrollPosition ?? orderIndexOf(keptPreviousRecord.id),
            scrollTo: orderIndexOf(focusRecord.id),
          }
        : null),
      (exitState =
        !isScrollTransition && nextRecords.length === 1
          ? {
              target: focusRecord.id,
              order: [...floorOrder],
            }
          : null),
      !slideState)
    ) {
      for (const staleRecord of activeRecords) {
        delete staleRecord.scrollPosition
        delete staleRecord.scrollSpacing
        delete staleRecord.scrollScreenSpacing
        delete staleRecord.scrollOffset
      }
    }
    for (const easeRecord of activeRecords)
      easeRecord.departureEase = !isScrollTransition && nextRecords.length === 1 && !easeRecord.keep
    isTransitionActive = true
    onSuspendReflections(true)
    sampleTransition(0)
  }
  function finishTransition() {
    if (!isTransitionActive && !activeRecords.length) return
    const finishRoot = getRootObject()
    for (const finishedRecord of activeRecords)
      if (finishedRecord.keep && finishedRecord.node.parent === finishRoot) {
        finishedRecord.node.position.set(0, 0, 0)
        finishedRecord.node.quaternion.identity()
        finishedRecord.node.scale.set(1, 1, 1)
        finishedRecord.node.updateMatrixWorld(true)
        restoreGroundMaterials(finishedRecord)
        for (const releasedChild of [...finishedRecord.node.children]) finishRoot.attach(releasedChild)
        finishedRecord.node.removeFromParent()
      } else detachRecord(finishedRecord)
    activeRecords = []
    isTransitionActive = false
    slideState = null
    exitState = null
    assemblyState = null
    onSuspendReflections(false)
    onInvalidate(true)
  }
  const computeCameraFrame = (cameraDescriptor: any) => {
    const cameraPosition = new three.Vector3().fromArray(cameraDescriptor.position),
      cameraTarget = new three.Vector3().fromArray(cameraDescriptor.target)
    return new three.Matrix4()
      .lookAt(cameraPosition, cameraTarget, new three.Vector3().fromArray(cameraDescriptor.up || [0, 1, 0]))
      .setPosition(cameraPosition)
  }
  function prepareSlideCameras(fromCameraSpec: any, toCameraSpec: any, projections: any = null) {
    if (assemblyState && projections) {
      const fromViewMatrix = computeCameraFrame(fromCameraSpec).invert(),
        toViewMatrix = computeCameraFrame(toCameraSpec).invert(),
        assemblyAnchorRecord = activeRecords.find((anchorEntry: any) => anchorEntry.id === assemblyState.anchorId),
        centersById = new Map<any, any>(
          activeRecords.map((centerRecord: any) => {
            const worldBounds = new three.Box3()
            centerRecord.node.updateWorldMatrix(true, true)
            const inverseNodeWorld = centerRecord.node.matrixWorld.clone().invert()
            return (
              centerRecord.node.traverseVisible((meshNode: any) => {
                if (
                  !meshNode.isMesh ||
                  !meshNode.geometry ||
                  ['background', 'grid', 'contact-shadow'].includes(meshNode.userData?.exportRole)
                )
                  return
                const meshBounds = resolveBoundingBox(meshNode)
                meshBounds &&
                  worldBounds.union(
                    meshBounds.clone().applyMatrix4(inverseNodeWorld.clone().multiply(meshNode.matrixWorld)),
                  )
              }),
              [
                centerRecord.id,
                worldBounds.isEmpty()
                  ? new three.Vector3().setFromMatrixPosition(centerRecord.baseFrame)
                  : worldBounds.getCenter(new three.Vector3()),
              ] as [any, any]
            )
          }),
        ),
        anchorCenter = centersById
          .get(assemblyAnchorRecord.id)
          .clone()
          .applyMatrix4(
            new three.Matrix4().compose(
              assemblyAnchorRecord.from.position,
              assemblyAnchorRecord.from.quaternion,
              assemblyAnchorRecord.from.scale,
            ),
          )
          .applyMatrix4(fromViewMatrix)
      for (const assemblyRecord of activeRecords) {
        const recordCenter = centersById.get(assemblyRecord.id),
          recordWorldFrame = fromViewMatrix
            .clone()
            .multiply(
              new three.Matrix4().compose(
                assemblyRecord.from.position,
                assemblyRecord.from.quaternion,
                assemblyRecord.from.scale,
              ),
            ),
          toViewFrame = toViewMatrix.clone(),
          screenFrom = recordCenter.clone().applyMatrix4(recordWorldFrame),
          screenTo = recordCenter.clone().applyMatrix4(toViewFrame)
        if (!assemblyRecord.wasVisible) {
          const anchorProjectionScale = projectedScaleAtDepth(projections.from, -anchorCenter.z),
            assemblySign =
              (assemblyRecord.assemblyOffset / Math.max(0.001, Math.abs(assemblyRecord.assemblyOffset))) * 1.8
          screenFrom.copy(anchorCenter)
          screenFrom.y += assemblySign * anchorProjectionScale
          const closerCount = activeRecords.filter(
            (otherRecord: any) =>
              !otherRecord.wasVisible &&
              Math.sign(otherRecord.assemblyOffset) === Math.sign(assemblyRecord.assemblyOffset) &&
              Math.abs(otherRecord.assemblyOffset) < Math.abs(assemblyRecord.assemblyOffset),
          ).length
          screenFrom.y += assemblySign * anchorProjectionScale * closerCount
        }
        const projectToScreenSpace = (worldPoint: any, screenProjection: any) => {
            const depthScale = projectedScaleAtDepth(screenProjection, -worldPoint.z)
            return new three.Vector3(worldPoint.x / depthScale, worldPoint.y / depthScale, -worldPoint.z)
          },
          screenStart = projectToScreenSpace(screenFrom, projections.from),
          screenEnd = projectToScreenSpace(screenTo, projections.to)
        assemblyRecord.wasVisible || (screenStart.x = screenEnd.x)
        assemblyRecord.assemblyScreen = {
          pivot: recordCenter,
          from: decomposeMatrix(assemblyRecord.wasVisible ? recordWorldFrame : toViewFrame),
          to: decomposeMatrix(toViewFrame),
          start: screenStart,
          end: screenEnd,
        }
      }
      return
    }
    if (!slideState) {
      if (!exitState || !projections) return
      const exitViewMatrix = computeCameraFrame(fromCameraSpec).invert()
      for (const exitingRecord of activeRecords) {
        if (exitingRecord.keep) continue
        const exitStartFrame = exitViewMatrix
            .clone()
            .multiply(
              new three.Matrix4().compose(
                exitingRecord.from.position,
                exitingRecord.from.quaternion,
                exitingRecord.from.scale,
              ),
            ),
          exitSign = Math.sign(exitState.order.indexOf(exitingRecord.id) - exitState.order.indexOf(exitState.target))
        let exitLift = 0
        exitingRecord.node.updateWorldMatrix(true, true)
        const inverseExitWorld = exitingRecord.node.matrixWorld.clone().invert()
        exitingRecord.node.traverseVisible((exitMeshNode: any) => {
          if (
            !exitMeshNode.isMesh ||
            !exitMeshNode.geometry ||
            ['background', 'grid', 'contact-shadow'].includes(exitMeshNode.userData?.exportRole)
          )
            return
          const exitMeshBounds = resolveBoundingBox(exitMeshNode)
          if (!exitMeshBounds || exitMeshBounds.isEmpty()) return
          const boundsToWorld = exitStartFrame.clone().multiply(inverseExitWorld).multiply(exitMeshNode.matrixWorld)
          for (const exitCornerX of [exitMeshBounds.min.x, exitMeshBounds.max.x])
            for (const exitCornerY of [exitMeshBounds.min.y, exitMeshBounds.max.y])
              for (const exitCornerZ of [exitMeshBounds.min.z, exitMeshBounds.max.z]) {
                const cornerPoint = new three.Vector3(exitCornerX, exitCornerY, exitCornerZ).applyMatrix4(boundsToWorld)
                for (const exitProjection of [projections.from, projections.to]) {
                  const projectedHeight =
                    (exitProjection.height *
                      (1 -
                        exitProjection.weight +
                        (exitProjection.weight * Math.max(0.001, -cornerPoint.z)) /
                          Math.max(0.001, exitProjection.distance))) /
                    2
                  exitLift = Math.max(exitLift, projectedHeight * 1.12 - exitSign * cornerPoint.y)
                }
              }
        })
        exitingRecord.exitFrom = decomposeMatrix(exitStartFrame)
        exitStartFrame.elements[13] += exitSign * exitLift
        exitingRecord.exitTo = decomposeMatrix(exitStartFrame)
      }
      return
    }
    slideState.from = computeCameraFrame(fromCameraSpec).invert()
    slideState.to = computeCameraFrame(toCameraSpec).invert()
    slideState.projected = !!projections
    slideState.projections = projections
    const withVerticalOffset = (baseSlideFrame: any, offsetY: any) =>
        new three.Matrix4().makeTranslation(0, offsetY, 0).multiply(baseSlideFrame),
      projectedScaleAtZ = (slideProjection: any, worldZ: any) =>
        Math.max(
          0.001,
          (slideProjection.height *
            (1 -
              slideProjection.weight +
              (slideProjection.weight * Math.max(0.001, -worldZ)) / Math.max(0.001, slideProjection.distance))) /
            2,
        ),
      slideCandidates = activeRecords.map((slideRecord: any) => {
        const worldFrame = slideState.from
          .clone()
          .multiply(
            new three.Matrix4().compose(slideRecord.from.position, slideRecord.from.quaternion, slideRecord.from.scale),
          )
        if (!projections)
          return {
            r: slideRecord,
            current: worldFrame,
          }
        slideRecord.node.updateWorldMatrix(true, true)
        const inverseSlideWorld = slideRecord.node.matrixWorld.clone().invert(),
          recordBounds = new three.Box3(),
          boundCorners: any = []
        slideRecord.node.traverseVisible((boundsMeshNode: any) => {
          if (
            !boundsMeshNode.isMesh ||
            !boundsMeshNode.geometry ||
            ['background', 'grid', 'contact-shadow'].includes(boundsMeshNode.userData?.exportRole)
          )
            return
          const meshBoundingBox = resolveBoundingBox(boundsMeshNode)
          if (meshBoundingBox && !meshBoundingBox.isEmpty()) {
            const meshToWorld = inverseSlideWorld.clone().multiply(boundsMeshNode.matrixWorld)
            recordBounds.union(meshBoundingBox.clone().applyMatrix4(meshToWorld))
            for (const cornerX of [meshBoundingBox.min.x, meshBoundingBox.max.x])
              for (const cornerY of [meshBoundingBox.min.y, meshBoundingBox.max.y])
                for (const cornerZ of [meshBoundingBox.min.z, meshBoundingBox.max.z])
                  boundCorners.push(new three.Vector3(cornerX, cornerY, cornerZ).applyMatrix4(meshToWorld))
          }
        })
        slideRecord.scrollCenter = recordBounds.isEmpty()
          ? new three.Vector3()
          : recordBounds.getCenter(new three.Vector3())
        slideRecord.projectionFrom = slideRecord.wasVisible ? projections.from : projections.to
        slideRecord.projectionTo = slideRecord.keep || !slideRecord.wasVisible ? projections.to : projections.from
        let exitExtentValue = 0
        if (!recordBounds.isEmpty()) {
          for (const [pairMatrix, pairProjection] of [
            [slideRecord.wasVisible ? worldFrame : slideState.to, slideRecord.projectionFrom],
            [slideRecord.keep || !slideRecord.wasVisible ? slideState.to : worldFrame, slideRecord.projectionTo],
          ])
            for (const cornerVector of boundCorners) {
              const transformedCorner = cornerVector.clone().applyMatrix4(pairMatrix),
                orderIndex = slideState.order.indexOf(slideRecord.id),
                directionalExtent =
                  orderIndex === 0
                    ? transformedCorner.y
                    : orderIndex === slideState.order.length - 1
                      ? -transformedCorner.y
                      : Math.abs(transformedCorner.y)
              exitExtentValue = Math.max(
                exitExtentValue,
                directionalExtent / projectedScaleAtZ(pairProjection, transformedCorner.z),
              )
            }
        }
        return (
          (slideRecord.scrollExitExtent = exitExtentValue),
          {
            r: slideRecord,
            current: worldFrame,
            extent: exitExtentValue,
            corners: boundCorners,
          }
        )
      })
    if (projections && !Number.isFinite(slideState.screenSpacing)) {
      const maxExitExtent = Math.max(...slideCandidates.map((extentCandidate: any) => extentCandidate.extent))
      slideState.screenSpacing = Math.min(
        1.8,
        Math.max(1.24, 1 + maxExitExtent + 0.24),
        Math.max(0.86, 2 * maxExitExtent + 0.12),
      )
    }
    for (const { r: candidateRecord, current: candidateFrame, corners: candidateCorners } of slideCandidates) {
      const recordOrderIndex = slideState.order.indexOf(candidateRecord.id)
      if (projections) {
        if (
          ((candidateRecord.independentDeparture =
            !candidateRecord.keep &&
            candidateRecord.wasVisible &&
            (recordOrderIndex - slideState.scrollTo) * (slideState.scrollTo - slideState.scrollFrom) > 0),
          candidateRecord.wasVisible)
        ) {
          const scrollCenterPoint = candidateRecord.scrollCenter.clone().applyMatrix4(candidateFrame)
          candidateFrame.elements[13] -=
            (recordOrderIndex - slideState.scrollFrom) *
            slideState.screenSpacing *
            projectedScaleAtZ(projections.from, scrollCenterPoint.z)
        }
        const entryOffsetFrom = recordOrderIndex - slideState.scrollFrom,
          entryClearanceMagnitude =
            !candidateRecord.wasVisible && Math.abs(entryOffsetFrom) <= 1
              ? Math.max(
                  0,
                  1 + (candidateRecord.scrollExitExtent || 0) - Math.abs(entryOffsetFrom) * slideState.screenSpacing,
                )
              : 0
        candidateRecord.entryClearance = Math.sign(entryOffsetFrom) * entryClearanceMagnitude
        if (
          ((candidateRecord.slideFrom = decomposeMatrix(candidateRecord.wasVisible ? candidateFrame : slideState.to)),
          (candidateRecord.slideTo = decomposeMatrix(
            candidateRecord.keep || !candidateRecord.wasVisible ? slideState.to : candidateFrame,
          )),
          !candidateRecord.keep)
        ) {
          const scaledSlideFrame = new three.Matrix4().compose(
              candidateRecord.slideTo.position,
              candidateRecord.slideTo.quaternion,
              candidateRecord.slideTo.scale,
            ),
            slideExitDepth = -candidateRecord.scrollCenter.clone().applyMatrix4(scaledSlideFrame).z,
            slideExitScale = projectedScaleAtZ(projections.to, -slideExitDepth),
            scaleRatio = slideExitScale / projectedScaleAtZ(candidateRecord.projectionTo, -slideExitDepth)
          scaledSlideFrame.premultiply(new three.Matrix4().makeScale(scaleRatio, scaleRatio, scaleRatio))
          scaledSlideFrame.elements[14] += slideExitDepth * (scaleRatio - 1)
          const exitAnchorIndex = candidateRecord.independentDeparture ? slideState.scrollFrom : slideState.scrollTo
          scaledSlideFrame.elements[13] +=
            (recordOrderIndex - exitAnchorIndex) * slideState.screenSpacing * slideExitScale
          const slideSign = Math.sign(recordOrderIndex - slideState.scrollTo),
            exitSpacingBuffer = candidateRecord.independentDeparture
              ? 0
              : Math.abs(slideState.scrollTo - slideState.scrollFrom) * slideState.screenSpacing * 0.1
          candidateRecord.scrollExitExtra = Math.max(
            0,
            ...candidateCorners.map((corner: any) => {
              const cornerInFrame = corner.clone().applyMatrix4(scaledSlideFrame)
              return (
                (1.14 * projectedScaleAtZ(projections.to, cornerInFrame.z) - slideSign * cornerInFrame.y) /
                  slideExitScale +
                exitSpacingBuffer
              )
            }),
          )
        }
      } else {
        candidateRecord.slideFrom = decomposeMatrix(
          candidateRecord.wasVisible
            ? candidateFrame
            : withVerticalOffset(slideState.to, (recordOrderIndex - slideState.scrollFrom) * slideState.spread),
        )
        candidateRecord.slideTo = decomposeMatrix(
          candidateRecord.keep
            ? slideState.to
            : candidateRecord.wasVisible
              ? withVerticalOffset(candidateFrame, (slideState.scrollFrom - slideState.scrollTo) * slideState.spread)
              : withVerticalOffset(slideState.to, (recordOrderIndex - slideState.scrollTo) * slideState.spread),
        )
      }
    }
  }
  function projectedScaleAtDepth(projectionSpec: any, depthValue: any) {
    return Math.max(
      0.001,
      (projectionSpec.height *
        (1 -
          projectionSpec.weight +
          (projectionSpec.weight * Math.max(0.001, depthValue)) / Math.max(0.001, projectionSpec.distance))) /
        2,
    )
  }
  function sampleTransition(progressRatio: any, cameraSpec: any = null, projectionParams: any = null) {
    if (!isTransitionActive) return
    if (activeRecords.some((staleEntry: any) => staleEntry.keep && staleEntry.node.parent !== getRootObject())) {
      finishTransition()
      return
    }
    const clampedProgress = Math.max(0, Math.min(1, progressRatio))
    if (!projectionParams && slideState?.projections) {
      const { from: projectionFrom, to: projectionTo } = slideState.projections
      projectionParams = Object.fromEntries(
        ['height', 'weight', 'distance'].map((projectionKey) => [
          projectionKey,
          projectionFrom[projectionKey] +
            (projectionTo[projectionKey] - projectionFrom[projectionKey]) * clampedProgress,
        ]),
      )
    }
    for (const sampledRecord of activeRecords) {
      if (
        (slideState &&
          ((sampledRecord.scrollPosition =
            slideState.scrollFrom + (slideState.scrollTo - slideState.scrollFrom) * clampedProgress),
          (sampledRecord.scrollSpacing = slideState.spread),
          (sampledRecord.scrollScreenSpacing = slideState.screenSpacing)),
        assemblyState && sampledRecord.assemblyScreen && cameraSpec && projectionParams)
      ) {
        const assemblyScreen = sampledRecord.assemblyScreen,
          screenPoint = assemblyScreen.start.clone().lerp(assemblyScreen.end, clampedProgress),
          screenScale = projectedScaleAtDepth(projectionParams, screenPoint.z),
          screenFrame = new three.Matrix4().compose(
            new three.Vector3(),
            new three.Quaternion().slerpQuaternions(
              assemblyScreen.from.quaternion,
              assemblyScreen.to.quaternion,
              clampedProgress,
            ),
            assemblyScreen.from.scale.clone().lerp(assemblyScreen.to.scale, clampedProgress),
          ),
          pivotPoint = assemblyScreen.pivot.clone().applyMatrix4(screenFrame)
        screenFrame.setPosition(
          new three.Vector3(screenPoint.x * screenScale, screenPoint.y * screenScale, -screenPoint.z).sub(pivotPoint),
        )
        computeCameraFrame(cameraSpec)
          .multiply(screenFrame)
          .decompose(sampledRecord.node.position, sampledRecord.node.quaternion, sampledRecord.node.scale)
      } else {
        if (assemblyState && sampledRecord.assemblyRelative) {
          const assemblyRelative = sampledRecord.assemblyRelative,
            assemblyEase = 1 - (1 - clampedProgress) * (1 - clampedProgress),
            relativeFrame = new three.Matrix4().compose(
              new three.Vector3(
                assemblyRelative.position.x * (1 - assemblyEase),
                assemblyRelative.position.y * (1 - clampedProgress),
                assemblyRelative.position.z * (1 - assemblyEase),
              ),
              new three.Quaternion().slerpQuaternions(
                assemblyRelative.quaternion,
                new three.Quaternion(),
                assemblyEase,
              ),
              new three.Vector3().lerpVectors(assemblyRelative.scale, new three.Vector3(1, 1, 1), assemblyEase),
            )
          new three.Matrix4()
            .compose(
              assemblyState.position.clone().multiplyScalar(1 - clampedProgress),
              new three.Quaternion().slerpQuaternions(
                assemblyState.quaternion,
                new three.Quaternion(),
                clampedProgress,
              ),
              new three.Vector3().lerpVectors(assemblyState.scale, new three.Vector3(1, 1, 1), clampedProgress),
            )
            .multiply(relativeFrame)
            .decompose(sampledRecord.node.position, sampledRecord.node.quaternion, sampledRecord.node.scale)
        } else {
          if (exitState && !sampledRecord.keep && sampledRecord.exitFrom && cameraSpec) {
            const exitEase = clampedProgress * clampedProgress,
              exitFrame = new three.Matrix4().compose(
                new three.Vector3().lerpVectors(
                  sampledRecord.exitFrom.position,
                  sampledRecord.exitTo.position,
                  exitEase,
                ),
                sampledRecord.exitFrom.quaternion,
                sampledRecord.exitFrom.scale,
              )
            computeCameraFrame(cameraSpec)
              .multiply(exitFrame)
              .decompose(sampledRecord.node.position, sampledRecord.node.quaternion, sampledRecord.node.scale)
          } else {
            if (slideState?.from && cameraSpec) {
              const slideFrame = new three.Matrix4().compose(
                new three.Vector3().lerpVectors(
                  sampledRecord.slideFrom.position,
                  sampledRecord.slideTo.position,
                  clampedProgress,
                ),
                new three.Quaternion().slerpQuaternions(
                  sampledRecord.slideFrom.quaternion,
                  sampledRecord.slideTo.quaternion,
                  clampedProgress,
                ),
                new three.Vector3().lerpVectors(
                  sampledRecord.slideFrom.scale,
                  sampledRecord.slideTo.scale,
                  clampedProgress,
                ),
              )
              if (slideState.projected && projectionParams) {
                const slideDepth = -sampledRecord.scrollCenter.clone().applyMatrix4(slideFrame).z,
                  slideScale =
                    (projectionParams.height *
                      (1 -
                        projectionParams.weight +
                        (projectionParams.weight * Math.max(0.001, slideDepth)) /
                          Math.max(0.001, projectionParams.distance))) /
                    2,
                  projectionAtRecord = Object.fromEntries(
                    ['height', 'weight', 'distance'].map((projectionField) => [
                      projectionField,
                      sampledRecord.projectionFrom[projectionField] +
                        (sampledRecord.projectionTo[projectionField] - sampledRecord.projectionFrom[projectionField]) *
                          clampedProgress,
                    ]),
                  ),
                  recordScale =
                    (projectionAtRecord.height *
                      (1 -
                        projectionAtRecord.weight +
                        (projectionAtRecord.weight * Math.max(0.001, slideDepth)) /
                          Math.max(0.001, projectionAtRecord.distance))) /
                    2,
                  scaleCorrection = slideScale / Math.max(0.001, recordScale)
                slideFrame.premultiply(new three.Matrix4().makeScale(scaleCorrection, scaleCorrection, scaleCorrection))
                slideFrame.elements[14] += slideDepth * (scaleCorrection - 1)
                const scrollPositionAnchor = sampledRecord.independentDeparture
                  ? slideState.scrollFrom
                  : sampledRecord.scrollPosition
                if (
                  ((sampledRecord.scrollOffset =
                    (slideState.order.indexOf(sampledRecord.id) - scrollPositionAnchor) *
                    slideState.screenSpacing *
                    slideScale),
                  (slideFrame.elements[13] += sampledRecord.scrollOffset),
                  (() => {
                    const entryFade = Math.max(0, 1 - clampedProgress / 0.4)
                    slideFrame.elements[13] += (sampledRecord.entryClearance || 0) * slideScale * entryFade * entryFade
                  })(),
                  !sampledRecord.keep)
                ) {
                  const exitDirection = Math.sign(slideState.order.indexOf(sampledRecord.id) - slideState.scrollTo),
                    exitExtra =
                      sampledRecord.scrollExitExtra ??
                      Math.max(
                        0,
                        1.14 +
                          (sampledRecord.scrollExitExtent || 0) -
                          Math.abs(slideState.order.indexOf(sampledRecord.id) - slideState.scrollTo) *
                            slideState.screenSpacing,
                      ),
                    exitFade = Math.max(
                      0,
                      Math.min(
                        1,
                        sampledRecord.independentDeparture ? clampedProgress / 0.88 : (clampedProgress - 0.65) / 0.23,
                      ),
                    )
                  slideFrame.elements[13] +=
                    exitDirection * exitExtra * slideScale * exitFade * exitFade * (3 - 2 * exitFade)
                }
              }
              computeCameraFrame(cameraSpec)
                .multiply(slideFrame)
                .decompose(sampledRecord.node.position, sampledRecord.node.quaternion, sampledRecord.node.scale)
            } else {
              const easedProgress = sampledRecord.departureEase ? clampedProgress * clampedProgress : clampedProgress
              sampledRecord.node.position.lerpVectors(
                sampledRecord.from.position,
                sampledRecord.to.position,
                easedProgress,
              )
              sampledRecord.node.quaternion.slerpQuaternions(
                sampledRecord.from.quaternion,
                sampledRecord.to.quaternion,
                easedProgress,
              )
              sampledRecord.node.scale.lerpVectors(sampledRecord.from.scale, sampledRecord.to.scale, easedProgress)
            }
          }
        }
      }
      sampledRecord.node.updateMatrixWorld(true)
      sampledRecord.groundAlpha =
        sampledRecord.groundFrom + (sampledRecord.groundTo - sampledRecord.groundFrom) * clampedProgress
      for (const recordGroundEntry of sampledRecord.ground)
        recordGroundEntry.materials.forEach((groundMaterial: any, materialIndex: any) => {
          groundMaterial.opacity =
            recordGroundEntry.opacity[materialIndex] * (recordGroundEntry.followsFloor ? 1 : sampledRecord.groundAlpha)
        })
    }
    onInvalidate(false)
    clampedProgress === 1 && finishTransition()
  }
  return {
    capture: captureFloors,
    take: takeRecords,
    reuse: reuseRecord,
    begin: beginTransition,
    sample: sampleTransition,
    setSlideCameras: prepareSlideCameras,
    finish: finishTransition,
    get active() {
      return isTransitionActive
    },
    get records() {
      return activeRecords
    },
  }
}

/**
 * 楼层根节点分帧准备器（对应上游 `studio-floor-travel.js` 的 `prepareFloorRoots`）：
 * 把创建楼层根节点与生成器步骤切到多个消息循环/动画帧中执行，避免首次加载或切层时
 * 一次性阻塞首帧。全部完成后 resolve `{ commit }`，由调用方显式提交；中途取消 resolve `false`。
 */
export function prepareFloorRoots({
  signal,
  current,
  missing,
  create,
  steps,
  release,
  ready,
  publish,
  clock = performance,
  frames = window,
  channel = new MessageChannel(),
}: {
  signal: AbortSignal
  current: () => boolean
  missing: () => string[]
  create: (floorId: string) => any
  steps: (record: any, isStillCurrent: () => boolean) => Iterator<any> | Generator<any>
  release: (record: any) => void
  ready: (record: any) => boolean
  publish: (records: Map<string, any>, stepCount?: number) => void
  clock?: { now: () => number }
  frames?: {
    requestAnimationFrame: (callback: () => void) => number
    cancelAnimationFrame: (handle: number) => void
  }
  channel?: MessageChannel
}): Promise<false | { commit: (stepCount?: number) => boolean | void }> {
  const records = new Map<string, any>()
  let frameHandle: number | null = null,
    stepsIterator: Iterator<any> | null = null,
    pendingRecord: any = null,
    isFinished = false

  return new Promise((resolve, reject) => {
    function dropRecord(record: any) {
      records.delete(record.id)
      release(record)
    }
    function stop() {
      if (isFinished) return
      isFinished = true
      signal.removeEventListener('abort', stop)
      frameHandle !== null && frames.cancelAnimationFrame(frameHandle)
      channel.port1.close()
      channel.port2.close()
      try {
        stepsIterator?.return?.()
      } finally {
        for (const record of records.values()) dropRecord(record)
        resolve(false)
      }
    }
    const isStillCurrent = () => !isFinished && !signal.aborted && current()
    function findNextMissing(): string | undefined {
      const missingIds = missing()
      for (const existing of records.values()) {
        if (!missingIds.includes(existing.id) || !ready(existing)) dropRecord(existing)
      }
      return missingIds.find((floorId) => !records.has(floorId))
    }
    function commit(stepCount?: number) {
      try {
        return !isStillCurrent() || findNextMissing() !== undefined ? false : (publish(records, stepCount), true)
      } finally {
        stop()
      }
    }
    function pump() {
      if (!isStillCurrent()) return stop()
      const startedAt = clock.now()
      let iterations = 0,
        allDone = false
      try {
        do {
          if (!stepsIterator) {
            const nextId = findNextMissing()
            if (nextId === undefined) {
              allDone = true
              break
            }
            pendingRecord = create(nextId)
            records.set(nextId, pendingRecord)
            stepsIterator = steps(pendingRecord, isStillCurrent) as Iterator<any>
          }
          if (stepsIterator!.next().done) stepsIterator = null
          if (!isStillCurrent()) return stop()
        } while (++iterations < 24 && clock.now() - startedAt < 3.2)
        if (allDone) resolve({ commit })
        else channel.port2.postMessage(0)
      } catch (error) {
        reject(error)
        stop()
      }
    }
    if (!isStillCurrent()) return stop()
    signal.addEventListener('abort', stop, { once: true })
    channel.port1.onmessage = pump
    frameHandle = frames.requestAnimationFrame(() => {
      frameHandle = null
      isStillCurrent() ? channel.port2.postMessage(0) : stop()
    })
  })
}
