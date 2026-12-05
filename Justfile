default: test

ci: test

test:
    bun test --only-failures

build-playground:
    printf 'export const BUILD_TIME = "%s";\n' "$(date '+%Y-%m-%d %H:%M:%S')" > docs/build-info.ts
    bun run build:docs

run-playground:
    python3 -m http.server -d docs 3000

# asm8080 is published to npm by .github/workflows/publish.yml when a vX.Y.Z
# tag is pushed on main; see RELEASING.md.
bump: test
    npm version patch --no-git-tag-version

tag:
    git tag "v$(node -p 'require("./package.json").version')"
    git push origin "v$(node -p 'require("./package.json").version')"

clean:
    rm -f *.sym *.map *.lst

npm-clean:
    npm cache clean --force
