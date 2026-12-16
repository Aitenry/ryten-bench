import { getMainLanguage } from './index'

/** Result copy for the unified-library folder/placement tool (`materials_folders`). */
export const zhCNFoldersToolTexts = {
  listSeparator: '、',
  location: {
    label: '位置：{{path}}',
    folderNotFound: '未找到 ID 为 {{folderId}} 的目录。',
    libraryNotFound: '未找到 ID 为 {{libraryId}} 的资料库。',
    folderPathNotFound: '在资料库 [{{libraryId}}] 中未找到目录路径 "{{path}}"。',
    folderLibraryMismatch: '目录 [{{folderId}}] 不属于资料库 [{{libraryId}}]。',
    itemNotFound: '未找到 ID 为 {{itemId}} 的{{kind}}。',
    targetRequired: '请指定目标位置：libraryId、folderId 或 folderPath。',
    moveFailed: '移动失败：{{reason}}'
  },
  libraries: {
    listEmpty: '还没有创建任何资料库。',
    listHeader: '**资料库列表**（共 {{count}} 个）\n',
    listPage: '（第 {{page}}/{{pages}} 页，共 {{total}} 个资料库）',
    summaryLabel: '描述：{{summary}}',
    countsLabel: '目录 {{folders}} 个 · 条目 {{items}} 个',
    notFound: '未找到 ID 为 {{libraryId}} 的资料库。',
    detailHeader: '**{{name}}** [{{libraryId}}]',
    createdAt: '创建：{{createdAt}}',
    updatedAt: '更新：{{updatedAt}}',
    created: '资料库创建成功！ID: {{id}}，名称："{{name}}"',
    updated: '资料库 [{{libraryId}}] "{{name}}" 更新成功。',
    deleted: '资料库 [{{libraryId}}] "{{name}}" 已删除（同时移除 {{folders}} 个目录、{{items}} 个条目）。',
    lastLibrary: '不能删除最后一个资料库。',
    noFieldsToUpdate: '没有需要更新的字段。',
    nameRequired: '名称不能为空。'
  },
  folders: {
    treeHeader: '**{{name}}** 的目录树（{{count}} 个目录）\n',
    treeEmpty: '资料库 "{{name}}" 还没有目录。',
    rootLabel: '根目录',
    folderLine: '{{indent}}{{branch}}[{{folderId}}] {{name}}（{{items}} 个条目）',
    rootItemsHeader: '根目录条目：',
    kindDoc: '文档',
    kindTodo: '待办',
    folderNotFound: '未找到 ID 为 {{folderId}} 的目录。',
    folderHeader: '**{{path}}** [{{folderId}}]',
    folderMeta: '资料库：{{library}} · 直接子目录 {{folders}} 个 · 直接条目 {{items}} 个',
    childrenHeader: '子目录：',
    childrenEmpty: '（无子目录）',
    itemsHeader: '条目：',
    itemsEmpty: '（无条目）',
    created: '目录创建成功！ID: {{id}}，路径："{{path}}"',
    updated: '目录 [{{folderId}}] 已更新（路径："{{path}}"）。',
    noFieldsToUpdate: '没有需要更新的字段。',
    nameRequired: '目录名称不能为空。',
    parentNotFound: '父目录 [{{parentId}}] 不存在或不属于同一资料库。',
    moved: '目录 [{{folderId}}] 已移动到 "{{path}}"。',
    moveFailed: '目录移动失败：{{reason}}',
    deleted: '目录 [{{folderId}}] "{{name}}" 已删除；其子目录与条目已移到上级目录。',
    deletedWithContents: '目录 [{{folderId}}] "{{name}}" 及其全部子目录、文档和待办已永久删除。'
  },
  items: {
    listHeader: '**{{path}}** 下的条目（目录 {{folders}} 个 · 条目 {{items}} 个）\n',
    empty: '该位置没有子目录或条目。',
    moved: '{{kind}} [{{itemId}}] 已从 "{{from}}" 移动到 "{{to}}"。',
    located: '{{kind}} [{{itemId}}] 位于 "{{path}}"。',
    notPlaced: '{{kind}} [{{itemId}}] 尚未放入任何资料库。',
    folderLine: '  目录 [{{folderId}}] {{name}}（{{items}} 个条目）',
    tagsSuffix: ' · 标签：{{tags}}',
    summarySuffix: ' · 摘要：{{summary}}',
    statusTodo: '待办',
    statusDoing: '进行中',
    statusDone: '已完成',
    statusSuffix: ' · 状态：{{status}}',
    dueSuffix: ' · 截止：{{due}}'
  }
}

