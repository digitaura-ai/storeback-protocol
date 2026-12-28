# Storeback Release Checklist

This checklist prepares npm (`@storeback/sdk`), PyPI (`storeback`), and crates.io (`x402-engine`) releases. Do **not** publish from a dirty tree, and do **not** publish until a version tag is intentional.

Releases use **Trusted Publishing** (GitHub OIDC) on all three registries. The repository stores no npm, PyPI, or crates.io tokens.

The GitHub Actions workflow [`.github/workflows/release.yml`](../.github/workflows/release.yml) behaves as follows:

- Every run, whether a `v*` tag push or a manual `workflow_dispatch`, builds, tests, and dry-runs all three packages. Tag pushes never publish.
- A publish job runs only when the workflow is started manually with **dry_run = false** (the default is `true`) from `main` or from a `v*` tag.
- Each publish job targets its own GitHub Environment (`npm`, `pypi`, `crates-io`) and requests `id-token: write` only for that job. With required reviewers on those environments, each publish waits for approval.

## 1. Pre-flight

- [ ] Working tree is clean and the release commit is on `main` (or the agreed release branch).
- [ ] Versions match across:
  - `sdks/typescript/package.json` → `@storeback/sdk`
  - `sdks/python/pyproject.toml` and `sdks/python/setup.py` → `storeback`
  - `crates/x402-engine/Cargo.toml` → `x402-engine`
- [ ] `CHANGELOG` / GitHub release notes describe SDK, RFC, and seller changes.
- [ ] Cleanroom sweep finds no proprietary algorithms, ledger internals, secrets, or patent-family citations.
- [ ] Verification commands in §2 all pass.

## 2. Local verification

```bash
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo test --manifest-path cli/reference-seller/Cargo.toml
cargo clippy --manifest-path cli/reference-seller/Cargo.toml --all-targets -- -D warnings
cargo package --allow-dirty --no-verify -p x402-engine --list

python3 -m compileall sdks/python/storeback examples/quickstart.py
python3 -m unittest discover -s sdks/python/tests -v
python3 -m py_compile examples/quickstart.py

cd sdks/typescript
npm install
npm test
npx tsc -p ../../examples/tsconfig.json
npm pack --dry-run
cd ../..
```

Optional packaging dry-runs:

```bash
# Python
python3 -m pip install --upgrade build twine
python3 -m build sdks/python
python3 -m twine check sdks/python/dist/*

# crates.io
cargo publish -p x402-engine --dry-run --allow-dirty
```

## 3. One-time Trusted Publishing setup

Do this once, before the first release. Nothing here publishes a package except the bootstrap steps marked **bootstrap**, which only the repository owner performs, and only when the first release is approved.

### 3.1 GitHub Environments

Open <https://github.com/digitaura-ai/storeback-protocol/settings/environments>.

For each name `npm`, `pypi`, and `crates-io`:

1. Click **New environment**, enter the name, and click **Configure environment**.
2. Under **Deployment protection rules**, check **Required reviewers** and add the repository owner. Leave **Prevent self-review** unchecked if the owner is the one starting releases.
3. Under **Deployment branches and tags**, choose **Selected branches and tags** and add the branch rule `main` and the tag rule `v*`.
4. Click **Save protection rules** if shown.

Create the environments before the first non-dry-run dispatch. If a job references an environment that does not exist, GitHub creates it without protection rules.

### 3.2 npm `@storeback/sdk` (bootstrap required)

npm Trusted Publishing requires npm CLI 11.5.1 or later and Node 22.14.0 or later. The workflow uses Node 24 and upgrades npm. npm can only attach a trusted publisher to a package that already exists, so `@storeback/sdk` needs a one-time bootstrap that creates the package without publishing the SDK itself:

1. Sign in at <https://www.npmjs.com/> with an account that has two-factor authentication enabled. If the `@storeback` organization does not exist, create it (free for public packages) at <https://www.npmjs.com/org/create> with the name `storeback`.
2. **Bootstrap:** on a local checkout, in `sdks/typescript`, run `npm login`, then stage a placeholder version that will never be released:
   ```bash
   npm version 0.0.0 --no-git-tag-version
   npm stage publish --access public
   git checkout -- package.json
   ```
   Staging a package that does not exist yet makes npm create it with a public placeholder version `0.0.0-stage`. The staged `0.0.0` stays private. Requires npm CLI 11.15.0 or later. Do **not** approve the staged version.
