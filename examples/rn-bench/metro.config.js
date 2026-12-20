const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
// XTR goes through Babel (babel.config.js): Metro needs nothing else.

const xtrjs = path.resolve(__dirname, '..', '..', 'packages', 'xtrjs');

// The JS copies (calc/js, checks/js) import f64()/i32() from the runtime in packages/xtrjs/types. xtrjs/store and
// xtrjs/react come from the monorepo package too (an app has them in node_modules/xtrjs), and React and React Native
// always from this app: from packages/xtrjs, the lookup would find the monorepo's own React (the hook would run on a
// second copy), and no React Native at all (store/lifecycle.native.cjs needs its AppState).
const config = {
  watchFolders: ['types', 'store', 'react'].map((d) => path.join(xtrjs, d)),
  resolver: {
    resolveRequest(context, name, platform) {
      if (name === 'xtrjs/store' || name === 'xtrjs/react') {
        return { type: 'sourceFile', filePath: path.join(xtrjs, name.slice('xtrjs/'.length), 'index.cjs') };
      }
      if (name === 'xtrjs/store/persist') {
        return { type: 'sourceFile', filePath: path.join(xtrjs, 'store', 'persist.cjs') };
      }
      // The persistence benchmark times the native file read through its own files.cjs (store/timed-files.cjs).
      const storeDir = path.join(xtrjs, 'store') + path.sep;
      if (name === './files.cjs' && context.originModulePath.startsWith(storeDir)) {
        return { type: 'sourceFile', filePath: path.join(__dirname, 'store', 'timed-files.cjs') };
      }
      if (name === './files.real.cjs') {
        return { type: 'sourceFile', filePath: path.join(xtrjs, 'store', 'files.cjs') };
      }
      // What the package's `exports` give React Native (the `react-native` condition): persist's lifecycle listener.
      if (name === 'xtrjs/store/lifecycle') {
        return { type: 'sourceFile', filePath: path.join(xtrjs, 'store', 'lifecycle.native.cjs') };
      }
      if ((name === 'react' || name.startsWith('react/') || name === 'react-native') && context.originModulePath.startsWith(xtrjs + path.sep)) {
        return context.resolveRequest({ ...context, originModulePath: path.join(__dirname, 'index.js') }, name, platform);
      }
      return context.resolveRequest(context, name, platform);
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
