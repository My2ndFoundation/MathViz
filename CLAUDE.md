# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

A collection of **single-file, zero-dependency HTML math/physics visualization teaching tools** with a bilingual Chinese/English UI (Chinese default). Each `.html` opens directly in a browser — no build system, package manager, or dependencies. All tools share one Canvas-2D engine that renders a rotatable 3D scene ("dark oscilloscope / astronomical instrument" aesthetic).

- `design-system/math-viz-design-system.md` — **the design spec and source of truth** (Chinese). Tokens, components, canvas drawing language, interaction vocabulary.
- `design-system/math-viz-starter.html` — the canonical starting template. Contains all design tokens + the full engine + a declarative config layer. **Copy this to make a new tool.**
- `outputs/*.html` — finished tools built on the engine.
- `tools.json` — the registry of record for every published tool (id, bilingual copy, semver `version`, `engine`, `changelog`); `index.html` embeds a mirrored `TOOLS` array, and both are updated together whenever a tool is published or upgraded.
- `app.html` — the navigation shell: a collapsible sidebar plus a main content area that loads a tool in an **iframe** (iframe, not injection: every tool is a whole page with its own top-level `state`/`cam`, full-screen canvas and keyboard shortcuts, so two of them in one document would collide). It reads `tools.json` at runtime when served, and falls back to its own embedded minimal list (id / file / cat / accent / title / kicker) when opened from `file://`. That fallback list is **generated, not hand-maintained** — see below. Tools themselves are never modified and stay independently openable.
- `archive/` — retired tools that are no longer registered or linked from the landing page (e.g. `trig-essence-3d.html`, the original hand-written tool the design system was extracted from).
- `scripts/sync_registry.py` — propagates `tools.json` into its mirrors (see below).
- `chess/`, `cryptography/` and `python/` — three **independent subprojects**, each with its own registry, core modules, navigation shell and validation gate. Everything above this line describes the maths collection only; see "Subprojects" below before touching any of them.

## Registry sync is automated

`tools.json` is the single source of truth; `scripts/sync_registry.py` propagates it:

- **`app.html`** is rewritten automatically between the `/* >>> GENERATED:TOOLS */` … `/* <<< GENERATED:TOOLS */` markers. Never edit that block by hand.
- **`index.html`** is *partly* generated: `version` / `engine` on every `TOOLS` entry are **rewritten** from `tools.json` (they are facts, not copy), while id / file / cat / accent are only *checked*, because the entries also carry hand-written `desc`/`tag` copy a generator shouldn't invent. If the check fails, write the entry yourself.

  The version rewrite exists because the old check ignored those two fields, and **48 of 62 entries had silently drifted** — `pi`/`phi` sat at `1.0.0` in the gallery while `tools.json` said `1.2.0`. A mirrored field that nothing verifies will drift; the gallery now prints those numbers on the cards, and printing a wrong version is worse than printing none.

**Version numbers are also cache keys.** `app.html` stamps every iframe URL as `<file>?lang=<l>&v=<version>`, and the gallery cards do the same. GitHub Pages serves HTML with `cache-control: max-age=600` and browsers hold copies well past that — a shipped upgrade could sit invisible behind a stale copy until the user cleared their cache (this happened). The version in the URL makes a new release a new URL. The gallery page itself gets `?v=<fingerprint>` — a djb2 hash over all `id:version` pairs — since it embeds its own copy of the registry. Consequences: `minimal()` in `sync_registry.py` must keep emitting `version`, and app.html's runtime `tools.json` mapping must keep copying `d.version`. Drop either and every URL silently becomes `?v=0`, which is the same as having no cache key at all.

Three layers keep it honest, so "remember to mirror it" is never a step:

```bash
python3 scripts/sync_registry.py          # rewrite app.html, report index.html gaps
python3 scripts/sync_registry.py --check  # verify only; exit 1 if out of sync
```

- `.githooks/pre-commit` runs it on any commit touching `tools.json` / `app.html` / `index.html`, re-stages a regenerated `app.html`, and blocks the commit if `index.html` still lags. Enable once per clone: `git config core.hooksPath .githooks` (bypass with `--no-verify`).
- `.github/workflows/registry-sync.yml` re-runs `--check` on every push and PR, plus the `node --check` syntax gate over `app.html`, `index.html` and every tool — so a clone without the hook configured still can't merge drift.

## Subprojects — `chess/`, `cryptography/` and `python/`

> **MathViz owns the ecosystem; each subproject owns itself.**

`chess/`, `cryptography/` and `python/` sit beside the maths collection, not inside it. They share
the repository, the deployment, the design philosophy and the single-file/bilingual rules — and
share nothing else. All three have the same shape:

```
<sub>/app.html  <sub>/index.html  <sub>/<sub>-tools.json  core/  tools/  scripts/
```

