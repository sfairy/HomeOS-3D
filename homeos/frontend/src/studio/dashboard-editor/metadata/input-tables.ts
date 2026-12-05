/**
 * 本文件由 5 个同特征族模块合并而成（判据见 STRUCTURE-DECISIONS.md §7.3，簇清单见 §8.2）。
 *
 * 合并依据：这些文件的**调用方集合完全相同**，且文件名共享同一特征前缀，
 * 属于同一职责的多个切面，而不是「主题相近」。原文件：
 *   - navigation-input-tables.ts
 *   - date-weather-linechart-input-tables.ts
 *   - effect-preview-input-tables.ts
 *   - inspector-submit-tables.ts
 *   - export-splice-tables.ts
 */
import { airflowCanvasOffsetBounds as airflowCanvasOffsetBounds2 } from '../../panel-renderer/panel-renderer'
import type { queryEditorElements } from '../home/elements'

/* ===== 以下来自 navigation-input-tables.ts ===== */
/**
 * 导航检查器的「表单输入 → 属性」元数据表 —— 从 home.ts 单体切出。
 *
 * 纯查表数据（元素 → 属性名 / 数值范围 / 开关态），无闭包捕获、无 store：
 * 表单元素引用由宿主按 ctx 注入，取值与写回逻辑仍在 home.ts 的输入监听里。
 * 多声明语句已整条随切片搬出（`--whole-statement`），调用点零改写。
 */

type NavigationInputElementRefs = ReturnType<typeof queryEditorElements>

/**
 * 建表一次（与 `setupEventLogWallInspector` 等同一形态：表单元素引用按 ctx 注入）。
 * 正文逐字保留，只有「残留依赖显式化」这一处人工改动。
 */
export function createNavigationInputTables(ctx: NavigationInputElementRefs) {
  const {
    navigationFrameActiveOpacityElement,
    navigationFrameAngleElement,
    navigationFrameColorElement,
    navigationFrameIdleOpacityElement,
    navigationFrameVisibleElement,
    navigationFrameWidthElement,
    navigationGlowActiveSizeElement,
    navigationGlowActiveStrengthElement,
    navigationGlowAngleElement,
    navigationGlowColorElement,
    navigationGlowIdleSizeElement,
    navigationGlowIdleStrengthElement,
    navigationGlowVisibleElement,
    navigationIconActiveOpacityElement,
    navigationIconColorElement,
    navigationIconIdleOpacityElement,
    navigationIconLeftElement,
    navigationIconSizeElement,
    navigationIconTopElement,
    navigationIconVisibleElement,
    navigationMainColorElement,
    navigationMainSizeElement,
    navigationMainSpacingElement,
    navigationMainTextElement,
    navigationMainTextLeftElement,
    navigationMainTextTopElement,
    navigationMainVisibleElement,
    navigationMainWeightElement,
    navigationRadiusElement,
    navigationSecondaryColorElement,
    navigationSecondarySizeElement,
    navigationSecondarySpacingElement,
    navigationSecondaryTextElement,
    navigationSecondaryTextLeftElement,
    navigationSecondaryTextTopElement,
    navigationSecondaryVisibleElement,
    navigationSecondaryWeightElement,
    navigationTextActiveOpacityElement,
    navigationTextIdleOpacityElement,
  } = ctx
  const navigationColorPropertiesByElement = new Map([
      [navigationMainTextElement, 'mainText'],
      [navigationSecondaryTextElement, 'secondaryText'],
      [navigationMainColorElement, 'mainColor'],
      [navigationSecondaryColorElement, 'secondaryColor'],
      [navigationIconColorElement, 'iconColor'],
      [navigationFrameColorElement, 'frameColor'],
      [navigationGlowColorElement, 'glowColor'],
    ]),
    navigationPropertyConfigsByElement = new Map([
      [
        navigationMainSizeElement,
        {
          property: 'mainSize',
          minimum: 1,
          maximum: 500,
          divisor: 1,
        },
      ],
      [
        navigationSecondarySizeElement,
        {
          property: 'secondarySize',
          minimum: 1,
          maximum: 500,
          divisor: 1,
        },
      ],
      [
        navigationMainWeightElement,
        {
          property: 'mainWeight',
          minimum: 0,
          maximum: 3,
          divisor: 1,
        },
      ],
      [
        navigationSecondaryWeightElement,
        {
          property: 'secondaryWeight',
          minimum: 0,
          maximum: 3,
          divisor: 1,
        },
      ],
      [
        navigationMainSpacingElement,
        {
          property: 'mainSpacing',
          minimum: -20,
          maximum: 100,
          divisor: 1,
        },
      ],
      [
        navigationSecondarySpacingElement,
        {
          property: 'secondarySpacing',
          minimum: -20,
          maximum: 100,
          divisor: 1,
        },
      ],
      [
        navigationMainTextLeftElement,
        {
          property: 'mainTextLeft',
          minimum: -100,
          maximum: 200,
          divisor: 1,
        },
      ],
      [
        navigationMainTextTopElement,
        {
          property: 'mainTextTop',
          minimum: -100,
          maximum: 200,
          divisor: 1,
        },
      ],
      [
        navigationSecondaryTextLeftElement,
        {
          property: 'secondaryTextLeft',
          minimum: -100,
          maximum: 200,
          divisor: 1,
        },
      ],
      [
        navigationSecondaryTextTopElement,
        {
          property: 'secondaryTextTop',
          minimum: -100,
          maximum: 200,
          divisor: 1,
        },
      ],
      [
        navigationTextIdleOpacityElement,
        {
          property: 'textIdleOpacity',
          minimum: 0,
          maximum: 100,
          divisor: 100,
        },
      ],
      [
        navigationTextActiveOpacityElement,
        {
          property: 'textActiveOpacity',
          minimum: 0,
          maximum: 100,
          divisor: 100,
        },
      ],
      [
        navigationIconSizeElement,
        {
          property: 'iconSize',
          minimum: 1,
          maximum: 500,
          divisor: 1,
        },
      ],
      [
        navigationIconLeftElement,
        {
          property: 'iconLeft',
          minimum: -100,
          maximum: 200,
          divisor: 1,
        },
      ],
      [
        navigationIconTopElement,
        {
          property: 'iconTop',
          minimum: -100,
          maximum: 200,
          divisor: 1,
        },
      ],
      [
        navigationIconIdleOpacityElement,
        {
          property: 'iconIdleOpacity',
          minimum: 0,
          maximum: 100,
          divisor: 100,
        },
      ],
      [
        navigationIconActiveOpacityElement,
        {
          property: 'iconActiveOpacity',
          minimum: 0,
          maximum: 100,
          divisor: 100,
        },
      ],
      [
        navigationFrameWidthElement,
        {
          property: 'frameWidth',
          minimum: 0,
          maximum: 20,
          divisor: 1,
        },
      ],
      [
        navigationFrameIdleOpacityElement,
        {
          property: 'frameIdleOpacity',
          minimum: 0,
          maximum: 100,
          divisor: 100,
        },
      ],
      [
        navigationFrameActiveOpacityElement,
        {
          property: 'frameActiveOpacity',
          minimum: 0,
          maximum: 100,
          divisor: 100,
        },
      ],
      [
        navigationRadiusElement,
        {
          property: 'radius',
          minimum: 0,
          maximum: 50,
          divisor: 100,
        },
      ],
      [
        navigationFrameAngleElement,
        {
          property: 'frameAngle',
          minimum: 0,
          maximum: 360,
          divisor: 1,
        },
      ],
      [
        navigationGlowAngleElement,
        {
          property: 'glowAngle',
          minimum: 0,
          maximum: 360,
          divisor: 1,
        },
      ],
      [
        navigationGlowIdleStrengthElement,
        {
          property: 'glowIdleStrength',
          minimum: 0,
          maximum: 500,
          divisor: 100,
        },
      ],
      [
        navigationGlowIdleSizeElement,
        {
          property: 'glowIdleSize',
          minimum: 0,
          maximum: 300,
          divisor: 100,
        },
      ],
      [
        navigationGlowActiveStrengthElement,
        {
          property: 'glowActiveStrength',
          minimum: 0,
          maximum: 500,
          divisor: 100,
        },
      ],
      [
        navigationGlowActiveSizeElement,
        {
          property: 'glowActiveSize',
          minimum: 0,
          maximum: 300,
          divisor: 100,
        },
      ],
    ]),
    navigationToggleStateByElement = new Map([
      [navigationTextIdleOpacityElement, 'off'],
      [navigationIconIdleOpacityElement, 'off'],
      [navigationFrameIdleOpacityElement, 'off'],
      [navigationGlowIdleStrengthElement, 'off'],
      [navigationGlowIdleSizeElement, 'off'],
      [navigationTextActiveOpacityElement, 'on'],
      [navigationIconActiveOpacityElement, 'on'],
      [navigationFrameActiveOpacityElement, 'on'],
      [navigationGlowActiveStrengthElement, 'on'],
      [navigationGlowActiveSizeElement, 'on'],
    ])

  const navigationVisibilityPropertiesByButton = new Map([
    [navigationMainVisibleElement, 'mainTextVisible'],
    [navigationSecondaryVisibleElement, 'secondaryTextVisible'],
    [navigationIconVisibleElement, 'iconVisible'],
    [navigationFrameVisibleElement, 'frameVisible'],
    [navigationGlowVisibleElement, 'glowVisible'],
  ])

  return {
    navigationColorPropertiesByElement,
    navigationPropertyConfigsByElement,
    navigationToggleStateByElement,
    navigationVisibilityPropertiesByButton,
  }
}