3. Open <https://www.npmjs.com/package/@storeback/sdk/access> and, under **Trusted Publisher**, choose **GitHub Actions** and enter:
   - Organization or user: `digitaura-ai`
   - Repository: `storeback-protocol`
   - Workflow filename: `release.yml`
   - Environment name: `npm`
   - Allowed actions: enable **npm publish** (direct publish). Configurations created after Sep 3, 2026 allow only `npm stage publish` unless direct publish is selected.
4. Save the trusted publisher. It expires if no successful publish happens within 2 days, so do steps 2–3 only when the first release is ready.
5. **Bootstrap cleanup:** open the **Staged Packages** tab, find the staged `@storeback/sdk@0.0.0`, and click **Reject**. The `0.0.0-stage` placeholder remains listed.
6. After the first successful Trusted Publishing release, on the same settings page set **Publishing access** to **Require two-factor authentication and disallow tokens** and click **Update Package Settings**.

### 3.3 PyPI `storeback` (no bootstrap publish needed)

PyPI supports **pending publishers**, which create a project that does not exist yet on its first trusted publish.

1. Sign in at <https://pypi.org/> and open <https://pypi.org/manage/account/publishing/>.
2. Under **Add a new pending publisher**, choose **GitHub** and enter:
   - PyPI Project Name: `storeback`
   - Owner: `digitaura-ai`
   - Repository name: `storeback-protocol`
   - Workflow name: `release.yml`
   - Environment name: `pypi`
3. Click **Add**. A pending publisher does not reserve the name until it is first used, so publish soon after adding it.

### 3.4 crates.io `x402-engine` (bootstrap required)

crates.io Trusted Publishing can be configured only for a crate that already exists. The prerequisites on the crates.io docs say the initial publish requires an API token.

1. **Bootstrap:** the crate owner publishes the first version once from a local checkout with a crates.io API token that has publish-new scope:
   ```bash
   cargo login            # paste the token when prompted; do not store it in GitHub
   cargo publish -p x402-engine --dry-run
   cargo publish -p x402-engine
   cargo logout
   ```
2. Open <https://crates.io/crates/x402-engine/settings>, go to **Trusted Publishing**, click **Add**, choose **GitHub**, and enter:
   - Repository owner: `digitaura-ai`
   - Repository name: `storeback-protocol`
   - Workflow filename: `release.yml`
   - Environment: `crates-io`
3. Save the configuration.
4. After the first successful Trusted Publishing release, enable **Trusted Publishing Only** in the crate settings if offered, and revoke the bootstrap API token at <https://crates.io/settings/tokens>.

Never commit tokens. Never print secret values in logs.

## 4. Version tagging

1. Bump the package versions together unless a package is intentionally unchanged.
2. Commit the version bump.
3. Tag with a `v` prefix that matches the SDK version, for example `v1.2.0`.
4. Push the tag:

```bash
git tag -a v1.2.0 -m "Storeback v1.2.0"
git push origin v1.2.0
```

Tag pushes start `release.yml` in dry-run mode only. They never publish.

## 5. Dry-run from GitHub Actions

1. Open **Actions → Release**.
2. Click **Run workflow**, choose `main` (or the release tag), keep **dry_run = true** (the default), and run it.
3. Confirm the three dry-run jobs succeed: npm pack and `npm publish --dry-run`, the PyPI build and `twine check`, and `cargo publish --dry-run`.

## 6. Publish a release

Only after §3 is complete and the repository owner has approved the release:

1. Open **Actions → Release → Run workflow**.
2. Choose `main` or the release tag, set **dry_run = false**, and run it.
3. The dry-run jobs run first. Each publish job then waits for approval on its environment (`npm`, `pypi`, `crates-io`). Review and approve each one under **Review deployments**.
4. A registry whose Trusted Publishing setup is incomplete fails its publish job without affecting the others.

## 7. Post-publish

- [ ] `npm view @storeback/sdk version`
- [ ] `pip index versions storeback` or the PyPI project page
- [ ] `cargo search x402-engine`
- [ ] GitHub Release notes link to [`docs/QUICKSTART.md`](QUICKSTART.md)
- [ ] README install notes can mention registry installs after the first successful publish
