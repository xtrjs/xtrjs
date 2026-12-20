# Versions and releases

## Version numbers

XTR follows [Semantic Versioning](https://semver.org/). While the version is `0.x`:

- a **minor** version (`0.1` → `0.2`) may break code that compiled before: a language rule, the generated code, the
  native glue or the configuration that `xtr init` writes;
- a **patch** version (`0.1.0` → `0.1.1`) only fixes bugs and adds features without breaking anything.

Betas carry a `-beta.N` suffix (`0.1.0-beta.0`, `0.1.0-beta.1`…) and are marked as pre-releases.

After updating XTR in an app, restart Metro once with `--reset-cache` (see [Updating XTR](tooling.md#updating-xtr)).

## Making a release

1. On `main`, with CI green, move the entries of `## [Unreleased]` in [CHANGELOG.md](../CHANGELOG.md) to a new section
   `## [X.Y.Z]` (or `## [X.Y.Z-beta.N]`) and add its compare link at the bottom.
2. Set the same version in [packages/xtrjs/package.json](../packages/xtrjs/package.json).
3. Merge that change through a pull request, then tag the merge commit and push the tag:

   ```sh
   git tag vX.Y.Z-beta.N
   git push origin vX.Y.Z-beta.N
   ```

The [Release workflow](../.github/workflows/release.yml) checks that the tag and `package.json` agree, builds the
tarball and publishes a GitHub release with it, using the changelog section as the release notes. A version with a
suffix is published as a pre-release.

Apps install a release from npm (`npm install xtrjs@beta` for a beta, `npm install xtrjs` for a stable version). The
tarball of the GitHub release is the same package.

## Documentation versions

The [Docs workflow](../.github/workflows/docs.yml) publishes the site on every push to `main` and on every release
tag, like React Native's versioned docs:

- `/` is the latest release line (the newest tag of the highest line with a stable release, or of the highest beta
  line while there is none);
- `/next/` is `main`, with a banner that says it is unreleased;
- `/X.Y/` is each older release line, built from its newest tag, with a banner that points to the latest.

Each version is built from the sources of its own tag, so a release's docs never change after it ships, except for
the version menu and the banner. Only `/` is indexed by search engines (sitemap and canonical links); the other
versions are `noindex`. To build the whole site locally: `npm run docs:versions` (output in `build/site/`).

## npm

npm only lets you set up automatic publishing on a package that already exists, so the first version is published by
hand, from the tarball of its GitHub release. The account's email address is public on npm.

```sh
npm login
npm publish xtrjs-X.Y.Z-beta.N.tgz --tag beta --access public
```

Then configure [trusted publishing](https://docs.npmjs.com/trusted-publishers) on npmjs.com for the package `xtrjs`,
this repository and the workflow `release.yml`, and set the repository variable `NPM_PUBLISH` to `true`. From then on
each release is also published to npm, betas under the `beta` tag and stable versions under `latest`. No npm token is
stored in GitHub.
