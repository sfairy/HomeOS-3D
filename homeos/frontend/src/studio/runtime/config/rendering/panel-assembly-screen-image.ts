/** 面板总装切片：设备屏幕自定义图片分区（电脑开机屏幕 / 电视自定义图片，上传 + 预览 + 删除）。 */

import {
  USER_IMAGE_ACCEPT,
  fetchUserImageJson,
  imageUploadError,
  isUserImageFile,
  uploadUserImage,
} from '@/studio/shared/user-image-upload'

/** 追加一个「设备屏幕图片」分区：上传 / 替换 / 删除自定义图片并即时预览。返回追加的分区容器。 */
export function appendDeviceScreenImageSection(
  context: {
    editorHost: any
    vector: any
    createConfigSection: (sectionTitle: any, sectionOptions?: { collapsible?: boolean; hideTitle?: boolean }) => any
    refreshEditorPreview: (markChanged?: boolean) => any
    currentContainer: HTMLElement
  },
  sectionTitle: string,
  imageAlt: string,
  uploadAriaLabel: string,
  emptyStatusText: string,
  noteText: string,
): HTMLElement {
  const editorHost = context.editorHost,
    vector = context.vector,
    createConfigSection = context.createConfigSection,
    refreshEditorPreview = context.refreshEditorPreview
  const posterAssetSection = createConfigSection(sectionTitle),
    posterAssetStatusElement = editorHost.createElement('p', 'i3d-note', emptyStatusText),
    posterAssetUploadInput = editorHost.createElement('input')
  posterAssetUploadInput.type = 'file'
  posterAssetUploadInput.accept = USER_IMAGE_ACCEPT
  posterAssetUploadInput.hidden = true
  posterAssetUploadInput.setAttribute('aria-label', uploadAriaLabel)
  let isPosterUploading = false
  const currentScreenAssetId = () => {
      const assetId = vector.screenImage?.assetId
      return typeof assetId == 'string' && /^user:[0-9a-f]{32}$/i.test(assetId.trim())
        ? assetId.trim().toLowerCase()
        : ''
    },
    refreshPosterAssetUi = () => {
      const hasPoster = !!currentScreenAssetId()
      posterAssetStatusElement.textContent = isPosterUploading
        ? '上传中…'
        : hasPoster
          ? emptyStatusText + '（已设置）'
          : emptyStatusText
    },
    uploadPosterAsset = async (selectedFile: any) => {
      if (!selectedFile || isPosterUploading) return
      isPosterUploading = true
      refreshPosterAssetUi()
      try {
        if (!isUserImageFile(selectedFile)) throw new Error('仅支持 PNG、JPG、WebP、SVG 等图片格式。')
        vector.screenImage = {
          assetId: await uploadUserImage(selectedFile, {
            request: fetchUserImageJson,
          }),
        }
        refreshEditorPreview()
      } catch (uploadError: any) {
        posterAssetStatusElement.textContent = imageUploadError(uploadError)
        isPosterUploading = false
        return
      }
      isPosterUploading = false
      refreshPosterAssetUi()
      rebuildPosterActions()
    }
  const posterActionsRow = editorHost.createElement('div', 'i3d-focus-actions'),
    posterPreviewElement = editorHost.createElement('img')
  posterPreviewElement.alt = imageAlt
  Object.assign(posterPreviewElement.style, {
    width: '100%',
    maxHeight: '150px',
    objectFit: 'contain',
  })
  const rebuildPosterActions = () => {
    posterActionsRow.replaceChildren()
    const screenAssetId = currentScreenAssetId()
    const hasPoster = !!screenAssetId
    const posterId = screenAssetId.slice(5)
    posterPreviewElement.src = hasPoster ? '/api/v1/assets/user/' + posterId : ''
    const uploadButton = editorHost.createButton(hasPoster ? '替换图片' : '上传图片', () => {
      if (!isPosterUploading) posterAssetUploadInput.click()
    })
    uploadButton.className = 'i3d-picker-button'
    uploadButton.disabled = isPosterUploading
    posterActionsRow.append(uploadButton)
    if (hasPoster) {
      posterActionsRow.before(posterPreviewElement)
      const deleteButton = editorHost.createButton('删除图片', async () => {
        if (isPosterUploading) return
        try {
          await fetch('/api/v1/assets/user/' + posterId, {
            method: 'DELETE',
            credentials: 'same-origin',
          })
        } catch {
          /* 网络副作用失败不影响本地状态：调用方会在下一轮刷新或用户重试时收敛 */
        }
        delete vector.screenImage
        refreshPosterAssetUi()
        rebuildPosterActions()
        refreshEditorPreview()
      })
      // 与面板里其它删除按钮同一套破坏性样式（淡红底 + 垃圾桶图标）。
      deleteButton.className = 'i3d-destructive'
      posterActionsRow.append(deleteButton)
    } else posterPreviewElement.remove()
  }
  refreshPosterAssetUi()
  rebuildPosterActions()
  posterAssetUploadInput.addEventListener('change', () => {
    const selectedPosterFile = posterAssetUploadInput.files?.[0]
    posterAssetUploadInput.value = ''
    uploadPosterAsset(selectedPosterFile)
  })
  posterAssetSection.append(
    posterAssetStatusElement,
    posterActionsRow,
    posterAssetUploadInput,
    editorHost.createElement('p', 'i3d-note', noteText),
  )
  context.currentContainer.append(posterAssetSection)
  return posterAssetSection
}
