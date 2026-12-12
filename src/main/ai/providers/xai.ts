/** xAI (OpenAI-compatible; baseURL defaults to https://api.x.ai/v1) */
import { ChatOpenAI, OpenAICompatibleFields } from './openai'
import { PROVIDER_ENDPOINTS } from '../../../shared/provider/catalog'

export class ChatXAI extends ChatOpenAI {
  constructor(fields: OpenAICompatibleFields) {
    super(fields)
  }

  protected get defaultBaseURL(): string {
    return PROVIDER_ENDPOINTS.xai
  }

  protected get apiKeyEnvNames(): string[] {
    return ['XAI_API_KEY']
  }

  get provider(): string {
    return 'xai'
  }
}
