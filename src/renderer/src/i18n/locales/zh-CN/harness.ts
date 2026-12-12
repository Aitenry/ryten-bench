/**
 * Harness plugin translations (Simplified Chinese is the source language).
 *
 * The top-level keys match the former central entries exactly (`harness` assistant UI /
 * `agentSettings` agent settings page / `memorySettings` memory settings page /
 * `skillsSettings` skills settings page). The plugin registers them on install through
 * `ctx.use('i18n').addResources('translation', harnessLocales)`; disabling the plugin stops
 * registering them, so they are no longer bundled into the first screen unconditionally.
 *
 * Note that `modelSettings` (the "Models" settings page) belongs to core and is not listed here.
 */
export const harnessZhCN = {
  /* ── harness ── */
  /* Strings for the assistant (harness) module.
     Naming: t('harness.<group>.<key>'), keys are always camelCase, never Chinese. */
  harness: {
    index: {
      setupWorkspaceTitle: '配置工作区后开始对话',
      setupWorkspaceDescription:
        '会话记录与记忆按工作区隔离。选择一个目录作为工作区后即可开始，其他功能不受影响。',
      setupWorkspaceButton: '选择工作区目录',
      setupModelTitle: '配置模型后开始对话',
      setupModelDescription:
        'AI 对话需要模型供应商。添加并启用至少一个模型后即可使用，其他功能不受影响。',
      setupModelButton: '去配置模型'
    },
    sidebar: {
      title: '工作区',
      searchPlaceholder: '搜索工作区与会话',
      searchDraftPlaceholder: '搜索插件草稿',
      searchTopicPlaceholder: '搜索会话',
      searchTooltip: '搜索会话与消息',
      exitSearch: '退出搜索',
      newWorkspace: '新建工作区',
      mode: {
        work: '工作',
        chat: '对话',
        plugin: '插件',
        workHint: '工作模式：工作区与会话',
        chatHint: '对话模式：直接对话，没有工作区（只有一份会话列表）',
        pluginHint: '插件模式：插件工坊里的草稿（点一行＝给它开新会话；⋯ 里可打开工坊详情）'
      },
      newDraft: '新建插件草稿',
      pluginActions: '插件操作',
      pluginRename: '重命名插件',
      pluginNamePlaceholder: '插件名称',
      pluginNameRequired: '插件名称不能为空',
      pluginRenameNote: '只改显示名；插件 id（目录名与通道命名空间）仍是 {{id}}',
      pluginDelete: '删除插件',
      pluginDeleteTitle: '删除插件「{{name}}」？',
      pluginNewSession: '针对这个插件新建会话',
      /** Disclosure next to the plugin row title: expands this plugin's own conversations */
      pluginSessionsExpand: '展开这个插件的会话',
      pluginSessionsCollapse: '收起这个插件的会话',
      needWorkspace: '先配置一个工作区：会话都挂在它下面',
      noDraft: '还没有插件草稿。在助手对话里说「帮我做一个…插件」，或点右上角新建。',
      needPluginsPath: '尚未选择插件存放路径',
      pickPluginsPath: '选择插件存放路径',
      draftActions: '草稿操作',
      pluginState: {
        draft: '草稿',
        built: '已构建',
        verified: '已验收',
        verifyFailed: '验收未过 {{failed}} 项',
        enabled: '使用中',
        disabled: '已停用'
      },
      noWorkspace: '尚未配置工作区',
      noMatchResult: '无匹配结果',
      noMatchTopic: '无匹配会话',
      /** Conversation search (mixed title + message-body results) */
      searchScopeTopics: '会话',
      searchScopeMessages: '消息',
      searchFailed: '搜索失败，请重试',
      searchUntitledTopic: '（无标题会话）',
      searchOpenFailed: '打开这条会话失败（可能已被删除）',
      /** Centred conversation search overlay */
      searchDialog: {
        placeholder: '搜索会话与消息',
        minChars: '再输入一个字符即可搜索消息内容',
        navigate: '选择',
        open: '打开',
        close: '关闭',
        noScope: '没有可搜索的工作区或插件',
        noRecent: '暂无会话',
        noMatchInScope: '当前范围无匹配结果'
      },
      emptyTopics: '暂无会话',
      /** `Show N more` row under an expanded workspace: each click reveals 5 conversations */
      showMoreTopics: '展开其余 {{count}} 个会话',
      showMoreTopicsLoading: '正在加载…',
      topicDeleteBlocked: '进行中，无法删除',
      topicDelete: '删除会话',
      topicRunning: '会话进行中',
      /** Row leading dot (breathing, yellow): the conversation is waiting for your answer / approval */
      topicAwaiting: '等待你确认',
      /** Row leading dot (breathing, green): the turn just finished and has not been opened yet; it disappears once viewed */
      topicCompleted: '已完成，点击查看',
      topicActions: '会话操作',
      /* Conversation row "⋯" menu: pin / rename / fork / open in app / archive */
      topicPin: '置顶会话',
      topicUnpin: '取消置顶',
      topicPinned: '已置顶',
      topicFork: '分叉会话',
      topicForkTitle: '{{title}}（分叉）',
      topicForkDone: '已分叉，当前打开的是新会话',
      topicForkFailed: '分叉失败',
      topicOpenInApp: '在应用中打开',
      topicOpenInAppEmpty: '未检测到可用的应用',
      topicArchive: '归档会话',
      topicUnarchive: '取消归档',
      topicArchiveBlocked: '进行中，无法归档',
      /** "Archived" group at the bottom of the sidebar (archived conversations from every workspace collect here, above "Memory") */
      topicArchivedTitle: '已归档',
      topicArchivedEmpty: '没有已归档的会话',
      topicArchiveDone: '已归档，收进「已归档」分组',
      topicUnarchiveDone: '已取消归档',
      topicArchiveFailed: '归档失败',
      topicPinFailed: '置顶失败',
      topicArchivedGroup: '已归档 {{count}}',
      topicArchivedExpand: '展开已归档会话',
      topicArchivedCollapse: '收起已归档会话',
      topicRenameTitle: '重命名会话',
      topicNamePlaceholder: '会话名称',
      topicNameRequired: '请输入会话名称',
      topicRenameSuccess: '会话已重命名',
      topicRenameFailed: '重命名失败',
      workspaceActions: '工作区操作',
      workspaceHasRunning: '有会话进行中',
      /** Workspace row "⋯ → Show in folder": the file manager is called differently per platform */
      workspaceRevealInFolder: '在文件夹中显示',
      workspaceRevealInFinder: '在访达中显示',
      workspaceRevealInFileManager: '在文件管理器中显示',
      workspaceSwitchFailed: '切换工作区失败：请检查目录是否仍然存在，然后重试',
      workspaceCreateFailed: '新建工作区失败：请检查目录是否可写，然后重试',
      workspaceDeleteFailed: '删除工作区失败：请稍后重试',
      workspaceDelete: '删除工作区',
      workspaceDeleteConfirmTitle: '删除工作区',
      workspaceDeleteConfirmContent:
        '确定要删除「{{name}}」吗？该工作区下的所有会话与记忆也将被删除。',
      newSession: '新建会话',
      newSessionRunning: '上一轮生成仍在后台继续，可回到那条会话接着看',
      renameWorkspace: '重命名工作区',
      workspaceNamePlaceholder: '工作区名称',
      workspaceNameRequired: '请输入工作区名称',
      renameSuccess: '工作区已重命名',
      renameFailed: '重命名失败',
      defaultWorkspaceName: '工作区',
      memory: '记忆',
      memoryNotConfigured: '未配置记忆目录，模型将没有持久记忆。',
      memoryGoSettings: '前往设置配置记忆',
      memoryUserProfile: '用户画像',
      memoryProject: '项目记忆',
      memoryEmpty: '暂无热记忆，对话时可直接告诉模型要记住的内容',
      memoryCount: '{{count}} 条',
      memoryHotEmpty: '热记忆 -',
      memoryHotCount: '{{count}} 条热记忆',
      memorySpaces: '空间 {{active}}/{{total}} 激活',
      memoryDocuments: '档案 {{count}}',
      memoryManage: '管理记忆',
      timeJustNow: '刚刚',
      timeMinutes: '{{count}}分钟',
      timeHours: '{{count}}小时',
      timeDays: '{{count}}天',
      timeDate: '{{month}}月{{day}}日',
      timeFullDate: '{{year}}/{{month}}/{{day}}'
    },
    input: {
      placeholder: '给 Rita 发送消息',
      attachTooltip: '上传附件',
      /** Quote chip inside the editor (selected conversation text / file-editor selection) */
      quoteTagAria: '引用的内容：{{label}}',
      quoteTagMessage: '引用',
      quoteRemove: '移除引用',
      /** Fallback topic title for an attachment-only first message */
      attachmentTitle: '附件',
      modelPlaceholder: '选择模型',
      modelLabel: '模型',
      modelSearchPlaceholder: '搜索模型',
      modelEmpty: '没有匹配的模型',
      modelMenuAria: '选择模型与推理等级',
      effortLabel: '推理等级',
      teamModeLabel: '启用智能体团队协作',
      teamModeHint: '开启后，主智能体与子代理共享任务板',
      teamModeFailed: '切换团队协作失败',
      effortNotSentHint: '当前接口协议不下发该参数，仅记录',
      effortSaveFailed: '推理等级保存失败',
      back: '返回',
      stopTooltip: '停止生成',
      pauseGoalTooltip: '暂停目标',
      startGoalTooltip: '开始目标',
      startPlanTooltip: '开始制定计划',
      queueTooltip: '生成中发送会进入插话队列',
      visionUnsupported: '当前模型不支持视觉识别，无法粘贴图片附件',
      imageReadFailed: '读取图片附件失败：{{name}}',
      filePathUnavailable: '无法获取「{{name}}」的本地路径，请通过拖拽或上传按钮添加',
      pasteImageFallbackName: 'paste-image.png',
      permissionAria: '选择权限模式',
      permissionLabel: '权限',
      toolsLabel: '工具',
      toolsAria: '选择工具',
      toolsEmpty: '没有可用工具',
      toolsSearchPlaceholder: '搜索工具',
      autoBadge: '自动',
      skillsLabel: '技能',
      skillsAria: '选择技能',
      skillsEmpty: '没有可用技能',
      skillsSearchPlaceholder: '搜索技能',
      mcpLabel: 'MCP',
      mcpAria: '选择 MCP 服务器',
      mcpEmpty: '还没有 MCP 服务器，先去「更多 → MCP」添加',
      mcpSearchPlaceholder: '搜索 MCP 服务器',
      /** Empty state when the tools / MCP panel has no search match */
      pickerNoMatch: '无匹配结果',
      pickerSaveFailed: '保存失败，请重试',
      /** "/" command menu (opened by a leading slash in the composer; Goal / Plan rows) */
      commands: {
        aria: '命令',
        groupAdd: '添加',
        goalLabel: '目标',
        goalDescription: '设置或查看长期任务目标',
        planLabel: '计划',
        planDescription: '进入或退出计划模式',
        empty: '没有匹配的命令',
        noTopic: '先发送一条消息创建会话，再使用这个命令'
      },
      /** "@" file reference picker (typing `@` anywhere in the composer) */
      fileMention: {
        aria: '引用工作区文件',
        title: '引用文件',
        hint: '↑↓ 选择 · Enter 引用文件 · Esc 关闭',
        hintDir: '↑↓ 选择 · Enter/Tab 进入目录 · Esc 关闭',
        enterHint: 'Enter 进入',
        loading: '正在读取工作区文件…',
        empty: '没有匹配的文件',
        truncated: '文件较多，仅显示前 {{count}} 个结果',
        count: '工作区 · {{count}} 项'
      }
    },
    /**
     * Tool source tag (the small pill right of a tool name in the tool list): system = compiled
     * into the app, plugin = contributed by a third-party plugin, MCP = an external MCP server.
     * See `ToolSourceKind` in the main process.
     */
    toolSource: {
      system: '系统',
      plugin: '插件',
      mcp: 'MCP'
    },
    /** Plan mode: composer badge and enter/leave feedback */
    planMode: {
      badge: '计划模式',
      badgeAria: '计划模式已开启，点击退出',
      activeHint: '计划模式：先探索与规划，计划经你批准后才开始执行',
      enabled: '已进入计划模式：先规划，批准后再执行',
      disabled: '已退出计划模式',
      switchFailed: '计划模式切换失败'
    },
    /** Goal dialog (opened from the Goal entry in the composer command menu) */
    /** Inline goal card (above the composer) */
    goalInline: {
      tag: '目标',
      newTarget: '新目标',
      newTargetHint: '在下方输入框输入内容',
      newTargetAction: 'Enter 开始 · Esc 取消',
      editing: '编辑中',
      add: '为这次会话设定一个长期目标…',
      editHint: '点任意处编辑',
      composePlaceholder: '输入目标…',
      composeFlag: '目标 · Enter 执行 · Esc 取消',
      composeHint: 'Enter 执行 · Esc 取消',
      roundsLimit: '轮次上限',
      roundsLimitDefault: '默认 256',
      editTitle: '编辑目标',
      complete: '标记完成',
      completeHint: '保留记录并停止自动续跑',
      enterRun: '开始执行',
      lineBreak: '换行',
      start: '开始执行',
      startMessage: '目标：{{text}}',
      /** Plan mode: a neutral request label; the English system prompt carries the restriction */
      planMessage: '计划请求：{{text}}',
      rounds: '{{rounds}} 轮',
      closeTitle: '关闭目标',
      planModePaused: '计划模式已开启：批准计划后目标会继续',
      startQueued: '当前回合结束后开始目标',
      saveFailed: '保存目标失败：',
      actionFailed: '操作目标失败：'
    },
    /** Goal-bar close confirmation (the bar itself offers edit + close only) */
    goalDialog: {
      clearConfirmTitle: '清除这个目标？',
      clearConfirmBody: '目标会被删除，自动续跑随之停止；会话内容不受影响。',
      clearConfirmOk: '清除',
      cancel: '取消'
    },
    /** Inline plan tray (above the composer) */
    planInline: {
      tag: '计划',
      activeHint: '计划模式已开启 · 先给出完整方案，批准后才会改代码',
      exit: '退出计划模式',
      waiting: '等待批准',
      editPlan: '编辑计划',
      save: '保存',
      savePlan: '保存修改',
      cancel: '取消',
      feedbackPlaceholder: '想调整计划？在这里补充意见，不占用底部输入框…',
      editedNote: '已修订计划；批准后会把修订版作为最终计划执行。',
      editedPlanPrefix: '修订后的计划：'
    },
    /** Plan review dialog (exit_plan_mode): full plan + approve / keep planning */
    planReview: {
      title: '计划评审',
      approve: '批准并开始执行',
      keepPlanning: '继续规划',
      feedbackLabel: '反馈（可选）',
      feedbackPlaceholder: '想改哪里？告诉 Rita 如何调整计划…',
      hint: '批准后计划模式关闭，Rita 开始按计划执行；选择「继续规划」会把反馈带回模型继续修订。',
      emptyPlan: '（计划内容为空）'
    },
    permission: {
      readOnly: '仅可查看',
      workspaceWrite: '工作区内修改',
      fullAccess: '完全权限',
      confirmTitle: '确认启用完全权限？',
      confirmBody:
        '启用完全权限后，智能体将减少确认步骤，并且可以直接执行更多操作，包括敏感操作、文件修改或外部命令。仅建议在你信任当前任务时使用。',
      confirmOk: '启用完全权限',
      confirmCancel: '取消',
      defaultLabel: '默认权限模式',
      defaultHint: '之后新建的会话使用这个档位；当前会话可在输入框左下角单独切换',
      defaultChanged: '新会话默认权限模式已更新',
      switchFailed: '权限模式切换失败'
    },
    sandbox: {
      label: '沙箱',
      full: '完整强制',
      partial: '部分强制',
      unavailable: '不可用',
      loading: '读取中…',
      fullHint: '写入限制由操作系统强制执行：工作区之外一律拒绝',
      partialHint:
        '写入限制由操作系统强制执行；受限令牌保留了 Everyone 且 NTFS 硬链接可别名，因此属部分强制（已知边界）',
      unavailableHint: '当前平台拿不到内核级隔离，命令会被拒绝执行（不会静默放行）：{{reason}}',
      backendWindows: 'Windows 受限令牌 + ACL',
      backendBwrap: 'Linux bubblewrap',
      backendLandlock: 'Linux Landlock',
      backendSeatbelt: 'macOS Seatbelt',
      cleanup: '清理工作区授权',
      cleanupHint: '撤销沙箱在工作区上留下的常驻 ACE（{{path}}）；仅 Windows 后端有意义',
      cleanupNoWorkspace: '尚未选择工作区，无需清理',
      cleanupDone: '已清理工作区上的沙箱授权',
      cleanupFailed: '清理沙箱授权失败（后端不支持或工作区不可用）'
    },
    approval: {
      title: '需要你的许可',
      toolLabel: '工具',
      detailLabel: '本次操作',
      allowOnce: '允许一次',
      deny: '拒绝',
      escalationNote: '模型申请临时提权到「{{mode}}」：{{justification}}',
      footerHint: '只放行这一次；同样的操作再次出现时还会问你。点「停止生成」可中止本轮。',
      inlineSubtitle: '该调用超出当前权限，等待你的决定',
      inlineHint: '仅本次生效；长期档位请用输入框的权限选择器修改。',
      memorySubtitle: '这条内容将写入记忆，之后的每轮对话都会带上它',
      memoryDetailLabel: '要写入的内容',
      memoryHint: '允许后立即写入；拒绝则不保存。',
      deciding: '处理中…'
    },
    queue: {
      count: '{{count}} 条排队消息',
      hint: '生成中发送的消息先排在这里',
      heldHint: '未及插话，将随下一次发送带出',
      steered: '已插话',
      edit: '编辑',
      save: '保存',
      cancelEdit: '取消',
      remove: '删除',
      editFailed: '排队消息修改失败',
      steer: '立即插话（并入当前这轮）',
      steerUnavailable: '当前没有生成中的回合，这条会在下一轮发出',
      attachmentCount: '[{{count}} 个附件] '
    },
    header: {
      openStart: '开始',
      toggleSidebar: '侧边栏',
      togglePanel: '工作区面板',
      toggleTerminal: '终端',
      generating: '生成中'
    },
    /** Right-side persistent terminal panel (user-facing) */
    terminalPanel: {
      title: '终端',
      runningCount: '运行中 {{count}}',
      loading: '正在读取终端会话…',
      tooMany: '每个会话最多 3 个终端',
      noShell: '找不到可用的 shell（pwsh / cmd / bash）',
      failed: '终端操作失败，请重试',
      closed: '终端已关闭',
      exited: '进程已退出，退出码 {{code}}'
    },
    /** Start page: tool launcher (sidebar "Start") */
    startPage: {
      title: '开始',
      workspace: {
        title: '工作区文件',
        description: '浏览会话工作区的文件'
      },
      terminal: {
        title: '新建终端',
        description: '在会话工作区运行命令',
        running: '运行中 {{count}}'
      },
      browser: {
        title: '浏览器',
        description: '浏览网页'
      },
      more: {
        title: '更多工具',
        description: '技能、MCP、记忆与智能体设置'
      },
      git: {
        title: 'Git',
        description: '查看未提交变更、分支与提交历史',
        back: '返回开始',
        resize: '拖动调整窗口高度',
        switchRepository: '切换 Git 仓库',
        workspaceRoot: '工作区根目录',
        branchesTitle: '分支',
        changesTitle: '未提交',
        staged: '已暂存',
        unstaged: '未暂存',
        untracked: '未跟踪',
        changesClean: '工作区没有未提交的变更',
        unpushed: '待推送 {{count}}',
        aheadOf: '领先 {{upstream}}',
        pushed: '已推送',
        searchPlaceholder: '分支或标签',
        headCurrent: 'HEAD（当前分支）',
        headDetached: 'HEAD（游离）',
        local: '本地',
        remote: '远程',
        tags: '标签',
        history: '历史',
        commitCount: '最近 {{count}} 条',
        refresh: '刷新',
        more: '更多',
        copyBranch: '复制分支名',
        copyRepo: '复制仓库路径',
        copied: '已复制',
        copyFailed: '复制失败',
        loading: '正在读取 Git 信息…',
        emptyRepo: '这个仓库还没有提交',
        emptyRepoHint: '完成第一次提交后，这里会显示分支和提交历史。',
        emptyHistory: '没有可显示的提交',
        noRefs: '没有匹配的分支或标签',
        noCommits: '没有匹配的提交',
        notRepo: '当前工作区不是 Git 仓库',
        notRepoHint: '选择一个 Git 仓库作为工作区，或先在终端里执行 git init。',
        gitMissing: '没有找到 git 命令',
        gitMissingHint: '请先安装 Git，并确保它已加入 PATH。',
        noWorkspace: '还没有选择工作区',
        noWorkspaceHint: '先在侧边栏选择或创建一个工作区。',
        timeout: '读取 Git 信息超时',
        timeoutHint: '仓库过大或 git 无响应，请稍后重试。',
        failed: '读取 Git 信息失败',
        failedHint: '请检查工作区是否可访问，然后重试。',
        retry: '重试',
        ahead: '领先 {{count}} 个提交',
        behind: '落后 {{count}} 个提交',
        searchCommits: '搜索提交',
        sortNewest: '最新优先',
        sortOldest: '最早优先',
        clearScope: '回到 HEAD',
        noAuthor: '未知作者',
        files: '{{count}} 个文件',
        loadingCommit: '正在读取提交详情…',
        commitDetailFailed: '读取提交详情失败',
        filesTruncated: '仅显示前 {{count}} 个文件',
        noFileChanges: '没有文件变更',
        relativeToday: '今天 {{time}}',
        relativeYesterday: '昨天 {{time}}'
      }
    },
    /** In-app browser panel (Electron webview) */
    browserPanel: {
      addressPlaceholder: '输入网址或搜索内容',
      back: '后退',
      forward: '前进',
      reload: '刷新',
      blankTab: '新标签页',
      newTab: '新建标签页',
      tabSearch: '搜索标签页',
      tabSearchPlaceholder: '搜索标签页',
      tabSearchShortcut: 'Ctrl+Shift+A',
      openTabs: '打开的标签页',
      noMatchingTabs: '没有匹配的标签页',
      recentlyClosed: '最近关闭的标签页',
      noRecentlyClosed: '没有最近关闭的标签页',
      timeJustNow: '刚刚',
      timeMinutesAgo: '{{count}} 分钟前',
      timeHoursAgo: '{{count}} 小时前',
      timeDaysAgo: '{{count}} 天前',
      loadFailed: '网页加载失败：{{reason}}'
    },
    messageArea: {
      scrollToBottom: '回到底部',
      showEarlier: '显示更早的 {{count}} 条消息',
      /** Floating action next to a text selection in the conversation */
      quoteSelection: '引用文本'
    },
    messageLocator: {
      jumpToRound: '跳转到第 {{round}} 轮',
      emptyMessage: '（空消息）',
      noAnswer: '（暂无回答）',
      codePlaceholder: ' [代码] ',
      imagePlaceholder: ' [图片] '
    },
    welcome: {
      title: '你好，我是 Rita～',
      subtitleWeather: '今天天气怎么样？要是还不错，我帮你把明天的日程也排了～',
      subtitleDocument: '我可以帮你分析文档，提取关键信息，理清它们之间的关系。',
      subtitleTodo: '有什么重要的事尽管说，我帮你记着，并形成代办事项。',
      subtitleKnowledge: '我可以帮你整理零散的文档，构建相应的知识库。'
    },
    loading: {
      generating: '正在生成...'
    },
    assistantMessage: {
      toolCallFallback: '工具调用',
      /** Search query chip in the reasoning / web-search card header */
      queryQuote: '「{{query}}」',
      toolPreparing: '参数构建中…',
      toolExecuting: '执行中…',
      thinkingInProgress: '思考中…',
      thinkingDone: '思考过程',
      foldExpand: '展开全部',
      foldCollapse: '收起',
      retrying: '正在重试（第 {{attempt}}/{{retries}} 次）…',
      compacting: '正在压缩早期对话…',
      compacted: '早期对话已压缩',
      turnInterrupted: '本轮已中断',
      compactedCounts: '<mono>{{compressed}}</mono> 条 → 保留 <mono>{{retained}}</mono> 条',
      memoryInjected: '注入记忆 · <mono>{{count}}</mono> 条',
      memoryInjectedUser: '（用户画像 <mono>{{user}}</mono> · 项目记忆 <mono>{{memory}}</mono>）',
      memoryInjectedProject: '（项目记忆 <mono>{{count}}</mono>）',
      memoryInjectedSkills: '（技能经验 <mono>{{count}}</mono>）',
      userProfileBytes: '用户画像 USER（<mono>{{bytes}}</mono> 字节）',
      projectMemoryBytes: '项目记忆 MEMORY（<mono>{{bytes}}</mono> 字节）',
      skillExperienceBytes: '技能经验 LEARNED SKILLS（<mono>{{bytes}}</mono> 字节）',
      /** Tool card header: tooltip of the icon switching between the output and the input */
      toolViewInput: '查看输入',
      toolViewOutput: '查看输出',
      toolOutputHidden: '共 {{hidden}} 字符未显示',
      longTextTail: '正文过长，仅显示末尾（前 {{hidden}} 字符未显示）',
      toolOutputTotal: '全文 {{total}} 字符',
      toolOutputExpand: '显示全部',
      toolOutputCollapse: '收起',
      dispatched: '已派发子代理任务',
      subAgentRunning: '{{name}} · 执行中…',
      subAgentError: '{{name}} · 出错',
      subAgentCompleted: '{{name}} · 已完成',
      subAgentExecuting: '智能体正在执行中…',
      silentGenerating: '正在生成…',
      taskList: '任务清单',
      /** Changed-files badge on a segment header: with the segment body folded, this is the only visible entry to which files this step changed */
      changedFiles: '{{count}} 个文件已改',
      /** Pending-review count appended to the changed-files badge (file count stays the primary figure) */
      changedFilesPending: '{{count}} 处待审查',
      changedFilesTip: '这一段改了 {{files}} 个文件 · {{pending}} 处待审查（点击看差异）',
      toolOpenFile: '打开文件',
      /** Mutate card action hint: opens the pending-change diff instead of the plain editor */
      toolOpenChange: '查看改动',
      /** Image result card: clicking the row (or its thumbnail) opens the large preview */
      toolPreviewImage: '查看大图',
      /** Deliverable card: a knowledge-base document whose title could not be resolved */
      workDocumentWithId: '资料库文档 #{{id}}',
      /** Deliverable card: second line of a knowledge-base document without a description */
      workLibraryDocument: '知识库文档',
      /** Under-reply summary card: which files this answer touched ("已编辑 4 个文件") */
      workEditedFiles: '已编辑 {{count}} 个文件',
      /** Diff ring tooltip / aria-label: absolute line counts plus the additions' share */
      workDiffTip: '新增 {{added}} 行 / 删除 {{removed}} 行 · 新增占 {{percent}}%',
      workShowAll: '展开全部（还有 {{count}} 个）',
      workCollapse: '收起',
      workOpen: '打开',
      openInApp: '在应用内打开',
      openWith: '用其他应用打开',
      openWithDefault: '系统默认应用',
      openWithFailed: '打开失败：{{reason}}',
      toolRevealDir: '在资源管理器中定位',
      toolViewDetail: '查看结果详情',
      toolFailed: '执行失败',
      toolTruncated: ' · 已截断',
      toolLines: '{{count}} 行',
      toolLines_one: '{{count}} 行',
      toolLines_other: '{{count}} 行',
      toolLineRange: '{{start}}-{{end}} / 共 {{total}} 行',
      toolFileCount: '{{count}} 个文件',
      toolFileCount_one: '{{count}} 个文件',
      toolFileCount_other: '{{count}} 个文件',
      toolExitCode: 'exit {{code}}',
      toolBackgroundJob: '后台 · {{id}}',
      toolReplacements: '<mono>{{count}}</mono> 处',
      toolReplacements_one: '<mono>{{count}}</mono> 处',
      toolReplacements_other: '<mono>{{count}}</mono> 处',
      itemCount: '<mono>{{count}}</mono> 项',
      itemCount_one: '<mono>{{count}}</mono> 项',
      itemCount_other: '<mono>{{count}}</mono> 项',
      matchCount: '<mono>{{count}}</mono> 条',
      matchCount_one: '<mono>{{count}}</mono> 条',
      matchCount_other: '<mono>{{count}}</mono> 条',
      memoryTool: '记忆工具',
      memoryWrite: '记忆写入',
      memoryStatus: '记忆状态',
      memorySpaces: '记忆空间',
      memoryRecall: '记忆召回',
      memoryDocumentSearch: '档案搜索',
      memoryRelated: '关联记忆',
      memoryBodyActivate: '{{active}}/{{total}} 激活',
      memoryBodyHot: '热记忆',
      memoryBodyDocuments: '项目档案',
      memoryBodySpaceFallback: '空间 {{index}}',
      memoryBodyUnnamed: '未命名空间',
      memoryBodyActive: '已激活',
      memoryBodyInactive: '未激活',
      memoryBodyInsights: '<mono>{{count}}</mono> 条洞察',
      memoryBodyInsights_one: '<mono>{{count}}</mono> 条洞察',
      memoryBodyInsights_other: '<mono>{{count}}</mono> 条洞察',
      memoryBodyTotalActive: '共 <mono>{{total}}</mono> 个 · <mono>{{active}}</mono> 激活',
      statusParseFailed: '无法解析状态输出',
      toolOutputParseFailed: '无法解析工具输出',
      memoryBodyEmpty: '暂无记忆空间，可在对话中让模型创建',
      memoryBodyCount: '<mono>{{count}}</mono> 条',
      memoryBodyCount_one: '<mono>{{count}}</mono> 条',
      memoryBodyCount_other: '<mono>{{count}}</mono> 条',
      memoryDocumentCount: '<mono>{{count}}</mono> 份',
      memoryDocumentCount_one: '<mono>{{count}}</mono> 份',
      memoryDocumentCount_other: '<mono>{{count}}</mono> 份',
      memoryDocumentActive: '已激活',
      memoryDocumentArchived: '已归档',
      memoryRecallEmpty: '未召回相关记忆',
      memoryDocumentEmpty: '未找到匹配的档案',
      memoryRelatedEmpty: '未找到关联记忆',
      memoryEntrySource: '来源：{{name}}',
      memoryEntryScore: '相关度 {{score}}',
      memoryEntryDepth: '深度 {{depth}}',
      memoryRemembered: '已沉淀到「{{name}}」',
      memoryCategory: '类别：{{category}}',
      memoryImportance: '重要度 {{importance}}'
    },
    messageActions: {
      copied: '已复制',
      copy: '复制',
      feedbackUp: '好的回答',
      feedbackUpMarked: '已标记：好的回答',
      feedbackDown: '有问题的回答',
      feedbackDownMarked: '已标记：有问题的回答',
      feedbackUpRecorded: '已记录：好的回答',
      feedbackDownRecorded: '已记录：有问题的回答',
      feedbackCanceled: '已取消评价',
      saveToMemory: '存入记忆',
      savingToMemory: '正在交给记忆智能体…',
      saveToMemoryEmpty: '这条回答没有可保存的正文',
      saveToMemoryNoTopic: '当前没有话题，无法整理记忆',
      saveToMemoryDisabled: '尚未配置记忆目录，无法存入记忆',
      saveToMemoryNoModel: '没有可用的模型，请先在设置中指定默认模型',
      saveToMemoryStarted: '已交给记忆智能体整理，可在顶部栏查看进度',
      saveToMemoryFailed: '存入记忆失败',
      branch: '在新对话中分支',
      branching: '正在创建分支…',
      deleteTurn: '删除此轮对话',
      deleteConfirmTitle: '确认删除',
      deleteConfirmContent: '将删除这一轮对话，删除后不可恢复。',
      elapsedTooltip: '本轮提问到回答结束的耗时',
      elapsed: '用时 {{elapsed}}',
      elapsedSeconds: '{{seconds}}秒',
      elapsedMinutes: '{{minutes}}分{{seconds}}秒'
    },
    usagePanel: {
      title: '本轮消耗（含工具调用）',
      note: '每次模型调用都会重新计入已有上下文，所以这个数字是花费，不是当前上下文；当前上下文看输入框右下角的圆环。',
      route: '提供方 / 模型',
      cacheHit: '缓存命中',
      uncachedInput: '未缓存输入',
      cacheRead: '缓存读取',
      cacheWrite: '缓存写入',
      input: '输入',
      output: '输出',
      reasoning: '其中推理',
      calls: '模型调用',
      callsValue: '{{count}} 次',
      tokensValue: '{{value}} tok'
    },
    usageMeter: {
      tokens: '会话累计 {{value}} tok',
      cacheHit: '缓存命中 {{percent}}%',
      contextAria: '上下文占用 {{percent}}%（当前模型窗口 {{window}} token）',
      contextDetails: '上下文详情',
      contextUsed: '上下文已用 {{percent}}%',
      contextSystem: '系统提示词',
      contextTools: '工具定义',
      contextMessages: '对话消息',
      contextOutput: '本轮输出',
      turnLive: '本轮 {{calls}} 次调用 · {{value}} tok',
      turnLiveHint: '本轮实时累计（每次模型调用结束更新），结束后显示会话总计'
    },
    goalBar: {
      phaseActive: '进行中',
      phasePaused: '已暂停',
      phaseBlocked: '已阻塞',
      phaseComplete: '已完成',
      blocked: '阻塞（{{code}}）：{{message}}',
      round: '第 {{current}}/{{max}} 轮'
    },
    taskCard: {
      completed: '{{done}}/{{total}} 已完成',
      inProgress: '· {{count}} 进行中'
    },
    userMessage: {
      goalRound: '目标自动续跑 · 第 {{round}} 轮',
      goalPrev: '上一轮',
      goalNext: '下一轮',
      noReply: '未收到回复',
      foldExpand: '展开全文',
      foldCollapse: '收起',
      edit: '编辑这条提问（在气泡内改，回车重发）',
      editHint: 'Enter 发送 · Shift+Enter 换行 · Esc 取消',
      openAttachment: '查看文件：{{name}}',
      deleteOrphan: '删除这条提问',
      deleteOrphanTitle: '删除这条提问？',
      deleteOrphanContent: '这条提问还没有对应的回复，删除后无法恢复。'
    },
    askQuestion: {
      headerTitle: '模型需要你确认',
      okText: '提交回答',
      cancelText: '取消',
      otherOption: '其他',
      customPlaceholder: '输入你的回答…',
      singleHint: '回答后本轮继续，不会中断；也可以取消',
      progress: '问题 {{current}} / {{total}} · 回答后自动进入下一题，全部答完本轮继续',
      prev: '上一题',
      next: '下一题',
      cancelHint: '取消后模型会继续执行，不等待',
      required: '请先完成这道题'
    },
    suggestions: {
      groupLabel: 'AI 建议的下一步',
      ariaLabel: '把「{{label}}」填入输入框',
      picked: '已填入',
      prefillNotice: '已填入输入框 · 点发送后才会发出'
    },
    modelRecovery: {
      title: '模型请求失败',
      abandon: '放弃本轮',
      continueWithModel: '用所选模型继续',
      searchPlaceholder: '搜索模型名称',
      noMatch: '未找到匹配「{{query}}」的模型',
      noModels: '当前没有可用模型，可在「设置 → 模型」中添加并启用后再试。',
      hint: '切换后将从中断位置用新模型继续执行，不会重发问题或重跑已执行的工具。'
    },
    backgroundAgents: {
      running: '进行中',
      failed: '失败',
      killed: '已停止',
      completed: '已完成',
      inactive: '未激活',
      /**
       * Subagent conversation view (open a background subagent in the top right and the main chat
       * area switches to that subagent's streaming conversation).
       * It shares message rendering with the main conversation; these are only the view shell
       * strings (back entry / empty state / read-only hint).
       */
      conversation: {
        backToMain: '返回主智能体',
        breadcrumbMain: '主智能体',
        loading: '正在加载会话…',
        empty: '该子智能体还没有输出内容',
        missing: '子智能体会话不存在（可能已随话题或会话清理删除）',
        /* Manual follow-up: send a message to this subagent at the bottom of the conversation view (same inbox as the main agent's send_message) */
        placeholder: '给这个子智能体发送消息，继续会话…',
        queuedCount: '{{count}} 条消息排队中',
        sendFailed: '发送失败：{{reason}}',
        open: '查看会话'
      }
    },
    /**
     * Top-bar "background tasks" entry (tasks started with execute run_in_background=true).
     *
     * Kept separate from backgroundAgents: background subagents already have their own entry and
     * result dialog, so only command-style tasks are listed here to avoid showing the same task
     * twice in the top bar. Since 2026-11-26 this is an inline top tray: output folds in the row,
     * stop sits on the right.
     */
    /**
     * Top-bar "collaboration" entry (2026-11-26): merges background subagents and the shared task
     * board into one Popover — subagents on top (click a row to open its conversation view),
     * shared tasks below.
     */
    collab: {
      tasksCount: '{{count}} 任务',
      summarySeparator: ' · ',
      sectionAgents: '子代理',
      sectionTasks: '任务',
      runningCount: '{{count}} 个运行中',
      totalCount: '共 {{count}} 个',
      runningSummary: '{{count}} 个运行中',
      tasksCompletedRatio: '{{completed}}/{{total}} 已完成',
      taskStatusInProgress: '进行中',
      taskStatusPending: '待处理',
      taskStatusCompleted: '已完成',
      timeJustNow: '刚刚',
      timeMinutesAgo: '{{count}} 分钟前',
      timeHoursAgo: '{{count}} 小时前',
      timeDaysAgo: '{{count}} 天前',
      agentUsage: '{{tokens}} tok',
      taskOpenOwner: '该任务由子代理负责，点击打开它的会话'
    } /**
     * Agent Teams / shared task board: the top-bar entry.
     *
     * One board for everyone: the main agent (lead) and its subagents (members) read and write it
     * through the team_task_* tools, and the user sees collaboration progress live here
     * (in progress / pending / completed + owner + dependencies).
     */,
    team: {
      unowned: '未认领',
      blockedBy: '等待 {{tasks}}',
      owner: '负责人：{{name}}'
    },
    backgroundJobs: {
      running: '运行中',
      stopping: '停止中',
      completed: '已完成',
      failed: '失败',
      killed: '已停止',
      runningCount: '{{count}} 个运行中',
      totalCount: '共 {{count}} 个',
      title: '后台任务',
      stop: '停止任务',
      stopFailed: '停止任务失败：{{reason}}',
      alreadyFinished: '任务已经结束',
      noOutput: '暂无输出',
      loadingOutput: '正在读取输出…',
      outputFailed: '读取输出失败：{{reason}}',
      outputTruncated: '（输出过长，仅显示最近一段）',
      backToBottom: '回到底部',
      startedAt: '启动于 {{time}}',
      finishedAt: '结束于 {{time}}',
      durationUnderSecond: '<1 秒',
      durationSeconds: '{{count}} 秒',
      durationMinutes: '{{minutes}} 分 {{seconds}} 秒',
      durationHours: '{{hours}} 小时 {{minutes}} 分'
    },
    fileExplorer: {
      title: '资源编辑器',
      /** Pinned leading tab of the workspace panel (the explorer is no longer a separate pane) */
      tabTitle: '资源管理器',
      /** Close button of the explorer tab (only offered when no file tab is open) */
      closeTabTip: '关闭资源管理器',
      refresh: '刷新',
      loading: '加载中...',
      empty: '空文件夹',
      openFailed: '打开文件失败',
      openExternalFailed: '无法用系统应用打开：{{reason}}',
      openWithTitle: '选择打开方式',
      openWithHint: '没有找到默认可打开「{{name}}」的应用，请选择一个应用：',
      openWithEmpty: '没有检测到已注册的应用，请浏览选择其他应用。',
      openWithBrowse: '浏览其他应用…',
      openWithCancel: '取消',
      openWithFailed: '打开失败：{{reason}}',
      saveFailed: '保存文件失败',
      pendingReview: '{{count}} 处待审查',
      /**
       * The title bar's primary count is the **number of files**.
       *
       * Lesson learnt (user report: "I edited just one file, yet it shows 10 changes to
       * review"): "changes" counts **change records** — the model records one per write_file /
       * edit_file call, so editing the same file 10 times yields 10 records. Showing only that
       * number makes readers think 10 files were touched.
       */
      pendingFiles: '{{count}} 个文件',
      /** "1 file · 10 changes": the file count is the primary figure, the change count is secondary */
      pendingSummary: '{{files}} · {{changes}}',
      pendingFilesTip: '有未审查模型改动的文件',
      keepAllTip: '全部保留：清掉待审查标记，磁盘内容保持不变'
    },
    /** Browser-style workspace tab strip */
    fileTabs: {
      label: '工作区文件',
      all: '全部标签页',
      allTip: '查看全部已打开的文件',
      close: '关闭',
      closeTab: '关闭「{{name}}」',
      closeOthers: '关闭其他标签页',
      closeRight: '关闭右侧标签页',
      closeAll: '关闭全部标签页',
      pinned: '已固定',
      dragHint: '拖动可调整标签页顺序'
    },
    fileEditor: {
      loading: '正在加载编辑器...',
      modeEdit: '编辑',
      modeDiff: '差异',
      wrapTip: '切换自动换行',
      quoteText: '引用文本',
      reloadTip: '从磁盘重新载入（丢弃未保存的修改）',
      diskChanged: '磁盘已变化',
      diskChangedTip:
        '该文件在你编辑期间被改动过。保存会以你的版本为准；点「重新载入」可改用磁盘版本。',
      caret: '第 {{line}} 行，第 {{column}} 列',
      selected: '已选 {{count}} 字符',
      lines: '共 {{count}} 行',
      readOnly: '只读',
      modified: '未保存',
      saved: '已保存',
      pendingReview: '{{count}} 处改动待审查',
      mdRich: '富文本',
      mdRichTip: '所见即所得编辑（正文即排版结果）',
      mdSource: '源码',
      mdSourceTip: '编辑 Markdown 源码',
      mdPlaceholder: '开始写点什么…',
      chars: '{{count}} 字',
      /* Confirmations before discarding unsaved editor / review content */
      closeDirtyTitle: '关闭未保存的文件？',
      closeDirtyBody: '有 {{count}} 个标签页未保存（{{files}}），关闭后将会丢失。',
      discardReviewBody: '这份差异审查结果还没有写入磁盘，继续操作会丢失。'
    },
    fileDiff: {
      stats: '{{count}} 处差异 · +{{added}} −{{removed}}',
      acceptChunk: '保留',
      rejectChunk: '撤销',
      acceptChunkTip: '保留这一处（采用模型的写法）',
      rejectChunkTip: '撤销这一处（还原改动前的写法）',
      keepAll: '全部保留',
      keepAllTip: '保留全部待审查改动，磁盘内容不变',
      keepMixedTip: '保留全部：你已逐处取舍，这份结果会落盘并标记为已保留',
      revertAll: '撤销全部',
      revertAllTip: '把文件还原到最早一次改动之前的内容',
      keepOne: '保留',
      revertToHere: '回到此版本',
      history: '历史（{{count}}）',
      historyTitle: '改动历史',
      historyEmpty: '这个文件还没有改动记录',
      prevChunk: '上一处差异',
      nextChunk: '下一处差异',
      unsaved: '未落盘',
      noSnapshot: '这次改动没有改动前快照（由命令执行或外部修改产生），无法回溯。',
      historicalHint: '正在查看较早的一次改动；保留 / 撤销作用于最新一次待审查改动。',
      revertFailed: '撤销失败',
      applyFailed: '审查结果落盘失败',
      sourceWrite: 'write_file 写入',
      sourceEdit: 'edit_file 修改',
      sourceExecute: '命令执行',
      sourceExternal: '外部改动',
      sourceReview: '审查结果',
      statusPending: '待审查',
      statusKept: '已保留',
      statusReverted: '已撤销',
      statusObsolete: '已失效',
      /* Diff-panel states and review actions (unified change review entry) */
      loadingSnapshot: '正在读取改动前内容…',
      snapshotUnavailable: '无法显示差异（{{reason}}）',
      snapshotMissing: '改动前的快照已被清理或丢失，这次改动无法查看或撤销。',
      snapshotRetry: '重试',
      resetDecisions: '重置取舍',
      newFile: '新文件',
      deletedFile: '文件已删除',
      deletedFileTip: '这次改动删除了该文件，可在下方恢复。',
      restoreFile: '恢复文件',
      noChanges: '没有差异（当前内容与所选改动一致）',
      olderRevision: '历史版本（只读）',
      currentChange: '待审查改动',
      changePosition: '第 {{index}} / {{total}} 处',
      confirmRevertTitle: '撤销这次改动？',
      confirmRevertBody: '文件将回到这次改动之前的版本；之后尚未审查的改动会一并失效。',
      confirmRevertAllTitle: '撤销全部待审查改动？',
      confirmKeepAllTitle: '全部保留这些改动？',
      confirmKeepAllBody: '将清除 {{count}} 处改动（{{files}} 个文件）的待审查标记，文件内容不变。',
      confirmDeleteCreateBody: '这次改动创建了该文件；撤销会删除文件。',
      applyAndKeep: '写入审查结果并保留',
      reviewedPartial: '已保留部分改动，仍有 {{count}} 处待审查',
      reviewedAll: '所有差异已处理，保存后生效',
      reverted: '已撤销这次改动',
      kept: '已保留 {{count}} 处改动',
      revertConflict: '文件在这次改动之后被修改过。仍要覆盖成改动前的版本吗？',
      forceOverwrite: '仍然覆盖',
      noHistory: '这个文件还没有改动记录',
      historyAll: '全部改动',
      /** ≈ marker tooltip: the +/- numbers are a rough estimate for very large rewrites */
      approximate: '约'
    },
    toolDetail: {
      unavailable: '结果详情不可用（可能已随话题清理）',
      emptyOutput: '（无输出）',
      emptyResult: '（无结果）',
      exitCode: 'exit {{code}}',
      outputFooter: '命令完整输出；超出输出上限的部分在生成时已截断。'
    },
    helpers: {
      toolPreparing: '{{name}} · 参数构建中…',
      toolExecuting: '{{name}} · 执行中…'
    },
    handlers: {
      branchCreating: '正在创建分支会话...',
      branchUntitled: '未命名',
      branchTitle: '分支 · {{title}}',
      branchSuccess: '已分支到新会话（{{count}} 条消息）',
      branchListHint: '已创建分支会话，可在左侧会话列表打开',
      branchFailed: '分支失败',
      sendFailed: '抱歉，发生了错误，请稍后重试。',
      deleteMessageFailed: '删除这轮对话失败，请稍后重试。',
      deleteMessagePending: '这轮对话还在收尾，保存完成后再删除。'
    }
  },
  /* ── agentSettings ── */
  /* Agent settings page strings.
     Naming: t('agentSettings.<group>.<key>'), keys are always camelCase, never Chinese. */
  agentSettings: {
    pageTitle: '智能体',
    pageDescription: '管理可委托任务的子智能体；工具与技能改在对话输入框下方选择',
    sections: {
      mainAgent: '主智能体',
      subagents: '子智能体',
      runtime: '运行与安全',
      runtimeDesc: '新会话默认权限档位与沙箱状态；沙箱拿不到后端时命令会被拒绝执行，不会静默放行。'
    },
    list: {
      description_one: '共 {{count}} 个，只有开启的智能体才会在对话中生效',
      description_other: '共 {{count}} 个，只有开启的智能体才会在对话中生效',
      newAgent: '新建',
      toolCount_one: '{{count}} 工具',
      toolCount_other: '{{count}} 工具',
      skillCount_one: '{{count}} 技能',
      skillCount_other: '{{count}} 技能'
    },
    form: {
      createTitle: '新建智能体',
      editTitle: '编辑智能体: {{name}}',
      chineseName: '中文名称',
      chineseNamePlaceholder: '如 研究代理（可选）',
      identifier: '英文标识名',
      identifierPlaceholder: '如 research-agent',
      identifierRequired: '请输入英文标识名',
      identifierPattern: '只能包含小写字母、数字和连字符',
      enabled: '启用',
      description: '功能描述',
      descriptionPlaceholder: '描述智能体的功能，主智能体据此决定何时委托任务',
      descriptionRequired: '请输入功能描述',
      systemPrompt: '系统提示词',
      systemPromptPlaceholder: '智能体的系统角色和行为规范',
      systemPromptRequired: '请输入系统提示词',
      tools: '可用工具',
      toolsPlaceholder: '选择智能体可用的系统工具（不选则无工具）',
      model: '模型（可选）',
      modelTooltip: '覆盖主智能体的模型，留空则使用主智能体模型。仅显示非 Embedding 模型',
      modelPlaceholder: '使用主智能体默认模型',
      skills: '技能（可选）',
      skillsTooltip: '从已加载的技能目录中选择智能体可用的技能',
      skillsPlaceholder: '选择智能体可用的技能（不选则无技能）',
      skillsNotConfigured: '未找到技能，请先在技能设置中配置目录',
      skillsNoMatch: '无匹配技能'
    },
    messages: {
      agentUpdated: '智能体已更新',
      agentCreated: '智能体已创建',
      opened: '已开启',
      closed: '已关闭',
      toggleFailedWithReason: '切换失败: {{reason}}',
      deleted: '已删除',
      deleteConfirmTitle: '确认删除智能体"{{name}}"？',
      importEmptyFile: '文件内容为空',
      importInvalidJson: 'JSON 格式错误，请检查',
      importNotArray: 'JSON 内容必须是一个数组',
      importEmptyContent: '导入内容为空',
      importFailedWithReason: '导入过程出错: {{reason}}',
      importStrippedSkippedName: '(缺少 name)',
      importMissingTool: '{{name}}: 工具 [{{items}}] 不存在，已移除',
      importMissingSkill: '{{name}}: 技能 [{{items}}] 不存在，已移除',
      importMissingModel: '{{name}}: 模型 "{{model}}" 不存在，已移除',
      importSummaryImported_one: '成功导入 {{count}} 个智能体',
      importSummaryImported_other: '成功导入 {{count}} 个智能体',
      importSummarySkipped_one: '{{count}} 个被跳过',
      importSummarySkipped_other: '{{count}} 个被跳过',
      importSummaryNone: '未导入任何智能体',
      importSummarySeparator: '，',
      importStrippedTitle: '以下字段已自动剔除不存在的项',
      readFileFailed: '读取文件失败'
    },
    empty: {
      noAgents: '暂无智能体，点击右上角「新建」创建'
    }
  },
  /* ── memorySettings ── */
  /* Memory settings page strings (Mnemon three-layer memory management). */
  memorySettings: {
    page: {
      title: '记忆（Mnemon）',
      description:
        '三层记忆：热记忆（每轮注入）· 长期记忆空间（按需召回）· 项目档案（完整文档）。存储于记忆根目录下，并按会话作用域隔离：每个工作区一套、每个插件各一套（插件会话用自己的记忆，互不串扰）。'
    },
    storage: {
      sectionTitle: '记忆存储目录',
      placeholder: '例如：E:\\RytenBench\\Memory（留空不启用）',
      browse: '浏览…',
      activePath: '当前已生效：{{path}}',
      saved: '记忆目录已保存',
      cleared: '已清空记忆目录',
      selectFailed: '选择目录失败: {{reason}}'
    },
    enable: {
      sectionTitle: '启用记忆',
      empty: '未配置记忆目录，模型将没有持久记忆。',
      emptyHint: '在上方选择一个目录（例如 E:\\RytenBench\\Memory）并保存即可启用三层记忆。'
    },
    manage: {
      sectionTitle: '记忆管理',
      /** Shown when a plugin conversation is active, to mark which plugin's memory is managed (the workspace scope stays unlabelled) */
      scopePlugin: '插件「{{name}}」',
      /** Shown in chat mode: that memory belongs to the mode itself (it has no workspace) */
      scopeChat: '对话',
      snapshotFailed: '加载记忆快照失败: {{reason}}'
    },
    tabs: {
      runtime: '热记忆（{{count}}）',
      bodies: '长期空间（{{count}}）',
      documents: '档案（{{count}}）'
    },
    importance: {
      label: '重要性',
      critical: '重要',
      normal: '普通',
      low: '次要'
    },
    runtime: {
      bytes: '{{used}} / {{limit}} 字节',
      count: '{{count}} 条',
      add: '记住',
      emptyUser: '暂无用户画像记忆',
      emptyMemory: '暂无项目记忆',
      removeConfirm: '删除这条记忆？',
      contentRequired: '请输入记忆内容'
    },
    evolution: {
      title: '自我进化',
      description:
        '一个静默的复盘代理会定期把已完成的对话沉淀为长期记忆和可复用技能。它在后台子代理中运行，不打断对话，也不会向你提问。',
      memoryTurns: '记忆复盘间隔',
      skillIterations: '技能复盘间隔',
      cooldown: '最短间隔',
      dailyCap: '每日复盘上限',
      turnsUnit: '轮',
      iterationsUnit: '次工具调用',
      minutesUnit: '分钟',
      reviewsUnit: '次',
      allowMemory: '允许写入热记忆',
      allowSkills: '允许创建/修改技能',
      injectSkillExperience: '注入技能经验',
      skillExperienceBudget: '技能经验预算',
      bytesUnit: '字节',
      statusLine: '累计复盘：记忆 {{memory}} 次 · 技能 {{skill}} 次 · 已观察 {{turns}} 轮',
      lastReview: '上次复盘：{{time}}',
      neverReviewed: '还没有复盘过',
      saveFailed: '保存学习设置失败：{{reason}}'
    },
    targets: {
      userLabel: '用户画像',
      userDesc: '身份 · 偏好 · 沟通风格',
      userPlaceholder: '输入要记住的用户信息，如：偏好深色主题、喜欢编辑部风格设计',
      userHint: '用户画像容量 4 KiB；重要度高的条目整理时优先保留。',
      memoryLabel: '项目记忆',
      memoryDesc: '决策 · 约定 · 可复用经验',
      memoryPlaceholder: '输入要记住的项目信息，如：重构方案已定稿，底层用自研 AI 运行时',
      memoryHint: '项目记忆容量 10 KiB，写满后低优先级条目自动归档到长期空间。'
    },
    bodies: {
      namePlaceholder: '空间名称，如：Blog 项目',
      descriptionPlaceholder: '路由描述：什么内容属于这里、何时召回',
      create: '创建空间',
      nameRequired: '请输入空间名称',
      created: '已创建「{{name}}」',
      empty: '暂无记忆空间。模型对话中可通过 memory_space_create 工具创建，或在这里手动创建。',
      active: '激活',
      inactive: '未激活',
      unhealthy: '异常',
      stats: '洞察 {{insights}} · 关系 {{edges}} · 已删 {{deleted}}',
      content: '内容',
      participatesInRecall: '参与召回',
      excludedFromRecall: '不参与召回',
      delete: '删除空间',
      deleteConfirmTitle: '删除这个记忆空间？',
      deleteConfirmDescription: '空间内的记忆、关系和数据库文件都会删除，无法恢复。',
      deleteArchiveBlocked: '归档空间用于热记忆溢出，不能删除',
      deleted: '已删除记忆空间'
    },
    insights: {
      title: '「{{name}}」内容',
      empty: '空间内暂无内容',
      meta: '{{category}} · 重要度 {{importance}} · {{date}}'
    },
    documents: {
      empty:
        '暂无项目档案。模型对话中可通过 memory_document_manage 工具创建设计 / 流程 / 交接文档。',
      updatedAt: '更新于 {{time}} · revision {{revision}}',
      delete: '删除档案',
      deleteConfirmTitle: '删除这篇记忆档案？',
      deleteConfirmDescription: '文档及其 Markdown 文件都会删除，无法恢复。',
      deleted: '已删除记忆档案'
    }
  },
  /* ── skillsSettings ── */
  /* Skills settings page strings. */
  skillsSettings: {
    pageTitle: '技能（Skills）',
    pageDescription:
      '配置全局技能存储目录，子文件夹将作为独立技能加载。技能不会在添加时默认启用：仍在对话输入框下面（或定时任务表单里）选择要用的技能。点卡片可查看 SKILL.md 正文；卡片右下角可编辑或删除。',
    dirSectionTitle: '技能存储目录',
    dirSectionDescription: '每个含 SKILL.md 的子目录即为一个技能',
    dirPlaceholder: '例如：D:\\skills（留空不启用）',
    dirCurrent: '当前已生效：{{path}}',
    listTitle: '已发现的技能（{{count}}）',
    searchPlaceholder: '搜索技能',
    searchNoMatch: '没有匹配的技能',
    detailTitle: '技能内容',
    detailEmpty: '这个技能没有正文内容。',
    detailFailed: '读取技能内容失败',
    detailFailedWithReason: '读取技能内容失败：{{reason}}',
    edit: '编辑',
    delete: '删除',
    editTitle: '编辑技能「{{name}}」',
    editHint:
      'SKILL.md 原文（含 frontmatter）。保存后会原样写回；卡片标题/描述以文件里的 name / description 为准。',
    editPlaceholder: '在此编辑 SKILL.md 原文',
    editLoadFailed: '读取技能原文失败',
    editLoadFailedWithReason: '读取技能原文失败：{{reason}}',
    emptyContent: 'SKILL.md 不能为空',
    saveFailed: '保存技能失败',
    saveFailedWithReason: '保存技能失败：{{reason}}',
    savedSkill: '技能已保存',
    deleteConfirmTitle: '删除技能「{{name}}」？',
    deleteConfirmBody:
      '会删除技能目录「{{id}}」及其中的 SKILL.md，操作不可撤销。请确认目录名与要删的技能一致。',
    listLoadFailed: '读取技能目录失败（目录不存在、没有权限或被占用），请检查后重试。',
    deleteFailed: '删除技能失败',
    deleteFailedWithReason: '删除技能失败：{{reason}}',
    deleted: '技能已删除',
    listTitle_one: '已发现的技能（{{count}}）',
    listTitle_other: '已发现的技能（{{count}}）',
    emptyDescription: '此目录中未发现任何技能，请确保子目录中包含 {{filename}} 文件',
    savedDir: '技能目录已保存',
    clearedDir: '已清空技能目录'
  },
  /* ── mcpSettings (Settings → MCP) ── */
  /* MCP (Model Context Protocol) server management page strings. */
  mcpSettings: {
    pageTitle: 'MCP',
    pageDescription:
      '接入外部 MCP 服务器（stdio 本地进程或 HTTP/SSE 远程地址）。服务器默认只连接、不注入模型：主对话在输入框下面选择要用的服务器；这里勾选的工具作为默认清单（子智能体使用）。状态取最近一次连接结果，需要时点「重新连接」刷新。',
    list: {
      sectionTitle: '服务器',
      newServer: '新增',
      importFile: '导入配置',
      reconnect: '重新连接',
      reconnectDone: '已重新连接 {{count}} 台服务器',
      empty: '还没有 MCP 服务器，点右上角「新增」或「导入配置」接入一台',
      toolCount: '{{count}} 个工具',
      toolCount_one: '{{count}} 个工具',
      toolCount_other: '{{count}} 个工具',
      toolsEnabledCount: '{{total}} 个工具 · 已启用 {{enabled}}',
      edit: '编辑',
      remove: '删除',
      removeConfirmTitle: '删除 MCP 服务器「{{name}}」？',
      removeConfirmBody: '只删除本机的这份配置；不影响该服务器本身。此操作不可撤销。',
      removed: '已删除「{{name}}」',
      enableFailedWithReason: '切换启用状态失败：{{reason}}',
      connectFailed: '连接失败'
    },
    status: {
      ok: '已连接',
      error: '连接失败',
      disabled: '已停用',
      unconfigured: '配置不完整',
      unknown: '未连接'
    },
    /* Field names (shared by the form labels and the detail panel; group labels are plain text without decoration) */
    field: {
      name: '名称',
      namePlaceholder: '如：filesystem / github / postgres',
      nameHint: '工具名前缀取自这里，建议用英文与连字符',
      description: '说明（可选）',
      descriptionPlaceholder: '这台服务器接的是什么，便于以后分辨',
      transport: '连接方式',
      transportHint: '本地命令用 stdio；远程服务用 HTTP（可回退 SSE）',
      command: '命令',
      commandPlaceholder: '如 npx / uvx / node',
      args: '参数',
      argsPlaceholder: '每行一个参数，如：-y',
      argsHint: '每行一个参数，留空表示无参数',
      env: '环境变量',
      envPlaceholder: '如 GITHUB_TOKEN',
      envValuePlaceholder: '值',
      addEnv: '添加环境变量',
      cwd: '工作目录（可选）',
      cwdPlaceholder: '留空则用应用当前目录',
      url: '地址',
      urlPlaceholder: '如 https://example.com/mcp',
      headers: '请求头',
      headerPlaceholder: '如 Authorization',
      headerValuePlaceholder: '值',
      addHeader: '添加请求头',
      timeout: '调用超时（毫秒）',
      timeoutPlaceholder: '留空用默认 60000',
      enabled: '启用',
      enabledHint: '停用后不连接，其工具即刻从工具清单移除',
      tools: '工具',
      toolsAll: '全部启用',
      toolsNone: '全部停用',
      secretsKept: '已保存的值不回显，留空表示不改动'
    },
    transport: {
      stdio: 'stdio（本地命令）',
      http: 'HTTP（远程地址）',
      sse: 'SSE（远程地址）'
    },
    form: {
      createTitle: '新增 MCP 服务器',
      editTitle: '编辑 MCP 服务器：{{name}}',
      toolsCount: '{{total}} 个工具 · 已启用 {{enabled}}',
      test: '测试连接',
      testing: '正在连接…',
      testOk: '连接成功',
      testEmpty: '连接成功，但这台服务器没有暴露工具',
      testFailed: '连接失败'
    },
    messages: {
      saved: '「{{name}}」已保存',
      saveFailedWithReason: '保存失败：{{reason}}',
      loadFailedWithReason: '读取 MCP 服务器失败：{{reason}}',
      importDone: '已导入 {{count}} 台服务器',
      importNone: '没有导入任何服务器',
      importFailedWithReason: '导入失败：{{reason}}',
      importPartial: '部分条目未导入',
      saveHint: '保存后会立即重连这台服务器'
    },
    /** Resource browser (server row "resources" action → modal) */
    resources: {
      open: '浏览资源',
      title: '资源 · {{name}}',
      listTitle: '资源',
      templatesTitle: '资源模板',
      empty: '这台服务器没有暴露资源',
      listFailed: '读取资源失败：{{reason}}',
      loadMore: '加载更多',
      previewTitle: '内容预览',
      previewEmpty: '选择左侧一条资源查看内容',
      emptyContent: '（这条资源没有内容）',
      binaryNote: '二进制内容（{{mime}}，约 {{bytes}} 字节），暂不支持预览'
    }
  },

  /* ── workshopSettings (Plugin Workshop: Settings → Plugin Workshop) ── */
  workshopSettings: {
    pageTitle: '插件工坊',
    pageDescription: '在对话里让助手替你写插件：工坊负责构建、自动验收，通过后装进应用就能用',
    notReady: '工坊当前不可用：请确认 设置 → 插件 里的「AI 助手」处于启用状态',
    actionFailed: '操作失败',
    action: {
      build: '构建',
      verify: '验收',
      publish: '安装并启用',
      update: '更新安装',
      disable: '停用',
      uninstall: '卸载插件',
      export: '导出 zip',
      remove: '删除草稿',
      detail: '详情',
      menu: '更多操作',
      openDir: '打开草稿目录'
    },
    root: {
      title: '插件存放路径',
      pick: '选择文件夹',
      change: '更换文件夹',
      rowEmpty: '尚未选择插件存放路径',
      rowDesc: '所有插件都放在这个文件夹下，每个插件一个子目录',
      saved: '插件存放路径已设为 {{path}}',
      moved: '插件存放路径已设置，{{count}} 个已有插件也搬了过去'
    },
    list: {
      title: '草稿',
      new: '新建草稿',
      empty: '还没有插件。在助手里说「帮我做一个番茄钟插件」，或用右上角「新建草稿」先生成骨架。',
      needRoot: '尚未选择插件存放路径'
    },
    files: '{{count}} 个文件',
    filesSection: '文件（{{count}}）',
    state: {
      enabled: '已启用',
      disabled: '已停用',
      built: '已构建',
      verified: '验收通过',
      verifyFailed: '验收失败 {{failed}}/{{total}}'
    },
    report: {
      title: '验收报告',
      empty: '还没有验收过：点上面的「验收」跑一遍（构建 + 十项检查）',
      hint: '建议：'
    },
    verify: {
      passed: '验收通过（{{count}} 项检查全绿）',
      failed: '验收未通过：{{count}} 项失败'
    },
    build: { ok: '构建完成：{{count}} 个产物文件' },
    publish: { done: '已安装并启用（界面立即生效）' },
    export: { done: '已导出：{{file}}' },
    uninstall: {
      title: '卸载「{{name}}」？',
      body: '卸载会把插件代码从应用里移除（userData 下的插件目录会被删掉）。',
      purge: '同时删除该插件的全部数据（不勾选则数据保留，重装后仍在）'
    },
    remove: {
      title: '删除草稿「{{name}}」？',
      body: '只删除工坊里的源码、构建产物与验收报告；已经装进应用的插件不受影响。'
    },
    template: {
      full: '完整骨架（页面 + 设置页 + AI 工具）',
      page: '独立页面（侧栏菜单 + 路由页面）',
      panel: '设置页（设置 → 助手 下的一页）',
      tool: 'AI 工具（给助手加一个可调用的工具）',
      minimal: '最小骨架'
    },
    create: {
      title: '新建草稿',
      idPlaceholder: '小写 kebab，例如 pomodoro-timer',
      titlePlaceholder: '展示名（例如 番茄钟）',
      note: '生成的是完整骨架：页面、设置页、给助手的 AI 工具、事件推送、卸载清数据都有，用不上的部分交给助手删。'
    }
  },

  /* ── Schedules page (sidebar "Schedules") ── */
  schedulesPage: {
    title: '定时任务',
    description:
      '让助手按计划在指定会话里自动执行任务。任务只在本机运行；错过的触发会跳过、不补跑。',
    refresh: '刷新',
    newTask: '新建任务',
    filterAll: '全部',
    filterEnabled: '启用中',
    filterPaused: '已暂停',
    searchPlaceholder: '搜索任务标题或提示词…',
    summary: '共 {{count}} 个任务 · 下一个触发：{{next}}',
    summaryNoNext: '共 {{count}} 个任务 · 暂无即将触发',
    stateEnabled: '启用中',
    statePaused: '已暂停',
    pause: '暂停',
    resume: '恢复',
    edit: '编辑',
    delete: '删除',
    moreActions: '任务操作',
    runOnce: '立即执行',
    viewRuns: '查看执行记录',
    duplicate: '复制任务',
    empty: '还没有定时任务',
    emptyHint: '创建一个固定会话的定期任务，或直接在会话里让助手帮你建。',
    loadFailed: '加载定时任务失败：{{reason}}',
    actionFailed: '操作失败，请重试',
    deleteTitle: '删除「{{title}}」？',
    deleteBody: '任务与其执行记录会被永久删除，不可撤销。',
    deleteConfirm: '删除',
    cancel: '取消',
    ruleDaily: '每天 {{time}}',
    ruleEvery: '每 {{minutes}} 分钟',
    ruleOnce: '一次性 · {{time}}',
    nextAt: '下次：{{time}}',
    nextNone: '不再触发',
    nextExpired: '已过期',
    lastRunAt: '上次：{{time}} · {{status}}',
    lastNone: '从未执行',
    statusCompleted: '成功',
    statusCancelled: '已取消',
    statusFailed: '失败',
    conversation: '会话：{{title}}',
    conversationUnknown: '会话：{{id}}',
    conversationLabel: '会话',
    runLabel: '运行',
    runInfo: '工具 {{tools}} · 技能 {{skills}} · MCP {{mcp}}',
    followConversation: '跟随会话',
    nextPrefix: '下次',
    /* Relative day labels for the next-run preview (were hardcoded Chinese and leaked into the English UI) */
    relativeToday: '今天 {{time}}',
    relativeTomorrow: '明天 {{time}}',
    relativeYesterday: '昨天 {{time}}',
    /* Summary line: next run plus the task title, with locale-appropriate parentheses */
    nextWithTitle: '{{time}}（{{title}}）',
    /* Duplicate action appends this suffix to the copied task's title */
    copyTitle: '{{title}} 副本',
    /* Model option in the schedule editor: provider name plus provider:model */
    modelOptionLabel: '{{name}}（{{model}}）',
    remainingDays: '{{days}} 天 {{hours}} 小时',
    remainingHours: '{{hours}} 小时 {{minutes}} 分',
    remainingMinutes: '{{minutes}} 分',
    dueNow: '即将执行',
    editorNewTitle: '新建定时任务',
    editorEditTitle: '编辑定时任务',
    editorDesc:
      '到点时，助手会在所选会话里自动发起一轮对话。任务只在本机运行；应用未启动时错过的触发会跳过。',
    fieldConversation: '会话',
    fieldConversationHint: '该任务在所选模式的会话里运行，与当前界面停在哪个模式无关。',
    fieldMode: '模式',
    modeChat: '对话',
    modeWork: '工作',
    modePlugin: '插件',
    fieldModel: '模型',
    modelPlaceholder: '不选则使用默认模型',
    newSessionOption: '新的会话（每次触发新建）',
    newSessionTag: '新的会话',
    fieldWorkspace: '目标工作区',
    fieldPlugin: '目标插件',
    fieldAgentConfig: '本轮启用（可选）',
    fieldToolsHint: '工具：不选则跟随会话/默认',
    fieldSkillsHint: '技能：不选则不启用',
    fieldMcpHint: 'MCP 服务器：不选则不启用',
    fieldAgentConfigHint: '只作用于该任务触发的轮次；不选则跟随目标会话的现有配置。',
    fieldTool: '工具',
    fieldSkill: '技能',
    fieldMcp: 'MCP',
    toolsPlaceholder: '不选则跟随会话/默认',
    skillsPlaceholder: '不选则不启用',
    mcpPlaceholder: '不选则不启用',
    invalidTarget: '请选择目标会话或「新的会话」',
    invalidModel: '所选模型不可用，请在模型设置中确认它已启用',
    fieldWhen: '执行时间',
    whenDaily: '每天',
    whenEvery: '按间隔',
    whenOnce: '一次性',
    fieldTime: '时间',
    fieldMinutes: '间隔（分钟）',
    fieldDateTime: '日期时间',
    fieldPrompt: '任务提示词',
    fieldPromptHint: '建议写清目标、产出位置与格式；到点自动执行时没有人工介入，避免依赖追问。',
    promptPlaceholder:
      '例如：把本周的提交记录与待办整理成周报草稿，写入资料库「周报」文档，并在会话里给出 3 条重点。',
    previewNext: '下次触发：{{time}}',
    create: '创建任务',
    save: '保存修改',
    fieldTitleOptional: '名称（可选）',
    fieldTitle: '名称',
    titlePlaceholder: '给任务起一个名字',
    titleRequired: '请填写任务名称',
    saved: '已保存',
    created: '任务已创建',
    saving: '保存中…',
    invalidPrompt: '请填写任务提示词',
    invalidMinutes: '间隔需在 5–10080 分钟之间',
    invalidTime: '请填写有效的时间',
    invalidConversation: '请选择一个会话',
    runsTitle: '执行记录',
    runsDesc: '永久保存，不会自动清理。',
    runsEmpty: '还没有执行记录',
    runPanelProcess: '过程',
    runPanelArtifacts: '产物',
    runPanelDuration: '{{seconds}} 秒',
    runPanelTokens: '{{count}} tokens',
    runPanelConversation: '会话 #{{topicId}}',
    runPanelNoSteps: '这一轮没有工具调用',
    runPanelNoArtifacts: '这一轮没有产出文件',
    runPanelDeliverable: '交付文件',
    runPanelOpenConversation: '打开会话',
    runPanelOpen: '打开',
    runPanelClose: '关闭',
    runPanelNoDuration: '时长未知',
    runRowHint: '查看执行详情',
    runPanelRunOrdinal: '第 {{index}} / {{total}} 次',
    runPanelSwitch: '切换执行',
    runPanelRerun: '重新运行',
    runPanelRerunHint: '按任务当前的配置重新执行，并覆盖这次记录的数据',
    runPanelRerunRunning: '正在重新运行…',
    runPanelRerunTitle: '重新运行这次任务？',
    runPanelRerunBody:
      '将按任务当前的配置重新执行一次，并用新的结果覆盖这条执行记录（状态、耗时、过程、产物、会话都会更新），记录本身不会新增。此操作无法撤销。',
    runPanelRerunConfirm: '重新运行',
    runPanelRerunDone: '已重新运行，执行记录已更新',
    runPanelRerunFailed: '重新运行失败，原记录未被覆盖',
    runPanelRerunBlocked: '会话正在执行其他任务，或目标会话已不可用，本次未执行，原记录保持不变',
    runPanelRerunTargetGone:
      '目标会话或工作区已被删除，无法重新运行。请编辑任务，重新选择目标后再试',
    runPanelRerunRecordGone: '任务或这条执行记录已不存在（可能所属会话已被删除）',
    conversationMissing: '该会话已被删除，无法打开',
    runStepsCount: '{{count}} 步',
    runArtifactsCount: '{{count}} 个产物',
    runsCount: '共 {{count}} 条',
    runsLoadMore: '加载更多',
    runsStatusCompleted: '成功',
    runsStatusCancelled: '已取消',
    runsStatusFailed: '失败',
    noTopics: '当前工作区还没有会话，先创建一个会话再新建任务。'
  },

  /* ── Settings → Web search page ── */
  searchSettings: {
    pageTitle: '联网搜索',
    pageDescription:
      '为助手选择联网搜索引擎。配置只保存在本机；未配置时不会向模型提供联网搜索工具。',
    sectionServices: '搜索引擎',
    sectionServicesDesc: '单选默认引擎 · 未配置时联网搜索不可用',
    sectionBehavior: '行为',
    sectionBehaviorDesc: '只影响搜索行为',
    noEngineTitle: '联网搜索未启用',
    noEngineDesc:
      '未配置或未选择搜索引擎时，助手无法联网搜索，只能抓取网页正文。配置任一引擎并测试通过后即可使用。',
    deepseekName: 'DeepSeek 搜索',
    deepseekDesc: '由 DeepSeek 提供的网页搜索',
    tavilyName: 'Tavily',
    tavilyDesc: '为智能体优化的网页搜索 · 每月 1000 次免费额度',
    currentDefault: '当前默认',
    connected: '已连接',
    notConfigured: '未配置',
    reuseHint: '「设置 → 模型」里已配置同厂商密钥，可填入相同密钥复用。',
    test: '测试',
    configure: '配置',
    clearKey: '清除密钥',
    testing: '测试中…',
    testingShort: '测试中',
    testSuccess: '连接成功（{{ms}}ms）',
    testFailed: '连接失败：{{reason}}',
    includeContent: '请求正文摘要',
    includeContentHint: '结果更完整，但会占用更多上下文、等待更久。',
    saveFailed: '保存失败',
    saveSuccess: '密钥已保存',
    clearSuccess: '已清除密钥',
    clearConfirmTitle: '清除 {{name}} 的密钥？',
    clearConfirmBody: '清除后该引擎不可用；若它是默认引擎，联网搜索将不可用，直到配置其他引擎。',
    loadFailed: '加载搜索设置失败：{{reason}}',
    configTitle: '配置 {{name}}',
    configDesc: '填入密钥即可启用；保存前会先测试是否可用。',
    keyLabel: '密钥',
    keyPlaceholder: '粘贴密钥',
    keyEmpty: '请填入密钥',
    keyInvalid: '密钥不能包含空格',
    keyHelp: '还没有密钥？{{link}}',
    keyHelpLink: '去获取',
    saveAndTest: '保存并测试',
    cancel: '取消',
    notConfiguredHint: '先配置密钥后才能设为默认。',
    defaultChanged: '已设为默认搜索引擎',
    errorLabels: {
      'not-configured': '密钥未配置',
      unauthorized: '密钥无效或已过期',
      'rate-limited': '搜索服务限流',
      timeout: '请求超时',
      network: '网络错误',
      'provider-error': '搜索服务错误',
      'invalid-response': '返回内容无法解析',
      'invalid-query': '搜索词无效',
      'invalid-key': '密钥格式不正确',
      'save-failed': '保存失败'
    }
  }
}
