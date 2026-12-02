/**
 * Plugin hub area (`/plugins/**`): Installed, Discover and Workshop.
 *
 * The L1 sidebar label and the fallback window title live in `shell.ts` (`shell.nav.plugins` /
 * `shell.windowTitle.plugins`) together with every other navigation entry; everything below the
 * area itself is declared here. `en-US/plugins.ts` is typed as `typeof zhCNPlugins`, so a missing
 * key there is a compile error.
 *
 * These strings are shared by both editions: Installed and Workshop exist everywhere, and the
 * Discover copy is only rendered when the cloud seam exposes the platform catalog.
 */
export const zhCNPlugins = {
  page: {
    title: '插件',
    description:
      '插件中心：管理已安装的插件、浏览插件中心的目录，或者把对话里的想法做成插件。插件数据只保存在这台机器上。'
  },
  sections: {
    installed: {
      label: '已安装',
      description: '管理本机已安装的插件：启用、停用、打开设置或查看插件详情。'
    },
    discover: {
      label: '发现',
      description: '浏览插件中心目录：安装或更新插件，发布本地插件，并控制同步与冲突。'
    },
    workshop: {
      label: '插件工坊',
      description: '管理插件草稿：构建、校验、安装、导出或打开所在目录。'
    }
  }
}
