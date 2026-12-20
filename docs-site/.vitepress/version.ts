// Which version of the documentation this build is. scripts/build-docs.mjs builds every version into one site and
// tells each build what it is through environment variables; a plain `npm run build` (or `dev`) has none of them and
// gives a single unversioned site at /, as before.
//
//   XTR_DOCS_BASE      where this build lives, as links see it: XTR_DOCS_PATH after the path of the site's address
//   XTR_DOCS_PATH      where this build lives in the site: '/' (the latest release), '/next/' (main) or '/0.1/'
//   XTR_DOCS_VERSION   this build's label in the version menu: 'next' or a release line such as '0.1'
//   XTR_DOCS_VERSIONS  JSON list of every version in the site, newest first: [{ "label": "0.1", "path": "/" }, …]
//   XTR_DOCS_LATEST    the label of the latest release line (the one at /)
//   XTR_DOCS_REF       the git ref that links to repository files point to (a tag, or HEAD for main)
//   XTR_DOCS_HOSTNAME  the site's address, for the sitemap, canonical links and the version menu

export type Version = { label: string; path: string };

const env = process.env;

export const base = env.XTR_DOCS_BASE || '/';
export const current = env.XTR_DOCS_VERSION || '';
export const latest = env.XTR_DOCS_LATEST || '';
export const ref = env.XTR_DOCS_REF || 'HEAD';
export const hostname = (env.XTR_DOCS_HOSTNAME || '').replace(/\/$/, '');
export const versions: Version[] = env.XTR_DOCS_VERSIONS ? JSON.parse(env.XTR_DOCS_VERSIONS) : [];

/** This build is main, ahead of every release. */
export const isNext = current === 'next';
/** This build is the one at the root of the site (what search engines should index). */
export const isRoot = (env.XTR_DOCS_PATH || base) === '/';

const name = (v: string) => (v === 'next' ? 'Next (unreleased)' : v === latest ? `${v} (latest)` : v);
const href = (path: string) => `${hostname}${path}`;

/** The version menu of the navigation bar, or nothing when the site has a single version. */
export function versionMenu() {
  if (versions.length < 2 || !current) return [];
  return [
    {
      text: current === 'next' ? 'Next' : `v${current}`,
      items: versions.map((v) => ({ text: name(v.label), link: href(v.path), target: '_self', rel: '' })),
    },
  ];
}

/** The banner shown at the top of every page of a version that is not the latest release. */
export function banner(): { text: string; link: string; linkText: string } | null {
  if (!current || isRoot || !latest) return null;
  const link = href('/');
  if (isNext)
    return { text: 'These are the docs of the unreleased version on main. They may describe features that are not in a release yet.', link, linkText: `Go to the latest release (${latest})` };
  return { text: `These are the docs of ${current}, an older version.`, link, linkText: `Go to the latest release (${latest})` };
}
