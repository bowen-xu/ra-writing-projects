update agent_git_workspaces
set state = 'released', released_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
where id = ?1 and state in ('active', 'recovery_required');
