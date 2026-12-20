// `xtrjs/store/lifecycle` outside React Native (Node, Jest, Vitest, a web bundle): there is no app to go to the background,
// and the files are in memory. React Native picks lifecycle.native.cjs through the `react-native` condition of the
// package's `exports`, so that no other bundle ever sees `react-native`.
'use strict';

/** Calls `onBackground()` when the app goes to the background: never, here. */
module.exports = function listen(onBackground) {};
