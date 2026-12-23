param(
  [string]$Container = "openproject",
  [string]$UserLogin = "",
  [switch]$SkipBackfill
)

$ErrorActionPreference = "Stop"

Write-Host "==> Provisioning GitHub-first types, statuses, and board columns in OpenProject ($Container)"

$schemaRuby = @'
canonical_statuses = [
  { name: 'open',        legacy: ['New', 'open'],                is_closed: false, is_default: true },
  { name: 'in-progress', legacy: ['In progress', 'in-progress'], is_closed: false, is_default: false },
  { name: 'in-review',   legacy: ['In testing', 'in-review'],    is_closed: false, is_default: false },
  { name: 'blocked',     legacy: ['On hold', 'blocked'],         is_closed: false, is_default: false },
  { name: 'closed',      legacy: ['Closed', 'closed'],           is_closed: true,  is_default: false },
  { name: 'archived',    legacy: ['Archived', 'archived'],       is_closed: true,  is_default: false }
]

status_records = {}
canonical_statuses.each do |spec|
  st = Status.where('LOWER(name) IN (?)', spec[:legacy].map(&:downcase)).first
  if st
    st.name = spec[:name]
    st.is_closed = spec[:is_closed]
    st.is_default = spec[:is_default] if spec[:is_default]
    st.save!
  else
    st = Status.create!(name: spec[:name], is_closed: spec[:is_closed], is_default: spec[:is_default])
  end
  status_records[spec[:name]] = st
end

canonical_types = [
  { name: 'feat',         legacy: ['Feature', 'feat'],            color: '#6EA8FE', is_default: true },
  { name: 'fix',          legacy: ['Fix', 'fix'],                 color: '#F7B955', is_default: true },
  { name: 'bug',          legacy: ['Bug', 'bug'],                 color: '#FF6B81', is_default: true },
  { name: 'task',         legacy: ['Task', 'task'],               color: '#8E9BB8', is_default: true },
  { name: 'review',       legacy: ['Review', 'review'],           color: '#A78BFA', is_default: true },
  { name: 'architecture', legacy: ['Architecture', 'architecture'], color: '#38BDF8', is_default: true },
  { name: 'security',     legacy: ['Security', 'security'],       color: '#F43F5E', is_default: true }
]

type_records = {}
canonical_types.each do |spec|
  tp = Type.where('LOWER(name) IN (?)', spec[:legacy].map(&:downcase)).first
  if tp
    tp.name = spec[:name]
    tp.is_default = spec[:is_default]
    tp.save!
  else
    tp = Type.create!(name: spec[:name], is_default: spec[:is_default])
  end
  type_records[spec[:name]] = tp
end

# Ensure every active project has all canonical types enabled
Project.where(active: true).find_each do |project|
  existing_ids = project.type_ids
  missing = type_records.values.reject { |t| existing_ids.include?(t.id) }
  if missing.any?
    project.types << missing
    project.save!
  end
end

# Ensure workflow transitions exist across all canonical statuses for every canonical type and role
all_status_ids = status_records.values.map(&:id)
role_ids = Role.where(type: 'ProjectRole').pluck(:id)
role_ids = Role.pluck(:id) if role_ids.empty?

type_records.values.each do |tp|
  existing = Workflow.where(type_id: tp.id, role_id: role_ids, old_status_id: all_status_ids, new_status_id: all_status_ids)
                     .pluck(:role_id, :old_status_id, :new_status_id)
                     .each_with_object({}) { |k, h| h[k] = true }
  to_insert = []
  role_ids.each do |rid|
    all_status_ids.each do |old_id|
      all_status_ids.each do |new_id|
        next if old_id == new_id
        next if existing[[rid, old_id, new_id]]
        to_insert << { type_id: tp.id, role_id: rid, old_status_id: old_id, new_status_id: new_id, author: false, assignee: false }
      end
    end
  end
  Workflow.insert_all(to_insert) if to_insert.any?
end

# Align board column names with canonical status names
status_by_id = status_records.values.each_with_object({}) { |s, h| h[s.id.to_s] = s }
Boards::Grid.find_each do |grid|
  grid.widgets.each do |widget|
    next unless widget.identifier == 'work_package_query'
    opts = widget.options.to_h.stringify_keys
    qid = opts['queryId']
    next unless qid
    query = Query.find_by(id: qid)
    next unless query
    filters = opts['filters'] || []
    status_filter = filters.find { |f| f.is_a?(Hash) && f.key?('status') }
    status_val = status_filter && status_filter['status'] && Array(status_filter['status']['values']).first.to_s
    st = status_by_id[status_val]
    next unless st
    if query.name != st.name
      query.name = st.name
      query.save!
    end
  end
