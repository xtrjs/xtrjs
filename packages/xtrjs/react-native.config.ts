// React Native autolinking reads this file from the package: the community CLI (react-native.config.{js,cjs,ts}, with
// its sync and async loaders) and Expo's (react-native.config.{js,ts} only). TypeScript is the one name both read whatever
// the package type (a .js here is an ES module, which the CLI's sync loader skips). On Android, PackageList creates
// XtrPackage with the app's Context, which gives the folder of persisted stores (files/xtr-store) to every process that
// runs React Native; the main process also gets it from XtrFilesProvider. iOS needs nothing here.
export default {
  dependency: {
    platforms: {
      android: {
        packageInstance: 'new XtrPackage(getApplicationContext())',
      },
    },
  },
};
