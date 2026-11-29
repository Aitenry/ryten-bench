import { AIMessage, type BaseMessage } from '../../ai/messages'
import { jsonSchemaOf, type StructuredToolInterface } from '../../ai/tools'
import type { ContextCharsView } from '../../../shared/harness/context-breakdown'

/**
 * Character weights of the three prompt sections, used only for the **approximate** context
 * breakdown in the composer's context popover.
 *
 * The provider reports the real prompt token total, but not how it splits between the system
 * prompt, tool schemas and conversation. Those three parts are assembled here (runtime/agent), so
 * their character lengths are the only local signal we have. The renderer allocates the real
 * prompt tokens by these weights and labels every derived number with "~".
 */
export type ContextChars = ContextCharsView

/**
 * Coarse weight for one image block.
 *
 * Base64 length is not proportional to vision tokens (a 4 MB image and a 200 KB image can both
 * cost around 1k tokens), so counting the data URL would make images dominate the allocation.
 */
const IMAGE_WEIGHT_CHARS = 4000

/** Character length of the tool definitions the model actually receives */
export function toolDefinitionChars(tools: StructuredToolInterface[]): number {
  let chars = 0
  for (const tool of tools) {
    chars += tool.name.length + (tool.description?.length ?? 0)
    try {
      chars += JSON.stringify(jsonSchemaOf(tool)).length
    } catch {
      // A broken schema is the provider layer's problem; just skip its weight here.
    }
  }
  return chars
}

/** Character length of one message's content, including tool calls and image weights */
function contentChars(content: BaseMessage['content']): number {
  if (typeof content === 'string') return content.length
  if (!Array.isArray(content)) return 0
  let chars = 0
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'image_url' || part.type === 'image') {
      chars += IMAGE_WEIGHT_CHARS
      continue
    }
    if (typeof part.text === 'string') {
      chars += part.text.length
      continue
    }
    try {
      chars += JSON.stringify(part).length
    } catch {
      // Ignore an unserializable block; it cannot be counted meaningfully.
    }
  }
  return chars
}

/** Character length of the conversation messages sent with one model call (system excluded) */
export function messagesChars(messages: BaseMessage[]): number {
  let chars = 0
  for (const message of messages) {
    chars += contentChars(message.content)
    if (message.name) chars += message.name.length
    if (message instanceof AIMessage) {
      if (message.tool_calls.length > 0) chars += JSON.stringify(message.tool_calls).length
      if (message.invalid_tool_calls.length > 0) {
        chars += JSON.stringify(message.invalid_tool_calls).length
      }
    }
    const functionCall = message.additional_kwargs?.function_call
    if (functionCall) {
      try {
        chars += JSON.stringify(functionCall).length
      } catch {
        // Same as above: skip an unserializable legacy field.
      }
    }
  }
  return chars
}
