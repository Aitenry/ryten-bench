/**
 * Chinese entries for ${vars.title} (a panel plugin only has a settings page, so this is the only
 * group of entries).
 *
 * The English file must stay aligned key for key (one missing key and switching to English shows
 * the raw key name).
 */
export const ${vars.pascal}ZhCN = {
  '${vars.id}': {
    settings: { title: ${vars.titleJson} },
    settingsPage: {
      section: { general: '常规' },
      enabledLabel: '启用',
      enabledHint: '改动即时保存，不需要点保存按钮。',
      noteLabel: '备注',
      notePlaceholder: '写一句给自己看的说明',
      noteHint: '保存在本机；卸载并勾选删除数据时一并清除。',
      saveFailed: '保存失败，请重试。'
    }
  }
}

export default ${vars.pascal}ZhCN