export const enUSFoldersToolTexts: typeof zhCNFoldersToolTexts = {
  listSeparator: ', ',
  location: {
    label: 'Location: {{path}}',
    folderNotFound: 'Folder {{folderId}} not found.',
    libraryNotFound: 'Library {{libraryId}} not found.',
    folderPathNotFound: 'Folder path "{{path}}" was not found in library [{{libraryId}}].',
    folderLibraryMismatch: 'Folder [{{folderId}}] does not belong to library [{{libraryId}}].',
    itemNotFound: '{{kind}} {{itemId}} not found.',
    targetRequired: 'Specify a target location: libraryId, folderId or folderPath.',
    moveFailed: 'Move failed: {{reason}}'
  },
  libraries: {
    listEmpty: 'No libraries have been created yet.',
    listHeader: '**Libraries** ({{count}} total)\n',
    listPage: '(page {{page}}/{{pages}}, {{total}} libraries)',
    summaryLabel: 'Summary: {{summary}}',
    countsLabel: '{{folders}} folders · {{items}} items',
    notFound: 'Library {{libraryId}} not found.',
    detailHeader: '**{{name}}** [{{libraryId}}]',
    createdAt: 'Created: {{createdAt}}',
    updatedAt: 'Updated: {{updatedAt}}',
    created: 'Library created! ID: {{id}}, name: "{{name}}"',
    updated: 'Library [{{libraryId}}] "{{name}}" updated.',
    deleted: 'Library [{{libraryId}}] "{{name}}" deleted (removed {{folders}} folders and {{items}} items).',
    lastLibrary: 'The last remaining library cannot be deleted.',
    noFieldsToUpdate: 'No fields to update.',
    nameRequired: 'Name cannot be empty.'
  },
  folders: {
    treeHeader: '**{{name}}** folder tree ({{count}} folders)\n',
    treeEmpty: 'Library "{{name}}" has no folders yet.',
    rootLabel: 'Root',
    folderLine: '{{indent}}{{branch}}[{{folderId}}] {{name}} ({{items}} items)',
    rootItemsHeader: 'Root items:',
    kindDoc: 'doc',
    kindTodo: 'todo',
    folderNotFound: 'Folder {{folderId}} not found.',
    folderHeader: '**{{path}}** [{{folderId}}]',
    folderMeta: 'Library: {{library}} · direct subfolders: {{folders}} · direct items: {{items}}',
    childrenHeader: 'Subfolders:',
    childrenEmpty: '(none)',
    itemsHeader: 'Items:',
    itemsEmpty: '(none)',
    created: 'Folder created! ID: {{id}}, path: "{{path}}"',
    updated: 'Folder [{{folderId}}] updated (path: "{{path}}").',
    noFieldsToUpdate: 'No fields to update.',
    nameRequired: 'Folder name cannot be empty.',
    parentNotFound: 'Parent folder [{{parentId}}] does not exist or is not in the same library.',
    moved: 'Folder [{{folderId}}] moved to "{{path}}".',
    moveFailed: 'Folder move failed: {{reason}}',
    deleted: 'Folder [{{folderId}}] "{{name}}" deleted; its subfolders and items moved to the parent folder.',
    deletedWithContents: 'Folder [{{folderId}}] "{{name}}" and all subfolders/documents/todos inside it were permanently deleted.'
  },
  items: {
    listHeader: '**{{path}}** (folders: {{folders}} · items: {{items}})\n',
    empty: 'This location has no subfolders or items.',
    moved: '{{kind}} [{{itemId}}] moved from "{{from}}" to "{{to}}".',
    located: '{{kind}} [{{itemId}}] is at "{{path}}".',
    notPlaced: '{{kind}} [{{itemId}}] is not placed in any library.',
    folderLine: '  Folder [{{folderId}}] {{name}} ({{items}} items)',
    tagsSuffix: ' · tags: {{tags}}',
    summarySuffix: ' · summary: {{summary}}',
    statusTodo: 'todo',
    statusDoing: 'in progress',
    statusDone: 'done',
    statusSuffix: ' · status: {{status}}',
    dueSuffix: ' · due: {{due}}'
  }
}

export function getFoldersToolTexts(): typeof zhCNFoldersToolTexts {
  return getMainLanguage() === 'en-US' ? enUSFoldersToolTexts : zhCNFoldersToolTexts
}
