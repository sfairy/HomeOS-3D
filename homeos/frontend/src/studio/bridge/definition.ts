import { withPageAppearancePreset as withPageAppearancePreset } from './presets'
const INTERACTION3D_TYPE = 'interaction3d'
export const INTERACTION3D_LIGHTING_MODES = [
    ['region', '轻量柔光'],
    ['standard', '标准光影'],
  ],
  /** 光影模式归一：只有「标准光影 + 版本 2」才是新管线，其余一律回落轻量柔光。版本位是升级开关而不是装饰：组件都带 ``lightingMode: 'standard'`` 但没有``lightingModeVersion``，直接当标准光影会命中半新半旧的渲染分支。 */
  normalizeInteraction3dLightingMode = (lightingMode: any, lightingModeVersion?: unknown) =>
    lightingMode === 'standard' && lightingModeVersion === 2 ? 'standard' : 'region',
  BACKGROUND_THEMES = [
    ['grid', '经典网格'],
    ['dots', '微光星尘'],
  ],
  normalizeBackgroundTheme = (themeId: any) => (themeId === 'dots' || themeId === 'contours' ? 'dots' : 'grid'),
  interaction3dTemplate = {
    id: INTERACTION3D_TYPE,
    type: INTERACTION3D_TYPE,
    name: '3D 交互',
    description: '在实时 3D 户型中旋转、切楼层，点击模型控制设备。',
    scopes: ['page'],
    create({ id: componentId, instanceName: instanceName = '3D 交互', canvas: canvas }: any) {
      const canvasWidth = Number(canvas?.width || 2778),
        canvasHeight = Number(canvas?.height || 1940),
        componentWidth = canvasWidth * 0.56,
        componentHeight = canvasHeight * 0.56
      return {
        id: componentId,
        type: INTERACTION3D_TYPE,
        componentVersion: 1,
        position: {
          x: (canvasWidth - componentWidth) / 2,
          y: (canvasHeight - componentHeight) / 2,
          width: componentWidth,
          height: componentHeight,
          rotation: 0,
          zIndex: 1,
        },
        properties: {
          label: instanceName,
          instanceName: instanceName,
          layoutMode: 'fill',
          immersiveMode: false,
          immersiveScale: 110,
          viewGesturesEnabled: false,
          hideSidebarWhenZoomed: false,
          backgroundVisible: true,
          backgroundTheme: 'grid',
          sceneStyle: 'default',
          wallOpacity: null as any,
          backgroundMotion: true,
          renderScale: 0.8,
          // 对齐：默认轻量柔光（region）。默认标准光影会让「灯光配置 → 照射范围」入口整段隐藏（`panel-assembly` 只在 region 模式渲染该区块）。
          lightingMode: 'region',
          lightingModeVersion: 2,
          groundReflection: {
            mode: 'off',
            resolution: 512,
            strength: 0.18,
          },
          ...withPageAppearancePreset({}),
          popupOpacity: 74,
          interaction: {
            rotationMode: 'free',
            panEnabled: false,
            zoomEnabled: false,
          },
          behaviorScope: 'global',
          pageBehaviors: {} as Record<string, any>,
          autoRotate: {
            enabled: false,
            idleSeconds: 30,
            speed: 6,
            direction: 'clockwise',
          },
          idleExitFocus: {
            enabled: false,
            idleSeconds: 30,
          },
          idleHideIcons: {
            enabled: false,
            idleSeconds: 30,
          },
          hideIconsWhileRotating: false,
          lights: [] as any[],
          devices: {
            nas: [] as any[],
          },
          environment: {
            dimStrength: 70,
            airConditioners: [] as any[],
            airers: [] as any[],
            fans: [] as any[],
            exhaustFans: [] as any[],
            airPurifiers: [] as any[],
            waterHeaters: [] as any[],
            curtains: [] as any[],
            temperatureHumidity: [] as any[],
          },
        },
        bindings: {} as Record<string, any>,
        actions: {} as Record<string, any>,
        children: [] as any[],
        style: {
          scale: 1,
          visible: true,
        },
      }
    },
  }
