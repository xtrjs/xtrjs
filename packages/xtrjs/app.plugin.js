// Expo config plugin of XTR: `"plugins": ["xtrjs"]` in app.json. The package is an ES module, so this file
// re-exports the CommonJS plugin as its default export (Expo uses `default`).
import withXtr from './src/expo/plugin.cjs';

export default withXtr;
