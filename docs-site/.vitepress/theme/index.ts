import DefaultTheme from 'vitepress/theme';
import { useData } from 'vitepress';
import { defineComponent, h } from 'vue';
import './custom.css';

/** The banner of a version that is not the latest release (themeConfig.xtrBanner, from version.ts). */
const VersionBanner = defineComponent({
  setup() {
    const { theme } = useData();
    return () => {
      const b = theme.value.xtrBanner as { text: string; link: string; linkText: string } | null;
      return b ? h('div', { class: 'xtr-version-banner' }, [b.text, ' ', h('a', { href: b.link, target: '_self' }, b.linkText)]) : null;
    };
  },
});

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, { 'layout-top': () => h(VersionBanner) }),
};
