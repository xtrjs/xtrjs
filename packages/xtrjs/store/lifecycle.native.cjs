// `xtrjs/store/lifecycle` in React Native (the `react-native` condition of the package's `exports`): persist() saves
// every store with unsaved changes when the app stops being in the foreground. Loaded once, by the first persist() that
// has native files: importing `xtrjs/store` never loads `react-native`.
// Plain ES2015 without classes: it runs in Hermes without Babel.
'use strict';

/**
 * Calls `onBackground()` when the app goes to the background, and when it becomes inactive: on iOS, the app switcher
 * makes it inactive, and a swipe there ends it without a background event.
 */
module.exports = function listen(onBackground) {
  const AppState = require('react-native').AppState;
  AppState.addEventListener('change', function (state) {
    if (state === 'background' || state === 'inactive') onBackground();
  });
};
