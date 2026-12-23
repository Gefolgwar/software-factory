param(
  [switch]$WithOpenProject,
  [string]$OpenProjectDir = "D:\openproject",
  [int]$Port = 18321,
  [string]$Project = "software-factory",
  [string]$ProjectName = "Software Factory",
  [string]$UserLogin = "",
  [string]$TargetRepo = "",
  [int]$LivePort = 18322,
  [switch]$LinkOrchestratorOnly = $true
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

Write-Host "==> 1. Linking factory-cli globally from $RepoRoot"
Push-Location $RepoRoot
try {
  npm link
} finally {
  Pop-Location
}

Write-Host "==> 2. Configuring Claude orchestrator skills (/factory and /herdr)"
$claudeProfileDirs = @(
  (Join-Path $env:USERPROFILE ".claude"),
  (Join-Path $env:USERPROFILE ".claude-five")
)
$globalOrchestratorSkills = @("factory", "herdr")
foreach ($profileDir in $claudeProfileDirs) {
  if (-not (Test-Path $profileDir)) { continue }
  $claudeSkillsDir = Join-Path $profileDir "skills"
  New-Item -ItemType Directory -Force -Path $claudeSkillsDir | Out-Null

  foreach ($skillName in $globalOrchestratorSkills) {
    $skillLink = Join-Path $claudeSkillsDir $skillName
    if (-not (Test-Path $skillLink)) {
      New-Item -ItemType Junction -Path $skillLink -Target (Join-Path $RepoRoot "skills\$skillName") | Out-Null
    }
  }

  if ($LinkOrchestratorOnly) {
    Get-ChildItem $claudeSkillsDir -ErrorAction SilentlyContinue | Where-Object {
      $_.LinkType -eq "Junction" -and ($globalOrchestratorSkills -notcontains $_.Name) -and $_.Target -like (Join-Path $RepoRoot "skills\*")
    } | ForEach-Object {
      Remove-Item $_.FullName -Force
    }
  }
}

if ($WithOpenProject) {
  Write-Host "==> 3. Setting up OpenProject in Docker at $OpenProjectDir (port $Port)"
  New-Item -ItemType Directory -Force -Path $OpenProjectDir | Out-Null
  Copy-Item (Join-Path $RepoRoot "deploy\docker-compose.yml") (Join-Path $OpenProjectDir "docker-compose.yml") -Force

  $envFile = Join-Path $OpenProjectDir ".env"
  if (-not (Test-Path $envFile)) {
    $secret = -join ((48..57 + 65..90 + 97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
    $dbPass = -join ((48..57 + 65..90 + 97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
    @(
      "OPENPROJECT_PORT=$Port"
      "OPENPROJECT_DB_PASSWORD=$dbPass"
      "OPENPROJECT_SECRET_KEY_BASE=$secret"
    ) | Set-Content $envFile -Encoding UTF8
  }

  docker compose -f (Join-Path $OpenProjectDir "docker-compose.yml") up -d

  Write-Host "==> Waiting for OpenProject health check at http://localhost:$Port/health_checks/default"
  $healthy = $false
  for ($i = 0; $i -lt 120; $i++) {
    try {
      $resp = Invoke-WebRequest -Uri "http://localhost:$Port/health_checks/default" -UseBasicParsing -TimeoutSec 3
      if ($resp.StatusCode -eq 200) {
        $healthy = $true
        break
      }
    } catch {}
    Start-Sleep -Seconds 5
  }
  if (-not $healthy) {
    throw "OpenProject did not become healthy within 10 minutes. Check: docker logs openproject"
  }

  Write-Host "==> 4. Provisioning OpenProject project '$Project', 5-column Board, and API token"
  $rubyScript = @"
\$stdin.close
admin = User.find_by!(login: 'admin')
actor = admin
if '$UserLogin' != ''
  actor = User.find_by(login: '$UserLogin') || User.new(
    login: '$UserLogin', firstname: '$UserLogin', lastname: 'User',
    mail: '$UserLogin@localhost.localdomain', language: 'en', admin: true, status: User.statuses[:active]
  )
  if actor.new_record?
    actor.password = 'ChangeMeInit!2026'
    actor.password_confirmation = 'ChangeMeInit!2026'
    actor.force_password_change = true
    actor.save!
  end
end

User.current = actor
p = Project.find_by(identifier: '$Project') || Project.create!(
  name: '$ProjectName',
  identifier: '$Project',
  public: true,
  active: true
)
p.types = Type.where(name: ['Feature', 'Task', 'Bug', 'Epic', 'User story', 'Summary task'])
p.enabled_module_names = ['work_package_tracking', 'costs', 'gantt', 'board_view', 'activity']
p.save!

if Boards::Grid.where(project: p).empty?
  cols = [
    { name: 'To Do (New)', status_id: '1' },
    { name: 'In Progress', status_id: '7' },
    { name: 'In Review (In testing)', status_id: '9' },
    { name: 'Done (Closed)', status_id: '12' },
    { name: 'Blocked (On hold)', status_id: '13' }
  ]
  grid = Boards::Grid.new(project: p, name: 'Software Factory Board', row_count: 1, column_count: cols.length, options: { 'highlightingMode' => 'priority' })
  cols.each_with_index do |col, idx|
    res = Queries::CreateService.new(user: actor).call(
      project: p,
      name: col[:name],
      public: true,
      sort_criteria: [[:manual_sorting, 'asc'], [:id, 'asc']],
      filters: [{ status_id: { operator: '=', values: [col[:status_id]] } }]
    )
    raise "Query failed: #{res.errors.full_messages}" if res.failure?
    q = res.result
    grid.widgets.build(
      start_row: 1, end_row: 2, start_column: idx + 1, end_column: idx + 2,
      identifier: 'work_package_query',
      options: { 'queryId' => q.id, 'filters' => [{ 'status' => { 'operator' => '=', 'values' => [col[:status_id]] } }] }
    )
  end
  grid.save!
end

if '$UserLogin' != ''
  role = Role.find_by!(name: 'Project admin')
  Member.find_by(principal: actor, project: p) || Member.create!(principal: actor, project: p, roles: [role])
end

token = Token::API.create!(user: actor, token_name: 'software-factory')
puts "API_TOKEN=#{token.plain_value}"
"@
  $out = docker exec openproject bundle exec rails runner $rubyScript
  $tokenLine = $out | Select-String "^API_TOKEN=" | Select-Object -Last 1
  if ($tokenLine) {
    $token = $tokenLine.ToString().Split("=", 2)[1].Trim()
    [Environment]::SetEnvironmentVariable("OPENPROJECT_BASE_URL", "http://localhost:$Port", "User")
    [Environment]::SetEnvironmentVariable("OPENPROJECT_API_TOKEN", $token, "User")
    $env:OPENPROJECT_BASE_URL = "http://localhost:$Port"
    $env:OPENPROJECT_API_TOKEN = $token
    Write-Host "Saved OPENPROJECT_BASE_URL=http://localhost:$Port and OPENPROJECT_API_TOKEN to User env."
  }

  Write-Host "==> 5. Provisioning GitHub-first types, statuses, and boards in OpenProject"
  try {
    $ghFirstArgs = @{ Container = "openproject" }
    if ($UserLogin) { $ghFirstArgs["UserLogin"] = $UserLogin }
    & (Join-Path $PSScriptRoot "provision-github-first.ps1") @ghFirstArgs
  } catch {
    Write-Warning "Could not provision GitHub-first OpenProject schema automatically: $($_.Exception.Message)"
    Write-Warning "Run scripts\provision-github-first.ps1 later."
  }

  Write-Host "==> 6. Adding the Factory Live link to the OpenProject user profile"
  try {
    $provisionArgs = @{ Port = $LivePort; Container = "openproject" }
    if ($UserLogin) { $provisionArgs["UserLogin"] = $UserLogin }
    & (Join-Path $PSScriptRoot "provision-live-link.ps1") @provisionArgs
    [Environment]::SetEnvironmentVariable("FACTORY_LIVE_PORT", "$LivePort", "User")
    $env:FACTORY_LIVE_PORT = "$LivePort"
  } catch {
    Write-Warning "Could not add the Factory Live link automatically: $($_.Exception.Message)"
    Write-Warning "Run scripts\provision-live-link.ps1 later, or add the link manually to the user profile."
  }
}

if ($TargetRepo) {
  Write-Host "==> 7. Initializing target repository at $TargetRepo"
  $claudeDir = Join-Path $TargetRepo ".claude"
  $docsDir = Join-Path $TargetRepo "docs"
  New-Item -ItemType Directory -Force -Path $claudeDir, $docsDir | Out-Null

  $factoryJsonDest = Join-Path $claudeDir "factory.json"
  if (-not (Test-Path $factoryJsonDest)) {
    $tpl = Get-Content (Join-Path $RepoRoot "deploy\factory.template.json") -Raw
    $tpl = $tpl -replace '"project":\s*"software-factory"', ('"project": "' + $Project + '"')
    Set-Content $factoryJsonDest $tpl -Encoding UTF8
  }

  $constDest = Join-Path $docsDir "constitution.md"
  if (-not (Test-Path $constDest)) {
    Copy-Item (Join-Path $RepoRoot "deploy\constitution.template.md") $constDest
  }
}

Write-Host "==> Done! Restart Herdr / shell to pick up environment variables."
