/**
 * notes plugin entries (Simplified Chinese = `source language`).
 *
 * Top-level keys are **identical** to the central entries (`notes` notes UI / `graph` graph view /
 * `graphSettings` graph settings page); only the location changed from
 * src/renderer/src/i18n/locales/ to the plugin directory:
 * the plugin registers them install-time via
 * `ctx.use('i18n').addResources('translation', notesLocales)`,
 * and disabling the plugin stops registering these keys (they are no longer unconditionally bundled
 * into the initial screen by the central entries).
 */
export const notesZhCN = {
  /* ── notes (formerly locales/zh-CN/home.ts) ── */
  /* "notes" module entries (notes home / document tree / document and to-do editor / preview dialog).
     Naming convention: t('notes.<group>.<key>'); keys are always camelCase and contain no Chinese. */
  notes: {
    /* Nouns (shared by tree section titles, search groups, stat blocks and the breadcrumb fallback) */
    term: {
      library: '资料库',
      properties: '属性'
    },
    /* To-do / document status names */
    status: {
      pending: '待办',
      doing: '进行中',
      done: '已完成'
    },
    /* Breadcrumb */
    breadcrumb: {
      docWithId: '文档 {{id}}',
      todoWithId: '待办 {{id}}'
    },
    /* Form field labels and placeholders */
    field: {
      title: '标题',
      summary: '摘要',
      tags: '标签',
      cover: '封面',
      coverAlt: '封面',
      dueDate: '截止日期',
      priority: '优先级',
      status: '状态',
      tagPlaceholder: '输入标签后按回车添加',
      tagPlaceholderMore: '继续添加…',
      changeImage: '更换图片',
      uploadImage: '上传图片',
      removeImage: '移除图片',
      coverUploadHint: '点击选择图片，选择后可拖动裁剪'
    },
    crop: {
      title: '裁剪封面',
      hint: '拖动图片调整位置，使用滑块或 − / + 缩放；框内区域将作为封面',
      zoom: '缩放',
      zoomIn: '放大',
      zoomOut: '缩小',
      reset: '重置',
      apply: '使用此图片',
      loading: '正在加载图片…',
      loadFailed: '图片加载失败，请重新选择'
    },
    /* Search within the tree */
    search: {
      noResults: '无匹配结果'
    },
    /* Documents */
    doc: {
      untitled: '未命名文档',
      create: '新建文档',
      creating: '正在创建文档...',
      createSuccess: '文档创建成功',
      createFailed: '创建文档失败',
      delete: '删除文档',
      deleteTitle: '确定要删除文档「{{name}}」吗？',
      createdAt: '创建于 {{date}}',
      notFound: '文档不存在或已被删除',
      propsSaved: '文档属性已保存',
      propsSaveFailed: '保存文档属性失败',
      flushFailed: '切换文档时保存失败，刚才的修改可能没有保存',
      export: '导出 Markdown',
      exporting: '正在导出…',
      exportSuccess: '已导出 Markdown',
      exportCanceled: '已取消导出',
      exportFailed: '导出 Markdown 失败'
    },
    /* To-dos */
    todo: {
      untitled: '未命名待办',
      create: '新建待办',
      editTitle: '待办事项详情',
      titlePlaceholder: '请输入待办事项标题',
      contentPlaceholder: '写点什么…支持 Markdown（# 标题、- 列表、``` 代码块）',
      creating: '正在添加待办事项...',
      createSuccess: '待办事项添加成功',
      createFailed: '添加待办事项失败',
      saving: '正在保存待办...',
      updated: '待办已更新',
      saveFailed: '保存待办失败',
      delete: '删除待办',
      deleteTitle: '确定要删除这条待办吗？',
      actionStart: '开始任务',
      actionComplete: '标记完成',
      actionReactivate: '重新激活',
      updatingStatus: '正在更新状态...',
      markedDoing: '已标记为进行中',
      reactivated: '已重新激活',
      statusUpdateFailed: '更新状态失败',
      priority: '优先级 P{{level}}',
      duePrefix: '截止 ',
      overduePrefix: '已逾期 · ',
      metaCreated: '创建 {{time}}',
      metaUpdated: '更新 {{time}}',
      metaStarted: '开始 {{time}}',
      metaCompleted: '完成 {{time}}',
      notFound: '待办不存在或已被删除',
      /* Task dependency editor (a task depends on prerequisite tasks) */
      dependency: {
        dependsOn: '依赖',
        placeholder: '选择前置任务',
        addFailed: '添加依赖失败',
        removeFailed: '移除依赖失败'
      }
    },
    /* Save status bar for the document / to-do editor */
    editor: {
      saving: '保存中…',
      unsaved: '未保存',
      saved: '已保存',
      savedWithTime: '已保存 {{time}}',
      hint: '{{shortcut}} 立即保存 · 编辑后自动保存'
    },
    /* Right-hand outline panel */
    outline: {
      title: '大纲',
      empty: '暂无标题',
      wordCount: '字数',
      created: '创建',
      updated: '更新'
    },
    /* Quiet-style library browser (folder cards, note cards, grid/list views) */
    library: {
      create: '新建',
      more: '更多操作',
      viewGraph: '知识图谱',
      viewLibraryGraph: '打开资料库图谱',
      graphBreadcrumb: '知识图谱',
      search: '搜索',
      refresh: '刷新资料库',
      viewMenu: '视图与排序',
      view: '视图',
      viewGrid: '网格',
      viewList: '列表',
      sortBy: '排序方式',
      sortManual: '手动顺序',
      sortModified: '最近修改',
      sortCreated: '创建日期',
      sortTitle: '标题',
      foldersFirst: '文件夹优先',
      columns: {
        title: '标题',
        modified: '修改时间',
        created: '创建时间'
      },
      itemCount_one: '{{count}} 项',
      itemCount_other: '{{count}} 项',
      wordCount_one: '{{count}} 字',
      wordCount_other: '{{count}} 字',
      updatedAt: '修改于 {{date}}',
      dueAt: '截止 {{date}}',
        loading: '正在加载…',
        loadFailed: '加载资料库失败',
        switchLibrary: '切换资料库',
        libraryName: '资料库名称',
        libraryNamePlaceholder: '例如：工作资料库',
        newLibrary: '新建资料库',
        newLibraryEllipsis: '新建资料库…',
        newLibraryDesc: '每个资料库拥有独立的目录树、文档、待办、搜索范围与视图设置。',
        createLibrary: '创建资料库',
        manageLibraries: '管理资料库',
        manageLibrariesDesc: '切换、创建或删除资料库。删除后该资料库下的目录、文档与待办将一并移除。',
        current: '当前',
        deleteLibrary: '删除资料库',
        renameLibrary: '重命名资料库',
        lastLibraryHint: '至少保留一个资料库',
        deleteLibraryTitle: '确定要删除资料库「{{name}}」吗？',
        deleteLibraryContent: '资料库下的所有目录、文档与待办都会被永久删除，无法恢复。',
        libraryMeta: '{{folders}} 个目录 · {{items}} 项',
        searchPlaceholder: '搜索资料库…',
        emptyTreeHint: '这个资料库还是空的\n点击右上角 + 创建文档、待办或目录',
        emptyLibraryTitle: '「{{name}}」还是空的',
        emptyLibraryHint: '新建文档、待办或目录，开始整理这个资料库',
        emptyFolderTitle: '这个目录还是空的',
        emptyFolderHint: '在这个目录中新建文档、待办或子目录',
        newFolder: '新建目录',
        createContent: '新建内容',
        newFolderDesc: '新目录会创建在当前目录下，可继续放入文档、待办和子目录。',
        editProperties: '编辑属性',
        editFolder: '编辑目录',
        editFolderDesc: '修改目录名称、描述与标签；目录中的内容不受影响。',
        createFolder: '创建目录',
        folderName: '目录名称',
        folderNamePlaceholder: '例如：2027 预算',
        folderSummary: '目录描述',
        folderSummaryPlaceholder: '一句话描述这个目录…',
        deleteFolder: '删除',
        deleteFolderTitle: '确定要删除目录「{{name}}」吗？',
        deleteFolderContent: '默认会将目录下的所有子目录、文档和待办移到上一级目录，不会被删除。',
        deleteFolderContentsOption: '删除目录下的所有内容',
        deleteFolderContentsHint: '将永久删除该目录、所有子目录，以及其中的全部文档和待办，无法恢复。',
        deleteFolderMoveHint: '目录下的所有子目录、文档和待办会移到上一级目录。',
        folderCreated: '已创建目录「{{name}}」',
        folderUpdated: '目录已更新',
        folderSaveFailed: '保存目录失败',
        folderDeleted: '已删除目录「{{name}}」，内容已移到上一级目录',
        folderDeletedWithContents: '已删除目录「{{name}}」及其全部内容',
        folderDeleteFailed: '删除目录失败',
        libraryCreated: '已创建资料库「{{name}}」',
        libraryCreateFailed: '创建资料库失败',
        libraryDeleted: '已删除资料库「{{name}}」',
        libraryDeleteFailed: '删除资料库失败',
        libraryUpdated: '资料库已重命名为「{{name}}」',
        libraryUpdateFailed: '重命名资料库失败',
        expandFolder: '展开目录',
        collapseFolder: '收起目录'
      },
    /* Document properties dialog */
    props: {
      title: '文档属性',
      titleWithDoc: '属性 · {{name}}',
      summaryPlaceholder: '写一句简短摘要…'
    },
    /* Document preview dialog */
    preview: {
      doc: '文档预览',
      empty: '暂无内容'
    }
  },

  /* ── graph (formerly locales/zh-CN/graph.ts) ── */
  /* "graph" module entries: graph view, toolbar, entity details, build progress and canvas. */
  graph: {
    /* Display names for entity types (keys map one-to-one to ENTITY_TYPE_LABEL_KEYS in renderer/types.ts) */
    entityType: {
      person: '人物',
      organization: '组织',
      concept: '概念',
      event: '事件',
      location: '地点',
      other: '其他',
      technology: '技术',
      product: '产品',
      system: '体系',
      document: '文档',
      standard: '标准',
      facility: '设施',
      substance: '物质',
      process: '流程',
      role: '角色',
      skill: '技能',
      measure: '指标',
      artifact: '物品',
      creature: '生物',
      realm: '等级'
    },
    /* Display names for relation types (same as above, matching RELATION_TYPE_LABEL_KEYS) */
    relationType: {
      contains: '包含',
      part_of: '属于',
      is_a: '是一种',
      located_in: '位于',
      depends_on: '依赖于',
      related_to: '相关于',
      leads_to: '导致',
      uses: '使用',
      creates: '创建',
      produces: '生产',
      operates: '运营',
      owns: '拥有',
      acquires: '获得',
      belongs_to: '归属于',
      governs: '监管',
      monitors: '监测',
      employs: '雇用',
      mentors: '指导',
      friend_of: '朋友',
      enemy_of: '敌人',
      loves: '爱慕',
      family_of: '亲属',
      fights: '战斗',
      kills: '击杀'
    },
    empty: {
      noData: '当前范围还没有图谱数据',
      startBuild: '开始构建图谱',
      noSelection: '点击图谱中的节点查看详情'
    },
    toolbar: {
      back: '返回',
      stats: '{{entityCount}} 个实体 · {{relationCount}} 条关系',
      searchPlaceholder: '搜索实体...',
      allDocs: '全部文档',
      noDocs: '暂无文档',
      appendDocs: '追加文档',
      rebuildGraph: '重新构建图谱',
      appendModalTitle: '选择文档追加到图谱',
      appendHint_one: '已加入图谱的文档将不会显示在列表中（{{count}} 篇已加入）',
      appendHint_other: '已加入图谱的文档将不会显示在列表中（{{count}} 篇已加入）',
      appendSearchPlaceholder: '搜索并选择文档...',
      allDocsAdded: '所有文档均已加入图谱',
      appendConfirm: '确认追加'
    },
    build: {
      confirmTitle: '确认构建图谱',
      confirmContent: '将为「{{title}}」重新构建知识图谱，已有图谱数据将被清除。确定继续吗？',
      confirmOk: '确定构建',
      startFailed: '启动构建失败: {{reason}}',
      completed: '图谱构建完成！实体 {{entityCount}}，关系 {{relationCount}}',
      failed: '图谱构建失败: {{reason}}'
    },
    progress: {
      overallProgress: '整体进度',
      minimize: '最小化',
      entityLabel: '实体',
      relationLabel: '关系',
      documentsProcessed: '已处理 {{processed}}/{{total}} 篇文档',
      chunksProcessed: '已处理 {{processed}}/{{total}} 个文本块'
    },
    detail: {
      panelTitle: '实体详情',
      confidence: '置信度: {{percent}}%',
      description: '描述',
      aliases: '别名',
      sourceDocs_one: '来源文档 ({{count}})',
      sourceDocs_other: '来源文档 ({{count}})',
      docFallback: '文档 #{{id}}',
      relatedRelations_one: '关联关系 ({{count}})',
      relatedRelations_other: '关联关系 ({{count}})',
      noRelations: '暂无关联关系',
      /* Relation row: Chinese words join the arrow directly, English needs spaces on both sides */
      relationLine: '--{{relation}}→',
      createdAt: '创建时间',
      updatedAt: '更新时间'
    },
    canvas: {
      tooltipDescription: '描述：{{description}}',
      /* Three-part concatenation for the edge tooltip: no spaces in Chinese, spaces in English */
      edgeTooltip: '{{source}}{{relation}}{{target}}',
      showIsolated_one: '显示 {{count}} 个孤点',
      showIsolated_other: '显示 {{count}} 个孤点',
      hideIsolated_one: '隐藏 {{count}} 个孤点',
      hideIsolated_other: '隐藏 {{count}} 个孤点',
      isolatedHidden_one: '已隐藏 {{count}} 个孤点',
      isolatedHidden_other: '已隐藏 {{count}} 个孤点'
    }
  },

  /* ── graphSettings (formerly locales/zh-CN/graphSettings.ts) ── */
  /* Graph settings page entries. */
  graphSettings: {
    pageTitle: '图谱构建设置',
    pageDescription: '管理知识图谱构建参数与默认模型配置',
    build: {
      sectionTitle: '构建参数',
      maxConcurrencyTitle: '最大并发 LLM 调用数',
      maxConcurrencyDescription:
        '构建知识图谱时同时进行的 LLM 请求数量，值越大构建越快但对 API 压力也越大',
      gleaningTitle: 'Gleaning 二次扫描',
      gleaningDescription: '实体抽取后再扫描一次，确保遗漏的实体也被发现',
      gleaningThresholdTitle: 'Gleaning 文档数阈值',
      gleaningThresholdDescription:
        '仅当资料库文档总数不超过此阈值时才执行 Gleaning，超出则跳过以节省时间',
      chunkSizeTitle: '文本分块大小',
      chunkSizeDescription: 'Markdown 文本按标题层级分块时每块的最大字符数'
    },
    model: {
      sectionTitle: '默认模型',
      graphModelTitle: '图谱构建使用模型',
      graphModelDescription: '构建知识图谱时默认使用的大模型，留空则使用供应商默认设置',
      graphModelPlaceholder: '使用供应商默认设置',
      embeddingTitle: 'Embedding 模型',
      embeddingDescription: '用于文本向量化嵌入的模型，仅显示标记为嵌入标签的供应商',
      embeddingPlaceholder: '未设置 Embedding 模型',
      embeddingEmpty: '暂无 Embedding 模型，请先在模型设置中添加'
    },
    index: {
      sectionTitle: '知识索引',
      description:
        '文档会按标题分块并写入向量，图谱实体的名称/别名/描述也会向量化；未配置 Embedding 模型时仅使用关键词检索。',
      modelLabel: '当前模型：{{model}}',
      notConfigured: '未配置 Embedding 模型，语义检索不可用，搜索会退化为关键词匹配。',
      stats: '{{documents}} 篇文档 · {{chunks}} 个分块 · {{embedded}} 个已向量化',
      cacheStats: '内容寻址缓存：{{cached}} 条向量',
      entityStats: '图谱实体：{{indexed}}/{{entities}} 已向量化',
      error: '索引错误：{{error}}',
      rebuilding: '正在重建索引（后台运行，可继续使用应用）…',
      busy: '索引任务进行中…',
      lastRun: '上次索引：{{time}}',
      neverRun: '尚未建立索引',
      rebuild: '重建索引',
      rebuildConfirmTitle: '重建知识索引',
      rebuildConfirmContent:
        '将清空现有分块与向量并重新索引全部文档。Embedding 调用可能产生费用，确定继续？',
      rebuildStarted: '索引重建已在后台开始',
      rebuildNotConfigured: '请先在“默认模型”中配置 Embedding 模型',
      rebuildAlreadyRunning: '索引任务已在运行',
      rebuildFailed: '重建索引失败：{{reason}}',
      refresh: '刷新状态'
    }
  }
}
