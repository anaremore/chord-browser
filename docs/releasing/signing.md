# Code signing and notarization

**Status: built, and off until the certificates exist.** Releases stay unsigned until the secrets below are in the `release` environment. Then the next `v*` tag signs, notarizes and checks itself, with no code change. Design: [ARCHITECTURE.md §15.2](../../ARCHITECTURE.md#152-code-signing).

✅ = checked against electron-builder 26.18's source or the vendor's docs. ⚠ = unverified until the first signed release.

---

## What turns on with what

A platform switches on once **every** name in its row is set. A partly set row stops the build (*Choose how to sign*), so a typo can't quietly ship an unsigned release. Manual runs from a branch never see these secrets.

| Platform | Secrets in `release` | Variables in `release` | What the build does | What checks it |
|---|---|---|---|---|
| macOS | `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | | Developer ID signature, hardened runtime, [entitlements](../../apps/desktop/build/entitlements.developer-id.plist); notarized and stapled; arm64 and x64, `.dmg` and `.zip` | `codesign --verify --deep --strict`; `spctl -a -vv` says `source=Notarized Developer ID`; `stapler validate`, on the app and its `.dmg` and `.zip` copies |
| Windows (preferred) | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE`, `WIN_PUBLISHER_NAME` | Azure Artifact Signing signs `Chord.exe`, its DLLs, installer and uninstaller, on x64 and arm64. Installed copies accept only updates from `WIN_PUBLISHER_NAME`. | `Get-AuthenticodeSignature`: `Valid`, timestamped, the publisher `app-update.yml` pins |
| Windows (fallback) | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | `WIN_PUBLISHER_NAME` (optional) | As above, with signtool and a `.pfx`; the publisher defaults to the certificate's CN | The same |
| Linux | none | | No OS signature; updates use the Ed25519 manifest key ([patch-runbook.md](patch-runbook.md#update-signing-key)) | |

Unsigned Windows builds pin no publisher, and *Check the signatures (Windows)* fails the release if one ever does.

**Wiring:** [`apps/desktop/scripts/signing-mode.mjs`](../../apps/desktop/scripts/signing-mode.mjs) picks `CHORD_SIGNING`; one *Package* step per mode gets only its secrets; [`apps/desktop/electron-builder.config.ts`](../../apps/desktop/electron-builder.config.ts) turns the mode into options and throws if anything is missing.

## First: the `release` environment

[patch-runbook.md](patch-runbook.md#update-signing-key) (step 1) creates it: **Required reviewers** with yourself, and the deployment tag rule `v*`.

Put every name on this page in that environment's **Environment secrets** or **variables**, never repository secrets (those reach every workflow). The build jobs then run in `release` too, so a tag waits for approval twice: before the six builds, then before the draft. ⚠ One approval should release all six waiting builds together.

---

## macOS: Developer ID and notarization

**Cost:** US$99 a year; notarization is free. Individual enrollment takes about two days; an organization needs a D-U-N-S number first (⚠ one to two weeks).

**Decide first:** individual or organization. Gatekeeper shows the name (*Developer ID Application: Name (TEAMID)*). A Mac copy updates in place only to the same Team ID, so changing teams means one manual reinstall for everyone.

1. **Enroll** at [developer.apple.com/programs/enroll](https://developer.apple.com/programs/enroll/).
2. **Make the Developer ID Application certificate** (only the Account Holder can):
   1. *Keychain Access → Certificate Assistant → Request a Certificate From a Certificate Authority*: your email, *Saved to disk*; save the `.certSigningRequest`.
   2. In [Certificates, IDs & Profiles](https://developer.apple.com/account/resources/certificates/list), **+** → **Developer ID Application** (G2 Sub-CA); upload the request; download the `.cer` and double-click it.
   3. In *My Certificates*, right-click the certificate → **Export** a `.p12` with a strong password.
   4. `base64 -i chord-developer-id.p12 | pbcopy` gives `MAC_CSC_LINK`; the password is `MAC_CSC_KEY_PASSWORD`. Keep the `.p12` and password in your password manager, then delete the file. The certificate lasts 5 years.
3. **Make an App Store Connect API key** (electron-builder recommends it over an Apple ID for CI ✅): *Users and Access → Integrations → App Store Connect API* → *Team Keys* → **+**, "Chord notarization", role **Developer**. Download `AuthKey_<KEYID>.p8` (offered once). Store `APPLE_API_KEY` (the file's whole text, from `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----`; the workflow writes it to a file for notarytool ✅), `APPLE_API_KEY_ID` (the key's ID) and `APPLE_API_ISSUER` (the *Issuer ID* above the key list).
4. **Add the five secrets** to `release`.
5. **Tag and approve.** *Choose how to sign* should say "Signing with Developer ID signing and notarization"; *Check the Developer ID signature and notarization* should print `source=Notarized Developer ID` three times (app, `.dmg`, `.zip`). Notarization can take hours for a new team; the macOS jobs allow 90 minutes. On a timeout, re-run.
6. **Check on your Mac**, with the `.dmg` downloaded in Safari (it carries the quarantine flag): it opens without *Open Anyway*; camera, microphone and location work once allowed, and screen sharing after *Screen Recording*. macOS asks **once** about *Chord Safe Storage*: click *Always Allow*.

**Without a Mac**, make the request with OpenSSL on Windows or WSL:

```sh
openssl req -new -newkey rsa:2048 -nodes -keyout developer-id.key -out developer-id.csr -subj "/emailAddress=you@example.com/CN=Your Name/C=US"
```

After step 2.2:

```sh
openssl x509 -inform DER -in developerID_application.cer -out developer-id.pem
openssl pkcs12 -export -legacy -inkey developer-id.key -in developer-id.pem -out chord-developer-id.p12
```

`-legacy` is for macOS's `security import`, which may reject OpenSSL 3's default `.p12` encryption ⚠.

---

## Windows: Azure Artifact Signing (preferred)

Artifact Signing (formerly Trusted Signing) is Microsoft's managed signing. electron-builder 26.18 calls it through `win.azureSignOptions` ✅, using the `TrustedSigning` module. The key never leaves Azure; only the client secret expires.

**Cost:** Basic is US$9.99 a month for 5,000 signatures ✅; a release uses about 25. Individuals must be in the US or Canada. Validation takes 1–20 business days.

**Decide first:** the certificate names whatever you validate, and installed copies pin that name, so keep it. **Individual:** your legal name, city, state and country appear (not street or email ✅); you need a photo ID and Microsoft Authenticator. **Organization:** a registered business and a monitored email on its own domain ✅.

1. **An Azure subscription**, pay-as-you-go, not free, trial or sponsored ✅ ([FAQ](https://learn.microsoft.com/azure/artifact-signing/faq)). As an individual, the billing account must be type **Individual**, with a legal name and address matching your ID. Fix them under *Cost Management + Billing*; the validation form can't edit them.
2. **Register** `Microsoft.CodeSigning` under *Subscriptions → Resource providers*.
3. **Create the account** (*Artifact Signing Accounts*): a resource group, e.g. `chord-signing`, the **Basic** tier and a region. The region fixes the endpoint (East US: `https://eus.codesigning.azure.net/`; the account's *Overview* shows yours). Account → `AZURE_SIGNING_ACCOUNT`; endpoint → `AZURE_SIGNING_ENDPOINT`.
4. **Validate your identity:** give yourself **Artifact Signing Identity Verifier** on the account's *Access control (IAM)* (older portals: *Trusted Signing Identity Verifier*). Under *Identity validations*, choose **Individual** or **Organization**, then **New identity → Public**; as an individual, pick the billing account. At **Action Required**, open the link with the same email and complete the ID check with your phone and Microsoft Authenticator ✅. Wait for **Completed**.
5. **Make a certificate profile:** *Certificate profiles → Create → Public Trust*, e.g. `chord-public` → `AZURE_SIGNING_PROFILE`. The value after `CN=` in its **Subject name** is `WIN_PUBLISHER_NAME`, exactly. Installed copies pin it; changing it later makes signed copies refuse updates.
6. **Give CI a sign-in:** *Entra ID → App registrations → New registration*, `chord-release-signing`, single tenant. Its *Overview* gives `AZURE_CLIENT_ID` (Application ID) and `AZURE_TENANT_ID` (Directory ID). *Certificates & secrets → New client secret* (up to 24 months) → `AZURE_CLIENT_SECRET`; set a rotation reminder. On the signing account's IAM, give the app **Artifact Signing Certificate Profile Signer** (older: *Trusted Signing Certificate Profile Signer*).
7. **In `release`:** the three `AZURE_*` IDs and the secret as **secrets**; the endpoint, account, profile and `WIN_PUBLISHER_NAME` as **variables** (unmasked, so the check step can print the publisher).
8. **Tag a release.** *Check the signatures (Windows)* lists each file `Valid`, signed by `WIN_PUBLISHER_NAME`, timestamped. SmartScreen can still warn about a new publisher until it builds reputation.

⚠ **Windows on Arm:** whether `TrustedSigning` runs on `windows-11-arm` is unverified. If not, sign the arm64 build from an x64 runner (electron-builder can cross-build `--arm64`).

A federated credential (OIDC) could replace the client secret later. It isn't built.

## Windows: a `.pfx` certificate (fallback)

Use this only without Artifact Signing. Publicly trusted code-signing keys now live in hardware, so new OV and EV certificates don't come as `.pfx` files ✅. **SignPath Foundation** signs open source for free, but needs its own workflow integration and per-release approval (ARCHITECTURE.md §15.2).

1. `base64 -w0 chord.pfx` (or `[Convert]::ToBase64String([IO.File]::ReadAllBytes('chord.pfx'))` in PowerShell) → `WIN_CSC_LINK`; the password → `WIN_CSC_KEY_PASSWORD`.
2. Optionally set `WIN_PUBLISHER_NAME`; otherwise the certificate's CN is pinned.
3. Tag a release and check as above.

## Linux

Nothing to provide: AppImage, `.deb` and `.rpm` carry no OS signature. Cloudsmith will sign the apt and dnf repositories with a GPG key it makes per repository by default, so its upload needs only a Cloudsmith API key ⚠. If your own GPG key is used instead, it belongs in `release`. Flathub signs what it builds.

---

## Chord Player: castLabs VMP

Chord Player (ARCHITECTURE.md §9, `apps/player`) runs on castLabs ECS. Streaming services play only in a build that castLabs' EVS service has **VMP-signed** for production. This is separate from code signing.

**Turns on with** `EVS_ACCOUNT_NAME` and `EVS_PASSWD` (your castLabs EVS account, S14 §5) in `release`. `.github/workflows/player.yml` VMP-signs the Windows and macOS builds of a `player-v*` tag (`.github/workflows/player-release.yml`); they wait for `release`'s reviewers and fail without the secrets. Other builds keep ECS's development signature: enough for the smoke test, not the services. **Linux has no VMP.**

1. *Install castLabs EVS*: `castlabs-evs` 1.3.2, pinned by hash (`apps/player/build/evs-requirements.txt`), in its own venv, run with `python -I`.
2. *Sign in to castLabs EVS* (the only step that sees the secrets): `castlabs_evs.account --no-ask reauth`. A wrong login fails here, and nothing retries. Tokens (`EVS_CONFIG_FILE`) and the signature cache (`EVS_CACHE_FILE`) live in the runner's temp folder; *Forget the EVS tokens* deletes them even after a failure.
3. *Package* (`apps/player/scripts/package.mjs`, `EVS_NO_ASK`), in castLabs' order:
   - **macOS:** fuses flipped, then VMP (`sign-pkg`), in `afterPack`; then code signing.
   - **Fuses** must be exactly the set castLabs accepts (`apps/player/scripts/after-pack.mjs`); any other change gets *Binary signature denied*.
   - **Windows:** code signing, then VMP. VMP covers only `Chord Player.exe`: `sign-pkg` signs a SHA-512 of the whole file into `Chord Player.exe.sig`, so the `.exe` is signed first and never touched after. The Widevine CDM isn't in the zip; ECS downloads it, signed by Google.
   - `verify-pkg` checks the signature; the job fails if it doesn't hold.

**Without the secrets** (forks, PRs) the binaries stay as castLabs built them: only Widevine's test servers accept them, so they're for tests, not release.

**Windows code signing of Chord Player:** `Chord Player.exe` from 0.1.2, and every DLL and `.node` from the next release, with the **same Azure setup as Chord**. `player.yml` checks the secrets and variables first and passes them to the Windows *Package* step of a release build only. `apps/player/electron-builder.config.ts` signs only production (VMP) builds: `Chord Player.exe`, and via `signExts: ['.dll', '.node']` ECS's DLLs in 44.10.1+wvcus: `d3dcompiler_47.dll`, `dxcompiler.dll`, `dxil.dll`, `ffmpeg.dll`, `vk_swiftshader.dll`, `vulkan-1.dll`. Chord re-signs `d3dcompiler_47.dll`; `dxil.dll` keeps Microsoft's signature, which the check accepts from Microsoft for that file only.
- Order: electron-builder signs after `afterPack` and before VMP. `verify-pkg` then checks the VMP signature, and the smoke test plays a Widevine stream with it.
- *Check the code signatures (Windows)* lists every `.exe`, `.dll` and `.node` in the zip. In a release it fails unless each is `Valid`, timestamped, from `WIN_PUBLISHER_NAME`.
- Builds before 0.1.2 aren't code-signed.

**Your steps:**
1. *Settings → Environments → release → Deployment branches and tags*: add a **Tag** rule, `player-v*`. Without it a player tag can't use the environment.
2. *Environment secrets*: `EVS_ACCOUNT_NAME`, then `EVS_PASSWD`, typed from your castLabs account.
3. Delete `EVS_ACCOUNT_NAME` and `EVS_PASSWD` from *Repository secrets* if present.

- **Tokens expire about monthly.** CI signs in afresh; if castLabs changes that, *Sign in to castLabs EVS* is where it fails.
- **Check a released player** with [widevine-player.md](../testing/widevine-player.md), and its VMP status offline with `castlabs_evs.vmp verify-pkg`.
- A release also needs `CHORD_UPDATE_SIGNING_KEY` in `release`; Chord installs a player only from a manifest that key signed.

---

## After the first signed release

- Set the variable **`CHORD_REQUIRE_SIGNING`** to `true` in `release`. A tag build whose secrets went missing then fails, instead of shipping copies that refuse to install (Windows) or that Gatekeeper blocks (macOS).
- The draft's notes say "Signed for Windows, and signed and notarized for macOS" in place of the unsigned warning. Update ARCHITECTURE.md §15.2 and ROADMAP.md *Where we are*.

**Renewing:**
- **Apple:** a new Developer ID certificate from the same team is accepted. Replace `MAC_CSC_LINK` and `MAC_CSC_KEY_PASSWORD`. API keys don't expire.
- **Azure:** the certificates renew themselves. Rotate `AZURE_CLIENT_SECRET` before it expires.
- **`.pfx`:** a renewed certificate must keep the same CN, or pin both names for one release first.

---

## macOS in-app updates: not built yet

A signed Mac copy could replace itself, but Chord doesn't do that yet. It would need per-architecture manifests (`latest-mac-<arch>.yml`, uploaded with the `.zip`, since Squirrel.Mac never installs the `.dmg`) signed and trusted in `apps/desktop/scripts/sign-update-manifests.mjs` and `manifestFor('darwin', …)`; `installable()` true only for a Developer ID-signed copy in a writable location (`app.isInApplicationsFolder()`); and Squirrel.Mac accepting the update only with the same Team ID and bundle ID ✅. Ad-hoc copies can't make the jump, so their first signed release is a one-time manual install. The code lives in `apps/desktop/src/main/update-installer.ts` and `update-signing.ts`.

---

## Microsoft Store (optional, off)

`apps/desktop/electron-builder.config.ts` has a drafted `appx` block that nothing builds by default. The Store signs and updates its own packages, so a Store copy needs no certificate and never uses Chord's updater. Registration is free for individuals ✅.

1. **Register** at [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com): *New product → MSIX or PWA app*, reserve "Chord".
2. **Copy the product identity** into the build: `CHORD_STORE_IDENTITY_NAME` (*Package/Identity/Name*), `CHORD_STORE_PUBLISHER` (*Package/Identity/Publisher*, the `CN=…` GUID) and `CHORD_STORE_PUBLISHER_DISPLAY_NAME` (*Package/Properties/PublisherDisplayName*). None are secret.
3. **Tiles:** an `appx` folder under `apps/desktop/build/` with `StoreLogo.png` (50×50), `Square44x44Logo.png`, `Square150x150Logo.png` and `Wide310x150Logo.png`; without them, placeholder art is used.
4. **Build on Windows:** `pnpm --filter @chord/desktop package --win appx --x64`, then `--arm64`. Packages land in `apps/desktop/release/`.
5. **Submit** both. `runFullTrust` needs a one-line reason ("a desktop web browser"). ⚠ Read the Store's browser policies first.

Still to check: links reach Chord through `apps/desktop/build/appx-extensions.xml`; *Make default* deep-links to the installer's `registeredAppUser=Chord` entry, which a Store copy lacks; and the "new version" toast must not link to GitHub in a Store copy.
