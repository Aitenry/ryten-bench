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
      doc: '文档',
      docLibrary: '文档库',
      todo: '待办',
      wiki: '知识库',
      directory: '目录',
      graph: '知识图谱',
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
      root: '笔记',
      docWithId: '文档 {{id}}',
      todoWithId: '待办 {{id}}'
    },
    /* Form field labels and placeholders */
    field: {
      title: '标题',
      summary: '摘要',
      tags: '标签',
      cover: '封面',
      coverImage: '封面图片',
      coverAlt: '封面',
      dueDate: '截止日期',
      priority: '优先级',
      status: '状态',
      category: '分类',
      startTime: '开始时间',
      completedTime: '完成时间',
      createdTime: '创建时间',
      updatedTime: '更新时间',
      directoryName: '目录名称',
      tagPlaceholder: '输入标签后按回车添加',
      tagPlaceholderMore: '继续添加…',
      selectImage: '选择图片',
      changeImage: '更换图片',
      uploadImage: '上传图片',
      removeImage: '移除图片'
    },
    /* Left document tree */
    tree: {
      createNamed: '新建{{name}}'
    },
    /* Search within the tree */
    search: {
      placeholder: '搜索文档 / 待办 / 知识库',
      noResults: '无匹配结果',
      /* Inline hint when the keyword (SQL) leg of hybrid search failed: results may be incomplete */
      degraded: '关键词检索暂不可用，结果可能不完整'
    },
    /* Documents */
    doc: {
      untitled: '未命名文档',
      create: '新建文档',
      import: '导入文档',
      importing: '正在导入文档...',
      importSuccess: '文档导入成功',
      importFailed: '导入文档失败',
      importFailedWithReason: '导入文档失败：{{reason}}',
      creating: '正在创建文档...',
      createSuccess: '文档创建成功',
      createFailed: '创建文档失败',
      delete: '删除文档',
      deleteHard: '彻底删除',
      deleteTitle: '确定要删除文档「{{name}}」吗？',
      deleting: '正在删除文档...',
      deleteSuccess: '文档已删除',
      deleteFailed: '删除文档失败',
      archiveToOtherDir: '归档到其他目录',
      archiveToWiki: '归档到知识库',
      createdAt: '创建于 {{date}}',
      titleWithId: '文档 {{id}}',
      notFound: '文档不存在或已被删除',
      empty: '暂无文档',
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
      addTitle: '添加待办事项',
      editTitle: '待办事项详情',
      titlePlaceholder: '请输入待办事项标题',
      categoryPlaceholder: '请输入分类',
      contentPlaceholder: '写点什么…支持 Markdown（# 标题、- 列表、``` 代码块）',
      creating: '正在添加待办事项...',
      createSuccess: '待办事项添加成功',
      createFailed: '添加待办事项失败',
      saving: '正在保存待办...',
      updated: '待办已更新',
      saveFailed: '保存待办失败',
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
      empty: '暂无待办',
      notFound: '待办不存在或已被删除',
      /* Task dependency editor (a task depends on prerequisite tasks) */
      dependency: {
        dependsOn: '依赖',
        placeholder: '选择前置任务',
        addFailed: '添加依赖失败',
        removeFailed: '移除依赖失败'
      }
    },
    /* Wikis */
    wiki: {
      create: '新建知识库',
      edit: '编辑知识库',
      titlePlaceholder: '知识库标题',
      summaryPlaceholder: '知识库摘要',
      creating: '正在创建知识库...',
      createSuccess: '知识库创建成功！',
      createFailed: '创建知识库失败',
      saving: '正在保存知识库...',
      updated: '知识库已更新',
      saveFailed: '保存知识库失败',
      delete: '删除知识库',
      deleteTitle: '确定要删除知识库「{{name}}」吗？',
      deleteContent: '删除后知识库及其目录结构将被移除，目录中的文档不会被删除。',
      deleting: '正在删除知识库...',
      deleted: '知识库已删除',
      deleteFailed: '删除知识库失败',
      empty: '暂无知识库',
      notFound: '知识库不存在或已被删除'
    },
    /* Wiki directories */
    dir: {
      create: '新建目录',
      createChild: '新建子目录',
      createSubTitle: '在「{{name}}」下新建目录',
      renameTitle: '重命名目录',
      defaultName: '新目录',
      creating: '正在创建目录...',
      createSuccess: '目录创建成功！',
      saving: '正在保存目录...',
      saved: '目录已保存',
      saveFailed: '保存目录失败',
      delete: '删除目录',
      deleteTitle: '确定要删除目录「{{name}}」吗？',
      deleteContent: '目录中的文档不会被删除，只会与目录解除关联。',
      deleting: '正在删除目录...',
      deleteSuccess: '目录已删除',
      deleteFailed: '删除目录失败',
      removeDoc: '从目录移除',
      removeDocTitle: '从「{{dir}}」移除「{{name}}」？',
      removeDocContent: '仅解除目录关联，文档本身不会被删除。',
      removing: '正在移除...',
      removed: '已从目录移除',
      removeFailed: '移除失败'
    },
    /* Knowledge graph entry */
    graph: {
      view: '查看图谱'
    },
    /* Save status bar for the document / to-do editor */
    editor: {
      saving: '保存中…',
      unsaved: '未保存',
      saved: '已保存',
      savedWithTime: '已保存 {{time}}',
      hint: 'Ctrl+S 立即保存 · 编辑后自动保存'
    },
    /* Right-hand outline panel */
    outline: {
      title: '大纲',
      empty: '暂无标题',
      wordCount: '字数',
      created: '创建',
      updated: '更新'
    },
    /* Home dashboard */
    dashboard: {
      greetingNight: '夜深了',
      greetingMorning: '早上好',
      greetingAfternoon: '下午好',
      greetingEvening: '晚上好',
      welcomeBack: '{{greeting}}，欢迎回来',
      /* dayjs date format: Chinese keeps the year/month/day wording; English uses the local customary order */
      dateFormat: 'YYYY 年 M 月 D 日 dddd',
      subtitle: '从左侧文档树选择内容，或快速新建开始记录',
      recentUpdate: '最近更新 {{date}}',
      pendingTodos: '未完成待办',
      overdueCount_one: '{{count}} 项已逾期',
      overdueCount_other: '{{count}} 项已逾期',
      noOverdue: '无逾期',
      wikiSubtitle: '知识沉淀与归档',
      todoSection: '待办事项',
      recentDocsSection: '最近文档',
      noPendingTodos: '暂无未完成的待办',
      noDocsHint: '暂无文档，点击「新建文档」开始写作'
    },
    /* Archive document dialog */
    archive: {
      title: '归档「{{name}}」到知识库目录',
      ok: '归档',
      stepWiki: '1. 选择知识库',
      stepDirectory: '2. 选择目录',
      selectWikiFirst: '请先选择知识库',
      noDirectories: '该知识库暂无目录',
      archiving: '正在归档文档...',
      success: '文档归档成功！',
      failed: '归档文档失败'
    },
    /* Document properties dialog */
    props: {
      title: '文档属性',
      titleWithDoc: '属性 · {{name}}',
      summaryPlaceholder: '一句话描述这篇文档…'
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
      noData: '该知识库还没有图谱数据',
      startBuild: '开始构建图谱',
      noSelection: '点击图谱中的节点查看详情'
    },
    toolbar: {
      stats: '实体 {{entityCount}} | 关系 {{relationCount}}',
      searchPlaceholder: '搜索实体...',
      allDocs: '全部文档',
      noDocs: '暂无文档',
      appendModalTitle: '选择文档追加到图谱',
      appendHint_one: '已加入图谱的文档将不会显示在列表中（{{count}} 篇已加入）',
      appendHint_other: '已加入图谱的文档将不会显示在列表中（{{count}} 篇已加入）',
      appendSearchPlaceholder: '搜索并选择文档...',
      allDocsAdded: '所有文档均已加入图谱',
      appendConfirm: '确认追加'
    },
    build: {
      confirmTitle: '确认构建图谱',
      confirmContent: '将为知识库「{{title}}」重新构建知识图谱，已有图谱数据将被清除。确定继续吗？',
      confirmOk: '确定构建',
      startFailed: '启动构建失败: {{reason}}',
      completed: '图谱构建完成！实体 {{entityCount}}，关系 {{relationCount}}',
      failed: '图谱构建失败: {{reason}}'
    },
    progress: {
      overallProgress: '整体进度',
      entityLabel: '实体',
      relationLabel: '关系',
      documentsProcessed: '已处理 {{processed}}/{{total}} 篇文档',
      chunksProcessed: '已处理 {{processed}}/{{total}} 个文本块'
    },
    detail: {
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
        '仅当知识库文档总数不超过此阈值时才执行 Gleaning，超出则跳过以节省时间',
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
