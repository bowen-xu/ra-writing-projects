update agent_git_workspaces
set state = 'recovery_required'
where id = ?1 and state = 'active';
