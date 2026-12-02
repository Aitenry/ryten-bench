/* Strings for the settings module (modal shell + general settings page). */
export const zhCNSettings = {
  title: '设置',
  nav: {
    groupGeneral: '常规',
    groupAssistant: '助手',
    general: '通用设置',
    model: '模型配置',
    graph: '知识图谱',
    system: '系统信息',
    systemData: '系统数据',
    agents: '智能体',
    skills: '技能',
    memory: '记忆',
    mcp: 'MCP',
    schedules: '定时任务',
    search: '联网搜索',
    workshop: '插件工坊'
  },
  systemData: {
    pageDescription:
      '查看保险库状态，创建、恢复与管理加密备份，按数据集控制同步范围，并查看本机存储占用。'
  },
  plugins: {
    pageTitle: '插件管理',
    pageDescription: '卸载/安装插件，或临时停用某项功能',
    listTitle: '已安装插件',
    listDescription: '停用后对应功能会立即从应用移除，重新启用即时恢复',
    externalBadge: '第三方',
    loadFailed: '（加载失败）',
    switchFail: '插件状态切换失败',
    install: '安装第三方插件',
    /** Inline "⋯" menu */
    moreActions: '更多操作',
    enable: '启用',
    disable: '禁用',
    disabledBadge: '已停用',
    uninstall: '卸载',
    installFail: '插件安装失败',
    uninstallFail: '插件卸载失败',
    uninstallDone: '插件已卸载',
    uninstallTitle: '卸载「{{name}}」',
    uninstallBody: '插件会被移除，之后可随时在插件仓库重新安装。',
    purgeCheckbox: '同时删除该插件在本机的数据',
    purgeDetailCloud: '删除后无法恢复；云端备份会保留，重新安装后仍可同步。',
    purgeDetail: '删除后无法恢复。',
    purgeUnavailable: '该插件没有提供数据清除能力（或当前已停用）',
    purgeUnavailableDetail:
      '卸载只会移除插件代码，本机数据会保留。如需清除数据，请先启用插件再卸载并勾选删除。',
    uninstallConfirm: '卸载',
    uninstallKeptData: '插件已卸载，数据已保留',
    installFromRepo: '从插件仓库安装',
    installLocal: '从本地安装',
    localInstalled: '「{{name}}」已安装并启用',
    localUpgraded: '「{{name}}」已升级',
    repoTitle: '插件仓库',
    repoSource: '来源：{{repo}}',
    repoRefresh: '刷新',
    repoLoading: '正在读取插件索引…',
    repoEmpty: '仓库里暂时没有可安装的插件。',
    repoFailed: '读取插件索引失败：{{reason}}',
    repoInstall: '安装',
    repoUpgrade: '升级',
    repoInstalled: '插件已安装',
    repoUpgraded: '插件已升级',
    repoInstalledBadge: '已安装',
    availableTitle: '可安装的内置插件',
    availableDescription: '随应用分发，卸载后可随时装回来',
    searchPlaceholder: '搜索插件、作者或能力',
    filterAll: '全部',
    filterInstalled: '已安装',
    filterDiscover: '可发现',
    checkUpdates: '检查更新',
    noDescription: '暂无描述',
    openDetail: '查看详情',
    backToRepo: '返回插件仓库',
    pluginActions: '插件操作',
    pluginInfo: '插件信息',
    pluginRuntime: '运行状态',
    openPage: '打开插件页面',
    noPage: '该插件没有独立页面，可在设置或侧栏中使用',
    installedState: '已安装',
    notInstalledState: '未安装',
    source: '来源',
    entry: '入口',
    version: '版本',
    updateAvailable: '有可用更新 v{{version}}',
    open: '打开',
    pluginNotFound: '插件不存在或已被卸载',
    viewPlugins: '插件',
    viewWorkshop: '插件工坊',
    pluginSettings: '插件设置',
    pluginSettingsDescription: '该插件自己的配置项',
    noPluginSettings: '该插件没有提供设置页',
    /** Pristine (no cloud hub) plugin repository: local install / workshop / per-plugin settings only */
    localOnlyBadge: '本地插件',
    localPageDescription:
      '本版本不包含云端插件中心：从本地安装并管理插件，插件数据只保存在这台机器上。',
    localInstallHint: '支持插件目录、其中的 plugin.json 或 .zip 安装包；安装后会自动启用。',
    noPlugins: '还没有安装任何插件',
    noMatch: '没有匹配的插件',
    workshopTitle: '插件工坊'
  },
  general: {
    pageTitle: '通用设置',
    pageDescription: '管理应用的界面语言、主题与通知',
    language: {
      sectionTitle: '界面语言',
      sectionDescription: '切换后立即生效，无需重启应用',
      rowTitle: '显示语言',
      rowDescription: '简体中文 / English'
    },
    theme: {
      sectionTitle: '主题模式',
      sectionDescription: '自动模式下，6:00 ~ 18:00 为亮色主题，其余时间为暗色主题',
      rowTitle: '外观',
      rowDescription: '亮色 / 暗色 / 跟随时间段自动切换',
      light: '亮色',
      dark: '暗色',
      auto: '自动'
    },
    tray: {
      sectionTitle: '系统托盘',
      sectionDescription: '关闭窗口时的后台驻留行为',
      rowTitle: '关闭到系统托盘',
      rowDescription:
        '开启后关闭窗口将隐藏到系统托盘继续运行，可随时从托盘图标恢复或退出；关闭后关闭窗口将直接退出应用'
    },
    notifications: {
      sectionTitle: '系统通知',
      sectionDescription:
        '当你最小化、切到别的窗口或不在电脑前时，用操作系统通知提醒需要处理的事情（授权、提问、计划审批、任务完成）',
      enableTitle: '启用系统通知',
      enableDescription: '关闭后应用不会再发任何操作系统通知（插件也不能发）',
      onlyWhenInactiveTitle: '仅在我离开时提醒',
      onlyWhenInactiveDescription: '窗口在前台且已聚焦时不发通知，避免重复打扰',
      kinds: {
        permission: '需要授权',
        question: '需要我回复问题',
        'plan-review': '计划等待批准',
        'turn-complete': '任务完成',
        'schedule-complete': '定时任务完成',
        plugin: '插件通知'
      }
    }
  }
}
