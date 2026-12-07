import { getMainLanguage } from './index'

/**
 * Texts for the `suggest_actions` tool.
 *
 * Chinese is the source language and the English tree is checked with `typeof` for key parity.
 * Suggestion labels and descriptions come from the model (already generated in the user's
 * language); this module only provides the framing text for "shown / optional / not waiting".
 */
export const zhCNSuggestActionsTexts = {
  shown: '已在回答下方展示 {{count}} 条可选建议：',
  item: '- {{label}} {{description}}',
  hint: '这些只是可选建议。用户可能点选一条填入输入框（可修改后自行发送），也可能忽略后直接回复；不要等待点选，也不要重复给出同样的建议。',
  empty: '没有可展示的有效建议（label 为空或格式不正确），本次未展示按钮。'
}

export const enUSSuggestActionsTexts: typeof zhCNSuggestActionsTexts = {
  shown: 'Shown {{count}} optional suggestion(s) under the reply:',
  item: '- {{label}} {{description}}',
  hint: 'These are optional suggestions. The user may click one to insert it into the composer (and edit before sending), or ignore them and reply freely; do not wait for a pick or repeat the same suggestions.',
  empty: 'No valid suggestions were provided (empty or malformed labels); nothing was displayed.'
}

/** Return the suggest_actions texts for the current UI language */
export function getSuggestActionsTexts(): typeof zhCNSuggestActionsTexts {
  return getMainLanguage() === 'en-US' ? enUSSuggestActionsTexts : zhCNSuggestActionsTexts
}
