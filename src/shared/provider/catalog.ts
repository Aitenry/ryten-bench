/**
 * Provider catalog and default endpoints, shared by the main process and the renderer.
 *
 * Why this file exists: the renderer preset table, the provider SDK classes, the fetch-models IPC
 * fallback and the embedding resolver each carried their own copy of the same URLs. They had
 * already drifted (Ollama was `127.0.0.1` in one layer and `localhost` in two others), so adding a
 * provider or changing a default required edits in four files and a manual cross-check.
 *
 * Keep labels here as English brand names; localized display names live in the renderer i18n
 * bundles (`ModelSettings.tsx` maps the few Chinese vendors by key). `baseURL` is the value the
 * settings form pre-fills; an empty string means "the provider needs an explicit endpoint".
 */

/** Default endpoint per provider id. Values are the canonical defaults used by every layer. */
export const PROVIDER_ENDPOINTS = {
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  ollama: 'http://localhost:11434',
  openrouter: 'https://openrouter.ai/api/v1',
  mistral: 'https://api.mistral.ai/v1',
  xai: 'https://api.x.ai/v1',
  anthropic: 'https://api.anthropic.com',
  'google-genai': 'https://generativelanguage.googleapis.com',
  'google-vertexai': '',
  'aws-bedrock': '',
  cloudflare: '',
  minimax: 'https://api.minimax.io/v1',
  moonshot: 'https://api.moonshot.cn/v1',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
  aliyun: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  qianfan: 'https://qianfan.baidubce.com/v2',
  volcengine: 'https://ark.cn-beijing.volces.com/api/v3',
  tencent: 'https://api.hunyuan.cloud.tencent.com/v1',
  siliconflow: 'https://api.siliconflow.cn/v1',
  groq: 'https://api.groq.com/openai/v1',
  perplexity: 'https://api.perplexity.ai',
  together: 'https://api.together.xyz/v1',
  lmstudio: 'http://localhost:1234/v1',
  custom: ''
} as const satisfies Record<string, string>

export type ProviderType = keyof typeof PROVIDER_ENDPOINTS

/** One entry of the "new model" provider dropdown. */
export interface ProviderPreset {
  readonly value: ProviderType
  readonly label: string
  readonly baseURL: string
}

const preset = (value: ProviderType, label: string): ProviderPreset => ({
  value,
  label,
  baseURL: PROVIDER_ENDPOINTS[value]
})

/** Provider dropdown order; mirrors the historical `ModelSettings` table. */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  preset('openai', 'OpenAI'),
  preset('deepseek', 'DeepSeek'),
  preset('ollama', 'Ollama'),
  preset('openrouter', 'OpenRouter'),
  preset('mistral', 'Mistral AI'),
  preset('xai', 'xAI (Grok)'),
  preset('anthropic', 'Anthropic'),
  preset('google-genai', 'Google Gemini'),
  preset('google-vertexai', 'Google Vertex AI'),
  preset('aws-bedrock', 'AWS Bedrock'),
  preset('cloudflare', 'Cloudflare Workers AI'),
  preset('minimax', 'MiniMax'),
  preset('moonshot', 'Moonshot Kimi'),
  preset('zhipu', 'Zhipu GLM'),
  preset('aliyun', 'Alibaba Cloud Bailian'),
  preset('qianfan', 'Baidu Qianfan'),
  preset('volcengine', 'Volcano Engine Ark'),
  preset('tencent', 'Tencent Hunyuan'),
  preset('siliconflow', 'SiliconFlow'),
  preset('groq', 'Groq'),
  preset('perplexity', 'Perplexity'),
  preset('together', 'Together AI'),
  preset('lmstudio', 'LM Studio'),
  preset('custom', 'Custom')
]

/** Preset lookup for the settings form. */
export function getProviderPreset(value: string): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((entry) => entry.value === value)
}

/** Default base URL for a provider id (empty string when the provider requires an explicit URL). */
export function providerDefaultBaseUrl(value: string): string {
  return PROVIDER_ENDPOINTS[value as ProviderType] ?? ''
}

/** Timeout for the "fetch models" requests made from the provider settings page. */
export const MODELS_FETCH_TIMEOUT_MS = 15_000
