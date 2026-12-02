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
    prompt: '输入 6 位锁屏密码继续',
    hint: '输入 6 位数字 · 输满自动解锁',
    success: '解锁成功',
    failed: '密码错误，请重新输入',
    attemptsLeft: '密码错误，还可尝试 {{n}} 次',
    throttled: '尝试过于频繁，请 {{seconds}} 秒后重试',
    unavailable: '锁屏码不可用，请重启应用后再试',
    verifying: '正在验证…',
    verifyFailed: '解锁验证失败，请重试',
    privacyNote: '密码仅在本机校验，不会上传到任何服务器'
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
    vaultUnlockDescription: '本地数据已加密保存，输入保险库口令或恢复码后继续启动。',
    vaultUnlockFailed: '解锁失败：口令或恢复码不正确，请重试。',
    // Fingerprint (WebAuthn PRF) action of the startup vault gate.
    prfUnlock: '使用指纹解锁',
    prfUnlocking: '正在验证指纹…',
    prfFallbackHint: '也可以继续使用口令或恢复码解锁。',
    prfCancelled: '已取消指纹验证，请重试或改用口令解锁。',
    prfUnsupported: '此设备不支持指纹解锁，请使用口令或恢复码。',
    prfInsecureContext: '当前环境无法使用指纹解锁（需要 HTTPS 或 localhost），请使用口令或恢复码。',
    prfUnavailable: '当前环境不支持 WebAuthn，请使用口令或恢复码。',
    prfInvalidFactor: '指纹凭据无法解锁保险库，请改用口令或恢复码。',
    prfFailed: '指纹验证失败，请重试或改用口令解锁。'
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
