// What the code under test asks of Electron, without Electron.
process.resourcesPath ??= process.cwd()
module.exports = { app: { getAppPath: () => process.cwd(), getPath: () => process.cwd() } }
