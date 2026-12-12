/** DeepSeek (OpenAI-compatible; baseURL defaults to https://api.deepseek.com/v1) */
import { ChatOpenAI, OpenAICompatibleFields } from './openai'
import { PROVIDER_ENDPOINTS } from '../../../shared/provider/catalog'

export class ChatDeepSeek extends ChatOpenAI {
  constructor(fields: OpenAICompatibleFields) {
    super(fields)
  }

  protected get defaultBaseURL(): string {
    return PROVIDER_ENDPOINTS.deepseek
  }

  protected get apiKeyEnvNames(): string[] {
    return ['DEEPSEEK_API_KEY']
  }

  get provider(): string {
    return 'deepseek'
  }
}
