module.exports = {
  presets: ['module:@react-native/babel-preset'],
  // XTR: *.xtr.ts files run as JS in development and as native code in Release (in a regular app: 'xtrjs/babel').
  plugins: [require.resolve('../../packages/xtrjs/src/babel.cjs')],
};
