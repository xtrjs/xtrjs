// XTR without installing it in node_modules: React Native autolinking (Xtr pod on iOS, Android
// library) takes it from the monorepo package. In a regular app `npm install xtrjs-<version>.tgz` is enough.
const path = require('path');

module.exports = {
  dependencies: {
    xtrjs: { root: path.resolve(__dirname, '..', '..', 'packages', 'xtrjs') },
  },
};
