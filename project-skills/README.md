# Central Project-Specific Skills

Place project-specific skills (for example UI, database, or deployment skills installed via `find-skill`) under:

```text
project-skills/<openproject-project-or-repo-name>/<skill-name>/SKILL.md
```

The `/factory` orchestrator indexes `skills/` (global) and `project-skills/<project>/` (project-specific) on demand and passes only the relevant `SKILL.md` paths into each Herdr agent prompt, keeping worker context clean across any harness (`claude`, `codex`, `gemini`, `opencode`, etc.).
