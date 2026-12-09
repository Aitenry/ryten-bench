/* Strings for the app shell (main window frame, route skeleton, build progress notifications).
   Note that errorBoundary.eyebrow and routing.loading are **decorative monospace, all-caps labels**.
   Per the project font rule (monospace is reserved for Latin and digits), they stay Latin uppercase
   in both languages and are never translated into Chinese: Chinese rendered in the monospace family
   falls back to a serif face and no longer matches the other Chinese on the page. */
export const zhCNShell = {
  menu: {
    // Keep menu copy for **built-in** plugins only; standalone plugins (task-planner / music-player)
    // ship their own planner.menu.title / music.menu.title (see their respective locales).
    notes: '笔记',
    harness: '助手'
  },
  nav: {
    library: '资料库',
    pluginRepo: '插件仓库',
    schedules: '定时任务',
    /** Settings collapse into a single sidebar entry (both menu and content live on this page) */
    more: '更多内容'
  },
  quickSwitcher: {
    /** Modal title, also the accessible label of the search input */
    title: '插件搜索',
    placeholder: '搜索插件名称或描述…',
    empty: '没有匹配的插件（只有启用的、带页面的插件会出现在这里）',
    hint: '↑↓ 选择 · Enter 打开 · Esc 关闭',
    shortcut: 'Ctrl/Cmd + K',
    menuItem: '插件搜索'
  },
  titleBar: {
    minimize: '最小化',
    maximize: '最大化',
    restore: '还原',
    close: '关闭',
    /** The two application menus on the left side of the custom title bar (App / Edit) */
    app: '应用',
    edit: '编辑',
    settings: '设置…',
    reload: '重新加载',
    quit: '退出',
    undo: '撤销',
    redo: '重做',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    selectAll: '全选'
  },
  rightBar: {
    messages: '消息',
    settings: '设置'
  },
  unlock: {
    title: '系统已锁屏',
    privacyNote: '解锁仅在本机进行，密钥不会上传到任何服务器',
    // The lock screen is the vault gate: these strings belong to the shared UnlockPanel.
    vaultPrompt: '本地数据已加密保存。解锁保险库后继续。',
    orUsePassphrase: '或使用口令',
    forgotPassphrase: '忘记口令？使用恢复码',
    usePassphraseInstead: '改回使用口令',
    vaultInvalidFactor: '保险库口令或恢复码不正确，请重试。',
    vaultSealBusy: '保险库正在完成锁定，请稍后重试。',
    vaultScreenUnavailable: '保险库已解锁，但锁屏未能解除，请重启应用后再试。'
  },
  errorBoundary: {
    eyebrow: 'RUNTIME ERROR',
    title: '界面渲染时发生了一个未预期的错误',
    reload: '重新加载'
  },
  pluginBoundary: {
    title: '插件「{{name}}」未能显示',
    detail: '这块界面由插件自己渲染；宿主已把它隔离，其它功能不受影响。',
    retry: '重试',
    disable: '停用插件',
    disableFailed: '停用失败：{{error}}',
    unavailable: '插件暂时不可用'
  },
  /** A plugin route whose renderer chunk failed to load (shown in the route host) */
  pluginPageLoadFailed: '插件页面加载失败：{{reason}}',
  windowTitle: {
    library: '资料库',
    pluginRepo: '插件仓库',
    schedules: '定时任务',
    more: '更多内容',
    chatMode: '对话模式',
    workMode: '工作模式',
    pluginMode: '插件模式'
  },
  appearance: {
    toLight: '切换到亮色',
    toDark: '切换到暗色'
  },
  update: {
    action: '更新',
    retry: '重试',
    retryTitle: '上次更新失败，点击重试：{{error}}',
    contentUpdate: '内容更新',
    contentAvailableTitle: '发现 {{version}} 内容更新，点击下载',
    contentReadyTitle: '{{version}} 内容更新已下载，点击重启应用',
    availableTitle: '发现新版本 {{version}}，点击下载',
    availableTitleNoVersion: '发现新版本，点击下载',
    downloadingTitle: '正在下载更新 {{percent}}%（{{version}}）',
    readyAction: '重启更新',
    readyTitle: '{{version}} 已下载完成，点击重启应用',
    restartingAction: '重启中',
    restartingTitle: '正在重启并安装更新…',
    modalTitle: '更新已就绪',
    modalBody: '重启应用即可完成安装，当前窗口会重新打开。',
    statusReady: '下载完成',
    statusInstalling: '正在安装更新…',
    later: '稍后',
    restart: '立即重启',
    restartingModalTitle: '正在重启…',
    restartingBody:
      '正在启动安装程序，应用即将关闭。若出现系统权限确认，请允许；安装完成后会自动重新打开。',
    newVersionFallback: '新版本'
  },
  startup: {
    title: 'RytenBench，我帮你',
    preparing: '正在准备你的工作台…',
    failed: '启动失败',
    vaultUnlockTitle: '解锁保险库',
    vaultUnlockDescription: '本地数据已加密保存，输入保险库口令或恢复码后继续启动。'
  },
  notificationList: {
    title: '消息',
    markAllRead: '全部已读',
    empty: '暂无消息',
    emptyHint: '任务进度、插件消息会出现在这里',
    completed: '已完成',
    timeJustNow: '刚刚',
    timeMinutesAgo: '{{count}} 分钟前',
    timeHoursAgo: '{{count}} 小时前',
    fromPlugin: '来自 {{name}}'
  },
  activity: {
    dock: {
      multi: '{{count}} 项 · {{kind}}',
      failed: '{{name}}失败',
      view: '查看'
    },
    panel: {
      title: '活动',
      close: '关闭活动面板',
      empty: '没有进行中的任务'
    },
    vault: {
      title: '本机保险库',
      uninitialized: '未加密',
      locked: '已锁定',
      unlocked: '已解锁',
      keystore: '钥匙串'
    },
    kind: {
      chat: '对话',
      plugin: '插件',
      evolution: '自我进化',
      workspace: '工作区'
    },
    chat: { title: '对话进行中' },
    plugin: {
      install: '插件安装',
      update: '插件更新',
      uninstall: '插件卸载'
    },
    evolution: { title: '自我进化' },
    workspace: { title: '工作区索引' },
    stat: {
      queue: '队列 {{count}}',
      step: '第 {{current}}/{{total}} 步'
    }
  },
  routing: {
    loading: 'LOADING'
  },
  build: {
    initializing: '初始化',
    initializingMessage: '初始化...',
    unknownWiki: '知识库 #{{id}}',
    progressSummary: '{{phase}} {{percent}}% — {{message}}',
    completedSummary: '{{entityCount}} 实体, {{relationCount}} 关系',
    completedSummary_one: '{{entityCount}} 实体, {{relationCount}} 关系',
    completedSummary_other: '{{entityCount}} 实体, {{relationCount}} 关系'
  }
}

