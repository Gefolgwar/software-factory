import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const EXPECTED_SUBSKILLS = [
  "grilling",
  "to-spec",
  "to-tickets",
  "tdd",
  "code-review",
  "improve-codebase-architecture",
  "security",
];

describe("harness-agnostic skill store & package contract", () => {
  it("keeps zero external dependencies, no .claude-plugin manifest, and registers all global skills", () => {
    assert.equal(
      existsSync(path.join(rootDir, ".claude-plugin", "plugin.json")),
      false,
      "expected .claude-plugin/plugin.json to be absent for harness-agnostic orchestration"
    );
    assert.equal(
      existsSync(path.join(rootDir, "skills", "architecture")),
      false,
      "expected legacy skills/architecture to be replaced by skills/improve-codebase-architecture"
    );

    const herdrSkillMd = path.join(rootDir, "skills", "herdr", "SKILL.md");
    assert.equal(existsSync(herdrSkillMd), true, "expected skills/herdr/SKILL.md to exist");
    assert.match(readFileSync(herdrSkillMd, "utf8"), /^---\r?\n[\s\S]*name:\s*herdr[\s\S]*---/);

    for (const sub of EXPECTED_SUBSKILLS) {
      const skillMd = path.join(rootDir, "skills", sub, "SKILL.md");
      assert.equal(existsSync(skillMd), true, `expected skills/${sub}/SKILL.md to exist`);
      const text = readFileSync(skillMd, "utf8");
      assert.match(text, new RegExp(`^---\\r?\\n[\\s\\S]*name:\\s*${sub}[\\s\\S]*---`));
      assert.match(text, /os\.tmpdir|Zero.*Repo|target repository|\.scratch|HTML|CLAUDE-SECURITY-/i);
    }

    const archSkill = readFileSync(
      path.join(rootDir, "skills", "improve-codebase-architecture", "SKILL.md"),
      "utf8"
    );
    assert.match(archSkill, /Strong/);
    assert.match(archSkill, /loop-spec/);
    assert.match(archSkill, /Headless, Text-Only, Zero Files/i);

    const readmePath = path.join(rootDir, "README.md");
    assert.equal(existsSync(readmePath), true, "expected root README.md");
    const readmeText = readFileSync(readmePath, "utf8");
    const wordCount = readmeText.trim().split(/\s+/).filter(Boolean).length;
    assert.ok(wordCount >= 40, `expected README.md >= 40 words, got ${wordCount}`);

    const pkgPath = path.join(rootDir, "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    assert.equal(pkg.type, "module");
    assert.equal(pkg.bin, undefined);
    assert.equal(pkg.scripts?.live, "node ./src/live.mjs");
    assert.equal(pkg.scripts?.test, "node --test");
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);
    assert.equal(existsSync(path.join(rootDir, "bin", "factory-cli.mjs")), false);
  });

  it("defines /factory orchestrator skill with full pipeline, nested improve-codebase-architecture loop-spec (max depth 2), and Zero-Repo-MD guardrails", () => {
    const skillPath = path.join(rootDir, "skills", "factory", "SKILL.md");
    const skill = readFileSync(skillPath, "utf8");

    assert.match(skill, /^---\r?\n[\s\S]*name:\s*factory[\s\S]*---/);
    assert.match(skill, /--auto/);
    assert.match(skill, /--resume\s+#<spec-issue>/);
    assert.match(skill, /Approve spec and select ticket granularity \(`standard` \| `max`\)\?/);
    assert.match(skill, /skills\/herdr\/SKILL\.md/);
    assert.match(skill, /herdr agent (?:prompt|read|list)/);
    assert.doesNotMatch(skill, /factory-cli/);
    assert.doesNotMatch(skill, /skills\/architecture\/SKILL\.md/);
    assert.match(skill, /skills\/improve-codebase-architecture\/SKILL\.md/);
    assert.match(skill, /loop-spec/);
    assert.match(skill, /Loop-Parent:/);
    assert.match(skill, /Loop-Depth:/);
    assert.match(skill, /max depth 2|max 2|depth 2/i);
    assert.match(skill, /Strong/);
    assert.match(skill, /gh issue create/);
    assert.match(skill, /gh api repos\/\{owner\}\/\{repo\}\/issues\/<parent>\/sub_issues/);
    assert.match(skill, /\/api\/v3\/projects\/<id>\/work_packages/);
    assert.match(skill, /\.specify\//);
    assert.match(skill, /jobs\//);
    assert.match(skill, /GLOSSARY\.md/);
    assert.match(skill, /docs\/adr\//);
    assert.match(skill, /os\.tmpdir|OS temp|tmpdir/i);
    assert.match(skill, /Explore/i);
    assert.match(skill, /Code Review/i);
    assert.match(skill, /Improve Codebase Architecture/i);
    assert.match(skill, /Security Audit/i);
    assert.match(skill, /Docs/i);
    assert.match(skill, /graphify \. update/);
    assert.match(skill, /CLAUDE-SECURITY-/);
    assert.match(skill, /HTML/i);
    assert.match(skill, /Fix Report/i);
    assert.match(skill, /Finalize/i);
  });

  it("documents all 12 isolated single-stage flags, stop-after-stage semantics, and English stage checkpoint comments", () => {
    const skillPath = path.join(rootDir, "skills", "factory", "SKILL.md");
    const skill = readFileSync(skillPath, "utf8");
    const frontmatter = skill.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";

    const promptFlags = ["--explore", "--grilling", "--spec"];
    for (const flag of promptFlags) {
      assert.ok(frontmatter.includes(flag), `expected frontmatter to document ${flag}`);
      assert.match(
        skill,
        new RegExp(`/factory\\s+${flag}\\s+\\[prompt\\]`),
        `expected prompt usage for ${flag}`
      );
    }
    assert.match(skill, /\/factory\s+--spec\s+#<spec-issue>/, "expected --spec to accept #<spec-issue>");

    const specFlags = [
      "--to-tickets",
      "--implement",
      "--verify",
      "--code-review",
      "--architecture",
      "--security",
      "--review",
      "--docs",
      "--finalize",
    ];
    for (const flag of specFlags) {
      assert.ok(frontmatter.includes(flag), `expected frontmatter to document ${flag}`);
      assert.match(
        skill,
        new RegExp(`/factory\\s+${flag}\\s+#<spec-issue>`),
        `expected spec usage for ${flag}`
      );
    }

    assert.match(skill, /only (?:that|the requested) stage/i);
    assert.match(skill, /stop(?:s|ping)?[\s\S]{0,160}(?:subsequent|remaining|rest|done)/i);
    assert.match(skill, /\/factory --resume #<spec-issue>/);

    assert.match(skill, /Stage Checkpoint Comment/i);
    assert.match(skill, /\bStage:\*\*\s*`<(?:verify\|code-review\|architecture\|security\|docs)>`/);
    assert.match(skill, /\bStatus:\*\*\s*`passed`/);
    assert.match(skill, /\bHEAD:\*\*\s*`<[^`]*SHA[^`]*>`/);
    assert.match(skill, /English/);
    assert.match(skill, /stale/i);
    assert.match(skill, /new commits/i);
  });

  it("documents target validation for all five invalid-target cases with recovery recommendations", () => {
    const skill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");

    assert.match(skill, /Target Validation/i);

    // Missing issue or omitted #N
    assert.match(skill, /missing issue|omitted `?#N`?/i);
    assert.match(skill, /does not match `?\/factory`? workflow logic/i);
    assert.match(skill, /gh issue list --label spec --state open/);
    assert.match(skill, /\/factory \[prompt\]/);

    // Non-spec sub-issue of parent spec #P
    assert.match(skill, /child (?:ticket|sub-issue|finding)[^.\n]*`?#P`?/i);
    assert.match(skill, /\/factory --<stage> #<P>/);
    assert.match(skill, /\/factory --resume #<P>/);

    // Standalone non-spec issue
    assert.match(skill, /standalone/i);
    assert.match(skill, /outside the `?\/factory`? workflow/i);
    assert.match(skill, /start a new `?\/factory`? spec referencing `?#N`?/i);
    assert.match(skill, /promote `?#N`? into a `?spec`?/i);
    assert.match(skill, /grilling -> spec -> to-tickets/);
    assert.match(skill, /existing open `?spec`?/i);

    // Closed spec
    assert.match(skill, /warn[^.\n]*`?#N`?[^.\n]*closed/i);
    assert.match(skill, /start a new `?\/factory`? feat\/fix/i);
    assert.match(skill, /reopen `?#N`?/i);

    // Nested loop-spec allowed directly while respecting depth/parent rules
    assert.match(skill, /allow direct single-stage execution/i);
    assert.match(skill, /Loop-Depth/);
    assert.match(skill, /Loop-Parent/);

    assert.match(skill, /recommend/i);
    assert.match(skill, /options? with (?:a )?recommendation/i);
  });

  it("documents ordered prerequisite gating, stale checkpoint detection, and the four recovery options", () => {
    const skill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");

    assert.match(
      skill,
      /spec -> approved -> to-tickets -> implement -> verify -> code-review -> architecture -> security -> docs -> finalize/
    );
    assert.match(skill, /real GitHub state/i);
    assert.match(skill, /sub-issues/i);
    assert.match(skill, /findings/i);
    assert.match(skill, /`loop-spec`/);
    assert.match(skill, /checkpoint comments/i);
    assert.match(skill, /current (?:branch )?`?HEAD`?/i);
    assert.match(skill, /stale/i);
    assert.match(skill, /exact stage to start from/i);
    assert.match(skill, /current (?:pipeline )?state/i);

    // Four recovery options
    assert.match(skill, /\(recommended\)[^\n]*missing chain[^\n]*requested stage[^\n]*stop/i);
    assert.match(skill, /\/factory --resume #<spec-issue>`?[^\n]*`?done`?/i);
    assert.match(skill, /force-run only the requested stage[^\n]*explicit (?:user )?confirmation/i);
    assert.match(skill, /physically impossible/i);
    assert.match(skill, /no (?:open )?tickets/i);
    assert.match(skill, /no diff/i);
    assert.match(skill, /refuse/i);
    assert.match(skill, /Cancel/i);
  });

  it("enforces strict orchestrator-only delegation, one tab per subagent, immediate worker tab cleanup via herdr tab close, and compaction recovery in /factory", () => {
    const skill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");
    const herdrSkill = readFileSync(path.join(rootDir, "skills", "herdr", "SKILL.md"), "utf8");

    assert.match(skill, /Strict Orchestrator Role/i);
    assert.match(skill, /never[^\n]*implement tickets/i);
    assert.match(skill, /Senior never conducts developer activities|never conduct grilling, code exploration, implementation, or verification/i);
    assert.match(skill, /full spec lifecycle/i);
    assert.match(skill, /worktree:\s*false[\s\S]{0,120}maxConcurrency:\s*1/i);
    assert.match(skill, /Tab-Per-Subagent/i);
    assert.match(skill, /Unconditionally for every `\/factory` run/i);
    assert.match(skill, /dedicated new Herdr tab/i);
    assert.match(skill, /herdr tab create[\s\S]{0,260}herdr agent start/i);
    assert.match(skill, /herdr tab close <tab-id>/i);
    assert.match(skill, /immediate (?:worker )?tab cleanup|immediately close(?:s)? (?:completed )?(?:worker )?tab/i);
    assert.match(skill, /terminal clutter/i);
    assert.match(skill, /never[^\n]*`?herdr pane split`?/i);
    assert.match(skill, /never[^\n]*`?herdr workspace create`?/i);
    assert.match(skill, /native subagents|Agent`?\s*\/\s*`?Task/i);
    assert.match(skill, /never implement yourself/i);
    assert.match(herdrSkill, /Ownership:/i);
    assert.match(herdrSkill, /one dedicated tab per sub-agent/i);
    assert.match(herdrSkill, /One Agent per Tab/i);
    assert.match(herdrSkill, /herdr tab create[\s\S]{0,180}herdr agent start/i);
    assert.match(herdrSkill, /herdr tab close <tab-id>/i);
    assert.match(herdrSkill, /Never run `herdr pane split`/i);
    assert.doesNotMatch(herdrSkill, /Never run `herdr tab create`/i);
    assert.match(skill, /Compaction Recovery/i);
    assert.match(skill, /re-read `skills\/factory\/SKILL\.md`/i);
    assert.match(skill, /Keep exploration lightweight/i);
    assert.match(skill, /### 6\. Docs[\s\S]{0,400}delegate the update to a worker/i);
    assert.match(skill, /Do not edit documentation files directly in `\$HERDR_PANE_ID`/i);
  });

  it("defines /factory Senior mode in any Herdr space: prompt analysis, open spec discovery, missing spec drafting, dependency waves, and tab dispatch for spec Orchestrators", () => {
    const factory = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");
    const herdrSkill = readFileSync(path.join(rootDir, "skills", "herdr", "SKILL.md"), "utf8");
    const grilling = readFileSync(path.join(rootDir, "skills", "grilling", "SKILL.md"), "utf8");

    assert.match(factory, /^---\r?\n[\s\S]*name:\s*factory[\s\S]*---/);
    assert.match(factory, /Senior Mode \([^\n]*any Herdr space\)/i);
    assert.match(factory, /\/factory \[prompt\]/);
    assert.match(factory, /\/factory --auto \[prompt\]/);
    assert.match(factory, /HERDR_ENV=1/);
    assert.match(factory, /Analyze the Project|Analyze prompt/i);
    assert.match(factory, /gh issue list --label spec --state open/);
    assert.match(factory, /draft GitHub issues[^\n]*missing specs/i);
    assert.match(factory, /OpenProject parent work packages[^\n]*POST \/api\/v3\/work_packages/i);
    assert.match(factory, /Spec Graph, Ordering, Harness\/Model Pool|dependency waves/i);
    assert.match(factory, /Parallel vs sequential/i);
    assert.match(factory, /Harness\/model pool/i);
    assert.match(factory, /Agreement Gate/i);
    assert.match(factory, /herdr tab create --workspace "\$HERDR_WORKSPACE_ID" --cwd "<repo-path>" --label "orchestrator-spec-<N>" --no-focus/);
    assert.match(factory, /herdr agent start "orchestrator-<N>"/);
    assert.match(factory, /\/factory --resume #<N>/);
    assert.match(factory, /never use harness-native subagents/i);
    assert.match(factory, /never use `herdr pane split`/i);
    assert.match(factory, /herdr agent wait <target>/);
    assert.match(factory, /run_in_background:\s*true/);
    assert.match(factory, /os\.tmpdir\(\)/);
    assert.match(factory, /English/);
    assert.match(factory, /## Spec Orchestrator Mode/);
    assert.doesNotMatch(factory, /\/senior(?![-\w])/i);
    assert.doesNotMatch(herdrSkill, /\/senior(?![-\w])/i);
    assert.doesNotMatch(readFileSync(path.join(rootDir, "README.md"), "utf8"), /\/senior(?![-\w])/i);
    assert.doesNotMatch(readFileSync(path.join(rootDir, "docs", "INSTALL.md"), "utf8"), /\/senior(?![-\w])|skills[\\/]senior|skills`?\/senior/i);
    assert.equal(existsSync(path.join(rootDir, "skills", "senior")), false, "Senior is /factory Senior mode, not a separate /senior skill");
    assert.match(grilling, /own Herdr tab/i);
    assert.doesNotMatch(grilling, /neighboring Herdr pane/i);
  });

  it("allows multiple concurrent Seniors from any Herdr pane, each with its own universe and isolated worktree", () => {
    const factory = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");
    const herdrSkill = readFileSync(path.join(rootDir, "skills", "herdr", "SKILL.md"), "utf8");
    const readme = readFileSync(path.join(rootDir, "README.md"), "utf8");
    const commands = readFileSync(path.join(rootDir, "src", "commands.mjs"), "utf8");

    assert.match(factory, /Multi-Senior & Per-Senior Worktree Isolation/i);
    assert.match(factory, /multiple Seniors may run at the same time/i);
    assert.match(factory, /seniorCount > 1/);
    assert.match(factory, /git worktree add -b senior\/<id> \.worktrees\/senior-<id> <targetBranch>/);
    assert.match(factory, /never touch another Senior's universe/i);
    assert.match(factory, /git worktree remove --force \.worktrees\/senior-<id>/);
    assert.doesNotMatch(factory, /Single-Senior guard/i);
    assert.doesNotMatch(factory, /Factory cannot have more than one Senior/);

    assert.match(herdrSkill, /multiple Seniors may run concurrently/i);
    assert.match(herdrSkill, /\.worktrees\/senior-<id>/);
    assert.match(herdrSkill, /senior\/<id>/);
    assert.match(herdrSkill, /Never reuse, modify, or close another Senior's universe/i);

    assert.match(readme, /Multiple Seniors may run/);
    assert.match(readme, /\.worktrees\/senior-<id>/);
    assert.doesNotMatch(readme, /Only one Senior may run/i);

    assert.match(commands, /multiple Seniors may run concurrently/i);
    assert.match(commands, /\.worktrees\/senior-<id>/);
  });

  it("enforces git worktree isolation for parallel specs, auto merge, worktree removal, and Senior Orchestrator tab cleanup", () => {
    const factory = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");
    const herdrSkill = readFileSync(path.join(rootDir, "skills", "herdr", "SKILL.md"), "utf8");
    const readme = readFileSync(path.join(rootDir, "README.md"), "utf8");
    const commands = readFileSync(path.join(rootDir, "src", "commands.mjs"), "utf8");

    // Parallel specs execute in isolated git worktree directories on dedicated branches
    assert.match(factory, /git worktree/i);
    assert.match(factory, /\.worktrees\/spec-<N>/);
    assert.match(factory, /feat\/<slug>/);
    assert.match(factory, /index\.lock/i);

    // Auto merge into integration / target branch
    assert.match(factory, /merge(?:d|s)? (?:the (?:completed )?spec branch )?(?:`?feat\/<slug>`? )?into the (?:integration\/target branch|target integration branch|target branch)/i);

    // Temporary worktree cleanup with force removal
    assert.match(factory, /git worktree remove --force \.worktrees\/spec-<N>/);

    // Senior closes finished Orchestrator tab
    assert.match(factory, /herdr tab close <orchestrator-tab-id>/);
    assert.match(herdrSkill, /herdr tab close <tab-id>|herdr tab close <orchestrator-tab-id>/);

    // README and commands references
    assert.match(readme, /worktree/i);
    assert.match(readme, /\.worktrees\/spec-<N>/);
    assert.match(readme, /auto-merge/i);
    assert.match(commands, /worktree/i);
  });

  it("documents immediate draft spec creation at explore and stage-by-stage GitHub label transitions across the pipeline", () => {
    const skill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");

    assert.match(skill, /spec,<feat\|fix>,explore,ready-for-agent/);
    assert.match(skill, /spec,loop-spec,factory:architecture,explore,ready-for-agent/);
    assert.match(skill, /explore -> grilling -> spec-ready -> to-tickets -> implement -> verify -> review -> docs -> finalize/);
    assert.match(skill, /gh label create/);
    assert.match(skill, /--remove-label explore --add-label grilling/);
    assert.match(skill, /--remove-label grilling --add-label spec-ready/);
    assert.match(skill, /--remove-label spec-ready --add-label to-tickets/);
    assert.match(skill, /--remove-label to-tickets --add-label implement/);
    assert.match(skill, /--remove-label implement --add-label verify/);
    assert.match(skill, /--remove-label verify --add-label review/);
    assert.match(skill, /--remove-label review --add-label docs/);
    assert.match(skill, /--remove-label docs --add-label finalize/);
    assert.match(skill, /--remove-label finalize/);
    assert.match(skill, /Clean working\/stage labels on close/i);
    assert.match(skill, /in-progress[^\n]*ready-for-agent[^\n]*ready-for-human/);
    assert.match(skill, /preserving[^\n]*history\/classification labels/i);
  });

  it("documents explicit rerun notices without confirmation and --auto stopping at validation/prerequisite gates", () => {
    const skill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");

    assert.match(skill, /explicitly re-running a stage that already passed[^\n]*current `HEAD`/i);
    assert.match(skill, /brief notice/i);
    assert.match(skill, /without an extra confirmation/i);

    assert.match(skill, /\/factory --auto --[a-z-]+ #<spec-issue>/);
    assert.match(skill, /`?--auto`?[^\n]*stage flag[^\n]*skip[^\n]*approval gates/i);
    assert.match(skill, /never bypasses target validation or (?:unmet\/stale )?prerequisite gating/i);
    assert.match(skill, /invalid targets or unmet\/stale prerequisites/i);
  });

  it("keeps skills harness-agnostic (root factory.json, AGENTS.md, and literal shell quoting for herdr prompts)", () => {
    for (const sub of ["factory", ...EXPECTED_SUBSKILLS]) {
      const skill = readFileSync(path.join(rootDir, "skills", sub, "SKILL.md"), "utf8");
      assert.doesNotMatch(skill, /\bCLAUDE\.md\b/, `skills/${sub}/SKILL.md must stay harness-agnostic (avoid CLAUDE.md)`);
    }

    const factorySkill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");
    assert.match(factorySkill, /factory\.json/);
    assert.match(factorySkill, /@'\.\.\.'@/);
    assert.match(factorySkill, /<<'EOF'/);

    const tddSkill = readFileSync(path.join(rootDir, "skills", "tdd", "SKILL.md"), "utf8");
    assert.doesNotMatch(tddSkill, /\.claude\/factory\.json/);
  });

  it("ships a harness-agnostic AGENTS.md template as the repository entry point", () => {
    const templatePath = path.join(rootDir, "deploy", "AGENTS.template.md");
    assert.equal(existsSync(templatePath), true, "expected deploy/AGENTS.template.md to exist");
    const template = readFileSync(templatePath, "utf8");

    assert.match(template, /<path-to-software-factory>/);
    assert.match(template, /`\/factory`/);
    assert.match(template, /`Software Factory:`/);
    assert.match(template, /skills\/factory\/SKILL\.md/);
    assert.match(template, /skills\/herdr\/SKILL\.md/);
    assert.match(template, /read (?:both|the) skill files in full|read[\s\S]{0,80}in full/i);
    assert.match(template, /factory\.json/);
    assert.match(template, /docs\/constitution\.md/);
    assert.match(template, /project configuration[^\n]*rather than application code/i);
    assert.match(template, /Senior coordinator/);
    assert.match(template, /Spec Orchestrator/);
    assert.match(template, /--resume #<spec-issue>/);
    assert.match(template, /#<spec-issue>/);
    assert.match(template, /never edit repository code directly/i);
    assert.match(template, /delegate[\s\S]{0,80}Herdr agents/i);
    assert.match(template, /only[^\n]*starts with `?\/factory`?[^\n]*`?Software Factory:`?/i);
    assert.match(template, /every other message[^\n]*delegated worker tasks[^\n]*ignore/i);
    assert.match(template, /`\/factory`[^\n]*primary[^\n]*launch command|`\/factory` is the primary/i);
    assert.match(template, /`\/factory`[^\n]*MUST become[^\n]*Senior coordinator[^\n]*factory\.json/i);
    assert.match(template, /`factory\.json`[\s\S]{0,200}OpenProject[\s\S]{0,120}git[\s\S]{0,120}checks[\s\S]{0,120}Herdr/i);
  });

  it("documents repository-based installation without harness junctions, overlays, or setup scripts", () => {
    const installPath = path.join(rootDir, "docs", "INSTALL.md");
    const install = readFileSync(installPath, "utf8");

    assert.doesNotMatch(install, /scripts[\\/]setup\.ps1/i);
    assert.doesNotMatch(install, /New-Item -ItemType Junction/i);
    assert.doesNotMatch(install, /~\/\.config\/opencode\/skills\/factory|\.config[\\/]opencode[\\/]skills[\\/]factory/i);
    assert.doesNotMatch(install, /~\/\.claude\/skills\/factory|\.claude[\\/]skills[\\/]factory/i);
    assert.doesNotMatch(install, /~\/\.agents\/skills\/factory|\.agents[\\/]skills[\\/]factory/i);
    assert.doesNotMatch(install, /commands[\\/]factory\.md/i);
    assert.doesNotMatch(install, /OPENCODE_CONFIG|CLAUDE_CONFIG_DIR|config overlay/i);

    assert.match(install, /AGENTS\.template\.md/);
    assert.match(install, /AGENTS\.md/);
    assert.match(install, /<path-to-software-factory>/);
    assert.match(install, /factory\.template\.json/);
    assert.match(install, /factory\.json/);
    assert.match(install, /docs\/constitution\.md/);
    assert.match(install, /git status[^\n]*clean/i);
    assert.match(install, /harness settings[^\n]*providers[^\n]*models[^\n]*API keys/i);
    assert.match(install, /\/factory <prompt>/);
    assert.match(install, /Software Factory: <prompt>/);
  });

  it("documents AGENTS.md as a repository prerequisite and the Software Factory: trigger in README and skill", () => {
    const readme = readFileSync(path.join(rootDir, "README.md"), "utf8");
    assert.match(readme, /`AGENTS\.md`/);
    assert.match(readme, /AGENTS\.template\.md/);
    assert.match(readme, /`factory\.json`/);
    assert.match(readme, /`docs\/constitution\.md`/);
    assert.match(readme, /Software Factory:/);

    const skill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");
    assert.match(skill, /Software Factory:/);
    assert.match(skill, /starts with `\/factory`/);
    assert.match(skill, /delegated worker tasks[^\n]*ignore/i);
    assert.match(skill, /current working directory/i);
    assert.match(skill, /no prompt text|bare `?\/factory`?/i);
  });


  it("enforces event-driven background herdr waiting without --until idle or arbitrary timeout polling", () => {
    const factorySkill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");
    const herdrSkill = readFileSync(path.join(rootDir, "skills", "herdr", "SKILL.md"), "utf8");

    assert.match(factorySkill, /Event-Driven Waiting/i);
    assert.match(factorySkill, /Never pass `--until idle`/);
    assert.match(factorySkill, /run_in_background:\s*true/);
    assert.match(factorySkill, /herdr agent wait <target>/);

    assert.match(herdrSkill, /event-driven/i);
    assert.match(herdrSkill, /without `--timeout` and without `--until idle`/i);
    assert.match(herdrSkill, /run_in_background:\s*true/);
  });

  it("requires visible pane communication narration with situation, action, and quoted text", () => {
    const factorySkill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");
    const herdrSkill = readFileSync(path.join(rootDir, "skills", "herdr", "SKILL.md"), "utf8");

    assert.match(factorySkill, /Transparent Inter-Pane Communication/i);
    assert.match(factorySkill, /describe the situation/i);
    assert.match(factorySkill, /state your action/i);
    assert.match(factorySkill, /quotation marks/i);
    assert.match(factorySkill, /verbatim prompt/i);
    assert.match(factorySkill, /same format for both outgoing and incoming/i);
    assert.match(herdrSkill, /Narrate Pane Messages With Quotes/i);
    assert.match(herdrSkill, /quotation marks/i);
    assert.match(herdrSkill, /exact text you send/i);
    assert.match(herdrSkill, /situation → action → quoted-text/i);
  });

  it("supports standard and max ticket granularity modes in /to-tickets and at spec approval in /factory", () => {
    const factorySkill = readFileSync(path.join(rootDir, "skills", "factory", "SKILL.md"), "utf8");
    const toTicketsSkill = readFileSync(path.join(rootDir, "skills", "to-tickets", "SKILL.md"), "utf8");

    assert.match(factorySkill, /Approval Gate & Granularity Selection/i);
    assert.match(factorySkill, /standard/i);
    assert.match(factorySkill, /max/i);
    assert.match(factorySkill, /`standard` \| `max`/);

    assert.match(toTicketsSkill, /Granularity Modes/i);
    assert.match(toTicketsSkill, /`standard`/);
    assert.match(toTicketsSkill, /`max`/);
    assert.match(toTicketsSkill, /tracer[- ]bullet/i);
    assert.match(toTicketsSkill, /expand[–-]contract/i);
    assert.match(toTicketsSkill, /Code Map/);
    assert.match(toTicketsSkill, /Zero Repo Markdown/);
    assert.match(toTicketsSkill, /English artifacts only/);
  });
});
