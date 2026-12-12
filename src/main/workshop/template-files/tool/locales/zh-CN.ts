/**
 * Chinese entries for ${vars.title} (a tool plugin only has the tool description on its settings
 * page, so this is the only group of entries).
 *
 * The English file must stay aligned key for key (one missing key and switching to English shows
 * the raw key name).
 */
export const ${vars.pascal}ZhCN = {
  '${vars.id}': {
    settings: { title: ${vars.titleJson} },
    settingsPage: {
      section: { tool: '工具' },
      toolNameLabel: '工具名',
      toolNameHint: '助手在对话里调用它时用的名字。',
      enablePathLabel: '启用位置',
      enablePathValue: '设置 → 智能体 → 工具',
      enablePathHint: '勾选后，助手下一轮对话就能调用它。',
      disabledHint: '停用本插件时，这个工具会立即从助手的可用清单里消失。'
    }
  }
}

export default ${vars.pascal}ZhCN