/* ===== 以下来自 date-weather-linechart-input-tables.ts ===== */
/**
 * 时间 / 天气 / 折线检查器的「表单输入 → 属性」元数据表 —— 从 home.ts 单体切出。
 *
 * 纯查表数据（元素 → 属性名 / 数值范围 / 变换输入集合），无闭包捕获、无 store：
 * 表单元素引用由宿主按 ctx 注入，取值与写回逻辑仍在 home.ts 的输入监听里。
 * 多声明语句已整条随切片搬出（`--whole-statement`），调用点零改写。
 */

type DateTimeWeatherLineChartElementRefs = ReturnType<typeof queryEditorElements>

/**
 * 建表一次（与 `setupEventLogWallInspector` 等同一形态：表单元素引用按 ctx 注入）。
 * 正文逐字保留，只有「残留依赖显式化」这一处人工改动。
 */
export function createDateTimeWeatherLineChartInputTables(ctx: DateTimeWeatherLineChartElementRefs) {
  const {
    dateLeftElement,
    dateLineGapElement,
    dateLunarColorElement,
    dateLunarSizeElement,
    dateLunarSpacingElement,
    dateLunarWeightElement,
    dateOpacityElement,
    datePrimaryColorElement,
    datePrimarySizeElement,
    datePrimarySpacingElement,
    datePrimaryWeightElement,
    dateRotationElement,
    dateScaleElement,
    dateTopElement,
    lineChartCurveRadiusInputElement,
    lineChartHeightInputElement,
    lineChartHoursInputElement,
    lineChartLeftInputElement,
    lineChartRotationInputElement,
    lineChartScaleInputElement,
    lineChartStatePrecisionSelectElement,
    lineChartThresholdModeSelectElement,
    lineChartTopInputElement,
    lineChartUpdateIntervalInputElement,
    lineChartValueColorInputElement,
    lineChartValueOffsetXInputElement,
    lineChartValueOffsetYInputElement,
    lineChartValueScaleInputElement,
    lineChartWidthInputElement,
    weatherIconGapElement,
    weatherIconSizeElement,
    weatherLeftElement,
    weatherLineGapElement,
    weatherOpacityElement,
    weatherRotationElement,
    weatherScaleElement,
    weatherSecondaryColorElement,
    weatherSecondarySizeElement,
    weatherSecondarySpacingElement,
    weatherSecondaryWeightElement,
    weatherTemperatureColorElement,
    weatherTemperatureSizeElement,
    weatherTemperatureSpacingElement,
    weatherTemperatureWeightElement,
    weatherTopElement,
  } = ctx
  const dateColorPropertyByElement = new Map([
      [datePrimaryColorElement, 'primaryColor'],
      [dateLunarColorElement, 'lunarColor'],
    ]),
    datePropertyConfigsByElement = new Map([
      [
        datePrimarySizeElement,
        {
          property: 'primarySize',
          minimum: 12,
          maximum: 500,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        datePrimaryWeightElement,
        {
          property: 'primaryWeight',
          minimum: 0,
          maximum: 1,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        datePrimarySpacingElement,
        {
          property: 'primarySpacing',
          minimum: -20,
          maximum: 100,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        dateLunarSizeElement,
        {
          property: 'lunarSize',
          minimum: 10,
          maximum: 500,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        dateLunarWeightElement,
        {
          property: 'lunarWeight',
          minimum: 0,
          maximum: 1,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        dateLunarSpacingElement,
        {
          property: 'lunarSpacing',
          minimum: -20,
          maximum: 100,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        dateLineGapElement,
        {
          property: 'lineGap',
          minimum: 0,
          maximum: 200,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        dateOpacityElement,
        {
          property: 'opacity',
          minimum: 0,
          maximum: 100,
          divisor: 100,
          resizes: false,
        },
      ],
    ]),
    dateTransformInputSet = new Set([dateLeftElement, dateTopElement, dateScaleElement, dateRotationElement])

  const weatherColorPropertiesByElement = new Map([
      [weatherTemperatureColorElement, 'temperatureColor'],
      [weatherSecondaryColorElement, 'secondaryColor'],
    ]),
    weatherPropertyConfigsByElement = new Map([
      [
        weatherIconSizeElement,
        {
          property: 'iconSize',
          minimum: 12,
          maximum: 500,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        weatherIconGapElement,
        {
          property: 'iconGap',
          minimum: 0,
          maximum: 300,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        weatherTemperatureSizeElement,
        {
          property: 'temperatureSize',
          minimum: 12,
          maximum: 500,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        weatherTemperatureWeightElement,
        {
          property: 'temperatureWeight',
          minimum: 0,
          maximum: 1,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        weatherTemperatureSpacingElement,
        {
          property: 'temperatureSpacing',
          minimum: -20,
          maximum: 100,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        weatherSecondarySizeElement,
        {
          property: 'secondarySize',
          minimum: 10,
          maximum: 500,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        weatherSecondaryWeightElement,
        {
          property: 'secondaryWeight',
          minimum: 0,
          maximum: 1,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        weatherSecondarySpacingElement,
        {
          property: 'secondarySpacing',
          minimum: -20,
          maximum: 100,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        weatherLineGapElement,
        {
          property: 'lineGap',
          minimum: 0,
          maximum: 200,
          divisor: 1,
          resizes: true,
        },
      ],
      [
        weatherOpacityElement,
        {
          property: 'opacity',
          minimum: 0,
          maximum: 100,
          divisor: 100,
          resizes: false,
        },
      ],
    ]),
    weatherTransformInputSet = new Set([
      weatherLeftElement,
      weatherTopElement,
      weatherScaleElement,
      weatherRotationElement,
    ])

  const lineChartColorPropertiesByElement = new Map([
      [lineChartValueColorInputElement, 'valueColor'],
      [lineChartStatePrecisionSelectElement, 'statePrecision'],
      [lineChartThresholdModeSelectElement, 'thresholdMode'],
    ]),
    lineChartPropertyConfigsByElement = new Map([
      [
        lineChartValueScaleInputElement,
        {
          property: 'valueScale',
          minimum: 10,
          maximum: 500,
          divisor: 1,
        },
      ],
      [
        lineChartValueOffsetXInputElement,
        {
          property: 'valueOffsetX',
          minimum: -100,
          maximum: 100,
          divisor: 1,
        },
      ],
      [
        lineChartValueOffsetYInputElement,
        {
          property: 'valueOffsetY',
          minimum: -100,
          maximum: 100,
          divisor: 1,
        },
      ],
      [
        lineChartUpdateIntervalInputElement,
        {
          property: 'updateInterval',
          minimum: 30,
          maximum: 86400,
          divisor: 1,
        },
      ],
      [
        lineChartHoursInputElement,
        {
          property: 'hours',
          minimum: 1,
          maximum: 168,
          divisor: 1,
        },
      ],
      [
        lineChartCurveRadiusInputElement,
        {
          property: 'cornerRadius',
          minimum: 0,
          maximum: 50,
          divisor: 1,
        },
      ],
    ]),
    lineChartTransformInputSet = new Set([
      lineChartLeftInputElement,
      lineChartTopInputElement,
      lineChartWidthInputElement,
      lineChartHeightInputElement,
      lineChartScaleInputElement,
      lineChartRotationInputElement,
    ])

  return {
    dateColorPropertyByElement,
    datePropertyConfigsByElement,
    dateTransformInputSet,
    weatherColorPropertiesByElement,
    weatherPropertyConfigsByElement,
    weatherTransformInputSet,
    lineChartColorPropertiesByElement,
    lineChartPropertyConfigsByElement,
    lineChartTransformInputSet,
  }
}

/* ===== 以下来自 effect-preview-input-tables.ts ===== */
/**
 * 「预览态 / 效果可见性 / 图标预览」的「表单输入 → 元数据」表 —— 从 home.ts 单体切出。
 *
 * 与 `navigation-input-tables` / `date-weather-linechart-input-tables` 同族：纯查表数据
 * （元素 → 属性名 / 预览键），无闭包捕获、无 store。源文件里它们是**一条多声明语句**，
 * 故整条搬出（`--whole-statement`）；表单元素引用按 ctx 注入，调用点零改写。
 */

type EffectPreviewInputElementRefs = ReturnType<typeof queryEditorElements>

/**
 * 建表一次（与 `setupEventLogWallInspector` 等同一形态：表单元素引用按 ctx 注入）。
 * 正文逐字保留，只有「残留依赖显式化」这一处人工改动。
 */
export function createEffectPreviewInputTables(ctx: EffectPreviewInputElementRefs) {
  const {
    airConditionerAirflowAngleElement,
    airConditionerAirflowBlurElement,
    airConditionerAirflowCoolColorElement,
    airConditionerAirflowCurveElement,
    airConditionerAirflowDensityElement,
    airConditionerAirflowFadeElement,
    airConditionerAirflowHeatColorElement,
    airConditionerAirflowHeightElement,
    airConditionerAirflowIrregularityElement,
    airConditionerAirflowLengthElement,
    airConditionerAirflowOffsetXElement,
    airConditionerAirflowOffsetYElement,
    airConditionerAirflowOtherColorElement,
    airConditionerAirflowRotationElement,
    airConditionerAirflowScaleElement,
    airConditionerAirflowSpeedElement,
    airConditionerAirflowSpreadElement,
    airConditionerAirflowStrengthElement,
    airConditionerAirflowThicknessElement,
    airConditionerAirflowWidthElement,
    airConditionerBadgeColorElement,
    airConditionerBadgeOpacityElement,
    airConditionerBadgeSizeElement,
    airConditionerHeightElement,
    airConditionerIconLeftElement,
    airConditionerIconOffColorElement,
    airConditionerIconOnColorElement,
    airConditionerIconTopElement,
    airConditionerLeftElement,
    airConditionerMainColorElement,
    airConditionerMainLeftElement,
    airConditionerMainSizeElement,
    airConditionerMainSpacingElement,
    airConditionerMainTopElement,
    airConditionerMainWeightElement,
    airConditionerRotationElement,
    airConditionerScaleElement,
    airConditionerSecondaryColorElement,
    airConditionerSecondaryLeftElement,
    airConditionerSecondarySizeElement,
    airConditionerSecondarySpacingElement,
    airConditionerSecondaryTopElement,
    airConditionerSecondaryWeightElement,
    airConditionerSymbolSizeElement,
    airConditionerTopElement,
    airConditionerWidthElement,
    cameraFrameAngleElement,
    cameraFrameColorElement,
    cameraFrameOpacityElement,
    cameraFrameWidthElement,
    cameraHeightElement,
    cameraLeftElement,
    cameraRadiusElement,
    cameraRotationElement,
    cameraScaleElement,
    cameraTopElement,
    cameraWidthElement,
    deviceButtonBadgeColorElement,
    deviceButtonBadgeOpacityElement,
    deviceButtonBadgeSizeElement,
    deviceButtonIconOnColorElement,
    deviceButtonSymbolSizeElement,
    iconButtonCutCornerElement,
    iconButtonFrameAngleElement,
    iconButtonFrameOffOpacityElement,
    iconButtonFrameOnOpacityElement,
    iconButtonFrameWidthElement,
    iconButtonGlowAngleElement,
    iconButtonGlowColorElement,
    iconButtonGlowSizeElement,
    iconButtonGlowStrengthElement,
    iconButtonHeightElement,
    iconButtonIconColorElement,
    iconButtonIconLeftElement,
    iconButtonIconOffOpacityElement,
    iconButtonIconOnOpacityElement,
    iconButtonIconSizeElement,
    iconButtonIconTopElement,
    iconButtonLeftElement,
    iconButtonMainColorElement,
    iconButtonMainLeftElement,
    iconButtonMainOffOpacityElement,
    iconButtonMainOnOpacityElement,
    iconButtonMainSizeElement,
    iconButtonMainSpacingElement,
    iconButtonMainTopElement,
    iconButtonMainWeightElement,
    iconButtonOnFillColorElement,
    iconButtonOnFillFadeDurationElement,
    iconButtonOnFillStrengthElement,
    iconButtonRotationElement,
    iconButtonScaleElement,
    iconButtonSecondaryColorElement,
    iconButtonSecondaryLeftElement,
    iconButtonSecondaryOffOpacityElement,
    iconButtonSecondaryOnOpacityElement,
    iconButtonSecondarySizeElement,
    iconButtonSecondarySpacingElement,
    iconButtonSecondaryTopElement,
    iconButtonSecondaryWeightElement,
    iconButtonSoftLightAngleElement,
    iconButtonSoftLightColorElement,
    iconButtonSoftLightSizeElement,
    iconButtonSoftLightStrengthElement,
    iconButtonTopElement,
    iconButtonWidthElement,
    lightStatisticsCountActiveColorElement,
    lightStatisticsCountColorElement,
    lightStatisticsCountGapElement,
    lightStatisticsCountSizeElement,
    lightStatisticsCountSpacingElement,
    lightStatisticsCountWeightElement,
    lightStatisticsHeightElement,
    lightStatisticsIconActiveColorElement,
    lightStatisticsIconColorElement,
    lightStatisticsIconGapElement,
    lightStatisticsIconSizeElement,
    lightStatisticsLeftElement,
    lightStatisticsRotationElement,
    lightStatisticsScaleElement,
    lightStatisticsTitleColorElement,
    lightStatisticsTitleSizeElement,
    lightStatisticsTitleSpacingElement,
    lightStatisticsTitleWeightElement,
    lightStatisticsTopElement,
    lightStatisticsWidthElement,
    presenceHaloOpacityElement,
    presenceHaloRotationElement,
    presenceHaloScaleXElement,
    presenceHaloScaleYElement,
    presenceOrbitDurationElement,
    presencePersonOpacityElement,
    presencePersonRotationElement,
    presencePersonScaleElement,
    titleButtonFrameColorElement,
    titleButtonFrameOffsetXElement,
    titleButtonFrameOffsetYElement,
    titleButtonFrameSizeElement,
    titleButtonFrameSpacingElement,
    titleButtonFrameWidthElement,
    titleButtonHeightElement,
    titleButtonIconColorElement,
    titleButtonIconLeftElement,
    titleButtonIconSizeElement,
    titleButtonIconTopElement,
    titleButtonLeftElement,
    titleButtonMainColorElement,
    titleButtonMainLeftElement,
    titleButtonMainSizeElement,
    titleButtonMainSpacingElement,
    titleButtonMainTopElement,
    titleButtonMainWeightElement,
    titleButtonMarkerColorElement,
    titleButtonMarkerLeftElement,
    titleButtonMarkerSizeElement,
    titleButtonMarkerTopElement,
    titleButtonRotationElement,
    titleButtonScaleElement,
    titleButtonSecondaryColorElement,
    titleButtonSecondaryLeftElement,
    titleButtonSecondaryLineGapElement,
    titleButtonSecondarySizeElement,
    titleButtonSecondarySpacingElement,
    titleButtonSecondaryTopElement,
    titleButtonSecondaryWeightElement,
    titleButtonTopElement,
    titleButtonWidthElement,
    vacuumMapLeftElement,
    vacuumMapOpacityElement,
    vacuumMapRotationElement,
    vacuumMapScaleElement,
    vacuumMapTopElement,
  } = ctx

  const effectVisibleComponentById = new Map([
      [
        titleButtonMainColorElement,
        {
          property: 'mainColor',
        },
      ],
      [
        titleButtonSecondaryColorElement,
        {
          property: 'secondaryColor',
        },
      ],
      [
        titleButtonMainSizeElement,
        {
          property: 'mainSize',
          min: 8,
          max: 200,
        },
      ],
      [
        titleButtonSecondarySizeElement,
        {
          property: 'secondarySize',
          min: 6,
          max: 100,
        },
      ],
      [
        titleButtonMainWeightElement,
        {
          property: 'mainWeight',
          min: 0,
          max: 1,
        },
      ],
      [
        titleButtonSecondaryWeightElement,
        {
          property: 'secondaryWeight',
          min: 0,
          max: 1,
        },
      ],
      [
        titleButtonMainSpacingElement,
        {
          property: 'mainSpacing',
          min: -20,
          max: 100,
        },
      ],
      [
        titleButtonSecondarySpacingElement,
        {
          property: 'secondarySpacing',
          min: -20,
          max: 100,
        },
      ],
      [
        titleButtonSecondaryLineGapElement,
        {
          property: 'secondaryLineGap',
          min: 0,
          max: 100,
        },
      ],
      [
        titleButtonMainLeftElement,
        {
          property: 'mainTextLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        titleButtonMainTopElement,
        {
          property: 'mainTextTop',
          min: -100,
          max: 200,
        },
      ],
      [
        titleButtonSecondaryLeftElement,
        {
          property: 'secondaryTextLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        titleButtonSecondaryTopElement,
        {
          property: 'secondaryTextTop',
          min: -100,
          max: 200,
        },
      ],
      [
        titleButtonIconColorElement,
        {
          property: 'iconColor',
        },
      ],
      [
        titleButtonIconSizeElement,
        {
          property: 'iconSize',
          min: 1,
          max: 100,
        },
      ],
      [
        titleButtonIconLeftElement,
        {
          property: 'iconLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        titleButtonIconTopElement,
        {
          property: 'iconTop',
          min: -100,
          max: 200,
        },
      ],
      [
        titleButtonFrameColorElement,
        {
          property: 'frameColor',
        },
      ],
      [
        titleButtonFrameWidthElement,
        {
          property: 'frameWidth',
          min: 0,
          max: 12,
        },
      ],
      [
        titleButtonFrameSizeElement,
        {
          property: 'frameSize',
          min: 10,
          max: 300,
        },
      ],
      [
        titleButtonFrameSpacingElement,
        {
          property: 'frameSpacing',
          min: 0,
          max: 300,
        },
      ],
      [
        titleButtonFrameOffsetXElement,
        {
          property: 'frameOffsetX',
          min: -100,
          max: 100,
        },
      ],
      [
        titleButtonFrameOffsetYElement,
        {
          property: 'frameOffsetY',
          min: -100,
          max: 100,
        },
      ],
      [
        titleButtonMarkerColorElement,
        {
          property: 'markerColor',
        },
      ],
      [
        titleButtonMarkerSizeElement,
        {
          property: 'markerSize',
          min: 2,
          max: 60,
        },
      ],
      [
        titleButtonMarkerLeftElement,
        {
          property: 'markerLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        titleButtonMarkerTopElement,
        {
          property: 'markerTop',
          min: -100,
          max: 200,
        },
      ],
    ]),
    titleButtonLayoutFieldByInput = new Map([
      [titleButtonLeftElement, 'left'],
      [titleButtonTopElement, 'top'],
      [titleButtonWidthElement, 'width'],
      [titleButtonHeightElement, 'height'],
      [titleButtonScaleElement, 'scale'],
      [titleButtonRotationElement, 'rotation'],
    ]),
    previewStateByInputElementById = new Map([
      [
        lightStatisticsIconColorElement,
        {
          property: 'iconColor',
        },
      ],
      [
        lightStatisticsIconActiveColorElement,
        {
          property: 'iconActiveColor',
        },
      ],
      [
        lightStatisticsIconSizeElement,
        {
          property: 'iconSize',
          min: 8,
          max: 100,
        },
      ],
      [
        lightStatisticsTitleColorElement,
        {
          property: 'titleColor',
        },
      ],
      [
        lightStatisticsTitleSizeElement,
        {
          property: 'titleSize',
          min: 8,
          max: 100,
        },
      ],
      [
        lightStatisticsTitleWeightElement,
        {
          property: 'titleWeight',
          min: 0,
          max: 1,
        },
      ],
      [
        lightStatisticsTitleSpacingElement,
        {
          property: 'titleSpacing',
          min: -20,
          max: 100,
        },
      ],
      [
        lightStatisticsCountColorElement,
        {
          property: 'countColor',
        },
      ],
      [
        lightStatisticsCountActiveColorElement,
        {
          property: 'countActiveColor',
        },
      ],
      [
        lightStatisticsCountSizeElement,
        {
          property: 'countSize',
          min: 8,
          max: 140,
        },
      ],
      [
        lightStatisticsCountWeightElement,
        {
          property: 'countWeight',
          min: 0,
          max: 1,
        },
      ],
      [
        lightStatisticsCountSpacingElement,
        {
          property: 'countSpacing',
          min: -20,
          max: 100,
        },
      ],
      [
        lightStatisticsIconGapElement,
        {
          property: 'iconGap',
          min: 0,
          max: 40,
        },
      ],
      [
        lightStatisticsCountGapElement,
        {
          property: 'countGap',
          min: 0,
          max: 40,
        },
      ],
    ]),
    previewStateByInputElementByKey = new Map([
      [lightStatisticsLeftElement, 'left'],
      [lightStatisticsTopElement, 'top'],
      [lightStatisticsWidthElement, 'width'],
      [lightStatisticsHeightElement, 'height'],
      [lightStatisticsScaleElement, 'scale'],
      [lightStatisticsRotationElement, 'rotation'],
    ]),
    previewStateByInputElement = new Map<any, any>([
      [
        presenceHaloScaleXElement,
        {
          property: 'haloScaleX',
          min: 20,
          max: 300,
          divisor: 100,
        },
      ],
      [
        presenceHaloScaleYElement,
        {
          property: 'haloScaleY',
          min: 20,
          max: 300,
          divisor: 100,
        },
      ],
      [
        presenceHaloRotationElement,
        {
          property: 'haloRotation',
          min: -360,
          max: 360,
        },
      ],
      [
        presenceHaloOpacityElement,
        {
          property: 'haloOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        presencePersonScaleElement,
        {
          property: 'personScale',
          min: 20,
          max: 300,
          divisor: 100,
        },
      ],
      [
        presencePersonRotationElement,
        {
          property: 'personRotation',
          min: -360,
          max: 360,
        },
      ],
      [
        presencePersonOpacityElement,
        {
          property: 'personOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        presenceOrbitDurationElement,
        {
          property: 'orbitDuration',
          min: 2,
          max: 60,
        },
      ],
      [
        iconButtonIconColorElement,
        {
          property: 'iconColor',
        },
      ],
      [
        deviceButtonIconOnColorElement,
        {
          property: (syncIconButtonPreviewButtons: any) =>
            syncIconButtonPreviewButtons.type !== 'presence-sensor'
              ? 'iconOnColor'
              : syncIconButtonPreviewButtons.properties?.sensorKind === 'water-leak'
                ? 'waterLeakColor'
                : syncIconButtonPreviewButtons.properties?.sensorKind === 'smoke'
                  ? 'smokeColor'
                  : syncIconButtonPreviewButtons.properties?.sensorKind === 'natural-gas'
                    ? 'naturalGasColor'
                    : 'iconOnColor',
        },
      ],
      [
        deviceButtonBadgeColorElement,
        {
          property: 'badgeColor',
        },
      ],
      [
        deviceButtonBadgeOpacityElement,
        {
          property: 'badgeOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        deviceButtonSymbolSizeElement,
        {
          property: 'symbolSize',
          min: 1,
          max: 100,
        },
      ],
      [
        deviceButtonBadgeSizeElement,
        {
          property: 'badgeSize',
          min: 1,
          max: 100,
        },
      ],
      [
        iconButtonIconSizeElement,
        {
          property: 'iconSize',
          min: 1,
          max: 100,
        },
      ],
      [
        iconButtonIconOffOpacityElement,
        {
          property: 'iconOffOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        iconButtonIconOnOpacityElement,
        {
          property: 'iconOnOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        iconButtonIconLeftElement,
        {
          property: 'iconLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        iconButtonIconTopElement,
        {
          property: 'iconTop',
          min: -100,
          max: 200,
        },
      ],
      [
        iconButtonMainColorElement,
        {
          property: 'mainColor',
        },
      ],
      [
        iconButtonSecondaryColorElement,
        {
          property: 'secondaryColor',
        },
      ],
      [
        iconButtonMainOffOpacityElement,
        {
          property: 'mainOffOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        iconButtonMainOnOpacityElement,
        {
          property: 'mainOnOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        iconButtonSecondaryOffOpacityElement,
        {
          property: 'secondaryOffOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        iconButtonSecondaryOnOpacityElement,
        {
          property: 'secondaryOnOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        iconButtonMainSizeElement,
        {
          property: 'mainSize',
          min: 6,
          max: 120,
        },
      ],
      [
        iconButtonSecondarySizeElement,
        {
          property: 'secondarySize',
          min: 5,
          max: 80,
        },
      ],
      [
        iconButtonMainWeightElement,
        {
          property: 'mainWeight',
          min: 0,
          max: 1,
        },
      ],
      [
        iconButtonSecondaryWeightElement,
        {
          property: 'secondaryWeight',
          min: 0,
          max: 1,
        },
      ],
      [
        iconButtonMainSpacingElement,
        {
          property: 'mainSpacing',
          min: -20,
          max: 100,
        },
      ],
      [
        iconButtonSecondarySpacingElement,
        {
          property: 'secondarySpacing',
          min: -20,
          max: 100,
        },
      ],
      [
        iconButtonMainLeftElement,
        {
          property: 'mainTextLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        iconButtonMainTopElement,
        {
          property: 'mainTextTop',
          min: -100,
          max: 200,
        },
      ],
      [
        iconButtonSecondaryLeftElement,
        {
          property: 'secondaryTextLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        iconButtonSecondaryTopElement,
        {
          property: 'secondaryTextTop',
          min: -100,
          max: 200,
        },
      ],
      [
        iconButtonOnFillColorElement,
        {
          property: 'onFillColor',
        },
      ],
      [
        iconButtonOnFillStrengthElement,
        {
          property: 'onFillStrength',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        iconButtonOnFillFadeDurationElement,
        {
          property: 'onFillFadeDuration',
          min: 0,
          max: 3,
        },
      ],
      [
        iconButtonFrameWidthElement,
        {
          property: 'frameWidth',
          min: 0,
          max: 12,
        },
      ],
      [
        iconButtonFrameAngleElement,
        {
          property: 'frameAngle',
          min: 0,
          max: 360,
        },
      ],
      [
        iconButtonFrameOffOpacityElement,
        {
          property: 'frameOffOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        iconButtonFrameOnOpacityElement,
        {
          property: 'frameOnOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        iconButtonCutCornerElement,
        {
          property: 'cutCorner',
          min: 0,
          max: 50,
        },
      ],
      [
        iconButtonSoftLightColorElement,
        {
          property: 'softLightColor',
        },
      ],
      [
        iconButtonSoftLightStrengthElement,
        {
          property: 'softLightStrength',
          min: 0,
          max: 500,
          divisor: 100,
        },
      ],
      [
        iconButtonSoftLightSizeElement,
        {
          property: 'softLightSize',
          min: 0,
          max: 300,
          divisor: 100,
        },
      ],
      [
        iconButtonSoftLightAngleElement,
        {
          property: 'softLightAngle',
          min: 0,
          max: 360,
        },
      ],
      [
        iconButtonGlowColorElement,
        {
          property: 'glowColor',
        },
      ],
      [
        iconButtonGlowStrengthElement,
        {
          property: 'glowStrength',
          min: 0,
          max: 500,
          divisor: 100,
        },
      ],
      [
        iconButtonGlowSizeElement,
        {
          property: 'glowSize',
          min: 0,
          max: 300,
          divisor: 100,
        },
      ],
      [
        iconButtonGlowAngleElement,
        {
          property: 'glowAngle',
          min: 0,
          max: 360,
        },
      ],
    ]),
    effectVisibleComponentByIdByKey = new Map([
      [iconButtonLeftElement, 'left'],
      [iconButtonTopElement, 'top'],
      [iconButtonWidthElement, 'width'],
      [iconButtonHeightElement, 'height'],
      [iconButtonScaleElement, 'scale'],
      [iconButtonRotationElement, 'rotation'],
    ]),
    previewStateByInputElementByName = new Map<any, any>([
      [
        airConditionerIconOffColorElement,
        {
          property: 'iconOffColor',
        },
      ],
      [
        airConditionerIconOnColorElement,
        {
          property: 'iconOnColor',
        },
      ],
      [
        airConditionerBadgeColorElement,
        {
          property: 'badgeColor',
        },
      ],
      [
        airConditionerBadgeOpacityElement,
        {
          property: 'badgeOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        airConditionerSymbolSizeElement,
        {
          property: 'symbolSize',
          min: 1,
          max: 100,
        },
      ],
      [
        airConditionerBadgeSizeElement,
        {
          property: 'badgeSize',
          min: 1,
          max: 100,
        },
      ],
      [
        airConditionerIconLeftElement,
        {
          property: 'iconLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        airConditionerIconTopElement,
        {
          property: 'iconTop',
          min: -100,
          max: 200,
        },
      ],
      [
        airConditionerMainColorElement,
        {
          property: 'mainColor',
        },
      ],
      [
        airConditionerMainSizeElement,
        {
          property: 'mainSize',
          min: 6,
          max: 120,
        },
      ],
      [
        airConditionerMainWeightElement,
        {
          property: 'mainWeight',
          min: 0,
          max: 1,
        },
      ],
      [
        airConditionerMainSpacingElement,
        {
          property: 'mainSpacing',
          min: -20,
          max: 100,
        },
      ],
      [
        airConditionerMainLeftElement,
        {
          property: 'mainTextLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        airConditionerMainTopElement,
        {
          property: 'mainTextTop',
          min: -100,
          max: 200,
        },
      ],
      [
        airConditionerSecondaryColorElement,
        {
          property: 'secondaryColor',
        },
      ],
      [
        airConditionerSecondarySizeElement,
        {
          property: 'secondarySize',
          min: 5,
          max: 80,
        },
      ],
      [
        airConditionerSecondaryWeightElement,
        {
          property: 'secondaryWeight',
          min: 0,
          max: 1,
        },
      ],
      [
        airConditionerSecondarySpacingElement,
        {
          property: 'secondarySpacing',
          min: -20,
          max: 100,
        },
      ],
      [
        airConditionerSecondaryLeftElement,
        {
          property: 'secondaryTextLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        airConditionerSecondaryTopElement,
        {
          property: 'secondaryTextTop',
          min: -100,
          max: 200,
        },
      ],
      [
        airConditionerAirflowCoolColorElement,
        {
          property: 'airflowCoolColor',
        },
      ],
      [
        airConditionerAirflowHeatColorElement,
        {
          property: 'airflowHeatColor',
        },
      ],
      [
        airConditionerAirflowOtherColorElement,
        {
          property: 'airflowOtherColor',
        },
      ],
      [
        airConditionerAirflowAngleElement,
        {
          property: 'airflowAngle',
          min: -360,
          max: 360,
        },
      ],
      [
        airConditionerAirflowCurveElement,
        {
          property: 'airflowCurve',
          min: -200,
          max: 200,
        },
      ],
      [
        airConditionerAirflowLengthElement,
        {
          property: 'airflowLength',
          min: 10,
          max: 300,
        },
      ],
      [
        airConditionerAirflowFadeElement,
        {
          property: 'airflowFadePosition',
          min: 15,
          max: 100,
        },
      ],
      [
        airConditionerAirflowSpreadElement,
        {
          property: 'airflowSpread',
          min: 10,
          max: 300,
        },
      ],
      [
        airConditionerAirflowDensityElement,
        {
          property: 'airflowDensity',
          min: 20,
          max: 200,
        },
      ],
      [
        airConditionerAirflowIrregularityElement,
        {
          property: 'airflowIrregularity',
          min: 0,
          max: 200,
        },
      ],
      [
        airConditionerAirflowThicknessElement,
        {
          property: 'airflowThickness',
          min: 5,
          max: 300,
        },
      ],
      [
        airConditionerAirflowStrengthElement,
        {
          property: 'airflowStrength',
          min: 0,
          max: 500,
        },
      ],
      [
        airConditionerAirflowBlurElement,
        {
          property: 'airflowBlur',
          min: 0,
          max: 30,
        },
      ],
      [
        airConditionerAirflowSpeedElement,
        {
          property: 'airflowSpeed',
          min: 0.3,
          max: 12,
        },
      ],
      [
        airConditionerAirflowOffsetXElement,
        {
          property: 'airflowOffsetX',
          limits: (previewStateValue: any, previewButtonNode: any) => {
            const isButtonActive = airflowCanvasOffsetBounds2(previewStateValue, previewButtonNode.canvas)
            return {
              min: isButtonActive.minX,
              max: isButtonActive.maxX,
            }
          },
        },
      ],
      [
        airConditionerAirflowOffsetYElement,
        {
          property: 'airflowOffsetY',
          limits: (applyIconButtonPreviewState: any, previewComponentIdForIcon: any) => {
            const previewComponentIdForIconState = airflowCanvasOffsetBounds2(
              applyIconButtonPreviewState,
              previewComponentIdForIcon.canvas,
            )
            return {
              min: previewComponentIdForIconState.minY,
              max: previewComponentIdForIconState.maxY,
            }
          },
        },
      ],
      [
        airConditionerAirflowWidthElement,
        {
          property: 'airflowWidth',
          min: 1,
          max: 500,
        },
      ],
      [
        airConditionerAirflowHeightElement,
        {
          property: 'airflowHeight',
          min: 1,
          max: 500,
        },
      ],
      [
        airConditionerAirflowScaleElement,
        {
          property: 'airflowScale',
          min: 1,
          max: 500,
          divisor: 100,
        },
      ],
      [
        airConditionerAirflowRotationElement,
        {
          property: 'airflowRotation',
          min: -360,
          max: 360,
        },
      ],
    ]),
    previewComponentIdForIconById = new Map([
      [airConditionerLeftElement, 'left'],
      [airConditionerTopElement, 'top'],
      [airConditionerWidthElement, 'width'],
      [airConditionerHeightElement, 'height'],
      [airConditionerScaleElement, 'scale'],
      [airConditionerRotationElement, 'rotation'],
    ]),
    cameraFrameStyleByInput = new Map([
      [
        cameraFrameColorElement,
        {
          property: 'frameColor',
        },
      ],
      [
        cameraFrameWidthElement,
        {
          property: 'frameWidth',
          min: 0,
          max: 20,
        },
      ],
      [
        cameraRadiusElement,
        {
          property: 'radius',
          min: 0,
          max: 50,
          divisor: 100,
        },
      ],
      [
        cameraFrameAngleElement,
        {
          property: 'frameAngle',
          min: 0,
          max: 360,
        },
      ],
      [
        cameraFrameOpacityElement,
        {
          property: 'frameOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
    ]),
    previewModeForIconById = new Map([
      [
        vacuumMapOpacityElement,
        {
          property: 'opacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
    ]),
    vacuumMapLayoutFieldByInput = new Map([
      [vacuumMapLeftElement, 'left'],
      [vacuumMapTopElement, 'top'],
      [vacuumMapScaleElement, 'scale'],
      [vacuumMapRotationElement, 'rotation'],
    ]),
    previewModeForIconByIdByKey = new Map([
      [cameraLeftElement, 'left'],
      [cameraTopElement, 'top'],
      [cameraWidthElement, 'width'],
      [cameraHeightElement, 'height'],
      [cameraScaleElement, 'scale'],
      [cameraRotationElement, 'rotation'],
    ])

  return {
    effectVisibleComponentById,
    titleButtonLayoutFieldByInput,
    previewStateByInputElementById,
    previewStateByInputElementByKey,
    previewStateByInputElement,
    effectVisibleComponentByIdByKey,
    previewStateByInputElementByName,
    previewComponentIdForIconById,
    cameraFrameStyleByInput,
    previewModeForIconById,
    vacuumMapLayoutFieldByInput,
    previewModeForIconByIdByKey,
  }
}

/* ===== 以下来自 inspector-submit-tables.ts ===== */
/**
 * 「检查器表单 → 提交事件」映射表 —— 从 home.ts 单体切出。
 *
 * 纯查表数据（元素 → 提交事件名 / 属性配置），无闭包捕获、无 store。
 * 元素引用按 ctx 注入，调用点零改写。与 `*-input-tables` 同族。
 */

type InspectorSubmitElementRefs = ReturnType<typeof queryEditorElements>

/**
 * 建表一次（与 `setupEventLogWallInspector` 等同一形态：表单元素引用按 ctx 注入）。
 * 正文逐字保留，只有「残留依赖显式化」这一处人工改动。
 */
export function createInspectorSubmitTables(ctx: InspectorSubmitElementRefs) {
  const {
    airConditionerLabelElement,
    airConditionerMainTextElement,
    airConditionerSecondaryTextElement,
    cameraLabelElement,
    dateLabelElement,
    ibeLabelElement,
    iconButtonLabelElement,
    iconButtonMainTextElement,
    iconButtonSecondaryTextElement,
    imageLabelElement,
    lightStatisticsLabelElement,
    lightStatisticsTitleElement,
    lineChartLabelElement,
    navigationLabelElement,
    navigationMainTextElement,
    navigationSecondaryTextElement,
    panelFrameLabelTextInputElement,
    panelFrameMainTextInputElement,
    panelFrameSecondaryTextInputElement,
    timeLabelElement,
    titleButtonLabelElement,
    titleButtonMainTextElement,
    titleButtonSecondaryLine1Element,
    titleButtonSecondaryLine2Element,
    vacuumMapLabelElement,
    weatherLabelElement,
  } = ctx
  const airConditionerInspectorSubmitEventById = new Map([
      [
        imageLabelElement,
        {
          componentType: 'image',
          property: 'label',
          trim: true,
        },
      ],
      [
        ibeLabelElement,
        {
          componentType: 'icon-button-effect',
          property: 'label',
          trim: true,
        },
      ],
      [
        titleButtonLabelElement,
        {
          componentType: 'title-button',
          property: 'label',
          trim: true,
        },
      ],
      [
        titleButtonMainTextElement,
        {
          componentType: 'title-button',
          property: 'mainText',
          trim: false,
        },
      ],
      [
        titleButtonSecondaryLine1Element,
        {
          componentType: 'title-button',
          property: 'secondaryText',
          trim: false,
          getValue: () => titleButtonSecondaryLine1Element.value + '\n' + titleButtonSecondaryLine2Element.value,
        },
      ],
      [
        titleButtonSecondaryLine2Element,
        {
          componentType: 'title-button',
          property: 'secondaryText',
          trim: false,
          getValue: () => titleButtonSecondaryLine1Element.value + '\n' + titleButtonSecondaryLine2Element.value,
        },
      ],
      [
        lightStatisticsLabelElement,
        {
          componentType: 'light-statistics',
          property: 'label',
          trim: true,
        },
      ],
      [
        lightStatisticsTitleElement,
        {
          componentType: 'light-statistics',
          property: 'title',
          trim: false,
        },
      ],
      [
        iconButtonLabelElement,
        {
          componentType: 'icon-button',
          componentTypes: ['icon-button', 'device-button', 'presence-sensor'],
          property: 'label',
          trim: true,
        },
      ],
      [
        iconButtonMainTextElement,
        {
          componentType: 'icon-button',
          componentTypes: ['icon-button', 'device-button', 'presence-sensor'],
          property: 'mainText',
          trim: false,
        },
      ],
      [
        iconButtonSecondaryTextElement,
        {
          componentType: 'icon-button',
          componentTypes: ['icon-button', 'device-button', 'presence-sensor'],
          property: 'secondaryText',
          trim: false,
        },
      ],
      [
        vacuumMapLabelElement,
        {
          componentType: 'vacuum-map',
          property: 'label',
          trim: true,
        },
      ],
      [
        cameraLabelElement,
        {
          componentType: 'camera',
          property: 'label',
          trim: true,
        },
      ],
      [
        airConditionerLabelElement,
        {
          componentType: 'air-conditioner',
          property: 'label',
          trim: true,
        },
      ],
      [
        airConditionerMainTextElement,
        {
          componentType: 'air-conditioner',
          property: 'mainText',
          trim: false,
        },
      ],
      [
        airConditionerSecondaryTextElement,
        {
          componentType: 'air-conditioner',
          property: 'secondaryText',
          trim: false,
        },
      ],
      [
        timeLabelElement,
        {
          componentType: 'time',
          property: 'label',
          trim: true,
        },
      ],
      [
        dateLabelElement,
        {
          componentType: 'date',
          property: 'label',
          trim: true,
        },
      ],
      [
        weatherLabelElement,
        {
          componentType: 'weather',
          property: 'label',
          trim: true,
        },
      ],
      [
        lineChartLabelElement,
        {
          componentType: 'line-chart',
          property: 'label',
          trim: true,
        },
      ],
      [
        panelFrameLabelTextInputElement,
        {
          componentType: 'panel-frame',
          property: 'label',
          trim: true,
        },
      ],
      [
        panelFrameMainTextInputElement,
        {
          componentType: 'panel-frame',
          property: 'mainText',
          trim: false,
        },
      ],
      [
        panelFrameSecondaryTextInputElement,
        {
          componentType: 'panel-frame',
          property: 'secondaryText',
          trim: false,
        },
      ],
      [
        navigationLabelElement,
        {
          componentType: 'navigation-button',
          componentTypes: ['navigation-button', 'scene-mode'],
          property: 'label',
          trim: true,
        },
      ],
      [
        navigationMainTextElement,
        {
          componentType: 'navigation-button',
          componentTypes: ['navigation-button', 'scene-mode'],
          property: 'mainText',
          trim: false,
        },
      ],
      [
        navigationSecondaryTextElement,
        {
          componentType: 'navigation-button',
          componentTypes: ['navigation-button', 'scene-mode'],
          property: 'secondaryText',
          trim: false,
        },
      ],
    ]),
    onTimeInspectorFormSubmitById = new WeakMap()

  return {
    airConditionerInspectorSubmitEventById,
    onTimeInspectorFormSubmitById,
  }
}

/* ===== 以下来自 export-splice-tables.ts ===== */
/**
 * 「导出面板 → 属性 / 拼接错误」映射表 —— 从 home.ts 单体切出。
 *
 * 纯查表数据（元素 → 属性名 / 数值范围），无闭包捕获、无 store。
 * 元素引用按 ctx 注入，调用点零改写。
 */

type ExportSpliceElementRefs = ReturnType<typeof queryEditorElements>

/**
 * 建表一次（与 `setupEventLogWallInspector` 等同一形态：表单元素引用按 ctx 注入）。
 * 正文逐字保留，只有「残留依赖显式化」这一处人工改动。
 */
export function createExportSpliceTables(ctx: ExportSpliceElementRefs) {
  const {
    ibeBrightnessRealtimeElement,
    ibeButtonOffColorElement,
    ibeButtonOnColorElement,
    ibeButtonOpacityElement,
    ibeColorTemperatureRealtimeElement,
    ibeEffectFadeDurationElement,
    ibeEffectLeftElement,
    ibeEffectOpacityElement,
    ibeEffectRotationElement,
    ibeEffectScaleElement,
    ibeEffectTopElement,
    ibeFrameColorElement,
    ibeFrameOpacityElement,
    ibeFrameWidthElement,
    ibeGlowColorElement,
    ibeGlowOffStrengthElement,
    ibeGlowOnStrengthElement,
    ibeHeightElement,
    ibeIconOffColorElement,
    ibeIconOnColorElement,
    ibeIconSizeElement,
    ibeLeftElement,
    ibeRadiusElement,
    ibeRotationElement,
    ibeScaleElement,
    ibeTopElement,
    ibeWidthElement,
  } = ctx
  const exportSpliceErrorById = new Map([
      [
        ibeColorTemperatureRealtimeElement,
        {
          property: 'effectColorTemperatureRealtime',
          type: 'boolean',
        },
      ],
      [
        ibeBrightnessRealtimeElement,
        {
          property: 'effectBrightnessRealtime',
          type: 'boolean',
        },
      ],
      [
        ibeIconOffColorElement,
        {
          property: 'iconOffColor',
        },
      ],
      [
        ibeIconOnColorElement,
        {
          property: 'iconOnColor',
        },
      ],
      [
        ibeIconSizeElement,
        {
          property: 'iconSize',
          min: 1,
          max: 100,
        },
      ],
      [
        ibeButtonOffColorElement,
        {
          property: 'buttonOffColor',
        },
      ],
      [
        ibeButtonOnColorElement,
        {
          property: 'buttonOnColor',
        },
      ],
      [
        ibeButtonOpacityElement,
        {
          property: 'buttonOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        ibeFrameColorElement,
        {
          property: 'frameColor',
        },
      ],
      [
        ibeFrameWidthElement,
        {
          property: 'frameWidth',
          min: 0,
          max: 20,
        },
      ],
      [
        ibeFrameOpacityElement,
        {
          property: 'frameOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        ibeRadiusElement,
        {
          property: 'radius',
          min: 0,
          max: 50,
        },
      ],
      [
        ibeGlowColorElement,
        {
          property: 'glowColor',
        },
      ],
      [
        ibeGlowOffStrengthElement,
        {
          property: 'glowOffStrength',
          min: 0,
          max: 300,
          divisor: 100,
        },
      ],
      [
        ibeGlowOnStrengthElement,
        {
          property: 'glowOnStrength',
          min: 0,
          max: 300,
          divisor: 100,
        },
      ],
      [
        ibeEffectOpacityElement,
        {
          property: 'effectOpacity',
          min: 0,
          max: 100,
          divisor: 100,
        },
      ],
      [
        ibeEffectFadeDurationElement,
        {
          property: 'effectFadeDuration',
          min: 0,
          max: 3,
        },
      ],
      [
        ibeEffectLeftElement,
        {
          property: 'effectLeft',
          min: -100,
          max: 200,
        },
      ],
      [
        ibeEffectTopElement,
        {
          property: 'effectTop',
          min: -100,
          max: 200,
        },
      ],
      [
        ibeEffectScaleElement,
        {
          property: 'effectScale',
          min: 1,
          max: 500,
          divisor: 100,
        },
      ],
      [
        ibeEffectRotationElement,
        {
          property: 'effectRotation',
          min: -360,
          max: 360,
        },
      ],
    ]),
    iconEffectStateByInput = new Map([
      [ibeIconOffColorElement, 'off'],
      [ibeButtonOffColorElement, 'off'],
      [ibeGlowOffStrengthElement, 'off'],
      [ibeIconOnColorElement, 'on'],
      [ibeButtonOnColorElement, 'on'],
      [ibeGlowOnStrengthElement, 'on'],
    ]),
    exportSpliceErrorSet = new Set([
      ibeLeftElement,
      ibeTopElement,
      ibeWidthElement,
      ibeHeightElement,
      ibeScaleElement,
      ibeRotationElement,
    ])

  return {
    exportSpliceErrorById,
    iconEffectStateByInput,
    exportSpliceErrorSet,
  }
}
