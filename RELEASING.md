# Releasing asm8080

The assembler is published to npm as
[asm8080](https://www.npmjs.com/package/asm8080) by the **Publish** workflow
(`.github/workflows/publish.yml`), with npm trusted publishing and a
provenance statement. No npm token is involved. Replace `X.Y.Z` with the new
version.

The browser playground is not part of the npm package: GitHub Pages serves
`docs/` from `main`, so a playground change is live once it is merged.

## 1. Prepare the release

On a branch:

1. `just bump` runs the tests and sets the next patch version in
   `package.json` (edit it by hand for a minor or major version).
2. Add the version and date to `CHANGELOG.md`.
3. Commit as `chore(release): X.Y.Z`, open a pull request and merge it once
   CI passes.

## 2. Tag

From a clean `main` that matches `origin/main`:

```sh
git checkout main && git pull --ff-only
just tag                 # pushes vX.Y.Z
```

The tag starts the workflow:

1. `check` fails unless the tag is `v` plus the version in `package.json`
   and the tagged commit is on `main`, then runs the tests.
2. `npm` builds `dist/`, checks that the package holds `dist/asm8.js` and
   `bin/asm8.js`, and publishes. A version that is already on npm counts as
   done, so a failed run can be re-run.

A version on npm cannot be replaced. To withdraw one, deprecate it
(`npm deprecate asm8080@X.Y.Z "<reason>"`) and release a fixed version.

## If publishing fails

**E403 or E404 before uploading**: the trusted publisher on npmjs.com must
name repository `begoon/asm8`, workflow `publish.yml` and environment `npm`.
Check it with `npm trust list asm8080`. Do not add an npm token instead.

## One-time setup

1. The GitHub environment `npm` exists in this repository. Add required
   reviewers to it to gate publishing.
2. Add the trusted publisher (needs `npm login` and your one-time
   password):

   ```sh
   npm trust github asm8080 --file publish.yml \
     --repository begoon/asm8 --environment npm --allow-publish
   ```

3. Optionally, set the package on npmjs.com to disallow publishing with
   tokens.
