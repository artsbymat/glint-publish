# Glint Publish

Publish selected notes from Obsidian as a [Glint](https://github.com/artsbymat/glint) site hosted on GitHub Pages.

Glint Publish keeps the repository as the source of truth. Your vault stays local; only the notes, attachments and site customizations you select are committed. GitHub Actions builds the site with a pinned Glint release and deploys `public/` to Pages.

## What it does

- Signs in with the public **Glint Publish** GitHub App using OAuth device flow.
- Creates a new site repository or uses an existing one the app can access.
- Shows new and changed files alongside explicit removal candidates, then reviews the exact changes before each commit.
- Publishes everything in one atomic commit and follows the GitHub Actions run from the status bar.
- Uses frontmatter and local folder filters to decide what is checked by default.
- Syncs notes, attachments, canvases, and bases as-is. Glint resolves Obsidian wikilinks, embeds, canvases, and bases during the build.
- Stores access and refresh tokens in Obsidian SecretStorage, never in `data.json`.

## Requirements

- Obsidian 1.13.0 or later.
- A GitHub account with permission to install the Glint Publish app.
- A public repository for GitHub Pages on free GitHub plans. Private repositories work with paid plans.

## Install and set up

1. Install and enable **Glint Publish** in Obsidian.
2. Run **Publish changes** from the ribbon, command palette, or status bar.
3. **Connect GitHub.** Choose **Copy code and open GitHub**, enter the code, and approve the app. Then choose **Continue on GitHub** and install the app on the account that will own the site. Choose **All repositories** so repositories created later are included; with **Only select repositories**, add the new repository to the installation after creating it.
4. **Your site.** Choose **New site** or **Existing site**.
   - A new site uses `<owner>.github.io` or `<owner>.github.io/<name>`. GitHub allows only one site without a name per account, so that address is unavailable when its repository already exists.
   - An existing site is any repository the app can access. If it already has a Glint configuration, its title and address stay the same.
   - Setup uses the vault’s root `index.md` or a single note with `permalink: /index` as the homepage. Otherwise choose a note. Resolve conflicting homepages before continuing.
   - **More options** holds the repository visibility, branch, notes folder and your own domain.
5. **Create site.** Setup asks you to confirm the homepage. It creates the repository if needed, with the site address in its **About** section, and configures Pages to use GitHub Actions. It then commits the Glint configuration, build script, and deploy workflow. This commit does not start a build. Setup switches existing branch-based Pages sites to GitHub Actions.
6. **Choose files.** **Publish changes** opens with the homepage and every file it leads to already selected, including files linked from those files. Drafts, `publish: false` notes and excluded folders stay out. A Base can show notes that nothing links to, so check the list before you publish. The site goes online after this first publish. If you close the dialog, the status bar shows **Glint: Choose files** until you publish.

If the chosen homepage is already on the site unchanged, setup builds right away and skips step 6.

If Pages cannot be configured automatically, enable it manually in **Repository settings → Pages** and choose **GitHub Actions** as the source.

Setup asks for confirmation before replacing repository content. After setup, log out to connect a different repository. You can resume an incomplete setup from Settings.

## Publishing

Open **Publish changes** to compare the repository branch with your vault.

- **New** notes are checked when frontmatter or an included folder opts them in.
- **Changed** notes are checked by default. Attachments are selected through references, included folders, or a manual selection.
- **Missing or excluded locally** and **Live files** list files you can remove from the site. Choose **Remove from site** in the file menu, then review the removal. Local files stay in the vault.
- **Add linked files** follows links to eligible notes, canvases, bases, and media. Automatically selected media follow the notes that reference them.
- The **selected** count at the bottom shows only the selected files. Choose it again to show every file. Selecting more than 100 files at once asks for confirmation.
- **Publish this file** starts the review with that file and its eligible attachments selected. Go back to selection to adjust the list.

Saving folders retains eligible manual selections for the same destination. A file that becomes excluded will never be selected for removal automatically.

**Review and publish** shows the site address and each planned update or removal. The repository, branch and notes folder are in **Settings → Glint Publish → Advanced**. Select a file to preview it, then use **Previous** and **Next** to check the rest. The confirmation button shows how many files will be published or removed. The plugin validates the bytes it uploads against the reviewed files and pushes one commit. If the selected local content or the remote branch changes, the plugin reloads the comparison and asks you to confirm again.

The dialog shows each step: upload, save to GitHub, and the site update. If the site update fails, choose **View on GitHub** to diagnose or rerun the workflow. You can close the dialog while the status bar follows the deploy.

### Per-file actions

Row menus and the file menu provide **Open file**, **Open site**, **Show site link**, **Compare with live version**, and **Use live version**. Selecting a file name opens the same preview on desktop and mobile: rendered notes, source text, a line diff against the live version, or both images. **Use live version** overwrites the local file after confirmation and cannot be undone from the dialog.

## Selection rules

Selection uses this precedence:

1. Frontmatter `publish: false`, `draft: true`, or an excluded folder excludes a file.
2. Frontmatter `publish: true` or an included folder opts a file in.
3. Other new notes start unchecked. Changes to already published notes start checked.

Configure included and excluded folders in **Settings → Glint Publish** or with **Folders** in Publish changes. Choosing a folder covers everything inside it. Both lists are stored locally for the vault. Dotfiles, the Obsidian configuration folder, and the trash are ignored. Glint’s `ignorePatterns` control the separate build step. The plugin can copy plain paths from that list to its own excluded folders.


Glint still handles `unlisted`, `password`, and `stealth` frontmatter during the build. Choosing a homepage edits only its permalink. During setup this edit is saved locally after the GitHub commit succeeds, and published with your first publish.

If an existing repository enables the `explicit-publish` plugin, Glint hides notes without `publish: true`. Setup offers to turn that plugin off. Otherwise, keep both mechanisms in mind when selecting notes.

## Site customization

Open **Settings → Glint Publish → Appearance → Fonts** to set the font families for your site title, headings, body text and code. Search the bundled Google Fonts catalog and choose a family or **Use default**. For sites configured to use local fonts, enter a family name or leave the field blank to inherit the site default. Save your changes, then select `glint.config.yaml` in **Publish changes**.

Use **Preview** to check the selected fonts on your site before publishing.

You can also create or edit the following files under **Appearance**, or place them directly at the root of your vault. CSS and JavaScript can be hidden in Obsidian’s file explorer.

| Vault file | Repository destination | Purpose |
| --- | --- | --- |
| `glint.css` | `assets/styles/glint.css` | Override theme colors, fonts and layout. |
| `glint.js` | `assets/scripts/glint.js` | Run an ES module in the published site. |
| `glint-icon.png` | `assets/images/icon.png` | Supply a square PNG for favicon generation. |

1. Choose **Create** for CSS or JavaScript. The CSS template includes commented examples for light and dark themes. For example, uncomment `--secondary` in each palette to change link colors. The JavaScript template handles initial load and Glint’s `nav` event. Only publish code you trust.
2. Choose **Choose image** for the icon. Use one square PNG, for example 32, 128, 192 or 512 pixels wide. Replacing the local copy requires confirmation. If the project has a higher-priority static icon, resolve it in the repository first.
3. Save locally. In **Publish changes → Site customization**, select each new or changed file explicitly. Check the destination and any replacement in **Review and publish**. These files share the same commit as the selected notes.
4. To remove a customization, use **Remove from site** under **Live files** or **Missing or excluded locally** and confirm in review. The vault copy stays local. To revert an edited live file, remove the local copy first or restore its previous contents.

The three root names are reserved. If the repository already has an ordinary attachment with one of these names directly inside its notes folder, move it before using this feature. Files in nested vault folders retain their normal attachment behavior. Existing project styles and scripts with different names stay in place.

## Preview on your computer

On desktop, run **Preview site** or choose **Settings → Glint Publish → Preview → Start**. The plugin builds the site with the same Glint version and configuration as your repository, opens it in your browser, and rebuilds it when you save a note, `glint.css`, `glint.js` or `glint-icon.png`. Stop it from the status bar, from settings, or by closing Obsidian.

- The first preview asks before it downloads Glint, about 15 MB. The plugin checks the archive against the release’s `SHA256SUMS` and keeps the program in your user cache folder, outside the vault. A new Glint version asks again and replaces the old one. To delete the program, choose **Settings → Glint Publish → Advanced → Glint on this computer → Remove**.
- The preview shows every file that is not in an excluded folder, including notes you have not published. Only this computer can open it, and nothing is uploaded.
- Generated pages stay in the cache folder while the preview runs and are deleted when it stops. A vault with 10,000 notes took about a minute, 1.4 GB of memory and 450 MB of disk space.
- Social images are skipped. Files you added directly to the repository, such as other styles, components or local plugins, are not included.

## Site settings

`glint.config.yaml` in the repository owns `pageTitle` and `baseUrl`. **Settings → Glint Publish** loads the current values and commits only that file when you save them. The site address, branch and notes folder are under **Advanced**; branch and notes folder stay local to the vault. Use **Homepage → Change** to switch homepages locally. Move or rename a root `index.md` first. Review the old and new notes together in **Publish changes**. If the replacement homepage is missing or excluded, restore it or adjust filters first. For an old homepage that is missing locally, choose **Remove from site** explicitly.


Open **Site features** to turn search, graph, Excalidraw, Canvas, Bases, math and other parts of the site on or off. **Save** commits all changes together and starts one build. Only the enabled state changes in `glint.config.yaml`; layout, options and comments stay as written. Excalidraw needs Glint v0.1.11 or later. Page types, privacy plugins such as `encrypted-pages`, and comments are not listed, because switching them can break or expose pages or needs more configuration. Edit those in the repository.

Setup records the latest stable release in `.glint-version`. Builds use that version until you run **Settings → Glint Publish → Advanced → Check for upgrade** and confirm **Commit upgrade**. For older standard projects, this also migrates the build script and workflow to read the pin. Review customized build files manually.

## Hosting model

The plugin writes:

- `content/` — selected notes and attachments.
- `glint.config.yaml` — Glint configuration.
- `scripts/build-site.sh` — downloads the pinned Glint release, verifies `SHA256SUMS`, and runs `glint build`.
- `.github/workflows/deploy.yml` — builds with `--cache-dir .glint-cache`, restores and saves snapshots on pushes, and deploys `public/` with GitHub Pages actions.

GitHub Pages serves the deployed artifact. The plugin does not keep a copy of the remote tree beyond the current review.

## Privacy and security

- The plugin talks only to `api.github.com` and GitHub's OAuth endpoints. If you approve the preview download, it also gets Glint from `github.com/artsbymat/glint` and runs it on your computer.
- When you review publishing changes, Glint Publish lists vault paths locally to find notes and linked attachments and compare them with the site. It uploads only the content you approve. The folder picker lists folders locally.
- Device codes and site links are selectable, and are copied only when you choose a copy button.
- Tokens are read and written through Obsidian SecretStorage. Logging out clears them.
- The GitHub App requests `actions: read`, `contents: write`, `metadata: read`, `pages: write`, `repository_creation: write`, and `workflows: write`.
- **View log** on a failed publish and the **Show debug log** command open a short record of plugin steps (sign-in, setup, settings and publishing), file counts and sizes, the failed build step, error types and GitHub status codes. It leaves out file names, note content, repository and account details. The log stays in memory until Obsidian closes and is never sent automatically; you copy it yourself.
- Published notes are public if the repository or Pages site is public. Review the selection before publishing.

## Development

```bash
npm install
npm run dev        # watch build
npm run typecheck
npm run lint
npm test
npm run build      # production main.js
```

Source layout:

- `src/auth` — device flow and SecretStorage tokens.
- `src/github` — REST client and typed endpoints.
- `src/publish` — scanning, hashing, diffing, commit, and build polling.
- `src/site` — Glint configuration and repository setup.
- `src/ui` — review and preview, onboarding, settings, filters, and status bar.
- `test` — unit tests with a minimal Obsidian mock.

## Releasing

After updating the version in `manifest.json`, push the release tag:

```bash
git tag v1.0.0
git push origin v1.0.0
```

The workflow publishes a GitHub release with `main.js`, `manifest.json`, and `styles.css`. It uses the unprefixed version for the release tag so Obsidian can find it.

To refresh the bundled font catalog for a release, set `GOOGLE_FONTS_API_KEY` in your environment and run `npm run update:google-fonts`. Commit the generated catalog with the release changes.

## License

MIT. See [`LICENSE`](LICENSE).
