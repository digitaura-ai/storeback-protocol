# Storeback Release Checklist

This checklist prepares npm (`@storeback/sdk`), PyPI (`storeback`), and crates.io (`x402-engine`) releases. Do **not** publish from a dirty tree, and do **not** publish until a version tag is intentional.

The GitHub Actions workflow [`.github/workflows/release.yml`](../.github/workflows/release.yml) defaults `workflow_dispatch` to `dry_run: true`. External publish happens only when `dry_run` is false **and** the matching credentials are configured.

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

## 3. Required GitHub Secrets and Trusted Publishing

Configure these on `digitaura-ai/storeback-protocol` before any external publish. Dry-run jobs succeed without them.

| Target | Preferred auth | Fallback secret | Notes |
| :--- | :--- | :--- | :--- |
| npm `@storeback/sdk` | `NPM_TOKEN` automation token with publish rights to the `@storeback` scope | — | Package `publishConfig.access` is `public`. |
| PyPI `storeback` | [Trusted Publishing](https://docs.pypi.org/trusted-publishers/) for workflow `release.yml`, plus repository variable `PYPI_TRUSTED_PUBLISHING=true` | `PYPI_API_TOKEN` | Prefer OIDC Trusted Publishing. The workflow requests `id-token: write` and publishes via OIDC only when the repository variable is set. |
| crates.io `x402-engine` | `CARGO_REGISTRY_TOKEN` | — | Token needs publish-new and publish-update for `x402-engine`. |

Never commit tokens. Never print secret values in logs.

## 4. Version tagging

1. Bump the three package versions together unless a package is intentionally unchanged.
2. Commit the version bump.
3. Tag with a `v` prefix that matches the SDK version, for example `v1.2.0`.
4. Push the tag:

```bash
git tag -a v1.2.0 -m "Storeback v1.2.0"
git push origin v1.2.0
```

Tag pushes start `release.yml`. Confirm the dry-run / credential gates in the Actions log before treating a run as a published release.

## 5. Manual dry-run from GitHub Actions

1. Open **Actions → Release**.
2. Run workflow with **dry_run = true** (the default).
3. Confirm npm pack, PyPI build/twine check, and `cargo publish --dry-run` succeed.
4. Only after that, re-run with `dry_run = false` if credentials are configured and a publish is intended.

## 6. Post-publish

- [ ] `npm view @storeback/sdk version`
- [ ] `pip index versions storeback` or the PyPI project page
- [ ] `cargo search x402-engine`
- [ ] GitHub Release notes link to [`docs/QUICKSTART.md`](QUICKSTART.md)
- [ ] README install notes can mention registry installs after the first successful publish