**Registry isolation is a hard boundary.** Four registries, mutually disjoint:
`tools.json` → `outputs/*.html`, `chess/chess-tools.json` → `chess/tools/*.html`,
`cryptography/cryptography-tools.json` → `cryptography/tools/*.html`,
`python/python-tools.json` → `python/tools/*.html`.
**Never register a subproject tool in the root `tools.json`**, and never point a
subproject registry at `../outputs/`. `scripts/sync_registry.py` does not govern subprojects; each
has its own gate, run by `.githooks/pre-commit` and `.github/workflows/registry-sync.yml`:

```bash
python3 chess/scripts/check.py
python3 cryptography/scripts/check.py
python3 python/scripts/check.py
```

**Editing model (all three).** `core/**/*.js` is the single edit source; `scripts/inline_core.py`
injects it into the `/* >>> GENERATED:X */ … /* <<< GENERATED:X */` regions of `tools/*.html` so
each page stays self-contained and `file://`-openable. **Never hand-edit a GENERATED region** —
change `core/`, then re-run the script. Each subproject also owns its i18n keys
(`chess-lang` / `chess-nav`, `cryptography-lang` / `cryptography-nav`,
`python-lang` / `python-nav`) and defaults to **English**, unlike the maths tools' Chinese default.

**The three shells share no code, so they share a contract instead:
`docs/superpowers/subproject-nav-contract.md` (v2.1).** Nine clauses the six navigation pages
(each subproject's `app.html` + `index.html`) must satisfy — the `?v=` cache key on every
outbound URL, `version` on every FALLBACK entry, the single self-healing `PARENT_HOME`,
`target="_top"` on the return link, the gallery filling the stage, the closed accent set,
i18n semantics, iframe history, and the shared gallery background. Read it **before touching any shell, and before
adding a fourth subproject** — it doubles as that subproject's acceptance list.

Nine of those rows now have a mechanical gate: **`scripts/check_nav_contract.py`** scans all six
nav pages plus the root `index.html`/`app.html`, and for the two clauses that static text cannot
see it evaluates the page script in node's `vm` against a stub DOM — `#btnAlone`'s `?v=` must equal
the iframe's (hardcoding one to `v=0` passes every "does it have a `?v=`" assertion), and `TOOLS` /
`FALLBACK` / `<group>_LABELS` must exist and be non-empty after evaluation (deleting
`var TOOLS = FALLBACK;` leaves the syntax gate green and the page semantically dead).

A navigation behaviour landing in only one subproject is the failure mode this exists for:
`?v=` shipped in cryptography and was missing from chess for a whole season — six upgrades
of `chess-board-algorithms` (up to 1.7.0) could have been sitting behind stale GitHub Pages
copies (PR #158). Worse, the FALLBACK-`version` rule was written down *here* and in
cryptography's own source comments while all 54 of its FALLBACK entries lacked the field —
under `file://` every card read `v0`. **A clause with no gate is not a clause**; when you add
one to the contract, add its gate and prove the gate goes red.

**Adding a subproject touches five wiring points outside its own directory.** Miss one and the
symptom is usually "green locally, red on CI", because two of the gates enumerate
`git ls-files '*.html'` rather than what you changed:

1. `scripts/apply_branding.py` — `BRAND_PAGES` (the two nav pages get a `GENERATED:BRAND-LOGO`
   region; every page gets `GENERATED:FAVICON`).
2. `scripts/apply_footer.py` — `LANG_CFG` **and** the `SUBPROJECTS` tuple `subproject_of()` reads.
   Miss it and the new nav pages are treated as root pages: wrong `LKEY`, wrong privacy path, and
   **running the script overwrites the correct values the pages already had**.
3. Root `index.html` — a subproject card (`target="_top"`, `href` with `?lang=`, an accent from the
   closed set). `sync_registry.py` does not govern these cards; `check_nav_contract.py` does.
4. `.githooks/pre-commit` — a section that runs the subproject's generators and its `check.py`.
5. `.github/workflows/registry-sync.yml` — the subproject's `check.py`, plus its pages in the
   inline-script syntax loop. **Actions runs the workflow file of the branch under test**, so a
   branch cut before this change never runs the new steps.

### cryptography/ specifics

**All five chapters are built — 27 tools, 16 gates.** The planned scope is closed, so new work here
is upgrades, fixes, or tools beyond the original plan, not "continue chapter N".

Chapters are a fixed closed set — 1 古典密码 · 2 机械密码 · 3 密码分析 · 4 现代密码学 ·
5 量子时代密码学; both `app.html` and `index.html` group by `chapter` and their `CHAPTER_LABELS`
must stay byte-identical. Accents are the closed set cyan / rose / violet / emerald / orange.
New tools are copied from `cryptography/tools/_skeleton.html` — the template opts out of algorithms
with `GENERATED:ALGOS none` and *does* participate in inlining; an **empty** list is a hard error on
purpose, because empty is the shape a slip takes (write the markers, fill them in later).
Authoring workflow: `.claude/skills/crypto-viz-tool/SKILL.md`. Architecture: `docs/superpowers/cryptography.md`.
**How it was built and what to know before changing it: `docs/superpowers/prompts/cryptography-handoff.md`** —
it carries the API signatures that trip people up, the four quantum gates, and every brief error that
implementers caught.

Two more things that bite and are not guessable. **The FALLBACK arrays must carry `version`**: the
gallery's version badge and the `?v=` cache key both read it, and under `file://` FALLBACK is the only
data source — omit it and every card offline reads `v0` while the site looks perfect.
`fallback_check()` only compares **id sets**, so it cannot catch this; `fallback_version_check()` now
does. That gate arrived late, and this paragraph is why it had to: the rule was written down here *and*
in `cryptography/index.html`'s own comment ("FALLBACK 现在也带 version") while **all 54 entries across
the two pages lacked the field** — documented, believed, and false for as long as the gate was missing.
And **`_skeleton.html`
deliberately has no `GENERATED:QUANTUM-SIM` markers** — inlining a quantum simulator into a Caesar page
is dead weight; the pages that need it add the pair themselves.

Three invariants `check.py` enforces that you will not guess, each with an incident behind it:

1. **Portability.** No file under `core/`, `examples/` or `tools/` may contain a parent-directory
   relative path. The whole `cryptography/` directory must still run after being copied elsewhere;
   the only outward references are the single `PARENT_HOME` constant in `app.html` / `index.html`
   (the "back to MathViz" link, which hides itself when the parent is absent). This decays
   silently otherwise — one stray `../outputs/foo.js` breaks nothing until someone moves the folder.
2. **No literal `<` + `script` + `>` sequence in a `core/` or `examples/` `.js` file, including
   inside comments.** The repo's `awk '/<script>/{f=1;next}…'` extraction recipe silently drops such
   lines, so the syntax gate would be checking different bytes than the browser runs; paired with a
   `<` + `!--` it can flip the HTML tokenizer and swallow the page. One was inherited from chess.
3. **`CRYPTO-CORE` must be inlined before `CRYPTANALYSIS`, `ALGOS` and `QUANTUM-SIM`.** Those modules
   capture `root.CryptoCore` at load, so the wrong order gives a page that loads clean and then dies on
   the user's first interaction. Verified: with the order swapped, the inline gate, the syntax gate and
   the algorithm-evaluation gate are all green — only the order gate is red.

A related trap worth knowing when adding gates: `node -e` **and** `node` reading a script on stdin
both define `module` and `require`, so a UMD module tested that way takes its **node** branch. To
exercise the browser branch you need `vm` with a bare context. A gate that tests the wrong branch is
worse than no gate — it advertises coverage it does not have.

### python/ specifics

Python programming practice for one A-level Computer Science student. Design:
`docs/superpowers/specs/2026-09-16-python-subproject-design.md`. It is the third subproject and the
one that breaks the most assumptions inherited from the other two:

- **No canvas and no runtime.** The other two subprojects render a scene; these pages are a code
  editor with three modes — read a worked program with per-line notes, fill in the blanks it leaves
  behind, or shadow-trace it keystroke by keystroke. **Nothing executes Python in the browser**;
  correctness is decided by comparing what the student typed against the source
  (`core/judge.js`), not by running it. The expected stdout is checked at build time by CPython
  instead, which is the whole reason the programs are real `.py` files.
- **Three generator scripts, and `.py` is a second class of edit source.**
  `python/scripts/inline_core.py` injects `core/**/*.js` into the seven
  `GENERATED:{PY-LEX,STORE,EXERCISE,EDITOR,JUDGE,TRACE,INTERACT}` regions — all seven are required
  on every page, there is no per-page opt-in list. `python/scripts/build_programs.py` injects
  `programs/ch*/` (a `chapter.json` plus the `.py` files it names) into `GENERATED:PROGRAMS`, and
  writes the derived `programs` / `lines` fields back into `python-tools.json`.
  `python/scripts/sync_fallback.py` writes the `GENERATED:FALLBACK` region of both navigation
  pages from `python-tools.json` (`app.html` without `desc`, `index.html` with it).
  **Never hand-edit any of these regions**; edit `core/*.js`, `programs/ch*/` or
  `python-tools.json`, then re-run the corresponding script.
- **Module order does not matter here.** Unlike cryptography's `CRYPTO-CORE`-first rule, every
  python core module takes its dependency lazily (`factory(function () { return root.PyLex; })`),
  so the gate to write is "did someone grab `root.X` in the factory arguments", not an order check.
- **Modules are a fixed closed set of 8** (`MODULE_LABELS`, byte-identical in `app.html` and
  `index.html`), accents the same closed cyan / rose / violet / emerald / orange, new tools copied
  from `python/tools/_skeleton.html` — which opts out with `GENERATED:PROGRAMS none`, the same
  "empty is the shape a slip takes" sentinel cryptography uses.
- **Authoring rules nobody guesses.** Three have gates: every program has at least one
  blank (`blank_presence_check`). Hint tiers are split by the explicit marker ` || ` (a space on each
  side), and the number of tiers must equal the blank's `level` — semicolons are ordinary punctuation
  again (under the old separator chain a `；` inside a level-1 hint cut it short). A `lineNotes`
  anchor **may** sit inside a blank body: line notes only render in read mode, and the leak guard is
  `line_note_reader_check`, which pins the places in `core/` that read `lineNotes` — not the anchor's
  position. And one rule no gate can see: **the page never shows a program's output** (`run.expect` is
  for the gates only), so a string literal in a blanked line that can only be learned from the output
  must be given in the last hint tier.
- **The scipy-stack tier (M6) is only as real as the machine it runs on.** A program whose `requires`
  names numpy / pandas / matplotlib is run against `run.expect` like any other — the tier is read from
  `requires`, not from the module. CI installs **pinned** versions (`numpy==2.3.1 pandas==2.3.0
  matplotlib==3.10.3`, in `registry-sync.yml`; printed formats drift between releases, and `run.expect`
  was generated on exactly these) and sets `PYTHON_GATES_REQUIRE_SCIPY=1`, so a missing library is red
  there (despite its name, since #196 the variable covers pygame too). **Locally a missing library is skipped with a one-line count and the gate stays green** — run
  with the variable set. Without it, two lines carry the skips: "程序真跑 … N 段因缺库跳过" counts only the
  scipy-stack tier (pygame programs are compile-only there and never appear in it), and a pygame skip
  shows up only at the end of the "性质比对" line. `scipy` is allowed in `requires` but CI does
  not install it: using it means adding it to the pinned install step in the same PR. And the property
  gate compares value **and type at every level** (#192) — `[np.int64(3)]` against `[3]` is red, so
  entry functions hand back built-ins via `.tolist()` / `int()` / `float()`.

Its gate is `python3 python/scripts/check.py`, run by the hook (on `python/{core,programs,tools,scripts}/`,
`python/python-tools.json` and the two navigation pages) and by `registry-sync.yml`.

Two skills carry the working knowledge: `.claude/skills/python-drill-tool/SKILL.md` is the author's
rulebook (how to write a program, blank a line, add a page, and which gate guards what), and
`.claude/skills/python-content-wave/SKILL.md` is the orchestrator's run for a batch of pages — program
list, parallel builders, one integration branch, one final review, one PR per wave.

## pfapp/

`pfapp/` 是**一份代码构建四个 PrimeForge Desktop 应用**（math / chess / crypto / python，按
`MATHVIZ_TARGET` 选目标，配置在 `pfapp/targets/<t>/`），外加每个目标一个**内容包**。内容包由
`pfapp/extract/` 从网页版提取（注册表、工具页原样、导航页的组标签、python 的 `.py` 原文）——
**网页版是唯一的内容源**，pfapp 里不写、不改任何内容。设计：`docs/superpowers/specs/2026-11-07-mathviz-pfapp-design.md`。
它是 Bun + Next.js 项目，与四个注册表互不相干：不在 `tools.json` 或子项目注册表里登记任何东西。

**门：`cd pfapp && bun run check:content`**（`pfapp/scripts/check.ts`）。四个目标各提取一次，
逐项比对**同一棵树**里的网页版：每页 sha256、注册表每一条都在 catalog 里且没有多余条目、
payload 没有多余文件、组标签与导航页一致、python source 是 `.py` 原文；再查同一棵树提取两次
逐字节相同、`pfapp/` 下被 git 跟踪的 `.html` 为 0。条数全从注册表推，网页版加一页不会让它变红；
它也**不**与已发布的内容包比——「内容包版本前进」在 `stage:addon`（以及 PFD 的 `build-mathviz-addon`）里，网页版的 PR 不因 pfapp
没重发而变红。钩子在 `pfapp/`、四个注册表、四处工具页目录、`python/programs/` 或四个组标签所在
导航页（`index.html`、三个子项目的 `app.html`）有改动时跑它（以工作区为准、不要求干净；本机没有
`bun` 就警告跳过）。**钩子只跑 `check:content`**；`registry-sync.yml` 的独立 `pfapp` job 每次都跑它，
外加 `bun run test`、类型检查、Biome 和一次 `bun run build -- --target python --allow-stale-icon`。
所以 `bun run test` 不许依赖网页版的具体内容（某个程序 id、某个空的 id、某段提示、导航页的引号风格、
设计 token）——那样的测试本机钩子看不见、只在 CI 红，正是 §9 不许的「网页版的 PR 因 pfapp 变红」。
要真实程序就**按性质挑**（`tests/helpers/content-fixtures.ts` 的 `pickBlankProgram` /
`pickSelfRevealingHint`，挑不到就红、不跳过），要页面文本就**合成**。图标是否跟得上设计 token 只在
构建预检里查（`readManifest`）；CI 带 `--allow-stale-icon` 降为警告，签名机的构建不带。

用 **`bun run test`**（= `bun test ./tests/unit ./tests/integration`），不用裸 `bun test`：后者扫整个
`pfapp/`，会把 Playwright spec 当单元测试捡走。`bun run test:e2e`（Playwright，走真入口）只在本机跑，
本机 Node 25、生产是 node@24。构建只用 **`bun run build -- --target <t>`**：它在 `next build` 成功后写
`.next/mathviz-target` 戳（在 `pfapp/app/` 下），入口与打包都拒绝没戳或戳是别的目标的构建——裸 `bun run build:next`
出来的构建入口不认。

**窗口（§5.3）**：四个应用都声明 `ui.window`，在 PrimeForge Desktop 自己的窗口里开。推论：外壳里
不许有 `target="_blank"` / `window.open`（窗口把它们交给系统浏览器；e2e 断言为 0）；下载只认指向
**同源 URL** 的 `<a download>`，`blob:` / `data:` 被拒。所以存文件一律走 `/api/exports`：先分块上传、再
`<a download>` 同源地址（`components/save-file.ts`）；工具页自己的 `blob:` 导出（数学 8 页、chess 2 页）由外壳
在 iframe 每次 load 时接管（`bridgeDownloads`），工具页原样不改。内容包与 API 同源，按第一方对待（§7.3）。

**数学的录屏器是网页外壳的**：`scripts/recorder.ts` 在构建时把根 `app.html` 的「录制器」脚本与样式抽到
`app/public/recorder/`（不提交，只有 math 目标有），两处 `.stage` 查找换成 `REC_HOST.stage()`，每处都**计数**——
网页版改了这几处，math 的签名构建就红，不会悄悄发出一个半残的录屏器。`components/recorder.tsx` 补上网页外壳的
全局（`frame` / `curId` / `LANG` / `byId`）、生命周期与下载。录屏器靠 `contentWindow.eval` 逐帧驱动工具，
所以 math 的工具页带 `'unsafe-eval'`；chess 的两页算法单步器用 `new Function`，chess 的工具页也带
（`EVAL_TARGETS`，用户 2026-11-08 两次裁决）；外壳自己的 CSP 不变。工具页按 URL 永久缓存（连响应头一起），
所以 iframe 的 URL 带 `&app=<应用版本>`：只升应用、不升内容包时，旧 CSP 不会从缓存里回来（math 1.0.1 就栽在这）。
`e2e/pages.spec` 把 math / chess / crypto 的每一页都打开查 CSP 违规——之前只有 python 有这道门，chess 两页坏着发了出去。

**AI 角色（2026-11-18，PrimeForge Desktop 1.60）**：四个 manifest 的每个工作流都是 `role: "primary"`，没有 `needs`、没有 `webTools`（`tests/unit/ai-roles.test.ts` 守着）；提交**不带 `engines`**——带了就绕过用户的 AI 方案。状态看 `GET /ai/roles` 的 primary，平台拒绝的 `reason` 记成 `<code>.<reason>` 错误键（`lib/ai/jobs` `refusalKey`），中英文案都在 `MESSAGES.error`。任务实际跑在谁身上记在 `ai_jobs.vendor_name` / `model_name`（`ranOn`，只作显示）。

**`pfapp/` 下不许提交任何 `.html`**（平台规定，门会抓）。工具页只在提取出的内容包里。

日常流程：
1. 网页版加内容，走网页版自己的门与评审，合并到 main。
2. `bun run extract <target> --compare <上次的输出>` 本地看一眼差异（要求 checkout 干净）。
3. 在 PFD 里 `build-mathviz-addon <target>` → `publish:addon`。应用本身没改就不发应用。
4. 只有应用代码改了，才 `build-mathviz <target>` → `publish:app`，并升该目标 manifest 的版本。

**也可以不经 PFD，用 pf（PrimeForge-SDK）**：每个目标是一个 pf 项目，`pfapp/targets/<t>/primeforge.json`，构建是 `pfapp/scripts/stage-pfapp.ts`（= PFD `build-mathviz.ts` 去掉签名：`build/<t>/` 照旧，再拷进 `targets/<t>/dist/pfapp/` 做生产安装）。它的 `BUILD_ENTRIES` 与 PFD 的同名清单必须一致，改一处就改两处。发布用的暂存要 `--release`（整个 checkout 必须干净——pf 的 clean-git 只看 `targets/<t>/`）。用法见 `pfapp/README.md`「Developing with pf」。

**内容包也一样**：每个目标的内容包是一个 pf 附加内容项目，`pfapp/content/<t>/primeforge.json`，构建是 `pfapp/scripts/stage-addon.ts`（= PFD `build-mathviz-addon.ts` 去掉签名：同一个提取器、同样的 `addon.json`、同样的版本规则）。**发布记录在本仓库 `pfapp/content/releases.json`**（2026-11-10 用 PFD 的 `scripts/mathviz-content-releases.json` 原样起头，已发布的不会被重新定版本）：指纹等于上次记录的就是那一版、不出新版本，否则补丁号 +1。只有发布成功才动记录——`pf publish` 之后跑 `bun run record:addon -- <那个 .pfaddon>`（从签名包里读版本和指纹，可重复跑），然后提交 `releases.json`。发布用 `stage:addon -- --target <t> --release`（整个 checkout 必须干净）。在 PFD 退役它的 `build-mathviz-addon` 之前有两份记录：从 PFD `publish:addon` 发的，这边也要 `record:addon` 一次。

## Branding is generated too

`docs/logo.png` is the source of truth for the brand mark. `scripts/apply_branding.py` derives a
transparent M/V mark from it and writes it into **every tracked `.html`** — the favicon as an inline
`data:` URI in a `GENERATED:FAVICON` region, plus a `GENERATED:BRAND-LOGO` CSS region on the
navigation pages listed in the script's `BRAND_PAGES` (the root pair plus each subproject's pair).
Never hand-edit inside those markers. **Adding a subproject means adding its two nav pages there** —
until you do, their BRAND-LOGO region is written by nobody and verified by nobody, and `--check`
stays green while the region rots. (No count is written here on purpose: this sentence said "six"
and went stale the day `python/` landed. The tuple is the count, and the script prints the real
one — "其中 N 个另带可见 logo".)

```bash
python3 scripts/apply_branding.py          # derive + write all pages
python3 scripts/apply_branding.py --check  # verify only; exit 1 if out of sync
```

Inline `data:` URIs rather than a `favicon.ico` because all three of this repo's hard rules forbid the
file: single-file/zero-dependency, `file://`-openable, and subprojects portable (`outbound_ref_check()`
allows exactly one outbound reference per root page — `PARENT_HOME`). Cost is ~1 KB/page, ~100 KB total.

The original logo cannot be used as-is: its axes are `#001241`, which is **1.12:1** against `--bg-deep`
— invisible. The script keys out the white ground and drops the axes, keeping M, V and the sine curve.
Two details that look like bugs but are load-bearing: the axes are painted *over* the letterforms with a
white halo, so removal is bridged by a morphological closing **intersected with the axis band** (bridging
everywhere would also fill the design's own white gap where the curve crosses, turning it into a pale
smear); and the bridge colour comes from normalized convolution, because nearest-neighbour fill streaks
visibly. Full rationale in `design-system/math-viz-design-system.md` §3.8.

**Derivation and verification are separate, with `docs/brand-assets.json` between them.** Generating
needs pillow/numpy and is run by hand; it writes the two data URIs plus the source logo's sha256 into
that file. `--check` needs *no* imaging libraries — it compares strings (page vs. asset file) and
re-hashes `docs/logo.png` to catch "source changed, never regenerated".

That split is not tidiness. The first version re-derived inside `--check` and compared the base64:
**all 107 pages failed on CI while all 107 passed locally** (PR #160). PNG *compressed bytes* are not
a function of the pixels — they depend on the pillow/libpng/zlib build, and macOS and ubuntu disagree.
Same family as the `MAX_ARG_STRLEN` incident: the check was comparing something that was never stable.
The rule that fixes it: **hash the input, compare the committed output.** A related trap the negative
control caught: `def derive_mark() -> Image.Image:` evaluates the annotation at *definition* time, so
without `from __future__ import annotations` the module cannot even import when PIL is absent — and
`--check` dies on the very machine it was meant to run libraries-free.

The gate runs in `.githooks/pre-commit` (on changes to the logo or the script) and in
`registry-sync.yml` on every push/PR — the CI one scans *all* of `git ls-files '*.html'`, so a newly
added page that never got branded fails there rather than showing a blank tab icon in production.

## The gallery background is generated too

All four galleries — root `index.html` and each subproject's `index.html` — carry the same animated
oscilloscope background in a `GENERATED:GALLERY-BG` region right after `<body>`. Its single edit source
is `scripts/gallery-bg.fragment`; `scripts/apply_gallery_bg.py` writes it, `--check` (in CI and the
hook) verifies each region is byte-identical, that no stray `id="bg"` survives outside it, and that no
other page carries it. The script is a self-contained IIFE that exits quietly without a 2d context —
`check_nav_contract.py` evaluates page scripts against a stub DOM whose `getContext` returns `null`, and
without that guard the nav-contract gate goes red. Until 2026-09 only the root gallery had it: a visual
convention living in one page is the same failure mode the nav contract exists for (contract clause C9).

## Commands

There is no build/lint/test toolchain. To develop:

- **Run**: open the `.html` file directly in a browser (or use the `/run` skill).
- **Syntax check** (the design system's only acceptance gate, §8): `node --check` cannot read `.html`, so extract the inline script first:
  ```
  awk '/<script>/{f=1;next}/<\/script>/{f=0}f' outputs/FILE.html | node --check /dev/stdin
  ```

**A green gate on your machine is not a green gate.** After opening a PR, actually read the CI verdict:

```bash
gh pr checks <PR#>
```

Everyone here develops on macOS; CI runs on Linux, and the two disagree in ways no local run can show you. This is not hypothetical — `chess/scripts/check.py` passed locally while CI failed on **four consecutive merges** (#97, #98, #99, #100), including one that changed nothing but two markdown files. Cause: Linux caps a *single* `argv` element at `MAX_ARG_STRLEN` = 128 KiB (a different limit from `ARG_MAX`), macOS has no such per-argument cap, and `algos_roundtrip_check` was passing a 225 KB inlined block as one `node -e` argument. For four merges, `registry-sync.yml` — the gate whose whole job is "a clone without the hook still can't merge drift" — was reporting red into a void.

That specific hole is now closed structurally (`check.py`'s `run_node()` puts scripts on stdin, and loudly refuses an oversized `argv` script *on your machine*). The habit is what stops the next one: **the gate you never look at is not protecting you.**

## Parallel work discipline

Multiple sessions and multiple build agents routinely run against this repo at once. Five rules, each earned the hard way:

1. **Give every parallel builder its own worktree.** Launch build subagents with `isolation: "worktree"` so each gets an isolated copy of the repo. Distinct `outputs/*.html` files do *not* make concurrent work safe — the collisions happen through shared state, not shared files.

2. **Never `git add -A` / `git commit -a` while other work may be in flight. Stage explicit paths.** A blanket stage sweeps up whatever another session happens to have half-written. This actually happened: a replay-progress fix committed an unrelated tool's mid-build snapshot, and that unfinished file rode a PR onto `main` unregistered. Cheap to avoid, tedious to unpick.

3. **Always pass an explicit `tabId` to browser tools.** Untargeted `javascript_exec` lands on whatever tab is fronted — which may be another agent's page. Two agents have silently driven each other's tools, producing verification numbers attributed to the wrong file. When it matters, assert `TOOL.id` in the probe itself before trusting a measurement.

4. **The scratchpad is shared — prefix every temp file with your task.** The scratchpad directory is per-session in name only: two agents on the same repo path land in the same directory. This actually happened in chess phase 6 — two sessions each wrote `probe-quote.js`, and one silently overwrote the other's driver mid-verification. Name them `t5-probe.js` / `t8-probe.js`, never `probe.js`.

5. **A pre-commit hook that regenerates files can pull another session's uncommitted work into your commit.** `.githooks/pre-commit` re-runs `chess/scripts/inline_core.py`, which reads `chess/core/**/*.js` **off disk** — not from the index. So whatever another session has saved but not committed gets inlined into the HTML the hook then re-stages. This is how one chess phase-6 commit carried off another session's half-written BLANK markers. **"Stage explicit paths" does not stop this** — the hook stages more after you do. Read every path in `git status --short` after the hook runs, not just before.

Before committing, `git status --short` and confirm every listed path is yours.

## Verifying your own work

Four rules from a 27-tool build in which **5 of the 13 subagents dispatched for chapters 4–5 returned
a factual error in the brief they were given, and every one of them was right** (a sixth surfaced a
real bug in shared core). The failures were never sloppiness; they were measurements that could not
have detected what they claimed to rule out.

1. **A result of "zero" or "all passed" is not evidence until a negative control fails.** Break the
   thing the check guards and confirm it goes red. Three probes shipped in one session without this
   and all three measured nothing: one compared `String(object)` to itself (`'[object Object]'`) and
   reported a structural law "confirmed" over 3600 cases; one ran a loop whose body never executed
   because every candidate was shorter than the required length; one enumerated too small a coefficient
   range and reported a lattice mismatch that did not exist. Each looked like a strong positive result.
   This is the same family as the `node -e` branch trap below — *a method that structurally cannot
   observe the thing it is used to exclude.*

2. **For standard algorithms, check against an independent implementation, not against the agent that
   used the constant.** Node's built-in `crypto` is a free OpenSSL: AES-128-ECB, SHA-256 and MD5 over
   every byte length 0–200 (covers the 55/56 and 63/64 padding boundaries). **OpenSSL 3 disables single
   DES**, but `3DES(k,k,k) === DES`, so `des-ede3-ecb` with a tripled key still gives a reference. An
   implementation agreeing with a vector *you* supplied only proves self-consistency.

3. **Put the measurement protocol in a brief, never the expected value.** Numbers that reproduce on
   your bench routinely do not reproduce on theirs — different corpus, different RNG stream ordering,
   different sample size — and an implementer told to match a number will either waste time or quietly
   tune until it matches. Ask for their number and the protocol that produced it. When the two disagree,
   prefer the claim that holds on both benches over the sharper one that holds only on yours.

4. **Verify the artifact, not the intention.** `git mv` stages the *pre-edit* blob, so a commit made
   after editing-then-moving a file can record only the rename — `git show --name-status` said `R100`
   while 198 lines of content sat unstaged. Read what the commit actually contains.

When a constant has already been "fixed" once by making it bigger, **do not make it bigger again**.
The narrow-screen tab bar was moved 52 → 66px for exactly this bug and broke again, because both fixes
assumed a single-line title. Making the assumption *true* (`white-space:nowrap`) cost less than moving
the constant would have, and cannot recur.

## Design-system-first discipline

The markdown spec governs the code. When changing a design token, **change the doc first, then the code** (per the spec's footer). Every tool must honor the five non-negotiable principles and pass the §8 self-check.

The five principles: (1) single file, zero dependencies; (2) canvas is the star — full-screen, all UI floats over it and never splits it; (3) **one curve = one color reused in six places** (legend dot, curve body, projection dash, head glow dot, bold readout value, formula label); (4) all math symbols in serif italic (`--font-math`: Georgia → Songti SC), in Canvas and HTML alike; (5) every tool needs an "epiphany view" (顿悟视角) — an orthographic preset that makes the abstract relation suddenly visible.

## Engine architecture (in the starter and every output)

- **Orbital camera** in spherical params `{az, el, dist, tx, ty, tz}`, up = (0,1,0). Perspective projection `FOCAL = 1.2·min(H, W·1.1)`, near-clip `NEAR = 0.15` with per-segment clipping. Polylines support `null` break points (for asymptote discontinuities).
- **World coordinates**: x horizontal, y vertical (geometry lives on plane z=0), **z = time axis** (visible length `WAVE_LEN = 8`). History curves "flow out" of the geometry along +z; the newest sample sits at z=0.
- **Fixed painter's-algorithm draw order**: background → grid → reference dashes → axes/ticks → history curves → structure lines → circle → angle arc → radius → projection dashes → head glow dots → main point → formula labels.
- **Single shared state, per-tab view**: all tabs share one `state` (params) and `samples` (history) — the theme is "same motion, different measurement." Only the camera and display toggles are per-tab; each tab remembers its own camera.
- **History invariant**: `pushSample()` records the *true value at that instant*. Changing a parameter mid-run never recomputes past samples — the historical waveform keeps its real trajectory.
- Phase is integrated (`theta += ω·dt`); φ is applied at display only (`th = theta + phi`). `dt` is clamped to `[0, 0.05]` to survive background-tab jumps.
- **Pause freezes only the simulation** — camera, rendering, and sliders keep working (the current point uses live params).

## Authoring model — three edit points

New tools modify only three things, all marked ①②③ near the top of the `<script>`. Everything below (camera / projection / drawing parts / interaction / main loop) is the engine and is normally untouched.

1. **`PARAMS`** — declare sliders (UI auto-generated): `{ key, label, min, max, step, value, fmt, map? }`. `label` may contain `<i>math symbol</i>`.
2. **`SCENES`** — one key = one tab. Required: `label, brand, tips, views (first entry MUST be `iso`, the double-click home), toggles (curves colored in fixed order rose → violet → emerald → orange), draw(C), readout()`. Optional: `sampleWindow()`, `views[x].onSelect` (linkage, e.g. auto-enable a curve).
3. **`pushSample()`** — extend the recorded sample fields (record true values).

Compose `draw(C)` from engine parts: `drawAxes / drawGridXY / drawTimeGrid / drawPeriodBracket / drawCircle / drawAngleArc / strokePoly / line3 / glowDot / solidDot / label3 / arrowAt`. See §8 of the spec for the full new-tool checklist and the Claude Code task-brief template.

Note: the original hand-written tool the design system was extracted from now lives in `archive/trig-essence-3d.html` and predates the declarative PARAMS/SCENES layer — follow the starter's declarative model, not that file. `outputs/trig-essence-3d-new.html` is its non-declarative legacy replacement: a hand-written static panel, bilingual via `data-i18n` attributes plus a page-local `STR` dict (not the PARAMS/SCENES `RELABEL` mechanism), `engine-version: pre-declarative`. `fourier-essence-3d.html` is a current example that uses the declarative engine.

## Conventions

- UI is bilingual (zh default, en switchable); code comments and the design doc are Chinese.
- Colors are declared as CSS vars in `:root` and reused as **the same literal values inside Canvas**. Curve enable order is fixed: rose → violet → emerald → orange.
- Text: minus sign is U+2212 (−), values default to 2 decimals, angles are integers, `|v| > 999` shows ±∞.
- `tips` copy explains exactly one epiphany and points to a specific view or toggle.
- All user-facing copy is a `{zh,en}` object rendered through the engine's `t()` (§9); the language toggle switches instantly and persists via `localStorage`, and `?lang=en`/`?lang=zh` opens a tool directly in that language.
- Versions land in three places on every publish or upgrade: `tools.json` (`version` + `changelog`), the HTML's `tool-version` meta + header changelog block, and the panel version badge (which reads the meta, so it never needs separate editing) (§10).
