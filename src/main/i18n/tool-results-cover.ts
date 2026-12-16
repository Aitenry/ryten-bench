import { getMainLanguage } from './index'

/** Result copy for cover-image input validation shared by the library AI tools. */
export const zhCNCoverToolTexts = {
  cover: {
    required:
      'cover 为必填项：请先自行生成一张 12:5 的封面图片（推荐 1200×500 的 SVG 源码，或提供图片 data URL / 本地图片路径），再调用创建操作。',
    empty: 'cover 不能为空；如需清除已有封面请传 null。',
    invalidFormat:
      'cover 格式无效：请传入 SVG 源码、图片 data URL（PNG/JPEG/WebP/GIF/SVG）或本地图片路径。',
    invalidSvg:
      'cover 的 SVG 无效：请提供完整的 <svg>…</svg> 标记，且不能包含 script、事件属性或 foreignObject。',
    invalidAspect:
      'cover 画面比例必须为 12:5（推荐 1200×500，宽高比 2.4:1），且所有内容需位于画布内；请按该尺寸重新生成封面。',
    fileNotFound: '无法读取封面图片文件：{{path}}。',
    unsupportedUrl:
      'cover 不支持网络图片 URL：请先生成或下载图片，再传入 SVG 源码、data URL 或本地文件路径。',
    tooLarge: '封面图片过大（最大 {{maxMb}} MB）。',
    attached: '封面图片已保存。',
    cleared: '封面图片已清除。',
    hasCover: '封面：已设置'
  }
}

export const enUSCoverToolTexts: typeof zhCNCoverToolTexts = {
  cover: {
    required:
      'cover is required: generate a 12:5 cover yourself first (a 1200×500 SVG you author is recommended, or provide an image data URL / local image file path), then call the create command.',
    empty: 'cover cannot be empty; pass null to clear an existing cover on update.',
    invalidFormat:
      'Invalid cover format: pass SVG markup, an image data URL (PNG/JPEG/WebP/GIF/SVG), or a local image file path.',
    invalidSvg:
      'Invalid cover SVG: provide a complete <svg>…</svg> without script tags, event attributes or foreignObject.',
    invalidAspect:
      'Cover aspect ratio must be 12:5 (use a 1200×500 canvas, 2.4:1) with all content inside the canvas; regenerate the cover at that size.',
    fileNotFound: 'Cannot read cover image file: {{path}}.',
    unsupportedUrl:
      'Remote image URLs are not supported for cover: generate or download the image first, then pass SVG markup, a data URL or a local file path.',
    tooLarge: 'Cover image is too large (maximum {{maxMb}} MB).',
    attached: 'Cover image saved.',
    cleared: 'Cover image cleared.',
    hasCover: 'Cover: set'
  }
}

export function getCoverToolTexts(): typeof zhCNCoverToolTexts {
  return getMainLanguage() === 'en-US' ? enUSCoverToolTexts : zhCNCoverToolTexts
}
