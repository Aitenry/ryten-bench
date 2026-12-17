import type { notesZhCN } from '../zh-CN/notes'

/** `typeof notesZhCN` constraint: keys align one-to-one with the Chinese source language, so a missing or extra key fails at compile time */
export const notesEnUS: typeof notesZhCN = {
  /* ── notes (formerly locales/en-US/home.ts) ── */
  /* Notes module (notes dashboard / document tree / document & todo editors / preview modals).
     Keep key names identical to the zh-CN source of truth. */
  notes: {
    /* Nouns (shared by tree section titles, search groups, stat blocks, breadcrumb fallbacks) */
    term: {
      library: 'Library',
      properties: 'Properties'
    },
    /* Todo / document status names */
    status: {
      pending: 'To do',
      doing: 'In progress',
      done: 'Done'
    },
    /* Breadcrumb */
    breadcrumb: {
      docWithId: 'Document {{id}}',
      todoWithId: 'Todo {{id}}'
    },
    /* Form field labels and placeholders */
    field: {
      title: 'Title',
      summary: 'Summary',
      tags: 'Tags',
      cover: 'Cover',
      coverAlt: 'Cover',
      dueDate: 'Due date',
      priority: 'Priority',
      status: 'Status',
      tagPlaceholder: 'Type a tag and press Enter',
      tagPlaceholderMore: 'Add another…',
      changeImage: 'Change image',
      uploadImage: 'Upload image',
      removeImage: 'Remove image',
      coverUploadHint: 'Click to choose an image, then drag to crop'
    },
    crop: {
      title: 'Crop cover',
      hint: 'Drag the image to reposition, and use the slider or − / + to zoom; the framed area becomes the cover',
      zoom: 'Zoom',
      zoomIn: 'Zoom in',
      zoomOut: 'Zoom out',
      reset: 'Reset',
      apply: 'Use image',
      loading: 'Loading image…',
      loadFailed: 'Failed to load image, please choose again'
    },
    /* In-tree search */
    search: {
      noResults: 'No matches'
    },
    /* Documents */
    doc: {
      untitled: 'Untitled document',
      create: 'New document',
      creating: 'Creating document...',
      createSuccess: 'Document created',
      createFailed: 'Failed to create document',
      delete: 'Delete document',
      deleteTitle: 'Delete "{{name}}"?',
      createdAt: 'Created {{date}}',
      notFound: 'Document not found or deleted',
      propsSaved: 'Document properties saved',
      propsSaveFailed: 'Failed to save document properties',
      flushFailed: 'Saving on document switch failed — recent edits may not be saved',
      export: 'Export Markdown',
      exporting: 'Exporting…',
      exportSuccess: 'Markdown exported',
      exportCanceled: 'Export canceled',
      exportFailed: 'Failed to export Markdown'
    },
    /* Todos */
    todo: {
      untitled: 'Untitled todo',
      create: 'New todo',
      editTitle: 'Todo details',
      titlePlaceholder: 'Enter a todo title',
      contentPlaceholder: 'Write something… Markdown supported (# heading, - list, ``` code block)',
      creating: 'Adding todo...',
      createSuccess: 'Todo added',
      createFailed: 'Failed to add todo',
      saving: 'Saving todo...',
      updated: 'Todo updated',
      saveFailed: 'Failed to save todo',
      delete: 'Delete todo',
      deleteTitle: 'Delete this todo?',
      actionStart: 'Start task',
      actionComplete: 'Mark complete',
      actionReactivate: 'Reactivate',
      updatingStatus: 'Updating status...',
      markedDoing: 'Marked as in progress',
      reactivated: 'Reactivated',
      statusUpdateFailed: 'Failed to update status',
      priority: 'Priority P{{level}}',
      duePrefix: 'Due ',
      overduePrefix: 'Overdue · ',
      metaCreated: 'Created {{time}}',
      metaUpdated: 'Updated {{time}}',
      metaStarted: 'Started {{time}}',
      metaCompleted: 'Completed {{time}}',
      notFound: 'Todo not found or deleted',
      /* Task dependency editor (a task depends on prerequisite tasks) */
      dependency: {
        dependsOn: 'Depends on',
        placeholder: 'Select prerequisite tasks',
        addFailed: 'Failed to add the dependency',
        removeFailed: 'Failed to remove the dependency'
      }
    },
    /* Save status bar of the document / todo editors */
    editor: {
      saving: 'Saving…',
      unsaved: 'Unsaved',
      saved: 'Saved',
      savedWithTime: 'Saved {{time}}',
      hint: '{{shortcut}} to save now · auto-save after editing'
    },
    /* Right outline panel */
    outline: {
      title: 'Outline',
      empty: 'No headings',
      wordCount: 'Words',
      created: 'Created',
      updated: 'Updated'
    },
    /* Quiet-style library browser (folder cards, note cards, grid/list views) */
    library: {
      create: 'New',
      more: 'More actions',
      viewGraph: 'Knowledge graph',
      viewLibraryGraph: 'Open library graph',
      graphBreadcrumb: 'Knowledge graph',
      search: 'Search',
      refresh: 'Refresh library',
      viewMenu: 'View and sort',
      view: 'View',
      viewGrid: 'Grid',
      viewList: 'List',
      sortBy: 'Sort by',
      sortManual: 'Manual order',
      sortModified: 'Last modified',
      sortCreated: 'Date created',
      sortTitle: 'Title',
      foldersFirst: 'Folders first',
      columns: {
        title: 'Title',
        modified: 'Date modified',
        created: 'Date created'
      },
      itemCount_one: '{{count}} item',
      itemCount_other: '{{count}} items',
      wordCount_one: '{{count}} word',
      wordCount_other: '{{count}} words',
      updatedAt: 'Modified {{date}}',
      dueAt: 'Due {{date}}',
        loading: 'Loading…',
        loadFailed: 'Failed to load the library',
        switchLibrary: 'Switch library',
        libraryName: 'Library name',
        libraryNamePlaceholder: 'e.g. Work library',
        newLibrary: 'New library',
        newLibraryEllipsis: 'New library…',
        newLibraryDesc: 'Each library has its own folder tree, documents, todos, search scope and view preferences.',
        createLibrary: 'Create library',
        manageLibraries: 'Manage libraries',
        manageLibrariesDesc: 'Switch, create or delete libraries. Deleting a library also removes its folders, documents and todos.',
        current: 'Current',
        deleteLibrary: 'Delete library',
        renameLibrary: 'Rename library',
        lastLibraryHint: 'At least one library is required',
        deleteLibraryTitle: 'Delete library "{{name}}"?',
        deleteLibraryContent: 'All folders, documents and todos in this library will be permanently deleted.',
        libraryMeta: '{{folders}} folders · {{items}} items',
        searchPlaceholder: 'Search library…',
        emptyTreeHint: 'This library is empty.\nUse + to create a document, todo or folder.',
        emptyLibraryTitle: '"{{name}}" is still empty',
        emptyLibraryHint: 'Create a document, todo or folder to start organizing this library',
        emptyFolderTitle: 'This folder is empty',
        emptyFolderHint: 'Create a document, todo or subfolder here',
        newFolder: 'New folder',
        createContent: 'Create content',
        newFolderDesc: 'The folder is created inside the current folder and can hold documents, todos and subfolders.',
        editProperties: 'Edit properties',
        editFolder: 'Edit folder',
        editFolderDesc: 'Update the folder name, description and tags; its contents stay unchanged.',
        createFolder: 'Create folder',
        folderName: 'Folder name',
        folderNamePlaceholder: 'e.g. 2027 budget',
        folderSummary: 'Folder description',
        folderSummaryPlaceholder: 'Describe this folder in one sentence…',
        deleteFolder: 'Delete',
        deleteFolderTitle: 'Delete folder "{{name}}"?',
        deleteFolderContent: 'By default all subfolders, documents and todos inside move to the parent folder and are not deleted.',
        deleteFolderContentsOption: 'Delete all content in this folder',
        deleteFolderContentsHint: 'Permanently deletes this folder, all subfolders, and every document and todo inside them; this cannot be undone.',
        deleteFolderMoveHint: 'All subfolders, documents and todos inside move to the parent folder.',
        folderCreated: 'Folder "{{name}}" created',
        folderUpdated: 'Folder updated',
        folderSaveFailed: 'Failed to save folder',
        folderDeleted: 'Folder "{{name}}" deleted; its contents moved to the parent folder',
        folderDeletedWithContents: 'Folder "{{name}}" and all its contents deleted',
        folderDeleteFailed: 'Failed to delete folder',
        libraryCreated: 'Library "{{name}}" created',
        libraryCreateFailed: 'Failed to create library',
        libraryDeleted: 'Library "{{name}}" deleted',
        libraryDeleteFailed: 'Failed to delete library',
        libraryUpdated: 'Library renamed to "{{name}}"',
        libraryUpdateFailed: 'Failed to rename library',
        expandFolder: 'Expand folder',
        collapseFolder: 'Collapse folder'
      },
    /* Document properties modal */
    props: {
      title: 'Document properties',
      titleWithDoc: 'Properties · {{name}}',
      summaryPlaceholder: 'Write a short summary…'
    },
    /* Document preview modal */
    preview: {
      doc: 'Document preview',
      empty: 'No content'
    }
  },

  /* ── graph (formerly locales/en-US/graph.ts) ── */
  /* Relationship types are concatenated directly with the source and target entity names in the
     canvas tooltip (`head + label + tail`, see the edge formatter in GraphCanvas). Chinese can be
     concatenated as-is, but English words need spaces between them or it renders as
     "Alicepart ofBob". Those spaces live in the entry values, so the concatenation logic is not
     changed. */
  graph: {
    entityType: {
      person: 'Person',
      organization: 'Organization',
      concept: 'Concept',
      event: 'Event',
      location: 'Location',
      other: 'Other',
      technology: 'Technology',
      product: 'Product',
      system: 'System',
      document: 'Document',
      standard: 'Standard',
      facility: 'Facility',
      substance: 'Substance',
      process: 'Process',
      role: 'Role',
      skill: 'Skill',
      measure: 'Metric',
      artifact: 'Artifact',
      creature: 'Creature',
      realm: 'Tier'
    },
    relationType: {
      contains: 'contains',
      part_of: 'part of',
      is_a: 'is a',
      located_in: 'located in',
      depends_on: 'depends on',
      related_to: 'related to',
      leads_to: 'leads to',
      uses: 'uses',
      creates: 'creates',
      produces: 'produces',
      operates: 'operates',
      owns: 'owns',
      acquires: 'acquires',
      belongs_to: 'belongs to',
      governs: 'governs',
      monitors: 'monitors',
      employs: 'employs',
      mentors: 'mentors',
      friend_of: 'friend of',
      enemy_of: 'enemy of',
      loves: 'loves',
      family_of: 'family of',
      fights: 'fights',
      kills: 'kills'
    },
    empty: {
      noData: 'This scope has no graph data yet',
      startBuild: 'Start building the graph',
      noSelection: 'Click a node in the graph to view its details'
    },
    toolbar: {
      back: 'Back',
      stats: '{{entityCount}} entities · {{relationCount}} relations',
      searchPlaceholder: 'Search entities...',
      allDocs: 'All documents',
      noDocs: 'No documents',
      appendDocs: 'Append documents',
      rebuildGraph: 'Rebuild graph',
      appendModalTitle: 'Select documents to append to the graph',
      appendHint_one:
        'Documents already in the graph are hidden from this list ({{count}} document added)',
      appendHint_other:
        'Documents already in the graph are hidden from this list ({{count}} documents added)',
      appendSearchPlaceholder: 'Search and select documents...',
      allDocsAdded: 'All documents are already in the graph',
      appendConfirm: 'Append'
    },
    build: {
      confirmTitle: 'Confirm graph build',
      confirmContent:
        'The knowledge graph for "{{title}}" will be rebuilt and the existing graph data will be cleared. Continue?',
      confirmOk: 'Confirm and build',
      startFailed: 'Failed to start the build: {{reason}}',
      completed: 'Graph build complete! Entities {{entityCount}}, relations {{relationCount}}',
      failed: 'Graph build failed: {{reason}}'
    },
    progress: {
      overallProgress: 'Overall progress',
      minimize: 'Minimize',
      entityLabel: 'Entities',
      relationLabel: 'Relations',
      documentsProcessed: 'Processed {{processed}}/{{total}} documents',
      chunksProcessed: 'Processed {{processed}}/{{total}} chunks'
    },
    detail: {
      panelTitle: 'Entity details',
      confidence: 'Confidence: {{percent}}%',
      description: 'Description',
      aliases: 'Aliases',
      sourceDocs_one: 'Source documents ({{count}})',
      sourceDocs_other: 'Source documents ({{count}})',
      docFallback: 'Document #{{id}}',
      relatedRelations_one: 'Relations ({{count}})',
      relatedRelations_other: 'Relations ({{count}})',
      noRelations: 'No relations',
      relationLine: '-- {{relation}} →',
      createdAt: 'Created',
      updatedAt: 'Updated'
    },
    canvas: {
      tooltipDescription: 'Description: {{description}}',
      edgeTooltip: '{{source}} {{relation}} {{target}}',
      showIsolated_one: 'Show {{count}} isolated node',
      showIsolated_other: 'Show {{count}} isolated nodes',
      hideIsolated_one: 'Hide {{count}} isolated node',
      hideIsolated_other: 'Hide {{count}} isolated nodes',
      isolatedHidden_one: '{{count}} isolated node hidden',
      isolatedHidden_other: '{{count}} isolated nodes hidden'
    }
  },

  /* ── graphSettings (formerly locales/en-US/graphSettings.ts) ── */
  graphSettings: {
    pageTitle: 'Graph building',
    pageDescription: 'Configure knowledge graph building parameters and default models',
    build: {
      sectionTitle: 'Build parameters',
      maxConcurrencyTitle: 'Max concurrent LLM calls',
      maxConcurrencyDescription:
        'Number of parallel LLM requests while building the graph. Higher is faster, but puts more pressure on the API.',
      gleaningTitle: 'Gleaning second pass',
      gleaningDescription:
        'Scan again after entity extraction so missed entities are still picked up',
      gleaningThresholdTitle: 'Gleaning document threshold',
      gleaningThresholdDescription:
        'Gleaning only runs when the library has no more documents than this. Above it, the pass is skipped to save time.',
      chunkSizeTitle: 'Text chunk size',
      chunkSizeDescription:
        'Maximum characters per chunk when splitting Markdown text by heading level'
    },
    model: {
      sectionTitle: 'Default models',
      graphModelTitle: 'Model used for graph building',
      graphModelDescription:
        'The default model for building the knowledge graph. Leave empty to use the provider default.',
      graphModelPlaceholder: 'Use the provider default',
      embeddingTitle: 'Embedding model',
      embeddingDescription:
        'The model used for text vector embeddings; only providers tagged as embedding are listed',
      embeddingPlaceholder: 'No embedding model set',
      embeddingEmpty: 'No embedding model yet — add one in model settings first'
    },
    index: {
      sectionTitle: 'Knowledge index',
      description:
        'Documents are split by heading and embedded, and graph entities are embedded from their names, aliases and descriptions. Without an embedding model, search stays keyword-only.',
      modelLabel: 'Current model: {{model}}',
      notConfigured:
        'No embedding model is configured, so semantic recall is unavailable and search falls back to keywords.',
      stats: '{{documents}} documents · {{chunks}} chunks · {{embedded}} embedded',
      cacheStats: 'Content-addressed cache: {{cached}} vectors',
      entityStats: 'Graph entities: {{indexed}}/{{entities}} embedded',
      error: 'Index error: {{error}}',
      rebuilding: 'Rebuilding the index in the background — you can keep using the app…',
      busy: 'An index job is running…',
      lastRun: 'Last indexed: {{time}}',
      neverRun: 'No index has been built yet',
      rebuild: 'Rebuild index',
      rebuildConfirmTitle: 'Rebuild knowledge index',
      rebuildConfirmContent:
        'This clears the existing chunks and vectors and re-indexes every document. Embedding calls may cost money. Continue?',
      rebuildStarted: 'Index rebuild started in the background',
      rebuildNotConfigured: 'Configure an embedding model under Default models first',
      rebuildAlreadyRunning: 'An index job is already running',
      rebuildFailed: 'Rebuilding the index failed: {{reason}}',
      refresh: 'Refresh status'
    }
  }
}
