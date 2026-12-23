param(
  [int]$Port = 18322,
  [string]$LiveUrl = "",
  [string]$Container = "openproject",
  [string]$UserLogin = "gefolgwar",
  [string]$FieldName = "Factory Live"
)

$ErrorActionPreference = "Stop"

if (-not $LiveUrl) {
  $LiveUrl = "http://localhost:$Port"
}

Write-Host "==> Adding the Factory Live link to the OpenProject profile of '$UserLogin' ($LiveUrl)"

$rubyScript = @"
live_url = '$LiveUrl'
widget_name = 'Factory Live'
user_login = '$UserLogin'
field_name = '$FieldName'
link_text = "[Open Software Factory Live Panel](#{live_url})\n\nOne live status panel for every OpenProject project.\n\n#{live_url}"

removed = 0
Project.find_each do |project|
  grid = Grids::Overview.find_by(project: project)
  next unless grid

  widgets = grid.widgets.select do |widget|
    widget.identifier == 'custom_text' && widget.options.to_h.stringify_keys['name'].to_s == widget_name
  end
  next if widgets.empty?

  widgets.each(&:destroy)
  grid.save!
  removed += widgets.size
end
puts "REMOVED_PROJECT_WIDGETS=#{removed}"

field = UserCustomField.find_by(name: field_name) || UserCustomField.new(name: field_name)
field.field_format = 'text'
field.is_for_all = true
field.is_filter = false
field.searchable = false
field.editable = false
field.admin_only = false
field.save!
puts "CUSTOM_FIELD=#{field.id}"

user = User.find_by(login: user_login)
raise "OpenProject user '#{user_login}' not found." unless user

custom_value = user.custom_values.find_or_initialize_by(custom_field: field)
custom_value.value = link_text
custom_value.save!
puts "LINK_SET=#{user.login}"
"@

$rubyScript | docker exec -i $Container bundle exec rails runner -
if ($LASTEXITCODE -ne 0) {
  throw "Failed to provision the Factory Live link in OpenProject (exit code $LASTEXITCODE)."
}

Write-Host "Factory Live link is now shown on the profile of '$UserLogin'."
