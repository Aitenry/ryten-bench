/**
 * Entry point of the ChaoNeng Nono desktop-pet model package.
 *
 * The app imports the built bundle (`model.js`) as an ES module and calls `createModel(container)`.
 * Keeping this thin entry separate from the scene code lets the package format stay stable even if
 * the internal model files are reorganised later.
 */
export { createPet3DScene as createModel } from './Pet3DScene.js'