end

puts "SCHEMA_OK types=#{type_records.keys.join(',')} statuses=#{status_records.keys.join(',')}"
'@

$schemaRuby | docker exec -i $Container bundle exec rails runner -
if ($LASTEXITCODE -ne 0) {
  throw "Failed to provision GitHub-first schema in OpenProject (exit code $LASTEXITCODE)."
}

if ($SkipBackfill) {
  Write-Host "Skipping existing work package backfill (-SkipBackfill)."
  exit 0
}

Write-Host "==> Backfilling existing OpenProject work packages from GitHub"

$exportRuby = @'
require 'json'
rows = []
WorkPackage.includes(:type, :status, :parent).find_each do |wp|
  gh_url = nil
  gh_num = nil
  if wp.description.to_s =~ /GitHub:[^\n]*?(https?:\/\/github\.com\/([^\/\s]+\/[^\/\s#?]+)\/issues\/(\d+))/i
    gh_url = $1
    gh_repo = $2
    gh_num = $3.to_i
  else
    wp.journals.order(:id).each do |j|
      if j.notes.to_s =~ /GitHub:[^\n]*?(https?:\/\/github\.com\/([^\/\s]+\/[^\/\s#?]+)\/issues\/(\d+))/i
        gh_url = $1
        gh_repo = $2
        gh_num = $3.to_i
        break
      end
    end
  end
  next unless gh_num && gh_repo
  rows << {
    id: wp.id,
    subject: wp.subject,
    type: wp.type&.name,
    status: wp.status&.name,
    parent_id: wp.parent_id,
    repo: gh_repo,
    gh_number: gh_num,
    gh_url: gh_url
  }
end
puts "EXPORT_JSON=#{JSON.generate(rows)}"
'@

$exportLines = $exportRuby | docker exec -i $Container bundle exec rails runner -
if ($LASTEXITCODE -ne 0) {
  throw "Failed to export linked OpenProject work packages (exit code $LASTEXITCODE)."
}

$jsonLine = ($exportLines | Select-String '^EXPORT_JSON=' | Select-Object -Last 1)
$exportedJson = if ($jsonLine) { $jsonLine.ToString().Substring('EXPORT_JSON='.Length) } else { "" }

$wps = @()
if ($exportedJson.Trim()) {
  $parsed = $exportedJson | ConvertFrom-Json
  if ($parsed -is [System.Array]) { $wps = $parsed }
  elseif ($parsed) { $wps = @($parsed) }
}

if ($wps.Count -eq 0) {
  Write-Host "No GitHub-linked work packages to backfill."
  exit 0
}

function Resolve-GithubType {
  param($Issue, [bool]$IsSubtask)
  $labels = @($Issue.labels.nodes | ForEach-Object { $_.name.ToLowerInvariant() })
  if ($labels -contains 'factory:security' -or $labels -contains 'security') { return 'security' }
  if ($labels -contains 'factory:architecture' -or $labels -contains 'architecture') { return 'architecture' }
  if ($labels -contains 'factory:review' -or $labels -contains 'review') { return 'review' }
  if ($labels -contains 'bug') { return 'bug' }
  if ($labels -contains 'fix' -or $labels -contains 'hotfix') { return 'fix' }
  if ($labels -contains 'feat' -or $labels -contains 'feature' -or $labels -contains 'enhancement') { return 'feat' }
  if ($labels -contains 'task') { return 'task' }
  if ($Issue.body -match 'Mode:\s*`?(feat|fix|bug)`?') {
    $m = $Matches[1].ToLowerInvariant()
    if (-not $IsSubtask -or $m -eq 'bug') { return $m }
  }
  $cleanTitle = ($Issue.title -replace '^\s*\[#\d+\]\s*', '').Trim().ToLowerInvariant()
  if ($cleanTitle -match '^(feat|feature|fix|hotfix|bug)(?:[:/\s]|$)') {
    if ($Matches[1] -eq 'feature') { return 'feat' }
    if ($Matches[1] -eq 'hotfix') { return 'fix' }
    return $Matches[1]
  }
  if ($IsSubtask) { return 'task' }
  return 'feat'
}

$ghDataByRepoNum = @{}
$byRepo = $wps | Group-Object -Property repo
foreach ($grp in $byRepo) {
  $repoSlug = $grp.Name
  $parts = $repoSlug.Split('/', 2)
  if ($parts.Length -ne 2) { continue }
  $owner = $parts[0]
  $name = $parts[1]
  $nums = @($grp.Group | ForEach-Object { [int]$_.gh_number } | Sort-Object -Unique)
  $aliases = ($nums | ForEach-Object { "i${_}: issue(number: $_) { number title state body labels(first: 20) { nodes { name } } parent { number state } }" }) -join " "
  $q = "query { repository(owner: `"$owner`", name: `"$name`") { $aliases } }"
  $resText = (& gh api graphql -f "query=$q" 2>$null) -join "`n"
  if ($LASTEXITCODE -ne 0 -or -not $resText.Trim()) {
    Write-Warning "Could not query GitHub for $repoSlug; skipping backfill for that repo."
    continue
  }
  $resp = $resText | ConvertFrom-Json
  $repoNode = $resp.data.repository
  foreach ($num in $nums) {
    $issue = $repoNode."i$num"
    if ($issue) {
      $ghDataByRepoNum["$repoSlug#$num"] = $issue
    }
  }
}

$updates = @()
foreach ($wp in $wps) {
  $key = "$($wp.repo)#$($wp.gh_number)"
  $issue = $ghDataByRepoNum[$key]
  if (-not $issue) { continue }
  $isSubtask = [bool]($wp.parent_id -or $issue.parent)
  $targetType = Resolve-GithubType -Issue $issue -IsSubtask $isSubtask
  $cleanSubject = ($wp.subject -replace '^\s*\[#\d+\]\s*', '').Trim()
  $targetSubject = "[#$($wp.gh_number)] $cleanSubject"
  $issueClosed = $issue.state -eq 'CLOSED'
  $parentClosed = $issue.parent -and ($issue.parent.state -eq 'CLOSED')
  $shouldArchive = ($issueClosed -and (-not $isSubtask -or $parentClosed))
  $updates += [PSCustomObject]@{
    id = [int]$wp.id
    subject = $targetSubject
    type = $targetType
    archive = [bool]$shouldArchive
  }
}

if ($updates.Count -eq 0) {
  Write-Host "No work package updates needed."
  exit 0
}

$updatesJson = ConvertTo-Json -InputObject @($updates) -Compress -Depth 5
$b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($updatesJson))

$resolvedUserLogin = $UserLogin.Trim()
if (-not $resolvedUserLogin) {
  $opBase = $env:OPENPROJECT_BASE_URL
  $opTok = $env:OPENPROJECT_API_TOKEN
  if (-not $opBase) { $opBase = [Environment]::GetEnvironmentVariable("OPENPROJECT_BASE_URL", "User") }
  if (-not $opTok) { $opTok = [Environment]::GetEnvironmentVariable("OPENPROJECT_API_TOKEN", "User") }
  if ($opBase -and $opTok) {
    try {
      $b64Auth = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("apikey:$($opTok.Trim())"))
      $me = Invoke-RestMethod "$($opBase.Trim().TrimEnd('/'))/api/v3/users/me" -Headers @{ Authorization = "Basic $b64Auth"; Accept = "application/json" } -TimeoutSec 5
      if ($me.login) { $resolvedUserLogin = [string]$me.login }
    } catch {}
  }
}
$escapedUserLogin = $resolvedUserLogin.Replace("'", "\\'")

$applyRuby = @"
require 'json'
require 'base64'
actor_login = '$escapedUserLogin'
actor = if !actor_login.empty?
          User.find_by(login: actor_login)
        end
actor ||= User.where(admin: true, status: User.statuses[:active]).where.not(login: 'admin').order(:id).first
actor ||= User.find_by(login: 'admin')
User.current = actor if actor
updates = JSON.parse(Base64.decode64('$b64'))
types_by_name = Type.all.each_with_object({}) { |t, h| h[t.name.downcase] = t }
archived_status = Status.find_by('LOWER(name) = ?', 'archived')
changed = 0
updates.each do |u|
  wp = WorkPackage.find_by(id: u['id'])
  next unless wp
  dirty = false
  if u['subject'] && wp.subject != u['subject']
    wp.subject = u['subject']
    dirty = true
  end
  target_type = types_by_name[u['type'].to_s.downcase]
  if target_type && wp.type_id != target_type.id
    wp.type = target_type
    dirty = true
  end
  if u['archive'] && archived_status && wp.status_id != archived_status.id
    wp.status = archived_status
    dirty = true
  end
  if dirty
    wp.save!(validate: false)
    changed += 1
  end
end
puts "BACKFILL_OK updated=#{changed} total=#{updates.length} actor=#{User.current&.login}"
"@

$applyRuby | docker exec -i $Container bundle exec rails runner -
if ($LASTEXITCODE -ne 0) {
  throw "Failed to apply GitHub-first backfill in OpenProject (exit code $LASTEXITCODE)."
}

Write-Host "GitHub-first OpenProject provisioning complete."
